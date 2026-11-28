import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Script } from 'node:vm';
import { JSDOM } from 'jsdom';
import { tsImport } from 'tsx/esm/api';

const {
    SWITCH_POSITION_KEY, clampSwitchPosition, clearSwitchPosition, computeAvoidancePosition,
    extractActiveWorkspacePath, readSwitchPosition, writeSwitchPosition
} = await tsImport('../src/client/switchLayout.ts', import.meta.url);
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const script = new Script(await readFile(new URL('../dist/client.js', import.meta.url), 'utf8'));

function rect(left, top, width, height) {
    return { left, top, width, height, right: left + width, bottom: top + height };
}

test('切换胶囊夹紧边界并持久化和清除位置', () => {
    const { window } = new JSDOM('', { url: 'http://127.0.0.1:3080/' });
    const { localStorage } = window;
    const position = clampSwitchPosition({ left: -20, top: 500 }, { width: 500, height: 300 }, { width: 120, height: 36 });
    assert.deepEqual(position, { left: 8, top: 256 });
    assert.equal(readSwitchPosition(localStorage), null);
    writeSwitchPosition(localStorage, position);
    assert.deepEqual(readSwitchPosition(localStorage), position);
    clearSwitchPosition(localStorage);
    assert.equal(readSwitchPosition(localStorage), null);
    localStorage.setItem(SWITCH_POSITION_KEY, '{"top":12,"left":"坏数据"}');
    assert.equal(readSwitchPosition(localStorage), null);
    window.close();
});

test('胶囊默认水平优先右移或左移，窄窗口改为上下避让', () => {
    const base = rect(190, 24, 120, 36);
    const other = rect(260, 24, 100, 36);
    const wide = { width: 600, height: 240 };
    assert.equal(computeAvoidancePosition(base, null, wide), null);
    assert.equal(computeAvoidancePosition(base, rect(330, 24, 100, 36), wide), null);
    assert.deepEqual(computeAvoidancePosition(base, other, wide), { left: 372, top: 24 });
    assert.deepEqual(computeAvoidancePosition(base, other, { width: 400, height: 240 }), { left: 128, top: 24 });
    assert.deepEqual(computeAvoidancePosition(rect(100, 24, 120, 36), rect(130, 24, 100, 36),
        { width: 240, height: 240 }), { left: 100, top: 72 });
});

test('工作区路径优先取主视图会话，其次匹配工作区，再回退首个目录', () => {
    const active = { id: 'active', retainedBy: { mainView: 1 } };
    const list = cwd => ({ byId: { old: { id: 'old', cwd: '/old' }, active: { ...active, cwd } } });
    const workspaces = { items: [
        { path: null, sessionIds: ['active'] },
        { path: '/first', sessionIds: ['old'] },
        { path: '/workspace', sessionIds: ['active'] }
    ] };
    assert.equal(extractActiveWorkspacePath(list('/session'), workspaces), '/session');
    assert.equal(extractActiveWorkspacePath(list(null), workspaces), '/workspace');
    assert.equal(extractActiveWorkspacePath({ byId: {} }, workspaces), '/first');
    assert.equal(extractActiveWorkspacePath({ byId: {} }, { items: [] }), undefined);
});

function snapshotList(initial) {
    let snapshot = initial;
    const listeners = new Set();
    return {
        listeners,
        getSnapshot: () => snapshot,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        set(next) {
            snapshot = next;
            for (const listener of listeners) listener();
        }
    };
}

function browser(t) {
    const dom = new JSDOM('<!doctype html><input>', {
        url: 'http://127.0.0.1:3080/', pretendToBeVisual: true, runScripts: 'outside-only'
    });
    const { window } = dom;
    let entry;
    window.__ModuleLoader__ = { load(value) { entry = value; } };
    script.runInContext(dom.getInternalVMContext());
    assert.equal(entry.id, 'branch-lens-dsh');
    const sessions = snapshotList({ byId: {} });
    const workspaces = snapshotList({ items: [] });
    const disposers = [];
    const context = {
        sessions: { list: sessions }, workspaces: { list: workspaces },
        effect(setup) { disposers.push(setup()); }
    };
    t.after(() => {
        disposers.forEach(dispose => dispose());
        window.close();
    });
    return { window, entry, sessions, workspaces, context, disposers };
}

test('浏览器脚本和包清单符合 DSH 客户端加载协议', t => {
    assert.deepEqual(pkg.dsh.client, {
        platform: 'web',
        inject: [
            '@deepseek-ai/dsh-api-session-controller', '@deepseek-ai/dsh-api-workspace-controller',
            '@deepseek-ai/dsh-client-ui-layout'
        ],
        immediately: false
    });
    assert.equal(pkg.exports['./client'], './dist/client.js');
    const { entry, window, context } = browser(t);
    const module = entry.factory();
    assert.deepEqual(Array.from(module.inject), ['sessions', 'workspaces', 'layout']);
    module.apply(context);
    const pill = window.document.querySelector('.bl-dsh-switch');
    assert.ok(pill.dataset.mountedAt);
    assert.deepEqual([...pill.querySelectorAll('[data-view]')].map(button => button.textContent), ['对话', '枝镜']);
    assert.ok(window.document.querySelector('.bl-dsh-overlay').hidden);
});

test('Client 只在有侧栏时注册动作并打开本机面板', t => {
    const { entry, context } = browser(t);
    const { apply } = entry.factory();
    const calls = [];
    let action;
    const ctx = {
        ...context,
        provide(name, value) {
            assert.equal(name, 'branchLensPanel');
            action = value;
        }
    };
    apply(ctx);
    assert.equal(action, undefined);
    apply({
        ...ctx,
        inject(services, callback) {
            assert.deepEqual(Array.from(services), ['sidebarRight']);
            callback({ ...ctx, get: () => ({ openTab: (...args) => calls.push(args) }) });
        }
    });
    const url = 'http://127.0.0.1:4950/?host=harness-panel';
    action.open(url);
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['browser', { params: { url } }]]);
    assert.throws(() => action.open('http://127.0.0.1:4950@evil.example'), /本机/);
});

