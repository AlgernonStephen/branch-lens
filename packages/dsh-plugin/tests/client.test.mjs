import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Script } from 'node:vm';
import { JSDOM } from 'jsdom';
import { tsImport } from 'tsx/esm/api';

const {
    DEFAULT_SPLIT_RATIO, DEFAULT_SWITCH_STYLE, SWITCH_POSITION_KEY, SWITCH_STYLE_KEY,
    WORKBENCH_LAYOUT_KEY, WORKBENCH_SPLIT_RATIO_KEY, clampSwitchPosition, clearSplitRatio, clearSwitchPosition,
    computeAvoidancePosition, computeSplitWidth, extractActiveDshContext, extractActiveWorkspacePath,
    formatShortcutHint, isSwitchStyle, readLayoutMode, readSplitRatio, readSwitchPosition,
    readSwitchStyle, writeLayoutMode, writeSplitRatio, writeSwitchPosition, writeSwitchStyle
} = await tsImport('../src/client/switchLayout.ts', import.meta.url);
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const script = new Script(await readFile(new URL('../dist/client.js', import.meta.url), 'utf8'));

function rect(left, top, width, height) {
    return { left, top, width, height, right: left + width, bottom: top + height };
}

test('切换入口默认使用极简单键，持久化合法样式并回落脏数据', () => {
    const { window } = new JSDOM('', { url: 'http://127.0.0.1:3080/' });
    const { localStorage } = window;
    assert.equal(SWITCH_STYLE_KEY, 'branch-lens:dsh-switch-style');
    assert.equal(DEFAULT_SWITCH_STYLE, 'compact-badge');
    assert.equal(readSwitchStyle(localStorage), 'compact-badge');
    for (const style of ['recessed-segmented', 'compact-badge']) {
        assert.equal(isSwitchStyle(style), true);
        writeSwitchStyle(localStorage, style);
        assert.equal(localStorage.getItem('branch-lens:dsh-switch-style'), style);
        assert.equal(readSwitchStyle(localStorage), style);
    }
    for (const dirty of ['自动', '"compact-badge"', '', null, 0]) {
        assert.equal(isSwitchStyle(dirty), false);
        localStorage.setItem(SWITCH_STYLE_KEY, dirty);
        assert.equal(readSwitchStyle(localStorage), 'compact-badge');
    }
    assert.equal(readSwitchStyle({ getItem() { throw new Error('浏览器禁用存储'); } }), 'compact-badge');
    window.close();
});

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

