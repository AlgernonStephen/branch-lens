import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import http, { createServer, request } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import { tsImport } from 'tsx/esm/api';

const { API_LEVEL, APP_VERSION } = await tsImport('../../../server/version.ts', import.meta.url);
const { isTrustedHostHeader, registerWebProxy } = await tsImport('../src/webProxy.ts', import.meta.url);
const { Config, getLocalDshOrigin, resolveConfig } = await tsImport('../src/config.ts', import.meta.url);
const { createRuntime } = await tsImport('../src/runtime.ts', import.meta.url);
const hostPort = 3080;
const host = `127.0.0.1:${hostPort}`;
const health = { port: 4950, activeRepoPath: null, version: APP_VERSION };
const blocked = { error: '禁止通过 Web 代理访问 MCP 接口' };

test('Host 校验采用完整 authority 并限制本机端口', () => {
    for (const authority of ['127.0.0.1:3080', 'LOCALHOST:3080', '[::1]:3080']) {
        assert.equal(isTrustedHostHeader(authority, hostPort, []), true, authority);
    }
    for (const authority of [undefined, '', '127.0.0.1', 'localhost:3081', '[::1]:443', 'other.local',
        ' localhost:3080', 'localhost:3080\t', 'localhost:3080\n', '127.0.0.1@localhost:3080',
        'localhost:3080/path', 'localhost:3080\\', 'localhost:65536', '[::1', 'localhost:03080', 'local_host:3080']) {
        assert.equal(isTrustedHostHeader(authority, hostPort, []), false, authority);
    }
    assert.equal(isTrustedHostHeader('localhost', undefined, []), true);
    assert.equal(isTrustedHostHeader('localhost', 80, []), true);
    assert.equal(isTrustedHostHeader('[::1]', 443, []), true);
    assert.equal(isTrustedHostHeader('localhost:443', hostPort, ['localhost:443']), false);
    const trusted = ['Example.Local:8443', 'dns.local'];
    for (const authority of ['example.local:8443', 'dns.local', 'dns.local:80', 'dns.local:443']) {
        assert.equal(isTrustedHostHeader(authority, hostPort, trusted), true, authority);
    }
    for (const authority of ['example.local', 'example.local:443', 'dns.local:8443', 'example.local.evil:8443']) {
        assert.equal(isTrustedHostHeader(authority, hostPort, trusted), false, authority);
    }
});

test('仅将已绑定的合法本机 HTTP 来源加入嵌入来源', () => {
    assert.equal(getLocalDshOrigin({ getOrigin: () => 'http://127.0.0.1:31419' }), 'http://127.0.0.1:31419');
    assert.equal(getLocalDshOrigin({ getOrigin: () => 'http://localhost:80' }), 'http://localhost:80');
    assert.equal(getLocalDshOrigin({ getOrigin() { throw new Error('未绑定'); } }), undefined);
    for (const origin of ['http://localhost:3080/', 'http://localhost:65536', 'http://localhost:03080',
        'https://127.0.0.1:3080', 'http://evil.local:3080']) {
        assert.equal(getLocalDshOrigin({ getOrigin: () => origin }), undefined);
    }
});

function mountRoutes(port, runtime, trustedHosts = [], options = {}) {
    const routes = [];
    const webServer = {
        ...options,
        get port() { return port(); },
        register(route) {
            routes.push(route);
            return () => routes.splice(routes.indexOf(route), 1);
        }
    };
    const dispose = [...registerWebProxy(webServer, runtime, trustedHosts)];
    const dispatch = (req, res) => {
        // 按 DSH 实际协议，先规范化 URL，再精确匹配或在前缀后补斜杠匹配。
        const { pathname } = new URL(req.url, 'http://placeholder');
        const route = routes.find(route => route.kind === 'exact' && pathname === route.path) ??
            routes.find(route => route.kind === 'prefix' && (pathname === route.path || pathname.startsWith(route.path + '/')));
        if (route) return route.handler(req, res);
        res.writeHead(404).end();
    };
    return { routes, dispose, dispatch };
}

async function dispatchMock(route, url, { method = 'GET', headers, body } = {}) {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), {
        url, method, headers: { host, ...headers }
    });
    const res = Object.assign(new EventEmitter(), {
        headers: {},
        setHeader(name, value) { this.headers[name] = value; },
        writeHead(code, headers) { this.code = code; Object.assign(this.headers, headers); return this; },
        end(body) { this.body = body; }
    });
    await route(req, res);
    return { code: res.code, headers: res.headers, body: res.body && JSON.parse(res.body) };
}

