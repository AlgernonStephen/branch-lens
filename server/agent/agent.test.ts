import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, chmod, access, rm, realpath } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { PNG } from 'pngjs';
import { createApp } from '../app.js';
import { repoHash } from '../git/tree.js';
import { TaskStore } from './taskStore.js';
import type { TaskRunner } from './taskRunner.js';
import type { BusEvent } from '../events/bus.js';
import type { AgentEventBrief, AgentStatusResponse, AgentTask } from '../types.js';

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
    'FAKE_CODEX_PID_FILE'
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

test('GET /api/agent/status、agent.codexModel 配置与 cleanup/plan-first 返回 501', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const { app, store } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        // 1. 检测 fake-codex 版本与默认模型 gpt-6.1-terra
        const statusRes = await app.request('/api/agent/status');
        assert.equal(statusRes.status, 200);
        const status = await statusRes.json() as AgentStatusResponse;
        assert.equal(status.codex.installed, true);
        assert.equal(status.codex.version, 'codex-cli 0.165.0-fake');
        assert.equal(status.codex.model, 'gpt-6.1-terra');

        // 2. 通过 PUT /api/config 修改 agent.codexModel，并拒绝非法模型名
        const putOk = await app.request('/api/config', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ agent: { codexModel: 'gpt-6.1-custom' } })
        });
        assert.equal(putOk.status, 200);
        const statusAfter = await (await app.request('/api/agent/status')).json() as AgentStatusResponse;
        assert.equal(statusAfter.codex.model, 'gpt-6.1-custom');

        const putBad = await app.request('/api/config', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ agent: { codexModel: '--bad-flag' } })
        });
        assert.equal(putBad.status, 400);

        // 3. kind='cleanup'（即便传 direct）与 mode='plan-first' 均返回 501“即将支持”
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
        assert.equal(cleanupRes.status, 501);
        assert.match((await cleanupRes.json() as { error: string }).error, /即将支持/);

        const planFirstRes = await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'visual-fix',
                instruction: '修复按钮间距',
                sourceRef: 'main',
                mode: 'plan-first'
            })
        });
        assert.equal(planFirstRes.status, 501);
        assert.match((await planFirstRes.json() as { error: string }).error, /即将支持/);
    }
    finally {
        await fx.cleanup();
    }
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

        // 准备 JSONL 回放文件：包含启动期 item.type=error 警告、未知事件、常见事件与 session_id
        const jsonlFile = path.join(fx.root, 'success.jsonl');
        await writeFile(jsonlFile, [
            JSON.stringify({ type: 'thread.started', thread_id: 'thr_demo_001' }),
            JSON.stringify({ type: 'item.completed', item: { type: 'error', message: 'under-development features enabled; model metadata not found' } }),
            JSON.stringify({ type: 'turn.started' }),
            JSON.stringify({ type: 'item.completed', item: { type: 'reasoning', text: '正在定位 App.tsx' } }),
            JSON.stringify({ type: 'item.completed', item: { type: 'file_change', changes: [{ kind: 'update', path: 'src/App.tsx' }] } }),
            JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'npm run typecheck', exit_code: 0 } }),
            JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '已完成修改并通过类型检查' } }),
            JSON.stringify({ type: 'vendor.custom.heartbeat', ok: true }),
            JSON.stringify({ type: 'turn.completed' })
        ].join('\n'));

        const callLogFile = path.join(fx.root, 'codex-calls.jsonl');
        process.env.FAKE_CODEX_LOG_FILE = callLogFile;
        process.env.FAKE_CODEX_JSONL_FILE = jsonlFile;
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

        const { app, store, bus, taskRunner, taskStore } = createApp({ serverPort: 4950 });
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

            // 验证 fake-codex 收到的参数符合安全规范（-s workspace-write、-m gpt-6.1-terra、附图、无 bypass 标志）
            const callRecord = JSON.parse((await readFile(callLogFile, 'utf8')).trim()) as {
                argv: string[];
                model: string;
                sandbox: string;
                images: string[];
            };
            assert.equal(callRecord.sandbox, 'workspace-write');
            assert.equal(callRecord.model, 'gpt-6.1-terra');
            assert.equal(callRecord.images.length, 2);
            assert.ok(!callRecord.argv.includes('--dangerously-bypass-approvals-and-sandbox'));

            // 验证历史事件接口与 SSE 事件推送（未知事件映射为 status）
            const eventsRes = await app.request(`/api/tasks/${created.id}/events`);
            assert.equal(eventsRes.status, 200);
            const history = await eventsRes.json() as AgentEventBrief[];
            assert.ok(history.some(e => e.kind === 'thinking'));
            assert.ok(history.some(e => e.kind === 'command'));
            assert.ok(history.some(e => e.kind === 'file_change'));
            assert.ok(history.some(e => e.kind === 'message'));
            assert.ok(history.some(e => e.kind === 'status' && e.text.includes('vendor.custom.heartbeat')));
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

