import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
    buildAllowedParentOrigins,
    buildBridgeScript,
    createProxy,
    normalizeLocalOrigin,
    parseExtraParentOrigins,
    resolveDevMode
} from './proxy.js';
import { createApp } from '../app.js';
import type { AppContextOptions } from '../context.js';
import type { PreviewInstance } from '../types.js';

function extractInjectedOrigins(script: string): string[] {
    const match = /const PARENT_ORIGINS = (\[[^\]]*\]);/.exec(script);
    assert.ok(match, '注入脚本应包含 PARENT_ORIGINS 常量定义');
    return JSON.parse(match[1]) as string[];
}

test('resolveDevMode：覆盖 .ts 源码入口、dist/cli.js 入口与显式环境变量三种场景', () => {
    assert.equal(resolveDevMode('file:///workspace/branch-lens/server/cli.ts', {}), true);
    assert.equal(resolveDevMode('/workspace/branch-lens/server/cli.ts', {}), true);
    assert.equal(resolveDevMode('file:///workspace/branch-lens/dist/cli.js', {}), false);
    assert.equal(resolveDevMode('file:///workspace/branch-lens/dist/cli.js', { BRANCH_LENS_DEV: '0' }), false);
    assert.equal(resolveDevMode('file:///workspace/branch-lens/dist/cli.js', { BRANCH_LENS_DEV: '1' }), true);
});

test('createApp 端口契约：未传端口或端口为 0/非法时直接抛出中文错误，不静默回退', () => {
    assert.throws(
        () => createApp(undefined as unknown as AppContextOptions),
        /必须提供实际监听端口/
    );
    assert.throws(
        () => createApp({} as unknown as AppContextOptions),
        /必须提供实际监听端口/
    );
    assert.throws(
        () => createApp({ serverPort: 0 }),
        /必须提供实际监听端口/
    );
    assert.throws(
        () => createApp({ serverPort: -1 }),
        /必须提供实际监听端口/
    );
    assert.throws(
        () => createApp({ serverPort: 65536 }),
        /必须提供实际监听端口/
    );
    assert.throws(
        () => buildAllowedParentOrigins(0),
        /必须提供实际监听端口/
    );
});

