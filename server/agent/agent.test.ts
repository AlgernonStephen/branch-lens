import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, chmod, access, rm, realpath } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import { PNG } from 'pngjs';
import { readCodexTraffic } from '../../test/fixtures/codexTraffic.js';
import { createApp } from '../app.js';
import { repoHash } from '../git/tree.js';
import { TaskStore } from './taskStore.js';
import { generateContextBundle } from './contextBundle.js';
import { TaskWorkspaceError, createTaskWorktree, removeTaskWorktree } from './taskWorkspace.js';
import { CodexAdapter } from './adapters/codex.js';
import { CodexAppServer } from './adapters/codexAppServer.js';
import type { TaskRunner } from './taskRunner.js';
import type { ProcessProbeState } from '../core/processTree.js';
import type { BusEvent } from '../events/bus.js';
import type { AgentEventBrief, AgentStatusResponse, AgentTask, AnnotatedRegion } from '../types.js';

function deferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const TEST_TIMEOUT_MS = 30000;
const activeRunners = new Set<TaskRunner>();
const trackedPids = new Set<number>();

afterEach(async () => {
    for (const runner of [...activeRunners]) {
        await runner.cancelAll().catch(() => {});
        activeRunners.delete(runner);
    }
    for (const pid of [...trackedPids]) {
        if (pid > 0 && isPidAlive(pid)) {
            try {
                process.kill(-pid, 'SIGKILL');
            }
            catch {
                try {
                    process.kill(pid, 'SIGKILL');
                }
                catch {
                }
            }
        }
        trackedPids.delete(pid);
    }
});

const FAKE_CODEX_SCRIPT = path.resolve(process.cwd(), 'test/fixtures/fake-codex.mjs');

function gitSync(cwd: string, args: string[]): string {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

async function pathExists(target: string): Promise<boolean> {
    try {
        await access(target);
        return true;
    }
    catch {
        return false;
    }
}

function isPidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
}

function makeSolidPng(width: number, height: number): Buffer {
    const png = new PNG({ width, height });
    for (let i = 0; i < png.data.length; i += 4) {
        png.data[i] = 40;
        png.data[i + 1] = 120;
        png.data[i + 2] = 220;
        png.data[i + 3] = 255;
    }
    return PNG.sync.write(png);
}

const FAKE_ENV_KEYS = [
    'FAKE_CODEX_VERSION',
    'FAKE_CODEX_LOG_FILE',
    'FAKE_CODEX_CONCURRENCY_LOG',
    'FAKE_CODEX_JSONL_FILE',
    'FAKE_CODEX_LINE_DELAY_MS',
    'FAKE_CODEX_WAIT_FILE',
    'FAKE_CODEX_HOLD_MS',
    'FAKE_CODEX_EDIT_FILE',
    'FAKE_CODEX_EDIT_CONTENT',
    'FAKE_CODEX_RESULT_JSON',
    'FAKE_CODEX_EXIT_CODE',
    'FAKE_CODEX_IGNORE_SIGINT',
    'FAKE_CODEX_PID_FILE',
    'FAKE_CODEX_SCRIPT_FILE'
] as const;

async function setupAgentFixture() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-agent-'));
    const previousHome = process.env.BRANCH_LENS_HOME;
    const previousPath = process.env.PATH || '';
    const savedFakeEnv: Record<string, string | undefined> = {};
    for (const k of FAKE_ENV_KEYS) {
        savedFakeEnv[k] = process.env[k];
        delete process.env[k];
    }

    const tempHome = path.join(root, 'home');
    process.env.BRANCH_LENS_HOME = tempHome;

    // 通过 PATH 注入 fake-codex 包装脚本（不修改宿主 PATH，退出时恢复）
    const fakeBinDir = path.join(root, 'bin');
    await mkdir(fakeBinDir, { recursive: true });
    const fakeCodexBin = path.join(fakeBinDir, 'codex');
    await writeFile(
        fakeCodexBin,
        `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_CODEX_SCRIPT)} "$@"\n`
    );
    await chmod(fakeCodexBin, 0o755);
    process.env.PATH = `${fakeBinDir}${path.delimiter}${previousPath}`;

    const repoDir = path.join(root, 'repo');
    await mkdir(path.join(repoDir, 'src'), { recursive: true });
    gitSync(repoDir, ['init', '-b', 'main']);
    gitSync(repoDir, ['config', 'user.email', 'agent@example.com']);
    gitSync(repoDir, ['config', 'user.name', 'Agent Test']);
    await writeFile(path.join(repoDir, 'package.json'), JSON.stringify({
        name: 'demo-app',
        scripts: { dev: 'vite', typecheck: 'tsc --noEmit' },
        devDependencies: { vite: '^6.0.0' }
    }, null, 2));
    await writeFile(path.join(repoDir, 'src', 'App.tsx'), 'export const App = () => <h1>原标题</h1>;\n');
    await writeFile(path.join(repoDir, '.env.local'), 'VITE_TEST=1\n');
    gitSync(repoDir, ['add', 'package.json', 'src/App.tsx']);
    gitSync(repoDir, ['commit', '-m', '初始提交']);

    const realRepo = await realpath(repoDir);
    const hash = repoHash(realRepo);

    const cleanup = async () => {
        process.env.PATH = previousPath;
        if (previousHome === undefined)
            delete process.env.BRANCH_LENS_HOME;
        else
            process.env.BRANCH_LENS_HOME = previousHome;
        for (const k of FAKE_ENV_KEYS) {
            if (savedFakeEnv[k] === undefined)
                delete process.env[k];
            else
                process.env[k] = savedFakeEnv[k];
        }
        await rm(root, { recursive: true, force: true });
    };

    return { root, tempHome, repoDir: realRepo, hash, cleanup };
}

test('GET /api/agent/status、agent 配置（codexModel/maxFollowUps/verify）与 cleanup 强制 plan-first', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const { app, store, taskRunner } = createApp({ serverPort: 4950 });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        // 1. 检测 fake-codex 版本与默认模型 gpt-6.2-astra
        const statusRes = await app.request('/api/agent/status');
        assert.equal(statusRes.status, 200);
        const status = await statusRes.json() as AgentStatusResponse;
        assert.equal(status.codex.installed, true);
        assert.equal(status.codex.version, 'codex-cli 0.172.0-fake');
        assert.equal(status.codex.model, 'gpt-6.2-astra');

        // 2. 通过 PUT /api/config 修改 agent.codexModel / maxFollowUps / verify.sideEffectRatio，并拒绝非法值
        const putOk = await app.request('/api/config', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                agent: {
                    codexModel: 'gpt-6.1-custom',
                    maxFollowUps: 3,
                    verify: { sideEffectRatio: 0.01 }
                }
            })
        });
        assert.equal(putOk.status, 200);
        const cfgAfter = await putOk.json() as { agent?: { codexModel: string; maxFollowUps?: number; verify?: { sideEffectRatio?: number } } };
        assert.equal(cfgAfter.agent?.maxFollowUps, 3);
        assert.equal(cfgAfter.agent?.verify?.sideEffectRatio, 0.01);
        const statusAfter = await (await app.request('/api/agent/status')).json() as AgentStatusResponse;
        assert.equal(statusAfter.codex.model, 'gpt-6.1-custom');

        const putBad = await app.request('/api/config', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ agent: { codexModel: '--bad-flag' } })
        });
        assert.equal(putBad.status, 400);
        const badEffort = await app.request('/api/config', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ agent: { codexReasoningEffort: 'unknown' } })
        });
        assert.equal(badEffort.status, 400);


        const putBadRatio = await app.request('/api/config', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ agent: { verify: { sideEffectRatio: 0 } } })
        });
        assert.equal(putBadRatio.status, 400);

        // 3. M2 已启用 plan-first：kind='cleanup' 即使传 mode='direct' 也会强制改为 plan-first
        process.env.FAKE_CODEX_RESULT_JSON = JSON.stringify({
            summary: '清理计划',
            steps: [],
            files: [],
            risks: [],
            questions: [],
            confidence: 'high'
        });
        const cleanupRes = await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'cleanup',
                instruction: '清理无用组件',
                sourceRef: 'main',
                mode: 'direct'
            })
        });
        assert.equal(cleanupRes.status, 201);
        const cleanupTask = await cleanupRes.json() as AgentTask;
        assert.equal(cleanupTask.mode, 'plan-first');
        await taskRunner.waitForIdle();
        const planned = await (await app.request(`/api/tasks/${cleanupTask.id}`)).json() as AgentTask;
        assert.equal(planned.status, 'awaiting');
    }
    finally {
        await fx.cleanup();
    }
});

