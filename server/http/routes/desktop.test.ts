import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { Hono } from 'hono';
import { createApp } from '../../app.js';
import type { NativeExec } from '../../desktop/native.js';
import { APP_VERSION } from '../../version.js';
import { registerWriteProtection } from '../csrf.js';
import { HttpError } from '../errors.js';
import { register } from './desktop.js';

const port = 49183;
const origin = `http://127.0.0.1:${port}`;
const localhost = `http://localhost:${port}`;
const desktop = '/api/desktop';

async function setup(t: TestContext) {
    const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'branch-lens-desktop-http-')));
    t.after(() => rm(scratch, { recursive: true, force: true }));
    const dataHome = path.join(scratch, 'data');
    for (const [key, value] of Object.entries({
        BRANCH_LENS_HOME: dataHome, BRANCH_LENS_APP_BUNDLE: '', BRANCH_LENS_CURRENT_VERSION_OVERRIDE: '0.3.1-rc.2'
    })) {
        const previous = process.env[key];
        process.env[key] = value;
        t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
    }
    return { scratch, dataHome };
}

function http(platform: NodeJS.Platform, run?: NativeExec) {
    const app = new Hono();
    app.onError((err, c) => {
        if (!(err instanceof HttpError)) throw err;
        return c.json({ error: err.message }, err.status);
    });
    registerWriteProtection(app, [origin, localhost, 'http://127.0.0.1:49184']);
    register(app, { host: 'browser', serverPort: port }, { platform, run });
    const post = (route: string, data?: unknown, headers?: Record<string, string>) => app.request(origin + desktop + route, {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers },
        body: data === undefined ? undefined : JSON.stringify(data)
    });
    return { app, post };
}

test('桌面信息、运行时登记优先级、Bundle ID 和 PID 参数验证', async t => {
    const { scratch, dataHome } = await setup(t);
    const { app, post } = http('darwin', async (file, args) => {
        assert.equal(file, '/usr/bin/plutil');
        return { stdout: await readFile(args.at(-1)!, 'utf8') };
    });
    const read = async () => (await app.request(origin + desktop + '/info')).json();
    assert.deepEqual(await read(), {
        platform: 'darwin', arch: process.arch, shellType: 'browser', appVersion: '0.3.1-rc.2',
        coreVersion: APP_VERSION, nodeVersion: process.versions.node, dataHome, appBundlePath: null,
        packaged: false, canAutoInstall: false
    });
    const fromEnv = path.join(scratch, 'FromEnv.app');
    await mkdir(fromEnv);
    process.env.BRANCH_LENS_APP_BUNDLE = fromEnv;
    assert.equal((await read()).appBundlePath, fromEnv);
    for (const [name, id] of [['BranchLens.app', 'com.branchlens.desktop'], ['Other.app', 'com.example.other']]) {
        await mkdir(path.join(scratch, name, 'Contents'), { recursive: true });
        await writeFile(path.join(scratch, name, 'Contents', 'Info.plist'), JSON.stringify({
            CFBundleIdentifier: id, CFBundleShortVersionString: '0.4.0'
        }));
    }
    const appBundlePath = path.join(scratch, 'BranchLens.app');
    for (const input of [
        { appBundlePath: 'relative.app' }, { appBundlePath: fromEnv },
        { appBundlePath: path.join(scratch, 'Other.app') }, { appBundlePath, shellPid: 0 },
        { appBundlePath, shellPid: 1.1 }, { appBundlePath, shellPid: '42' }
    ]) assert.equal((await post('/register-shell', input)).status, 400);

    const registered = await post('/register-shell', { appBundlePath, shellPid: 42 });
    assert.equal(registered.status, 200);
    assert.equal((await registered.json()).ok, true);
    assert.deepEqual(await read(), {
        platform: 'darwin', arch: process.arch, shellType: 'macos-chrome-shell', appVersion: '0.3.1-rc.2',
        coreVersion: APP_VERSION, nodeVersion: process.versions.node, dataHome, appBundlePath,
        packaged: true, canAutoInstall: true
    });
    process.env.BRANCH_LENS_CURRENT_VERSION_OVERRIDE = '0.3.08';
    assert.equal((await read()).appVersion, '0.4.0');
    const plist = path.join(appBundlePath, 'Contents', 'Info.plist');
    await writeFile(plist, JSON.stringify({
        CFBundleIdentifier: 'com.branchlens.desktop', CFBundleShortVersionString: '0.4.1'
    }));
    const afterUpdate = await read();
    assert.equal(afterUpdate.appVersion, '0.4.1');
    assert.equal(afterUpdate.coreVersion, APP_VERSION);
    await writeFile(plist, JSON.stringify({ CFBundleIdentifier: 'com.example.other', CFBundleShortVersionString: '1.0.0' }));
    const replaced = await read();
    assert.equal(replaced.appVersion, APP_VERSION);
    assert.equal(replaced.canAutoInstall, false);
});

