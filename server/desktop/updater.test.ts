import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import { register } from '../http/routes/desktop.js';
import type { DesktopUpdatePhase } from '../types.js';
import { createDesktopNative, desktopBundleId, execNative } from './native.js';
import { checkForDesktopUpdate, compareVersions, createDesktopUpdater, currentDesktopVersion, isAllowedUpdateUrl } from './updater.js';

const exec = promisify(execFile);
const tag = 'v0.4.0';
const version = tag.slice(1);
const dmgName = `BranchLens-${version}-arm64.dmg`;
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function env(t: TestContext, key: string, value: string) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
}

async function fixture(t: TestContext) {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'branch-lens-updater-test-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    env(t, 'BRANCH_LENS_HOME', root);
    env(t, 'BRANCH_LENS_UPDATE_ALLOW_LOOPBACK', '1');
    env(t, 'BRANCH_LENS_UPDATE_NO_RELAUNCH', '1');
    env(t, 'BRANCH_LENS_CURRENT_VERSION_OVERRIDE', '0.3.9');
    env(t, 'BRANCH_LENS_APP_BUNDLE', '');
    return root;
}

async function serve(t: TestContext, handler: RequestListener) {
    const server = createServer(handler);
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    t.after(() => new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
    }));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    return `http://127.0.0.1:${addr.port}`;
}