test('app-server 忽略流式分片、遥测和无内容的条目，保留轮次与工作日志', async () => {
    const stdout = new PassThrough();
    const events: AgentEventBrief[] = [];
    const rpc = new CodexAppServer({ stdin: new PassThrough(), stdout }, (_, event) => events.push(event));
    const notify = (method: string, params = {}) => stdout.write(JSON.stringify({ method, params }) + '\n');

    const initialized = rpc.request('initialize', {});
    for (const method of ['item/agentMessage/delta', 'thread/tokenUsage/updated', 'mcpServer/startupStatus/updated',
        'account/rateLimits/updated', 'turn/moderationMetadata', 'remoteControl/status/changed']) {
        notify(method);
    }
    for (const item of [{ type: 'userMessage' }, { type: 'agentMessage', text: '输出中' }, { type: 'reasoning' }, { type: 'error' }]) {
        notify('item/started', { item });
    }
    notify('item/completed', { item: { type: 'reasoning', summary: [' '] } });
    notify('item/completed', { item: { type: 'agentMessage', text: '' } });
    stdout.write('{"id":1,"result":{}}\n');
    await initialized;
    assert.equal(events.length, 0);
    assert.equal(rpc.hadWorkProgress, true);

    notify('turn/started', { turn: { id: 'turn-1' } });
    notify('item/started', { item: { type: 'commandExecution', command: 'pwd' } });
    notify('item/started', { item: { type: 'reasoning', summary: ['检查目录'] } });
    notify('item/started', { item: { type: 'error', message: '启动提示' } });
    notify('item/completed', { item: { type: 'agentMessage', text: '已完成' } });
    notify('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
    stdout.end();
    await rpc.waitForCompletion();
    assert.deepEqual(events.map(e => [e.kind, e.text]), [
        ['status', '开始执行任务轮次'], ['command', '执行命令：pwd'], ['thinking', '检查目录'],
        ['status', '提示：启动提示'], ['message', '已完成'], ['status', '任务轮次执行完成']
    ]);
    assert.equal(rpc.finalMessage, '已完成');
});

test('direct 任务成功：批注上下文裁剪、容忍启动期 item.type=error 警告、安全参数校验并生成 bl/task-* 分支', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        // 准备批注缓存（含真实 PNG 和 2 个区域）
        const cacheKey = 'a1b2c3d4e5f60708';
        const cacheDir = path.join(fx.tempHome, 'cache', fx.hash, cacheKey);
        await mkdir(cacheDir, { recursive: true });
        await writeFile(path.join(cacheDir, 'annotated.png'), makeSolidPng(200, 120));
        await writeFile(path.join(cacheDir, 'result.json'), JSON.stringify({
            cacheKey,
            cached: false,
            aiPowered: false,
            baseRef: 'main',
            baseSha: '0000000',
            targetRef: 'main',
            targetSha: '0000000',
            route: '/dashboard',
            viewport: { width: 1280, height: 800 },
            imageSize: { width: 200, height: 120 },
            baseImageUrl: `/api/assets/cache/${fx.hash}/${cacheKey}/base.png`,
            targetImageUrl: `/api/assets/cache/${fx.hash}/${cacheKey}/target.png`,
            diffImageUrl: `/api/assets/cache/${fx.hash}/${cacheKey}/diff.png`,
            annotatedImageUrl: `/api/assets/cache/${fx.hash}/${cacheKey}/annotated.png`,
            totalDiffRatio: 0.05,
            summary: '测试批注',
            highlights: ['标题样式变化'],
            regions: [
                {
                    id: 1,
                    box: { x: 10, y: 10, width: 80, height: 40 },
                    normBox: { x: 0.05, y: 0.08, width: 0.4, height: 0.33 },
                    diffPixels: 100,
                    diffRatio: 0.03,
                    category: '文案变更',
                    title: '顶部标题',
                    description: '标题文字需要调整',
                    beforeDesc: '原标题',
                    afterDesc: '新标题',
                    relatedFiles: ['src/App.tsx'],
                    domHints: ['h1:原标题']
                }
            ],
            changedFiles: [],
            createdAt: new Date().toISOString()
        }));

        const scriptFile = path.join(fx.root, 'success.json');
        await writeFile(scriptFile, JSON.stringify([{
            threadId: 'thr_demo_001',
            jsonl: [
                { method: 'item/completed', params: { item: { type: 'error', message: '启动提示' } } },
                { method: 'error', params: { error: { message: '连接暂时中断' }, willRetry: true } },
                { method: 'item/completed', params: { item: { type: 'reasoning', summary: ['正在定位 App.tsx'] } } },
                { method: 'item/started', params: { item: { type: 'fileChange', changes: [{ path: 'src/App.tsx' }] } } },
                { method: 'item/completed', params: { item: { type: 'commandExecution', command: 'npm run typecheck', exitCode: 0 } } },
                { method: 'item/completed', params: { item: { type: 'agentMessage', phase: 'commentary', text: '正在检查修改' } } },
                { method: 'vendor.custom.heartbeat', params: {} },
                { id: 'approval-1', method: 'item/commandExecution/requestApproval', params: {} }
            ]
        }]));
        const callLogFile = path.join(fx.root, 'codex-calls.jsonl');
        process.env.FAKE_CODEX_LOG_FILE = callLogFile;
        process.env.FAKE_CODEX_SCRIPT_FILE = scriptFile;
        process.env.FAKE_CODEX_EDIT_FILE = 'src/App.tsx';
        process.env.FAKE_CODEX_EDIT_CONTENT = 'export const App = () => <h1>修复后的标题</h1>;\n';
        process.env.FAKE_CODEX_RESULT_JSON = JSON.stringify({
            summary: '已更新 App.tsx 标题文案',
            changedFiles: ['src/App.tsx'],
            deviations: [],
            checks: [{ command: 'npm run typecheck', passed: true, output: null }],
            needsHuman: null,
            notes: '完成'
        });

        const verifyKey = 'fedcba9876543210';
        const verifyDir = path.join(fx.tempHome, 'cache', fx.hash, verifyKey);
        await mkdir(verifyDir, { recursive: true });
        const verifyDiffPng = new PNG({ width: 200, height: 120 });
        verifyDiffPng.data.fill(0);
        // 在目标区域 [10,90) x [10,50) 内绘制真实 pixelmatch 差异像素 (255,0,0,255)
        for (let y = 12; y < 48; y++) {
            for (let x = 12; x < 88; x++) {
                const p = (y * 200 + x) * 4;
                verifyDiffPng.data[p] = 255;
                verifyDiffPng.data[p + 3] = 255;
            }
        }
        await writeFile(path.join(verifyDir, 'diff.png'), PNG.sync.write(verifyDiffPng));

        const { app, store, bus, taskRunner, taskStore } = createApp({
            serverPort: 4950,
            taskVerifyCheckOtherRoutes: false,
            taskVerifyAnnotateFn: async (_repo, _pool, _store, input) => ({
                cacheKey: verifyKey,
                cached: false,
                aiPowered: false,
                baseRef: input.baseRef,
                baseSha: '0000000',
                targetRef: input.targetRef,
                targetSha: '1111111',
                route: input.route || '/dashboard',
                viewport: { width: input.width || 1280, height: input.height || 800 },
                imageSize: { width: 200, height: 120 },
                baseImageUrl: `/api/assets/cache/${fx.hash}/${verifyKey}/base.png`,
                targetImageUrl: `/api/assets/cache/${fx.hash}/${verifyKey}/target.png`,
                diffImageUrl: `/api/assets/cache/${fx.hash}/${verifyKey}/diff.png`,
                annotatedImageUrl: `/api/assets/cache/${fx.hash}/${verifyKey}/annotated.png`,
                totalDiffRatio: 0.03,
                summary: '命中顶部标题区域',
                highlights: [],
                regions: [
                    {
                        id: 1,
                        box: { x: 10, y: 10, width: 80, height: 40 },
                        normBox: { x: 0.05, y: 0.08, width: 0.4, height: 0.33 },
                        diffPixels: 100,
                        diffRatio: 0.03,
                        category: '文案变更',
                        title: '顶部标题变化',
                        description: '标题文字已更新',
                        relatedFiles: ['src/App.tsx'],
                        domHints: []
                    }
                ],
                changedFiles: [],
                createdAt: new Date().toISOString()
            })
        });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const events: BusEvent[] = [];
        const unsub = bus.subscribe(e => events.push(e));
        try {
            const createRes = await app.request('/api/tasks', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    kind: 'visual-fix',
                    title: 'Fix Header Title',
                    instruction: '把首页标题改为修复后的标题',
                    sourceRef: 'main',
                    mode: 'direct',
                    annotationCacheKey: cacheKey
                })
            });
            assert.equal(createRes.status, 201);
            const created = await createRes.json() as AgentTask;

            await taskRunner.waitForIdle();

            // 查询任务详情与列表
            const detailRes = await app.request(`/api/tasks/${created.id}`);
            assert.equal(detailRes.status, 200);
            const task = await detailRes.json() as AgentTask;
            assert.equal(task.status, 'done');
            assert.equal(task.codexSessionId, 'thr_demo_001');
            assert.equal(task.resultSummary, '已更新 App.tsx 标题文案');
            assert.match(task.taskBranch, /^bl\/task-[a-f0-9]+-fix-header-title$/);
            assert.ok(task.changedFiles?.some(f => f.path === 'src/App.tsx'));
            assert.ok(task.worktreePath && task.worktreePath.includes(path.join('task-worktrees', created.id)));

            // 验证 .env.local 被复制到任务 worktree
            assert.equal(await pathExists(path.join(task.worktreePath!, '.env.local')), true);

            // 验证 context.md、before.png、region-1.png 生成
            const taskDir = taskStore.taskDir(fx.hash, created.id);
            const contextMd = await readFile(path.join(taskDir, 'context.md'), 'utf8');
            assert.match(contextMd, /# BranchLens 任务 #/);
            assert.match(contextMd, /\/dashboard/);
            assert.match(contextMd, /### 区域 1：顶部标题（文案变更）/);
            assert.equal(await pathExists(path.join(taskDir, 'before.png')), true);
            const croppedPng = PNG.sync.read(await readFile(path.join(taskDir, 'region-1.png')));
            assert.equal(croppedPng.width, 80);
            assert.equal(croppedPng.height, 40);

            // 验证任务分支在 git 中真实存在、包含修改、且不含 .branch-lens-task
            const branches = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
            assert.ok(branches.includes(task.taskBranch));
            const committedFiles = gitSync(fx.repoDir, ['show', '--name-only', '--format=', task.taskBranch]).split('\n').filter(Boolean);
            assert.deepEqual(committedFiles, ['src/App.tsx']);
            assert.match(gitSync(fx.repoDir, ['log', '-1', '--format=%s', task.taskBranch]), /^bl: Fix Header Title$/);
            // 主仓库仍停留在 main
            assert.equal(gitSync(fx.repoDir, ['branch', '--show-current']), 'main');

            const traffic = await readCodexTraffic(callLogFile, { includeCwdRestore: true });
            assert.deepEqual(traffic.map(m => m.method), [
                'initialize', 'initialized', 'thread/start', 'thread/name/set', 'turn/start', undefined,
                'thread/unsubscribe', 'thread/resume'
            ]);
            assert.ok(traffic.every(m => m.jsonrpc === '2.0'));
            assert.deepEqual(traffic[0].argv, ['app-server', '--stdio']);
            assert.equal(await realpath(traffic[0].cwd), fx.repoDir);
            const init = traffic.find(m => m.method === 'initialize')!;
            assert.deepEqual(init.params, { clientInfo: { name: 'branch-lens', title: 'BranchLens', version: '0.1.0' }, capabilities: { experimentalApi: true } });
            assert.deepEqual(traffic.find(m => m.method === 'thread/start')?.params, {
                cwd: fx.repoDir, model: 'gpt-6.2-astra', sandbox: 'workspace-write', approvalPolicy: 'never',
                ephemeral: false, config: { model_reasoning_effort: 'high' }
            });
            assert.deepEqual(traffic.find(m => m.method === 'thread/name/set')?.params, { threadId: task.codexSessionId, name: '[枝镜] Fix Header Title' });
            const turn = traffic.find(m => m.method === 'turn/start')!.params;
            assert.equal(turn.threadId, task.codexSessionId);
            assert.equal(turn.cwd, task.worktreePath);
            assert.equal(turn.model, 'gpt-6.2-astra');
            assert.equal(turn.effort, 'high');
            assert.equal(turn.approvalPolicy, 'never');
            assert.deepEqual(turn.sandboxPolicy, { type: 'workspaceWrite', writableRoots: [task.worktreePath], networkAccess: false });
            assert.deepEqual(traffic.find(m => m.method === 'thread/unsubscribe')?.params, { threadId: task.codexSessionId });
            assert.deepEqual(traffic.find(m => m.method === 'thread/resume')?.params, {
                threadId: task.codexSessionId, cwd: fx.repoDir, model: turn.model, sandbox: 'read-only', approvalPolicy: 'never'
            });
            assert.deepEqual(turn.outputSchema, JSON.parse(await readFile('server/agent/prompts/result.schema.json', 'utf8')));
            assert.equal(turn.input[0].type, 'text');
            assert.ok(task.context.screenshots);
            assert.deepEqual(turn.input.slice(1), task.context.screenshots.map(p => ({ type: 'localImage', path: p })));
            assert.equal(task.context.screenshots.length, 2);
            assert.equal(traffic.filter(m => m.method === undefined).find(m => m.id === 'approval-1')?.error.code, -32601);
            assert.equal(JSON.parse(await readFile(taskStore.resultFilePath(fx.hash, task.id), 'utf8')).summary, task.resultSummary);

            // 验证历史事件接口与 SSE 事件推送
            const eventsRes = await app.request(`/api/tasks/${created.id}/events`);
            assert.equal(eventsRes.status, 200);
            const history = await eventsRes.json() as AgentEventBrief[];
            assert.ok(history.some(e => e.kind === 'thinking' && e.text.includes('正在定位 App.tsx')));
            assert.ok(history.some(e => e.kind === 'command' && e.text.includes('退出码 0')));
            assert.ok(history.some(e => e.kind === 'file_change'));
            assert.ok(history.some(e => e.kind === 'message'));
            assert.equal(history.some(e => e.text.includes('vendor.custom.heartbeat')), false);
            assert.ok(events.some(e => e.type === 'task:update'));
            assert.ok(events.some(e => e.type === 'task:log'));
            assert.ok(events.some(e => e.type === 'repo:update'));

            // GET /api/tasks 列表包含该任务
            const list = await (await app.request('/api/tasks')).json() as AgentTask[];
            assert.equal(list.length, 1);
            assert.equal(list[0].id, created.id);
        }
        finally {
            unsub();
        }
    }
    finally {
        await fx.cleanup();
    }
});