test('原生选择目录、取消、Finder 打开数据目录及非 macOS 响应', async t => {
    const { dataHome, scratch } = await setup(t);
    let cancelled = false;
    const { app, post } = http('darwin', async (file, args) => {
        if (file === '/usr/bin/osascript') {
            assert.equal(args[0], '-e');
            assert.match(args[1], /choose folder with prompt/);
            if (cancelled) throw Object.assign(new Error(), { code: 1, stderr: '(-128)' });
            return { stdout: `${scratch}/\n` };
        }
        assert.equal(file, '/usr/bin/open');
        assert.deepEqual(args, [dataHome]);
        assert.equal((await stat(dataHome)).isDirectory(), true);
        return { stdout: '' };
    });
    assert.deepEqual(await (await post('/pick-folder')).json(), { ok: true, path: `${scratch}/` });
    const sameOrigin = await app.request(localhost + desktop + '/pick-folder', {
        method: 'POST', headers: { 'content-type': 'application/json', origin: localhost, 'sec-fetch-site': 'same-origin' }
    });
    assert.deepEqual(await sameOrigin.json(), { ok: true, path: `${scratch}/` });
    cancelled = true;
    assert.deepEqual(await (await post('/pick-folder')).json(), { ok: true, path: null });
    assert.deepEqual(await (await post('/open-data-dir')).json(), { ok: true, path: dataHome });
    const linux = http('linux');
    for (const route of ['/pick-folder', '/open-data-dir', '/register-shell']) {
        assert.equal((await linux.post(route, {})).status, 501);
    }
});

test('所有桌面接口要求实际监听端口和同源，写操作复用 JSON 保护', async t => {
    await setup(t);
    const { app, post } = http('darwin', async () => assert.fail('拒绝的请求不能启动本机程序'));
    for (const route of ['/pick-folder', '/open-data-dir', '/register-shell', '/update/install']) {
        assert.equal((await post(route, {}, { origin: 'https://example.invalid' })).status, 403);
        assert.equal((await post(route, {}, { origin: 'http://127.0.0.1:49184' })).status, 403);
        assert.equal((await post(route, {}, { origin: localhost })).status, 403);
        assert.equal((await post(route, {}, { 'sec-fetch-site': 'cross-site' })).status, 403);
    }
    assert.equal((await post('/register-shell', {}, { 'content-type': 'text/plain' })).status, 415);
    for (const route of ['/info', '/update/check', '/update/status']) {
        assert.equal((await app.request(localhost + desktop + route, { headers: { origin } })).status, 403);
        assert.equal((await app.request('http://192.0.2.1:' + port + desktop + route)).status, 403);
        assert.equal((await app.request(origin + desktop + route, { headers: { 'sec-fetch-site': 'same-site' } })).status, 403);
    }
    const { app: full, closeChronicleEnrichment } = createApp({ serverPort: port, host: 'desktop' });
    t.after(closeChronicleEnrichment);
    const response = await full.request(origin + desktop + '/update/status', { headers: { origin } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { updatedAt, ...status } = await response.json();
    assert.ok(Number.isFinite(Date.parse(updatedAt)));
    assert.deepEqual(status, { phase: 'idle', downloadedBytes: 0, totalBytes: 0, percent: 0, message: '' });
});

test('本机端口的两个回环地址各自同源，接受 CLI 请求和标准 HTTP 默认端口', async t => {
    await setup(t);
    for (const serverPort of [port, 80]) {
        const { app, closeChronicleEnrichment } = createApp({ serverPort });
        t.after(closeChronicleEnrichment);
        for (const hostname of ['localhost', '127.0.0.1']) {
            const authority = `${hostname}:${serverPort}`;
            const target = new URL(`http://${authority}${desktop}/info`);
            assert.equal((await app.request(target.href)).status, 200);
            assert.equal((await app.request(target.href, { headers: {
                host: authority, origin: target.origin, 'sec-fetch-site': 'same-origin'
            } })).status, 200);
            assert.equal((await app.request(target.href, { headers: { host: 'other.invalid' } })).status, 403);
        }
        if (serverPort !== 80) assert.equal((await app.request(desktop + '/info')).status, 403);
    }
});
