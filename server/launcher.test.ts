import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, Server, type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import ts from 'typescript';
import pkg from '../package.json';
import { findChrome } from './ai/capture.js';
import { discoverCompareTargets } from './git/routeFinder.js';
import { buildBranchLensUrl, connectOrStart, connectOrStartDetached, IncompatibleRuntimeError, probeHealthyRuntime, RuntimeBusyError, startBranchLensServer } from './launcher.js';
import { isProcessAlive, readLiveRuntimeInfo, runtimeFilePath, writeRuntimeInfo } from './mcp/runtime.js';
import { reportFixture, testEnv } from './test/reportFixture.js';
import type { HealthResponse } from './types.js';
import { API_LEVEL, APP_VERSION } from './version.js';

async function tempHome(t: TestContext) {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'branch-lens-launcher-')));
    t.after(() => rm(dir, { recursive: true, force: true }));
    testEnv(t, 'BRANCH_LENS_HOME', dir);
    return dir;
}

const startedAt = '2026-11-28T00:00:00.000Z';
const info = { port: 4950, pid: process.pid, token: 'test-token', startedAt };
const running: HealthResponse = {
    ok: true, name: 'branch-lens', pid: process.pid, port: info.port, startedAt,
    version: APP_VERSION, dataHome: '/test', activeRepoPath: null, apiLevel: API_LEVEL, host: 'browser'
};

test('包版本与启动器版本常量一致', () => assert.equal(APP_VERSION, pkg.version));

test('无运行记录时探活返回 null，损坏、无效或死 PID 的记录会清理', async t => {
    await tempHome(t);
    assert.equal(await probeHealthyRuntime(), null);
    for (const contents of ['{', 'null', JSON.stringify({ ...info, port: 0 }), JSON.stringify({ ...info, pid: 2147483647 })]) {
        await writeFile(runtimeFilePath(), contents);
        await assert.rejects(connectOrStart({ port: 0 }), /端口须为/);
        await assert.rejects(stat(runtimeFilePath()), { code: 'ENOENT' });
    }
});

test('探活 HTTP 或网络失败、返回无效 JSON 或身份不符时清理记录并重走启动', async t => {
    await tempHome(t);
    const mockedFetch = t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 503 }));
    const responses = [
        async () => new Response('{}', { status: 503 }),
        async () => { throw new TypeError('fetch failed'); },
        async () => Response.json({ ...running, pid: info.pid + 1 }),
        async () => Response.json({ ...running, name: 'another-service' }),
        async () => new Response('{')
    ];
    for (const reply of responses) {
        await writeRuntimeInfo(info);
        mockedFetch.mock.mockImplementation(reply as typeof fetch);
        await assert.rejects(connectOrStart({ port: 0 }), /端口须为/);
        await assert.rejects(stat(runtimeFilePath()), { code: 'ENOENT' });
    }
});

test('存活实例探活超时保留运行记录，所有启动入口都返回忙态', async t => {
    await tempHome(t);
    await writeRuntimeInfo(info);
    const previous = await readFile(runtimeFilePath(), 'utf8');
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const timeoutSpy = t.mock.method(AbortSignal, 'timeout', () => timeout(10));
    t.mock.method(globalThis, 'fetch', async (_url: string, opts: RequestInit) => {
        await delay(1000, undefined, { signal: opts.signal! }).catch(() => { throw opts.signal!.reason; });
        throw new Error('探活未按时取消');
    });
    for (const probe of [() => probeHealthyRuntime({ timeoutMs: 10 }), () => connectOrStart({ port: 0 }),
        () => connectOrStartDetached({ port: 0 }), () => startBranchLensServer({ port: 0 })]) {
        await assert.rejects(probe, { name: RuntimeBusyError.name, pid: info.pid, port: info.port, message: /枝镜服务当前正忙/ });
        assert.equal(await readFile(runtimeFilePath(), 'utf8'), previous);
    }
    assert.deepEqual(timeoutSpy.mock.calls.map(call => call.arguments), [[10], [4000], [4000], [4000]]);
});