test('历史 sourceSha 固定任务工作区起点，采纳仍写回源分支当前提交', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const sha1 = gitSync(fx.repoDir, ['rev-parse', 'HEAD']);
        await writeFile(path.join(fx.repoDir, 'README.md'), '主干新内容\n');
        gitSync(fx.repoDir, ['add', 'README.md']);
        gitSync(fx.repoDir, ['commit', '-m', '推进主干']);
        const sha2 = gitSync(fx.repoDir, ['rev-parse', 'HEAD']);
        process.env.FAKE_CODEX_EDIT_FILE = 'src/App.tsx';
        process.env.FAKE_CODEX_EDIT_CONTENT = 'export const App = () => <h1>历史节点改动</h1>;\n';

        let workspaceHead: string | undefined;
        const { app, store, taskStore, taskRunner } = createApp({
            serverPort: 4950,
            taskCreateWorktreeFn: async (...args) => {
                const created = await createTaskWorktree(...args);
                workspaceHead = gitSync(created.worktreePath, ['rev-parse', 'HEAD']);
                return created;
            }
        });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);
        const response = await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ kind: 'code-change', instruction: '从历史节点继续', sourceRef: 'main',
                sourceSha: ` ${sha1.slice(0, 12).toUpperCase()} ` })
        });
        assert.equal(response.status, 201);
        const created = await response.json() as AgentTask;
        await taskRunner.waitForIdle();
        assert.equal(created.sourceSha, sha1);
        assert.equal(workspaceHead, sha1);
        const done = await taskStore.require(fx.hash, created.id);
        assert.equal(done.status, 'done', done.error ?? undefined);
        assert.equal(gitSync(fx.repoDir, ['rev-parse', `${done.taskBranch}^`]), sha1);
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'main']), sha2);

        gitSync(fx.repoDir, ['switch', '-c', 'review']);
        const accepted = await app.request(`/api/tasks/${created.id}/accept`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        assert.equal(accepted.status, 200, await accepted.clone().text());
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'main^']), sha2);
        assert.equal(gitSync(fx.repoDir, ['show', 'main:README.md']), '主干新内容');
        assert.match(gitSync(fx.repoDir, ['show', 'main:src/App.tsx']), /历史节点改动/);
    }
    finally {
        await fx.cleanup();
    }
});

test('任务创建拒绝非法、缺失或解析成分支引用的 sourceSha', async t => {
    const fx = await setupAgentFixture();
    t.after(fx.cleanup);
    const { app, store, taskStore, taskRunner } = createApp({ serverPort: 4950 });
    activeRunners.add(taskRunner);
    await store.select(fx.repoDir);
    gitSync(fx.repoDir, ['branch', 'abcd1234']);
    for (const [sourceSha, status] of [['HEAD', 400], ['abcdef', 400], [42, 400], [null, 400], ['abcd1234', 404],
        ['0'.repeat(40), 404]] as const) {
        const response = await app.request('/api/tasks', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'code-change', instruction: '校验起点', sourceRef: 'main', sourceSha })
        });
        assert.equal(response.status, status, JSON.stringify(sourceSha));
        const { error } = await response.json() as { error: string };
        if (status === 400) assert.equal(error, '无效的源提交标识（sourceSha）');
    }
    assert.deepEqual(await taskStore.list(fx.hash), []);
});

test('无代码改动：不建分支，状态记为 done 并附“未产生代码改动”说明', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        gitSync(fx.repoDir, ['switch', '-c', 'feature']);
        await writeFile(path.join(fx.repoDir, 'src/Feature.tsx'), 'export const Feature = () => null;\n');
        gitSync(fx.repoDir, ['add', 'src/Feature.tsx']);
        gitSync(fx.repoDir, ['commit', '-m', 'feature only']);
        gitSync(fx.repoDir, ['switch', 'main']);
        process.env.FAKE_CODEX_RESULT_JSON = JSON.stringify({
            summary: '经核查无需修改',
            changedFiles: [],
            deviations: [],
            checks: [],
            needsHuman: null,
            notes: null
        });

        const { app, store, taskRunner } = createApp({ serverPort: 4950 });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const created = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Noop Check',
                instruction: '检查是否需要改动',
                sourceRef: 'feature',
                context: { pickedElements: [{ selector: '#feature', route: '/feature', source: { file: 'src/Feature.tsx', line: 1 } }] }
            })
        })).json() as AgentTask;

        await taskRunner.waitForIdle();

        const task = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(task.status, 'done');
        assert.equal(task.taskBranch, '');
        assert.equal(task.worktreePath, null);
        assert.match(task.resultSummary || '', /未产生代码改动/);
        assert.equal(task.context.pickedElements?.[0].source?.file, 'src/Feature.tsx');
        assert.equal(task.context.pickedElements?.[0].route, '/feature');

        const branches = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.deepEqual(branches, ['feature', 'main']);
    }
    finally {
        await fx.cleanup();
    }
});

test('失败退出码与 turn/completed 失败状态、顶层 error：清晰提取失败原因，不建分支并清理 worktree', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const { app, store, taskRunner } = createApp({ serverPort: 4950 });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        // 1. 非零退出码 + 顶层 error 事件
        const errJsonl = path.join(fx.root, 'err.jsonl');
        await writeFile(errJsonl, [
            JSON.stringify({ method: 'error', params: { error: { message: 'ChatGPT 账号不支持当前模型' }, willRetry: false } })
        ].join('\n'));
        process.env.FAKE_CODEX_JSONL_FILE = errJsonl;
        process.env.FAKE_CODEX_EXIT_CODE = '1';

        const t1 = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                instruction: '测试非零退出',
                sourceRef: 'main'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        const r1 = await (await app.request(`/api/tasks/${t1.id}`)).json() as AgentTask;
        assert.equal(r1.status, 'failed');
        assert.match(r1.error || '', /不支持当前模型/);
        assert.equal(r1.worktreePath, null);

        // 2. 协议报告轮次失败时提取 turn.error.message。
        const failedTurn = path.join(fx.root, 'failed-turn.json');
        const failedTurnLog = path.join(fx.root, 'failed-turn-rpc.jsonl');
        await writeFile(failedTurn, JSON.stringify([{ turnError: '模型不受支持：请切换至 gpt-6.1-terra', resumeError: '归位请求失败' }]));
        process.env.FAKE_CODEX_SCRIPT_FILE = failedTurn;
        process.env.FAKE_CODEX_LOG_FILE = failedTurnLog;
        delete process.env.FAKE_CODEX_JSONL_FILE;
        delete process.env.FAKE_CODEX_EXIT_CODE;

        const t2 = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                instruction: '测试轮次执行失败',
                sourceRef: 'main'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        const r2 = await (await app.request(`/api/tasks/${t2.id}`)).json() as AgentTask;
        assert.equal(r2.status, 'failed');
        assert.match(r2.error || '', /模型不受支持/);
        const traffic = await readCodexTraffic(failedTurnLog, { includeCwdRestore: true });
        assert.deepEqual(traffic.filter(m => m.method === 'thread/resume').map(m => m.params.cwd), [fx.repoDir]);

        const branches = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.deepEqual(branches, ['main']);
    }
    finally {
        await fx.cleanup();
    }
});