test('分屏比例按窗口夹紧并保留布局偏好，存储无效时回到默认分屏', () => {
    const { window } = new JSDOM('', { url: 'http://127.0.0.1:3080/' });
    const { localStorage } = window;
    for (const [viewport, ratio, widthPx, leftChatPx] of [
        [1000, DEFAULT_SPLIT_RATIO, 620, 380],
        [1000, 0.1, 460, 540],
        [2001, 1, 1640, 361],
        [800, DEFAULT_SPLIT_RATIO, 480, 320],
        [801, 1, 481, 320]
    ]) {
        assert.deepEqual(computeSplitWidth(viewport, ratio), { effectiveMode: 'split', widthPx, leftChatPx });
    }
    assert.equal(readLayoutMode(localStorage), 'split');
    assert.equal(readSplitRatio(localStorage), 0.62);
    writeLayoutMode(localStorage, 'split');
    assert.deepEqual(computeSplitWidth(799, DEFAULT_SPLIT_RATIO), {
        effectiveMode: 'fullscreen', widthPx: 799, leftChatPx: 0
    });
    assert.equal(localStorage.getItem(WORKBENCH_LAYOUT_KEY), 'split');
    writeLayoutMode(localStorage, 'fullscreen');
    assert.equal(readLayoutMode(localStorage), 'fullscreen');
    localStorage.setItem(WORKBENCH_LAYOUT_KEY, '意外值');
    assert.equal(readLayoutMode(localStorage), 'split');
    writeSplitRatio(localStorage, 0.71);
    assert.equal(readSplitRatio(localStorage), 0.71);
    clearSplitRatio(localStorage);
    assert.equal(localStorage.getItem(WORKBENCH_SPLIT_RATIO_KEY), null);
    for (const value of ['-0.2', '2', '"0.7"', 'NaN', '']) {
        localStorage.setItem(WORKBENCH_SPLIT_RATIO_KEY, value);
        assert.equal(readSplitRatio(localStorage), 0.62);
    }
    window.close();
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

test('提取主视图会话标题、工作区标识及非 Git 目录，兼容旧标题和无路径会话', () => {
    const current = { id: 'current', title: '原始标题', displayTitle: '展示标题', retainedBy: { mainView: 1 } };
    const sessions = { byId: { old: { id: 'old', cwd: '/old', retainedBy: { mainView: 0 } }, current } };
    const first = { workspaceId: 'first', path: '/other', title: '其他', sessionIds: ['old'] };
    const matched = { workspaceId: 'default', path: '/default-workspace', title: '默认工作区', sessionIds: ['current'] };
    const workspaces = { items: [first, matched] };
    const expected = {
        cwd: '/default-workspace', sessionId: 'current', sessionTitle: '展示标题',
        workspaceId: 'default', workspaceTitle: '默认工作区'
    };
    assert.deepEqual(extractActiveDshContext(sessions, workspaces), expected);
    current.displayTitle = '';
    current.cwd = '/active-cwd';
    expected.sessionTitle = '原始标题';
    assert.deepEqual(extractActiveDshContext(sessions, workspaces), { ...expected, cwd: '/active-cwd' });
    delete current.cwd;
    assert.deepEqual(extractActiveDshContext(sessions, { items: [first, { ...matched, path: null }] }),
        { ...expected, cwd: '/other' });
    assert.deepEqual(JSON.parse(JSON.stringify(extractActiveDshContext(sessions, { items: [] }))),
        { sessionId: 'current', sessionTitle: '原始标题' });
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

function browser(t, style = DEFAULT_SWITCH_STYLE) {
    const dom = new JSDOM('<!doctype html><input>', {
        url: 'http://127.0.0.1:3080/', pretendToBeVisual: true, runScripts: 'outside-only'
    });
    const { window } = dom;
    window.fetch = async () => ({ ok: false });
    if (style !== DEFAULT_SWITCH_STYLE) writeSwitchStyle(window.localStorage, style);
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
    const pill = document.querySelector('.bl-dsh-switch');
    const compact = pill.querySelector('.bl-dsh-compact-btn');
    return {
        pill,
        dialog: compact.hidden ? pill.querySelector('[data-view="dialog"]') : compact,
        workbench: compact.hidden ? pill.querySelector('[data-view="branch-lens"]') : compact,
        overlay: document.querySelector('.bl-dsh-overlay')
    };
}

function mockPillRect(window, pill, width = 210) {
    pill.getBoundingClientRect = () => rect(
        pill.style.left ? parseFloat(pill.style.left) : (window.innerWidth - width) / 2,
        pill.style.top ? parseFloat(pill.style.top) : 60,
        width, 32
    );
}

function assertActiveView(branch, synapse, expected) {
    const branchOpen = expected === '枝镜';
    const mapOpen = expected === '会话地图';
    assert.equal(branch.overlay.hidden, !branchOpen, '枝镜覆盖层显隐');
    assert.equal(branch.pill.dataset.active, branchOpen ? 'branch-lens' : 'chat');
    assert.equal(synapse.overlay.hidden, !mapOpen, '会话地图覆盖层显隐');
    assert.equal(branch.workbench.getAttribute('aria-pressed'), String(branchOpen), '枝镜按下状态');
    if (branch.dialog !== branch.workbench) {
        assert.equal(branch.dialog.getAttribute('aria-pressed'), String(!branchOpen), '枝镜对话按下状态');
    }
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

function pointer(window, target, type, clientX, clientY) {
    target.dispatchEvent(Object.assign(new window.MouseEvent(type, { clientX, clientY, bubbles: true }), { pointerId: 1 }));
}

function contextMenu(window, target) {
    const event = new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    target.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    return window.document.querySelector('.bl-dsh-menu[role="menu"]');
}

function webMessage(window, type, data, overrides) {
    window.dispatchEvent(new window.MessageEvent('message', {
        origin: window.location.origin, source: window,
        data: { source: 'branch-lens-web', type, ...data }, ...overrides
    }));
}

const nextTurn = () => new Promise(resolve => setImmediate(resolve));
const nextLayout = window => new Promise(resolve => window.requestAnimationFrame(resolve));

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
    assert.equal(pill.dataset.style, 'compact-badge');
    assert.equal(pill.dataset.active, 'chat');
    assert.equal(pill.querySelector('.bl-dsh-compact-btn').hidden, false);
    assert.equal(pill.querySelector('.bl-dsh-segmented').hidden, true);
    assert.equal(pill.querySelector('.bl-dsh-compact-label').textContent, '打开枝镜');
    const expectedShortcut = process.platform === 'darwin' ? '⌥⇧B' : 'Alt+Shift+B';
    assert.equal(pill.querySelector('.bl-dsh-compact-kbd').textContent, expectedShortcut);
    assert.equal(pill.querySelector('.bl-dsh-compact-btn').title.includes('双击复位'), false);
    assert.equal(pill.querySelector('.bl-dsh-compact-btn').title.includes(expectedShortcut), true);
    assert.equal(pill.querySelector('[data-view="dialog"]').title.includes(expectedShortcut), true);
    assert.equal(pill.querySelector('[data-view="branch-lens"]').title.includes(expectedShortcut), true);
    assert.equal(window.getComputedStyle(pill.querySelector('.bl-dsh-segmented')).display, 'none');
    assert.ok(window.document.querySelector('.bl-dsh-overlay').hidden);
});

test('极简单键和内凹分段按钮都显示双路径棱镜折枝标志', t => {
    for (const style of ['compact-badge', 'recessed-segmented']) {
        const { entry, window, context } = browser(t, style);
        entry.factory().apply(context);
        const { workbench } = branchView(window.document);
        const logo = workbench.querySelector('svg.bl-dsh-branch-svg');
        assert.ok(logo);
        assert.equal(logo.getAttribute('viewBox'), '0 0 64 64');
        assert.equal(logo.querySelectorAll('path').length, 2);
        assert.equal(logo.querySelector('path.bl-dsh-logo-trunk').getAttribute('d'), 'M7 57V24L24 7H38V21L21 38V57H7Z');
        assert.equal(logo.querySelector('path.bl-dsh-logo-branch').getAttribute('d'), 'M26 48V38L57 7V31L40 48H26Z');
        assert.equal(workbench.querySelector('svg circle'), null);
    }
});

test('按平台动态显示快捷键提示文案，并为内凹白键补齐 title 提示', t => {
    assert.equal(formatShortcutHint({ platform: 'MacIntel', userAgent: '' }), '⌥⇧B');
    assert.equal(formatShortcutHint({ platform: 'Win32', userAgent: 'Mozilla/5.0 (darwin)' }), 'Alt+Shift+B');
    assert.equal(formatShortcutHint({ platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (darwin)' }), 'Alt+Shift+B');
    assert.equal(formatShortcutHint({ platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }), '⌥⇧B');
    assert.equal(formatShortcutHint({ platform: '', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }), 'Alt+Shift+B');
    assert.equal(formatShortcutHint({ platform: '', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }), 'Alt+Shift+B');

    for (const [platform, userAgent, expected] of [
        ['MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', '⌥⇧B'],
        ['Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Alt+Shift+B'],
        ['Linux x86_64', 'Mozilla/5.0 (X11; Linux x86_64)', 'Alt+Shift+B']
    ]) {
        const { entry, window, context } = browser(t);
        Object.defineProperty(window.navigator, 'platform', { value: platform, configurable: true });
        Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true });
        entry.factory().apply(context);
        const pill = window.document.querySelector('.bl-dsh-switch');
        const compactBtn = pill.querySelector('.bl-dsh-compact-btn');
        const dialogBtn = pill.querySelector('[data-view="dialog"]');
        const branchBtn = pill.querySelector('[data-view="branch-lens"]');
        assert.equal(pill.querySelector('.bl-dsh-compact-kbd').textContent, expected);
        assert.equal(compactBtn.title.includes(expected), true);
        assert.equal(compactBtn.title.includes('右键'), true);
        assert.equal(compactBtn.title.includes('双击复位'), false);
        assert.equal(dialogBtn.title.includes(expected), true);
        assert.equal(dialogBtn.title.includes('右键'), true);
        assert.equal(branchBtn.title.includes(expected), true);
        assert.equal(branchBtn.title.includes('右键'), true);
    }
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
    const { entry, window, context, sessions, workspaces, disposers } = browser(t, 'recessed-segmented');
    const { document } = window;
    const { apply } = entry.factory();
    apply(context);
    contextMenu(window, document.querySelector('.bl-dsh-switch'));
    const stale = document.querySelector('.bl-dsh-switch');
    apply(context);
    const pill = document.querySelector('.bl-dsh-switch');
    assert.notEqual(pill, stale);
    assert.equal(sessions.listeners.size, 1);
    assert.equal(workspaces.listeners.size, 1);
    assert.equal(document.querySelectorAll('style[data-bl-dsh-style]').length, 1);
    assert.equal(document.querySelector('.bl-dsh-menu'), null);
    pill.getBoundingClientRect = () => rect(parseFloat(pill.style.left) || 190, parseFloat(pill.style.top) || 24, 120, 36);
    const other = document.createElement('div');
    other.className = 'dsh-synapse-switch';
    other.getBoundingClientRect = () => rect(260, 24, 100, 36);
    document.body.append(other);
    await nextLayout(window);
    assert.equal(pill.style.left, '372px');

    const grip = pill.querySelector('.bl-dsh-grip');
    grip.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }));
    assert.equal(pill.style.left, '380px');
    assert.equal(readSwitchPosition(window.localStorage).left, 380);
    let captured;
    grip.setPointerCapture = id => { captured = id; };
    pointer(window, grip, 'pointerdown', 386, 28);
    pointer(window, grip, 'pointermove', 416, 48);
    pointer(window, grip, 'pointerup', 416, 48);
    assert.equal(captured, 1);
    assert.deepEqual(readSwitchPosition(window.localStorage), { left: 410, top: 44 });
    grip.dispatchEvent(new window.MouseEvent('dblclick'));
    assert.equal(pill.style.left, '372px');
    assert.equal(readSwitchPosition(window.localStorage), null);

    const track = pill.querySelector('.bl-dsh-segmented');
    track.setPointerCapture = id => { captured = id; };
    pointer(window, track, 'pointerdown', 373, 25);
    pointer(window, track, 'pointermove', 373, 33);
    pointer(window, track, 'lostpointercapture', 373, 33);
    assert.equal(captured, 1);
    assert.deepEqual(readSwitchPosition(window.localStorage), { left: 372, top: 32 });
    assert.equal(document.querySelector('.bl-dsh-overlay').hidden, true);

    const extra = document.createElement('div');
    extra.className = 'bl-dsh-switch';
    const extraMenu = document.createElement('div');
    extraMenu.className = 'bl-dsh-menu';
    document.body.append(extra, extraMenu);
    const menu = contextMenu(window, track);
    await new Promise(resolve => window.setTimeout(resolve, 520));
    assert.equal(document.querySelectorAll('.bl-dsh-switch').length, 1);
    assert.deepEqual([...document.querySelectorAll('.bl-dsh-menu')], [menu]);
    disposers.at(-1)();
    assert.equal(document.querySelector('.bl-dsh-host, .bl-dsh-menu, style[data-bl-dsh-style]'), null);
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
        requested.push(JSON.parse(options.body).cwd);
        if (requested.length === 1) return new Promise(resolve => { firstDone = resolve; });
        return Promise.resolve();
    };
    entry.factory().apply(context);
    const overlay = document.querySelector('.bl-dsh-overlay');
    const pill = document.querySelector('.bl-dsh-switch');
    const toggle = pill.querySelector('.bl-dsh-compact-btn');
    workspaces.set({ items: [{ path: '/first', sessionIds: [] }] });
    assert.equal(overlay.querySelector('iframe'), null);
    toggle.click();
    const frame = overlay.querySelector('iframe');
    assert.equal(frame.getAttribute('src'), 'branch-lens/?host=harness-page');
    assert.equal(overlay.hidden, false);
    assert.equal(toggle.querySelector('.bl-dsh-compact-label').textContent, '← 返回对话');
    assert.equal(toggle.getAttribute('aria-pressed'), 'true');
    await nextTurn();
    assert.deepEqual(requested, ['/first']);
    const active = cwd => ({ byId: { session: { id: 'session', cwd, retainedBy: { mainView: 1 } } } });
    sessions.set(active('/old'));
    sessions.set(active('/latest'));
    firstDone();
    await nextTurn();
    assert.deepEqual(requested, ['/first', '/latest']);

    toggle.click();
    assert.equal(overlay.hidden, true);
    assert.equal(toggle.querySelector('.bl-dsh-compact-label').textContent, '打开枝镜');
    assert.equal(overlay.querySelector('iframe'), frame);
    sessions.set(active('/while-hidden'));
    await nextTurn();
    assert.equal(requested.at(-1), '/latest');

    assert.equal(shortcut(window, { isComposing: true }), false);
    assert.equal(shortcut(window, { repeat: true }), false);
    assert.equal(shortcut(window, { ctrlKey: true }), false);
    assert.equal(shortcut(window, { metaKey: true }), false);
    assert.equal(overlay.hidden, true);
    assert.equal(shortcut(document.querySelector('input'), { key: 'ı' }), true);
    assert.equal(overlay.hidden, false);
    assert.equal(overlay.querySelector('iframe'), frame);
    await nextTurn();
    assert.equal(requested.at(-1), '/while-hidden');
    assert.equal(shortcut(window), true);
    assert.equal(overlay.hidden, true);
    assert.equal(overlay.querySelector('iframe'), frame);
});

