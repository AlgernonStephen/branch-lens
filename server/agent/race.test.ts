import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createEventBus } from '../events/bus.js';
import { git, localBranchExists, repoHash } from '../git/tree.js';
import { ConfigStore } from '../store/configStore.js';
import type { AgentTask, CreateTaskRequest, RaceAttemptInput } from '../types.js';
import type { AgentAdapter, CodexRunOptions } from './adapters/codex.js';
import { TaskRunner, type TaskRunnerOptions } from './taskRunner.js';
import { TaskStore } from './taskStore.js';
import { removeTaskWorktree, taskWorktreePath } from './taskWorkspace.js';

const request: CreateTaskRequest = { kind: 'code-change', sourceRef: 'feat/source', instruction: '调整首页布局' };
const success = { status: 'succeeded', exitCode: 0, processExitConfirmed: true } as const;

function gate() {
    let open!: () => void;
    const promise = new Promise<void>(resolve => { open = resolve; });
    return { open, promise };
}

async function writeProposal(options: CodexRunOptions) {
    await writeFile(path.join(options.worktreePath, 'proposal.txt'), options.taskId);
    return success;
}

async function fixture(t: TestContext, options: Pick<TaskRunnerOptions, 'maxConcurrent' | 'commitHooks' | 'removeWorktreeFn'> & {
    run?: AgentAdapter['run'];
} = {}) {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'branch-lens-race-')));
    const previousHome = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = path.join(root, 'home');
    const repo = path.join(root, 'repo');
    const hash = repoHash(repo);
    const store = new ConfigStore();
    const taskStore = new TaskStore();
    const bus = createEventBus();
    const calls: CodexRunOptions[] = [];
    const { run = writeProposal, ...runnerOptions } = options;
    const runner = new TaskRunner({
        ...runnerOptions, store, taskStore, bus,
        adapter: {
            id: 'codex',
            detect: async () => ({ installed: true }),
            cancel: async () => false,
            run: async opts => { calls.push(opts); return run(opts); }
        }
    });
    t.after(async () => {
        try {
            await runner.waitForIdle();
        }
        finally {
            if (previousHome === undefined) delete process.env.BRANCH_LENS_HOME;
            else process.env.BRANCH_LENS_HOME = previousHome;
            await rm(root, { recursive: true, force: true });
        }
    });
    await mkdir(repo);
    await git(repo, 'init', '-b', 'workspace');
    await git(repo, 'config', 'user.name', '枝镜测试');
    await git(repo, 'config', 'user.email', 'race@example.com');
    await git(repo, 'commit', '--allow-empty', '-m', '初始提交');
    await git(repo, 'branch', request.sourceRef);
    await store.update({ agent: { enableMcp: false } });
    return { repo, hash, store, taskStore, runner, bus, calls };
}

test('单任务按字段覆盖模型与推理强度，缺省字段使用全局配置，非法值返回 400', async t => {
    const { repo, hash, store, runner, calls, taskStore } = await fixture(t, { run: async () => success });
    await store.update({ agent: { codexModel: 'global-model', codexReasoningEffort: 'medium' } });
    for (const patch of [{ model: '-bad' }, { model: '  ' }, { model: 2 }, { reasoningEffort: 'ultra' }]) {
        await assert.rejects(runner.createTask(repo, { ...request, ...patch } as CreateTaskRequest), {
            name: 'HttpError', status: 400
        });
    }
    assert.deepEqual(await taskStore.list(hash), []);

    const overrides: Pick<CreateTaskRequest, 'model' | 'reasoningEffort'>[] = [
        { model: ' custom-model ', reasoningEffort: 'max' }, { model: 'only-model' }, { reasoningEffort: 'low' }, {}
    ];
    for (const input of overrides) {
        const task = await runner.createTask(repo, { ...request, ...input });
        await runner.waitForIdle();
        const saved = await taskStore.require(hash, task.id);
        assert.equal(saved.status, 'done', saved.error ?? '');
        assert.equal(saved.modelOverride, input.model?.trim());
        assert.equal(saved.reasoningEffortOverride, input.reasoningEffort);
        const call = calls.find(opts => opts.taskId === task.id)!;
        assert.equal(call.model, input.model?.trim() ?? 'global-model');
        assert.equal(call.reasoningEffort, input.reasoningEffort ?? 'medium');
    }
});

