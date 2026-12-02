import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import zlib from 'node:zlib';
import { mkdtemp, mkdir, writeFile, readFile, chmod, access, rm, realpath } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import { chromium, type Browser } from 'playwright-core';
import { annotate } from '../ai/annotate.js';
import { closeBrowser } from '../ai/capture.js';
import { ConfigStore } from '../store/configStore.js';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import type { InstancePool } from '../runner/pool.js';
import { conversationFile, conversationLines } from './conversationFiles.js';
import { resolveBranchReport } from '../store/branchReportStore.js';
import { readCodexTraffic } from '../../test/fixtures/codexTraffic.js';
import { createApp } from '../app.js';
import { repoHash } from '../git/tree.js';
import { TaskStore } from './taskStore.js';
import { assertValidTaskTransition, InvalidTaskTransitionError } from './stateMachine.js';
import { removeTaskWorktree } from './taskWorkspace.js';
import { PIXELMATCH_DIFF_COLOR, evaluateVerificationFromDiffPng, verifyTask } from './verify.js';
import type { TaskRunner } from './taskRunner.js';
import {
    normalizeVerification,
    type AcceptTaskResult,
    type AgentEventBrief,
    type AgentTask,
    type AnnotatedRegion,
    type AnnotationResult,
    type RepoTreeResponse
} from '../types.js';

const TEST_TIMEOUT_MS = 30000;
const FAKE_CODEX_SCRIPT = path.resolve(process.cwd(), 'test/fixtures/fake-codex.mjs');
const activeRunners = new Set<TaskRunner>();

afterEach(async () => {
    for (const runner of [...activeRunners]) {
        await runner.cancelAll().catch(() => {});
        activeRunners.delete(runner);
    }
});

function deferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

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

const FAKE_ENV_KEYS = [
    'FAKE_CODEX_VERSION',
    'FAKE_CODEX_LOG_FILE',
    'FAKE_CODEX_JSONL_FILE',
    'FAKE_CODEX_SCRIPT_FILE',
    'FAKE_CODEX_EDIT_FILE',
    'FAKE_CODEX_EDIT_CONTENT',
    'FAKE_CODEX_RESULT_JSON',
    'FAKE_CODEX_EXIT_CODE',
    'FAKE_CODEX_HOLD_MS'
] as const;

async function setupM2Fixture() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-m2-'));
    const previousHome = process.env.BRANCH_LENS_HOME;
    const previousPath = process.env.PATH || '';
    const savedEnv: Record<string, string | undefined> = {};
    for (const key of FAKE_ENV_KEYS) {
        savedEnv[key] = process.env[key];
        delete process.env[key];
    }

    const tempHome = path.join(root, 'home');
    process.env.BRANCH_LENS_HOME = tempHome;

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
    gitSync(repoDir, ['config', 'user.email', 'm2@example.com']);
    gitSync(repoDir, ['config', 'user.name', 'M2 Test']);
    await writeFile(path.join(repoDir, 'package.json'), JSON.stringify({
        name: 'm2-demo',
        scripts: { typecheck: 'node -e "process.exit(0)"' }
    }, null, 2));
    await writeFile(path.join(repoDir, 'src', 'App.tsx'), 'export const App = () => <h1>初始标题</h1>;\n');
    await writeFile(path.join(repoDir, '.env.local'), 'VITE_FLAG=1\n');
    gitSync(repoDir, ['add', 'package.json', 'src/App.tsx']);
    gitSync(repoDir, ['commit', '-m', '初始提交']);

    // 准备一个非当前检出的特性分支 feat/source，便于测试采纳（squash）直接更新源分支
    gitSync(repoDir, ['checkout', '-b', 'feat/source']);
    await writeFile(path.join(repoDir, 'src', 'Banner.tsx'), 'export const Banner = () => <div>横幅</div>;\n');
    gitSync(repoDir, ['add', 'src/Banner.tsx']);
    gitSync(repoDir, ['commit', '-m', '新增横幅组件']);
    gitSync(repoDir, ['checkout', 'main']);

    const realRepo = await realpath(repoDir);
    const hash = repoHash(realRepo);

    const cleanup = async () => {
        process.env.PATH = previousPath;
        if (previousHome === undefined)
            delete process.env.BRANCH_LENS_HOME;
        else
            process.env.BRANCH_LENS_HOME = previousHome;
        for (const key of FAKE_ENV_KEYS) {
            if (savedEnv[key] === undefined)
                delete process.env[key];
            else
                process.env[key] = savedEnv[key];
        }
        await rm(root, { recursive: true, force: true });
    };

    return { root, tempHome, repoDir: realRepo, hash, cleanup };
}

function makeSampleRegion(id: number, x: number, y: number, w: number, h: number, diffRatio = 0.02): AnnotatedRegion {
    return {
        id,
        box: { x, y, width: w, height: h },
        normBox: { x: x / 1000, y: y / 1000, width: w / 1000, height: h / 1000 },
        diffPixels: Math.round(w * h * 0.5),
        diffRatio,
        category: '样式调整',
        title: `区域 ${id}`,
        description: `差异区域 ${id}`,
        relatedFiles: ['src/App.tsx'],
        domHints: []
    };
}

test('本地批注生成中文摘要，视觉验收从内存比较主路由和三个关联路由', async t => {
    const f = await reportFixture(t);
    await f.run('switch', '-qc', 'feature');
    await f.write('src/page.tsx', 'export const Page = () => <h1>新版</h1>;');
    await f.commit('新版页面');
    testEnv(t, 'BRANCH_LENS_CHROME_PATH', process.execPath);
    const store = new ConfigStore();
    await store.select(f.repo);
    await store.update({ ai: { provider: 'openai', apiKey: 'test-key', model: 'test-model' } });
    const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('不应发起 AI 请求'); });
    const before = new PNG({ width: 128, height: 112 });
    before.data.fill(255);
    const after = PNG.sync.read(PNG.sync.write(before));
    for (let y = 20; y < 36; y++) {
        for (let x = 24; x < 40; x++) after.data.fill(0, (y * 128 + x) * 4, (y * 128 + x) * 4 + 3);
    }
    const images = [PNG.sync.write(before), PNG.sync.write(after)];
    await closeBrowser();
    t.after(closeBrowser);
    t.mock.method(chromium, 'launch', async () => ({
        isConnected: () => true, once() {}, async close() {},
        async newContext() {
            let target = false;
            return {
                async close() {}, async newPage() {
                    return {
                        async goto(url: string) { target = new URL(url).port === '14962'; },
                        async waitForLoadState() {}, async waitForTimeout() {}, async evaluate() { return []; },
                        async screenshot() { return images[Number(target)]; }
                    };
                }
            };
        }
    }) as unknown as Browser);
    const pool = { async start(_repo: string, ref: string) {
        return { status: 'ready', previewUrl: ref === 'main' ? 'http://127.0.0.1:14961' : 'http://127.0.0.1:14962' };
    } } as unknown as InstancePool;
    const result = await annotate(f.repo, pool, store, { baseRef: 'main', targetRef: 'feature', skipAi: true }, () => {});
    assert.equal(result.aiPowered, false);
    assert.equal(result.aiFallbackReason, undefined);
    assert.match(result.summary, /^共 1 处变化：/);
    assert.equal(result.regions[0].category, '样式调整');
    assert.deepEqual(result.regions[0].relatedFiles, ['src/page.tsx']);
    assert.deepEqual(result.highlights, [result.regions[0].title]);
    const persisted = JSON.parse(await readFile(path.join(f.home, 'cache', repoHash(f.repo), result.cacheKey, 'result.json'), 'utf8'));
    assert.equal(Object.hasOwn(persisted, 'aiFallbackReason'), false);

    const diffReads = t.mock.method(fs, 'readFile');
    const task = { sourceRef: 'main', taskBranch: 'feature', context: {
        route: '/', viewport: { width: 128, height: 112 }, regions: [makeSampleRegion(1, 24, 20, 16, 16)]
    } } as AgentTask;
    const routes: string[] = [];
    const verified = await verifyTask(f.repo, task, {
        pool, store,
        annotateFn: (...args) => {
            assert.equal(args[3].skipAi, true);
            assert.equal(typeof args[3].onDiffComputed, 'function');
            routes.push(args[3].route!);
            return annotate(...args);
        },
        discoverRoutesFn: async () => ({ recommendedRoute: '/', targets: ['/a', '/b', '/c', '/d'].map(route => ({
            route, label: route, reason: '受影响页面', noLogin: true, changedFiles: [], score: 2
        })) })
    });
    assert.deepEqual(routes, ['/', '/a', '/b', '/c']);
    assert.deepEqual(verified.hitRegions, [1]);
    assert.equal(verified.otherRouteEffects?.length, 3);
    assert.ok(!diffReads.mock.calls.some(call => String(call.arguments[0]).endsWith('diff.png')));
    assert.equal(network.mock.callCount(), 0);
});