test('代理入口保留查询，校验 Host，并在连接守护进程前拒绝 MCP 和路径穿越', async () => {
    const { routes, dispose, dispatch } = mountRoutes(() => hostPort, { connect() { assert.fail('不应连接上游'); } });
    assert.deepEqual(routes.map(({ kind, path }) => [kind, path]), [
        ['exact', '/branch-lens'], ['exact', '/branch-lens/'], ['prefix', '/branch-lens']
    ]);
    const redirect = await dispatchMock(dispatch, '/branch-lens?mode=chronicle');
    assert.equal(redirect.code, 302);
    assert.equal(redirect.headers.Location, './branch-lens/?mode=chronicle');
    assert.deepEqual((await dispatchMock(dispatch, '/branch-lens/', { headers: { host: 'outside.local' } })).body,
        { error: '不被信任的 Host' });
    const { handler } = routes.at(-1);
    for (const url of ['/branch-lens/api/mcp', '/branch-lens/api/mcp/tasks', '/branch-lens/../api/mcp/tasks',
        '/branch-lens/path/%2e%2e/api/mcp/tasks', '/branch-lens/api/%6Dcp/tasks', '/branch-lens/api%252fmcp/tasks',
        '/branch-lens/api//mcp/tasks', '/branch-lens/api/./mcp/tasks']) {
        const response = await dispatchMock(handler, url);
        assert.equal(response.code, 403, url);
        assert.deepEqual(response.body, blocked);
    }
    assert.equal((await dispatchMock(dispatch, '/branch-lens/path/../api/mcp/tasks')).code, 403);
    assert.equal((await dispatchMock(dispatch, '/branch-lens/../api/mcp/tasks')).code, 404);
    for (const url of ['/branch-lens/api/dsh/register-origin', '/branch-lens/api/dsh/%72egister-origin']) {
        const { code, body } = await dispatchMock(handler, url, { method: 'POST' });
        assert.deepEqual([code, body], [403, { error: 'DSH 来源登记仅允许插件直连枝镜' }]);
    }
    dispose.forEach(remove => remove());
    assert.equal(routes.length, 0);
});

async function reuseRuntime(t, getExtraOrigin, respond = () => new Response(null, { status: 204 })) {
    const dataHome = await mkdtemp(path.join(os.tmpdir(), 'bl-dsh-register-'));
    t.after(() => rm(dataHome, { recursive: true, force: true }));
    const info = { ...health, startedAt: new Date().toISOString(), apiLevel: API_LEVEL };
    const ready = { ...info, ok: true, dataHome, name: 'branch-lens' };
    const setPid = async pid => {
        await writeFile(path.join(dataHome, 'runtime.json'), JSON.stringify({ ...info, pid, token: 'fixture' }));
        ready.pid = pid;
    };
    await setPid(process.pid);
    const upstream = `http://127.0.0.1:${info.port}`;
    const registrations = [];
    let healthRequests = 0;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url === upstream + '/api/health') {
            healthRequests++;
            return Response.json(ready);
        }
        registrations.push({ url, options, pid: ready.pid });
        return respond();
    });
    const runtime = createRuntime(resolveConfig(Config({ dataHome, autoStart: false })), getExtraOrigin);
    const origins = () => registrations.map(({ options }) => JSON.parse(options.body).origin);
    return { runtime, setPid, registrations, origins, upstream, healthRequests: () => healthRequests };
}

test('健康缓存跨并发请求复用，TTL、运行记录变化或显式失效后重探', async t => {
    const { runtime, setPid, healthRequests } = await reuseRuntime(t, () => undefined);
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const connections = await Promise.all(Array.from({ length: 30 }, () => runtime.connect()));
    assert.ok(connections.every(result => result.pid === process.pid));
    assert.equal(healthRequests(), 1);
    now += 9999;
    await runtime.connect();
    assert.equal(healthRequests(), 1);
    now++;
    await runtime.connect();
    assert.equal(healthRequests(), 2);
    await setPid(process.ppid);
    assert.equal((await runtime.connect()).pid, process.ppid);
    assert.equal(healthRequests(), 3);
    runtime.invalidate();
    await runtime.connect();
    assert.equal(healthRequests(), 4);
});