test('赛马先校验所有候选与共享字段，校验失败时无落盘任务、事件或排队项', async t => {
    const { repo, hash, runner, taskStore, bus, calls } = await fixture(t);
    const updates: unknown[] = [];
    bus.subscribe(event => updates.push(event));
    const invalid: Array<[Record<string, unknown>, RegExp]> = [
        [{ kind: 'review', count: 2 }, /只读审查任务不支持多方案赛马/],
        ...[{}, { count: 1 }, { count: 5 }, { count: 2.5 }, { count: '2' }, { attempts: [] }, { attempts: [{}] }]
            .map((input): [Record<string, unknown>, RegExp] => [input, /赛马候选数量必须在 2 到 4 之间/]),
        [{ attempts: null }, /必须为数组/],
        [{ attempts: [{}, {}], count: 3 }, /数组长度一致/],
        [{ attempts: [{}, null] }, /普通对象/],
        [{ attempts: [{}, []] }, /普通对象/],
        [{ attempts: [{}, new Date()] }, /普通对象/],
        [{ attempts: [{}, { model: '-bad' }] }, /模型名称/],
        [{ attempts: [{}, { reasoningEffort: 'ultra' }] }, /推理强度/],
        [{ attempts: [{}, { label: 42 }] }, /候选名称/],
        [{ attempts: [{}, { label: '甲'.repeat(25) }] }, /24/],
        [{ attempts: [{}, { instructionSuffix: 42 }] }, /方向要求/],
        [{ count: 2, instruction: ' ' }, /任务指令/],
        [{ count: 2, annotationCacheKey: 'invalid' }, /批注缓存/]
    ];
    for (const [patch, message] of invalid) {
        await assert.rejects(runner.createRace(repo, { ...request, ...patch }), { name: 'HttpError', status: 400, message });
    }
    await assert.rejects(runner.createRace(repo, { ...request, sourceRef: 'missing', count: 2 }), { status: 404 });
    assert.deepEqual(await taskStore.list(hash, { forceReload: true }), []);
    assert.deepEqual(updates, []);
    assert.equal(runner.queuedCount, 0);
    assert.equal(runner.activeCount, 0);
    assert.equal(calls.length, 0);
});

test('三路赛马共用两个运行名额，并隔离指令、模型、工作树与分支产物', { timeout: 30000 }, async t => {
    const attempts: RaceAttemptInput[] = [
        { model: 'model-a', reasoningEffort: 'low', instructionSuffix: '  调整间距  ' },
        { model: 'model-b', reasoningEffort: 'xhigh', instructionSuffix: '调整配色', label: '  配色  ' },
        { model: 'model-c', reasoningEffort: 'max', instructionSuffix: '调整排版' }
    ];
    const started = attempts.map(() => gate());
    const release = attempts.map(() => gate());
    let active = 0;
    let peak = 0;
    const { repo, hash, runner, taskStore, calls, bus } = await fixture(t, {
        maxConcurrent: 2,
        run: async opts => {
            const i = attempts.findIndex(attempt => attempt.model === opts.model);
            peak = Math.max(peak, ++active);
            started[i].open();
            try {
                await release[i].promise;
                return await writeProposal(opts);
            }
            finally { active--; }
        }
    });
    const created: AgentTask[] = [];
    bus.subscribe(e => {
        if (e.type === 'task:update' && (e.data as AgentTask).status === 'draft') created.push(e.data as AgentTask);
    });
    const title = '布局'.repeat(40);
    const { raceId, tasks } = await runner.createRace(repo, { ...request, title, attempts, count: 3 });
    try {
        await Promise.all([started[0].promise, started[1].promise]);
        assert.deepEqual(created.map(task => task.id), tasks.map(task => task.id));
        assert.equal(runner.activeCount, 2);
        assert.equal(runner.queuedCount, 1);
        assert.equal((await taskStore.require(hash, tasks[2].id)).status, 'draft');
        assert.equal(calls.length, 2);
        release[0].open();
        await started[2].promise;
        assert.equal((await taskStore.require(hash, tasks[0].id)).status, 'done');
        assert.equal(runner.activeCount, 2);
        assert.equal(runner.queuedCount, 0);
    }
    finally { release.forEach(latch => latch.open()); }
    await runner.waitForIdle();
    assert.equal(peak, 2);
    assert.match(raceId, /^[0-9a-f]{8}$/);
    assert.equal(new Set(calls.map(call => call.worktreePath)).size, 3);
    assert.equal(new Set(tasks.map(task => task.id)).size, 3);
    assert.equal(new Set(tasks.map(task => task.taskBranch)).size, 3);
    for (const [i, draft] of tasks.entries()) {
        const label = ['方案 A', '配色', '方案 C'][i];
        const task = await taskStore.require(hash, draft.id);
        assert.deepEqual([task.raceId, task.raceIndex, task.raceTotal, task.raceLabel], [raceId, i, 3, label]);
        assert.equal(task.status, 'done', task.error ?? '');
        const suffix = ' · ' + label;
        assert.equal(task.title, title.slice(0, 80 - suffix.length) + suffix);
        assert.equal(task.instruction, `${request.instruction}\n\n【${label} 方向要求】\n${attempts[i].instructionSuffix!.trim()}`);
        const call = calls.find(opts => opts.taskId === task.id)!;
        assert.ok(call.prompt.includes(task.instruction));
        assert.deepEqual([call.model, task.modelOverride], [attempts[i].model, attempts[i].model]);
        assert.deepEqual([call.reasoningEffort, task.reasoningEffortOverride], [attempts[i].reasoningEffort, attempts[i].reasoningEffort]);
        assert.equal(task.worktreePath, call.worktreePath);
        assert.equal(await readFile(path.join(call.worktreePath, 'proposal.txt'), 'utf8'), task.id);
        assert.ok(task.taskBranch.startsWith('bl/task-' + task.id));
        assert.equal(await git(repo, 'show', task.taskBranch + ':proposal.txt'), task.id);
    }
});

