import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { register } from 'tsx/esm/api';

register();
const { DESKTOP_BRIDGE_KEYS, DESKTOP_IPC, createDesktopBridge, isDesktopNotification } = await import('../src/bridge.ts');
const {
    MAX_SEEN_NOTIFICATIONS,
    computeReconnectDelayMs,
    createDesktopEventState,
    createSseParser,
    subscribeDesktopEvents
} = await import('../src/events.ts');
const { attachSecurityGuards, createWindowWebPreferences, isAllowedNavigationUrl, isSafeExternalUrl,
    isTrustedDesktopSender } = await import('../src/security.ts');
const {
    createDesktopStatePersister,
    decideCloseAction,
    MIN_WINDOW_WIDTH,
    MIN_WINDOW_HEIGHT,
    STATE_WRITE_DEBOUNCE_MS,
    readDesktopState,
    writeDesktopState,
    writeDesktopStateAsync
} = await import('../src/state.ts');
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

test('Phase 3.4 events: repo:update 走 300ms 防抖异步非阻塞刷新，不阻塞 SSE 读取且按签名去重菜单/托盘重建', async t => {
    const encoder = new TextEncoder();
    let streamController;
    let configCalls = 0;
    let taskCalls = 0;
    let currentConfig = {
        activeRepoPath: '/repo-a',
        recentRepos: [{ path: '/repo-a', name: 'repo-a' }]
    };
    let currentTasks = [
        { id: 't1', title: '初始任务', status: 'running', updatedAt: '2026-12-01T01:00:00Z', version: 1 }
    ];

    t.mock.method(globalThis, 'fetch', async url => {
        const endpoint = new URL(url).pathname;
        if (endpoint === '/api/events') {
            return new Response(new ReadableStream({
                start(controller) {
                    streamController = controller;
                }
            }));
        }
        if (endpoint === '/api/config') {
            configCalls += 1;
            return Response.json(currentConfig);
        }
        if (endpoint === '/api/tasks') {
            taskCalls += 1;
            return Response.json(currentTasks);
        }
        return Response.json({ main: { ref: 'main', status: 'ready' } });
    });

    const recentUpdates = [];
    const countUpdates = [];
    const notifications = [];
    const initialDone = Promise.withResolvers();
    const taskNotified = Promise.withResolvers();
    const menuRefreshed = Promise.withResolvers();

    const stop = subscribeDesktopEvents(origin, {
        refreshDebounceMs: 40,
        onCounts: counts => {
            countUpdates.push(counts);
            if (countUpdates.length === 1) initialDone.resolve();
        },
        onRecentRepos: repos => {
            recentUpdates.push(repos);
            if (recentUpdates.length === 2) menuRefreshed.resolve();
        },
        onNotification: notice => {
            notifications.push(notice);
            taskNotified.resolve();
        },
        onError: error => assert.fail(`不应触发错误: ${error}`)
    });
    t.after(stop);

    await initialDone.promise;
    assert.equal(configCalls, 1);
    assert.equal(taskCalls, 1);
    assert.equal(recentUpdates.length, 1);

    // 连续推送 3 次 repo:update 并紧跟 1 条 task:update：
    // task:update 必须在防抖刷新发车前就被立刻消费（零阻塞 SSE 流），且 3 次 repo:update 合并为 1 次刷新
    currentConfig = {
        activeRepoPath: '/repo-d',
        recentRepos: [
            { path: '/repo-d', name: 'repo-d' },
            { path: '/repo-a', name: 'repo-a' }
        ]
    };
    currentTasks = [];
    for (const nextPath of ['/repo-b', '/repo-c', '/repo-d']) {
        streamController.enqueue(encoder.encode(
            `event: repo:update\ndata: ${JSON.stringify({ repoPath: nextPath, instances: { main: { ref: 'main', status: 'ready' } } })}\n\n`
        ));
    }
    streamController.enqueue(encoder.encode(
        `event: task:update\ndata: ${JSON.stringify({ id: 't1', title: '初始任务', status: 'done', updatedAt: '2026-12-01T01:05:00Z', version: 2 })}\n\n`
    ));

    await taskNotified.promise;
    assert.equal(notifications.length, 1);
    assert.equal(configCalls, 1, '防抖期内 SSE 流应非阻塞完成读取且尚未发起 /api/config');

    await menuRefreshed.promise;
    assert.equal(configCalls, 2, '3 次连续 repo:update 应合并为 1 次 /api/config 刷新');
    assert.equal(taskCalls, 2, '3 次连续 repo:update 应合并为 1 次 /api/tasks 刷新');
    assert.equal(recentUpdates.length, 2);

    // 再发一次切出又切回的抖动事件，最终签名（activeRepoPath + recentRepos + counts + 任务摘要）未变 -> 不重建菜单也不重刷托盘
    const menuCallsBefore = recentUpdates.length;
    const countCallsBefore = countUpdates.length;
    streamController.enqueue(encoder.encode(
        `event: repo:update\ndata: ${JSON.stringify({ repoPath: '/repo-temp', instances: { main: { ref: 'main', status: 'ready' } } })}\n\n`
    ));
    streamController.enqueue(encoder.encode(
        `event: repo:update\ndata: ${JSON.stringify({ repoPath: '/repo-d', instances: { main: { ref: 'main', status: 'ready' } } })}\n\n`
    ));
    await new Promise(resolve => setTimeout(resolve, 90));
    assert.equal(configCalls, 3);
    assert.equal(recentUpdates.length, menuCallsBefore, '签名未变化时不应重建原生菜单');
    assert.equal(countUpdates.length, countCallsBefore, '计数未变化时不应重复刷新托盘');
    stop();
});