test('压缩对话以异步 Zstd 解压并正确读取跨帧 UTF-8 行', { skip: typeof zlib.zstdCompressSync !== 'function' }, async t => {
    const f = await reportFixture(t);
    const file = path.join(f.dir, 'session.jsonl.zst');
    const text = Buffer.from('第一行\n跨帧中文\n未结束行');
    await writeFile(file, Buffer.concat([zlib.zstdCompressSync(text.subarray(0, 12)), zlib.zstdCompressSync(text.subarray(12))]));
    const asyncDecompress = t.mock.method(zlib, 'zstdDecompress');
    const syncDecompress = t.mock.method(zlib, 'zstdDecompressSync', () => assert.fail('不能在主线程同步解压'));
    syncBuiltinESMExports();
    t.after(() => { asyncDecompress.mock.restore(); syncDecompress.mock.restore(); syncBuiltinESMExports(); });
    const info = (await conversationFile(file))!;
    const lines = [];
    for await (const line of conversationLines(info, { input: 4096, output: 4096, line: 4096 }, true)) lines.push(line);
    assert.deepEqual(lines, [
        { text: '第一行', terminated: true }, { text: '跨帧中文', terminated: true }, { text: '未结束行', terminated: false }
    ]);
    assert.equal(asyncDecompress.mock.callCount(), 2);
});

function makeSyntheticDiffPng(
    width: number,
    height: number,
    changedRects: Array<{ x: number; y: number; width: number; height: number }>
): Buffer {
    const png = new PNG({ width, height });
    png.data.fill(0);
    for (const rect of changedRects) {
        const x0 = Math.max(0, rect.x);
        const y0 = Math.max(0, rect.y);
        const x1 = Math.min(width, rect.x + rect.width);
        const y1 = Math.min(height, rect.y + rect.height);
        for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
                const offset = (y * width + x) * 4;
                png.data[offset] = PIXELMATCH_DIFF_COLOR.r;
                png.data[offset + 1] = PIXELMATCH_DIFF_COLOR.g;
                png.data[offset + 2] = PIXELMATCH_DIFF_COLOR.b;
                png.data[offset + 3] = PIXELMATCH_DIFF_COLOR.a;
            }
        }
    }
    return PNG.sync.write(png);
}

function makeMockAnnotation(
    baseRef: string,
    targetRef: string,
    regions: AnnotatedRegion[],
    cacheKey = '1234567890abcdef',
    route = '/',
    width = 1280,
    height = 800,
    hash = '000000000000'
): AnnotationResult {
    return {
        cacheKey,
        cached: false,
        aiPowered: false,
        baseRef,
        baseSha: 'aaaaaaa',
        targetRef,
        targetSha: 'bbbbbbb',
        route,
        viewport: { width, height },
        imageSize: { width, height },
        baseImageUrl: `/api/assets/cache/${hash}/${cacheKey}/base.png`,
        targetImageUrl: `/api/assets/cache/${hash}/${cacheKey}/target.png`,
        diffImageUrl: `/api/assets/cache/${hash}/${cacheKey}/diff.png`,
        annotatedImageUrl: `/api/assets/cache/${hash}/${cacheKey}/annotated.png`,
        totalDiffRatio: regions.reduce((s, r) => s + r.diffRatio, 0),
        summary: `共 ${regions.length} 处变化`,
        highlights: [],
        regions,
        changedFiles: [],
        createdAt: new Date().toISOString()
    };
}

test('M2 状态机非法迁移拦截 + BACKLOG B2（review 任务清理期间取消必须变为 cancelled 而非 done）', { timeout: TEST_TIMEOUT_MS }, async () => {
    // 1. 显式状态迁移表断言
    assert.throws(() => assertValidTaskTransition('t1', 'committing', 'cancelled'), InvalidTaskTransitionError);
    assert.throws(() => assertValidTaskTransition('t1', 'cancelled', 'done'), InvalidTaskTransitionError);
    assert.throws(() => assertValidTaskTransition('t1', 'done', 'planning'), InvalidTaskTransitionError);
    assert.throws(() => assertValidTaskTransition('t1', 'accepted', 'rejected'), InvalidTaskTransitionError);

    // 2. BACKLOG B2：review 任务执行完成后进入清理 worktree 期间收到 cancel → 终态必须为 cancelled
    const fx = await setupM2Fixture();
    try {
        const scriptFile = path.join(fx.root, 'review-script.json');
        await writeFile(scriptFile, JSON.stringify([
            {
                resultJson: {
                    summary: '只读审查完成',
                    changedFiles: [],
                    deviations: [],
                    checks: [],
                    needsHuman: null,
                    notes: null
                }
            }
        ]));
        process.env.FAKE_CODEX_SCRIPT_FILE = scriptFile;

        const enteredCleanup = deferred<void>();
        const releaseCleanup = deferred<void>();
        const { app, store, taskRunner } = createApp({
            serverPort: 4950,
            taskRemoveWorktreeFn: async (repo, wtPath) => {
                enteredCleanup.resolve();
                await releaseCleanup.promise;
                await removeTaskWorktree(repo, wtPath);
            }
        });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const created = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'review',
                title: 'Review Cancel Race',
                instruction: '检查页面可访问性',
                sourceRef: 'main'
            })
        })).json() as AgentTask;

        // 等 review 任务完成 Codex 执行并进入 tryRemoveWorktree 清理阶段
        await enteredCleanup.promise;
        // 在清理阻塞期间发起取消，随后放行清理
        const cancelPromise = app.request(`/api/tasks/${created.id}/cancel`, { method: 'POST' });
        await new Promise(r => setTimeout(r, 30));
        releaseCleanup.resolve();

        const cancelRes = await cancelPromise;
        assert.equal(cancelRes.status, 200);
        const finalTask = await cancelRes.json() as AgentTask;
        assert.equal(finalTask.status, 'cancelled', 'review 任务在清理期间取消后必须为 cancelled，绝不能变为 done');

        await taskRunner.waitForIdle();
        const persisted = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(persisted.status, 'cancelled');
    }
    finally {
        await fx.cleanup();
    }
});