async function appFixture(app: string, bundleId = desktopBundleId, payload = '新版本') {
    await mkdir(path.join(app, 'Contents'), { recursive: true });
    await writeFile(path.join(app, 'Contents', 'Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict>
      <key>CFBundleIdentifier</key><string>${bundleId}</string>
    </dict></plist>`);
    await writeFile(path.join(app, 'Contents', 'payload'), payload);
}

async function waitFor(updater: ReturnType<typeof createDesktopUpdater>, phase: DesktopUpdatePhase) {
    const deadline = Date.now() + 10_000;
    let state = await updater.status();
    while (state.phase !== phase && state.phase !== 'error' && Date.now() < deadline) {
        await delay(20);
        state = await updater.status();
    }
    assert.equal(state.phase, phase, JSON.stringify(state));
    return state;
}

test('SemVer 比较主次修订、预发布、数字与构建版本', () => {
    const precedence = ['0.3.8', '0.3.9', '0.4.0-alpha', '0.4.0-alpha.1', '0.4.0-alpha.beta', '0.4.0-beta.2',
        '0.4.0-beta.11', '0.4.0-rc.1', '0.4.0', '0.10.0', '1.0.0'];
    for (let i = 1; i < precedence.length; i++) {
        assert.ok(compareVersions(precedence[i - 1], precedence[i]) < 0);
        assert.ok(compareVersions(precedence[i], precedence[i - 1]) > 0);
    }
    assert.equal(compareVersions('0.4.0+foo', '0.4.0+bar'), 0);
    for (const invalid of ['1.0', 'v1.0.0', '0.04.0', '0.4.0-rc.01', '0.4.0\n', '../../evil']) {
        assert.throws(() => compareVersions(invalid, '0.4.0'), /SemVer/);
    }
});

test('安装包域名、仓库路径、协议和显式本机开关', t => {
    env(t, 'BRANCH_LENS_UPDATE_ALLOW_LOOPBACK', '');
    for (const url of [
        'https://github.com/AlgernonStephen/branch-lens/releases/download/v0.4.0/BranchLens.dmg',
        'https://objects.githubusercontent.com/test', 'https://release-assets.githubusercontent.com/test'
    ]) assert.equal(isAllowedUpdateUrl(url), true, url);
    for (const url of [
        'https://evil.example/BranchLens.dmg', 'http://github.com/AlgernonStephen/branch-lens/test',
        'https://github.com/AlgernonStephen/branch-lens-other/test', 'https://github.com:444/AlgernonStephen/branch-lens/test',
        'https://github.com/AlgernonStephen/branch-lens/../other/test', 'https://github.com@evil.example/foo',
        'file:///etc/passwd', 'http://127.0.0.1:49185/feed'
    ]) assert.equal(isAllowedUpdateUrl(url), false, url);
    process.env.BRANCH_LENS_UPDATE_ALLOW_LOOPBACK = '1';
    assert.equal(isAllowedUpdateUrl('http://127.0.0.1:49185/feed'), true);
    assert.equal(isAllowedUpdateUrl('http://localhost:49185/feed'), true);
    assert.equal(isAllowedUpdateUrl('http://127.1:49185/feed'), false);
    assert.equal(isAllowedUpdateUrl('http://localhost/feed'), false);
});

test('GET 检查解析直接清单、优先清单资产、校验文件回退与 404', async t => {
    await fixture(t);
    const hash = 'ab'.repeat(32);
    let base = '';
    const manifest = () => ({
        version, tag, publishedAt: '2026-01-01T00:00:00.000Z', notes: '清单发布说明',
        url: base + '/app.dmg', sha256: hash, size: 10_000
    });
    base = await serve(t, (req, res) => {
        switch (req.url) {
            case '/manifest': return res.end(JSON.stringify(manifest()));
            case '/bad-manifest': return res.end('无效清单');
            case '/old-manifest': return res.end(JSON.stringify({ ...manifest(), version: '0.3.8' }));
            case '/sha256': return res.end(`${hash.toUpperCase()}  ${dmgName}\n`);
            case '/release':
            case '/fallback':
            case '/stale':
            case '/no-manifest': return res.end(JSON.stringify({
                tag_name: tag, html_url: base + '/release-page', body: '发布页说明', published_at: '2026-02-01T00:00:00.000Z',
                assets: [
                    ...(req.url === '/no-manifest' ? [] : [{ name: 'latest-mac.json', browser_download_url: base +
                        (req.url === '/release' ? '/manifest' : req.url === '/stale' ? '/old-manifest' : '/bad-manifest') }]),
                    { name: dmgName, browser_download_url: base + '/fallback.dmg', size: 20_000 },
                    { name: dmgName + '.sha256', browser_download_url: base + '/sha256' }
                ]
            }));
            default: res.writeHead(404).end();
        }
    });
    const app = new Hono();
    register(app, { host: 'browser', serverPort: 49185 });
    async function check(feed: string) {
        process.env.BRANCH_LENS_UPDATE_FEED_URL = base + feed;
        const response = await app.request('http://127.0.0.1:49185/api/desktop/update/check');
        assert.equal(response.status, 200);
        return response.json();
    }
    const prior = process.env.BRANCH_LENS_UPDATE_FEED_URL;
    env(t, 'BRANCH_LENS_UPDATE_FEED_URL', prior ?? '');
    const plain = await check('/manifest');
    assert.deepEqual(plain, {
        status: 'available', currentVersion: '0.3.9', latestVersion: version, tag, publishedAt: manifest().publishedAt,
        releaseNotes: '清单发布说明', downloadUrl: base + '/app.dmg', sha256: hash, assetSize: 10_000,
        canAutoInstall: false, message: '发现新版枝镜'
    });
    const release = await check('/release');
    assert.deepEqual(release, { ...plain, releaseUrl: base + '/release-page' });
    for (const route of ['/fallback', '/no-manifest', '/stale']) {
        assert.deepEqual(await check(route), { ...release, downloadUrl: base + '/fallback.dmg', assetSize: 20_000,
            publishedAt: '2026-02-01T00:00:00.000Z', releaseNotes: '发布页说明' });
    }
    assert.match((await check('/missing')).message, /404/);
    assert.equal((await check('/missing')).status, 'error');
    assert.equal((await checkForDesktopUpdate(version, false)).status, 'error');
    process.env.BRANCH_LENS_CURRENT_VERSION_OVERRIDE = version;
    assert.equal((await check('/manifest')).status, 'up-to-date');
    assert.equal((await check('/no-manifest')).status, 'up-to-date');
    process.env.BRANCH_LENS_UPDATE_ALLOW_LOOPBACK = '';
    assert.equal((await check('/manifest')).status, 'error');
});

test('HTTPS 镜像的重定向只访问允许的目标，共享 CDN 的摘要取自发布源', async t => {
    await fixture(t);
    const feed = 'https://mirror.example.org/latest';
    env(t, 'BRANCH_LENS_UPDATE_FEED_URL', feed);
    const downloadUrl = 'https://release-assets.githubusercontent.com/fixture.dmg';
    const sha256 = sha(Buffer.from('发布资产'));
    const requests: string[] = [];
    let redirect = true;
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
        requests.push(url);
        assert.equal(options.redirect, 'manual');
        if (url === feed) return Response.redirect(redirect ? 'https://other.example.org/manifest' : feed + '.json', 307);
        assert.equal(url, feed + '.json');
        return Response.json({ version, url: downloadUrl, sha256 });
    });
    const updater = createDesktopUpdater(createDesktopNative('browser', currentDesktopVersion));
    assert.match((await updater.check()).message, /重定向目标不在允许范围/);
    assert.deepEqual(requests.splice(0), [feed]);
    redirect = false;
    await assert.rejects(updater.install({ latestVersion: version, downloadUrl, sha256: '00'.repeat(32) }), /发布源.*SHA-256/);
    assert.deepEqual(requests, [feed, feed + '.json']);
    assert.equal((await updater.status()).phase, 'error');
});

test('两个同时到达的安装与单独的检查共用一次发布查询和一次下载', async t => {
    const root = await fixture(t);
    let releaseFeed!: () => void;
    let feedStarted!: () => void;
    const started = new Promise<void>(resolve => { feedStarted = resolve; });
    const release = new Promise<void>(resolve => { releaseFeed = resolve; });
    const requests: string[] = [];
    const base = await serve(t, async (req, res) => {
        requests.push(req.url!);
        if (req.url === '/feed') {
            feedStarted();
            await release;
            return res.end(JSON.stringify({ version, url: base + '/dmg', sha256: 'ab'.repeat(32) }));
        }
        res.end('测试数据');
    });
    env(t, 'BRANCH_LENS_UPDATE_FEED_URL', base + '/feed');
    const updater = createDesktopUpdater(createDesktopNative('browser', currentDesktopVersion));
    const checked = updater.check();
    await started;
    const first = updater.install({});
    const second = updater.install({});
    releaseFeed();
    assert.equal((await checked).status, 'available');
    assert.ok((await Promise.all([first, second])).every(s => s.phase === 'downloading'));
    assert.match((await waitFor(updater, 'error')).message, /SHA-256/);
    assert.deepEqual(requests, ['/feed', '/dmg']);
    assert.deepEqual(await readdir(path.join(root, 'updates')), []);
});

test('新服务读到仍在运行的安装器时不重装，退出中断后可重试', async t => {
    const root = await fixture(t);
    const dir = path.join(root, 'updates');
    await mkdir(dir);
    const file = path.join(dir, 'install-result.json');
    const saved = { phase: 'restarting', targetVersion: version, percent: 100, downloadedBytes: 16, totalBytes: 16,
        message: '正在重启', updatedAt: new Date().toISOString() };
    await writeFile(file, JSON.stringify({ ...saved, installerPid: process.pid }));
    const updater = createDesktopUpdater(createDesktopNative('browser', currentDesktopVersion));
    assert.deepEqual(await Promise.all([updater.install({}), updater.install({})]), [saved, saved]);
    await writeFile(file, JSON.stringify({ ...saved, installerPid: 0x7fffffff }));
    assert.match((await updater.status()).message, /安装进程已中断/);
    await assert.rejects(updater.install({ latestVersion: version, downloadUrl: 'file:///tmp/fixture', sha256: 'ab'.repeat(32) }), /下载地址/);
});

test('下载逐跳拒绝越权重定向并限制五跳', async t => {
    const root = await fixture(t);
    const bytes = Buffer.from('用于校验的字节');
    const base = await serve(t, (req, res) => {
        if (req.url === '/bad') return res.writeHead(302, { location: 'https://evil.example/BranchLens.dmg' }).end();
        const hops = Number(req.url?.slice(1));
        if (hops) return res.writeHead(302, { location: `/${hops - 1}` }).end();
        res.end(bytes);
    });
    const native = createDesktopNative('browser', currentDesktopVersion);
    const updater = createDesktopUpdater(native, { run: async () => assert.fail('受拒下载不能挂载') });
    for (const [suffix, error] of [['/bad', /重定向.*允许范围/], ['/6', /重定向次数超限/], ['/5', /SHA-256/]] as const) {
        await updater.install({ latestVersion: version, downloadUrl: base + suffix, sha256: 'ab'.repeat(32) });
        assert.match((await waitFor(updater, 'error')).error!, error);
        assert.deepEqual(await readdir(path.join(root, 'updates')), []);
    }
});

test('原生替换事务：流式进度、重复请求、SHA-256、Bundle ID、备份回滚与手动打开', {
    skip: process.platform !== 'darwin' && '需要 macOS plutil、ditto'
}, async t => {
    const root = await fixture(t);
    const good = path.join(root, 'valid', 'BranchLens.app');
    const bad = path.join(root, 'invalid', 'BranchLens.app');
    const target = path.join(root, "待更新 $枝镜 [1] & '版本'.app");
    await appFixture(good);
    await appFixture(bad, 'com.example.other');
    await appFixture(target, desktopBundleId, '旧版本');
    const data = Buffer.alloc(128 * 1024, 11);
    const hdiutil = path.join(root, 'fake-hdiutil');
    const mountOps = path.join(root, 'mount-ops');
    await writeFile(hdiutil, `#!/bin/sh
set -eu
case "$1" in
  attach) /bin/echo attach >> ${JSON.stringify(mountOps)}; /usr/bin/ditto "${good}" "$5/BranchLens.app";;
  detach) /bin/echo detach >> ${JSON.stringify(mountOps)}; /bin/rm -rf "$3/BranchLens.app";;
esac
`, { mode: 0o700 });
    let failBundle = false;
    let downloadCount = 0;
    let pending: (() => void) | undefined;
    let base = '';
    base = await serve(t, (req, res) => {
        if (req.url === '/manifest') return res.end(JSON.stringify({
            version, tag, url: base + '/slow', sha256: sha(data), size: data.length
        }));
        downloadCount++;
        res.writeHead(200, { 'content-length': data.length });
        if (req.url !== '/slow') return res.end(data);
        res.write(data.subarray(0, data.length / 2));
        pending = () => res.end(data.subarray(data.length / 2));
    });
    env(t, 'BRANCH_LENS_UPDATE_FEED_URL', base + '/manifest');
    const native = createDesktopNative('browser', currentDesktopVersion);
    await native.registerShell(target, 42);
    let manualMount: string | undefined;
    const options = {
        hdiutil,
        run: async (file: string, args: string[]) => {
            if (file === '/usr/bin/open') {
                manualMount = args[0];
                return { stdout: '' };
            }
            if (file === hdiutil && args[0] === 'attach' && failBundle) {
                return execNative('/usr/bin/ditto', [bad, path.join(args[4], 'BranchLens.app')]);
            }
            return execNative(file, args);
        }
    };
    const updater = createDesktopUpdater(native, options);
    const input = { latestVersion: version, downloadUrl: base + '/dmg', sha256: sha(data) };
    await assert.rejects(updater.install({ ...input, sha256: '' }), /SHA-256/);
    await assert.rejects(updater.install({ ...input, latestVersion: '0.3.9' }), /当前已是最新版本/);
    await updater.install({ ...input, sha256: '00'.repeat(32) });
    assert.match((await waitFor(updater, 'error')).message, /SHA-256 完整性校验失败/);
    await assert.rejects(readFile(mountOps), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(target, 'Contents', 'payload'), 'utf8'), '旧版本');

    failBundle = true;
    await updater.install(input);
    assert.match((await waitFor(updater, 'error')).message, /应用标识无效/);
    assert.deepEqual(await readdir(path.join(root, 'updates')), []);
    failBundle = false;
    const downloadsBefore = downloadCount;
    assert.equal((await updater.install({})).phase, 'downloading');
    let streamed = await updater.status();
    for (let attempt = 0; attempt < 100 && !streamed.downloadedBytes; attempt++) {
        await delay(20);
        streamed = await updater.status();
    }
    assert.equal(streamed.phase, 'downloading');
    assert.ok(streamed.downloadedBytes > 0 && streamed.downloadedBytes < data.length);
    assert.equal(streamed.totalBytes, data.length);
    assert.ok(streamed.percent > 0 && streamed.percent < 100);
    assert.equal((await updater.install(input)).phase, 'downloading');
    pending!();
    const completed = await waitFor(updater, 'completed');
    assert.equal(downloadCount, downloadsBefore + 1);
    assert.equal(completed.downloadedBytes, data.length);
    assert.equal(completed.percent, 100);
    assert.equal(await readFile(path.join(target, 'Contents', 'payload'), 'utf8'), '新版本');
    assert.equal((await createDesktopUpdater(native, options).status()).phase, 'completed');

    const brokenDitto = path.join(root, 'broken-ditto');
    const copyProbe = path.join(root, '复制期间的旧版本');
    await writeFile(brokenDitto, `#!/usr/bin/env node
const fs = require('node:fs');
fs.copyFileSync(${JSON.stringify(path.join(target, 'Contents', 'payload'))}, ${JSON.stringify(copyProbe)});
fs.mkdirSync(process.argv[3]);
process.exitCode = 1;
`, { mode: 0o700 });
    await appFixture(target, desktopBundleId, '仍应保留的旧版本');
    const broken = createDesktopUpdater(native, { ...options, ditto: brokenDitto });
    await broken.install({ ...input, sha256: sha(data) + '  ' + dmgName });
    assert.match((await waitFor(broken, 'error')).message, /替换或重启枝镜失败/);
    assert.equal(await readFile(path.join(target, 'Contents', 'payload'), 'utf8'), '仍应保留的旧版本');
    assert.equal(await readFile(copyProbe, 'utf8'), '仍应保留的旧版本');
    assert.ok(!(await readdir(root)).some(name => /\.(?:backup|update)\./.test(name)));

    const browser = createDesktopUpdater(createDesktopNative('browser', currentDesktopVersion), options);
    await browser.install(input);
    await waitFor(browser, 'manual-dmg');
    assert.ok(manualMount);
    await execNative(hdiutil, ['detach', '-force', manualMount]);
    await rm(path.dirname(manualMount), { recursive: true, force: true });

    // 只替换重新打开应用的外部命令，实际 detached 进程、交换、回滚与状态交接全部运行。
    process.env.BRANCH_LENS_UPDATE_NO_RELAUNCH = '0';
    await native.registerShell(target, 0x7fffffff); // 已退出的壳，提供更新接口的共享服务继续工作。
    const open = path.join(root, '模拟启动');
    const launchProbe = path.join(root, '启动记录');
    const modeFile = path.join(root, '启动行为');
    const result = path.join(root, 'updates', 'install-result.json');
    await writeFile(open, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const current = fs.readFileSync(args[2] + '/Contents/payload', 'utf8');
const marker = JSON.parse(fs.readFileSync(${JSON.stringify(result)}, 'utf8'));
fs.writeFileSync(${JSON.stringify(launchProbe)}, JSON.stringify({ args, current, marker, pid: process.ppid }));
const mode = fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8');
if (mode === '移走目标') fs.renameSync(args[2], args[2] + '.moved');
process.exitCode = mode === '成功' ? 0 : 1;
`, { mode: 0o700 });
    for (const mode of ['成功', '启动失败', '移走目标']) {
        await appFixture(target, desktopBundleId, '原件');
        await writeFile(modeFile, mode);
        const detached = createDesktopUpdater(native, { ...options, open });
        await detached.install(input);
        const final = await waitFor(detached, mode === '成功' ? 'completed' : 'error');
        const probe = JSON.parse(await readFile(launchProbe, 'utf8'));
        assert.deepEqual(probe.args, ['-n', '-a', target, '--env', 'BRANCH_LENS_HOME=' + root, '--env', 'BRANCH_LENS_NODE_BIN=' + process.execPath]);
        assert.equal(probe.current, '新版本');
        assert.equal(probe.marker.phase, 'restarting');
        assert.equal(probe.marker.installerPid, probe.pid);
        assert.equal(Object.hasOwn(final, 'installerPid'), false);
        if (mode === '移走目标') {
            const [backup] = (await readdir(root)).filter(name => name.includes('.update.'));
            assert.ok(backup && final.error?.includes(backup));
            assert.equal(await readFile(path.join(root, backup, 'BranchLens.app/Contents/payload'), 'utf8'), '原件');
        } else {
            assert.equal(await readFile(path.join(target, 'Contents/payload'), 'utf8'), mode === '成功' ? '新版本' : '原件');
            assert.ok(!(await readdir(root)).some(name => name.includes('.update.')));
        }
    }
});