test('采纳时只合入优胜改动，按需拒绝已完成和失败的同组任务，并移除仍在排队的候选', { timeout: 30000 }, async t => {
    const winnerDone = gate();
    const release = gate();
    let winnerId = '';
    const { repo, hash, runner, taskStore, calls } = await fixture(t, {
        maxConcurrent: 1,
        run: opts => opts.model === 'fail-model'
            ? Promise.resolve({ status: 'failed', exitCode: 1, processExitConfirmed: true, error: '候选执行失败' })
            : writeProposal(opts),
        commitHooks: {
            // 保留名额直到采纳结束，使第四个候选确定仍在队列中。
            beforeRepoMutated: async id => {
                if (id === winnerId) { winnerDone.open(); await release.promise; }
            }
        }
    });
    const other = await runner.createRace(repo, { ...request, count: 2 });
    await runner.waitForIdle();
    const first = await runner.acceptTask(repo, hash, other.tasks[0].id, { strategy: 'squash' });
    assert.equal(first.rejectedSiblingIds, undefined);
    assert.equal((await taskStore.require(hash, other.tasks[1].id)).status, 'done');

    const { tasks } = await runner.createRace(repo, { ...request, attempts: [{}, { model: 'fail-model' }, {}, {}] });
    const [done, failed, winner, queued] = tasks;
    winnerId = winner.id;
    try {
        await winnerDone.promise;
        assert.deepEqual(tasks.map(task => task.instruction), Array(4).fill(request.instruction));
        const before = await Promise.all(tasks.map(task => taskStore.require(hash, task.id)));
        assert.deepEqual(before.map(task => task.status), ['done', 'failed', 'done', 'draft']);
        assert.equal(runner.queuedCount, 1);
        const result = await runner.acceptTask(repo, hash, winner.id, { strategy: 'squash', rejectOtherAttempts: true });
        assert.equal(result.task.status, 'accepted');
        assert.equal(result.warnings, undefined);
        assert.deepEqual(result.rejectedSiblingIds?.sort(), [done.id, failed.id, queued.id].sort());
        assert.equal(await git(repo, 'rev-parse', request.sourceRef), result.commitSha);
        assert.equal(await git(repo, 'rev-parse', result.commitSha + '^'), first.commitSha);
        assert.equal(await git(repo, 'show', request.sourceRef + ':proposal.txt'), winner.id);
        const after = await Promise.all(tasks.map(task => taskStore.require(hash, task.id)));
        assert.deepEqual(after.map(task => task.status), ['rejected', 'rejected', 'accepted', 'cancelled']);
        for (const task of after) {
            assert.equal(task.worktreePath, null);
            assert.equal(existsSync(taskWorktreePath(repo, task.id)), false);
            assert.equal(await localBranchExists(repo, task.taskBranch), false);
        }
        assert.equal(runner.queuedCount, 0);
        assert.equal((await taskStore.require(hash, other.tasks[1].id)).status, 'done');
        assert.equal(await localBranchExists(repo, other.tasks[1].taskBranch), true);
    }
    finally { release.open(); }
    await runner.waitForIdle();
    assert.ok(!calls.some(call => call.taskId === queued.id));
});

