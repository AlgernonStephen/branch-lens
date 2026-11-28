import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { register } from 'tsx/esm/api';

register();
const { DESKTOP_BRIDGE_KEYS, DESKTOP_IPC, createDesktopBridge, isDesktopNotification } = await import('../src/bridge.ts');
const { createDesktopEventState, createSseParser, subscribeDesktopEvents } = await import('../src/events.ts');
const { attachSecurityGuards, createWindowWebPreferences, isAllowedNavigationUrl, isSafeExternalUrl,
    isTrustedDesktopSender } = await import('../src/security.ts');
const { decideCloseAction, MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT, readDesktopState, writeDesktopState } = await import('../src/state.ts');
const { createUpdater } = await import('../src/updater.ts');

const origin = 'http://127.0.0.1:4950';
const keys = [
    'platform', 'isMac', 'pickFolder', 'resolveDroppedPath', 'notify',
    'getVersions', 'checkForUpdates', 'openDataDir', 'onAction'
];

test('固定安全窗口设置并仅允许枝镜服务 origin 导航', () => {
    assert.deepEqual(createWindowWebPreferences('/app/preload.cjs'), {
        contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
        allowRunningInsecureContent: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
        preload: '/app/preload.cjs'
    });
    for (const url of [origin, origin + '/?host=desktop#tree']) assert.ok(isAllowedNavigationUrl(url, origin));
    for (const url of ['http://127.0.0.1:4951', 'http://localhost:4950', 'https://branch-lens.example',
        'file:///tmp/demo', 'javascript:alert(1)', 'data:text/plain,test', 'smb://host/demo',
        'blob:' + origin + '/id', 'not-a-url']) {
        assert.ok(!isAllowedNavigationUrl(url, origin), url);
    }
    for (const url of ['https://branch-lens.example', origin]) assert.ok(isSafeExternalUrl(url));
    for (const url of ['javascript:alert(1)', 'file:///tmp/demo', 'data:text/plain,test', 'smb://host/demo']) {
        assert.ok(!isSafeExternalUrl(url), url);
    }
});

test('拦截外部导航、主框架跳转、全部新窗、webview 和权限请求', () => {
    const opened = [];
    const contents = new EventEmitter();
    contents.session = {
        setPermissionRequestHandler: handler => { contents.permissionRequest = handler; },
        setPermissionCheckHandler: handler => { contents.permissionCheck = handler; }
    };
    contents.setWindowOpenHandler = handler => { contents.windowOpen = handler; };
    attachSecurityGuards(contents, origin, url => opened.push(url));

    function emit(event, url, isMainFrame = true) {
        let prevented = false;
        contents.emit(event, { url, isMainFrame, preventDefault() { prevented = true; } });
        return prevented;
    }
    assert.equal(emit('will-navigate', origin + '/settings'), false);
    assert.equal(emit('will-navigate', 'https://example.test/help'), true);
    assert.equal(emit('will-navigate', 'file:///tmp/repo'), true);
    assert.equal(emit('will-redirect', 'http://127.0.0.1:4951/project'), true);
    assert.equal(emit('will-redirect', 'http://127.0.0.1:4951/iframe', false), false);
    for (const url of [origin + '/private', 'https://example.test/new', 'javascript:alert(1)', 'file:///tmp/repo']) {
        assert.deepEqual(contents.windowOpen({ url }), { action: 'deny' });
    }
    assert.deepEqual(opened, ['https://example.test/help', 'http://127.0.0.1:4951/project', 'https://example.test/new']);
    assert.equal(emit('will-attach-webview'), true);
    for (const permission of ['media', 'notifications', 'clipboard-read', 'geolocation']) {
        contents.permissionRequest(contents, permission, allowed => assert.equal(allowed, false));
        assert.equal(contents.permissionCheck(contents, permission, origin), false);
    }
});

test('桌面 IPC 仅允许当前服务主框架，校验通知内容和任务 ID', () => {
    const mainFrame = { url: origin + '/?host=desktop' };
    const contents = { mainFrame };
    assert.equal(isTrustedDesktopSender({ sender: contents, senderFrame: mainFrame }, contents, origin), true);
    assert.equal(isTrustedDesktopSender({ sender: contents, senderFrame: { ...mainFrame } }, contents, origin), false);
    assert.equal(isTrustedDesktopSender({ sender: {}, senderFrame: mainFrame }, contents, origin), false);
    mainFrame.url = 'https://example.test';
    assert.equal(isTrustedDesktopSender({ sender: contents, senderFrame: mainFrame }, contents, origin), false);
    assert.equal(isDesktopNotification({ title: '任务完成', body: '合并前请复核', taskId: 'task-1' }), true);
    for (const payload of [null, { title: '', body: '消息' }, { title: '任务', body: 123 },
        { title: '任务', body: '', taskId: '../../a' }, { title: '任务', body: '', channel: 'any' }]) {
        assert.equal(isDesktopNotification(payload), false);
    }
});