test('M2 完整闭环：plan-first 方案 → 确认 → thread/resume 执行 → 跳过纯代码验收 → squash 采纳并清理', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupM2Fixture();
    try {
        const callLog = path.join(fx.root, 'calls.jsonl');
        const scriptFile = path.join(fx.root, 'plan-exec.json');
        await writeFile(scriptFile, JSON.stringify([
            // 第 1 次：方案阶段（read-only）
            {
                threadId: 'thr_plan_001',
                jsonl: [{ method: 'item/completed', params: { item: { type: 'reasoning', summary: ['分析 Banner.tsx'] } } }],
                resultJson: {
                    summary: '修改 Banner 组件文案',
                    steps: [{ regionId: null, action: '更新文案', detail: '将横幅文字改为新版欢迎语' }],
                    files: [{ path: 'src/Banner.tsx', change: 'modify' }],
                    risks: ['无明显副作用'],
                    questions: [],
                    confidence: 'high'
                }
            },
            // 第 2 次：执行阶段（resume）
            {
                jsonl: [{ method: 'item/completed', params: { item: { type: 'fileChange', changes: [{ path: 'src/Banner.tsx' }] } } }],
                editFile: 'src/Banner.tsx',
                editContent: 'export const Banner = () => <div>新版横幅</div>;\n',
                resultJson: {
                    summary: '已按方案更新 Banner 文案',
                    changedFiles: ['src/Banner.tsx'],
                    deviations: [],
                    checks: [{ command: 'npm run typecheck', passed: true, output: null }],
                    needsHuman: null,
                    notes: null
                }
            }
        ]));
        process.env.FAKE_CODEX_LOG_FILE = callLog;
        process.env.FAKE_CODEX_SCRIPT_FILE = scriptFile;

        const { app, store, taskRunner } = createApp({ serverPort: 4950 });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        await store.update({ agent: { codexReasoningEffort: 'max' } });
        const oldSourceSha = gitSync(fx.repoDir, ['rev-parse', 'refs/heads/feat/source']);

        // 1. 创建 plan-first 任务
        const createRes = await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Update Banner Copy',
                instruction: '把横幅文案改为新版横幅',
                sourceRef: 'feat/source',
                mode: 'plan-first'
            })
        });
        assert.equal(createRes.status, 201);
        const created = await createRes.json() as AgentTask;
        await taskRunner.waitForIdle();

        // 2. 方案阶段完成进入 awaiting
        const awaitingTask = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(awaitingTask.status, 'awaiting');
        assert.equal(awaitingTask.codexSessionId, 'thr_plan_001');
        assert.match(awaitingTask.plan || '', /修改 Banner 组件文案/);
        assert.equal(awaitingTask.planStructured?.confidence, 'high');
        assert.ok(awaitingTask.worktreePath && await pathExists(awaitingTask.worktreePath));

        // 3. 确认方案并执行
        const approveRes = await app.request(`/api/tasks/${created.id}/approve`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({})
        });
        assert.equal(approveRes.status, 200);
        await taskRunner.waitForIdle();

        const doneTask = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(doneTask.status, 'done');
        assert.ok(doneTask.taskBranch.startsWith('bl/task-'));
        const report = await resolveBranchReport(fx.repoDir, doneTask.taskBranch);
        assert.deepEqual([report?.source, report?.agentName, report?.baseRef, report?.baseSha, report?.headSha, report?.stale],
            ['task', 'Codex CLI (BranchLens)', doneTask.sourceRef, oldSourceSha, doneTask.taskBranchSha, false]);
        assert.match(report!.markdown, /新版欢迎语/);
        assert.match(report!.markdown, /src\/Banner.tsx/);
        const doneVer = normalizeVerification(doneTask.verification);
        assert.equal(doneVer?.skipped, true, '纯代码任务未关联批注区域应跳过视觉验收');
        assert.match(doneVer?.reason || '', /纯代码任务|跳过/);

        const traffic = await readCodexTraffic(callLog);
        const [start] = traffic.filter(m => m.method === 'thread/start');
        const [resume] = traffic.filter(m => m.method === 'thread/resume');
        const turns = traffic.filter(m => m.method === 'turn/start');
        assert.equal(turns.length, 2);
        assert.equal(start.params.cwd, fx.repoDir);
        assert.equal(start.params.sandbox, 'read-only');
        assert.equal(start.params.config.model_reasoning_effort, 'max');
        assert.equal(turns[0].params.cwd, awaitingTask.worktreePath);
        assert.deepEqual(turns[0].params.sandboxPolicy, { type: 'readOnly', networkAccess: false });
        assert.deepEqual(turns[0].params.outputSchema, JSON.parse(await readFile('server/agent/prompts/plan.schema.json', 'utf8')));
        assert.deepEqual(resume.params, {
            threadId: awaitingTask.codexSessionId, cwd: doneTask.worktreePath, sandbox: 'workspace-write',
            model: 'gpt-6.2-astra', approvalPolicy: 'never'
        });
        assert.equal(await realpath(resume.cwd), fx.repoDir);
        assert.ok(turns.every(turn => turn.params.effort === 'max' && turn.params.threadId === awaitingTask.codexSessionId));
        assert.deepEqual(turns[1].params.sandboxPolicy, { type: 'workspaceWrite', writableRoots: [doneTask.worktreePath], networkAccess: false });

        // 4. 分支树关联：bl/task-* 的 parentBranch 强制为 feat/source 且带 taskId
        const treeRes = await app.request('/api/repo/tree');
        assert.equal(treeRes.status, 200);
        const tree = await treeRes.json() as RepoTreeResponse;
        const taskNode = tree.branches.find(b => b.ref === doneTask.taskBranch);
        assert.ok(taskNode, '任务分支应出现在分支树中');
        assert.equal(taskNode!.parentBranch, 'feat/source');
        assert.equal(taskNode!.taskId, created.id);

        // 5. 采纳（squash 合入 feat/source 并清理任务分支和 worktree）
        const acceptRes = await app.request(`/api/tasks/${created.id}/accept`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ strategy: 'squash' })
        });
        assert.equal(acceptRes.status, 200);
        const accepted = await acceptRes.json() as AcceptTaskResult;
        assert.equal(accepted.task.status, 'accepted');
        assert.equal(accepted.sourceRef, 'feat/source');
        assert.equal(accepted.deletedBranch, doneTask.taskBranch);
        assert.equal(accepted.task.worktreePath, null);

        // 源分支 feat/source 前移了一个 squash 提交，包含修改，任务分支与 worktree 均已清理干净
        const newSourceSha = gitSync(fx.repoDir, ['rev-parse', 'refs/heads/feat/source']);
        assert.notEqual(newSourceSha, oldSourceSha);
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/feat/source~1']), oldSourceSha);
        assert.equal(gitSync(fx.repoDir, ['show', 'feat/source:src/Banner.tsx']), 'export const Banner = () => <div>新版横幅</div>;');
        assert.match(gitSync(fx.repoDir, ['log', '-1', '--format=%B', 'feat/source']), /Update Banner Copy[\s\S]*已按方案更新 Banner 文案/);
        const allBranches = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.ok(!allBranches.includes(doneTask.taskBranch), '采纳后任务分支应被删除');
        assert.equal(await pathExists(doneTask.worktreePath!), false, '采纳后任务 worktree 应被删除');
    }
    finally {
        await fx.cleanup();
    }
});

test('M2 方案打回重写（reject-plan）+ 续接的对话不存在时自动退回新开会话并附带修改后方案', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupM2Fixture();
    try {
        const callLog = path.join(fx.root, 'reject-fallback.jsonl');
        const scriptFile = path.join(fx.root, 'reject-fallback-script.json');
        await writeFile(scriptFile, JSON.stringify([
            // 1. 初版方案
            {
                threadId: 'thr_v1',
                resultJson: {
                    summary: '初版方案：重做整个布局',
                    steps: [],
                    files: [{ path: 'src/App.tsx', change: 'modify' }],
                    risks: [],
                    questions: [],
                    confidence: 'medium'
                }
            },
            // 2. 打回后第二版方案
            {
                threadId: 'thr_v2',
                resultJson: {
                    summary: '第二版方案：仅微调标题文案',
                    steps: [{ regionId: null, action: '微调标题', detail: '保持结构不变' }],
                    files: [{ path: 'src/App.tsx', change: 'modify' }],
                    risks: [],
                    questions: [],
                    confidence: 'high'
                }
            },
            // 3. approve 后 resume 尝试失败（模拟持久化的会话无法找到）
            {
                resumeError: '找不到要续接的会话'
            },
            // 4. adapter 自动退回新开持久会话成功完成
            {
                threadId: 'thr_fresh_fallback',
                editFile: 'src/App.tsx',
                editContent: 'export const App = () => <h1>回退新会话修改成功</h1>;\n',
                resultJson: {
                    summary: '通过新会话按用户修改版方案完成',
                    changedFiles: ['src/App.tsx'],
                    deviations: [],
                    checks: [],
                    needsHuman: null,
                    notes: null
                }
            }
        ]));
        process.env.FAKE_CODEX_LOG_FILE = callLog;
        process.env.FAKE_CODEX_SCRIPT_FILE = scriptFile;

        const { app, store, taskRunner } = createApp({ serverPort: 4950 });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const created = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Refine Title',
                instruction: '调整首页标题',
                sourceRef: 'feat/source',
                mode: 'plan-first'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        // 打回初版方案
        const rejectRes = await app.request(`/api/tasks/${created.id}/reject-plan`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ feedback: '不要重做布局，只改标题文字即可' })
        });
        assert.equal(rejectRes.status, 200);
        await taskRunner.waitForIdle();

        const replanned = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(replanned.status, 'awaiting');
        assert.match(replanned.plan || '', /第二版方案：仅微调标题文案/);

        // 修改方案后确认执行 → 触发 resume 失败并自动退回新开会话
        const approveRes = await app.request(`/api/tasks/${created.id}/approve`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ editedPlan: '只把 h1 改为“回退新会话修改成功”' })
        });
        assert.equal(approveRes.status, 200);
        await taskRunner.waitForIdle();

        const finalTask = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(finalTask.status, 'done');
        assert.equal(finalTask.codexSessionId, 'thr_fresh_fallback');

        const traffic = await readCodexTraffic(callLog);
        const threads = traffic.filter(m => m.method === 'thread/start' || m.method === 'thread/resume');
        assert.deepEqual(threads.map(m => m.method), ['thread/start', 'thread/start', 'thread/resume', 'thread/start']);
        assert.equal(threads[3].params.cwd, fx.repoDir);
        assert.equal(threads[3].params.sandbox, 'workspace-write');
        const turns = traffic.filter(m => m.method === 'turn/start');
        assert.equal(turns.length, 3);
        assert.match(turns[1].params.input[0].text, /不要重做布局，只改标题文字即可/);
        assert.match(turns[2].params.input[0].text, /只把 h1 改为“回退新会话修改成功”/);
        assert.equal(turns[2].params.threadId, finalTask.codexSessionId);
        assert.equal(turns[2].params.cwd, finalTask.worktreePath);
        assert.throws(() => process.kill(threads[2].pid, 0), { code: 'ESRCH' });
    }
    finally {
        await fx.cleanup();
    }
});

test('M2 方案阶段只读约束违规检测：修改 worktree 文件即判为 failed 并丢弃改动', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupM2Fixture();
    try {
        const scriptFile = path.join(fx.root, 'ro-violation.json');
        await writeFile(scriptFile, JSON.stringify([
            {
                // 模拟 Codex 在 plan 只读阶段违规写入文件
                editFile: 'src/App.tsx',
                editContent: 'export const App = () => <h1>违规改动</h1>;\n',
                resultJson: {
                    summary: '试图夹带修改',
                    steps: [],
                    files: [],
                    risks: [],
                    questions: [],
                    confidence: 'low'
                }
            }
        ]));
        process.env.FAKE_CODEX_SCRIPT_FILE = scriptFile;

        const { app, store, taskRunner } = createApp({ serverPort: 4950 });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const created = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'ReadOnly Guard',
                instruction: '出方案',
                sourceRef: 'feat/source',
                mode: 'plan-first'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        const failedTask = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(failedTask.status, 'failed');
        assert.match(failedTask.error || '', /违反只读约束/);
        assert.match(failedTask.error || '', /src\/App\.tsx/);
        assert.equal(failedTask.worktreePath, null, '违规后应丢弃改动并清理工作区');
    }
    finally {
        await fx.cleanup();
    }
});

