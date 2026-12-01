import { test, type TestContext } from 'node:test';
import { createRequire } from 'node:module';
import { PassThrough, Readable } from 'node:stream';
import { text as streamText } from 'node:stream/consumers';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
    buildAllowedParentOrigins,
    buildBridgeScript,
    createProxy,
    createProxyHandler,
    normalizeLocalOrigin,
    parseExtraParentOrigins,
    resolveDevMode
} from './proxy.js';
import { createApp } from '../app.js';
import type { AppContextOptions } from '../context.js';
import { RepoSessionStore } from './sessionStore.js';
import { ConfigStore } from '../store/configStore.js';
import { repoHash } from '../git/tree.js';
import type { BusEvent } from '../events/bus.js';
import type { PreviewInstance, RepoAuthConfig, SpotlightElementSnapshot } from '../types.js';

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
    const upstream = http.createServer((req, res) => {
        if (req.method === 'POST' && req.url === '/auth/test-login') {
            res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'sid=fixture; HttpOnly' });
            res.end('{"data":{"token":"fixture"}}');
            return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>demo</title></head><body><h1>预览页</h1></body></html>');
    });
    let prodProxy: Awaited<ReturnType<typeof createProxy>> | null = null;
    let devProxy: Awaited<ReturnType<typeof createProxy>> | null = null;

    try {
        await new Promise<void>((resolve, reject) => {
            upstream.once('error', reject);
            upstream.listen(0, '127.0.0.1', () => resolve());
        });
        const upstreamPort = (upstream.address() as AddressInfo).port;
        // 1. 生产模式（2 个 origin）走真实 proxy 注入链路 + 交替主页面 Origin 请求
        const { app, pool, store } = createApp({ serverPort: 4955, devMode: false });
        await store.select(fakeRepo);
        prodProxy = await createProxy(upstreamPort, 0, undefined, () => pool.getAllowedParentOrigins());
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

        const origin = 'http://127.0.0.1:57560';
        const registration = await app.request('/api/dsh/register-origin', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ origin })
        });
        assert.equal(registration.status, 200);
        assert.deepEqual(extractInjectedOrigins(await fetchInjectedBridge(proxyBase)), [...extractInjectedOrigins(script1), origin]);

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

        await store.update({ repoConfig: { auth: { autoLogin: { url: '/auth/test-login', bodyJson: '{}', tokenPath: 'data.token' } } } });
        pool.instances.set('main', await pool.start(fakeRepo, 'main'));
        const login = await app.request('/api/repo/session/auto-login', { method: 'POST' });
        assert.equal(login.status, 200);
        assert.deepEqual(await login.json(), { ok: true, hasSession: true, capturedCookies: ['sid'], capturedStorageKeys: ['token'] });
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

async function testHome(t: TestContext) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-session-'));
    const old = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = root;
    t.after(async () => {
        if (old === undefined) delete process.env.BRANCH_LENS_HOME;
        else process.env.BRANCH_LENS_HOME = old;
        await rm(root, { recursive: true, force: true });
    });
    return root;
}

const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
    JSDOM: new (html: string, options: { url: string; runScripts: string }) => { window: Window & typeof globalThis };
};

function bridgeWindow(t: TestContext) {
    const { window: win } = new JSDOM('<!DOCTYPE html><body></body>', {
        url: 'http://127.0.0.1:4411/login?_bl_slot=b', runScripts: 'outside-only'
    });
    t.after(() => win.close());
    const origin = 'http://127.0.0.1:4955';
    const messages: Array<{ type: string; localStorage: Record<string, string>; sessionStorage: Record<string, string>;
        route: string; reqId?: string; ok?: boolean; navKind: string; isLoginRoute: boolean; isLoginLike: boolean;
        items?: Array<SpotlightElementSnapshot & { idx: number }>; id?: number | null }> = [];
    const parent = { postMessage(message: typeof messages[number], dest: string) {
        assert.equal(dest, origin);
        messages.push(structuredClone(message));
    } };
    Object.defineProperty(win, 'parent', { value: parent });
    const send = (data: object, senderOrigin = origin, source = win.parent) => win.dispatchEvent(new win.MessageEvent('message', {
        source, origin: senderOrigin, data: { __bl_cmd: true, ...data }
    }));
    let reloads = 0;
    const location = {
        get pathname() { return win.location.pathname; }, get hash() { return win.location.hash; },
        get search() { return win.location.search; }, get origin() { return win.location.origin; },
        get protocol() { return win.location.protocol; }, get href() { return win.location.href; },
        set href(value: string) { win.location.href = value; }, reload() { reloads++; }
    };
    return { win, messages, send, reloadCount: () => reloads, install: () => win.Function('location', buildBridgeScript([origin]))(location) };
}