test('取消运行中的任务（含忽略 SIGINT 升级 SIGKILL）：进程彻底退出、状态为 cancelled、清理 worktree', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const pidFile = path.join(fx.root, 'codex.pid');
        const logFile = path.join(fx.root, 'cancel-rpc.jsonl');
        const script = path.join(fx.root, 'cancel.json');
        await writeFile(script, JSON.stringify([{ turnId: 'turn_cancel' }]));
        process.env.FAKE_CODEX_SCRIPT_FILE = script;
        process.env.FAKE_CODEX_LOG_FILE = logFile;
        process.env.FAKE_CODEX_PID_FILE = pidFile;
        process.env.FAKE_CODEX_HOLD_MS = '15000';
        process.env.FAKE_CODEX_IGNORE_SIGINT = '1';

        const { app, bus, store, taskRunner } = createApp({
            serverPort: 4950,
            taskCancelGraceMs: 200
        });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const turnStarted = deferred();
        const unsubscribe = bus.subscribe(e => {
            if (e.type === 'task:log' && (e.data as { event: AgentEventBrief }).event.text === '开始执行任务轮次') {
                unsubscribe();
                turnStarted.resolve();
            }
        });
        const created = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Cancel Me',
                instruction: '长时间运行后取消',
                sourceRef: 'main'
            })
        })).json() as AgentTask;

        await turnStarted.promise;
        const codexPid = Number(await readFile(pidFile, 'utf8'));
        trackedPids.add(codexPid);
        assert.equal(isPidAlive(codexPid), true);

        const cancelRes = await app.request(`/api/tasks/${created.id}/cancel`, { method: 'POST' });
        assert.equal(cancelRes.status, 200);
        const cancelled = await cancelRes.json() as AgentTask;
        assert.equal(cancelled.status, 'cancelled');
        assert.equal(cancelled.worktreePath, null);
        assert.equal(cancelled.processExitConfirmed, true);
        const traffic = await readCodexTraffic(logFile, { includeCwdRestore: true });
        const interrupt = traffic.find(m => m.method === 'turn/interrupt');
        assert.equal(interrupt?.params.threadId, cancelled.codexSessionId);
        assert.equal(interrupt?.params.turnId, 'turn_cancel');
        assert.equal(traffic.some(m => m.method === 'thread/unsubscribe' || m.method === 'thread/resume'), false);
        assert.equal(isPidAlive(codexPid), false, '取消后 fake-codex 进程树必须已退出');

        await taskRunner.waitForIdle();
        const wtPath = path.join(fx.tempHome, 'projects', fx.hash, 'task-worktrees', created.id);
        assert.equal(await pathExists(wtPath), false);
    }
    finally {
        await fx.cleanup();
    }
});

test('续接轮次已开始工作后服务异常退出，整组退出且不重放任务', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const script = path.join(fx.root, 'abrupt.json');
        const log = path.join(fx.root, 'abrupt-rpc.jsonl');
        const orphan = path.join(fx.root, 'orphan.pid');
        await writeFile(script, JSON.stringify([{
            jsonl: [{ method: 'item/started', params: { item: { type: 'commandExecution', command: 'node build.mjs' } } }],
            orphanPidFile: orphan, exitBeforeComplete: true, exitCode: 0
        }]));
        process.env.FAKE_CODEX_SCRIPT_FILE = script;
        process.env.FAKE_CODEX_LOG_FILE = log;
        const outcome = await new CodexAdapter().run({
            taskId: 'abrupt', worktreePath: fx.repoDir, sandbox: 'read-only', resumeSessionId: 'thr_abrupt',
            prompt: '继续', fallbackPrompt: '完整上下文', images: [], schemaPath: 'server/agent/prompts/result.schema.json',
            resultPath: path.join(fx.root, 'abrupt-result.json'), cancelGraceMs: 100, timeoutMs: 5000
        });
        const orphanPid = Number(await readFile(orphan, 'utf8'));
        trackedPids.add(orphanPid);
        assert.equal(outcome.status, 'failed');
        assert.match(outcome.error ?? '', /协议完成前/);
        assert.equal(outcome.processExitConfirmed, true);
        assert.equal(isPidAlive(orphanPid), false);
        assert.equal((await readCodexTraffic(log)).some(m => m.method === 'thread/start'), false);
    }
    finally {
        await fx.cleanup();
    }
});

test('服务重启恢复：running 与 planning 状态任务变为 interrupted，已完成任务保持不变', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const seedStore = new TaskStore();
        const now = new Date().toISOString();
        const makeTask = (id: string, status: AgentTask['status']): AgentTask => ({
            id,
            repoHash: fx.hash,
            kind: 'code-change',
            title: `task-${id}`,
            instruction: '测试恢复',
            sourceRef: 'main',
            taskBranch: `bl/task-${id}-demo`,
            worktreePath: null,
            context: {},
            mode: 'direct',
            agent: 'codex',
            status,
            createdAt: now,
            updatedAt: now
        });

        await seedStore.create(makeTask('run1', 'running'));
        await seedStore.create(makeTask('plan1', 'planning'));
        await seedStore.create(makeTask('commit1', 'committing'));
        await seedStore.create(makeTask('done1', 'done'));

        const { app, store } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        // 无需手动调用 recoverInterrupted：服务重启创建新实例后，首次访问任务列表即已完成中断恢复
        const list = await (await app.request('/api/tasks')).json() as AgentTask[];
        const byId = new Map(list.map(t => [t.id, t]));
        assert.equal(byId.get('run1')?.status, 'interrupted');
        assert.match(byId.get('run1')?.error || '', /重启|中断/);
        assert.equal(byId.get('plan1')?.status, 'interrupted');
        assert.equal(byId.get('commit1')?.status, 'interrupted');
        assert.equal(byId.get('done1')?.status, 'done');
    }
    finally {
        await fx.cleanup();
    }
});

test('并发上限控制（默认 2）：同时提交 3 个任务时最大并行数不超过 2，全部依次完成', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const concurrencyLog = path.join(fx.root, 'concurrency.log');
        const gateFile = path.join(fx.root, 'release.gate');

        process.env.FAKE_CODEX_CONCURRENCY_LOG = concurrencyLog;
        process.env.FAKE_CODEX_WAIT_FILE = gateFile;

        const { app, store, taskRunner } = createApp({ serverPort: 4950 });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const createdIds: string[] = [];
        for (let i = 1; i <= 3; i++) {
            const res = await app.request('/api/tasks', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    kind: 'code-change',
                    title: `Batch ${i}`,
                    instruction: `并发测试 ${i}`,
                    sourceRef: 'main'
                })
            });
            assert.equal(res.status, 201);
            createdIds.push(((await res.json()) as AgentTask).id);
        }

        // 等待前 2 个 fake-codex 真正启动并写入 start 记录
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
            try {
                const lines = (await readFile(concurrencyLog, 'utf8')).split('\n').filter(l => l.startsWith('start:'));
                if (lines.length >= 2)
                    break;
            }
            catch {
            }
            await new Promise(r => setTimeout(r, 20));
        }

        // 稍作确认：第 3 个任务仍必须留在队列中，不能突破并发上限 2
        await new Promise(r => setTimeout(r, 80));
        assert.equal(taskRunner.activeCount, 2);
        assert.equal(taskRunner.queuedCount, 1);
        const startsWhileGated = (await readFile(concurrencyLog, 'utf8')).split('\n').filter(l => l.startsWith('start:'));
        assert.equal(startsWhileGated.length, 2);

        // 放行闸门，全部 3 个任务应顺利完成
        await writeFile(gateFile, 'go');
        await taskRunner.waitForIdle();

        const rawLog = (await readFile(concurrencyLog, 'utf8')).trim().split('\n').filter(Boolean);
        let active = 0;
        let maxActive = 0;
        for (const line of rawLog) {
            if (line.startsWith('start:')) {
                active++;
                maxActive = Math.max(maxActive, active);
            }
            else if (line.startsWith('end:')) {
                active--;
            }
        }
        assert.equal(maxActive, 2);
        assert.equal(rawLog.filter(l => l.startsWith('start:')).length, 3);
        assert.equal(rawLog.filter(l => l.startsWith('end:')).length, 3);

        for (const id of createdIds) {
            const t = await (await app.request(`/api/tasks/${id}`)).json() as AgentTask;
            assert.equal(t.status, 'done');
        }
    }
    finally {
        await fx.cleanup();
    }
});