test('M2 自动视觉验收（不通过 → 追问附带验收图 → update-ref 移动分支 → 验收通过）与追问上限/乐观锁冲突', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupM2Fixture();
    try {
        // 准备两轮真实合成 diff.png 缓存（第 1 轮在区域外绘制超 0.5% 变化像素，第 2 轮仅目标区域内有变化像素）
        const verifyCacheKey1 = 'aabbccdd11223344';
        const verifyCacheDir1 = path.join(fx.tempHome, 'cache', fx.hash, verifyCacheKey1);
        await mkdir(verifyCacheDir1, { recursive: true });
        await writeFile(path.join(verifyCacheDir1, 'base.png'), 'png-base');
        await writeFile(path.join(verifyCacheDir1, 'target.png'), 'png-target');
        // 200x200 = 40000 px；mask 内 [10..60, 10..40] (1500 px) 变化，mask 外 [100..150, 100..150] (2500 px = 6.25% > 0.5%) 变化
        await writeFile(
            path.join(verifyCacheDir1, 'diff.png'),
            makeSyntheticDiffPng(200, 200, [
                { x: 15, y: 15, width: 30, height: 20 },
                { x: 100, y: 100, width: 50, height: 50 }
            ])
        );
        const verifyCacheKey2 = 'ffeeddcc44332211';
        const verifyCacheDir2 = path.join(fx.tempHome, 'cache', fx.hash, verifyCacheKey2);
        await mkdir(verifyCacheDir2, { recursive: true });
        // 第 2 轮：仅目标区域内 [15..45, 15..35] 有变化像素，mask 外 0 像素
        await writeFile(
            path.join(verifyCacheDir2, 'diff.png'),
            makeSyntheticDiffPng(200, 200, [{ x: 15, y: 15, width: 30, height: 20 }])
        );

        const callLog = path.join(fx.root, 'followup-calls.jsonl');
        const scriptFile = path.join(fx.root, 'followup-script.json');
        await writeFile(scriptFile, JSON.stringify([
            // 1. 首次 direct 执行（命中目标区域但带副作用）
            {
                threadId: 'thr_fu_1',
                editFile: 'src/App.tsx',
                editContent: 'export const App = () => <h1 className="wide">第一次修改</h1>;\n',
                resultJson: {
                    summary: '第一次修改完成',
                    changedFiles: ['src/App.tsx'],
                    deviations: [],
                    checks: [],
                    needsHuman: null,
                    notes: null
                }
            },
            // 2. 追问 1 次后消除副作用
            {
                editFile: 'src/App.tsx',
                editContent: 'export const App = () => <h1>精准修复</h1>;\n',
                resultJson: {
                    summary: '追问后已消除副作用',
                    changedFiles: ['src/App.tsx'],
                    deviations: [],
                    checks: [],
                    needsHuman: null,
                    notes: null
                }
            }
        ]));
        process.env.FAKE_CODEX_LOG_FILE = callLog;
        process.env.FAKE_CODEX_SCRIPT_FILE = scriptFile;

        let verifyRound = 0;
        const { app, store, taskStore, taskRunner } = createApp({
            serverPort: 4950,
            taskVerifyCheckOtherRoutes: false,
            taskVerifyAnnotateFn: async (_repo, _pool, _store, input) => {
                verifyRound++;
                if (verifyRound === 1) {
                    return makeMockAnnotation(
                        input.baseRef,
                        input.targetRef,
                        [
                            makeSampleRegion(10, 15, 15, 30, 20, 1),
                            makeSampleRegion(11, 100, 100, 50, 50, 1)
                        ],
                        verifyCacheKey1,
                        '/',
                        200,
                        200,
                        fx.hash
                    );
                }
                return makeMockAnnotation(
                    input.baseRef,
                    input.targetRef,
                    [makeSampleRegion(10, 15, 15, 30, 20, 1)],
                    verifyCacheKey2,
                    '/',
                    200,
                    200,
                    fx.hash
                );
            }
        });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);
        // 设置追问上限为 1，同时覆盖测试追问上限拦截
        await store.update({ agent: { maxFollowUps: 1, verify: { sideEffectRatio: 0.005 } } });

        const targetRegion = makeSampleRegion(1, 10, 10, 50, 30, 0.02);
        const created = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'visual-fix',
                title: 'Fix Header Visual',
                instruction: '修复标题样式',
                sourceRef: 'feat/source',
                mode: 'direct',
                context: {
                    route: '/',
                    viewport: { width: 1280, height: 800 },
                    regions: [targetRegion]
                }
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        const afterFirst = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(afterFirst.status, 'done');
        const firstVer = normalizeVerification(afterFirst.verification);
        assert.equal(firstVer?.passed, false, '存在超出 0.5% 阈值的区域外副作用，验收应为不通过');
        assert.deepEqual(firstVer?.hitRegions, [1]);
        assert.equal(firstVer?.sideEffects.length, 1);
        const shaAfterFirst = gitSync(fx.repoDir, ['rev-parse', `refs/heads/${afterFirst.taskBranch}`]);

        // 发起追问（附带验收截图）
        const fuRes = await app.request(`/api/tasks/${created.id}/follow-up`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                message: '请消除底部偏移副作用',
                attachVerification: true
            })
        });
        assert.equal(fuRes.status, 200);
        await taskRunner.waitForIdle();

        const afterFollowUp = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(afterFollowUp.status, 'done');
        assert.equal(afterFollowUp.followUpCount, 1);
        const fuVer = normalizeVerification(afterFollowUp.verification);
        assert.equal(fuVer?.passed, true, '追问消除副作用后重新验收应通过');
        assert.equal(fuVer?.sideEffects.length, 0);

        const shaAfterFollowUp = gitSync(fx.repoDir, ['rev-parse', `refs/heads/${afterFollowUp.taskBranch}`]);
        assert.deepEqual(afterFollowUp.initialDelivery, { outcomeSummary: afterFirst.resultSummary, commitSha: shaAfterFirst });
        assert.deepEqual(afterFollowUp.followUps?.map(({ prompt, outcomeSummary, commitSha }) => [prompt, outcomeSummary, commitSha]),
            [['请消除底部偏移副作用', '追问后已消除副作用', shaAfterFollowUp]]);
        const followUpReport = await resolveBranchReport(fx.repoDir, afterFollowUp.taskBranch);
        assert.deepEqual([followUpReport?.headSha, followUpReport?.source, followUpReport?.overview, followUpReport?.stale],
            [shaAfterFollowUp, 'task', '追问后已消除副作用', false]);
        assert.notEqual(shaAfterFollowUp, shaAfterFirst, '追问应提交新 commit 并推进任务分支');
        assert.equal(gitSync(fx.repoDir, ['rev-parse', `refs/heads/${afterFollowUp.taskBranch}~1`]), shaAfterFirst);

        // 校验追问调用使用了 resume 且附带 3 张验收截图
        const traffic = await readCodexTraffic(callLog);
        const [resume] = traffic.filter(m => m.method === 'thread/resume');
        assert.equal(resume.params.threadId, 'thr_fu_1');
        assert.equal(resume.params.cwd, afterFollowUp.worktreePath);
        const turns = traffic.filter(m => m.method === 'turn/start');
        assert.equal(turns.length, 2);
        const followUp = turns[1].params;
        assert.equal(followUp.threadId, resume.params.threadId);
        assert.equal(followUp.cwd, afterFollowUp.worktreePath);
        assert.deepEqual(followUp.input.map(item => item.type), ['text', 'localImage', 'localImage', 'localImage']);
        assert.match(followUp.input[0].text, /请消除底部偏移副作用/);
        assert.equal(JSON.parse(await readFile(taskStore.resultFilePath(fx.hash, created.id), 'utf8')).summary, afterFollowUp.resultSummary);

        // 超出 maxFollowUps=1 限制 → 返回 409
        const overLimitRes = await app.request(`/api/tasks/${created.id}/follow-up`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ message: '再改一次' })
        });
        assert.equal(overLimitRes.status, 409);
        assert.match((await overLimitRes.json() as { error: string }).error, /上限/);
    }
    finally {
        await fx.cleanup();
    }
});