test('preload 只暴露精确的白名单字段，事件回调不传递 Electron 对象', async () => {
    const events = new EventEmitter();
    const calls = [];
    const bridge = createDesktopBridge({
        platform: 'darwin', getPathForFile: file => file.path ?? '',
        invoke: async (...args) => { calls.push(args); return null; },
        on: events.on.bind(events), off: events.off.bind(events)
    });
    assert.deepEqual(DESKTOP_BRIDGE_KEYS, keys);
    assert.deepEqual(Object.keys(bridge), keys);
    assert.ok(Object.isFrozen(bridge));
    for (const name of ['ipcRenderer', 'require', 'process', 'send', 'invoke']) assert.ok(!(name in bridge));
    assert.equal(bridge.platform, 'darwin');
    assert.equal(bridge.isMac, true);
    assert.equal(bridge.resolveDroppedPath({ path: '/tmp/repo' }), '/tmp/repo');
    assert.equal(bridge.resolveDroppedPath({}), null);
    const notice = { title: '测试', body: '内容' };
    await Promise.all([bridge.pickFolder(), bridge.notify(notice), bridge.getVersions(), bridge.checkForUpdates(), bridge.openDataDir()]);
    assert.deepEqual(calls, [[DESKTOP_IPC.pickFolder], [DESKTOP_IPC.notify, notice], [DESKTOP_IPC.getVersions],
        [DESKTOP_IPC.checkForUpdates], [DESKTOP_IPC.openDataDir]]);
    const actions = [];
    const unsubscribe = bridge.onAction((...args) => actions.push(args));
    const action = { type: 'open-task', taskId: 'task-1' };
    events.emit(DESKTOP_IPC.action, { sender: '内部对象' }, action);
    unsubscribe();
    events.emit(DESKTOP_IPC.action, {}, action);
    assert.deepEqual(actions, [[action]]);
});

test('关闭策略覆盖三种偏好、服务所有权与退出状态', () => {
    for (const reusedServer of [false, true]) {
        const expected = { ask: reusedServer ? 'ask-shared' : 'ask-owned', 'minimize-to-tray': 'hide', quit: 'quit' };
        for (const [closeBehavior, action] of Object.entries(expected)) {
            assert.equal(decideCloseAction({ closeBehavior, reusedServer, isQuitting: false }), action);
            assert.equal(decideCloseAction({ closeBehavior, reusedServer, isQuitting: true }), 'allow');
        }
    }
});

test('desktop-state.json 读写、历史无效配置与窗口尺寸下限', t => {
    const home = mkdtempSync(path.join(tmpdir(), 'branch-lens-desktop-state-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const file = path.join(home, 'desktop-state.json');
    const defaults = readDesktopState(home);
    assert.equal(defaults.closeBehavior, 'ask');
    writeDesktopState(home, { bounds: { x: -100, y: 12, width: 0, height: 10 }, closeBehavior: 'quit' });
    assert.deepEqual(readDesktopState(home), {
        bounds: { x: -100, y: 12, width: MIN_WINDOW_WIDTH, height: MIN_WINDOW_HEIGHT }, closeBehavior: 'quit'
    });
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).closeBehavior, 'quit');
    writeFileSync(file, '{"bounds":{"height":"invalid","width":900,"x":12},"closeBehavior":"invalid"}');
    assert.deepEqual(readDesktopState(home), { bounds: { width: 900, height: defaults.bounds.height }, closeBehavior: 'ask' });
    writeFileSync(file, '{');
    assert.deepEqual(readDesktopState(home), defaults);
});

test('SSE 解析跨分块、心跳、CRLF 与多行数据', () => {
    const parse = createSseParser();
    assert.deepEqual(parse(': 心跳\n\nevent: instance:update\r\nda'), []);
    assert.deepEqual(parse('ta: {"ref":"main"}\r\n\r\nevent: task:update\ndata: {"id":\n'),
        [{ type: 'instance:update', data: '{"ref":"main"}' }]);
    assert.deepEqual(parse('data: "t"}\n\n'), [{ type: 'task:update', data: '{"id":\n"t"}' }]);
});