test('沿用默认数据目录，忙态探活向上传递且保留运行记录', async t => {
    const dataHome = await mkdtemp(path.join(os.tmpdir(), 'bl-dsh-default-home-'));
    const previous = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = dataHome;
    t.after(async () => {
        if (previous === undefined) delete process.env.BRANCH_LENS_HOME;
        else process.env.BRANCH_LENS_HOME = previous;
        await rm(dataHome, { recursive: true, force: true });
    });
    const file = path.join(dataHome, 'runtime.json');
    const info = { ...health, pid: process.pid, startedAt: new Date().toISOString(), token: 'test-token' };
    await writeFile(file, JSON.stringify(info));
    let busy = true;
    const fetch = t.mock.method(globalThis, 'fetch', async () => {
        if (busy) throw new DOMException('测试探活超时', 'TimeoutError');
        return Response.json({ ...info, name: 'branch-lens', ok: true, apiLevel: API_LEVEL, dataHome });
    });
    const runtime = createRuntime(resolveConfig(Config({ autoStart: true, port: 14951 })), () => undefined);
    await assert.rejects(runtime.connect(), { name: 'RuntimeBusyError', pid: process.pid, message: /枝镜服务当前正忙/ });
    assert.equal(fetch.mock.callCount(), 1);
    busy = false;
    assert.equal((await runtime.connect()).pid, info.pid);
    assert.equal(fetch.mock.callCount(), 2);
});

test('被动请求在离线时返回空 204，兼容旧连接接口', async t => {
    const dataHome = await mkdtemp(path.join(os.tmpdir(), 'bl-dsh-passive-'));
    t.after(() => rm(dataHome, { recursive: true, force: true }));
    const runtime = createRuntime(resolveConfig(Config({ dataHome, autoStart: true, port: 14950 })), () => undefined);
    const connect = t.mock.method(runtime, 'connect', () => assert.fail('被动请求不能触发启动连接'));
    const headers = { 'x-branch-lens-passive': '1' };
    for (const instance of [runtime, { async connect() { throw new Error('服务未运行'); } }]) {
        const { dispatch } = mountRoutes(() => hostPort, instance);
        const response = await dispatchMock(dispatch, '/branch-lens/dsh/status', { headers });
        assert.deepEqual(response, { code: 204, headers: {}, body: undefined });
    }
    assert.equal(connect.mock.callCount(), 0);
});

test('在线被动请求转发且移除被动头，上游断连使下一次请求重新探活', async t => {
    const { runtime, healthRequests } = await reuseRuntime(t, () => undefined);
    let outgoing;
    const upstream = t.mock.method(http, 'request', (_opts, receive) => {
        outgoing = new PassThrough();
        outgoing.resume();
        receive(Object.assign(Readable.from([]), { statusCode: 200, headers: {} }));
        return outgoing;
    });
    syncBuiltinESMExports();
    t.after(() => {
        upstream.mock.restore();
        syncBuiltinESMExports();
    });
    const { dispatch } = mountRoutes(() => hostPort, runtime);
    const response = await dispatchMock(dispatch, '/branch-lens/api/config', { headers: { 'x-branch-lens-passive': '1', accept: 'application/json' } });
    assert.equal(response.code, 200);
    assert.deepEqual(upstream.mock.calls[0].arguments[0].headers, { accept: 'application/json' });
    assert.equal(healthRequests(), 1);
    const failed = new Promise(resolve => outgoing.once('error', resolve));
    outgoing.destroy(Object.assign(new Error('上游断开'), { code: 'ECONNRESET' }));
    await failed;
    await dispatchMock(dispatch, '/branch-lens/dsh/status');
    assert.equal(healthRequests(), 2);
});