test('M2 采纳安全边界：当前检出分支 409（含建议命令）、合并冲突 409（含冲突文件且零残留）与 update-ref 乐观锁冲突', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupM2Fixture();
    try {
        process.env.FAKE_CODEX_EDIT_FILE = 'src/App.tsx';
        process.env.FAKE_CODEX_EDIT_CONTENT = 'export const App = () => <h1>任务版本标题</h1>;\n';
        process.env.FAKE_CODEX_RESULT_JSON = JSON.stringify({
            summary: '修改 App.tsx',
            changedFiles: ['src/App.tsx'],
            deviations: [],
            checks: [],
            needsHuman: null,
            notes: null
        });

        const { app, store, taskRunner } = createApp({ serverPort: 4950 });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        // 1. sourceRef 为主仓库当前检出分支 main → accept 返回 409 并给建议命令
        const mainTask = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'On Checked Out Main',
                instruction: '修改标题',
                sourceRef: 'main',
                mode: 'direct'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        const checkedOutRes = await app.request(`/api/tasks/${mainTask.id}/accept`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ strategy: 'squash' })
        });
        assert.equal(checkedOutRes.status, 409);
        const checkedOutBody = await checkedOutRes.json() as { error: string; suggestedCommand?: string };
        assert.match(checkedOutBody.error, /当前检出的分支/);
        assert.match(checkedOutBody.suggestedCommand || '', /git merge --squash bl\/task-/);

        // 2. 合并冲突：源分支 feat/source 与任务分支同时修改 src/App.tsx 同一行 → 409 + 冲突文件列表 + 零残留
        const conflictTask = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Conflict Edit',
                instruction: '修改 App.tsx',
                sourceRef: 'feat/source',
                mode: 'direct'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        // 在 feat/source 上制造同文件同行的竞争提交（通过临时检出再切回 main）
        gitSync(fx.repoDir, ['checkout', 'feat/source']);
        await writeFile(path.join(fx.repoDir, 'src', 'App.tsx'), 'export const App = () => <h1>源分支冲突标题</h1>;\n');
        gitSync(fx.repoDir, ['add', 'src/App.tsx']);
        gitSync(fx.repoDir, ['commit', '-m', '源分支冲突提交']);
        const sourceShaBeforeConflict = gitSync(fx.repoDir, ['rev-parse', 'HEAD']);
        gitSync(fx.repoDir, ['checkout', 'main']);

        const conflictRes = await app.request(`/api/tasks/${conflictTask.id}/accept`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ strategy: 'squash' })
        });
        assert.equal(conflictRes.status, 409);
        const conflictBody = await conflictRes.json() as { error: string; conflicts?: string[] };
        assert.deepEqual(conflictBody.conflicts, ['src/App.tsx']);
        // 验证零残留：merge-worktrees 目录为空且 git worktree list 无 merge-worktrees，源分支未动
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/feat/source']), sourceShaBeforeConflict);
        assert.doesNotMatch(gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']), /merge-worktrees/);

        // 3. 乐观锁冲突：beforeUpdateRef 期间源分支被别人前移 → update-ref 拒绝返回 409，源分支不被覆盖
        gitSync(fx.repoDir, ['branch', 'feat/race', 'main']);
        process.env.FAKE_CODEX_EDIT_FILE = 'src/Race.tsx';
        process.env.FAKE_CODEX_EDIT_CONTENT = 'export const Race = 1;\n';

        let movedExternallySha = '';
        const raceApp = createApp({
            serverPort: 4951,
            taskSquashAcceptOptions: {
                beforeUpdateRef: async (srcRef) => {
                    // 在 update-ref 前模拟外部并发推送/提交移动 feat/race
                    const tmpWt = path.join(fx.root, 'ext-move');
                    gitSync(fx.repoDir, ['worktree', 'add', '--detach', tmpWt, srcRef]);
                    await writeFile(path.join(tmpWt, 'src', 'External.tsx'), 'export const Ext = 1;\n');
                    gitSync(tmpWt, ['add', 'src/External.tsx']);
                    gitSync(tmpWt, ['commit', '-m', '外部并发提交']);
                    movedExternallySha = gitSync(tmpWt, ['rev-parse', 'HEAD']);
                    gitSync(fx.repoDir, ['update-ref', `refs/heads/${srcRef}`, movedExternallySha]);
                    gitSync(fx.repoDir, ['worktree', 'remove', '--force', tmpWt]);
                }
            }
        });
        activeRunners.add(raceApp.taskRunner);
        await raceApp.store.select(fx.repoDir);

        const raceTask = await (await raceApp.app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Optimistic Lock Race',
                instruction: '新增 Race.tsx',
                sourceRef: 'feat/race',
                mode: 'direct'
            })
        })).json() as AgentTask;
        await raceApp.taskRunner.waitForIdle();

        const raceAcceptRes = await raceApp.app.request(`/api/tasks/${raceTask.id}/accept`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ strategy: 'squash' })
        });
        assert.equal(raceAcceptRes.status, 409);
        assert.match((await raceAcceptRes.json() as { error: string }).error, /乐观锁|已被移动/);
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/feat/race']), movedExternallySha, '乐观锁必须保护外部新提交不被覆盖');
        assert.doesNotMatch(gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']), /merge-worktrees/);
    }
    finally {
        await fx.cleanup();
    }
});

test('M2 拒绝任务（复用 hygiene + 强制 bl/task-* 前缀校验）+ TaskStore 缓存与 BACKLOG B4（并发 seq 与跨实例续号）', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupM2Fixture();
    try {
        process.env.FAKE_CODEX_EDIT_FILE = 'src/App.tsx';
        process.env.FAKE_CODEX_EDIT_CONTENT = 'export const App = () => <h1>待拒绝修改</h1>;\n';
        process.env.FAKE_CODEX_RESULT_JSON = JSON.stringify({
            summary: '修改待审核',
            changedFiles: ['src/App.tsx'],
            deviations: [],
            checks: [],
            needsHuman: null,
            notes: null
        });

        const { app, store, taskRunner, taskStore } = createApp({ serverPort: 4950 });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const created = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Reject Me',
                instruction: '测试拒绝流程',
                sourceRef: 'feat/source',
                mode: 'direct'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        const doneTask = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(doneTask.status, 'done');
        assert.ok(doneTask.taskBranch.startsWith('bl/task-'));
        const wtBeforeReject = doneTask.worktreePath!;
        assert.equal(await pathExists(wtBeforeReject), true);

        // 1. TaskStore 缓存测试：连续多次查询 getTaskBranchMap 不应重复扫盘
        const scansBefore = taskStore.diskScans;
        await taskStore.getTaskBranchMap(fx.hash);
        const scansAfterFirst = taskStore.diskScans;
        await taskStore.getTaskBranchMap(fx.hash);
        await taskStore.getTaskBranchMap(fx.hash);
        assert.equal(taskStore.diskScans, scansAfterFirst, '后续查询应命中内存缓存，不再扫盘');
        assert.ok(scansAfterFirst - scansBefore <= 1);

        // 2. 正常拒绝任务：删除 bl/task-* 任务分支与 worktree，状态变为 rejected
        const rejectRes = await app.request(`/api/tasks/${created.id}/reject`, { method: 'POST' });
        assert.equal(rejectRes.status, 200);
        const rejected = await rejectRes.json() as AgentTask;
        assert.equal(rejected.status, 'rejected');
        assert.equal(rejected.worktreePath, null);
        assert.equal(await pathExists(wtBeforeReject), false);
        const branchesAfterReject = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.ok(!branchesAfterReject.includes(doneTask.taskBranch));

        // 3. 安全红线：若任务记录被篡改为非 bl/task-* 分支，reject 必须拒绝且绝不删除该分支
        const tamperedStore = new TaskStore();
        const now = new Date().toISOString();
        await tamperedStore.create({
            id: 'tamper1',
            repoHash: fx.hash,
            kind: 'code-change',
            title: 'Tampered',
            instruction: '恶意分支名',
            sourceRef: 'main',
            taskBranch: 'feat/source',
            worktreePath: null,
            context: {},
            mode: 'direct',
            agent: 'codex',
            status: 'done',
            processExitConfirmed: true,
            createdAt: now,
            updatedAt: now
        });
        const badRejectRes = await app.request('/api/tasks/tamper1/reject', { method: 'POST' });
        assert.equal(badRejectRes.status, 400);
        assert.match((await badRejectRes.json() as { error: string }).error, /bl\/task-/);
        const branchesStillSafe = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.ok(branchesStillSafe.includes('feat/source'), '非 bl/task-* 分支绝不可被拒绝接口误删');

        // 4. BACKLOG B4：seq 并发唯一性 + 新 TaskStore 实例续号
        const storeA = new TaskStore();
        const concurrentEvents: AgentEventBrief[] = await Promise.all(
            Array.from({ length: 20 }, (_, i) =>
                storeA.appendEvent(fx.hash, created.id, JSON.stringify({ i }), {
                    ts: new Date().toISOString(),
                    kind: 'status',
                    text: `parallel-${i}`
                })
            )
        );
        const seqs = concurrentEvents.map(e => e.seq!).sort((a, b) => a - b);
        const uniqueSeqs = new Set(seqs);
        assert.equal(uniqueSeqs.size, 20, '20 次并发写入的 seq 必须全部唯一');
        for (let i = 1; i < seqs.length; i++) {
            assert.equal(seqs[i], seqs[i - 1] + 1, '并发 seq 必须严格连续递增');
        }
        const maxSeqA = seqs[seqs.length - 1];

        // 创建全新的 TaskStore 实例模拟服务重启后续写事件 → 必须从 maxSeqA + 1 续号
        const storeB = new TaskStore();
        const continued = await storeB.appendEvent(fx.hash, created.id, JSON.stringify({ resumed: true }), {
            ts: new Date().toISOString(),
            kind: 'message',
            text: 'after-restart'
        });
        assert.equal(continued.seq, maxSeqA + 1, '新 TaskStore 实例必须从磁盘已有最大 seq 续号');
    }
    finally {
        await fx.cleanup();
    }
});