test('review 任务使用只读沙箱、不建分支并清理临时 worktree', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const callLogFile = path.join(fx.root, 'review-calls.jsonl');
        process.env.FAKE_CODEX_LOG_FILE = callLogFile;
        process.env.FAKE_CODEX_RESULT_JSON = JSON.stringify({
            summary: '页面无明显视觉回归问题',
            changedFiles: [],
            deviations: [],
            checks: [],
            needsHuman: null,
            notes: '已审查 4 个维度'
        });

        const { app, store, taskRunner } = createApp({ serverPort: 4950 });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const res = await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'review',
                title: 'UI Review',
                instruction: '检查首页视觉一致性与可访问性',
                sourceRef: 'main'
            })
        });
        assert.equal(res.status, 201);
        const created = await res.json() as AgentTask;

        await taskRunner.waitForIdle();

        const task = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(task.status, 'done');
        assert.equal(task.taskBranch, '');
        assert.equal(task.worktreePath, null);
        assert.equal(task.resultSummary, '页面无明显视觉回归问题');

        const traffic = await readCodexTraffic(callLogFile);
        assert.equal(traffic.find(m => m.method === 'thread/start')?.params.sandbox, 'read-only');
        assert.deepEqual(traffic.find(m => m.method === 'turn/start')?.params.sandboxPolicy, { type: 'readOnly', networkAccess: false });

        const wtPath = path.join(fx.tempHome, 'projects', fx.hash, 'task-worktrees', created.id);
        assert.equal(await pathExists(wtPath), false);
    }
    finally {
        await fx.cleanup();
    }
});

test('回归（项1 + 无图提示词）：不向 worktree 写入 .branch-lens-task，保留用户同名跟踪文件，无图时不提及附图且不传 --add-dir', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        // 源分支自身跟踪了 .branch-lens-task/foo.txt
        await mkdir(path.join(fx.repoDir, '.branch-lens-task'), { recursive: true });
        await writeFile(path.join(fx.repoDir, '.branch-lens-task', 'foo.txt'), '用户自有文件不可被删除\n');
        gitSync(fx.repoDir, ['add', '.branch-lens-task/foo.txt']);
        gitSync(fx.repoDir, ['commit', '-m', '添加用户自有 .branch-lens-task 文件']);

        const callLogFile = path.join(fx.root, 'no-image-call.jsonl');
        process.env.FAKE_CODEX_LOG_FILE = callLogFile;
        process.env.FAKE_CODEX_EDIT_FILE = 'src/App.tsx';
        process.env.FAKE_CODEX_EDIT_CONTENT = 'export const App = () => <h1>保留用户文件</h1>;\n';

        const { app, store, taskRunner, taskStore } = createApp({ serverPort: 4950 });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const created = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Preserve User Dir',
                instruction: '更新标题文本',
                sourceRef: 'main'
            })
        })).json() as AgentTask;

        await taskRunner.waitForIdle();

        const task = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(task.status, 'done');
        assert.ok(task.taskBranch.startsWith('bl/task-'));

        // 用户在源分支跟踪的 .branch-lens-task/foo.txt 在任务分支中原样保留
        const preserved = gitSync(fx.repoDir, ['show', `${task.taskBranch}:.branch-lens-task/foo.txt`]);
        assert.equal(preserved, '用户自有文件不可被删除');
        // worktree 中没有生成 .branch-lens-task/context.md
        assert.equal(await pathExists(path.join(task.worktreePath!, '.branch-lens-task', 'context.md')), false);

        // context.md 只写在 <taskDir>，prompt 用绝对路径引用且无附图时不提及“附图”、不传 --add-dir
        const expectedContextPath = path.join(taskStore.taskDir(fx.hash, created.id), 'context.md');
        assert.equal(await pathExists(expectedContextPath), true);
        const contextMd = await readFile(expectedContextPath, 'utf8');
        assert.doesNotMatch(contextMd, /附图 1/);

        const [turn] = (await readCodexTraffic(callLogFile)).filter(m => m.method === 'turn/start');
        assert.equal(turn.params.input.length, 1);
        const prompt = turn.params.input[0].text;
        assert.ok(prompt.includes(expectedContextPath));
        assert.doesNotMatch(prompt, /附图/);
        assert.doesNotMatch(prompt, /\.branch-lens-task/);
        assert.ok(!turn.argv.includes('--add-dir'));
    }
    finally {
        await fx.cleanup();
    }
});

test('提交阶段取消边界（项2）：提交前到达则取消且不建分支，提交中到达返回 409 且正常完成建分支', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        process.env.FAKE_CODEX_EDIT_FILE = 'src/App.tsx';
        process.env.FAKE_CODEX_EDIT_CONTENT = 'export const App = () => <h1>边界测试</h1>;\n';

        // --- 场景 A：取消在进入提交阶段（锁内检查）之前到达 ---
        const enteredBeforeCheck = deferred();
        const cancelRegisteredA = deferred();
        const releaseBeforeCheck = deferred();
        const appA = createApp({
            serverPort: 4950,
            taskCommitHooks: {
                beforeLockCheck: async () => {
                    enteredBeforeCheck.resolve();
                    await releaseBeforeCheck.promise;
                },
                onCancelRegistered: () => {
                    cancelRegisteredA.resolve();
                }
            }
        });
        activeRunners.add(appA.taskRunner);
        await appA.store.select(fx.repoDir);

        const taskA = await (await appA.app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Cancel Before Commit',
                instruction: '修改 App',
                sourceRef: 'main'
            })
        })).json() as AgentTask;

        await enteredBeforeCheck.promise;
        const cancelPromiseA = appA.app.request(`/api/tasks/${taskA.id}/cancel`, { method: 'POST' });
        // 确定性屏障：等待 cancelTask 真正完成校验并登记取消标记后再放行锁内检查
        await cancelRegisteredA.promise;
        releaseBeforeCheck.resolve();

        const cancelResA = await cancelPromiseA;
        assert.equal(cancelResA.status, 200);
        const finalA = await cancelResA.json() as AgentTask;
        await appA.taskRunner.waitForIdle();
        assert.equal(finalA.status, 'cancelled');
        assert.equal(finalA.taskBranch, '');
        assert.equal(finalA.worktreePath, null);
        const branchesAfterA = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.deepEqual(branchesAfterA, ['main']);

        // --- 场景 B：取消在进入 committing 后到达 → 返回 409，任务继续完成并建分支 ---
        const enteredCommitting = deferred();
        const releaseCommitting = deferred();
        const appB = createApp({
            serverPort: 4950,
            taskCommitHooks: {
                duringCommit: async () => {
                    enteredCommitting.resolve();
                    await releaseCommitting.promise;
                }
            }
        });
        activeRunners.add(appB.taskRunner);
        await appB.store.select(fx.repoDir);

        const taskB = await (await appB.app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Cancel During Commit',
                instruction: '修改 App',
                sourceRef: 'main'
            })
        })).json() as AgentTask;

        await enteredCommitting.promise;
        const statusWhileCommitting = await (await appB.app.request(`/api/tasks/${taskB.id}`)).json() as AgentTask;
        assert.equal(statusWhileCommitting.status, 'committing');

        const cancelResB = await appB.app.request(`/api/tasks/${taskB.id}/cancel`, { method: 'POST' });
        assert.equal(cancelResB.status, 409);
        assert.match((await cancelResB.json() as { error: string }).error, /正在提交结果，无法取消/);

        releaseCommitting.resolve();
        await appB.taskRunner.waitForIdle();

        const finalB = await (await appB.app.request(`/api/tasks/${taskB.id}`)).json() as AgentTask;
        assert.equal(finalB.status, 'done');
        assert.ok(finalB.taskBranch.startsWith('bl/task-'));
        const branchesAfterB = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.ok(branchesAfterB.includes(finalB.taskBranch));

        // --- 场景 C（原则 A）：状态已持久化为 done、但 repo:update 还没完成时发起取消 → 返回 409 且状态仍为 done ---
        const enteredBeforeRepoUpdate = deferred();
        const releaseBeforeRepoUpdate = deferred();
        const appC = createApp({
            serverPort: 4950,
            taskCommitHooks: {
                beforeRepoMutated: async () => {
                    enteredBeforeRepoUpdate.resolve();
                    await releaseBeforeRepoUpdate.promise;
                }
            }
        });
        activeRunners.add(appC.taskRunner);
        await appC.store.select(fx.repoDir);

        const taskC = await (await appC.app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Cancel After Done Before RepoUpdate',
                instruction: '修改 App',
                sourceRef: 'main'
            })
        })).json() as AgentTask;

        await enteredBeforeRepoUpdate.promise;
        // 此时 runningPromise 仍在活跃 Map 中，但持久化状态已经是 done
        const cancelResC = await appC.app.request(`/api/tasks/${taskC.id}/cancel`, { method: 'POST' });
        assert.equal(cancelResC.status, 409);
        assert.match((await cancelResC.json() as { error: string }).error, /任务已结束（done）/);

        releaseBeforeRepoUpdate.resolve();
        await appC.taskRunner.waitForIdle();

        const finalC = await (await appC.app.request(`/api/tasks/${taskC.id}`)).json() as AgentTask;
        assert.equal(finalC.status, 'done');
        assert.ok(finalC.taskBranch.startsWith('bl/task-'));
    }
    finally {
        await fx.cleanup();
    }
});