test('Phase 3.4 events: 断线重连采用指数退避（1s→2s→4s→8s→15s 上限 + 抖动），连上后立刻重置退避', async t => {
    // 1. 纯函数校验序列与抖动区间
    assert.deepEqual(
        [0, 1, 2, 3, 4, 5].map(attempt => computeReconnectDelayMs(attempt, () => 0)),
        [1000, 2000, 4000, 8000, 15000, 15000]
    );
    assert.deepEqual(
        [0, 1, 2, 3, 4, 5].map(attempt => computeReconnectDelayMs(attempt, () => 1)),
        [1150, 2300, 4600, 9000, 16000, 16000]
    );

    // 2. 订阅循环校验：连续 6 次失败指数退避，第 7 次成功连接并断流后立刻重置回 1000ms
    let connectAttempt = 0;
    const sleepDelays = [];
    const done = Promise.withResolvers();

    t.mock.method(globalThis, 'fetch', async url => {
        const endpoint = new URL(url).pathname;
        if (endpoint === '/api/events') {
            connectAttempt += 1;
            if (connectAttempt <= 6) {
                throw new Error(`offline-${connectAttempt}`);
            }
            return new Response(new ReadableStream({
                start(controller) {
                    controller.close();
                }
            }));
        }
        if (endpoint === '/api/config') return Response.json({ activeRepoPath: '/repo', recentRepos: [] });
        if (endpoint === '/api/tasks') return Response.json([]);
        return Response.json({});
    });

    const stop = subscribeDesktopEvents(origin, {
        onCounts: () => {},
        onRecentRepos: () => {},
        onNotification: () => {},
        onError: () => {},
        reconnectDelayMs: attempt => computeReconnectDelayMs(attempt, () => 0),
        sleep: async ms => {
            sleepDelays.push(ms);
            if (sleepDelays.length === 7) {
                done.resolve();
                stop();
            }
        }
    });
    t.after(stop);

    await done.promise;
    assert.deepEqual(sleepDelays, [1000, 2000, 4000, 8000, 15000, 15000, 1000]);
});

test('Phase 3.4 events: seen 通知去重集合具备 500 条 FIFO 上限，淘汰最旧记录防内存无限增长', () => {
    const state = createDesktopEventState();
    assert.equal(MAX_SEEN_NOTIFICATIONS, 500);

    const makeDoneTask = index => ({
        id: `task-${index}`,
        title: `任务 ${index}`,
        status: 'done',
        updatedAt: `2026-12-01T00:00:${String(index).padStart(4, '0')}Z`,
        version: 1
    });

    for (let i = 0; i < 500; i += 1) {
        const notice = state.updateTask(makeDoneTask(i));
        assert.ok(notice, `第 ${i} 条应触发通知`);
    }
    assert.equal(state.seenSize(), 500);
    // 仍在集合内的最旧项 task-0 被去重
    assert.equal(state.updateTask(makeDoneTask(0)), undefined);

    // 写入第 501 条：容量维持 500，FIFO 淘汰 task-0，保留 task-1
    assert.ok(state.updateTask(makeDoneTask(500)));
    assert.equal(state.seenSize(), 500);
    assert.equal(state.updateTask(makeDoneTask(1)), undefined, '未淘汰的 task-1 仍应去重');
    assert.ok(state.updateTask(makeDoneTask(0)), '最旧项 task-0 已被 FIFO 淘汰，再次到达可重新触发');
    assert.equal(state.seenSize(), 500);
});