test('M2 自动验收阈值配置（agent.verify.sideEffectRatio）、受影响其他路由检查与追问 update-ref 乐观锁冲突', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupM2Fixture();
    try {
        const scriptFile = path.join(fx.root, 'verify-extra.json');
        await writeFile(scriptFile, JSON.stringify([
            {
                threadId: 'thr_vcfg',
                editFile: 'src/App.tsx',
                editContent: 'export const App = () => <h1>自定义阈值</h1>;\n',
                resultJson: {
                    summary: '样式调整',
                    changedFiles: ['src/App.tsx'],
                    deviations: [],
                    checks: [],
                    needsHuman: null,
                    notes: null
                }
            },
            {
                editFile: 'src/App.tsx',
                editContent: 'export const App = () => <h1>追问冲突提交</h1>;\n',
                resultJson: {
                    summary: '追问提交',
                    changedFiles: ['src/App.tsx'],
                    deviations: [],
                    checks: [],
                    needsHuman: null,
                    notes: null
                }
            }
        ]));
        process.env.FAKE_CODEX_SCRIPT_FILE = scriptFile;

        // 为主路由和 /pricing 路由准备真实合成 diff.png（200x200 = 40000 px）
        // 主路由：mask [10..60, 10..40] 内有 600 px 变化，mask 外 [100..120, 100..130] 有 600 px 变化（600/40000 = 0.015 < 自定义阈值 0.02）
        const mainVerifyKey = '5555666677778888';
        const mainVerifyDir = path.join(fx.tempHome, 'cache', fx.hash, mainVerifyKey);
        await mkdir(mainVerifyDir, { recursive: true });
        await writeFile(
            path.join(mainVerifyDir, 'diff.png'),
            makeSyntheticDiffPng(200, 200, [
                { x: 15, y: 15, width: 30, height: 20 },
                { x: 100, y: 100, width: 20, height: 30 }
            ])
        );
        // /pricing 路由：1200 px 变化（1200/40000 = 0.03 > 0.02）
        const pricingVerifyKey = '1111222233334444';
        const pricingVerifyDir = path.join(fx.tempHome, 'cache', fx.hash, pricingVerifyKey);
        await mkdir(pricingVerifyDir, { recursive: true });
        await writeFile(
            path.join(pricingVerifyDir, 'diff.png'),
            makeSyntheticDiffPng(200, 200, [{ x: 20, y: 20, width: 40, height: 30 }])
        );

        const { app, store, taskRunner } = createApp({
            serverPort: 4950,
            taskVerifyCheckOtherRoutes: true,
            taskVerifyDiscoverRoutesFn: async () => ({
                recommendedRoute: '/',
                targets: [
                    { route: '/', label: '首页', reason: '主路由', noLogin: true, changedFiles: ['src/App.tsx'], score: 60 },
                    { route: '/pricing', label: '定价页', reason: '共享样式', noLogin: true, changedFiles: ['src/App.tsx'], score: 25 }
                ]
            }),
            taskVerifyAnnotateFn: async (_repo, _pool, _store, input) => {
                if (input.route === '/pricing') {
                    return makeMockAnnotation(
                        input.baseRef,
                        input.targetRef,
                        [makeSampleRegion(9, 20, 20, 40, 30, 0.03)],
                        pricingVerifyKey,
                        '/pricing',
                        200,
                        200,
                        fx.hash
                    );
                }
                return makeMockAnnotation(
                    input.baseRef,
                    input.targetRef,
                    [
                        makeSampleRegion(1, 15, 15, 30, 20, 1),
                        makeSampleRegion(2, 100, 100, 20, 30, 1)
                    ],
                    mainVerifyKey,
                    '/',
                    200,
                    200,
                    fx.hash
                );
            }
        });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);
        // 调高阈值到 0.02：主路由 mask 外 0.015 < 0.02 不判为副作用，但 /pricing 0.03 > 0.02 仍会被记入 otherRouteEffects 与 sideEffects
        await store.update({ agent: { verify: { sideEffectRatio: 0.02 } } });

        const created = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'visual-fix',
                title: 'Verify Threshold',
                instruction: '调整首页标题',
                sourceRef: 'feat/source',
                mode: 'direct',
                context: {
                    route: '/',
                    viewport: { width: 200, height: 200 },
                    regions: [makeSampleRegion(1, 10, 10, 50, 30, 0.02)]
                }
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        const verified = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(verified.status, 'done');
        const verifiedNorm = normalizeVerification(verified.verification);
        assert.equal(verifiedNorm?.passed, false);
        assert.equal(verifiedNorm?.otherRouteEffects?.length, 1);
        assert.equal(verifiedNorm?.otherRouteEffects?.[0].route, '/pricing');
        // 主路由 0.015 < 0.02 被忽略，仅 /pricing 的 0.03 进入 sideEffects
        assert.equal(verifiedNorm?.sideEffects.length, 1);
        assert.match(verifiedNorm?.sideEffects[0].title || '', /\/pricing/);

        // 在发起追问前，从外部强行移动任务分支（模拟并发改写 taskBranch），验证 update-ref 乐观锁能拦截
        const branchRef = verified.taskBranch;
        const origBranchSha = gitSync(fx.repoDir, ['rev-parse', `refs/heads/${branchRef}`]);
        const extWt = path.join(fx.root, 'ext-branch-move');
        gitSync(fx.repoDir, ['worktree', 'add', '--detach', extWt, origBranchSha]);
        await writeFile(path.join(extWt, 'src', 'Ext.tsx'), 'export const E = 1;\n');
        gitSync(extWt, ['add', 'src/Ext.tsx']);
        gitSync(extWt, ['commit', '-m', '外部移动任务分支']);
        const movedBranchSha = gitSync(extWt, ['rev-parse', 'HEAD']);
        gitSync(fx.repoDir, ['update-ref', `refs/heads/${branchRef}`, movedBranchSha]);
        gitSync(fx.repoDir, ['worktree', 'remove', '--force', extWt]);

        // task.json 中记录的 taskBranchSha 仍是 origBranchSha → 追问提交时 update-ref 应因 old SHA 不匹配而失败且不覆盖外部提交
        const fuRes = await app.request(`/api/tasks/${created.id}/follow-up`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ message: '尝试在分支已被移动后追问' })
        });
        assert.equal(fuRes.status, 200);
        await taskRunner.waitForIdle();

        const failedFu = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        assert.equal(failedFu.status, 'failed');
        assert.match(failedFu.error || '', /乐观锁/);
        assert.equal(gitSync(fx.repoDir, ['rev-parse', `refs/heads/${branchRef}`]), movedBranchSha, '外部移动的任务分支提交不可被覆盖');
    }
    finally {
        await fx.cleanup();
    }
});

