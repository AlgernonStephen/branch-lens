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

function synapseFixture(window) {
    const { document } = window;
    const host = document.createElement('div');
    host.className = 'dsh-synapse-host';
    host.innerHTML = `
        <div class="dsh-synapse-switch">
            <button data-view="dialog" class="active" aria-pressed="true">对话</button>
            <button data-view="map" aria-pressed="false">会话地图</button>
        </div>
        <section class="dsh-synapse-overlay" hidden><iframe title="会话地图"></iframe></section>
    `;
    document.body.append(host);
    const dialog = host.querySelector('[data-view="dialog"]');
    const map = host.querySelector('[data-view="map"]');
    const overlay = host.querySelector('.dsh-synapse-overlay');
    const frame = overlay.querySelector('iframe');
    function setView(open) {
        overlay.hidden = !open;
        overlay.classList.toggle('is-opening', open);
        dialog.classList.toggle('active', !open);
        dialog.setAttribute('aria-pressed', String(!open));
        map.classList.toggle('active', open);
        map.setAttribute('aria-pressed', String(open));
    }
    dialog.addEventListener('click', () => {
        setView(false);
        frame.contentWindow.postMessage({ source: 'dsh-synapse', type: 'synapse:map-closed' }, window.location.origin);
    });
    map.addEventListener('click', () => setView(true));
    // Synapse 0.5.11 会在收到 iframe 就绪回执时去掉 hidden，即使地图已经关闭。
    window.addEventListener('message', event => {
        if (event.origin === window.location.origin && event.data?.source === 'dsh-synapse' &&
            event.data.type === 'synapse:map-ready') {
            overlay.hidden = false;
            overlay.classList.remove('is-opening');
        }
    });
    const reportReady = () => window.dispatchEvent(new window.MessageEvent('message', {
        data: { source: 'dsh-synapse', type: 'synapse:map-ready' },
        origin: window.location.origin, source: frame.contentWindow
    }));
    return { dialog, map, overlay, frame, setView, reportReady };
}

function branchView(document) {
    return {
        dialog: document.querySelector('.bl-dsh-switch [data-view="dialog"]'),
        workbench: document.querySelector('.bl-dsh-switch [data-view="branch-lens"]'),
        overlay: document.querySelector('.bl-dsh-overlay')
    };
}

function assertActiveView(branch, synapse, expected) {
    const branchOpen = expected === '枝镜';
    const mapOpen = expected === '会话地图';
    assert.equal(branch.overlay.hidden, !branchOpen, '枝镜覆盖层显隐');
    assert.equal(synapse.overlay.hidden, !mapOpen, '会话地图覆盖层显隐');
    assert.equal(branch.workbench.getAttribute('aria-pressed'), String(branchOpen), '枝镜按下状态');
    assert.equal(branch.dialog.getAttribute('aria-pressed'), String(!branchOpen), '枝镜对话按下状态');
    assert.equal(synapse.map.getAttribute('aria-pressed'), String(mapOpen), '会话地图按下状态');
    assert.equal(synapse.dialog.getAttribute('aria-pressed'), String(!mapOpen), 'Synapse 对话按下状态');
    assert.equal(synapse.map.classList.contains('active'), mapOpen, '会话地图高亮');
    assert.equal(synapse.dialog.classList.contains('active'), !mapOpen, 'Synapse 对话高亮');
}