test('打开默认分屏收缩宿主，窄窗口临时全屏，切换和退场复用 iframe 并清除宿主样式', t => {
    const { entry, window, context, disposers } = browser(t);
    const { document, localStorage } = window;
    const html = document.documentElement;
    const widthVar = '--bl-dsh-split-width';
    const splitAttr = 'data-bl-dsh-split';
    const restored = () => {
        assert.equal(html.hasAttribute(splitAttr), false);
        assert.equal(html.style.getPropertyValue(widthVar), '');
    };
    const root = document.createElement('div');
    root.id = 'root';
    root.append(document.querySelector('input'));
    document.body.append(root);
    window.innerWidth = 1000;
    const synapse = synapseFixture(window);
    entry.factory().apply(context);
    const branch = branchView(document);
    const pillLayout = branch.pill.querySelector('[data-action="toggle-layout"]');
    const resize = t.mock.fn();
    window.addEventListener('resize', resize);
    assert.equal(pillLayout.hidden, true);
    branch.workbench.click();
    assert.equal(branch.overlay.dataset.layout, 'split');
    assert.deepEqual([...document.querySelectorAll('[data-action="toggle-layout"]')], [pillLayout]);
    assert.equal(pillLayout.hidden, false);
    assert.notEqual(window.getComputedStyle(pillLayout).display, 'none');
    assert.equal(pillLayout.textContent, '⤢ 全屏');
    assert.equal(html.getAttribute(splitAttr), 'true');
    assert.equal(html.style.getPropertyValue(widthVar), '620px');
    assert.equal(resize.mock.callCount(), 1);
    const rules = [...document.querySelector('style[data-bl-dsh-style]').sheet.cssRules];
    const hostRule = rules.find(rule => rule.selectorText?.startsWith('html[data-bl-dsh-split'));
    assert.match(hostRule.style.getPropertyValue('width'), /calc\(100% - var\(--bl-dsh-split-width, 62%\)\)/);
    assert.deepEqual([...document.querySelectorAll(hostRule.selectorText)], [root]);
    const property = (selector, name) => rules.find(rule => rule.selectorText === selector).style.getPropertyValue(name);
    assert.equal(property('.bl-dsh-overlay[data-layout="split"]', 'top'), '0');
    assert.match(property('.bl-dsh-overlay', 'inset'),
        /^var\(--dsh-frame-chrome-top,\s*var\(--dsh-frame-top-clearance,\s*0px\)\) 0 0$/);
    assert.equal(property('html[data-fullscreen] .bl-dsh-overlay', 'top'), '0');
    const frame = branch.overlay.querySelector('iframe');
    const frameWindow = frame.contentWindow;
    const messages = t.mock.method(frameWindow, 'postMessage', () => {});

    pillLayout.click();
    assert.equal(branch.overlay.dataset.layout, 'fullscreen');
    assert.equal(pillLayout.textContent, '◧ 显示对话');
    assert.equal(pillLayout.getAttribute('aria-pressed'), 'true');
    assert.equal(readLayoutMode(localStorage), 'fullscreen');
    restored();
    assert.equal(resize.mock.callCount(), 2);
    pillLayout.click();
    assert.equal(branch.overlay.dataset.layout, 'split');
    assert.equal(pillLayout.getAttribute('aria-pressed'), 'false');
    assert.equal(readLayoutMode(localStorage), 'split');

    window.innerWidth = 799;
    window.dispatchEvent(new window.Event('resize'));
    assert.equal(branch.overlay.dataset.layout, 'fullscreen');
    assert.equal(localStorage.getItem(WORKBENCH_LAYOUT_KEY), 'split');
    restored();
    window.innerWidth = 800;
    window.dispatchEvent(new window.Event('resize'));
    assert.equal(branch.overlay.dataset.layout, 'split');
    assert.equal(html.style.getPropertyValue(widthVar), '480px');
    assert.equal(branch.overlay.querySelector('iframe'), frame);
    assert.equal(frame.contentWindow, frameWindow);
    assert.equal(frame.getAttribute('src'), 'branch-lens/?host=harness-page');
    assert.deepEqual(messages.mock.calls.map(({ arguments: [data, origin] }) => [data.source, data.type, data.mode, origin]),
        ['fullscreen', 'split', 'fullscreen', 'split'].map(mode => ['branch-lens-dsh', 'bl:layout-mode', mode, window.location.origin]));

    branch.dialog.click();
    restored();
    const menu = contextMenu(window, branch.pill);
    assert.equal(menu.querySelector('[data-layout-option="split"]').getAttribute('aria-checked'), 'true');
    menu.querySelector('[data-layout-option="fullscreen"]').click();
    branch.workbench.click();
    assert.equal(branch.overlay.dataset.layout, 'fullscreen');
    restored();
    contextMenu(window, branch.pill).querySelector('[data-layout-option="split"]').click();
    assert.equal(branch.overlay.dataset.layout, 'split');
    const mapEntry = t.mock.fn(() => [html.hasAttribute(splitAttr), html.style.getPropertyValue(widthVar)]);
    synapse.map.addEventListener('click', mapEntry);
    synapse.map.click();
    assert.deepEqual(mapEntry.mock.calls[0].result, [false, '']);
    assert.equal(branch.overlay.hidden, true);
    restored();
    branch.workbench.click();
    assert.equal(synapse.overlay.hidden, true);
    assert.equal(html.getAttribute(splitAttr), 'true');
    assert.equal(branch.overlay.querySelector('iframe'), frame);
    disposers.at(-1)();
    restored();
});