test('复用健康 4950 后自动报备，并发及后续请求去重，PID 更换后重新报备', async t => {
    const origin = 'http://127.0.0.1:57560';
    const alias = 'http://localhost:57560';
    let bothConnected;
    const connecting = new Promise(resolve => { bothConnected = resolve; });
    let getOriginCalls = 0;
    let finish;
    const response = new Promise(resolve => { finish = resolve; });
    const { runtime, registrations, origins, setPid, upstream } = await reuseRuntime(t, () => {
        if (++getOriginCalls === 2) bothConnected();
        return origin;
    }, () => response.then(() => new Response(null, { status: 204 })));
    const invalid = ['https://localhost:57560', `${origin},${alias}`, 'http://localhost:057560', 'http://evil.local:57560'];
    const connections = Promise.all([runtime.connect(false, alias, ...invalid), runtime.connect(false, alias, origin)]);
    await connecting;
    finish();
    assert.deepEqual((await connections).map(h => h.pid), [process.pid, process.pid]);
    await runtime.connect(false, alias);
    assert.deepEqual(origins(), [origin, alias]);
    for (const { url, options } of registrations) {
        assert.equal(url, upstream + '/api/dsh/register-origin');
        assert.equal(options.method, 'POST');
        assert.deepEqual(options.headers, { 'Content-Type': 'application/json' });
        assert.equal(options.redirect, 'error');
        assert.ok(options.signal instanceof AbortSignal);
    }
    await setPid(process.ppid);
    assert.equal((await runtime.connect(false, alias)).pid, process.ppid);
    assert.deepEqual(origins(), [origin, alias, origin, alias]);
});

test('DSH 缺少 getOrigin 时使用已校验的本机 Host，远程 Host 和非 HTTP 来源不报备', async t => {
    const remote = 'workbench.example:8443';
    const { runtime, origins } = await reuseRuntime(t, () => undefined);
    const { dispatch } = mountRoutes(() => hostPort, runtime, [remote]);
    const status = '/branch-lens/dsh/status';
    for (const host of [remote, `[::1]:${hostPort}`]) {
        assert.equal((await dispatchMock(dispatch, status, { headers: { host } })).code, 200);
    }
    const secure = mountRoutes(() => hostPort, runtime, [], { protocol: 'https:' });
    assert.equal((await dispatchMock(secure.dispatch, status)).code, 200);
    assert.deepEqual(origins(), []);
    assert.equal((await dispatchMock(dispatch, status, { headers: { host: 'localhost:65536' } })).code, 403);
    assert.equal((await dispatchMock(dispatch, status, { headers: { host: `LOCALHOST:${hostPort}` } })).code, 200);
    assert.deepEqual(origins(), [`http://localhost:${hostPort}`]);
    assert.equal((await dispatchMock(dispatch, status)).code, 200);
    assert.deepEqual(origins(), [`http://localhost:${hostPort}`, `http://${host}`]);
});

test('来源登记 404 不阻断代理，同一 PID 拒绝一次后跳过其他来源', async t => {
    const origin = 'http://127.0.0.1:3080';
    const { runtime, setPid, origins } = await reuseRuntime(t, () => origin, () => new Response(null, { status: 404 }));
    const { dispatch } = mountRoutes(() => hostPort, runtime);
    const status = '/branch-lens/dsh/status';
    const alias = { headers: { host: `localhost:${hostPort}` } };
    const responses = await Promise.all([dispatchMock(dispatch, status, alias), dispatchMock(dispatch, status)]);
    assert.deepEqual(responses.map(({ code }) => code), [200, 200]);
    assert.equal((await dispatchMock(dispatch, status, alias)).body.port, 4950);
    assert.deepEqual(origins(), [origin]);
    await setPid(process.ppid);
    assert.equal((await dispatchMock(dispatch, status, alias)).code, 200);
    assert.deepEqual(origins(), [origin, origin]);
});

test('来源登记临时 HTTP 失败和网络异常不阻断连接，下次连接重试', async t => {
    const origin = 'http://localhost:57560';
    let attempts = 0;
    const { runtime, origins } = await reuseRuntime(t, () => origin, () => {
        switch (++attempts) {
            case 1: return new Response(null, { status: 503 });
            case 2: throw new TypeError('连接中断');
            default: return new Response(null, { status: 204 });
        }
    });
    for (let i = 0; i < 4; i++) assert.equal((await runtime.connect()).port, 4950);
    assert.deepEqual(origins(), [origin, origin, origin]);
});

async function workspaces(t) {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'bl-dsh-sync-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const plain = path.join(root, '非 Git');
    const git = path.join(root, 'git');
    const alias = path.join(root, 'alias');
    await mkdir(plain);
    await mkdir(git);
    await symlink(git, alias, 'junction');
    execFileSync('git', ['init', '-q', git]);
    return { root, plain, git, alias };
}