test('Phase 3.4 state: 窗口位置异步防抖合并写盘，before-quit 同步兜底落盘且不被过期异步写覆盖', async t => {
    const home = mkdtempSync(path.join(tmpdir(), 'branch-lens-desktop-async-state-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));

    const asyncCalls = [];
    const syncCalls = [];
    const persister = createDesktopStatePersister(home, {
        debounceMs: 30,
        writeAsync: async (dir, state, shouldCommit) => {
            asyncCalls.push(state.bounds.width);
            return writeDesktopStateAsync(dir, state, shouldCommit);
        },
        writeSync: (dir, state) => {
            syncCalls.push(state.bounds.width);
            writeDesktopState(dir, state);
        }
    });

    // 1. 高频触发 resize/move：仅在防抖后异步合并写入 1 次最终几何尺寸
    for (const width of [900, 1020, 1140, 1260, 1360]) {
        persister.schedule({ bounds: { x: 40, y: 50, width, height: 820 }, closeBehavior: 'ask' });
    }
    assert.equal(asyncCalls.length, 0, '防抖窗口内不应同步或立即落盘');
    await new Promise(resolve => setTimeout(resolve, 70));
    await persister.flush();
    assert.deepEqual(asyncCalls, [1360]);
    assert.equal(readDesktopState(home).bounds.width, 1360);

    // 2. 在途慢异步写入与 before-quit flushSync 竞态：同步兜底结果绝不被旧异步写覆盖
    const slowGate = Promise.withResolvers();
    const racePersister = createDesktopStatePersister(home, {
        debounceMs: 10,
        writeAsync: async (dir, state, shouldCommit) => {
            await slowGate.promise;
            return writeDesktopStateAsync(dir, state, shouldCommit);
        },
        writeSync: (dir, state) => {
            syncCalls.push(state.bounds.width);
            writeDesktopState(dir, state);
        }
    });
    racePersister.schedule({ bounds: { x: 10, y: 10, width: 1400, height: 840 }, closeBehavior: 'ask' });
    const pendingAsync = racePersister.flush();
    racePersister.flushSync({ bounds: { x: 20, y: 20, width: 1520, height: 900 }, closeBehavior: 'quit' });
    slowGate.resolve();
    await pendingAsync;

    assert.deepEqual(syncCalls, [1520]);
    assert.deepEqual(readDesktopState(home), {
        bounds: { x: 20, y: 20, width: 1520, height: 900 },
        closeBehavior: 'quit'
    });
});

test('连续调度 50 次只在防抖到期后读取一次最新窗口状态', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const home = mkdtempSync(path.join(tmpdir(), 'branch-lens-desktop-state-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const persister = createDesktopStatePersister(home);
    const state = { bounds: { x: 10, y: 20, width: 900, height: 700 }, closeBehavior: 'ask' };
    const getState = t.mock.fn(() => state);

    for (let i = 0; i < 50; i++) {
        t.mock.timers.tick(5);
        persister.schedule(getState);
    }
    assert.equal(getState.mock.callCount(), 0);
    state.bounds = { x: 30, y: 40, width: 1320, height: 860 };
    state.closeBehavior = 'minimize-to-tray';
    t.mock.timers.tick(STATE_WRITE_DEBOUNCE_MS - 1);
    await Promise.resolve();
    assert.equal(getState.mock.callCount(), 0);

    t.mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(getState.mock.callCount(), 1);
    await persister.flush();
    assert.equal(getState.mock.callCount(), 1);
    assert.deepEqual(readDesktopState(home), state);
});

test('显式异步 flush 读取延迟状态，返回 null 时保留已有文件', async t => {
    const home = mkdtempSync(path.join(tmpdir(), 'branch-lens-desktop-state-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const file = path.join(home, 'desktop-state.json');
    const contents = JSON.stringify({ bounds: { width: 900, height: 700 }, closeBehavior: 'ask' });
    writeFileSync(file, contents);
    const onError = t.mock.fn();
    const persister = createDesktopStatePersister(home, { onError });
    const getState = t.mock.fn(() => null);

    persister.schedule(getState);
    await persister.flush();

    assert.equal(getState.mock.callCount(), 1);
    assert.equal(onError.mock.callCount(), 0);
    assert.equal(readFileSync(file, 'utf8'), contents);
});

test('flushSync 立即保存显式状态并取消已调度的读取', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const home = mkdtempSync(path.join(tmpdir(), 'branch-lens-desktop-state-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const persister = createDesktopStatePersister(home);
    const getState = t.mock.fn(() => ({ bounds: { width: 900, height: 700 }, closeBehavior: 'ask' }));
    const state = { bounds: { x: 50, y: 60, width: 1480, height: 920 }, closeBehavior: 'quit' };

    persister.schedule(getState);
    persister.flushSync(state);
    assert.deepEqual(readDesktopState(home), state);

    t.mock.timers.tick(STATE_WRITE_DEBOUNCE_MS);
    await persister.flush();
    assert.equal(getState.mock.callCount(), 0);
    assert.deepEqual(readDesktopState(home), state);
});