async function makeImage(root: string, name: string, id = desktopBundleId): Promise<string> {
    const staging = path.join(root, name);
    const dmg = staging + '.dmg';
    await appFixture(path.join(staging, 'BranchLens.app'), id);
    const options = { env: { ...process.env, LC_ALL: 'C' } };
    try {
        await exec('/usr/bin/hdiutil', ['create', '-srcfolder', staging, '-format', 'UDZO', dmg], options);
    } catch (error) {
        if (!/device not configured|设备未配置/i.test((error as { stderr?: string }).stderr ?? '')) throw error;
        const hybrid = staging + '-raw.dmg';
        await exec('/usr/bin/hdiutil', ['makehybrid', '-hfs', '-o', hybrid, staging], options);
        await exec('/usr/bin/hdiutil', ['convert', hybrid, '-format', 'UDZO', '-o', dmg], options);
    }
    return dmg;
}

test('真实 UDZO DMG 的 SHA-256 错误在挂载前拦截', {
    skip: process.platform !== 'darwin' && '需要 macOS hdiutil'
}, async t => {
    const root = await fixture(t);
    const dmg = await makeImage(root, 'real-dmg');
    await exec('/usr/bin/hdiutil', ['verify', dmg]);
    const bytes = await readFile(dmg);
    const base = await serve(t, (_, res) => res.end(bytes));
    const target = path.join(root, 'target.app');
    await appFixture(target, desktopBundleId, '旧版本');
    const native = createDesktopNative('browser', currentDesktopVersion);
    await native.registerShell(target, undefined);
    const updater = createDesktopUpdater(native, { run: async () => assert.fail('SHA-256 不匹配时不得挂载') });
    await updater.install({ latestVersion: version, downloadUrl: base + '/app.dmg', sha256: '00'.repeat(32) });
    assert.match((await waitFor(updater, 'error')).error!, /SHA-256 完整性校验失败/);
    assert.equal(await readFile(path.join(target, 'Contents', 'payload'), 'utf8'), '旧版本');
    assert.deepEqual(await readdir(path.join(root, 'updates')), []);
});