test('清理告警保留已采纳结果，继续处理等待确认和追问失败的兄弟任务', { timeout: 30000 }, async t => {
    let unsafeId = '';
    let awaitingId = '';
    let failFollowUpId = '';
    const cleaningAwaiting = gate();
    const release = gate();
    const { repo, hash, runner, taskStore } = await fixture(t, {
        run: async opts => {
            if (opts.sandbox === 'read-only') return success;
            if (opts.taskId === unsafeId) return { status: 'failed', exitCode: null, processExitConfirmed: false };
            if (opts.taskId === failFollowUpId) return { status: 'failed', exitCode: 1, processExitConfirmed: true };
            return writeProposal(opts);
        },
        removeWorktreeFn: async (root, worktree) => {
            if (path.basename(worktree) === awaitingId) {
                cleaningAwaiting.open();
                await release.promise;
            }
            await removeTaskWorktree(root, worktree);
        }
    });
    const { tasks } = await runner.createRace(repo, { ...request, kind: 'cleanup', mode: 'direct', count: 4 });
    const [winner, unsafe, awaitingPlan, followUp] = tasks;
    unsafeId = unsafe.id;
    awaitingId = awaitingPlan.id;
    await runner.waitForIdle();
    for (const task of tasks) assert.equal((await taskStore.require(hash, task.id)).status, 'awaiting');
    for (const task of [winner, unsafe, followUp]) await runner.approvePlan(repo, hash, task.id);
    await runner.waitForIdle();
    failFollowUpId = followUp.id;
    await runner.followUpTask(repo, hash, followUp.id, { message: '进一步调整留白' });
    await runner.waitForIdle();
    assert.equal((await taskStore.require(hash, unsafe.id)).processExitConfirmed, false);
    assert.equal((await taskStore.require(hash, followUp.id)).status, 'failed');
    assert.ok(existsSync(taskWorktreePath(repo, followUp.id)));
    assert.ok(await localBranchExists(repo, followUp.taskBranch));

    const accepting = runner.acceptTask(repo, hash, winner.id, { strategy: 'squash', rejectOtherAttempts: true });
    try {
        await cleaningAwaiting.promise;
        assert.equal((await taskStore.require(hash, winner.id)).status, 'accepted');
        // 工作树删除仍在进行，同一任务的另一次清理能取得任务锁并立即返回 409。
        await assert.rejects(runner.cleanupTask(repo, hash, awaitingId), { status: 409, message: /清理中/ });
    }
    finally { release.open(); }
    const result = await accepting;
    assert.equal(result.task.status, 'accepted');
    assert.equal(await git(repo, 'rev-parse', request.sourceRef), result.commitSha);
    assert.equal(result.warnings?.length, 1);
    assert.ok(result.warnings[0].includes(unsafe.id));
    assert.match(result.warnings[0], /进程退出状态尚未确认/);
    assert.deepEqual(result.rejectedSiblingIds?.sort(), [awaitingId, followUp.id].sort());
    assert.equal((await taskStore.require(hash, unsafe.id)).status, 'failed');
    assert.ok(existsSync(taskWorktreePath(repo, unsafe.id)));
    assert.equal((await taskStore.require(hash, awaitingId)).status, 'cancelled');
    assert.equal((await taskStore.require(hash, followUp.id)).status, 'rejected');
    assert.equal(await localBranchExists(repo, followUp.taskBranch), false);
    assert.equal(existsSync(taskWorktreePath(repo, followUp.id)), false);
    assert.equal(existsSync(taskWorktreePath(repo, awaitingId)), false);
});