function splitWithDshToolbar(t, markup) {
    const { entry, window, context } = browser(t);
    const { document } = window;
    window.innerWidth = 1000;
    const toolbar = document.createElement('header');
    toolbar.innerHTML = markup;
    document.body.append(toolbar);
    entry.factory().apply(context);
    const branch = branchView(document);
    branch.workbench.click();
    assert.equal(branch.overlay.dataset.layout, 'split');
    branch.overlay.getBoundingClientRect = () => rect(380, 0, 620, 768);
    return { window, branch, toolbar };
}

const sidebarIcon = '<svg><rect width="18" height="14"/><path d="M12 0v14"/></svg>';
const moreIcon = '<svg><circle cx="4"/><circle cx="10"/><circle cx="16"/></svg>';

for (const [name, label, bounds] of [
    ['展开侧边栏', 'aria-label="展开侧边栏"', rect(343, 24, 32, 32)],
    ['纯 SVG', '', rect(343, 24, 32, 32)],
    ['显式右侧栏', 'title="展开右侧栏"', rect(207, 24, 56, 32)],
    ['宿主菜单类名与非激活标记', 'aria-label="展开侧边栏" class="header-menu-btn" data-active="false"', rect(343, 24, 32, 32)]
]) {
    test(`分屏拦截折叠的 DSH 右侧栏按钮并同步全屏（${name}）`, t => {
        const { window, branch, toolbar } = splitWithDshToolbar(t, `
            <button id="more">${moreIcon}</button><button id="sidebar" ${label}>${sidebarIcon}</button>
        `);
        const more = toolbar.querySelector('#more');
        const sidebar = toolbar.querySelector('#sidebar');
        more.getBoundingClientRect = () => rect(307, 24, 32, 32);
        sidebar.getBoundingClientRect = () => bounds;
        const nativeClick = t.mock.fn();
        sidebar.addEventListener('click', nativeClick);
        const messages = t.mock.method(branch.overlay.querySelector('iframe').contentWindow, 'postMessage', () => {});

        const click = new window.MouseEvent('click', { bubbles: true, cancelable: true });
        sidebar.querySelector('rect').dispatchEvent(click);

        assert.equal(click.defaultPrevented, true);
        assert.equal(nativeClick.mock.callCount(), 0);
        assert.equal(branch.overlay.dataset.layout, 'fullscreen');
        assert.deepEqual(messages.mock.calls.map(({ arguments: [data, origin] }) => [data.source, data.type, data.mode, origin]),
            [['branch-lens-dsh', 'bl:layout-mode', 'fullscreen', window.location.origin]]);
    });
}

for (const [name, attributes, tooltip] of [
    ['按钮按下态', 'aria-pressed="true" aria-label="收起侧边栏"', ''],
    ['中文提示', 'aria-describedby="missing sidebar-tooltip"', '<span id="sidebar-tooltip">收起侧边栏</span>'],
    ['关闭侧边栏', 'title="关闭侧边栏"', '']
]) {
    test(`分屏先放行 DSH 原生收起，再切换全屏（${name}）`, async t => {
        const { window, branch, toolbar } = splitWithDshToolbar(t, `
            <button ${attributes}>${sidebarIcon}</button>${tooltip}
            <section class="blank-sidebar"></section>
        `);
        const sidebar = toolbar.querySelector('button');
        sidebar.getBoundingClientRect = () => rect(343, 24, 32, 32);
        const blankSidebar = toolbar.querySelector('.blank-sidebar');
        const nativeClick = t.mock.fn(event => {
            assert.equal(event.defaultPrevented, false);
            assert.equal(branch.overlay.dataset.layout, 'split');
            blankSidebar.hidden = true;
        });
        toolbar.addEventListener('click', nativeClick);

        sidebar.click();
        assert.equal(nativeClick.mock.callCount(), 1);
        assert.equal(blankSidebar.hidden, true);
        await nextLayout(window);
        assert.equal(branch.overlay.dataset.layout, 'fullscreen');
        branch.pill.querySelector('[data-action="toggle-layout"]').click();
        assert.equal(branch.overlay.dataset.layout, 'split');
        assert.equal(blankSidebar.hidden, true);
    });
}

test('分屏放行历史侧栏、新建对话、更多菜单及其他顶栏外按钮', t => {
    const { branch, toolbar } = splitWithDshToolbar(t, `
        <button aria-label="展开侧边栏">${sidebarIcon}</button>
        <button data-testid="new-chat"><svg><path d="M4 0v8M0 4h8"/></svg></button>
        <button><svg><path d="M5 2v8"/></svg></button>
        <button>${moreIcon}</button>
        <button aria-label="展开右侧边栏">${sidebarIcon}</button>
        <button aria-label="展开右侧边栏">${sidebarIcon}</button>
        <button aria-label="展开右侧边栏">${sidebarIcon}</button>
        <button aria-label="展开右侧边栏">${sidebarIcon}</button>
    `);
    const [history, newChat, otherIcon, more, sidebar, below, beyond, hidden] = toolbar.querySelectorAll('button');
    const nativeClick = t.mock.fn();
    toolbar.addEventListener('click', nativeClick);
    for (const [button, bounds] of [
        [history, rect(8, 24, 32, 32)], [newChat, rect(261, 24, 32, 32)], [otherIcon, rect(294, 24, 32, 32)],
        [more, rect(307, 24, 32, 32)], [below, rect(343, 57, 32, 32)],
        [beyond, rect(355, 24, 32, 32)], [hidden, rect(375, 24, 0, 32)]
    ]) button.getBoundingClientRect = () => bounds;
    sidebar.getBoundingClientRect = () => rect(343, 24, 32, 32);

    const allowed = [history, newChat, otherIcon, more, below, beyond, hidden];
    for (const button of allowed) button.click();
    sidebar.remove();
    more.click();
    newChat.getBoundingClientRect = () => rect(343, 24, 32, 32);
    newChat.click();
    newChat.dataset.testid = 'more-actions';
    newChat.click();
    assert.deepEqual(nativeClick.mock.calls.map(({ arguments: [event] }) => [event.target, event.defaultPrevented]),
        [...allowed, more, newChat, newChat].map(button => [button, false]));
    assert.equal(branch.overlay.dataset.layout, 'split');
});

test('全屏及关闭枝镜后，DSH 右侧栏按钮始终放行', t => {
    const { branch, toolbar } = splitWithDshToolbar(t, `<button aria-label="展开右侧边栏">${sidebarIcon}</button>`);
    const sidebar = toolbar.querySelector('button');
    sidebar.getBoundingClientRect = () => rect(343, 24, 32, 32);
    const nativeClick = t.mock.fn();
    sidebar.addEventListener('click', nativeClick);

    branch.pill.querySelector('[data-action="toggle-layout"]').click();
    assert.equal(branch.overlay.dataset.layout, 'fullscreen');
    sidebar.click();
    assert.equal(branch.overlay.dataset.layout, 'fullscreen');
    branch.dialog.click();
    assert.equal(branch.overlay.hidden, true);
    sidebar.click();
    assert.equal(branch.overlay.hidden, true);
    assert.deepEqual(nativeClick.mock.calls.map(({ arguments: [event] }) => event.defaultPrevented), [false, false]);
});