test('测试路由层的状态、工作区校验、真实路径去重和切换结果', async t => {
    const { root, plain, git, alias } = await workspaces(t);
    let activeRepoPath = '/previous';
    let offline = false;
    const { dispatch } = mountRoutes(() => hostPort, {
        async connect() {
            if (offline) throw new Error('服务未运行');
            return { ...health, activeRepoPath };
        }
    });
    const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(options.method, 'POST');
        if (url === 'http://127.0.0.1:4950/api/repo/dsh-context') return new Response(null, { status: 404 });
        assert.equal(url, 'http://127.0.0.1:4950/api/repo/select');
        const { repoPath } = JSON.parse(options.body);
        if (repoPath === plain) return Response.json({}, { status: 400 });
        assert.equal(repoPath, git);
        activeRepoPath = repoPath;
        return Response.json({ repoPath });
    });
    const status = () => dispatchMock(dispatch, '/branch-lens/dsh/status');
    const sync = (repoPath, headers) => dispatchMock(dispatch, '/branch-lens/dsh/sync-repo', {
        method: 'POST', headers, body: JSON.stringify({ repoPath })
    });
    assert.deepEqual((await status()).body, { ok: true, ...health, url: 'http://127.0.0.1:4950', activeRepoPath });
    assert.equal((await sync(git, { 'sec-fetch-site': 'same-site' })).code, 403);
    assert.equal((await sync(git, { origin: 'http://127.0.0.1:3081' })).code, 403);
    assert.equal((await sync(git, { origin: 'https://127.0.0.1:3080' })).code, 403);
    assert.equal((await sync('../relative')).code, 400);
    assert.equal((await sync('/' + '长'.repeat(4097))).code, 400);
    assert.equal((await sync('/' + '长'.repeat(16000))).code, 413);
    assert.equal((await sync(path.join(root, 'missing'))).code, 400);
    assert.equal(upstream.mock.callCount(), 0);
    assert.deepEqual((await sync(plain)).body, { ok: false, skipped: true, reason: 'not-git-repo', activeRepoPath: '/previous' });
    assert.deepEqual((await sync(alias, { 'sec-fetch-site': 'same-origin', origin: `http://${host}` })).body,
        { ok: true, switched: true, activeRepoPath: git });
    assert.deepEqual((await sync(git, { 'sec-fetch-site': 'none' })).body, { ok: true, switched: false, activeRepoPath: git });
    assert.deepEqual(upstream.mock.calls.map(call => new URL(call.arguments[0]).pathname), [
        '/api/repo/dsh-context', '/api/repo/select',
        '/api/repo/dsh-context', '/api/repo/select',
        '/api/repo/dsh-context'
    ]);
    offline = true;
    const down = await status();
    assert.equal(down.code, 503);
    assert.deepEqual(down.body, { ok: false, error: '枝镜服务暂不可用：服务未运行' });
});

test('新版同步接口优先转发完整上下文和非 Git 状态，支持仅更新会话，只有 404 会退回选仓', async t => {
    const { plain, git, alias } = await workspaces(t);
    const runtime = { async connect() { return { ...health, activeRepoPath: git }; } };
    const connect = t.mock.method(runtime, 'connect');
    const { dispatch } = mountRoutes(() => hostPort, runtime);
    const context = { cwd: plain, sessionId: 's-1', sessionTitle: '执行任务', workspaceId: 'w-1', workspaceTitle: '默认工作区' };
    const reply = { ok: true, isGitRepo: false, hasGitCommits: false, tree: { repoPath: plain, branches: [] } };
    let status = 200;
    const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url, 'http://127.0.0.1:4950/api/repo/dsh-context');
        assert.equal(options.method, 'POST');
        return Response.json(status === 200 ? reply : { error: '目录无效' }, { status });
    });
    const sync = payload => dispatchMock(dispatch, '/branch-lens/dsh/sync-repo', {
        method: 'POST', headers: { origin: `http://${host}` }, body: JSON.stringify(payload)
    });
    for (const invalid of [null, [], { cwd: '../relative', repoPath: git }, { cwd: `${plain}\0` },
        { cwd: '/' + 'x'.repeat(4096) }, { sessionId: 12 }]) {
        assert.equal((await sync(invalid)).code, 400);
    }
    assert.equal(connect.mock.callCount(), 0);
    assert.equal(upstream.mock.callCount(), 0);
    assert.deepEqual((await sync({ ...context, repoPath: git })).body, reply);
    assert.deepEqual(JSON.parse(upstream.mock.calls.at(-1).arguments[1].body), context);
    await sync({ repoPath: alias });
    assert.deepEqual(JSON.parse(upstream.mock.calls.at(-1).arguments[1].body), { cwd: git });
    await sync({ sessionId: 's-2', sessionTitle: '继续执行' });
    assert.deepEqual(JSON.parse(upstream.mock.calls.at(-1).arguments[1].body), { sessionId: 's-2', sessionTitle: '继续执行' });
    status = 400;
    const rejected = await sync(context);
    assert.equal(rejected.code, 400);
    assert.deepEqual(rejected.body, { error: '目录无效' });
    status = 404;
    assert.deepEqual((await sync({ sessionId: 's-3' })).body, { ok: true, switched: false, activeRepoPath: git });
    assert.equal(upstream.mock.callCount(), 5);
});

