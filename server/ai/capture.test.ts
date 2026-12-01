import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { PNG } from 'pngjs';
import { capturePage, captureReportPage, compressImageToWebpOrJpeg, createCaptureBrowser, findChrome } from './capture.js';

const viewport = { width: 800, height: 600 };
const session = { cookies: { preference: 'dark' }, localStorage: { tab: 'home' }, sessionStorage: {}, updatedAt: '' };
const png = Buffer.from('fixture screenshot');

test('macOS 按轻壳的浏览器顺序查找，每种先系统再用户目录', async () => {
    const home = '/Users/枝镜 测试';
    const names = ['Google Chrome', 'Google Chrome Canary', 'Microsoft Edge', 'Brave Browser', 'Arc', 'Chromium'];
    const expected = names.flatMap(name => ['/Applications', home + '/Applications']
        .map(dir => `${dir}/${name}.app/Contents/MacOS/${name}`));
    for (const [index, installed] of expected.entries()) {
        const tried: string[] = [];
        const result = await findChrome({
            platform: 'darwin', env: { HOME: home },
            accessFn: async file => {
                tried.push(file);
                if (file !== installed) throw Object.assign(new Error('不存在'), { code: 'ENOENT' });
            }
        });
        assert.equal(result, installed);
        assert.deepEqual(tried, expected.slice(0, index + 1));
    }
});

function browserFixture(failAt?: 'newContext' | 'addCookies' | 'addInitScript' | 'newPage', failure = new Error('fixture failure')) {
    const events = new EventEmitter();
    const calls: string[] = [];
    let connected = true;
    function disconnect(emit = true) {
        connected = false;
        if (emit) events.emit('disconnected');
    }
    function stage(name: string) {
        calls.push(name);
        if (name === failAt) throw failure;
    }
    const browser = {
        once: events.once.bind(events),
        isConnected: () => connected,
        async close() { calls.push('closeBrowser'); disconnect(); },
        async newContext() {
            stage('newContext');
            return {
                async addCookies() { stage('addCookies'); },
                async addInitScript() { stage('addInitScript'); },
                async close() { calls.push('closeContext'); },
                async newPage() {
                    stage('newPage');
                    return {
                        async goto() {},
                        async waitForLoadState() {},
                        async evaluate() { return { dom: [] }; },
                        async waitForTimeout() {},
                        async screenshot() { return png; }
                    };
                }
            };
        }
    } as unknown as Browser;
    return { browser, calls, disconnect, events };
}

test('BL-QA-06 并发共享一次启动，断连事件和 isConnected 状态都能触发重建', async t => {
    const instances = [browserFixture(), browserFixture(), browserFixture()];
    let next = 0;
    const launch = t.mock.fn(async () => instances[next++].browser);
    const browsers = createCaptureBrowser(launch);
    t.after(browsers.close);
    const capture = () => capturePage('http://127.0.0.1:16000', '/', viewport, undefined, browsers);
    const results = await Promise.all([capture(), capture(), capture()]);
    assert.deepEqual(results.map(result => result.png), [png, png, png]);
    assert.equal(launch.mock.callCount(), 1);
    assert.equal(instances[0].calls.filter(call => call === 'closeContext').length, 3);
    instances[0].disconnect();
    await capture();
    assert.equal(launch.mock.callCount(), 2);
    instances[1].disconnect(false);
    await capture();
    assert.equal(launch.mock.callCount(), 3);
    instances[1].events.emit('disconnected');
    await capture();
    assert.equal(launch.mock.callCount(), 3, '旧浏览器的迟到事件不能清除新实例');
});