test('分屏胶囊随窗口和视图自动停靠，手动拖动优先且右键复位恢复停靠', async t => {
    const { entry, window, context } = browser(t);
    const { document, localStorage } = window;
    window.innerWidth = 1440;
    entry.factory().apply(context);
    const { pill, workbench: compact, overlay } = branchView(document);
    const toggleLayout = pill.querySelector('[data-action="toggle-layout"]');
    mockPillRect(window, pill);
    const assertDocked = (leftChatPx, expectedLeft) => {
        assert.equal(overlay.dataset.layout, 'split');
        const { left, right, top } = pill.getBoundingClientRect();
        assert.equal(left, expectedLeft);
        assert.ok(left >= 8 && right <= leftChatPx - 8);
        assert.equal(top, 60);
    };
    const assertCentered = () => {
        assert.equal(pill.style.left, '');
        assert.equal(pill.style.transform, '');
        const { left, right } = pill.getBoundingClientRect();
        assert.equal((left + right) / 2, window.innerWidth / 2);
    };
    window.dispatchEvent(new window.Event('resize'));
    await nextLayout(window);
    assertCentered();
    compact.click();
    await nextLayout(window);
    assertDocked(547, 169);
    toggleLayout.click();
    assert.equal(overlay.dataset.layout, 'fullscreen');
    assertCentered();
    toggleLayout.click();
    assertDocked(547, 169);

    window.innerWidth = 799;
    window.dispatchEvent(new window.Event('resize'));
    await nextLayout(window);
    assert.equal(overlay.dataset.layout, 'fullscreen');
    assertCentered();
    window.innerWidth = 800;
    window.dispatchEvent(new window.Event('resize'));
    await nextLayout(window);
    assertDocked(320, 55);
    compact.click();
    await nextLayout(window);
    assert.equal(overlay.hidden, true);
    assertCentered();

    compact.click();
    await nextLayout(window);
    compact.setPointerCapture = () => {};
    pointer(window, compact, 'pointerdown', 65, 70);
    pointer(window, compact, 'pointermove', 410, 90);
    pointer(window, compact, 'pointerup', 410, 90);
    assert.deepEqual(readSwitchPosition(localStorage), { left: 400, top: 80 });
    await Promise.resolve();
    toggleLayout.click();
    assert.equal(overlay.dataset.layout, 'fullscreen');
    toggleLayout.click();
    assert.equal(overlay.dataset.layout, 'split');
    compact.click();
    await nextLayout(window);
    assert.equal(overlay.hidden, true);
    compact.click();
    await nextLayout(window);
    assert.equal(overlay.dataset.layout, 'split');
    assert.deepEqual(pill.getBoundingClientRect(), rect(400, 80, 210, 32));
    contextMenu(window, compact).querySelector('[data-action="reset-position"]').click();
    assert.equal(readSwitchPosition(localStorage), null);
    assertDocked(320, 55);
});

test('分屏胶囊优先在左侧避让 Synapse，左侧放不下时回到窗口范围避让', async t => {
    const { entry, window, context } = browser(t);
    const { document } = window;
    window.innerWidth = 1000;
    window.innerHeight = 700;
    const synapse = synapseFixture(window).map.parentElement;
    let synapseRect = rect(12, 60, 110, 32);
    synapse.getBoundingClientRect = () => synapseRect;
    entry.factory().apply(context);
    const { pill, workbench } = branchView(document);
    mockPillRect(window, pill);
    workbench.click();
    await nextLayout(window);
    assert.deepEqual(pill.getBoundingClientRect(), rect(134, 60, 210, 32));

    synapseRect = rect(100, 60, 80, 32);
    synapse.classList.add('test-shifted');
    await nextLayout(window);
    assert.deepEqual(pill.getBoundingClientRect(), rect(85, 104, 210, 32));

    synapseRect = rect(190, 0, 110, 700);
    synapse.classList.add('test-tall');
    await nextLayout(window);
    assert.deepEqual(pill.getBoundingClientRect(), rect(395, 60, 210, 32));
});

test('分割条拖动 rAF 合帧调宽且拖拽期不派发 resize，松手统一派发一次并保存，取消自动还原', async t => {
    const { entry, window, context } = browser(t);
    const { document, localStorage } = window;
    window.innerWidth = 1000;
    entry.factory().apply(context);
    const branch = branchView(document);
    mockPillRect(window, branch.pill);
    branch.workbench.click();
    const splitter = branch.overlay.querySelector('.bl-dsh-splitter');
    assert.equal(splitter.getAttribute('role'), 'separator');
    assert.equal(splitter.getAttribute('aria-orientation'), 'vertical');
    assert.equal(splitter.getAttribute('aria-label'), '拖动调整枝镜分屏宽度');
    const frame = branch.overlay.querySelector('iframe');
    let capture;
    splitter.setPointerCapture = id => { capture = id; };
    splitter.hasPointerCapture = id => capture === id;
    splitter.releasePointerCapture = () => { capture = undefined; };
    const hostWidth = () => document.documentElement.style.getPropertyValue('--bl-dsh-split-width');
    const resize = t.mock.fn();
    window.addEventListener('resize', resize);

    pointer(window, splitter, 'pointerdown', 382, 300);
    assert.equal(capture, 1);
    assert.equal(branch.overlay.dataset.resizing, 'true');
    assert.equal(window.getComputedStyle(frame).pointerEvents, 'none');
    // 同一帧内高频连发多次 pointermove 应合帧到最后一帧值且零次触发 resize
    pointer(window, document.querySelector('input'), 'pointermove', 360, 300);
    pointer(window, document.querySelector('input'), 'pointermove', 332, 300);
    assert.equal(hostWidth(), '620px', 'pointermove 仅排入 rAF，不在此同步重排');
    await nextLayout(window);
    assert.equal(hostWidth(), '670px', '按下位置到分界线的偏移不引起跳动');
    assert.equal(branch.pill.getBoundingClientRect().left, 60, '拖动预览同帧更新胶囊停靠');
    assert.equal(splitter.getAttribute('aria-valuenow'), '670');
    assert.equal(localStorage.getItem(WORKBENCH_SPLIT_RATIO_KEY), null);
    assert.equal(resize.mock.callCount(), 0, '拖拽过程中不派发 resize');
    pointer(window, window, 'pointermove', 200, 300);
    await nextLayout(window);
    assert.equal(hostWidth(), '680px', '左拖达到最小对话宽度后钳制');
    assert.equal(resize.mock.callCount(), 0);
    capture = undefined;
    pointer(window, splitter, 'lostpointercapture', 200, 300);
    for (const [x, width] of [[352, '650px'], [402, '600px'], [502, '500px'], [552, '460px']]) {
        pointer(window, frame, 'pointermove', x, 300);
        await nextLayout(window);
        assert.equal(hostWidth(), width);
    }
    assert.equal(resize.mock.callCount(), 0, '多轮拖动期间仍零次派发 resize');
    pointer(window, window, 'pointermove', 332, 300);
    pointer(window, window, 'pointerup', 332, 300);
    assert.equal(capture, undefined);
    assert.equal(branch.overlay.hasAttribute('data-resizing'), false);
    assert.equal(window.getComputedStyle(frame).pointerEvents, 'auto');
    assert.equal(hostWidth(), '670px');
    assert.equal(readSplitRatio(localStorage), 0.67);
    assert.equal(resize.mock.callCount(), 1, '仅在 pointerup 结束拖拽时派发一次 resize');

    pointer(window, splitter, 'pointerdown', 330, 300);
    pointer(window, window, 'pointermove', 500, 300);
    await nextLayout(window);
    assert.equal(hostWidth(), '500px');
    assert.equal(resize.mock.callCount(), 1);
    pointer(window, window, 'pointercancel', 500, 300);
    assert.equal(hostWidth(), '670px');
    assert.equal(branch.pill.getBoundingClientRect().left, 60, '取消拖动时恢复胶囊停靠');
    assert.equal(readSplitRatio(localStorage), 0.67);
    assert.equal(resize.mock.callCount(), 2, '拖拽取消还原宽度时派发一次 resize');
    splitter.dispatchEvent(new window.MouseEvent('dblclick'));
    assert.equal(hostWidth(), '620px');
    assert.equal(branch.pill.getBoundingClientRect().left, 85);
    assert.equal(localStorage.getItem(WORKBENCH_SPLIT_RATIO_KEY), null);
    for (const [key, expected] of [['ArrowLeft', '650px'], ['ArrowLeft', '680px'], ['ArrowRight', '650px'], ['Home', '620px']]) {
        const event = new window.KeyboardEvent('keydown', { key, cancelable: true });
        splitter.dispatchEvent(event);
        assert.equal(event.defaultPrevented, true);
        assert.equal(hostWidth(), expected);
    }
    assert.equal(localStorage.getItem(WORKBENCH_SPLIT_RATIO_KEY), null);
    assert.equal(branch.overlay.querySelector('iframe'), frame);
});