test('Spotlight 在视口与文档尺寸变化后用新坐标重绘，清除后保持为空', t => {
    const { win, send, install } = bridgeWindow(t);
    const observed: Element[] = [];
    const frames: FrameRequestCallback[] = [];
    let notifyResize!: () => void;
    win.requestAnimationFrame = callback => frames.push(callback);
    Object.defineProperty(win, 'ResizeObserver', { value: class {
        constructor(callback: () => void) { notifyResize = callback; }
        observe(target: Element) { observed.push(target); }
    } });
    const button = win.document.createElement('button');
    button.setAttribute('aria-label', '确认');
    button.style.opacity = '1';
    let left = 20;
    button.getBoundingClientRect = () => new win.DOMRect(left, 40, 60, 30);
    win.document.body.append(button);

    install();
    assert.deepEqual(observed, [win.document.body, win.document.documentElement]);
    send({ type: 'bl:scan-dom' });
    const highlight = { type: 'bl:highlight', highlights: [{ idx: 0, id: 7 }], activeId: 7 };
    send(highlight);
    const root = win.document.getElementById('__bl_spotlight_root__')!;
    const box = () => root.firstElementChild as HTMLElement;
    assert.equal(box().style.left, '16px');
    assert.match(box().style.animation, /blPulse/);

    left = 270;
    win.dispatchEvent(new win.Event('resize'));
    notifyResize();
    assert.equal(frames.length, 1);
    frames.shift()!(0);
    assert.equal(box().style.left, '266px');
    left = 190;
    notifyResize();
    frames.shift()!(0);
    assert.equal(box().style.left, '186px');

    notifyResize();
    send({ ...highlight, highlights: [] });
    frames.shift()!(0);
    assert.equal(root.childElementCount, 0);
    send(highlight);
    send({ type: 'bl:clear-highlights' });
    notifyResize();
    assert.equal(frames.length, 0);
    assert.equal(root.childElementCount, 0);
});

test('REQ-035 DOM 快照上报紧凑样式和两段选择器，沿用扫描序号', t => {
    const { win, messages, send, install } = bridgeWindow(t);
    win.document.body.innerHTML = '<div id="profile"><button class="wide bg:red primary extra" aria-label="保存"></button></div>';
    const button = win.document.querySelector('button')!;
    button.style.cssText = 'opacity:1;background-color:rgb(20, 34, 48);color:rgb(255, 255, 255);font-size:18px;font-weight:600;font-family:Inter, sans-serif;border-radius:8px;border-color:rgb(9, 20, 32);padding:4px 8px';
    button.getBoundingClientRect = () => new win.DOMRect(10, 20, 90, 32);
    install();
    const query = t.mock.method(win.document, 'querySelectorAll');
    send({ type: 'bl:scan-dom' });
    assert.equal(query.mock.callCount(), 1);
    const items = messages.find(message => message.type === 'bl:dom-snapshot')?.items;
    assert.deepEqual(items, [{
        idx: 0, tag: 'button', text: '保存', x: 10, y: 20, w: 90, h: 32,
        bg: 'rgb(20, 34, 48)', color: 'rgb(255, 255, 255)',
        fontSize: '18px', fontWeight: '600', fontFamily: 'Inter, sans-serif', borderRadius: '8px',
        borderColor: 'rgb(9, 20, 32)', padding: '4px 8px', selector: 'div#profile > button.wide.primary'
    }]);
    button.style.fontFamily = 'VeryLongFont'.repeat(20);
    send({ type: 'bl:scan-dom' });
    assert.equal(messages.at(-1)?.items?.[0].fontFamily?.length, 120);
});