test('M2 Round 2（项1）：accepting/rejecting 状态机互斥屏障——采纳进行中发起追问返回 409，拒绝清理失败回退 done 可重试', { timeout: TEST_TIMEOUT_MS }, async () => {
    // 验证状态机禁止从 done 直接跳过 accepting/rejecting 迁移到 accepted/rejected
    assert.throws(() => assertValidTaskTransition('m1', 'done', 'accepted'), InvalidTaskTransitionError);
    assert.throws(() => assertValidTaskTransition('m1', 'done', 'rejected'), InvalidTaskTransitionError);
    assert.throws(() => assertValidTaskTransition('m1', 'accepting', 'running'), InvalidTaskTransitionError);
    assert.throws(() => assertValidTaskTransition('m1', 'rejecting', 'running'), InvalidTaskTransitionError);

    const fx = await setupM2Fixture();
    try {
        process.env.FAKE_CODEX_EDIT_FILE = 'src/Banner.tsx';
        process.env.FAKE_CODEX_EDIT_CONTENT = 'export const Banner = () => <div>并发互斥横幅</div>;\n';
        process.env.FAKE_CODEX_RESULT_JSON = JSON.stringify({
            summary: '修改横幅',
            changedFiles: ['src/Banner.tsx'],
            deviations: [],
            checks: [],
            needsHuman: null,
            notes: null
        });

        const enteredAccepting = deferred<void>();
        const releaseAccepting = deferred<void>();
        let failNextRejectCleanup = false;

        const { app, store, taskRunner } = createApp({
            serverPort: 4950,
            taskSquashAcceptOptions: {
                beforeSquash: async () => {
                    enteredAccepting.resolve();
                    await releaseAccepting.promise;
                }
            },
            taskRemoveWorktreeFn: async (repo, wtPath) => {
                if (failNextRejectCleanup) {
                    failNextRejectCleanup = false;
                    throw new Error('模拟清理目录被占用');
                }
                await removeTaskWorktree(repo, wtPath);
            }
        });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        // 1. 创建任务并完成至 done
        const task1 = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Mutex Accept Task',
                instruction: '更新横幅',
                sourceRef: 'feat/source',
                mode: 'direct'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();
        const done1 = await (await app.request(`/api/tasks/${task1.id}`)).json() as AgentTask;
        assert.equal(done1.status, 'done');

        // 发起采纳，在 beforeSquash 屏障处暂停（此时磁盘状态已为 accepting）
        const acceptPromise = app.request(`/api/tasks/${task1.id}/accept`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ strategy: 'squash' })
        });
        await enteredAccepting.promise;

        const midTask = await (await app.request(`/api/tasks/${task1.id}`)).json() as AgentTask;
        assert.equal(midTask.status, 'accepting', '释放锁前必须已持久化为 accepting');

        // 采纳进行中并发发起追问 / 重复采纳 / 拒绝 / 取消 → 全部返回 409
        const [fuRes, dupAcceptRes, rejRes, cancelRes] = await Promise.all([
            app.request(`/api/tasks/${task1.id}/follow-up`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ message: '采纳期间尝试追问' })
            }),
            app.request(`/api/tasks/${task1.id}/accept`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ strategy: 'squash' })
            }),
            app.request(`/api/tasks/${task1.id}/reject`, { method: 'POST' }),
            app.request(`/api/tasks/${task1.id}/cancel`, { method: 'POST' })
        ]);
        assert.equal(fuRes.status, 409, 'accepting 期间追问必须返回 409');
        assert.equal(dupAcceptRes.status, 409, 'accepting 期间重复采纳必须返回 409');
        assert.equal(rejRes.status, 409, 'accepting 期间拒绝必须返回 409');
        assert.equal(cancelRes.status, 409, 'accepting 期间取消必须返回 409');

        // 放行屏障，采纳应顺利完成且状态与 worktree 完全一致
        releaseAccepting.resolve();
        const acceptRes = await acceptPromise;
        assert.equal(acceptRes.status, 200);
        const final1 = await (await app.request(`/api/tasks/${task1.id}`)).json() as AgentTask;
        assert.equal(final1.status, 'accepted');
        assert.equal(final1.worktreePath, null);
        assert.equal(await pathExists(done1.worktreePath!), false);

        // 2. 拒绝清理失败时回退至 done 并记录 error，随后可重试成功进入 rejected
        process.env.FAKE_CODEX_EDIT_FILE = 'src/App.tsx';
        process.env.FAKE_CODEX_EDIT_CONTENT = 'export const App = () => <h1>待拒绝重试</h1>;\n';
        const task2 = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Reject Retry Task',
                instruction: '测试拒绝失败回退',
                sourceRef: 'feat/source',
                mode: 'direct'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        failNextRejectCleanup = true;
        const failReject = await app.request(`/api/tasks/${task2.id}/reject`, { method: 'POST' });
        assert.equal(failReject.status, 500);
        const rolledBack = await (await app.request(`/api/tasks/${task2.id}`)).json() as AgentTask;
        assert.equal(rolledBack.status, 'done', '拒绝清理失败后必须回退至 done 以便重试');
        assert.match(rolledBack.error || '', /清理目录被占用/);
        assert.ok(
            gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').includes(rolledBack.taskBranch),
            '拒绝清理失败回退 done 时任务分支必须完好保留，不得误删'
        );

        // 重试拒绝 → 成功迁移至 rejected
        const retryReject = await app.request(`/api/tasks/${task2.id}/reject`, { method: 'POST' });
        assert.equal(retryReject.status, 200);
        const rejectedFinal = await retryReject.json() as AgentTask;
        assert.equal(rejectedFinal.status, 'rejected');
        assert.equal(rejectedFinal.worktreePath, null);
        assert.equal(rejectedFinal.error, null);
        assert.ok(
            !gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').includes(rolledBack.taskBranch),
            '重试拒绝成功后任务分支应已被删除'
        );
    }
    finally {
        await fx.cleanup();
    }
});

test('M2 Round 3（项1）：基于真实 diff PNG 逐像素验收——(a) 跨界框变化全在 mask 外、(b) 变化全在 mask 内、(c) 重叠批注不重复计数', () => {
    const W = 200;
    const H = 200;
    const totalPixels = W * H; // 40000 px，sideEffectRatio=0.005 对应 200 px

    // 跨界差异框 [40..160, 40..160] 同时跨过目标 mask [10..60, 10..60] 的右下角 [40..60, 40..60]
    const targetSingle = [makeSampleRegion(1, 10, 10, 50, 50, 0.05)]; // mask 面积 = 2500 px
    const crossBoxRegion = makeSampleRegion(10, 40, 40, 120, 120, 0.05);
    const annCross = makeMockAnnotation('main', 'bl/task-px-1', [crossBoxRegion], '1111111111111111', '/', W, H);

    // (a) 跨界框中变化像素全部集中在 mask 外：[80..120, 80..120] = 1600 px（4% > 0.5%）
    const diffOutsideOnly = makeSyntheticDiffPng(W, H, [{ x: 80, y: 80, width: 40, height: 40 }]);
    const resA = evaluateVerificationFromDiffPng(targetSingle, annCross, diffOutsideOnly, 0.005);
    assert.equal(resA.insideChanged, 0, 'mask 内真实变化像素必须为 0');
    assert.equal(resA.outsideChanged, 1600, 'mask 外真实变化像素必须精确等于 1600');
    assert.equal(resA.outsideRatio, 1600 / totalPixels);
    assert.deepEqual(resA.hitRegions, [], '跨界框虽然几何相交但 mask 内无变化像素，必须判为未命中');
    assert.equal(resA.hitRate, 0);
    assert.equal(resA.sideEffects.length, 1, 'mask 外变化像素超阈值，必须报告副作用');
    assert.equal(resA.passed, false);

    // (b) 同一跨界框中变化像素全部集中在 mask 内：[40..60, 40..60] = 400 px，mask 外 0 px
    const diffInsideOnly = makeSyntheticDiffPng(W, H, [{ x: 40, y: 40, width: 20, height: 20 }]);
    const resB = evaluateVerificationFromDiffPng(targetSingle, annCross, diffInsideOnly, 0.005);
    assert.equal(resB.insideChanged, 400);
    assert.equal(resB.outsideChanged, 0);
    assert.deepEqual(resB.hitRegions, [1], 'mask 内有真实变化像素，必须判定命中');
    assert.equal(resB.hitRate, Number((400 / 2500).toFixed(4)));
    assert.equal(resB.sideEffects.length, 0, 'mask 外 0 变化像素，不得误报副作用');
    assert.equal(resB.passed, true);

    // (c) 多个批注区域互相重叠：
    // 区域 1 [0..100, 0..100] (10000 px) 与区域 2 [50..150, 0..100] (10000 px) 重叠 5000 px → 并集 maskArea = 15000 px
    const overlappingTargets = [
        makeSampleRegion(1, 0, 0, 100, 100, 0.05),
        makeSampleRegion(2, 50, 0, 100, 100, 0.05)
    ];
    // 变化像素落在两个区域的重叠部分 [50..100, 0..100] = 5000 px
    const diffInOverlap = makeSyntheticDiffPng(W, H, [{ x: 50, y: 0, width: 50, height: 100 }]);
    const annOverlap = makeMockAnnotation('main', 'bl/task-px-2', [makeSampleRegion(20, 50, 0, 50, 100, 1)], '2222222222222222', '/', W, H);
    const resC = evaluateVerificationFromDiffPng(overlappingTargets, annOverlap, diffInOverlap, 0.005);
    assert.equal(resC.insideChanged, 5000, '重叠区域的变化像素必须只计数一次（5000，不得重复计为 10000）');
    assert.equal(resC.outsideChanged, 0);
    assert.deepEqual(resC.hitRegions, [1, 2]);
    assert.equal(resC.hitRate, Number((5000 / 15000).toFixed(4)), '命中率应按去重并集 maskArea=15000 计算');
    assert.equal(resC.sideEffects.length, 0);
    assert.equal(resC.passed, true);
});