test('白名单模式与 BRANCH_LENS_EXTRA_ORIGINS：生产 2 个、开发 4 个、非法环境变量导致启动失败', () => {
    const previousExtra = process.env.BRANCH_LENS_EXTRA_ORIGINS;
    try {
        delete process.env.BRANCH_LENS_EXTRA_ORIGINS;

        // 生产模式：仅包含主端口 2 个 origin
        const prodOrigins = buildAllowedParentOrigins(4955, { devMode: false });
        assert.deepEqual(prodOrigins, [
            'http://127.0.0.1:4955',
            'http://localhost:4955'
        ]);
        const prodScript = buildBridgeScript(prodOrigins);
        assert.deepEqual(extractInjectedOrigins(prodScript), prodOrigins);
        assert.doesNotMatch(prodScript, /postMessage\([^)]*['"]\*['"]\s*\)/);

        // 开发模式：额外包含 5179 端口，共 4 个 origin
        const devOrigins = buildAllowedParentOrigins(4955, { devMode: true });
        assert.deepEqual(devOrigins, [
            'http://127.0.0.1:4955',
            'http://localhost:4955',
            'http://127.0.0.1:5179',
            'http://localhost:5179'
        ]);
        const devScript = buildBridgeScript(devOrigins);
        assert.deepEqual(extractInjectedOrigins(devScript), devOrigins);
        assert.doesNotMatch(devScript, /postMessage\([^)]*['"]\*['"]\s*\)/);

        // 通过环境变量追加合法额外 origin（逗号分隔、允许空格并去重）
        process.env.BRANCH_LENS_EXTRA_ORIGINS = 'http://127.0.0.1:6100, http://localhost:6100, http://localhost:4955';
        const { pool } = createApp({ serverPort: 4955, devMode: false });
        assert.deepEqual([...pool.getAllowedParentOrigins()], [
            'http://127.0.0.1:4955',
            'http://localhost:4955',
            'http://127.0.0.1:6100',
            'http://localhost:6100'
        ]);

        // 非法格式的 BRANCH_LENS_EXTRA_ORIGINS 必须导致启动失败
        const invalidValues = [
            'https://localhost:5179',
            'http://evil.example:4950',
            'http://127.0.0.1:5179/path',
            'http://127.0.0.1:0',
            'http://127.0.0.1:70000',
            'http://127.0.0.1',
            '*',
            'http://127.0.0.1:5179,'
        ];
        for (const bad of invalidValues) {
            process.env.BRANCH_LENS_EXTRA_ORIGINS = bad;
            assert.throws(
                () => createApp({ serverPort: 4955, devMode: false }),
                /BRANCH_LENS_EXTRA_ORIGINS/,
                `应拒绝非法 EXTRA_ORIGINS: ${bad}`
            );
            assert.throws(
                () => parseExtraParentOrigins(bad),
                /BRANCH_LENS_EXTRA_ORIGINS/
            );
        }

        // normalizeLocalOrigin 与 fail-closed 过滤验证
        assert.equal(normalizeLocalOrigin('http://[::1]:4950'), 'http://[::1]:4950');
        assert.equal(normalizeLocalOrigin('https://evil.example'), null);
        assert.equal(normalizeLocalOrigin('*'), null);
        const rejectedScript = buildBridgeScript(['https://evil.example', '*']);
        assert.deepEqual(extractInjectedOrigins(rejectedScript), []);
    }
    finally {
        if (previousExtra === undefined)
            delete process.env.BRANCH_LENS_EXTRA_ORIGINS;
        else
            process.env.BRANCH_LENS_EXTRA_ORIGINS = previousExtra;
    }
});

test('真实 proxy 注入链路：交替以不同主页面 origin 启动后，HTML 注入脚本内容不变且包含预期白名单', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-proxy-e2e-'));
    const previousHome = process.env.BRANCH_LENS_HOME;
    const previousExtra = process.env.BRANCH_LENS_EXTRA_ORIGINS;
    process.env.BRANCH_LENS_HOME = path.join(root, 'home');
    delete process.env.BRANCH_LENS_EXTRA_ORIGINS;

    const fakeRepo = path.join(root, 'repo');
    await mkdir(fakeRepo, { recursive: true });

    // 启动最小上游 HTTP 服务
    const upstream = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>demo</title></head><body><h1>预览页</h1></body></html>');
    });
    await new Promise<void>((resolve, reject) => {
        upstream.once('error', reject);
        upstream.listen(0, '127.0.0.1', () => resolve());
    });
    const upstreamPort = (upstream.address() as AddressInfo).port;

    let prodProxy: Awaited<ReturnType<typeof createProxy>> | null = null;
    let devProxy: Awaited<ReturnType<typeof createProxy>> | null = null;

    try {
        // 1. 生产模式（2 个 origin）走真实 proxy 注入链路 + 交替主页面 Origin 请求
        const { app, pool, store } = createApp({ serverPort: 4955, devMode: false });
        await store.select(fakeRepo);
        prodProxy = await createProxy(upstreamPort, 0, undefined, pool.getAllowedParentOrigins());
        const proxyBase = `http://127.0.0.1:${prodProxy.port}`;

        pool.start = async (_repo, ref): Promise<PreviewInstance> => ({
            id: ref,
            ref,
            sha: '0000000',
            label: ref,
            status: 'ready',
            statusMessage: '预览已就绪',
            upstreamPort,
            proxyPort: prodProxy!.port,
            previewUrl: proxyBase,
            worktreePath: fakeRepo,
            startedAt: 1,
            lastUsedAt: 1,
            logs: []
        });

        const fetchInjectedBridge = async (baseUrl: string): Promise<string> => {
            const htmlRes = await fetch(`${baseUrl}/`, { headers: { accept: 'text/html' } });
            assert.equal(htmlRes.status, 200);
            const html = await htmlRes.text();
            const scriptMatch = /<script src="(\/__branch_lens_bridge\.js)"><\/script>/.exec(html);
            assert.ok(scriptMatch, '代理返回的 HTML 必须注入 /__branch_lens_bridge.js');
            const jsRes = await fetch(`${baseUrl}${scriptMatch[1]}`);
            assert.equal(jsRes.status, 200);
            return jsRes.text();
        };

        // 第一次以 localhost Origin 触发实例启动并读取实际注入脚本
        const start1 = await app.request('/api/instances/start', {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: 'http://localhost:4955' },
            body: JSON.stringify({ ref: 'main' })
        });
        assert.equal(start1.status, 200);
        const script1 = await fetchInjectedBridge(proxyBase);

        // 第二次以 127.0.0.1 Origin 触发实例启动并再次读取实际注入脚本
        const start2 = await app.request('/api/instances/start', {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4955' },
            body: JSON.stringify({ ref: 'main' })
        });
        assert.equal(start2.status, 200);
        const script2 = await fetchInjectedBridge(proxyBase);

        assert.equal(script2, script1);
        assert.deepEqual(extractInjectedOrigins(script1), [
            'http://127.0.0.1:4955',
            'http://localhost:4955'
        ]);
        assert.match(script1, /for \(const origin of PARENT_ORIGINS\)/);
        assert.match(script1, /window\.parent\.postMessage\(msg, origin\)/);
        assert.match(script1, /ev\.source !== window\.parent \|\| !PARENT_ORIGINS\.includes\(ev\.origin\)/);
        assert.doesNotMatch(script1, /postMessage\([^)]*['"]\*['"]\s*\)/);

        // 2. 开发模式（4 个 origin）走真实 proxy 注入链路
        const { pool: devPool } = createApp({ serverPort: 4955, devMode: true });
        devProxy = await createProxy(upstreamPort, 0, undefined, devPool.getAllowedParentOrigins());
        const devScript = await fetchInjectedBridge(`http://127.0.0.1:${devProxy.port}`);
        assert.deepEqual(extractInjectedOrigins(devScript), [
            'http://127.0.0.1:4955',
            'http://localhost:4955',
            'http://127.0.0.1:5179',
            'http://localhost:5179'
        ]);
        assert.doesNotMatch(devScript, /postMessage\([^)]*['"]\*['"]\s*\)/);
    }
    finally {
        if (prodProxy) await prodProxy.close();
        if (devProxy) await devProxy.close();
        await new Promise<void>(r => upstream.close(() => r()));
        if (previousHome === undefined)
            delete process.env.BRANCH_LENS_HOME;
        else
            process.env.BRANCH_LENS_HOME = previousHome;
        if (previousExtra === undefined)
            delete process.env.BRANCH_LENS_EXTRA_ORIGINS;
        else
            process.env.BRANCH_LENS_EXTRA_ORIGINS = previousExtra;
        await rm(root, { recursive: true, force: true });
    }
});
