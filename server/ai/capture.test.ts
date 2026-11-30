import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { Browser } from 'playwright-core';
import { capturePage, createCaptureBrowser } from './capture.js';

const viewport = { width: 800, height: 600 };
const session = { cookies: { preference: 'dark' }, localStorage: { tab: 'home' }, sessionStorage: {}, updatedAt: '' };
const png = Buffer.from('fixture screenshot');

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
                        async evaluate() { return []; },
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