test('REQ-035 交互红框原地联动悬停，嵌套热区可点，并拦截页面鼠标事件', t => {
    const { win, messages, send, install } = bridgeWindow(t);
    win.document.body.innerHTML = '<section aria-label="卡片"><button aria-label="保存"></button></section>';
    const section = win.document.querySelector('section')!, button = win.document.querySelector('button')!;
    section.style.opacity = button.style.opacity = '1';
    const readSectionRect = t.mock.fn(() => new win.DOMRect(10, 20, 300, 160));
    section.getBoundingClientRect = readSectionRect;
    button.getBoundingClientRect = () => new win.DOMRect(30.7, 51.3, 80.2, 28.9);
    button.scrollIntoView = t.mock.fn();
    install();
    send({ type: 'bl:scan-dom' });
    const highlight = { type: 'bl:highlight', highlights: [{ idx: 0, id: 1 }, { idx: 1, id: 2 }], activeId: 1 };
    send({ ...highlight, interactive: false });
    const root = win.document.getElementById('__bl_spotlight_root__')!;
    for (const box of Array.from(root.children) as HTMLElement[]) {
        assert.equal(box.style.pointerEvents, 'none');
        assert.equal(box.style.cursor, 'default');
    }
    send({ ...highlight, interactive: true }, 'https://outside.invalid');
    send({ ...highlight, interactive: true }, undefined, win);
    assert.equal(root.querySelector('[data-bl-interactive]'), null);
    send({ ...highlight, interactive: true });
    const cardBox = root.querySelector<HTMLElement>('[data-bl-spot-id="1"]')!;
    const buttonBox = root.querySelector<HTMLElement>('[data-bl-spot-id="2"]')!;
    const [tag, hint] = Array.from(buttonBox.children) as HTMLElement[];
    assert.equal(buttonBox.getAttribute('data-bl-interactive'), 'true');
    assert.equal(buttonBox.style.pointerEvents, 'auto');
    assert.equal(buttonBox.style.cursor, 'pointer');
    assert.equal(buttonBox.style.boxSizing, 'border-box');
    assert.equal(tag.style.pointerEvents, 'none');
    assert.equal(hint.style.pointerEvents, 'none');
    assert.equal(hint.hidden, true);
    assert.equal(hint.textContent, '✦ 点击 AI 讲解 #2');

    cardBox.dispatchEvent(new win.MouseEvent('mouseenter'));
    assert.ok(Number(buttonBox.style.zIndex) > Number(cardBox.style.zIndex), '悬停的容器仍在内部按钮下方');
    cardBox.dispatchEvent(new win.MouseEvent('mouseleave'));
    buttonBox.dispatchEvent(new win.MouseEvent('mouseenter'));
    assert.equal(buttonBox.getAttribute('data-hovered'), 'true');
    assert.equal(hint.hidden, false);
    assert.equal(messages.at(-1)?.id, 2);
    assert.equal(messages.at(-1)?.type, 'bl:spotlight-hover');
    const count = messages.length, layoutReads = readSectionRect.mock.callCount();
    send({ ...highlight, highlights: [...highlight.highlights].reverse(), hoverId: 2, activeId: 2 });
    send({ type: 'bl:highlight', hoverId: 1 });
    assert.equal(cardBox.getAttribute('data-hovered'), 'true');
    send({ type: 'bl:focus', idx: 1, hoverId: null, activeId: 1 });
    assert.equal(cardBox.getAttribute('data-hovered'), 'false');
    assert.match(cardBox.style.animation, /blPulse/);
    assert.equal(root.querySelector('[data-bl-spot-id="1"]'), cardBox);
    assert.equal(root.querySelector('[data-bl-spot-id="2"]'), buttonBox);
    assert.equal(readSectionRect.mock.callCount(), layoutReads);
    assert.equal(messages.length, count);
    buttonBox.dispatchEvent(new win.MouseEvent('mouseleave'));
    assert.equal(buttonBox.getAttribute('data-hovered'), 'false');
    assert.equal(hint.hidden, true);
    assert.equal(messages.at(-1)?.id, null);

    const pageEvent = t.mock.fn();
    win.document.body.addEventListener('mousedown', pageEvent);
    win.document.body.addEventListener('click', pageEvent);
    for (const type of ['mousedown', 'click']) {
        const mouse = new win.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 62, clientY: 67 });
        assert.equal(buttonBox.dispatchEvent(mouse), false);
        assert.equal(mouse.defaultPrevented, true);
    }
    assert.equal(pageEvent.mock.callCount(), 0);
    assert.deepEqual(messages.at(-1), {
        __bl: true, slot: 'b', type: 'bl:spotlight-click', id: 2,
        rect: { left: 31, top: 51, width: 80, height: 29 }, clientX: 62, clientY: 67
    });
    send({ type: 'bl:clear-highlights' }, 'https://outside.invalid');
    assert.equal(root.childElementCount, 2);
    send({ type: 'bl:clear-highlights' });
    assert.equal(root.childElementCount, 0);
    send(highlight);
    assert.equal(root.querySelectorAll('[data-bl-interactive="true"]').length, 2);
    send({ type: 'bl:clear-highlights', interactive: false });
    send(highlight);
    assert.equal(root.querySelector('[data-bl-interactive]'), null);
});