test('上下文确认后向同源 iframe 推送会话和 Git 状态，并在 iframe load 后补发', async t => {
    const { entry, window, context, sessions, workspaces } = browser(t);
    const { document } = window;
    const workspace = { workspaceId: 'default', path: '/default-workspace', title: '默认', sessionIds: ['first', 'next'] };
    const active = (id, displayTitle) => ({ byId: { [id]: { id, displayTitle, retainedBy: { mainView: 1 } } } });
    workspaces.set({ items: [workspace] });
    sessions.set(active('first', '初始对话'));
    const requested = t.mock.method(window, 'fetch', async () =>
        Response.json({ ok: true, isGitRepo: false, hasGitCommits: false }));
    entry.factory().apply(context);
    const branch = branchView(document);
    branch.workbench.click();
    const frame = branch.overlay.querySelector('iframe');
    const messages = t.mock.method(frame.contentWindow, 'postMessage', () => {});
    const posted = () => messages.mock.calls.map(call => call.arguments).filter(([data]) => data.type === 'bl:dsh-context');
    const expected = {
        cwd: workspace.path, sessionId: 'first', sessionTitle: '初始对话',
        workspaceId: 'default', workspaceTitle: '默认'
    };
    await nextTurn();
    const [url, options] = requested.mock.calls[0].arguments;
    assert.equal(url, 'branch-lens/dsh/sync-repo');
    assert.deepEqual(JSON.parse(options.body), expected);
    assert.equal(posted().length, 1);
    const [data, origin] = posted()[0];
    assert.equal(data.source, 'branch-lens-dsh');
    assert.equal(origin, window.location.origin);
    assert.deepEqual({ ...data.context }, { ...expected, isGitRepo: false, hasGitCommits: false });

    frame.dispatchEvent(new window.Event('load'));
    assert.equal(posted().length, 2);
    assert.equal(posted()[1][0].context, data.context);
    assert.ok(messages.mock.calls.some(({ arguments: [message] }) => message.type === 'bl:layout-mode' && message.mode === 'split'));
    sessions.set(active('first', '初始对话'));
    workspaces.set({ items: [{ ...workspace }] });
    await nextTurn();
    assert.equal(requested.mock.callCount(), 1);
    sessions.set(active('next', '同目录的另一个对话'));
    await nextTurn();
    assert.equal(posted().at(-1)[0].context.sessionId, 'next');
    workspaces.set({ items: [{ ...workspace, title: '工作区已重命名' }] });
    await nextTurn();
    assert.equal(requested.mock.callCount(), 3);
    assert.equal(posted().at(-1)[0].context.workspaceTitle, '工作区已重命名');
});

test('极简单键 8px 防抖区分轻触与拖动，支持方向键微调，双击不再误复位', async t => {
    const { entry, window, context } = browser(t);
    writeLayoutMode(window.localStorage, 'fullscreen');
    entry.factory().apply(context);
    const { pill, workbench: compact, overlay } = branchView(window.document);
    const label = compact.querySelector('.bl-dsh-compact-label');
    const { localStorage } = window;
    pill.getBoundingClientRect = () => rect(parseFloat(pill.style.left) || 190, parseFloat(pill.style.top) || 24, 120, 32);
    const capture = t.mock.fn();
    compact.setPointerCapture = capture;

    // 轻微手抖移动 4px（< 8px）：不进入拖拽、不写入 manual 位置、正常触发点击切换
    pointer(window, label, 'pointerdown', 200, 30);
    pointer(window, compact, 'pointermove', 204, 30);
    assert.equal(pill.hasAttribute('data-dragging'), false);
    pointer(window, compact, 'pointerup', 204, 30);
    compact.click();
    assert.equal(overlay.hidden, false);
    assert.equal(readSwitchPosition(localStorage), null);

    // 移动 7px（仍 < 8px）不触发拖拽
    pointer(window, label, 'pointerdown', 200, 30);
    pointer(window, compact, 'pointermove', 200, 37);
    assert.equal(pill.hasAttribute('data-dragging'), false);
    pointer(window, compact, 'pointerup', 200, 37);
    assert.equal(readSwitchPosition(localStorage), null);

    // 移动 ≥ 8px 才进入拖拽并拦截紧随的一次 click
    pointer(window, label, 'pointerdown', 200, 30);
    pointer(window, compact, 'pointermove', 200, 38);
    assert.equal(pill.hasAttribute('data-dragging'), true);
    pointer(window, compact, 'pointerup', 200, 38);
    compact.click();
    assert.equal(overlay.hidden, false, '打开时拖动不会关闭工作台');
    assert.equal(pill.hasAttribute('data-dragging'), false);
    assert.deepEqual(readSwitchPosition(localStorage), { left: 190, top: 32 });
    assert.deepEqual(capture.mock.calls.map(call => call.arguments[0]), [1, 1, 1]);
    const frame = overlay.querySelector('iframe');
    compact.click();
    assert.equal(overlay.hidden, true, '拖动只拦截紧接着的一次 click');

    pointer(window, label, 'pointerdown', 200, 30);
    pointer(window, compact, 'pointermove', 210, 30);
    pointer(window, compact, 'pointercancel', 210, 30);
    compact.click();
    assert.equal(overlay.hidden, true, '关闭时拖动不会打开工作台');
    assert.deepEqual(readSwitchPosition(localStorage), { left: 200, top: 32 });

    pointer(window, label, 'pointerdown', 210, 30);
    pointer(window, compact, 'pointermove', 218, 30);
    pointer(window, compact, 'pointerup', 218, 30);
    await Promise.resolve();
    compact.click();
    assert.equal(overlay.hidden, false, '没有后续指针点击时，微任务会清除临时拦截');
    assert.equal(overlay.querySelector('iframe'), frame);

    compact.focus();
    for (const [key, left, top] of [
        ['ArrowLeft', 200, 32], ['ArrowUp', 200, 24], ['ArrowRight', 208, 24], ['ArrowDown', 208, 32]
    ]) {
        const event = new window.KeyboardEvent('keydown', { key, cancelable: true });
        compact.dispatchEvent(event);
        assert.equal(event.defaultPrevented, true);
        assert.deepEqual(readSwitchPosition(localStorage), { left, top });
    }
    // compactBtn 已移除 dblclick 复位监听，双击不会清除 manual 位置
    compact.dispatchEvent(new window.MouseEvent('dblclick'));
    assert.deepEqual(readSwitchPosition(localStorage), { left: 208, top: 32 });
    assert.equal(pill.style.left, '208px');
    assert.equal(overlay.querySelector('iframe'), frame);

    // 通过右键菜单「复位位置」正常复位
    contextMenu(window, compact).querySelector('[data-action="reset-position"]').click();
    assert.equal(readSwitchPosition(localStorage), null);
    assert.equal(pill.style.left, '');
});