test('实例与任务状态更新计数，历史任务静默，终态与人工确认按任务、状态和更新时间去重', () => {
    const state = createDesktopEventState();
    state.replaceInstances(['preparing', 'installing', 'starting', 'ready', 'stopped'].map((status, ref) => ({ status, ref })));
    const task = (status, version = 1, extra = {}) => ({
        id: 't1', title: '修复布局', status, updatedAt: `2026-11-28T00:00:${String(version).padStart(2, '0')}Z`,
        version, ...extra
    });
    state.replaceTasks([task('failed')]);
    assert.equal(state.updateTask(task('failed')), undefined);
    assert.deepEqual(state.counts(), { runningInstances: 4, activeTasks: 0 });
    state.updateInstance({ ref: 0, status: 'stopped' });
    for (const status of ['queued', 'planning', 'running', 'verifying', 'draft', 'committing']) {
        assert.equal(state.updateTask(task(status, 2)), undefined);
        assert.deepEqual(state.counts(), { runningInstances: 3, activeTasks: 1 });
    }
    const messages = [
        ['done', '任务已完成'], ['verified', '任务已通过验证'], ['verify_failed', '任务验证未通过'],
        ['failed', '任务失败'], ['needs_human', '任务需要人工处理'],
        ['awaiting_approval', '任务方案等待确认'], ['awaiting', '任务方案等待确认']
    ];
    for (const [index, [status, title]] of messages.entries()) {
        const update = task(status, index + 3);
        assert.deepEqual(state.updateTask(update), { title, body: '修复布局', taskId: 't1' });
        assert.equal(state.updateTask(update), undefined);
        assert.deepEqual(state.counts(), { runningInstances: 3, activeTasks: 0 });
    }
    assert.equal(state.updateTask(task('running', 1)), undefined);
    assert.equal(state.counts().activeTasks, 0);
    assert.equal(state.updateTask(task('done', 11, { needsHuman: '请确认设计' })).title, '任务需要人工处理');
    assert.equal(state.updateTask(task('done', 12, { verification: { passed: false } })).title, '任务验证未通过');
    assert.equal(state.updateTask(task('done', 13, { verification: { passed: true } })).title, '任务已通过验证');
});

test('事件订阅用快照初始化再处理流，并在退出时取消连接', async t => {
    const encoder = new TextEncoder();
    const requests = [];
    const instance = { ref: 'main', status: 'ready' };
    const active = { id: 'task', title: '修复布局', status: 'running', updatedAt: '2026-11-28T02:00:00Z' };
    let streamSignal;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        const endpoint = new URL(url).pathname;
        requests.push(endpoint);
        if (endpoint === '/api/events') {
            streamSignal = options.signal;
            return new Response(new ReadableStream({
                start(controller) {
                    const task = { ...active, status: 'done', updatedAt: '2026-11-28T02:01:00Z' };
                    controller.enqueue(encoder.encode(`event: task:update\ndata: ${JSON.stringify(task)}\n\n`));
                }
            }));
        }
        if (endpoint === '/api/config') return Response.json({ activeRepoPath: '/repo', recentRepos: [] });
        if (endpoint === '/api/tasks') return Response.json([active]);
        return Response.json({ main: instance });
    });
    const counts = [];
    const errors = [];
    const notifications = [];
    const finished = Promise.withResolvers();
    const stop = subscribeDesktopEvents(origin, {
        onCounts: count => {
            counts.push(count);
            if (counts.length === 2) finished.resolve();
        },
        onRecentRepos: () => {},
        onNotification: notice => notifications.push(notice),
        onError: error => finished.reject(error)
    });
    t.after(stop);
    await finished.promise;
    stop();
    assert.deepEqual(errors, []);
    assert.equal(streamSignal.aborted, true);
    assert.deepEqual(requests, ['/api/events', '/api/instances', '/api/config', '/api/tasks']);
    assert.deepEqual(counts, [{ runningInstances: 1, activeTasks: 1 }, { runningInstances: 1, activeTasks: 0 }]);
    assert.equal(notifications.length, 1);
});

test('自动更新默认关闭，只有显式启用、已打包并带发布配置才调用更新器', async () => {
    const load = () => assert.fail('禁用时不应加载更新器');
    assert.equal((await createUpdater().checkForUpdates()).status, 'disabled');
    for (const missing of ['enabled', 'packaged', 'configured']) {
        const updater = createUpdater({ enabled: true, packaged: true, configured: true, [missing]: false, load });
        assert.equal((await updater.checkForUpdates()).status, 'disabled');
    }

    const autoUpdater = new EventEmitter();
    const result = Promise.withResolvers();
    autoUpdater.checkForUpdates = () => result.promise;
    const updater = createUpdater({ enabled: true, packaged: true, configured: true, load: () => autoUpdater });
    const first = updater.checkForUpdates();
    assert.equal(autoUpdater.autoDownload, false);
    assert.equal(autoUpdater.autoInstallOnAppQuit, false);
    assert.equal((await updater.checkForUpdates()).status, 'checking');
    autoUpdater.emit('update-available', { version: '0.3.0' });
    result.resolve();
    assert.deepEqual(await first, { status: 'available', message: '发现新版本 0.3.0。', latestVersion: '0.3.0' });
    assert.equal(autoUpdater.listenerCount('update-available'), 0);
});