test('桥接脚本先同步 Storage 再上报路由，识别登录跳转，接收同步时不回传凭证', async t => {
    const { win, messages, send, install, reloadCount } = bridgeWindow(t);
    install();
    await new Promise(resolve => win.addEventListener('load', resolve, { once: true }));
    assert.deepEqual(messages.map(m => m.type), ['bl:storage', 'bl:route']);
    assert.equal(messages[1].route, '/login');
    assert.equal(messages[1].isLoginRoute, true);
    assert.equal(messages[1].isLoginLike, true);

    messages.length = 0;
    win.sessionStorage.setItem('old', 'old');
    win.sessionStorage.removeItem('old');
    win.localStorage.setItem('token', 'fresh');
    win.history.replaceState({}, '', '/library?_bl_slot=b');
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.deepEqual(messages.map(m => m.type), ['bl:storage', 'bl:route']);
    assert.deepEqual(messages[0].localStorage, { token: 'fresh' });
    assert.deepEqual(messages[0].sessionStorage, {});
    assert.equal(messages[1].navKind, 'replace');
    assert.equal(messages[1].isLoginRoute, false);
    messages.length = 0;
    win.localStorage.removeItem('token');
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.deepEqual(messages.map(m => [m.type, m.localStorage]), [['bl:storage', {}]]);

    const apply = { type: 'bl:apply-storage', localStorage: { token: 'sibling' }, sessionStorage: { user: 'new' } };
    send(apply, 'https://outside.invalid');
    assert.equal(win.localStorage.getItem('token'), null);
    win.sessionStorage.setItem('user', 'old');
    win.dispatchEvent(new win.Event('pagehide')); // 排空应用自身的写入。
    messages.length = 0;
    send(apply);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(messages.length, 0);
    assert.equal(win.localStorage.getItem('token'), 'sibling');
    assert.equal(win.sessionStorage.getItem('user'), 'new');
    send({ ...apply, navigateTo: '//outside.invalid' });
    assert.equal(win.location.hostname, '127.0.0.1');
    send({ ...apply, navigateTo: '/library#ready' });
    assert.equal(win.location.href, 'http://127.0.0.1:4411/library?_bl_slot=b#ready');
    send({ type: 'bl:navigate', route: '/library#ready' });
    assert.equal(reloadCount(), 0);
    send({ type: 'bl:navigate', route: '/library#ready', forceReload: true });
    assert.equal(reloadCount(), 1);
    win.history.pushState({}, '', '/#/auth/callback');
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(messages.at(-1)!.isLoginRoute, true);
});

test('桥接 SPA 导航保持文档、触发路由事件并回执，跨源与静态文件交给父窗口', t => {
    const { win, messages, send, install, reloadCount } = bridgeWindow(t);
    const push = t.mock.method(win.history, 'pushState');
    const pop = t.mock.fn(), hash = t.mock.fn();
    win.addEventListener('popstate', pop);
    win.addEventListener('hashchange', hash);
    install();
    const ack = (reqId: string, route: string, ok: boolean) =>
        assert.deepEqual(messages.at(-1), { __bl: true, slot: 'b', type: 'bl:navigated', reqId, route, ok });

    const document = win.document;
    send({ __bl_cmd: undefined, type: 'bl:navigate', path: '/items?view=list#details', reqId: 'a' });
    assert.equal(win.document, document);
    assert.equal(win.location.href, 'http://127.0.0.1:4411/items?view=list&_bl_slot=b#details');
    assert.equal(push.mock.callCount(), 1);
    assert.equal(pop.mock.callCount(), 1);
    assert.equal(hash.mock.callCount(), 1);
    assert.equal(messages.filter(m => m.type === 'bl:route').length, 0);
    ack('a', '/items?view=list#details', true);

    send({ type: 'bl:navigate', route: '/items?view=list&_bl_slot=b#details', reqId: 'same' });
    ack('same', '/items?view=list#details', true);
    for (const [reqId, route] of [['origin', '//outside.invalid/items'], ['invalid', 'http://[broken'], ['static', '/items.html']]) {
        send({ type: 'bl:navigate', route, reqId });
        ack(reqId, route, false);
    }
    send({ type: 'bl:navigate', route: '/ignored', reqId: 'ignored' }, 'https://outside.invalid');
    ack('static', '/items.html', false);
    assert.equal(push.mock.callCount(), 1);
    assert.equal(pop.mock.callCount(), 1);
    assert.equal(reloadCount(), 0);
    send({ type: 'bl:navigate', route: '/items?view=list#details', forceReload: true });
    assert.equal(reloadCount(), 1);
});