test('右键菜单选样式后同步 iframe、重算避让，支持复位及多种退场方式', async t => {
    const { entry, window, context } = browser(t);
    const { document, localStorage } = window;
    window.innerWidth = 700;
    window.innerHeight = 500;
    entry.factory().apply(context);
    const { pill, workbench: compact, overlay } = branchView(document);
    const track = pill.querySelector('.bl-dsh-segmented');
    compact.click();
    const frame = overlay.querySelector('iframe');
    const broadcast = t.mock.method(frame.contentWindow, 'postMessage', () => {});
    const synapse = synapseFixture(window);
    synapse.map.parentElement.getBoundingClientRect = () => rect(330, 24, 70, 32);
    pill.getBoundingClientRect = () => rect(parseFloat(pill.style.left) || 190, parseFloat(pill.style.top) || 24,
        compact.hidden ? 165 : 120, 32);
    await nextLayout(window);
    assert.equal(pill.style.left, '');
    const menu = contextMenu(window, compact);
    menu.getBoundingClientRect = () => rect(0, 0, 180, 112);
    contextMenu(window, compact);
    assert.equal(menu.style.left, '190px');
    assert.equal(menu.style.top, '62px');
    const current = menu.querySelector('[aria-checked="true"]');
    assert.equal(current.dataset.styleOption, 'compact-badge');
    assert.equal(document.activeElement, current);
    const recessed = menu.querySelector('[data-style-option="recessed-segmented"]');
    current.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    assert.equal(document.activeElement, recessed);
    recessed.click();
    assert.equal(pill.dataset.style, 'recessed-segmented');
    assert.equal(localStorage.getItem('branch-lens:dsh-switch-style'), 'recessed-segmented');
    assert.equal(window.getComputedStyle(compact).display, 'none');
    assert.equal(track.hidden, false);
    assert.equal(document.activeElement, track.querySelector('[data-view="branch-lens"]'));
    assert.equal(pill.style.left, '412px');
    assert.equal(document.querySelector('.bl-dsh-menu'), null);
    assert.equal(overlay.querySelector('iframe'), frame);
    assert.equal(broadcast.mock.callCount(), 1);
    const [data, origin] = broadcast.mock.calls[0].arguments;
    assert.deepEqual({ ...data }, { source: 'branch-lens-dsh', type: 'bl:switch-style', style: 'recessed-segmented' });
    assert.equal(origin, window.location.origin);

    const grip = track.querySelector('.bl-dsh-grip');
    grip.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }));
    assert.equal(readSwitchPosition(localStorage).left, 420);
    contextMenu(window, grip).querySelector('[data-action="reset-position"]').click();
    assert.equal(document.querySelector('.bl-dsh-menu'), null);
    assert.equal(readSwitchPosition(localStorage), null);
    assert.equal(pill.style.left, '412px');

    for (const dismiss of [
        () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })),
        () => pointer(window, document.body, 'pointerdown', 0, 0),
        () => document.querySelector('input').click(),
        () => window.dispatchEvent(new window.Event('blur'))
    ]) {
        assert.equal(contextMenu(window, grip).querySelector('[aria-checked="true"]').dataset.styleOption, 'recessed-segmented');
        dismiss();
        assert.equal(document.querySelector('.bl-dsh-menu'), null);
    }

    pill.getBoundingClientRect = () => rect(640, 460, 165, 32);
    contextMenu(window, grip);
    assert.equal(menu.style.left, '512px', '菜单夹在右侧 8px 边距内');
    assert.equal(menu.style.top, '342px', '菜单底部空间不足时向上翻转');
});

for (const [name, reply, expected] of [
    ['有真实分支', { ok: true, status: 200, body: { branches: [{ name: 'main' }, { name: 'dev' }] } }, '2'],
    ['空仓库', { ok: true, status: 200, body: { branches: [] } }, '0'],
    ['守护进程未运行返回 204', { ok: true, status: 204, forbidJson: true }, ''],
    ['非 200 状态静默忽略', { ok: true, status: 202, forbidJson: true }, ''],
    ['请求失败', null, '']
]) {
    test(`内凹白键携带被动请求头按需读取真实分支数（${name}）`, async t => {
        const { entry, window, context } = browser(t, 'recessed-segmented');
        const request = t.mock.fn(async () => {
            if (!reply) throw new Error('网络错误');
            return {
                ok: reply.ok,
                status: reply.status,
                json: async () => {
                    if (reply.forbidJson) throw new Error('不应解析 204/非 200 响应体');
                    return reply.body;
                }
            };
        });
        window.fetch = request;
        entry.factory().apply(context);
        const badge = window.document.querySelector('.bl-dsh-count');
        assert.equal(badge.hidden, true);
        assert.equal(window.getComputedStyle(badge).display, 'none');
        assert.equal(request.mock.callCount(), 1);
        const [url, options] = request.mock.calls[0].arguments;
        assert.equal(url, 'branch-lens/api/repo/tree');
        assert.equal(options.headers['x-branch-lens-passive'], '1');
        assert.equal(options.signal.aborted, false);
        await nextTurn();
        assert.equal(badge.textContent, expected);
        assert.equal(badge.hidden, expected !== '2');
    });
}

test('同源工作台消息反向驱动样式与角标，忽略非法来源和值', async t => {
    const { entry, window, context } = browser(t);
    const { document, localStorage } = window;
    window.innerWidth = 500;
    const request = t.mock.fn(async () => ({ ok: true, json: async () => ({ branches: [{}] }) }));
    window.fetch = request;
    writeSwitchPosition(localStorage, { left: 390, top: 24 });
    entry.factory().apply(context);
    const { pill, workbench: compact, overlay } = branchView(document);
    const badge = pill.querySelector('.bl-dsh-count');
    pill.getBoundingClientRect = () => rect(parseFloat(pill.style.left), 24,
        compact.hidden ? (badge.hidden ? 150 : 180) : 100, 32);
    assert.equal(request.mock.callCount(), 0);
    compact.click();
    const frame = overlay.querySelector('iframe');
    const otherFrame = document.body.appendChild(document.createElement('iframe'));
    const response = t.mock.method(frame.contentWindow, 'postMessage', () => {});
    contextMenu(window, compact);

    for (const overrides of [{ origin: 'https://other.example' }, { source: otherFrame.contentWindow }]) {
        webMessage(window, 'bl:switch-style', { style: 'recessed-segmented' }, overrides);
        webMessage(window, 'bl:branch-count', { count: 99 }, overrides);
    }
    webMessage(window, 'bl:switch-style', { style: '未知样式' });
    assert.equal(pill.dataset.style, 'compact-badge');
    assert.equal(badge.hidden, true);
    assert.ok(document.querySelector('.bl-dsh-menu'));
    assert.equal(localStorage.getItem('branch-lens:dsh-switch-style'), null);
    assert.equal(request.mock.callCount(), 0);

    webMessage(window, 'bl:switch-style', { style: 'recessed-segmented' }, { source: frame.contentWindow });
    assert.equal(pill.dataset.style, 'recessed-segmented');
    assert.equal(localStorage.getItem('branch-lens:dsh-switch-style'), 'recessed-segmented');
    assert.equal(document.querySelector('.bl-dsh-menu'), null);
    assert.equal(pill.style.left, '342px', '切换样式后用新的宽度立即夹紧位置');
    assert.equal(request.mock.callCount(), 1);
    assert.equal(response.mock.callCount(), 0, '反向同步无需向 iframe 回送');
    assert.equal(overlay.querySelector('iframe'), frame);

    webMessage(window, 'bl:branch-count', { count: 12.9 }, { source: frame.contentWindow });
    assert.equal(badge.textContent, '12');
    assert.equal(badge.hidden, false);
    await nextTurn();
    assert.equal(badge.textContent, '12', '较早的拉取结果不覆盖工作台推送');
    await nextLayout(window);
    assert.equal(pill.style.left, '312px', '角标出现后按新的宽度夹紧');
    for (const count of [-1, NaN, Infinity, '3']) webMessage(window, 'bl:branch-count', { count });
    assert.equal(badge.textContent, '12');
    webMessage(window, 'bl:branch-count', { count: 0 }, { source: null });
    assert.equal(badge.hidden, true);
    assert.equal(window.getComputedStyle(badge).display, 'none');
    await nextLayout(window);
    assert.equal(pill.style.left, '342px');
});

function testSwitchStyles(name, run) {
    for (const style of ['compact-badge', 'recessed-segmented']) {
        test(`${name}（${style}）`, t => run(t, style));
    }
}