test('真实本机 HTTP + hdiutil 挂载：Bundle ID 拒绝、成功替换和 ditto 失败回滚', {
    skip: process.platform !== 'darwin' && '需要 macOS hdiutil'
}, async t => {
    const root = await fixture(t);
    const good = await makeImage(root, 'good-dmg');
    const mount = path.join(root, 'probe');
    await mkdir(mount);
    try {
        await exec('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, good], {
            env: { ...process.env, LC_ALL: 'C' }
        });
    } catch (error) {
        const detail = (error as { stderr?: string }).stderr ?? '';
        if (/device not configured|设备未配置/i.test(detail) && process.env.BRANCH_LENS_REQUIRE_REAL_DMG_TEST !== '1') {
            t.skip('当前执行环境无法使用磁盘仲裁，hdiutil attach 返回「设备未配置」');
            return;
        }
        throw error;
    }
    await exec('/usr/bin/hdiutil', ['detach', '-force', mount]);

    const bad = await makeImage(root, 'bad-dmg', 'com.example.other');
    const bytes = { '/good': await readFile(good), '/bad': await readFile(bad) };
    const base = await serve(t, (req, res) => {
        const body = bytes[req.url as keyof typeof bytes];
        if (!body) return res.writeHead(404).end();
        res.writeHead(200, { 'content-length': body.length });
        res.end(body);
    });

    const target = path.join(root, 'target.app');
    await appFixture(target, desktopBundleId, '旧版本');
    const native = createDesktopNative('browser', currentDesktopVersion);
    await native.registerShell(target, undefined);
    const install = (updater: ReturnType<typeof createDesktopUpdater>, url: keyof typeof bytes) =>
        updater.install({ latestVersion: version, downloadUrl: base + url, sha256: sha(bytes[url]) });
    const updater = createDesktopUpdater(native);
    await install(updater, '/bad');
    assert.match((await waitFor(updater, 'error')).error!, /应用标识无效/);
    assert.equal(await readFile(path.join(target, 'Contents', 'payload'), 'utf8'), '旧版本');

    const rollback = createDesktopUpdater(native, { ditto: '/usr/bin/false' });
    await install(rollback, '/good');
    assert.match((await waitFor(rollback, 'error')).error!, /替换或重启枝镜失败/);
    assert.equal(await readFile(path.join(target, 'Contents', 'payload'), 'utf8'), '旧版本');
    await install(updater, '/good');
    assert.equal((await waitFor(updater, 'completed')).downloadedBytes, bytes['/good'].length);
    assert.equal(await readFile(path.join(target, 'Contents', 'payload'), 'utf8'), '新版本');
    assert.ok(!(await readdir(root)).some(name => /\.(?:backup|update)\./.test(name)));
});