interface UpstreamReply {
    status?: number;
    headers?: http.IncomingHttpHeaders;
    body?: string;
}

// 保留代理的完整请求/响应流，替换到上游的传输，可直接断言断连、多个 Set-Cookie 和请求头。
function upstreamTransport(t: TestContext, reply: (options: http.RequestOptions) => UpstreamReply | null) {
    t.mock.method(http, 'request', (options: http.RequestOptions, receive: (r: http.IncomingMessage) => void) => {
        const sink = new PassThrough();
        sink.resume();
        sink.once('finish', () => {
            const fixture = reply(options);
            if (!fixture) { sink.destroy(new Error('测试上游断连')); return; }
            const response = Object.assign(Readable.from([Buffer.from(fixture.body ?? '')]), {
                statusCode: fixture.status ?? 200, headers: fixture.headers ?? {}
            });
            receive(response as http.IncomingMessage);
        });
        return sink;
    });
}

async function proxyRequest(handle: ReturnType<typeof createProxyHandler>, url: string, headers: http.IncomingHttpHeaders = {}) {
    const req = Object.assign(Readable.from([]), { url, method: 'GET', headers });
    let status = 0;
    let received: http.OutgoingHttpHeaders = {};
    const res = Object.assign(new PassThrough(), { writeHead(code: number, h: http.OutgoingHttpHeaders) { status = code; received = h; } });
    const body = streamText(res);
    await handle(req as http.IncomingMessage, res as unknown as http.ServerResponse);
    return { status, headers: received, body: await body };
}

test('已创建的预览代理在下一次桥接脚本请求中读取新登记的 DSH 来源', async t => {
    await testHome(t);
    const { app, pool, taskRunner } = createApp({ serverPort: 4950, extraOrigins: '' });
    await taskRunner.ensureRecovered();
    const handle = createProxyHandler(9000, undefined, () => pool.getAllowedParentOrigins());
    const bridge = () => proxyRequest(handle, '/__branch_lens_bridge.js');
    const initial = await bridge();
    const origins = extractInjectedOrigins(initial.body);
    const origin = 'http://127.0.0.1:57560';
    assert.ok(!origins.includes(origin));

    const response = await app.request('/api/dsh/register-origin', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ origin })
    });
    assert.equal(response.status, 200);
    const updated = await bridge();
    assert.equal(updated.status, 200);
    assert.equal(updated.headers['cache-control'], 'no-store');
    assert.deepEqual(extractInjectedOrigins(updated.body), [...origins, origin]);
});

test('来源列表相同时复用构建的 bridge.js 并保持 no-store', async t => {
    await testHome(t);
    const origins = ['http://127.0.0.1:57692'];
    const build = t.mock.fn(Array.prototype.map);
    origins.map = build;
    const handle = createProxyHandler(9000, undefined, () => origins);
    const request = () => proxyRequest(handle, '/__branch_lens_bridge.js');
    const initial = await request();
    assert.equal(initial.headers['cache-control'], 'no-store');
    assert.deepEqual(await request(), initial);
    assert.equal(build.mock.callCount(), 1);
    origins.push('http://localhost:57692');
    const updated = await request();
    assert.equal(updated.headers['cache-control'], 'no-store');
    assert.deepEqual(extractInjectedOrigins(updated.body), [...origins]);
    assert.equal(build.mock.callCount(), 2);
});