test('创建 worktree 失败回滚与产物追踪（项3 + 原则 C）：非法路径/复制失败无残留；回滚也失败时持久化 worktreePath 与 cleanupError 且 /cleanup 可重试删除', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        // 1. 非法 copyFiles 路径（路径穿越）→ 回滚删除，git worktree list 无残留
        await assert.rejects(
            () => createTaskWorktree(fx.repoDir, 'rollback1', 'main', ['../escape.txt']),
            /复制文件路径无效/
        );
        assert.doesNotMatch(gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']), /rollback1/);
        assert.equal(await pathExists(path.join(fx.tempHome, 'projects', fx.hash, 'task-worktrees', 'rollback1')), false);

        // 2. 复制文件时抛出 I/O 异常 → 回滚删除，git worktree list 无残留
        await assert.rejects(
            () => createTaskWorktree(fx.repoDir, 'rollback2', 'main', [], {
                cp: async () => {
                    throw new Error('磁盘 I/O 复制失败');
                }
            }),
            /磁盘 I\/O 复制失败/
        );
        assert.doesNotMatch(gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']), /rollback2/);
        assert.equal(await pathExists(path.join(fx.tempHome, 'projects', fx.hash, 'task-worktrees', 'rollback2')), false);

        // 3. 原则 C 端到端测试：创建失败并且回滚也失败 → 抛出 TaskWorkspaceError，任务持久化 worktreePath 与 cleanupError；
        //    随后让清理变为成功，调用 POST /api/tasks/:id/cleanup 后 worktree 被彻底删除
        let blockCleanup = true;
        const { app, store, taskRunner } = createApp({
            serverPort: 4950,
            taskCreateWorktreeFn: (repo, taskId, sourceRef, copyFiles) => createTaskWorktree(repo, taskId, sourceRef, copyFiles, {
                cp: async () => {
                    throw new Error('原始复制故障');
                },
                removeWorktree: async () => {
                    throw new Error('回滚删除受阻');
                }
            }),
            taskRemoveWorktreeFn: async (repo, wt) => {
                if (blockCleanup) {
                    throw new Error('暂时仍被占用');
                }
                await removeTaskWorktree(repo, wt);
            }
        });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const created = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Create Rollback Fail',
                instruction: '测试创建+回滚双失败',
                sourceRef: 'main'
            })
        })).json() as AgentTask;

        await taskRunner.waitForIdle();

        const failedTask = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(failedTask.status, 'failed');
        assert.ok(failedTask.worktreePath && await pathExists(failedTask.worktreePath), '必须持久化磁盘上残留的 worktreePath');
        assert.match(failedTask.error || '', /原始复制故障/);
        assert.match(failedTask.error || '', /回滚删除受阻/);
        assert.match(failedTask.cleanupError || '', /回滚删除受阻/);
        assert.equal(failedTask.processExitConfirmed, true);

        // 验证 TaskWorkspaceError 结构本身
        await assert.rejects(
            () => createTaskWorktree(fx.repoDir, 'rollback3', 'main', [], {
                cp: async () => { throw new Error('cp err'); },
                removeWorktree: async () => { throw new Error('rm err'); }
            }),
            (err: unknown) => {
                assert.ok(err instanceof TaskWorkspaceError);
                assert.ok(err.worktreePath && err.worktreePath.endsWith('rollback3'));
                assert.match(err.cleanupError || '', /rm err/);
                return true;
            }
        );
        gitSync(fx.repoDir, ['worktree', 'remove', '--force', path.join(fx.tempHome, 'projects', fx.hash, 'task-worktrees', 'rollback3')]);

        // 放行清理后调用 /cleanup，残留 worktree 被彻底删除
        blockCleanup = false;
        const cleanupRes = await app.request(`/api/tasks/${created.id}/cleanup`, { method: 'POST' });
        assert.equal(cleanupRes.status, 200);
        const cleaned = await cleanupRes.json() as AgentTask;
        assert.equal(cleaned.worktreePath, null);
        assert.equal(cleaned.cleanupError, null);
        assert.equal(await pathExists(failedTask.worktreePath!), false);
        assert.doesNotMatch(gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']), new RegExp(created.id));
    }
    finally {
        await fx.cleanup();
    }
});

test('清理失败不吞错与重试接口（项4）：失败/无改动路径保留 worktreePath 与 cleanupError，POST /api/tasks/:id/cleanup 幂等清理', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {

        let failCleanup = true;
        const { removeTaskWorktree } = await import('./taskWorkspace.js');
        const { app, store, taskRunner } = createApp({
            serverPort: 4950,
            taskRemoveWorktreeFn: async (repo, wt) => {
                if (failCleanup) {
                    throw new Error('目录被外部进程占用');
                }
                await removeTaskWorktree(repo, wt);
            }
        });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        // 1. 无改动路径触发 worktree 清理失败：状态仍为 done，但保留 worktreePath 并记录 cleanupError
        const noopCreated = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Noop Cleanup Fault',
                instruction: '不做改动',
                sourceRef: 'main'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        const noopTask = await (await app.request(`/api/tasks/${noopCreated.id}`)).json() as AgentTask;
        assert.equal(noopTask.status, 'done');
        assert.ok(noopTask.worktreePath && await pathExists(noopTask.worktreePath));
        assert.match(noopTask.cleanupError || '', /目录被外部进程占用/);

        // 2. 失败路径同样保留 worktreePath 与 cleanupError
        process.env.FAKE_CODEX_EXIT_CODE = '1';
        const failCreated = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Fail Cleanup Fault',
                instruction: '触发失败',
                sourceRef: 'main'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        const failTask = await (await app.request(`/api/tasks/${failCreated.id}`)).json() as AgentTask;
        assert.equal(failTask.status, 'failed');
        assert.ok(failTask.worktreePath && await pathExists(failTask.worktreePath));
        assert.match(failTask.cleanupError || '', /目录被外部进程占用/);

        // 2b. 取消路径同样保留 worktreePath 与 cleanupError
        delete process.env.FAKE_CODEX_EXIT_CODE;
        const cancelPidFile = path.join(fx.root, 'cancel-cleanup.pid');
        process.env.FAKE_CODEX_PID_FILE = cancelPidFile;
        process.env.FAKE_CODEX_HOLD_MS = '15000';
        const cancelCreated = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Cancel Cleanup Fault',
                instruction: '取消时清理失败',
                sourceRef: 'main'
            })
        })).json() as AgentTask;
        const waitDeadline = Date.now() + 5000;
        while (Date.now() < waitDeadline) {
            try {
                const parsed = Number((await readFile(cancelPidFile, 'utf8')).trim());
                if (Number.isInteger(parsed) && parsed > 0) {
                    trackedPids.add(parsed);
                    break;
                }
            }
            catch {
            }
            await new Promise(r => setTimeout(r, 20));
        }
        const cancelResp = await app.request(`/api/tasks/${cancelCreated.id}/cancel`, { method: 'POST' });
        assert.equal(cancelResp.status, 200);
        const cancelTask = await cancelResp.json() as AgentTask;
        assert.equal(cancelTask.status, 'cancelled');
        assert.ok(cancelTask.worktreePath && await pathExists(cancelTask.worktreePath));
        assert.match(cancelTask.cleanupError || '', /目录被外部进程占用/);

        // 3. 故障仍在时调用 POST /api/tasks/:id/cleanup 返回 500 且保留 worktreePath
        const retryFail = await app.request(`/api/tasks/${noopCreated.id}/cleanup`, { method: 'POST' });
        assert.equal(retryFail.status, 500);

        // 4. 解除故障后调用 POST /api/tasks/:id/cleanup 成功清理，且二次调用幂等返回 200
        failCleanup = false;
        const cleaned1 = await app.request(`/api/tasks/${noopCreated.id}/cleanup`, { method: 'POST' });
        assert.equal(cleaned1.status, 200);
        const body1 = await cleaned1.json() as AgentTask;
        assert.equal(body1.worktreePath, null);
        assert.equal(body1.cleanupError, null);
        assert.equal(await pathExists(noopTask.worktreePath!), false);

        const cleaned2 = await app.request(`/api/tasks/${noopCreated.id}/cleanup`, { method: 'POST' });
        assert.equal(cleaned2.status, 200);

        const cleanedFail = await app.request(`/api/tasks/${failCreated.id}/cleanup`, { method: 'POST' });
        assert.equal(cleanedFail.status, 200);
        assert.equal(await pathExists(failTask.worktreePath!), false);

        const cleanedCancel = await app.request(`/api/tasks/${cancelCreated.id}/cleanup`, { method: 'POST' });
        assert.equal(cleanedCancel.status, 200);
        assert.equal(await pathExists(cancelTask.worktreePath!), false);
    }
    finally {
        await fx.cleanup();
    }
});