test('BL-QA-06 建立 context 或页面时关闭可重试一次，第二次失败释放句柄', async t => {
    const closed = new Error('Target page, context or browser has been closed');
    for (const stage of ['newContext', 'newPage'] as const) {
        const first = browserFixture(stage, closed), second = browserFixture();
        const instances = [first.browser, second.browser];
        const launch = t.mock.fn(async () => instances.shift()!);
        const browsers = createCaptureBrowser(launch);
        t.after(browsers.close);
        const result = await capturePage('http://127.0.0.1:16000', '/', viewport, undefined, browsers);
        assert.equal(result.png, png);
        assert.equal(launch.mock.callCount(), 2);
        assert.deepEqual(first.calls, stage === 'newContext' ? ['newContext', 'closeBrowser']
            : ['newContext', 'newPage', 'closeContext', 'closeBrowser']);
        assert.deepEqual(second.calls, ['newContext', 'newPage', 'closeContext']);
    }
    const instances = [browserFixture('newContext', closed), browserFixture('newContext', closed), browserFixture()];
    let next = 0;
    const launch = t.mock.fn(async () => instances[next++].browser);
    const browsers = createCaptureBrowser(launch);
    t.after(browsers.close);
    const capture = () => capturePage('http://127.0.0.1:16000', '/', viewport, undefined, browsers);
    await assert.rejects(capture(), /截图浏览器已断开/);
    assert.equal(launch.mock.callCount(), 2);
    assert.ok(instances.slice(0, 2).every(instance => instance.calls.includes('closeBrowser')));
    assert.equal((await capture()).png, png);
});

test('BL-QA-06 非断连的 Cookie、初始化脚本和建页错误均关闭 context 且不重试', async t => {
    for (const stage of ['addCookies', 'addInitScript', 'newPage'] as const) {
        const failure = new Error('fixture error');
        const instance = browserFixture(stage, failure);
        const launch = t.mock.fn(async () => instance.browser);
        const browsers = createCaptureBrowser(launch);
        t.after(browsers.close);
        await assert.rejects(capturePage('http://127.0.0.1:16000', '/', viewport, session, browsers), {
            message: /截图失败/, cause: failure
        });
        assert.equal(launch.mock.callCount(), 1);
        assert.deepEqual(instance.calls.slice(-2), [stage, 'closeContext']);
    }
    const launch = t.mock.fn(async () => browserFixture().browser);
    const browsers = createCaptureBrowser(launch);
    for (const route of ['//[', '//different.local']) {
        await assert.rejects(capturePage('http://127.0.0.1:16000', route, viewport, session, browsers), /页面路径无效/);
    }
    assert.equal(launch.mock.callCount(), 0);
});

test('报告抓图保留原视口，按文档坐标一次采集红框并截取超长页面', async t => {
    const { JSDOM } = createRequire(import.meta.url)('jsdom');
    const { window } = new JSDOM('<main><h1 id="title">新入口</h1><button>保存</button><button>保存</button></main>', { runScripts: 'outside-only' });
    t.after(() => window.close());
    Object.defineProperty(window.document, 'fonts', { value: { ready: Promise.resolve() } });
    let documentHeight = 5100;
    Object.defineProperty(window.document.documentElement, 'scrollHeight', { get: () => documentHeight });
    Object.defineProperty(window, 'scrollY', { value: 125 });
    const nodes: Element[] = Array.from(window.document.querySelectorAll('h1,button'));
    nodes.forEach((node, index) => {
        const top = 650 + index * 100;
        node.getBoundingClientRect = () => new window.DOMRect(24, top, 112, 23);
    });
    const screenshot = t.mock.fn(async (_options: Parameters<Page['screenshot']>[0]) => png);
    const navigate = t.mock.fn(async (_url: string, _options: Parameters<Page['goto']>[1]) => null);
    const browser = {
        once() {}, isConnected: () => true, async close() {},
        async newContext({ viewport }: { viewport: { width: number; height: number } }) {
            Object.defineProperty(window, 'innerWidth', { configurable: true, value: viewport.width });
            return { async close() {}, async newPage() {
                return {
                    goto: navigate, async waitForLoadState() {}, async waitForTimeout() {},
                    async evaluate(fn: (value: unknown) => unknown, arg: unknown) {
                        return window.eval('(' + fn.toString() + ')')(arg);
                    },
                    screenshot
                };
            } };
        }
    } as unknown as Browser;
    const browsers = createCaptureBrowser(async () => browser);
    t.after(browsers.close);
    const queries = [
        { id: 1, element: { tag: 'h1', text: '新入口', selector: '#title' } },
        { id: 2, element: { tag: 'button', text: '保存', selector: '[坏选择器', x: 24, y: 980 } },
        { id: 3, element: { tag: 'h1', text: '不存在', selector: '#title' } }
    ];
    const out = await captureReportPage('http://127.0.0.1:16000', '/settings', { width: 1800, height: 800 }, null, queries, browsers);
    assert.equal(out.png, png);
    assert.equal(out.documentHeight, 5100);
    assert.equal(out.dom[0].rect.y, 775);
    assert.deepEqual(JSON.parse(JSON.stringify(out.spotBoxes)), {
        1: { x: 24, y: 775, width: 112, height: 23 },
        2: { x: 24, y: 975, width: 112, height: 23 }
    });
    assert.equal(navigate.mock.calls[0].arguments[0], 'http://127.0.0.1:16000/settings');
    assert.deepEqual(screenshot.mock.calls[0].arguments[0], { type: 'png', fullPage: true, clip: { x: 0, y: 0, width: 1440, height: 4200 } });
    documentHeight = 2600;
    await captureReportPage('http://127.0.0.1:16000', '/', { width: 200, height: 800 }, null, [], browsers);
    assert.equal(window.innerWidth, 320);
    assert.deepEqual(screenshot.mock.calls[1].arguments[0], { type: 'png', fullPage: true });
});