test('客户端响应流中途关闭会销毁上游，完整请求会清理断连监听', async t => {
    await testHome(t);
    const upstream = new PassThrough({ autoDestroy: false });
    upstream.resume();
    t.mock.method(http, 'request', () => upstream);
    const req = Object.assign(Readable.from([]), { url: '/', method: 'GET', headers: {}, complete: true });
    const res = Object.assign(new PassThrough(), { writeHead() { assert.fail('客户端已断开'); } });
    const run = createProxyHandler(9000)(req as http.IncomingMessage, res as unknown as http.ServerResponse);
    assert.equal(req.listenerCount('aborted'), 0);
    await once(upstream, 'finish');
    assert.equal(req.listenerCount('aborted'), 1);
    const closed = once(upstream, 'close');
    // PassThrough 模拟待定的 HTTP ClientRequest，关闭传输时按 Node 请求语义通知错误。
    upstream.once('close', () => upstream.emit('error', new Error('客户端主动断开')));
    res.destroy();
    await closed;
    await run;
    assert.equal(upstream.destroyed, true);
    assert.equal(req.listenerCount('aborted'), 0);
    assert.equal(res.listenerCount('close'), 0);
});

test('会话热读在写锁持有时返回上次已落盘状态，切换数据目录后隔离', async t => {
    const root = await testHome(t);
    const sessions = new RepoSessionStore();
    await sessions.mergeStorage('repo', { cookies: { sid: 'previous' } });
    let entered!: () => void, release!: () => void;
    const writing = new Promise<void>(resolve => { entered = resolve; });
    const unblock = new Promise<void>(resolve => { release = resolve; });
    const rename = fs.rename;
    const spy = t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
        entered();
        await unblock;
        return rename(...args);
    });
    const write = sessions.mergeStorage('repo', { cookies: { sid: 'new' } });
    const controller = new AbortController();
    try {
        await writing;
        const { cookies } = await Promise.race([sessions.get('repo'),
            new Promise<never>((_, reject) => {
                const timer = setTimeout(() => reject(new Error('热读等待了会话写锁')), 1000);
                controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
            })]);
        assert.equal(cookies.sid, 'previous');
    } finally {
        controller.abort();
        release();
        await write;
        spy.mock.restore();
    }
    assert.equal((await sessions.get('repo')).cookies.sid, 'new');
    process.env.BRANCH_LENS_HOME = path.join(root, 'another-home');
    assert.deepEqual((await sessions.get('repo')).cookies, {});
});

test('配置热缓存保护嵌套字段并在外部替换、删除数据文件后失效', async t => {
    const root = await testHome(t);
    const store = new ConfigStore();
    await store.select(root);
    await store.update({ repoConfig: { routeParams: { id: 'original' } } });
    const file = path.join(process.env.BRANCH_LENS_HOME!, 'config.json');
    const read = t.mock.method(fs, 'readFile');
    const reads = () => read.mock.calls.filter(call => call.arguments[0] === file).length;
    const config = await store.read();
    config.recentRepos.length = 0;
    config.repoConfigs[root].routeParams!.id = 'mutated';
    assert.equal((await store.read()).recentRepos.length, 1);
    assert.equal((await store.getRepoConfigByHash(repoHash(root)))?.routeParams?.id, 'original');
    assert.equal(reads(), 0);
    const other = path.join(root, 'other');
    config.activeRepoPath = other;
    config.repoConfigs = { [other]: { defaultRoute: '/external' } };
    await fs.writeFile(file + '.tmp', JSON.stringify(config));
    await fs.rename(file + '.tmp', file);
    assert.equal((await store.getRepoConfig()).defaultRoute, '/external');
    assert.equal(await store.getRepoConfigByHash(repoHash(root)), undefined);
    assert.equal((await store.getRepoConfigByHash(repoHash(other)))?.defaultRoute, '/external');
    assert.equal(reads(), 1);
    await fs.rm(file);
    assert.deepEqual(await store.getRepoConfig(), {});
});