test('无代码改动：不建分支，状态记为 done 并附“未产生代码改动”说明', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const jsonlFile = path.join(fx.root, 'noop.jsonl');
        await writeFile(jsonlFile, [
            JSON.stringify({ type: 'turn.started' }),
            JSON.stringify({ type: 'turn.completed' })
        ].join('\n'));
        process.env.FAKE_CODEX_JSONL_FILE = jsonlFile;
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
                sourceRef: 'main'
            })
        })).json() as AgentTask;

        await taskRunner.waitForIdle();

        const task = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(task.status, 'done');
        assert.equal(task.taskBranch, '');
        assert.equal(task.worktreePath, null);
        assert.match(task.resultSummary || '', /未产生代码改动/);

        const branches = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.deepEqual(branches, ['main']);
    }
    finally {
        await fx.cleanup();
    }
});

test('失败退出码与 turn.failed / 顶层 error：清晰提取失败原因，不建分支并清理 worktree', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const { app, store, taskRunner } = createApp({ serverPort: 4950 });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        // 1. 非零退出码 + 顶层 error 事件
        const errJsonl = path.join(fx.root, 'err.jsonl');
        await writeFile(errJsonl, [
            JSON.stringify({ type: 'error', message: 'ChatGPT 账号不支持当前模型' })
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

        // 2. 退出码为 0 但出现 turn.failed → 仍必须判定为 failed 并提取 message
        const turnFailJsonl = path.join(fx.root, 'turn-fail.jsonl');
        await writeFile(turnFailJsonl, [
            JSON.stringify({ type: 'turn.started' }),
            JSON.stringify({ type: 'turn.failed', error: { message: '模型不受支持：请切换至 gpt-6.1-terra' } })
        ].join('\n'));
        process.env.FAKE_CODEX_JSONL_FILE = turnFailJsonl;
        process.env.FAKE_CODEX_EXIT_CODE = '0';

        const t2 = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                instruction: '测试 turn.failed',
                sourceRef: 'main'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        const r2 = await (await app.request(`/api/tasks/${t2.id}`)).json() as AgentTask;
        assert.equal(r2.status, 'failed');
        assert.match(r2.error || '', /模型不受支持/);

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
        const jsonlFile = path.join(fx.root, 'slow.jsonl');
        await writeFile(jsonlFile, JSON.stringify({ type: 'turn.started' }) + '\n');
        process.env.FAKE_CODEX_JSONL_FILE = jsonlFile;
        process.env.FAKE_CODEX_PID_FILE = pidFile;
        process.env.FAKE_CODEX_HOLD_MS = '15000';
        process.env.FAKE_CODEX_IGNORE_SIGINT = '1';

        const { app, store, taskRunner } = createApp({
            serverPort: 4950,
            taskCancelGraceMs: 200
        });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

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

        // 等 fake-codex 真正启动并写出 PID
        let codexPid = 0;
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
        assert.ok(codexPid > 0, '应捕获 fake-codex PID');
        trackedPids.add(codexPid);
        assert.equal(isPidAlive(codexPid), true);

        const cancelRes = await app.request(`/api/tasks/${created.id}/cancel`, { method: 'POST' });
        assert.equal(cancelRes.status, 200);
        const cancelled = await cancelRes.json() as AgentTask;
        assert.equal(cancelled.status, 'cancelled');
        assert.equal(cancelled.worktreePath, null);
        assert.equal(isPidAlive(codexPid), false, '取消后 fake-codex 进程树必须已退出');

        await taskRunner.waitForIdle();
        const wtPath = path.join(fx.tempHome, 'projects', fx.hash, 'task-worktrees', created.id);
        assert.equal(await pathExists(wtPath), false);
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
        await seedStore.create(makeTask('done1', 'done'));

        const { app, store } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        // 无需手动调用 recoverInterrupted：服务重启创建新实例后，首次访问任务列表即已完成中断恢复
        const list = await (await app.request('/api/tasks')).json() as AgentTask[];
        const byId = new Map(list.map(t => [t.id, t]));
        assert.equal(byId.get('run1')?.status, 'interrupted');
        assert.match(byId.get('run1')?.error || '', /重启|中断/);
        assert.equal(byId.get('plan1')?.status, 'interrupted');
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
        const jsonlFile = path.join(fx.root, 'ok.jsonl');
        await writeFile(jsonlFile, JSON.stringify({ type: 'turn.completed' }) + '\n');

        process.env.FAKE_CODEX_CONCURRENCY_LOG = concurrencyLog;
        process.env.FAKE_CODEX_WAIT_FILE = gateFile;
        process.env.FAKE_CODEX_JSONL_FILE = jsonlFile;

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

test('review 任务使用只读沙箱（-s read-only）、不建分支并清理临时 worktree', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupAgentFixture();
    try {
        const callLogFile = path.join(fx.root, 'review-calls.jsonl');
        const jsonlFile = path.join(fx.root, 'review.jsonl');
        await writeFile(jsonlFile, JSON.stringify({ type: 'turn.completed' }) + '\n');
        process.env.FAKE_CODEX_LOG_FILE = callLogFile;
        process.env.FAKE_CODEX_JSONL_FILE = jsonlFile;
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

        const callRecord = JSON.parse((await readFile(callLogFile, 'utf8')).trim()) as { sandbox: string };
        assert.equal(callRecord.sandbox, 'read-only');

        const wtPath = path.join(fx.tempHome, 'projects', fx.hash, 'task-worktrees', created.id);
        assert.equal(await pathExists(wtPath), false);
    }
    finally {
        await fx.cleanup();
    }
});