test('报告图片按比例压缩，优先 WebP、其次 JPEG，浏览器不可用时返回真实 PNG 尺寸', async t => {
    const { JSDOM } = createRequire(import.meta.url)('jsdom');
    const { window } = new JSDOM('', { runScripts: 'outside-only' });
    t.after(() => window.close());
    let webpSupported = true, closedPages = 0, drawn = 0;
    const calls: Array<{ mimeType: string; quality: number; width: number; height: number }> = [];
    window.Image = class {
        naturalWidth = 2000;
        naturalHeight = 1200;
        decode = async () => {};
    };
    window.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() { drawn++; } });
    window.HTMLCanvasElement.prototype.toDataURL = function (this: HTMLCanvasElement, mimeType: string, quality: number) {
        calls.push({ mimeType, quality, width: this.width, height: this.height });
        return 'data:' + (!webpSupported && mimeType === 'image/webp' ? 'image/png' : mimeType) + ';base64,AAEC';
    };
    const browser = {
        once() {}, isConnected: () => true, async close() {},
        async newPage() {
            return {
                evaluate: (fn: (value: unknown) => unknown, arg: unknown) => window.eval('(' + fn.toString() + ')')(arg),
                async close() { closedPages++; }
            };
        }
    } as unknown as Browser;
    const launch = t.mock.fn(async () => browser);
    const browsers = createCaptureBrowser(launch);
    t.after(browsers.close);
    const bytes = PNG.sync.write(new PNG({ width: 34, height: 54 }));
    assert.deepEqual(await compressImageToWebpOrJpeg(bytes, 1800, 0.82, browsers), {
        mimeType: 'image/webp', width: 1440, height: 864, byteLength: 3, dataUri: 'data:image/webp;base64,AAEC'
    });
    webpSupported = false;
    assert.equal((await compressImageToWebpOrJpeg(bytes, 800, 0.82, browsers)).mimeType, 'image/jpeg');
    assert.deepEqual(calls, [
        { mimeType: 'image/webp', quality: 0.82, width: 1440, height: 864 },
        { mimeType: 'image/webp', quality: 0.82, width: 800, height: 480 },
        { mimeType: 'image/jpeg', quality: 0.82, width: 800, height: 480 }
    ]);
    assert.deepEqual([launch.mock.callCount(), closedPages, drawn], [1, 2, 2]);
    const unavailable = createCaptureBrowser(async () => { throw new Error('Chrome 不可用'); });
    const fallback = await compressImageToWebpOrJpeg(bytes, 1440, 0.82, unavailable);
    assert.deepEqual(fallback, { width: 34, height: 54, mimeType: 'image/png', byteLength: bytes.length,
        dataUri: 'data:image/png;base64,' + bytes.toString('base64') });
});