async function listen(t, server) {
    t.after(() => {
        if (!server.listening) return;
        server.closeAllConnections();
        return new Promise(resolve => server.close(resolve));
    });
    try {
        await once(server.listen(0, '127.0.0.1'), 'listening');
        return server.address().port;
    } catch (error) {
        if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
        t.skip('沙箱禁止监听本机端口');
    }
}

test('通用代理写操作在连接上游前拒绝跨站来源', async () => {
    const { dispatch } = mountRoutes(() => hostPort, { connect() { assert.fail('不应连接上游'); } });
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const response = await dispatchMock(dispatch, '/branch-lens/api/repo/session/auto-login', {
            method, headers: { origin: 'https://evil.example' }
        });
        assert.deepEqual([response.code, response.body], [403, { error: '禁止跨站请求访问枝镜接口' }]);
    }
    assert.equal((await dispatchMock(dispatch, '/branch-lens/api/tasks', {
        method: 'POST', headers: { 'sec-fetch-site': 'same-site' }
    })).code, 403);
});

test('请求转发时去掉 DSH Cookie，并只对已校验的写请求移除来源头', async t => {
    const upstream = t.mock.method(http, 'request', () => new PassThrough());
    syncBuiltinESMExports();
    t.after(() => {
        upstream.mock.restore();
        syncBuiltinESMExports();
    });
    const trustedHost = 'workbench.example:8443';
    const { dispatch } = mountRoutes(() => hostPort, { async connect() { return health; } }, [trustedHost]);
    const headers = { host: trustedHost, origin: `https://${trustedHost}`, 'sec-fetch-site': 'same-origin', cookie: 'dsh=session' };
    await dispatchMock(dispatch, '/branch-lens/api/repo/session/auto-login', {
        method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}'
    });
    await dispatchMock(dispatch, '/branch-lens/api/health', { headers });
    assert.equal(upstream.mock.callCount(), 2);
    const [write, read] = upstream.mock.calls.map(call => call.arguments[0]);
    assert.equal(write.hostname, '127.0.0.1');
    assert.deepEqual(write.headers, { 'content-type': 'application/json' });
    assert.deepEqual(read.headers, { origin: headers.origin, 'sec-fetch-site': 'same-origin' });
});

function incoming(port, pathname, options = {}) {
    return new Promise((resolve, reject) => {
        const req = request({ hostname: '127.0.0.1', port, path: pathname, ...options }, resolve);
        req.on('error', reject);
        req.end(options.body);
    });
}