test('同一代理动态切换鉴权，真实 Cookie 覆盖旧 Cookie 与预置值，仅在变更后广播名称', async t => {
    const root = await testHome(t);
    const store = new ConfigStore();
    const sessions = new RepoSessionStore();
    const hash = repoHash(root);
    await store.select(root);
    await store.update({ repoConfig: { auth: { mockAuthEnabled: true, mockAuthPaths: ['/whoami'],
        presetCookies: { sid: 'preset', theme: 'light' } } } });
    const events: unknown[] = [];
    const handle = createProxyHandler(4410, { repoHash: hash, sessionStore: sessions, getRepoConfig: async () => (await store.read()).repoConfigs[root],
        onSessionUpdated: event => events.push(event) });
    upstreamTransport(t, options => {
        if (options.path === '/login') return { headers: { 'set-cookie': ['sid=fresh; HttpOnly; Secure; Domain=example.test'] } };
        if (options.path === '/logout') return { headers: { 'set-cookie': ['sid=; Max-Age=0'] } };
        if (options.path === '/cookies') return { body: String((options.headers as http.OutgoingHttpHeaders).cookie) };
        if (options.path === '/me') return null;
        if (options.path === '/auth/status') return { body: '实际用户' };
        if (options.path === '/whoami') return { status: 500 };
        return { status: 401, body: '登录过期' };
    });
    const cookie = { cookie: 'sid=stale; theme=dark; lang=zh' };
    assert.equal((await proxyRequest(handle, '/cookies', cookie)).body, 'sid=preset; theme=light; lang=zh');
    const login = await proxyRequest(handle, '/login');
    assert.deepEqual(login.headers['set-cookie'], ['sid=fresh; HttpOnly']);
    await proxyRequest(handle, '/login');
    assert.deepEqual(events, [{ repoHash: hash, hasSession: true, cookieNames: ['sid'] }]);
    assert.equal((await proxyRequest(handle, '/cookies', cookie)).body, 'sid=fresh; theme=light; lang=zh');
    assert.deepEqual((await new RepoSessionStore().get(hash)).cookies, { sid: 'fresh' });
    for (const route of ['/api/v1/auth/me?q=1', '/whoami', '/me']) {
        const mock = await proxyRequest(handle, route);
        assert.equal(mock.status, 200);
        assert.equal(mock.headers['x-branch-lens-mock-auth'], '1');
        assert.equal(JSON.parse(mock.body).user.id, 'mock-dev-user');
    }
    assert.equal((await proxyRequest(handle, '/auth/status')).body, '实际用户');
    assert.equal((await proxyRequest(handle, '/api/v1/projects')).status, 401);
    await store.update({ repoConfig: { auth: { mockUserJson: '{"id":"custom"}' } } });
    assert.deepEqual(JSON.parse((await proxyRequest(handle, '/whoami')).body), { id: 'custom' });
    await store.update({ repoConfig: { auth: { mockAuthEnabled: false } } });
    const actual = await proxyRequest(handle, '/api/v1/auth/me');
    assert.equal(actual.status, 401);
    assert.equal(actual.body, '登录过期');
    assert.equal(actual.headers['x-branch-lens-mock-auth'], undefined);
    assert.equal((await proxyRequest(handle, '/me')).status, 502);
    await proxyRequest(handle, '/logout');
    assert.deepEqual(events.at(-1), { repoHash: hash, hasSession: false, cookieNames: ['sid'] });
    await Promise.all([sessions.captureSetCookies(hash, 'sid=next'), sessions.mergeStorage(hash, { localStorage: { jwt: 'next' } })]);
    const persisted = await new RepoSessionStore().get(hash);
    assert.deepEqual(persisted.cookies, { sid: 'next' });
    assert.deepEqual(persisted.localStorage, { jwt: 'next' });
});

test('首屏预置与已存会话按优先级覆写，Mock 占位键不回传且关闭时保留后续真实登录', async t => {
    await testHome(t);
    const sessionStore = new RepoSessionStore();
    let auth: RepoAuthConfig = { mockAuthEnabled: true };
    const handle = createProxyHandler(4410, { repoHash: 'preview', sessionStore, getRepoConfig: async () => ({ auth }) });
    upstreamTransport(t, () => ({ body: '<html><head><script>startApp()</script></head></html>', headers: { 'content-type': 'text/html' } }));
    const { win, install, messages } = bridgeWindow(t);
    const bootstrap = async () => {
        const html = await proxyRequest(handle, '/', { accept: 'text/html' });
        assert.equal(html.headers['cache-control'], 'no-store');
        const head = /<head><script>([\s\S]*?)<\/script><script src="\/__branch_lens_bridge.js"><\/script><script>startApp/.exec(html.body);
        assert.ok(head);
        win.eval(head[1]);
    };
    await bootstrap();
    assert.equal(win.localStorage.getItem('token'), 'branch-lens-mock-token');
    assert.deepEqual(JSON.parse(win.sessionStorage.getItem('__bl_mock_keys__')!), ['token', 'bl_mock_auth']);
    install();
    win.history.pushState({}, '', '/profile');
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.deepEqual(messages.find(m => m.type === 'bl:storage')!.localStorage, {});
    win.localStorage.setItem('token', 'real');
    auth = { mockAuthEnabled: false };
    await bootstrap();
    assert.equal(win.localStorage.getItem('token'), 'real');
    assert.equal(win.localStorage.getItem('bl_mock_auth'), null);
    assert.equal(win.sessionStorage.getItem('__bl_mock_keys__'), null);

    auth = { mockAuthEnabled: true, presetLocalStorage: { token: 'preset-only', special: '</script>' }, presetSessionStorage: { jwt: 'preset' } };
    await sessionStore.mergeStorage('preview', { localStorage: { token: 'latest' }, sessionStorage: { jwt: 'saved' } });
    await bootstrap();
    assert.equal(win.localStorage.getItem('token'), 'latest');
    assert.equal(win.localStorage.getItem('special'), '</script>');
    assert.equal(win.sessionStorage.getItem('jwt'), 'saved');
    assert.equal(win.localStorage.getItem('bl_mock_auth'), null);
    win.dispatchEvent(new win.Event('pagehide'));
    assert.deepEqual(messages.at(-1)!.localStorage, { token: 'latest' });
});