test('进程树终止失败与清理防护（项5 + 原则 B）：EPERM 终止失败时 processExitConfirmed=false，/cleanup 在进程存活时返回 409 不删文件，确认退出后 /cleanup 成功', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    let codexPid = 0;
    try {
        const pidFile = path.join(fx.root, 'eperm.pid');
        process.env.FAKE_CODEX_PID_FILE = pidFile;
        process.env.FAKE_CODEX_HOLD_MS = '15000';

        const epermAdapter = new CodexAdapter({
            terminateOptions: {
                platform: 'darwin',
                killFn: () => {
                    const err = new Error('Operation not permitted') as NodeJS.ErrnoException;
                    err.code = 'EPERM';
                    throw err;
                }
            }
        });

        let simulatedProbeState: ProcessProbeState = 'alive';
        const probedPids: Array<number | undefined | null> = [];
        const { app, store, taskRunner } = createApp({
            serverPort: 4950,
            codexAdapter: epermAdapter,
            taskCancelGraceMs: 100,
            taskProbeProcessFn: async (pid) => {
                probedPids.push(pid);
                return simulatedProbeState;
            }
        });
        await store.select(fx.repoDir);

        const created = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Eperm Cancel',
                instruction: '测试 EPERM 终止失败',
                sourceRef: 'main'
            })
        })).json() as AgentTask;

        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
            try {
                const parsed = Number((await readFile(pidFile, 'utf8')).trim());
                if (Number.isInteger(parsed) && parsed > 0) {
                    codexPid = parsed;
                    break;
                }
            }
            catch {
            }
            await new Promise(r => setTimeout(r, 20));
        }
        assert.ok(codexPid > 0);
        trackedPids.add(codexPid);

        const cancelRes = await app.request(`/api/tasks/${created.id}/cancel`, { method: 'POST' });
        assert.equal(cancelRes.status, 500);
        assert.match((await cancelRes.json() as { error: string }).error, /EPERM/);

        await taskRunner.waitForIdle();
        const task = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(task.status, 'failed');
        assert.equal(task.processExitConfirmed, false);
        assert.equal(task.codexPid, codexPid);
        assert.ok(task.worktreePath && await pathExists(task.worktreePath), '进程终止失败后绝不能删除 worktree');
        assert.match(task.error || '', /EPERM/);
        assert.match(task.cleanupError || '', /EPERM/);

        // 1. 进程仍在运行（或探测返回 unknown）时调用 /cleanup → 返回 409，绝不删除 worktree
        const cleanupWhileAlive = await app.request(`/api/tasks/${created.id}/cleanup`, { method: 'POST' });
        assert.equal(cleanupWhileAlive.status, 409);
        assert.match((await cleanupWhileAlive.json() as { error: string }).error, /Codex 进程仍可能在运行，已拒绝清理工作区/);
        assert.equal(await pathExists(task.worktreePath!), true);
        assert.equal(probedPids[0], codexPid);

        simulatedProbeState = 'unknown';
        const cleanupWhileUnknown = await app.request(`/api/tasks/${created.id}/cleanup`, { method: 'POST' });
        assert.equal(cleanupWhileUnknown.status, 409);
        assert.equal(await pathExists(task.worktreePath!), true);

        // 2. 实际结束进程并确认已退出后，再次调用 /cleanup → processExitConfirmed 置为 true 并成功删除 worktree
        try {
            process.kill(-codexPid, 'SIGKILL');
        }
        catch {
            try {
                process.kill(codexPid, 'SIGKILL');
            }
            catch {
            }
        }
        simulatedProbeState = 'exited';
        const cleanupAfterExit = await app.request(`/api/tasks/${created.id}/cleanup`, { method: 'POST' });
        assert.equal(cleanupAfterExit.status, 200);
        const cleaned = await cleanupAfterExit.json() as AgentTask;
        assert.equal(cleaned.processExitConfirmed, true);
        assert.equal(cleaned.worktreePath, null);
        assert.equal(cleaned.cleanupError, null);
        assert.equal(await pathExists(task.worktreePath!), false);
    }
    finally {
        if (codexPid > 0 && isPidAlive(codexPid)) {
            try {
                process.kill(-codexPid, 'SIGKILL');
            }
            catch {
                try {
                    process.kill(codexPid, 'SIGKILL');
                }
                catch {
                }
            }
        }
        await fx.cleanup();
    }
});

test('裁剪交集与越界处理（项6）：四个方向部分越界按交集精确裁剪，完全越界跳过并在 context.md 注明', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const cacheKey = '1122334455667788';
        const cacheDir = path.join(fx.tempHome, 'cache', fx.hash, cacheKey);
        await mkdir(cacheDir, { recursive: true });
        await writeFile(path.join(cacheDir, 'annotated.png'), makeSolidPng(200, 120));

        const makeRegion = (id: number, title: string, box: { x: number; y: number; width: number; height: number }): AnnotatedRegion => ({
            id,
            box,
            normBox: { x: 0, y: 0, width: 0.1, height: 0.1 },
            diffPixels: 10,
            diffRatio: 0.01,
            category: '样式调整',
            title,
            description: title,
            relatedFiles: [],
            domHints: []
        });

        const regions: AnnotatedRegion[] = [
            // 四个方向部分越界
            makeRegion(1, '左侧部分越界', { x: -20, y: 10, width: 50, height: 30 }),   // 交集 [0,30)x[10,40) -> 30x30
            makeRegion(2, '顶部部分越界', { x: 10, y: -15, width: 40, height: 35 }),   // 交集 [10,50)x[0,20) -> 40x20
            makeRegion(3, '右侧部分越界', { x: 170, y: 10, width: 50, height: 30 }),   // 交集 [170,200)x[10,40) -> 30x30
            makeRegion(4, '底部部分越界', { x: 10, y: 100, width: 40, height: 50 }),   // 交集 [10,50)x[100,120) -> 40x20
            // 四个方向完全越界
            makeRegion(5, '左侧完全越界', { x: -60, y: 10, width: 50, height: 20 }),
            makeRegion(6, '顶部完全越界', { x: 10, y: -40, width: 20, height: 40 }),
            makeRegion(7, '右侧完全越界', { x: 200, y: 10, width: 30, height: 20 }),
            makeRegion(8, '底部完全越界', { x: 10, y: 130, width: 20, height: 20 })
        ];

        await writeFile(path.join(cacheDir, 'result.json'), JSON.stringify({
            cacheKey,
            cached: false,
            aiPowered: false,
            baseRef: 'main',
            baseSha: '0000000',
            targetRef: 'main',
            targetSha: '0000000',
            route: '/',
            viewport: { width: 200, height: 120 },
            imageSize: { width: 200, height: 120 },
            baseImageUrl: `/api/assets/cache/${fx.hash}/${cacheKey}/base.png`,
            targetImageUrl: `/api/assets/cache/${fx.hash}/${cacheKey}/target.png`,
            diffImageUrl: `/api/assets/cache/${fx.hash}/${cacheKey}/diff.png`,
            annotatedImageUrl: `/api/assets/cache/${fx.hash}/${cacheKey}/annotated.png`,
            totalDiffRatio: 0.05,
            summary: '越界测试',
            highlights: [],
            regions,
            changedFiles: [],
            createdAt: new Date().toISOString()
        }));

        const taskDir = path.join(fx.root, 'crop-task');
        const bundle = await generateContextBundle({
            task: {
                id: 'crop01',
                repoHash: fx.hash,
                kind: 'visual-fix',
                title: 'Crop Bounds',
                instruction: '验证裁剪交集',
                sourceRef: 'main',
                taskBranch: 'bl/task-crop01-crop-bounds',
                worktreePath: null,
                context: {},
                mode: 'direct',
                agent: 'codex',
                status: 'running',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            },
            taskDir,
            sourceShortSha: '1234567',
            framework: 'vite',
            packageManager: 'npm',
            devCommand: 'npm run dev',
            typecheckCommand: 'npm run typecheck',
            changedFiles: [],
            annotationCacheKey: cacheKey
        });

        // before.png + 4 张部分越界裁剪图 = 5 张图
        assert.equal(bundle.screenshots.length, 5);
        assert.deepEqual(bundle.outOfBoundsRegionIds, [5, 6, 7, 8]);

        const expectedSizes: Array<[number, number, number]> = [
            [1, 30, 30],
            [2, 40, 20],
            [3, 30, 30],
            [4, 40, 20]
        ];
        for (const [id, w, h] of expectedSizes) {
            const p = PNG.sync.read(await readFile(path.join(taskDir, `region-${id}.png`)));
            assert.equal(p.width, w, `region-${id} 宽度应为 ${w}`);
            assert.equal(p.height, h, `region-${id} 高度应为 ${h}`);
        }
        for (const id of [5, 6, 7, 8]) {
            assert.equal(await pathExists(path.join(taskDir, `region-${id}.png`)), false, `完全越界的 region-${id}.png 应被跳过`);
        }

        const contextMd = await readFile(bundle.contextMdPath, 'utf8');
        assert.equal((contextMd.match(/区域超出截图范围/g) || []).length, 4);
    }
    finally {
        await fx.cleanup();
    }
});

test('taskStore 写队列无 unhandledRejection（项7）：持久化失败时不触发未处理拒绝且后续写入正常', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
        unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
        const store = new TaskStore();

        // 1. 更新不存在的任务 → 抛出 404，但不应触发 unhandledRejection
        await assert.rejects(
            () => store.update(fx.hash, 'missing-task', { status: 'failed' }),
            /不存在/
        );

        // 2. 真实写盘失败（将 task.json 替换为目录导致 rename/write 失败）与回调抛错 → 均不触发 unhandledRejection
        const now = new Date().toISOString();
        const task: AgentTask = {
            id: 'writefail1',
            repoHash: fx.hash,
            kind: 'code-change',
            title: 'Write Fail',
            instruction: '测试写盘异常',
            sourceRef: 'main',
            taskBranch: 'bl/task-writefail1-test',
            worktreePath: null,
            context: {},
            mode: 'direct',
            agent: 'codex',
            status: 'running',
            createdAt: now,
            updatedAt: now
        };
        await store.create(task);
        await assert.rejects(
            () => store.update(fx.hash, 'writefail1', () => {
                throw new Error('模拟持久化回调失败');
            }),
            /模拟持久化回调失败/
        );

        // 制造真实 rename 写盘失败（将 task.json 占为目录）
        const taskFile = store.taskFilePath(fx.hash, 'writefail1');
        const backupJson = await readFile(taskFile, 'utf8');
        await rm(taskFile, { force: true });
        await mkdir(taskFile, { recursive: true });
        // 在回调前读取已变为目录会抛 EISDIR
        await assert.rejects(
            () => store.update(fx.hash, 'writefail1', { status: 'failed' })
        );
        await rm(taskFile, { recursive: true, force: true });
        await writeFile(taskFile, backupJson);

        // 等待一个宏任务轮次确认没有延迟触发 unhandledRejection
        await new Promise(r => setTimeout(r, 50));
        assert.equal(unhandled.length, 0, `不应产生 unhandledRejection，实际收到：${unhandled.length}`);

        // 3. 同一任务 ID 后续正常写入仍可成功完成
        const updated = await store.update(fx.hash, 'writefail1', { status: 'done', resultSummary: '恢复正常' });
        assert.equal(updated.status, 'done');
        assert.equal(updated.resultSummary, '恢复正常');
    }
    finally {
        process.off('unhandledRejection', onUnhandled);
        await fx.cleanup();
    }
});