test('M2-B1 回归（minor）：使用真实 pixelmatch（与 annotate 相同参数）生成差异图并验证逐像素验收', () => {
    const W = 200;
    const H = 200;
    const totalPixels = W * H; // 40000 px

    const fillRect = (
        png: PNG,
        rect: { x: number; y: number; width: number; height: number },
        rgba: [number, number, number, number]
    ) => {
        for (let y = rect.y; y < rect.y + rect.height; y++) {
            for (let x = rect.x; x < rect.x + rect.width; x++) {
                const idx = (y * png.width + x) * 4;
                png.data[idx] = rgba[0];
                png.data[idx + 1] = rgba[1];
                png.data[idx + 2] = rgba[2];
                png.data[idx + 3] = rgba[3];
            }
        }
    };

    // 构造两张 200×200 真实 PNG：全图一致浅灰背景，仅 [20..50, 20..40]（30×20 = 600 px）变为高对比蓝色
    const basePng = new PNG({ width: W, height: H });
    const targetPng = new PNG({ width: W, height: H });
    fillRect(basePng, { x: 0, y: 0, width: W, height: H }, [240, 242, 245, 255]);
    fillRect(targetPng, { x: 0, y: 0, width: W, height: H }, [240, 242, 245, 255]);
    fillRect(targetPng, { x: 20, y: 20, width: 30, height: 20 }, [24, 90, 220, 255]);

    const diffPng = new PNG({ width: W, height: H });
    // 与 server/ai/diffRegions.ts 中完全一致的 pixelmatch 参数
    const matchedDiffCount = pixelmatch(basePng.data, targetPng.data, diffPng.data, W, H, {
        threshold: 0.12,
        includeAA: false,
        diffMask: true
    });
    assert.equal(matchedDiffCount, 600, 'pixelmatch 应精确识别局部 30×20 变化区域（600 px）');
    const diffBuffer = PNG.sync.write(diffPng);

    const diffRegion = makeSampleRegion(1, 20, 20, 30, 20, 1);
    const ann = makeMockAnnotation('main', 'bl/task-real-pm', [diffRegion], '3333333333333333', '/', W, H);

    // 场景 1：原批注区域覆盖变化区 [10..60, 10..50]（2000 px）→ 600 px 全部命中，未变化背景 0 误报
    const targetHit = [makeSampleRegion(1, 10, 10, 50, 40, 0.05)];
    const resHit = evaluateVerificationFromDiffPng(targetHit, ann, diffBuffer, 0.005);
    assert.equal(resHit.insideChanged, 600, '真实 pixelmatch 输出的变化像素应全部计入 insideChanged');
    assert.equal(resHit.outsideChanged, 0, '未变化的背景像素绝不可被误识别为差异像素');
    assert.deepEqual(resHit.hitRegions, [1]);
    assert.equal(resHit.hitRate, Number((600 / 2000).toFixed(4)));
    assert.equal(resHit.sideEffects.length, 0);
    assert.equal(resHit.passed, true);

    // 场景 2：原批注区域位于无关位置 [120..170, 120..170] → mask 内 0 变化，mask 外 600 px 报告副作用
    const targetMiss = [makeSampleRegion(2, 120, 120, 50, 50, 0.05)];
    const resMiss = evaluateVerificationFromDiffPng(targetMiss, ann, diffBuffer, 0.005);
    assert.equal(resMiss.insideChanged, 0);
    assert.equal(resMiss.outsideChanged, 600);
    assert.equal(resMiss.outsideRatio, 600 / totalPixels);
    assert.deepEqual(resMiss.hitRegions, []);
    assert.equal(resMiss.sideEffects.length, 1);
    assert.equal(resMiss.passed, false);
});

test('M2 Round 3（项2）：采纳后清理失败保持 accepted 且带 cleanupError，调用 /cleanup 重试删除残留分支和 worktree 且不重复 squash', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupM2Fixture();
    try {
        process.env.FAKE_CODEX_EDIT_FILE = 'src/Banner.tsx';
        process.env.FAKE_CODEX_EDIT_CONTENT = 'export const Banner = () => <div>采纳清理重试</div>;\n';
        process.env.FAKE_CODEX_RESULT_JSON = JSON.stringify({
            summary: '修改横幅用于采纳清理重试测试',
            changedFiles: ['src/Banner.tsx'],
            deviations: [],
            checks: [],
            needsHuman: null,
            notes: null
        });

        let failRemoveWorktree = true;
        let failDeleteBranch = true;
        let deleteBranchAttempts = 0;

        const { app, store, taskRunner } = createApp({
            serverPort: 4950,
            taskRemoveWorktreeFn: async (repo, wtPath) => {
                if (failRemoveWorktree) {
                    throw new Error('模拟 worktree 清理失败（EBUSY）');
                }
                await removeTaskWorktree(repo, wtPath);
            },
            taskHygieneHooks: {
                deleteLocalBranch: async (root, ref, flag) => {
                    deleteBranchAttempts++;
                    if (failDeleteBranch) {
                        throw new Error('模拟删除任务分支失败（EIO）');
                    }
                    gitSync(root, ['branch', flag, '--', ref]);
                }
            }
        });
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const oldSourceSha = gitSync(fx.repoDir, ['rev-parse', 'refs/heads/feat/source']);

        const created = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Accept Cleanup Retry',
                instruction: '更新 Banner 文案',
                sourceRef: 'feat/source',
                mode: 'direct'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        const doneTask = await (await app.request(`/api/tasks/${created.id}`)).json() as AgentTask;
        const taskBranch = doneTask.taskBranch;
        const wtPath = doneTask.worktreePath!;
        assert.ok(taskBranch.startsWith('bl/task-'));
        assert.equal(await pathExists(wtPath), true);

        // 1. 采纳时 squash 与 update-ref 成功，但清理 worktree 与删除任务分支均注入失败
        const acceptRes = await app.request(`/api/tasks/${created.id}/accept`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ strategy: 'squash' })
        });
        assert.equal(acceptRes.status, 200);
        const acceptBody = await acceptRes.json() as AcceptTaskResult;
        assert.equal(acceptBody.task.status, 'accepted', 'squash 成功后状态必须为 accepted，绝不能回退到 done');
        assert.match(acceptBody.task.cleanupError || '', /EBUSY/);
        assert.match(acceptBody.task.cleanupError || '', /EIO/);
        assert.equal(acceptBody.task.worktreePath, wtPath, '残留 worktreePath 应保留以便 /cleanup 重试');
        assert.equal(acceptBody.task.taskBranch, taskBranch, '残留任务分支名应保留以便 /cleanup 重试');
        assert.ok(gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').includes(taskBranch));
        assert.equal(await pathExists(wtPath), true);
        assert.equal(gitSync(fx.repoDir, ['rev-list', '--count', `${oldSourceSha}..refs/heads/feat/source`]), '1');

        // 再次尝试 /accept 必须返回 409（防止重复 squash）
        const dupAccept = await app.request(`/api/tasks/${created.id}/accept`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ strategy: 'squash' })
        });
        assert.equal(dupAccept.status, 409);

        // 2. 解除故障，调用 POST /api/tasks/:id/cleanup 重试清理残留 worktree 与 bl/task-* 分支（不重新合并）
        failRemoveWorktree = false;
        failDeleteBranch = false;
        const cleanupRes = await app.request(`/api/tasks/${created.id}/cleanup`, { method: 'POST' });
        assert.equal(cleanupRes.status, 200);
        const cleaned = await cleanupRes.json() as AgentTask;
        assert.equal(cleaned.status, 'accepted');
        assert.equal(cleaned.worktreePath, null);
        assert.equal(cleaned.cleanupError, null);
        assert.equal(await pathExists(wtPath), false, '重试清理后 worktree 应已不存在');
        assert.ok(
            !gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').includes(taskBranch),
            '重试清理后任务分支应已不存在'
        );
        assert.equal(deleteBranchAttempts, 2, '应经由 hygiene 流程重试删除任务分支');
        assert.equal(
            gitSync(fx.repoDir, ['rev-list', '--count', `${oldSourceSha}..refs/heads/feat/source`]),
            '1',
            '源分支上必须仅有一个 squash 提交，绝不能重复合并'
        );
    }
    finally {
        await fx.cleanup();
    }
});

test('M2 Round 2（项3）：旧格式持久化任务（verification 为 AnnotationResult）经 normalizeVerification 正常加载与列出', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupM2Fixture();
    try {
        const legacyAnn = makeMockAnnotation('main', 'bl/task-old-1', [makeSampleRegion(1, 10, 10, 60, 40, 0.02)], 'deadbeef12345678');
        legacyAnn.summary = '旧版视觉批注总结：顶部导航配色调整';

        const taskDir = path.join(fx.tempHome, 'projects', fx.hash, 'tasks', 'legver1');
        await mkdir(taskDir, { recursive: true });
        const now = new Date().toISOString();
        // 直接写入磁盘上的旧格式 task.json（verification 为原始 AnnotationResult）
        await writeFile(path.join(taskDir, 'task.json'), JSON.stringify({
            id: 'legver1',
            repoHash: fx.hash,
            kind: 'visual-fix',
            title: 'Legacy Verification Task',
            instruction: '修复顶部导航',
            sourceRef: 'main',
            taskBranch: 'bl/task-legver1-nav',
            worktreePath: null,
            context: {},
            mode: 'direct',
            agent: 'codex',
            status: 'done',
            verification: legacyAnn,
            createdAt: now,
            updatedAt: now
        }, null, 2));

        const { app, store } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        // 1. GET /api/tasks/:id 正常加载并归一化为 TaskVerification { passed: null, legacy: true, annotation }
        const detailRes = await app.request('/api/tasks/legver1');
        assert.equal(detailRes.status, 200);
        const detail = await detailRes.json() as AgentTask;
        const verDetail = normalizeVerification(detail.verification);
        assert.equal(verDetail?.passed, null);
        assert.equal(verDetail?.legacy, true);
        assert.equal(verDetail?.annotation?.cacheKey, 'deadbeef12345678');
        assert.equal(verDetail?.note, '旧版视觉批注总结：顶部导航配色调整');

        // 2. GET /api/tasks 列表同样正常加载并归一化
        const listRes = await app.request('/api/tasks');
        assert.equal(listRes.status, 200);
        const list = await listRes.json() as AgentTask[];
        const found = list.find(t => t.id === 'legver1');
        assert.ok(found);
        const verList = normalizeVerification(found!.verification);
        assert.equal(verList?.passed, null);
        assert.equal(verList?.legacy, true);
        assert.equal(verList?.annotation?.cacheKey, 'deadbeef12345678');
    }
    finally {
        await fx.cleanup();
    }
});