test('启动选仓仅用两次 rev-parse，显式选择空仓库报告中文错误', async t => {
    const f = await reportFixture(t);
    t.mock.method(Server.prototype, 'listen', function (this: Server, ...args: unknown[]) {
        queueMicrotask(args.at(-1) as () => void);
        return this;
    });
    t.mock.method(Server.prototype, 'close', function (this: Server, callback: () => void) {
        queueMicrotask(callback);
        return this;
    });
    const trace = path.join(f.dir, 'git-trace.jsonl');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    const result = await startBranchLensServer({ port: 14950, cwd: f.repo, repo: 'src' });
    try {
        assert.equal(result.health.activeRepoPath, f.repo);
        const argv = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
            .filter(event => event.event === 'start').map(event => event.argv.slice(3));
        assert.deepEqual(argv, [['rev-parse', '--show-toplevel'], ['rev-parse', '--verify', '--quiet', 'HEAD']]);
    } finally { await result.stop?.(); }
    const empty = path.join(f.dir, 'empty');
    await f.run('init', '-q', empty);
    await assert.rejects(startBranchLensServer({ port: 14950, repo: empty }), /无法选择仓库：仓库没有本地分支或提交/);
});

test('API 级别缺失或不兼容时保留存活的运行记录并报错', async t => {
    await tempHome(t);
    await writeRuntimeInfo(info);
    const mockedFetch = t.mock.method(globalThis, 'fetch', async () => Response.json(running));
    for (const apiLevel of [undefined, API_LEVEL + 1, String(API_LEVEL)]) {
        mockedFetch.mock.mockImplementation(async () => Response.json({ ...running, apiLevel }));
        await assert.rejects(connectOrStart(), error => {
            assert.ok(error instanceof IncompatibleRuntimeError);
            assert.equal(error.runningHealth.pid, process.pid);
            assert.equal(error.runningHealth.port, info.port);
            assert.match(error.message, /关闭该实例后重开.*升级/);
            return true;
        });
        assert.equal((await readLiveRuntimeInfo())?.pid, process.pid);
    }
    mockedFetch.mock.mockImplementation(async () => Response.json({ ok: true, version: '0.1.0', activeRepoPath: null }));
    await assert.rejects(connectOrStart(), error => {
        assert.ok(error instanceof IncompatibleRuntimeError);
        assert.equal(error.runningHealth.pid, info.pid);
        assert.equal(error.runningHealth.version, '0.1.0');
        return true;
    });
    assert.equal((await readLiveRuntimeInfo())?.pid, process.pid);
});

test('兼容实例复用，按约定切仓并返回目标宿主 URL', async t => {
    const cwd = await tempHome(t);
    const repoPath = path.join(cwd, 'child');
    await writeRuntimeInfo(info);
    const fetchSpy = t.mock.method(globalThis, 'fetch', async (url: string, opts?: RequestInit) => {
        if (url.endsWith('/api/health')) return Response.json(running);
        assert.equal(url, `http://127.0.0.1:${info.port}/api/repo/select`);
        assert.equal(opts?.method, 'POST');
        assert.deepEqual(JSON.parse(String(opts?.body)), { repoPath });
        return Response.json({ repoPath });
    });
    const result = await connectOrStart({ cwd, repo: 'child', port: 5555, host: 'desktop' });
    assert.equal(result.reused, true);
    assert.equal(result.port, info.port);
    assert.equal(new URL(result.url).searchParams.get('host'), 'desktop');
    assert.equal(result.health.activeRepoPath, repoPath);
    assert.equal(result.stop, undefined);
    assert.equal(fetchSpy.mock.callCount(), 2);
    assert.equal((await readLiveRuntimeInfo())?.pid, process.pid);
    const harnessPage = await connectOrStart({ host: 'harness-page' });
    assert.equal(harnessPage.url, `http://127.0.0.1:${info.port}/?host=harness-page`);
    assert.equal(buildBranchLensUrl(harnessPage.url, { host: 'harness-page', mode: 'chronicle' }),
        `${harnessPage.url}&mode=chronicle`);
});

test('并发调用回收死进程留下的启动锁后仍串行进入探活', async t => {
    await tempHome(t);
    const lock = runtimeFilePath() + '.lock';
    await mkdir(path.join(lock, '2147483647-stopped'), { recursive: true });
    await writeRuntimeInfo(info);
    let probing = 0;
    const probe = t.mock.method(globalThis, 'fetch', async () => {
        assert.equal(++probing, 1);
        await delay(75);
        probing--;
        return Response.json(running);
    });
    const results = await Promise.all([connectOrStart(), connectOrStart(), connectOrStart()]);
    assert.ok(results.every(result => result.reused));
    assert.equal(probe.mock.callCount(), 3);
    await assert.rejects(stat(lock), { code: 'ENOENT' });
});

async function listenOnLoopback(t: TestContext) {
    const server = createServer();
    const port = await new Promise<number>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
    }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
        t.skip(`当前环境禁止监听 127.0.0.1（${error.code}）`);
        return null;
    });
    if (port !== null) t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    return port;
}

