import { execFile, spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { cp, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);

async function verifyService(executable, cli, version, options, signal) {
    const startPort = randomInt(49152, 64000);
    const child = spawn(executable, [cli, '--no-open', '--port', String(startPort)], options);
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
                console.log(`/api/health 返回 200（临时端口 ${runtime.port}）`);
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
    const requested = input && path.resolve(process.env.INIT_CWD ?? process.cwd(), input);
    if (!requested?.endsWith('.app')) throw new Error('用法：npm --workspace branch-lens-desktop run verify:packaged -- <BranchLens.app 路径>');
    const source = await realpath(requested);
    const scratch = await mkdtemp(path.join(tmpdir(), 'branch-lens-verify-packaged-'));
    const controller = new AbortController();
    const interrupt = () => controller.abort(new Error('已中止打包验证'));
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    try {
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
        const options = {
            cwd: scratch,
            env: {
                PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
                ELECTRON_RUN_AS_NODE: '1',
                BRANCH_LENS_HOME: path.join(scratch, 'data'),
                TMPDIR: scratch
            }
        };
        const { stdout } = await exec(executable, [cli, '--version'], { ...options, timeout: 30000, signal: controller.signal });
        const version = stdout.trim();
        if (!/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version)) throw new Error(`打包 CLI 返回的版本无效：${version}`);
        console.log(`打包 CLI 版本 ${version}`);
        await verifyService(executable, cli, version, options, controller.signal);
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
