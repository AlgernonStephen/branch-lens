import { execFile, spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { cp, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { appBytes, appLimit, bundleId, checkSize } from './artifacts.mjs';

const exec = promisify(execFile);

async function verifyService(executable, cli, version, appBundlePath, options, signal) {
    const startPort = randomInt(49152, 64000);
    const child = spawn(executable, [cli, '--no-open', '--port', String(startPort), '--host', 'desktop'], options);
    let stopped = false;
    let output = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', text => { output += text; });
    child.stdout.resume();
    const closed = new Promise(resolve => {
        child.once('error', error => { output += error.message; });
        child.once('close', () => { stopped = true; resolve(); });
    });
    try {
        const deadline = Date.now() + 20000;
        const runtimeFile = path.join(options.env.BRANCH_LENS_HOME, 'runtime.json');
        while (Date.now() < deadline && !stopped) {
            signal.throwIfAborted();
            const runtime = await readFile(runtimeFile, 'utf8').then(JSON.parse, error => {
                if (error.code !== 'ENOENT') throw error;
            });
            if (runtime?.pid === child.pid) {
                if (!Number.isInteger(runtime.port) || runtime.port < startPort || runtime.port > 65535) {
                    throw new Error('打包 CLI 报告了无效的临时端口');
                }
                const response = await fetch(`http://127.0.0.1:${runtime.port}/api/health`, {
                    redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(3000)])
                });
                if (response.status !== 200) throw new Error(`健康检查返回 HTTP ${response.status}`);
                const health = await response.json();
                if (health.ok !== true || health.pid !== child.pid || health.version !== version || health.port !== runtime.port) {
                    throw new Error('健康检查结果与打包 CLI 启动的实例不一致');
                }
                const origin = `http://127.0.0.1:${runtime.port}`;
                const unregistered = await fetch(origin + '/api/desktop/info', { signal });
                if (!unregistered.ok || (await unregistered.json()).packaged) {
                    throw new Error('隔离服务的初始桌面状态无效');
                }
                const registered = await fetch(origin + '/api/desktop/register-shell', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ appBundlePath }), signal
                });
                const desktop = await registered.json();
                if (!registered.ok || desktop.shellType !== 'macos-chrome-shell' || !desktop.packaged ||
                    !desktop.canAutoInstall || desktop.appBundlePath !== await realpath(appBundlePath)) {
                    throw new Error('打包 CLI 的桌面客户端登记失败');
                }
                console.log(`/api/health 返回 200，运行时桌面登记通过（临时端口 ${runtime.port}）`);
                return;
            }
            await Promise.race([closed, delay(100, undefined, { signal })]);
        }
        throw new Error(output.trim() || '打包 CLI 未能在 20 秒内启动服务');
    }
    finally {
        if (!stopped) {
            child.kill('SIGTERM');
            const forceStop = setTimeout(() => child.kill('SIGKILL'), 4000);
            await closed;
            clearTimeout(forceStop);
        }
    }
}

async function verify(input) {
    const requested = input ? path.resolve(process.env.INIT_CWD ?? process.cwd(), input) :
        path.resolve(import.meta.dirname, '../release/mac-arm64/BranchLens.app');
    if (!requested.endsWith('.app')) throw new Error('请指定要验证的 BranchLens.app 路径');
    const source = await realpath(requested);
    const scratch = await mkdtemp(path.join(tmpdir(), 'branch-lens-verify-packaged-'));
    const controller = new AbortController();
    const interrupt = () => controller.abort(new Error('已中止打包验证'));
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    try {
        checkSize('BranchLens.app', await appBytes(source), appLimit);
        const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
        const { stdout: plistJson } = await exec('/usr/bin/plutil', [
            '-convert', 'json', '-o', '-', path.join(source, 'Contents', 'Info.plist')
        ]);
        const plist = JSON.parse(plistJson);
        if (plist.CFBundleIdentifier !== bundleId || plist.CFBundleShortVersionString !== version || plist.CFBundleVersion !== version) {
            throw new Error('枝镜应用的标识或版本与工作区清单不一致');
        }
        const copy = path.join(scratch, 'BranchLens.app');
        await cp(source, copy, { recursive: true, verbatimSymlinks: true });
        const resources = path.join(copy, 'Contents', 'Resources');
        const dependency = path.join(resources, 'node_modules', 'playwright-core', 'package.json');
        const manifest = await stat(dependency).catch(error => {
            if (error.code !== 'ENOENT') throw error;
        });
        if (!manifest?.isFile()) {
            throw new Error('安装包缺少 Contents/Resources/node_modules/playwright-core');
        }
        const executable = path.join(copy, 'Contents', 'MacOS', 'BranchLens');
        const cli = path.join(resources, 'cli.js');
        const { stdout: format } = await exec('/usr/bin/file', ['-b', executable]);
        if (!/Mach-O 64-bit executable arm64\b/.test(format)) throw new Error('枝镜轻壳不是 ARM64 Mach-O');
        await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', copy]);
        const options = {
            cwd: scratch,
            env: {
                HOME: process.env.HOME,
                PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
                BRANCH_LENS_NODE_BIN: process.env.BRANCH_LENS_NODE_BIN,
                BRANCH_LENS_HOME: path.join(scratch, 'data'),
                TMPDIR: scratch
            }
        };
        const checked = { ...options, timeout: 30000, signal: controller.signal };
        const { stdout: info } = await exec(executable, ['--print-info'], checked);
        const shell = JSON.parse(info);
        if (shell.version !== version || shell.bundleId !== bundleId || !path.isAbsolute(shell.nodePath ?? '')) {
            throw new Error('枝镜轻壳返回了无效的版本、应用标识或 Node.js 路径');
        }
        const { stdout } = await exec(shell.nodePath, [cli, '--version'], checked);
        if (stdout.trim() !== version) throw new Error('内嵌 CLI 版本与打包版本不一致');
        console.log(`ARM64 Swift 轻壳和内嵌 CLI 版本 ${version}`);
        await verifyService(shell.nodePath, cli, version, copy, options, controller.signal);
    }
    finally {
        process.removeListener('SIGINT', interrupt);
        process.removeListener('SIGTERM', interrupt);
        await rm(scratch, { recursive: true, force: true });
    }
}

try {
    await verify(process.argv[2]);
}
catch (error) {
    console.error(`安装包验证失败：${error.message}`);
    process.exitCode = 1;
}