test('真实启动顺延占用端口，并发连接复用，幂等关闭清理 runtime.json', async t => {
    const cwd = await tempHome(t);
    const port = await listenOnLoopback(t);
    if (port === null) return;
    const [owner, reused] = await Promise.all([
        connectOrStart({ port, cwd, host: 'desktop', open: false }),
        connectOrStart({ port, cwd, open: false })
    ]).then(results => results.sort((a, b) => Number(a.reused) - Number(b.reused)));
    assert.ok(owner.stop);
    try {
        assert.ok(owner.port > port);
        assert.equal(owner.health.activeRepoPath, null);
        assert.equal(reused.reused, true);
        assert.equal(reused.health.pid, process.pid);
        assert.equal(reused.stop, undefined);
        const { token, ...runtime } = JSON.parse(await readFile(runtimeFilePath(), 'utf8'));
        assert.ok(token);
        assert.deepEqual(runtime, { port: owner.port, pid: process.pid, version: APP_VERSION,
            apiLevel: API_LEVEL, host: owner.health.host, startedAt: owner.health.startedAt });
        if (process.platform !== 'win32') assert.equal((await stat(runtimeFilePath())).mode & 0o777, 0o600);
        const response = await fetch(new URL('/api/health', owner.url));
        assert.deepEqual(await response.json(), owner.health);
    }
    finally {
        await Promise.all([owner.stop(), owner.stop()]);
    }
    await assert.rejects(stat(runtimeFilePath()), { code: 'ENOENT' });
});

test('编程入口从仓库启动，并在新启动时清理损坏记录', async t => {
    const f = await reportFixture(t);
    const port = await listenOnLoopback(t);
    if (port === null) return;
    await mkdir(f.home, { recursive: true });
    await writeFile(runtimeFilePath(), '{');
    const result = await startBranchLensServer({ port, repo: f.repo, host: 'harness-panel' });
    try {
        assert.equal(result.health.activeRepoPath, f.repo);
        assert.equal(new URL(result.url).searchParams.get('host'), 'harness-panel');
        assert.equal((await readLiveRuntimeInfo())?.apiLevel, API_LEVEL);
        await assert.rejects(startBranchLensServer({ port, repo: f.repo }), /connectOrStart/);
    }
    finally {
        await result.stop?.();
    }
});