for (const method of ['胶囊点击', '宿主 Alt+Shift+B', '会话地图 iframe 内 Alt+Shift+B']) {
    testSwitchStyles(`对话 → 会话地图 → 枝镜 → 对话（${method}）`, (t, style) => {
        const { entry, window, context } = browser(t, style);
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

testSwitchStyles('对话 → 枝镜 → 会话地图 → 对话，再从两套入口跨插件退场', (t, style) => {
    const { entry, window, context } = browser(t, style);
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
    if (style === 'compact-badge') {
        branch.workbench.click();
        assertActiveView(branch, synapse, '枝镜');
    }
    branch.dialog.click();
    assertActiveView(branch, synapse, '对话');
    assert.equal(branch.overlay.querySelector('iframe'), branchFrame);
    assert.equal(synapse.overlay.querySelector('iframe'), synapse.frame);
});

testSwitchStyles('快速交替切换后保留最后一次选择，迟到的地图就绪回执不会重新展开', async (t, style) => {
    const { entry, window, context } = browser(t, style);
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

testSwitchStyles('Synapse 在没有点击的情况下去掉 hidden，枝镜在下一帧前自动退场', async (t, style) => {
    const { entry, window, context } = browser(t, style);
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

testSwitchStyles('聊天输入框聚焦时按 Alt+Shift+B（含 macOS ı）阻止默认输入与冒泡并切换枝镜', (t, style) => {
    const { entry, window, context } = browser(t, style);
    const { document } = window;
    entry.factory().apply(context);
    const branch = branchView(document);

    const textarea = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    const textbox = document.createElement('div');
    textbox.setAttribute('role', 'textbox');
    textbox.tabIndex = 0;
    document.body.append(textarea, editable, textbox);

    const receivedOnTarget = [];
    for (const el of [textarea, editable, textbox]) {
        el.addEventListener('keydown', () => receivedOnTarget.push(el.tagName));
    }

    textarea.focus();
    assert.equal(shortcut(textarea, { key: 'ı' }), true);
    assert.equal(branch.overlay.hidden, false);
    assert.equal(receivedOnTarget.length, 0, '捕获阶段 stopPropagation 防止输入框误消费按键');

    assert.equal(shortcut(textarea, { key: 'ı' }), true);
    assert.equal(branch.overlay.hidden, true);
    assert.equal(receivedOnTarget.length, 0);

    editable.focus();
    assert.equal(shortcut(editable, { key: 'ı' }), true);
    assert.equal(branch.overlay.hidden, false);

    textbox.focus();
    assert.equal(shortcut(textbox, { key: 'B' }), true);
    assert.equal(branch.overlay.hidden, true);
    assert.equal(receivedOnTarget.length, 0);
});

testSwitchStyles('DSH 深浅色主题（body[data-ds-dark-theme]）在初始化、load 与动态切换时同步至同源 iframe', async (t, style) => {
    const { entry, window, context } = browser(t, style);
    const { document } = window;
    document.body.setAttribute('data-ds-dark-theme', '');
    entry.factory().apply(context);
    const branch = branchView(document);

    // 打开枝镜创建 iframe，随后监听 iframe postMessage，验证 load 同步与动态切换同步
    const initialMessages = [];
    const origAppend = branch.overlay.append.bind(branch.overlay);
    branch.overlay.append = (...nodes) => {
        const result = origAppend(...nodes);
        for (const node of nodes) {
            if (node instanceof window.HTMLIFrameElement && node.contentWindow) {
                t.mock.method(node.contentWindow, 'postMessage', (data, origin) => {
                    if (data.type === 'bl:host-theme') initialMessages.push({ data: { ...data }, origin });
                });
            }
        }
        return result;
    };

    branch.workbench.click();
    const frame = branch.overlay.querySelector('iframe');
    assert.ok(frame);
    assert.deepEqual(initialMessages, [
        { data: { source: 'branch-lens-dsh', type: 'bl:host-theme', mode: 'dark' }, origin: window.location.origin }
    ]);

    // iframe load 完成时再同步一次当前主题
    frame.dispatchEvent(new window.Event('load'));
    assert.equal(initialMessages.length, 2);
    assert.deepEqual(initialMessages.at(-1), {
        data: { source: 'branch-lens-dsh', type: 'bl:host-theme', mode: 'dark' },
        origin: window.location.origin
    });

    // 动态切回浅色
    document.body.removeAttribute('data-ds-dark-theme');
    await Promise.resolve();
    assert.equal(initialMessages.length, 3);
    assert.deepEqual(initialMessages.at(-1), {
        data: { source: 'branch-lens-dsh', type: 'bl:host-theme', mode: 'light' },
        origin: window.location.origin
    });

    // 非 body 节点设置 data-ds-dark-theme 不应触发同步
    const decoy = document.createElement('div');
    document.body.append(decoy);
    decoy.setAttribute('data-ds-dark-theme', '');
    await Promise.resolve();
    assert.equal(initialMessages.length, 3);

    // 切回对话（iframe 隐藏但保活）后切换深色，仍实时同步进 iframe
    branch.dialog.click();
    assert.equal(branch.overlay.hidden, true);
    document.body.setAttribute('data-ds-dark-theme', '');
    await Promise.resolve();
    assert.equal(initialMessages.length, 4);
    assert.deepEqual(initialMessages.at(-1), {
        data: { source: 'branch-lens-dsh', type: 'bl:host-theme', mode: 'dark' },
        origin: window.location.origin
    });
});

test('高频流式 DOM 变更不触发全树同步扫描，且挂在 #root 内的 Synapse 节点不漏检', async t => {
    const { entry, window, context } = browser(t);
    const { document } = window;
    const root = document.createElement('div');
    root.id = 'root';
    document.body.append(root);
    entry.factory().apply(context);
    const branch = branchView(document);
    branch.pill.getBoundingClientRect = () => rect(parseFloat(branch.pill.style.left) || 190, parseFloat(branch.pill.style.top) || 24, 120, 32);

    const querySpy = t.mock.method(document, 'querySelector');
    // 模拟 DSH 对话流式输出：连续插入 40 个节点并高频改 class/style
    for (let i = 0; i < 40; i++) {
        const token = document.createElement('span');
        token.className = `tok-${i}`;
        token.style.opacity = '1';
        token.textContent = `字${i}`;
        root.append(token);
        token.setAttribute('class', `tok-${i} done`);
    }
    await Promise.resolve();
    assert.equal(querySpy.mock.callCount(), 0, '流式子节点与属性变更不触发同步全树 querySelector');

    // 在 #root 内动态挂载 Synapse 节点，确认 150ms 合帧扫描不会漏检
    const nestedHost = document.createElement('div');
    nestedHost.className = 'dsh-synapse-host';
    nestedHost.innerHTML = `
        <div class="dsh-synapse-switch"></div>
        <section class="dsh-synapse-overlay" hidden></section>
    `;
    const nestedSwitch = nestedHost.querySelector('.dsh-synapse-switch');
    const nestedOverlay = nestedHost.querySelector('.dsh-synapse-overlay');
    nestedSwitch.getBoundingClientRect = () => rect(260, 24, 100, 36);
    root.append(nestedHost);

    await new Promise(resolve => window.setTimeout(resolve, 180));
    await nextLayout(window);
    assert.equal(branch.pill.style.left, '372px', '#root 内 Synapse 胶囊触发正常避让');
    assert.ok(querySpy.mock.callCount() <= 4, '40 次流式变更合并为极少次探测');

    // 绑定后再次流式输出不应再触发任何 querySelector
    querySpy.mock.resetCalls();
    for (let i = 0; i < 20; i++) {
        const token = document.createElement('span');
        token.textContent = `后${i}`;
        root.append(token);
    }
    await new Promise(resolve => window.setTimeout(resolve, 180));
    assert.equal(querySpy.mock.callCount(), 0, 'Synapse 节点已绑定时流式输出零次扫树');

    // 触发 #root 内 Synapse 浮层展开，枝镜在微任务内立即退场
    branch.workbench.click();
    assert.equal(branch.overlay.hidden, false);
    nestedOverlay.removeAttribute('hidden');
    await Promise.resolve();
    assert.equal(branch.overlay.hidden, true, '#root 内 Synapse 浮层展开时枝镜即时退场');
});