function shortcut(target, options) {
    const view = target.ownerDocument?.defaultView ?? target;
    const event = new view.KeyboardEvent('keydown', {
        code: 'KeyB', altKey: true, shiftKey: true, bubbles: true, cancelable: true, ...options
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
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

test('无 Synapse 时胶囊与快捷键正常开关，保留 iframe 并同步最新工作区', async t => {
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

    hide.click();
    assert.equal(overlay.hidden, true);
    sessions.set(active('/while-hidden'));
    await nextTurn();
    assert.equal(requested.at(-1), '/latest');

    assert.equal(shortcut(document.querySelector('input')), false);
    assert.equal(shortcut(window, { isComposing: true }), false);
    assert.equal(overlay.hidden, true);
    assert.equal(shortcut(window), true);
    assert.equal(overlay.hidden, false);
    assert.equal(overlay.querySelector('iframe'), frame);
    await nextTurn();
    assert.equal(requested.at(-1), '/while-hidden');
    assert.equal(shortcut(window), true);
    assert.equal(overlay.hidden, true);
    assert.equal(overlay.querySelector('iframe'), frame);
});

for (const method of ['胶囊点击', '宿主 Alt+Shift+B', '会话地图 iframe 内 Alt+Shift+B']) {
    test(`对话 → 会话地图 → 枝镜 → 对话（${method}）`, t => {
        const { entry, window, context } = browser(t);
        const synapse = synapseFixture(window);
        entry.factory().apply(context);
        const branch = branchView(window.document);
        const mapClosed = t.mock.method(synapse.frame.contentWindow, 'postMessage', (message, origin) => {
            assert.equal(message.type, 'synapse:map-closed');
            assert.equal(origin, window.location.origin);
            assert.equal(branch.overlay.hidden, true, '先完成 Synapse 原生退场，再激活枝镜');
        });
        assertActiveView(branch, synapse, '对话');
        synapse.map.click();
        synapse.reportReady();
        assertActiveView(branch, synapse, '会话地图');
        assert.equal(synapse.overlay.classList.contains('is-opening'), false);

        if (method === '胶囊点击') {
            branch.workbench.click();
        } else if (method === '宿主 Alt+Shift+B') {
            synapse.map.focus();
            assert.equal(shortcut(synapse.map), true);
        } else {
            const canvas = synapse.frame.contentDocument.createElement('button');
            synapse.frame.contentDocument.body.append(canvas);
            canvas.focus();
            assert.equal(window.document.activeElement, synapse.frame);
            assert.equal(shortcut(canvas), true);
            assert.equal(window.document.activeElement, branch.workbench);
        }
        assertActiveView(branch, synapse, '枝镜');
        assert.equal(mapClosed.mock.callCount(), 1);
        assert.equal(synapse.overlay.querySelector('iframe'), synapse.frame);
        const branchFrame = branch.overlay.querySelector('iframe');
        assert.ok(branchFrame);

        branch.dialog.click();
        assertActiveView(branch, synapse, '对话');
        assert.equal(branch.overlay.querySelector('iframe'), branchFrame);
        assert.equal(mapClosed.mock.callCount(), 1);
    });
}

test('对话 → 枝镜 → 会话地图 → 对话，再用两枚对话按钮跨插件退场', t => {
    const { entry, window, context } = browser(t);
    entry.factory().apply(context);
    const synapse = synapseFixture(window);
    const branch = branchView(window.document);
    branch.workbench.click();
    assertActiveView(branch, synapse, '枝镜');
    const branchFrame = branch.overlay.querySelector('iframe');
    synapse.map.focus();
    synapse.map.click();
    assertActiveView(branch, synapse, '会话地图');
    assert.equal(window.document.activeElement, synapse.map);
    synapse.dialog.click();
    assertActiveView(branch, synapse, '对话');

    branch.workbench.click();
    synapse.dialog.click();
    assertActiveView(branch, synapse, '对话');
    synapse.map.click();
    branch.dialog.click();
    assertActiveView(branch, synapse, '对话');
    assert.equal(branch.overlay.querySelector('iframe'), branchFrame);
    assert.equal(synapse.overlay.querySelector('iframe'), synapse.frame);
});

test('快速交替切换后保留最后一次选择，迟到的地图就绪回执不会重新展开', async t => {
    const { entry, window, context } = browser(t);
    const synapse = synapseFixture(window);
    entry.factory().apply(context);
    const branch = branchView(window.document);
    for (let i = 0; i < 3; i++) {
        synapse.map.click();
        assertActiveView(branch, synapse, '会话地图');
        branch.workbench.click();
        assertActiveView(branch, synapse, '枝镜');
    }
    synapse.reportReady();
    await Promise.resolve();
    assertActiveView(branch, synapse, '枝镜');
    branch.dialog.click();
    synapse.reportReady();
    await Promise.resolve();
    assertActiveView(branch, synapse, '对话');
});

test('Synapse 在没有点击的情况下去掉 hidden，枝镜在下一帧前自动退场', async t => {
    const { entry, window, context } = browser(t);
    entry.factory().apply(context);
    const synapse = synapseFixture(window);
    const branch = branchView(window.document);
    branch.workbench.click();
    const branchFrame = branch.overlay.querySelector('iframe');

    synapse.overlay.removeAttribute('hidden');
    await Promise.resolve();
    assert.equal(branch.overlay.hidden, true);
    assert.equal(branch.workbench.getAttribute('aria-pressed'), 'false');
    assert.equal(synapse.overlay.hidden, false);
    synapse.dialog.click();
    branch.workbench.click();
    synapse.setView(true);
    await Promise.resolve();
    assertActiveView(branch, synapse, '会话地图');
    assert.equal(branch.overlay.querySelector('iframe'), branchFrame);
    assert.equal(synapse.overlay.querySelector('iframe'), synapse.frame);
});