test('重启恢复旧任务（无 PID 但有 worktreePath）：processExitConfirmed 强制置为 false，普通 /cleanup 返回 409，force=1 跳过探测并清理', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        // 真实创建临时 worktree，并写入一条没有 codexPid（且历史数据可能把 processExitConfirmed 标为 true 或缺失）的 running 任务
        const ws = await createTaskWorktree(fx.repoDir, 'legacy1', 'main', []);
        assert.equal(await pathExists(ws.worktreePath), true);

        const seedStore = new TaskStore();
        const now = new Date().toISOString();
        await seedStore.create({
            id: 'legacy1',
            repoHash: fx.hash,
            kind: 'code-change',
            title: 'Legacy No PID Task',
            instruction: '模拟重启前未记录 PID 的任务',
            sourceRef: 'main',
            taskBranch: 'bl/task-legacy1-test',
            worktreePath: ws.worktreePath,
            context: {},
            mode: 'direct',
            agent: 'codex',
            status: 'running',
            processExitConfirmed: true,
            createdAt: now,
            updatedAt: now
        });

        // 模拟服务重启创建新实例
        const { app, store } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        const recovered = await (await app.request('/api/tasks/legacy1')).json() as AgentTask;
        assert.equal(recovered.status, 'interrupted');
        assert.equal(recovered.worktreePath, ws.worktreePath);
        assert.equal(recovered.processExitConfirmed, false, '只要存在 worktreePath，重启恢复后必须强制置为 false');

        // 1. 不带 force 调用 /cleanup → 无 PID 无法确认进程退出 → 返回 409 并提示使用强制清理，工作区不被删除
        const normalCleanup = await app.request('/api/tasks/legacy1/cleanup', { method: 'POST' });
        assert.equal(normalCleanup.status, 409);
        assert.match((await normalCleanup.json() as { error: string }).error, /请确认 Codex 进程已经退出后，使用强制清理/);
        assert.equal(await pathExists(ws.worktreePath), true);

        // 2. 非法 force 参数返回 400
        const badForce = await app.request('/api/tasks/legacy1/cleanup?force=yes', { method: 'POST' });
        assert.equal(badForce.status, 400);

        // 3. 显式 ?force=1 → 跳过探测并彻底清理工作区，但绝不持久化 processExitConfirmed = true
        const forceCleanup = await app.request('/api/tasks/legacy1/cleanup?force=1', { method: 'POST' });
        assert.equal(forceCleanup.status, 200);
        const cleaned = await forceCleanup.json() as AgentTask;
        assert.equal(cleaned.worktreePath, null);
        assert.equal(cleaned.cleanupError, null);
        assert.equal(cleaned.processExitConfirmed, false, 'force 清理不得伪造持久化 processExitConfirmed=true');
        assert.ok((cleaned.version ?? 0) > (recovered.version ?? 0), '任务版本号必须单调递增');
        assert.equal(await pathExists(ws.worktreePath), false);
        assert.doesNotMatch(gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']), /legacy1/);
    }
    finally {
        await fx.cleanup();
    }
});

test('强制清理失败不持久化 processExitConfirmed=true：后续普通 /cleanup 重新走 PID 探测并返回 409', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const ws = await createTaskWorktree(fx.repoDir, 'forcefail1', 'main', []);
        assert.equal(await pathExists(ws.worktreePath), true);

        const seedStore = new TaskStore();
        const now = new Date().toISOString();
        await seedStore.create({
            id: 'forcefail1',
            repoHash: fx.hash,
            kind: 'code-change',
            title: 'Force Cleanup Failure Safety',
            instruction: '测试强制清理失败后的安全边界',
            sourceRef: 'main',
            taskBranch: 'bl/task-forcefail1-test',
            worktreePath: ws.worktreePath,
            context: {},
            mode: 'direct',
            agent: 'codex',
            status: 'interrupted',
            codexPid: 43210,
            processExitConfirmed: false,
            createdAt: now,
            updatedAt: now
        });

        let shouldFailRemove = true;
        let probeResult: ProcessProbeState = 'alive';
        let probeCalls = 0;

        const { app, store } = createApp({
            serverPort: 4950,
            taskProbeProcessFn: async () => {
                probeCalls++;
                return probeResult;
            },
            taskRemoveWorktreeFn: async (repo, wtPath) => {
                if (shouldFailRemove) {
                    throw new Error('模拟目录被占用（EBUSY）');
                }
                await removeTaskWorktree(repo, wtPath);
            }
        });
        await store.select(fx.repoDir);

        // 1. 强制清理过程中删除失败 → 返回 500，但磁盘上 processExitConfirmed 必须仍为 false
        const failForceRes = await app.request('/api/tasks/forcefail1/cleanup?force=1', { method: 'POST' });
        assert.equal(failForceRes.status, 500);
        assert.equal(probeCalls, 0, 'force=1 仅对本次请求跳过探测');

        const afterFail = await (await app.request('/api/tasks/forcefail1')).json() as AgentTask;
        assert.equal(afterFail.processExitConfirmed, false, '强制清理失败后绝不能持久化 processExitConfirmed=true');
        assert.equal(afterFail.worktreePath, ws.worktreePath);
        assert.match(afterFail.cleanupError || '', /EBUSY/);

        // 2. 随后普通 /cleanup 必须重新走 PID 探测，探测为 alive 时返回 409 且不删除目录
        shouldFailRemove = false;
        const normalRes = await app.request('/api/tasks/forcefail1/cleanup', { method: 'POST' });
        assert.equal(normalRes.status, 409);
        assert.equal(probeCalls, 1, '普通 /cleanup 必须重新探测 PID');
        assert.equal(await pathExists(ws.worktreePath), true);

        // 3. 只有当 PID 探测真实确认进程已退出（exited）时，才持久化 processExitConfirmed=true 并清理
        probeResult = 'exited';
        const okRes = await app.request('/api/tasks/forcefail1/cleanup', { method: 'POST' });
        assert.equal(okRes.status, 200);
        assert.equal(probeCalls, 2);
        const doneTask = await okRes.json() as AgentTask;
        assert.equal(doneTask.processExitConfirmed, true);
        assert.equal(doneTask.worktreePath, null);
        assert.equal(doneTask.cleanupError, null);
        assert.equal(await pathExists(ws.worktreePath), false);
    }
    finally {
        await fx.cleanup();
    }
});

test('AgentTask.version 与 AgentEventBrief.seq 单调递增（含 SSE 与持久化一致、兼容旧数据）', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const jsonlFile = path.join(fx.root, 'seq.jsonl');
        await writeFile(jsonlFile, [
            { method: 'item/completed', params: { item: { type: 'reasoning', summary: ['步骤一'] } } },
            { method: 'item/completed', params: { item: { type: 'agent_message', text: '步骤二' } } }
        ].map(line => JSON.stringify(line)).join('\n'));
        process.env.FAKE_CODEX_JSONL_FILE = jsonlFile;

        const { app, store, bus, taskRunner } = createApp({ serverPort: 4950 });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const taskUpdateVersions: number[] = [];
        const sseEventSeqs: number[] = [];
        const unsub = bus.subscribe(ev => {
            if (ev.type === 'task:update') {
                const t = ev.data as AgentTask;
                if (typeof t.version === 'number') taskUpdateVersions.push(t.version);
            }
            if (ev.type === 'task:log') {
                const payload = ev.data as { taskId: string; event: AgentEventBrief };
                if (typeof payload.event.seq === 'number') sseEventSeqs.push(payload.event.seq);
            }
        });

        try {
            const createRes = await app.request('/api/tasks', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    kind: 'review',
                    title: 'Seq & Version Check',
                    instruction: '检查版本号与事件序号',
                    sourceRef: 'main'
                })
            });
            assert.equal(createRes.status, 201);
            const created = await createRes.json() as AgentTask;
            assert.equal(created.version, 1);

            await taskRunner.waitForIdle();

            // 1. 每次 task:update 的 version 严格单调递增
            assert.ok(taskUpdateVersions.length >= 3, `应至少收到 3 次 task:update，实际 ${taskUpdateVersions.length}`);
            for (let i = 1; i < taskUpdateVersions.length; i++) {
                assert.ok(
                    taskUpdateVersions[i] > taskUpdateVersions[i - 1],
                    `version 必须严格递增：${taskUpdateVersions.join(', ')}`
                );
            }

            // 2. SSE task:log 的 seq 与 /events 返回的持久化历史完全一致且从 1 严格递增
            const history = await (await app.request(`/api/tasks/${created.id}/events`)).json() as AgentEventBrief[];
            assert.ok(history.length >= 3);
            assert.deepEqual(
                history.map(e => e.seq),
                history.map((_, idx) => idx + 1)
            );
            assert.deepEqual(sseEventSeqs, history.map(e => e.seq));

            // 3. 兼容旧版无 version/seq 磁盘文件
            const legacyStore = new TaskStore();
            const legacyDir = legacyStore.taskDir(fx.hash, 'oldver1');
            await mkdir(legacyDir, { recursive: true });
            await writeFile(path.join(legacyDir, 'task.json'), JSON.stringify({
                id: 'oldver1',
                repoHash: fx.hash,
                kind: 'review',
                title: 'Legacy No Version',
                instruction: '旧数据',
                sourceRef: 'main',
                taskBranch: '',
                worktreePath: null,
                context: {},
                mode: 'direct',
                agent: 'codex',
                status: 'done',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            }));
            await writeFile(path.join(legacyDir, 'events.jsonl'), `${JSON.stringify({
                ts: new Date().toISOString(),
                brief: { ts: new Date().toISOString(), kind: 'status', text: '旧事件' },
                raw: '{}'
            })}\n`);

            const legacyTask = await legacyStore.get(fx.hash, 'oldver1');
            assert.equal(legacyTask?.version, 0);
            const bumped = await legacyStore.update(fx.hash, 'oldver1', { notes: '已升级' });
            assert.equal(bumped.version, 1);

            const legacyEvents = await legacyStore.readEvents(fx.hash, 'oldver1');
            assert.equal(legacyEvents[0]?.seq, 1);
            const appended = await legacyStore.appendEvent(fx.hash, 'oldver1', '{}', {
                ts: new Date().toISOString(),
                kind: 'message',
                text: '新事件'
            });
            assert.equal(appended.seq, 2);
        }
        finally {
            unsub();
        }
    }
    finally {
        await fx.cleanup();
    }
});