test('胶囊热重载、避让、复位与卸载清理', async t => {
    const { entry, window, context, sessions, workspaces, disposers } = browser(t);
    const { document } = window;
    const { apply } = entry.factory();
    apply(context);
    const stale = document.querySelector('.bl-dsh-switch');
    apply(context);
    const pill = document.querySelector('.bl-dsh-switch');
    assert.notEqual(pill, stale);
    assert.equal(sessions.listeners.size, 1);
    assert.equal(workspaces.listeners.size, 1);
    assert.equal(document.querySelectorAll('style[data-bl-dsh-style]').length, 1);
    pill.getBoundingClientRect = () => rect(parseFloat(pill.style.left) || 190, parseFloat(pill.style.top) || 24, 120, 36);
    const other = document.createElement('div');
    other.className = 'dsh-synapse-switch';
    other.getBoundingClientRect = () => rect(260, 24, 100, 36);
    document.body.append(other);
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    assert.equal(pill.style.left, '372px');

    const grip = pill.querySelector('.bl-dsh-grip');
    grip.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }));
    assert.equal(pill.style.left, '380px');
    assert.equal(readSwitchPosition(window.localStorage).left, 380);
    let captured;
    grip.setPointerCapture = id => { captured = id; };
    const pointer = (type, clientX, clientY) => grip.dispatchEvent(Object.assign(
        new window.MouseEvent(type, { clientX, clientY }), { pointerId: 1 }
    ));
    pointer('pointerdown', 386, 28);
    pointer('pointermove', 416, 48);
    pointer('pointerup', 416, 48);
    assert.equal(captured, 1);
    assert.deepEqual(readSwitchPosition(window.localStorage), { left: 410, top: 44 });
    grip.dispatchEvent(new window.MouseEvent('dblclick'));
    assert.equal(pill.style.left, '372px');
    assert.equal(readSwitchPosition(window.localStorage), null);

    const extra = document.createElement('div');
    extra.className = 'bl-dsh-switch';
    document.body.append(extra);
    await new Promise(resolve => window.setTimeout(resolve, 520));
    assert.equal(document.querySelectorAll('.bl-dsh-switch').length, 1);
    disposers.at(-1)();
    assert.equal(document.querySelector('.bl-dsh-host, style[data-bl-dsh-style]'), null);
    assert.equal(sessions.listeners.size, 0);
    assert.equal(workspaces.listeners.size, 0);
});

test('视图首次展开加载 iframe，切换保留 iframe，展开时同步最新工作区', async t => {
    const { entry, window, context, sessions, workspaces } = browser(t);
    const { document } = window;
    const requested = [];
    let firstDone;
    window.fetch = (url, options) => {
        assert.equal(url, 'branch-lens/dsh/sync-repo');
        assert.equal(options.method, 'POST');
        requested.push(JSON.parse(options.body).repoPath);
        if (requested.length === 1) return new Promise(resolve => { firstDone = resolve; });
        return Promise.resolve();
    };
    const nextTurn = () => new Promise(resolve => setImmediate(resolve));
    entry.factory().apply(context);
    const overlay = document.querySelector('.bl-dsh-overlay');
    const pill = document.querySelector('.bl-dsh-switch');
    const show = pill.querySelector('[data-view="branch-lens"]');
    const hide = pill.querySelector('[data-view="dialog"]');
    workspaces.set({ items: [{ path: '/first', sessionIds: [] }] });
    assert.equal(overlay.querySelector('iframe'), null);
    show.click();
    const frame = overlay.querySelector('iframe');
    assert.equal(frame.getAttribute('src'), 'branch-lens/?host=harness-page');
    assert.equal(overlay.hidden, false);
    await nextTurn();
    assert.deepEqual(requested, ['/first']);
    const active = cwd => ({ byId: { session: { id: 'session', cwd, retainedBy: { mainView: 1 } } } });
    sessions.set(active('/old'));
    sessions.set(active('/latest'));
    firstDone();
    await nextTurn();
    assert.deepEqual(requested, ['/first', '/latest']);

    const other = document.createElement('div');
    other.innerHTML = '<div class="dsh-synapse-switch"><button data-view="dialog">对话</button></div><section class="dsh-synapse-overlay"></section>';
    document.body.append(other);
    const otherDialog = other.querySelector('button');
    const otherOverlay = other.querySelector('section');
    otherDialog.addEventListener('click', () => { otherOverlay.hidden = true; });
    hide.click();
    assert.equal(otherOverlay.hidden, true);
    assert.equal(overlay.hidden, true);
    sessions.set(active('/while-hidden'));
    await nextTurn();
    assert.equal(requested.at(-1), '/latest');

    const shortcut = options => new window.KeyboardEvent('keydown', {
        code: 'KeyB', altKey: true, shiftKey: true, bubbles: true, ...options
    });
    document.querySelector('input').dispatchEvent(shortcut());
    window.dispatchEvent(shortcut({ isComposing: true }));
    assert.equal(overlay.hidden, true);
    window.dispatchEvent(shortcut());
    assert.equal(overlay.hidden, false);
    assert.equal(overlay.querySelector('iframe'), frame);
    await nextTurn();
    assert.equal(requested.at(-1), '/while-hidden');
    otherDialog.click();
    assert.equal(overlay.hidden, true);
    assert.equal(overlay.querySelector('iframe'), frame);
});