test('独立启动使用指定的数据目录，拉起方退出后仍可连接并切仓', async t => {
    const f = await reportFixture(t);
    const port = await listenOnLoopback(t);
    if (port === null) return;
    const dataHome = path.join(f.dir, 'detached');
    const cliPath = path.join(f.dir, 'test-cli.mjs');
    await writeFile(cliPath, `import { register } from ${JSON.stringify(import.meta.resolve('tsx/esm/api'))};
register();
await import(${JSON.stringify(new URL('./cli.ts', import.meta.url).href)});
`);
    try {
        const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
            import { connectOrStartDetached } from ${JSON.stringify(new URL('./launcher.ts', import.meta.url).href)};
            const result = await connectOrStartDetached(${JSON.stringify({
                dataHome, cliPath, port, cwd: f.dir, host: 'harness-panel', extraOrigins: ['http://127.0.0.1:3080']
            })});
            console.log(JSON.stringify({ ...result, launcherPid: process.pid }));
        `], { timeout: 15000 });
        const cold = JSON.parse(stdout);
        assert.equal(cold.reused, false);
        assert.equal(cold.health.dataHome, dataHome);
        assert.equal(cold.health.activeRepoPath, null);
        assert.equal(cold.health.host, 'harness-panel');
        assert.ok(!('stop' in cold));
        assert.notEqual(cold.health.pid, cold.launcherPid);
        assert.equal(isProcessAlive(cold.launcherPid), false);
        assert.equal(isProcessAlive(cold.health.pid), true);
        assert.equal(await probeHealthyRuntime(), null);
        const connected = await connectOrStartDetached({ dataHome, repo: f.repo });
        assert.equal(connected.reused, true);
        assert.equal(connected.health.pid, cold.health.pid);
        assert.equal(connected.port, cold.port);
        assert.equal(connected.health.activeRepoPath, f.repo);
        assert.equal(process.env.BRANCH_LENS_HOME, f.home);
        assert.ok(!('stop' in connected));
    }
    finally {
        const runtime = await readLiveRuntimeInfo({ dataHome });
        if (runtime) {
            process.kill(runtime.pid, 'SIGTERM');
            const recorded = () => stat(runtimeFilePath(dataHome)).then(() => true, error => {
                if (error.code !== 'ENOENT') throw error;
                return false;
            });
            for (let i = 0; i < 100 && await recorded(); i++) await delay(50);
            assert.equal(await recorded(), false);
        }
    }
});

test('独立启动用退出码报告 CLI 提前失败并隔离环境变量', { timeout: 3000 }, async t => {
    const home = await tempHome(t);
    const dataHome = path.join(home, 'isolated');
    const cliPath = path.join(home, 'fail.mjs');
    await writeFile(cliPath, `process.exit(process.env.BRANCH_LENS_HOME === ${JSON.stringify(dataHome)} ? 17 : 18);`);
    testEnv(t, 'BRANCH_LENS_EXTRA_ORIGINS', '');
    await assert.rejects(connectOrStartDetached({ cliPath, dataHome }), /守护进程在就绪前退出.*退出码 17/);
    await assert.rejects(connectOrStartDetached({ cliPath, dataHome, extraOrigins: ['https://example.com'] }),
        /BRANCH_LENS_EXTRA_ORIGINS/);
    assert.equal(process.env.BRANCH_LENS_HOME, home);
});

test('独立启动在 Electron 下为 CLI 设置 Node 模式，普通 Node 下保留变量缺省状态', async t => {
    const home = await tempHome(t);
    const cliPath = path.join(home, 'record-launch.mjs');
    const launchFile = path.join(home, 'launch.json');
    await writeFile(cliPath, `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(launchFile)}, JSON.stringify({
    args: process.argv.slice(2), runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null
}));
process.exit(17);
`);

    const electron = Object.getOwnPropertyDescriptor(process.versions, 'electron');
    const runAsNode = process.env.ELECTRON_RUN_AS_NODE;
    t.after(() => {
        if (electron) Object.defineProperty(process.versions, 'electron', electron);
        else Reflect.deleteProperty(process.versions, 'electron');
        if (runAsNode === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
        else process.env.ELECTRON_RUN_AS_NODE = runAsNode;
    });

    async function assertLaunch(expectedRunAsNode: string | null) {
        await assert.rejects(connectOrStartDetached({ cliPath, cwd: home, host: 'harness-panel' }),
            /守护进程在就绪前退出.*退出码 17/);
        assert.deepEqual(JSON.parse(await readFile(launchFile, 'utf8')), {
            args: ['--port', '4950', '--no-open', '--host=harness-panel'], runAsNode: expectedRunAsNode
        });
    }

    Reflect.deleteProperty(process.versions, 'electron');
    delete process.env.ELECTRON_RUN_AS_NODE;
    await assertLaunch(null);

    Object.defineProperty(process.versions, 'electron', { value: '1.0.0', configurable: true });
    await assertLaunch('1');
    assert.equal(process.env.ELECTRON_RUN_AS_NODE, undefined);

    Reflect.deleteProperty(process.versions, 'electron');
    process.env.ELECTRON_RUN_AS_NODE = '0';
    await assertLaunch('1');
    assert.equal(process.env.ELECTRON_RUN_AS_NODE, '0');
});

test('面板链接只写入白名单查询项，保留分支名和站内路由的原值', () => {
    const link = new URL(buildBranchLensUrl('http://127.0.0.1:4950/?token=hidden#old', {
        host: 'harness-panel', mode: 'compare', surface: 'code', codeDiffMode: 'plain',
        base: 'main', target: 'feature/中文&x=y', route: '/文档?a=1&mode=tree#节'
    }));
    assert.equal(link.origin, 'http://127.0.0.1:4950');
    assert.equal(link.hash, '');
    assert.deepEqual(Object.fromEntries(link.searchParams), {
        host: 'harness-panel', mode: 'compare', surface: 'code', codeDiffMode: 'plain',
        base: 'main', target: 'feature/中文&x=y', route: '/文档?a=1&mode=tree#节'
    });
    for (const baseUrl of ['https://127.0.0.1:4950', 'http://127.0.0.1:4950@evil.com', 'http://example.com:4950']) {
        assert.throws(() => buildBranchLensUrl(baseUrl), /面板地址/);
    }
    for (const route of ['//evil.com', '/\\evil.com', '/%2f%2fevil.com', 'https://evil.com']) {
        assert.throws(() => buildBranchLensUrl(link.href, { route }), /面板路由/);
    }
    assert.throws(() => buildBranchLensUrl(link.href, { base: '--help' }), /分支参数/);
    assert.throws(() => buildBranchLensUrl(link.href, { mode: 'inject' as never }), /面板参数/);
});

test('浏览器探测按平台顺序搜索，显式路径优先', async () => {
    const tried: string[] = [];
    const accessible = (valid: string) => async (file: string) => {
        tried.push(file);
        if (file !== valid) throw Object.assign(new Error('文件不存在'), { code: 'ENOENT' });
    };
    assert.equal(await findChrome({ platform: 'darwin', env: { BRANCH_LENS_CHROME_PATH: '/custom/chromium' },
        accessFn: accessible('/custom/chromium') }), '/custom/chromium');
    assert.deepEqual(tried.splice(0), ['/custom/chromium']);
    const edge = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
    assert.equal(await findChrome({ platform: 'darwin', env: {}, accessFn: accessible(edge) }), edge);
    assert.equal(tried.splice(0).length, 2);
    const brave = String.raw`D:\Apps\BraveSoftware\Brave-Browser\Application\brave.exe`;
    assert.equal(await findChrome({
        platform: 'win32', env: { ProgramFiles: String.raw`C:\Apps`, 'PROGRAMFILES(X86)': String.raw`D:\Apps` },
        accessFn: accessible(brave)
    }), brave);
    assert.match(tried[0], /Google.*chrome\.exe/);
    assert.equal(tried.splice(0).length, 6);
    assert.equal(await findChrome({ platform: 'linux', env: {}, whichFn: async name => {
        tried.push(name);
        return name === 'chromium' ? '/custom/chromium' : null;
    } }), '/custom/chromium');
    assert.deepEqual(tried.splice(0), ['google-chrome', 'google-chrome-stable', 'chromium']);
    assert.equal(await findChrome({ platform: 'linux', env: {}, whichFn: async () => null,
        accessFn: accessible('/snap/bin/chromium') }), '/snap/bin/chromium');
});

test('可选 TypeScript 在独立安装中缺失时提示，且可借用目标仓库安装', async t => {
    const dir = await tempHome(t);
    const file = path.join(dir, 'optionalTs.mjs');
    const code = await readFile(new URL('./core/optionalTs.ts', import.meta.url), 'utf8');
    await writeFile(file, ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
    const { loadOptionalTypeScript, requireTypeScript } = await import(pathToFileURL(file).href) as typeof import('./core/optionalTs.js');
    assert.equal(loadOptionalTypeScript(), null);
    assert.throws(() => requireTypeScript('branch-lens/vite'), /可选依赖.*npm i -D typescript/);
    const root = path.join(dir, 'repo');
    const installed = path.join(root, 'node_modules', 'typescript');
    await mkdir(installed, { recursive: true });
    await writeFile(path.join(installed, 'index.js'), "module.exports = { version: '5.0.0' };");
    const compiler = requireTypeScript('branch-lens/vite', root);
    assert.equal(compiler.version, '5.0.0');
    assert.equal(loadOptionalTypeScript(root), compiler);
    assert.equal(loadOptionalTypeScript(path.join(dir, 'other')), null);
    const brokenRoot = path.join(dir, 'broken');
    const broken = path.join(brokenRoot, 'node_modules', 'typescript');
    await mkdir(broken, { recursive: true });
    await writeFile(path.join(broken, 'index.js'), "require('missing-compiler-internal-module');");
    assert.throws(() => loadOptionalTypeScript(brokenRoot), { code: 'MODULE_NOT_FOUND' });
});

test('无 TypeScript 时仍识别约定页面、HTML 和相对模块及样式依赖', async t => {
    const f = await reportFixture(t);
    await f.write('pages/index.jsx', [
        "import { title } from '../src/title';",
        "export { render } from '../src/renderer';",
        "const lazy = () => import('../src/lazy');",
        "import '../src/site.css';",
        "// import '../src/fake';",
        'const text = "import \'../src/fake\'";'
    ].join('\n'));
    await f.write('routes/about.jsx', 'export default function About() {}');
    await f.write('app/settings/page.tsx', 'export default function Settings() {}');
    await f.write('guide/index.html', '<p>说明</p>');
    await f.write('src/site.css', '@import "./theme.css";');
    for (const file of ['title.js', 'renderer.js', 'lazy.js', 'fake.js', 'theme.css']) await f.write('src/' + file, '// 修改');
    const result = await discoverCompareTargets(f.repo, 'main', '__working__', undefined, null);
    assert.deepEqual(new Set(result.allRoutes.map(page => page.route)), new Set(['/', '/about', '/settings', '/guide/']));
    const home = result.allRoutes.find(page => page.route === '/')!;
    assert.ok(home.affected);
    for (const name of ['title.js', 'renderer.js', 'lazy.js', 'theme.css']) assert.ok(home.changedFiles.includes('src/' + name), name);
    assert.ok(!home.changedFiles.includes('src/fake.js'));
});