test('自动登录只向选定就绪实例 POST，Cookie 与嵌套 Token 同时持久化，非法地址与重定向不发出后续请求', async t => {
    const root = await testHome(t);
    const { app, store, pool, bus } = createApp({ serverPort: 4955 });
    await store.select(root);
    const login = { url: '/api/test/login', bodyJson: JSON.stringify({ account: 'test', password: 'fixture' }), tokenPath: 'data.token', storageKey: 'jwt' };
    await store.update({ repoConfig: { auth: { autoLogin: login } } });
    const post = (ref?: string) => app.request('/api/repo/session/auto-login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref }) });
    assert.equal((await post()).status, 409);
    const instance = (ref: string, port: number): PreviewInstance => ({ id: ref, ref, label: ref, sha: '', status: 'ready',
        statusMessage: '', upstreamPort: port, proxyPort: null, previewUrl: null, worktreePath: null, startedAt: 0, lastUsedAt: 0, logs: [] });
    pool.instances.set('first', instance('first', 4401));
    pool.instances.set('second', instance('second', 4402));
    assert.equal((await post('absent')).status, 409);

    const events: BusEvent[] = [];
    t.after(bus.subscribe(e => events.push(e)));
    const calls: string[] = [];
    let redirected = false;
    t.mock.method(globalThis, 'fetch', async (input: string, options: RequestInit) => {
        calls.push(input);
        assert.equal(options.method, 'POST');
        assert.equal(options.body, login.bodyJson);
        assert.equal(options.redirect, 'manual');
        if (redirected) return new Response(null, { status: 307, headers: { location: 'https://outside.invalid' } });
        return new Response('{"data":{"token":"fixture-token"}}', {
            headers: [['set-cookie', 'sid=fixture-cookie; HttpOnly'], ['set-cookie', 'org=dev; Path=/']]
        });
    });
    const success = await post('second');
    assert.deepEqual(await success.json(), { ok: true, hasSession: true, capturedCookies: ['sid', 'org'], capturedStorageKeys: ['jwt'] });
    const hash = repoHash(root);
    const saved = await new RepoSessionStore().get(hash);
    assert.equal(saved.localStorage.jwt, 'fixture-token');
    assert.deepEqual(saved.cookies, { sid: 'fixture-cookie', org: 'dev' });
    assert.deepEqual(events, [{ type: 'session:update', data: { repoHash: hash, hasSession: true, cookieNames: ['sid', 'org'] } }]);
    redirected = true;
    assert.equal((await post()).status, 400);
    assert.deepEqual(calls, ['http://127.0.0.1:4402/api/test/login', 'http://127.0.0.1:4401/api/test/login']);

    for (const url of ['http://evil.com', '//outside.invalid', '/\\outside.invalid', '/a\r\nb', '/a?next=https://outside.invalid']) {
        const auth = { autoLogin: { ...login, url } };
        const invalid = await app.request('/api/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ repoConfig: { auth } }) });
        assert.equal(invalid.status, 400);
        // 旧配置或手工修改的配置也必须在发请求前拒绝。
        const config = await store.read();
        config.repoConfigs[root] = { auth };
        await store.save(config);
        assert.equal((await post()).status, 400);
    }
    assert.equal(calls.length, 2);
});