test('实际 HTTP 同源代理透传 HTML、方法、请求体和 SSE，并回收断开的上游', { timeout: 10000 }, async t => {
    let sse;
    let sseClosed;
    let activeRepoPath = '/previous';
    const upstream = createServer(async (req, res) => {
        if (req.url === '/api/events') {
            sse = res;
            sseClosed = once(res, 'close');
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.write('event: ready\ndata: 1\n\n');
        } else if (req.url === '/api/echo?value=%E4%B8%AD' || req.url === '/api/repo/session/auto-login') {
            assert.equal(req.headers.cookie, undefined);
            assert.equal(req.headers.origin, undefined);
            assert.equal(req.headers['sec-fetch-site'], undefined);
            res.writeHead(201, { 'Content-Type': 'application/json', 'X-Trace': 'upstream' });
            res.end(JSON.stringify({ method: req.method, type: req.headers['content-type'], body: await text(req) }));
        } else if (req.url === '/api/repo/dsh-context') {
            const { cwd, sessionId } = JSON.parse(await text(req));
            if (sessionId) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, isGitRepo: false, hasGitCommits: false, tree: { repoPath: cwd, branches: [] } }));
            } else res.writeHead(404).end();
        } else if (req.url === '/api/repo/select') {
            assert.equal(req.method, 'POST');
            const { repoPath } = JSON.parse(await text(req));
            try {
                activeRepoPath = execFileSync('git', ['-C', repoPath, 'rev-parse', '--show-toplevel'],
                    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ repoPath: activeRepoPath }));
            } catch {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end('{}');
            }
        } else {
            assert.equal(req.url, '/?host=harness-page');
            assert.equal(req.headers.cookie, undefined);
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY',
                'Content-Security-Policy': "frame-ancestors 'none'"
            });
            res.end('<!doctype html><title>枝镜</title>');
        }
    });
    const upstreamPort = await listen(t, upstream);
    if (upstreamPort === undefined) return;
    let proxyPort;
    const trustedHost = 'workbench.example:8443';
    const { dispatch } = mountRoutes(() => proxyPort, {
        async connect() { return { ...health, port: upstreamPort, activeRepoPath }; }
    }, [trustedHost]);
    proxyPort = await listen(t, createServer(dispatch));
    if (proxyPort === undefined) return;

    const redirect = await incoming(proxyPort, '/branch-lens');
    assert.equal(redirect.statusCode, 302);
    assert.equal(redirect.headers.location, './branch-lens/');
    redirect.resume();
    const html = await incoming(proxyPort, '/branch-lens/?host=harness-page', { headers: { cookie: 'dsh=session' } });
    assert.equal(html.statusCode, 200);
    assert.equal(html.headers['content-security-policy'], "frame-ancestors 'self'");
    assert.equal(html.headers['x-frame-options'], undefined);
    assert.match(await text(html), /<title>枝镜<\/title>/);
    const echo = await incoming(proxyPort, '/branch-lens/api/echo?value=%E4%B8%AD', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"x":1}'
    });
    assert.equal(echo.statusCode, 201);
    assert.equal(echo.headers['x-trace'], 'upstream');
    assert.deepEqual(JSON.parse(await text(echo)), { method: 'POST', type: 'application/json', body: '{"x":1}' });
    const autoLogin = await incoming(proxyPort, '/branch-lens/api/repo/session/auto-login', {
        method: 'POST', headers: {
            host: trustedHost, origin: `https://${trustedHost}`, 'sec-fetch-site': 'same-origin',
            cookie: 'dsh=session', 'Content-Type': 'application/json'
        }, body: '{"ref":"main"}'
    });
    assert.equal(autoLogin.statusCode, 201);
    assert.deepEqual(JSON.parse(await text(autoLogin)), { method: 'POST', type: 'application/json', body: '{"ref":"main"}' });
    const mcp = await incoming(proxyPort, '/branch-lens/api/mcp/tasks');
    assert.equal(mcp.statusCode, 403);
    assert.deepEqual(JSON.parse(await text(mcp)), blocked);
    const traversal = await incoming(proxyPort, '/branch-lens/sub/../api/mcp/tasks');
    assert.equal(traversal.statusCode, 403);
    assert.deepEqual(JSON.parse(await text(traversal)), blocked);

    const { plain, git } = await workspaces(t);
    const sync = payload => incoming(proxyPort, '/branch-lens/dsh/sync-repo', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
        body: JSON.stringify(payload)
    });
    const nonGit = await sync({ cwd: plain, sessionId: 'session-1' });
    assert.equal(nonGit.statusCode, 200);
    assert.deepEqual(JSON.parse(await text(nonGit)),
        { ok: true, isGitRepo: false, hasGitCommits: false, tree: { repoPath: plain, branches: [] } });
    const skipped = await sync({ repoPath: plain });
    assert.equal(skipped.statusCode, 200);
    assert.deepEqual(JSON.parse(await text(skipped)), { ok: false, skipped: true, reason: 'not-git-repo', activeRepoPath: '/previous' });
    const switched = await sync({ repoPath: git });
    assert.equal(switched.statusCode, 200);
    assert.deepEqual(JSON.parse(await text(switched)), { ok: true, switched: true, activeRepoPath: git });

    const stream = await incoming(proxyPort, '/branch-lens/api/events');
    assert.equal(stream.headers['content-type'], 'text/event-stream');
    assert.equal(String((await once(stream, 'data'))[0]), 'event: ready\ndata: 1\n\n');
    sse.write('event: live\ndata: 2\n\n');
    assert.equal(String((await once(stream, 'data'))[0]), 'event: live\ndata: 2\n\n');
    stream.destroy();
    await sseClosed;
    assert.equal(sse.writableFinished, false);
});
