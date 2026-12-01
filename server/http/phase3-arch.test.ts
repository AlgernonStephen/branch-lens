import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { CodexAppServer } from '../agent/adapters/codexAppServer.js';
import type { AgentAdapter } from '../agent/adapters/codex.js';
import { TaskRunner } from '../agent/taskRunner.js';
import { TaskStore } from '../agent/taskStore.js';
import { createTaskWorktree, taskWorktreePath } from '../agent/taskWorkspace.js';
import { createApp } from '../app.js';
import { createAppContext } from '../context.js';
import { loadOptionalTypeScript } from '../core/optionalTs.js';
import { withRepoLock } from '../core/repoLock.js';
import { createEventBus } from '../events/bus.js';
import { deleteBranch, listStaleBranches } from '../git/hygiene.js';
import { discoverCompareTargets } from '../git/routeFinder.js';
import { localBranchExists, repoHash } from '../git/tree.js';
import { prepareWorktree, waitPendingTrashCleanup } from '../git/worktree.js';
import { InstancePool } from '../runner/pool.js';
import { ConfigStore } from '../store/configStore.js';
import { deferred } from '../test/deferred.js';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import type { AgentEventBrief, AgentTask } from '../types.js';
import { disposeCpuPool, getCpuPool, getCpuPoolStats } from '../workers/cpuPool.js';

async function runnerFixture(t: TestContext, run: AgentAdapter['run'], onRepoMutated?: (repo: string) => Promise<void>) {
    const f = await reportFixture(t);
    const store = new ConfigStore(), taskStore = new TaskStore();
    await store.update({ agent: { enableMcp: false } });
    const runner = new TaskRunner({
        store, taskStore, bus: createEventBus(), maxConcurrent: 2, onRepoMutated,
        adapter: { id: 'codex', detect: async () => ({ installed: true }), cancel: async () => false, run }
    });
    t.after(() => runner.waitForIdle());
    return { ...f, runner, taskStore, hash: repoHash(f.repo) };
}

test('删分支释放锁后才完成广播，广播等待期间可修改仓库，垃圾桶最终清空', { timeout: 10000 }, async t => {
    const f = await reportFixture(t);
    const pool = new InstancePool();
    t.after(() => pool.dispose());
    t.after(waitPendingTrashCleanup);
    await f.run('branch', 'obsolete');
    const slot = createHash('sha256').update('obsolete').digest('hex').slice(0, 16);
    const worktree = await prepareWorktree(f.repo, slot, f.base);
    const external = path.join(f.dir, 'external');
    await f.run('worktree', 'add', '--detach', external, f.base);
    const realpath = fs.realpath;
    t.mock.method(fs, 'realpath', async (target: Parameters<typeof realpath>[0]) => {
        if (target === external) throw Object.assign(new Error('无权读取外部工作树'), { code: 'EACCES' });
        return realpath(target);
    });

    const trash = path.join(f.home, 'projects', repoHash(f.repo), '.trash');
    const entered = deferred(), broadcasting = deferred(), releaseBroadcast = deferred();
    t.signal.addEventListener('abort', () => releaseBroadcast.resolve(), { once: true });
    let lockedAt = 0, broadcastDone = false;
    const deleting = deleteBranch(f.repo, { ref: 'obsolete' }, {
        pool,
        hooks: { onLockAcquired: async () => { lockedAt = performance.now(); entered.resolve(); } },
        onRepoMutated: async () => {
            broadcasting.resolve();
            await releaseBroadcast.promise;
            broadcastDone = true;
        }
    });
    const concurrentLock = entered.promise.then(() => withRepoLock(f.repo, async () => performance.now() - lockedAt));
    const lockMs = await Promise.race([
        Promise.all([concurrentLock, broadcasting.promise]).then(([elapsed]) => {
            assert.equal(broadcastDone, false);
            return elapsed;
        }),
        deleting.then(() => { throw new Error('广播放行前，删除操作应仍在等待'); })
    ]).finally(() => releaseBroadcast.resolve());
    const result = await deleting;
    assert.equal(broadcastDone, true);
    assert.ok(result.deleted.some(entry => entry.startsWith('worktree:')));
    assert.equal(existsSync(worktree), false);
    const registered = await f.run('worktree', 'list', '--porcelain');
    assert.ok(!registered.includes(worktree));
    assert.ok(registered.includes(external));
    await waitPendingTrashCleanup();
    assert.deepEqual(await fs.readdir(trash), []);
    t.diagnostic(`删分支持锁 ${lockMs.toFixed(2)} ms（并发锁请求完成后放行广播）`);
    assert.ok(lockMs < 1000, `仓库持锁 ${lockMs.toFixed(2)} ms`);
});

test('200ms 配置文件复制在锁外运行，失败后重入仓库锁回滚注册与目录', { timeout: 10000 }, async t => {
    const f = await reportFixture(t);
    await f.write('.env.local', 'TEST_COPY=1\n');
    for (const fail of [false, true]) {
        const id = fail ? 'copy-error' : 'copy-ok';
        const entered = deferred();
        let finished = false;
        const creating = createTaskWorktree(f.repo, id, 'main', [], { cp: async (source, dest) => {
            entered.resolve();
            await sleep(200);
            finished = true;
            if (fail) throw new Error('复制中断');
            await fs.copyFile(source, dest);
        } });
        const outcome = fail ? assert.rejects(creating, /复制中断/) : creating;
        await entered.promise;
        await withRepoLock(f.repo, async () => assert.equal(finished, false));
        await outcome;
        const worktree = taskWorktreePath(f.repo, id);
        if (fail) {
            assert.equal(existsSync(worktree), false);
            assert.ok(!(await f.run('worktree', 'list', '--porcelain')).includes(worktree));
        } else {
            assert.equal(await fs.readFile(path.join(worktree, '.env.local'), 'utf8'), 'TEST_COPY=1\n');
        }
    }
});

test('采纳四路赛马仅在清理完成后广播一次', { timeout: 15000 }, async t => {
    const notified: string[] = [];
    const f = await runnerFixture(t, async opts => {
        await fs.writeFile(path.join(opts.worktreePath, 'winner.txt'), opts.taskId);
        return { status: 'succeeded', exitCode: 0, processExitConfirmed: true };
    }, async repo => { notified.push(repo); });
    await f.run('branch', 'source');
    const { tasks } = await f.runner.createRace(f.repo, {
        kind: 'code-change', sourceRef: 'source', instruction: '提供四种方案', count: 4
    });
    await f.runner.waitForIdle();
    for (const task of tasks) assert.equal((await f.taskStore.require(f.hash, task.id)).status, 'done');
    notified.length = 0;
    const [winner, ...siblings] = tasks;
    const result = await f.runner.acceptTask(f.repo, f.hash, winner.id, { strategy: 'squash', rejectOtherAttempts: true });
    assert.equal(result.task.status, 'accepted');
    assert.deepEqual(new Set(result.rejectedSiblingIds), new Set(siblings.map(task => task.id)));
    assert.deepEqual(notified, [f.repo]);
    assert.equal(await f.run('show', 'source:winner.txt'), winner.id);
    for (const task of tasks) assert.equal(await localBranchExists(f.repo, task.taskBranch), false);
});

test('已有 context.md 的方案执行和追问复用文件并跳过全仓建树', { timeout: 10000 }, async t => {
    const prompts: string[] = [];
    const f = await runnerFixture(t, async opts => {
        prompts.push(opts.prompt);
        await fs.writeFile(path.join(opts.worktreePath, 'result.txt'), String(prompts.length));
        return { status: 'succeeded', exitCode: 0, processExitConfirmed: true };
    });
    const id = 'reuse-context', branch = 'bl/task-reuse-context';
    const workspace = await createTaskWorktree(f.repo, id, 'main');
    const now = new Date().toISOString();
    const task: AgentTask = {
        id, repoHash: f.hash, kind: 'code-change', title: '复用上下文', instruction: '执行变更',
        sourceRef: 'main', sourceSha: f.base, taskBranch: branch, worktreePath: workspace.worktreePath,
        context: {}, mode: 'plan-first', status: 'awaiting', agent: 'codex',
        createdAt: now, updatedAt: now, plan: '已确认方案'
    };
    await f.runner.ensureRecovered();
    await f.taskStore.create(task);
    const taskDir = f.taskStore.taskDir(f.hash, id), context = path.join(taskDir, 'context.md');
    await fs.writeFile(context, '已有上下文\n');
    const trace = path.join(f.dir, 'git.jsonl');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);

    await f.runner.approvePlan(f.repo, f.hash, id);
    await f.runner.waitForIdle();
    assert.equal((await f.taskStore.require(f.hash, id)).status, 'done');
    await f.runner.followUpTask(f.repo, f.hash, id, { message: '补充说明', attachVerification: false });
    await f.runner.waitForIdle();
    assert.equal((await f.taskStore.require(f.hash, id)).status, 'done');
    assert.equal(prompts.length, 2);
    assert.equal(await fs.readFile(context, 'utf8'), '已有上下文\n');
    const commands = (await fs.readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
        .filter(event => event.event === 'start').map(event => event.argv as string[]);
    assert.equal(commands.filter(args => args.includes('for-each-ref') && args.includes('--format=%(refname:lstrip=2)')).length, 2);
    assert.ok(!commands.some(args => args.includes('rev-list') && args.includes('--parents')));
});

test('Codex 分片按序透传，过滤空内容和其他轮次，最终条目优先于分片兜底', async () => {
    for (const withFinal of [false, true]) {
        const stdout = new PassThrough();
        const events: AgentEventBrief[] = [];
        const fragments: Array<{ delta: string; itemId?: string; threadId?: string; turnId?: string }> = [];
        const rpc = new CodexAppServer({ stdin: new PassThrough(), stdout }, (_, event) => { events.push(event); }, {
            emitDeltaEvents: withFinal,
            onDelta(delta, { raw, ...meta }) {
                assert.equal(JSON.parse(raw).params.delta, delta);
                fragments.push({ delta, ...meta });
            }
        });
        rpc.threadId = 'thread-1';
        const identity = { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1' };
        const notify = (method: string, params: object) => stdout.write(JSON.stringify({ method, params }) + '\n');
        const completed = rpc.waitForCompletion();
        notify('turn/started', identity);
        for (const params of [
            identity, { ...identity, delta: '' }, { ...identity, delta: '你' },
            { ...identity, threadId: 'other-thread', delta: '忽略' },
            { ...identity, turnId: 'other-turn', delta: '忽略' },
            { ...identity, delta: '好' }
        ]) notify('item/agentMessage/delta', params);
        if (withFinal) notify('item/completed', { ...identity, item: { type: 'agentMessage', text: '完整文本' } });
        notify('turn/completed', { ...identity, turn: { id: 'turn-1', status: 'completed' } });
        stdout.end();
        await completed;
        rpc.close();
        assert.deepEqual(fragments, ['你', '好'].map(delta => ({ delta, ...identity })));
        assert.equal(rpc.hadWorkProgress, true);
        assert.equal(rpc.finalMessage, withFinal ? '完整文本' : '你好');
        assert.deepEqual(events.filter(event => event.kind === 'message').map(event => event.text),
            withFinal ? ['你', '好', '完整文本'] : []);
    }
});

test('三路 SSE 订阅同一广播数据只序列化一次', { timeout: 10000 }, async t => {
    await reportFixture(t);
    const server = createApp({ serverPort: 14950 });
    t.after(server.closeChronicleEnrichment);
    const clients = await Promise.all(Array.from({ length: 3 }, async () => {
        const response = await server.app.request('/api/events');
        assert.equal(response.status, 200);
        const reader = response.body!.getReader();
        t.after(() => reader.cancel());
        const first = await reader.read();
        assert.match(new TextDecoder().decode(first.value), /心跳/);
        return reader;
    }));
    assert.equal(server.bus.subscriberCount, 3);
    const payload = { repoPath: '测试广播' };
    const stringify = JSON.stringify;
    let count = 0;
    const mock = t.mock.method(JSON, 'stringify', function (...args: Parameters<typeof stringify>) {
        if (args[0] === payload) count++;
        return stringify(...args);
    });
    try {
        const pending = Promise.all(clients.map(reader => reader.read()));
        server.bus.emit({ type: 'repo:update', data: payload });
        for (const { value } of await pending) {
            const sse = new TextDecoder().decode(value);
            assert.match(sse, /event: repo:update/);
            assert.match(sse, /data: \{"repoPath":"测试广播"\}/);
        }
        assert.equal(count, 1);
    } finally {
        mock.mock.restore();
        await Promise.all(clients.map(reader => reader.cancel()));
    }
    assert.equal(server.bus.subscriberCount, 0);
});

test('两项树缓存访问续用，第三个仓库淘汰最近最少访问的树', async t => {
    const f = await reportFixture(t);
    const roots = [f.repo, ...['second', 'third'].map(name => path.join(f.dir, name))];
    for (const repo of roots.slice(1)) await f.run('clone', '-q', '--', f.repo, repo);
    testEnv(t, 'BRANCH_LENS_DISABLE_PREWARM', '1');
    const ctx = createAppContext({ serverPort: 14950, treeCacheMaxEntries: 2 });
    t.after(ctx.closeChronicleEnrichment);
    await ctx.taskRunner.ensureRecovered();
    await ctx.store.update({ ai: { provider: 'none' } });
    const read = async (repo: string) => {
        await ctx.store.select(repo);
        await ctx.tree(false);
    };
    await read(roots[0]);
    const first = ctx.getCachedTree(roots[0]);
    assert.ok(first);
    await read(roots[1]);
    await read(roots[0]);
    await read(roots[2]);
    assert.deepEqual(ctx.getCachedTree(roots[0]), first);
    assert.equal(ctx.getCachedTree(roots[1]), undefined);
    assert.equal(ctx.getCachedTree(roots[2])?.data.repoPath, roots[2]);
});

test('stale 冷态使用提交图，命中树缓存不启动额外 Git 拓扑命令', async t => {
    const f = await reportFixture(t);
    await f.run('branch', 'merged');
    await f.run('switch', '-qc', 'behind');
    await f.write('side.ts', 'export {};\n');
    await f.commit('分支改动');
    await f.run('switch', '-q', 'main');
    await f.write('main.ts', 'export {};\n');
    await f.commit('主干推进');
    const ctx = createAppContext({ serverPort: 14950 });
    t.after(ctx.closeChronicleEnrichment);
    await ctx.taskRunner.ensureRecovered();
    await ctx.store.select(f.repo);
    await ctx.store.update({ ai: { provider: 'none' } });
    await ctx.tree(false);
    const cache = ctx.getCachedTree(f.repo);
    assert.ok(cache);
    const trace = path.join(f.dir, 'git.jsonl');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    const startCold = performance.now();
    const cold = await listStaleBranches(f.repo, { behind: 1 });
    const coldMs = performance.now() - startCold;
    assert.deepEqual(cold.map(item => [item.ref, item.reason]), [['merged', '已合并'], ['behind', '严重落后主干']]);
    const coldTrace = await fs.readFile(trace, 'utf8');
    assert.match(coldTrace, /"rev-list","--parents","--branches"/);
    assert.doesNotMatch(coldTrace, /"rev-list"[^\n]*"--count"/);
    await fs.writeFile(trace, '');
    const startWarm = performance.now();
    const warm = await listStaleBranches(f.repo, { behind: 1, cachedTree: cache });
    const warmMs = performance.now() - startWarm;
    assert.deepEqual(warm, cold);
    assert.doesNotMatch(await fs.readFile(trace, 'utf8'), /"rev-list"|"--merged"/);
    t.diagnostic(`stale 冷态 ${coldMs.toFixed(2)} ms，树缓存命中 ${warmMs.toFixed(2)} ms`);
    assert.ok(coldMs < 1000 && warmMs < 1000, `stale 冷态 ${coldMs.toFixed(2)} ms，缓存命中 ${warmMs.toFixed(2)} ms`);
    await f.run('branch', '-f', 'behind', 'main');
    const advanced = await listStaleBranches(f.repo, { behind: 1, cachedTree: cache });
    assert.equal(advanced.find(item => item.ref === 'behind')?.reason, '已合并');
});

test('预热后的 Worker 执行冷路由分析，主事件循环延迟 p95 不超过 15ms', { timeout: 15000 }, async t => {
    const f = await reportFixture(t);
    t.after(disposeCpuPool);
    const routes = Array.from({ length: 48 }, (_, i) => `<Route path="/item-${i}" element={<Item />} />`).join('\n');
    await f.write('src/App.tsx', `export const App = () => <Routes>${routes}</Routes>;\n`);
    const target = await f.commit('增加页面');
    // 用不同的目标提交预热 Worker 和解析器，待测提交仍走冷分析。
    await discoverCompareTargets(f.repo, f.base, f.base);
    const pool = getCpuPool();
    const run = pool.run.bind(pool);
    let activeAtDispatch = 0;
    const dispatch = t.mock.method(pool, 'run', (...args: Parameters<typeof pool.run>) => {
        const pending = run(...args);
        activeAtDispatch = getCpuPoolStats().active;
        return pending;
    });
    const delay = monitorEventLoopDelay({ resolution: 1 });
    delay.enable();
    await sleep(10);
    delay.reset();
    const optimized = await discoverCompareTargets(f.repo, f.base, target).finally(() => delay.disable());
    const maxMs = delay.max / 1e6;
    const p95 = delay.percentile(95) / 1e6;
    t.diagnostic(`冷路由分析主线程延迟 max ${maxMs.toFixed(2)} ms，p95 ${p95.toFixed(2)} ms`);
    assert.equal(getCpuPoolStats().workerMode, true);
    assert.equal(dispatch.mock.callCount(), 1);
    assert.ok(activeAtDispatch > 0, '冷分析应提交到活跃的 Worker');
    assert.ok(delay.count > 0);
    assert.ok(p95 <= 15, `冷路由分析 p95 延迟 ${p95.toFixed(2)} ms`);
    assert.ok(maxMs < 80, `冷路由分析最大延迟 ${maxMs.toFixed(2)} ms`);
    assert.equal(optimized.allRoutes.length, 48);
    const compiler = loadOptionalTypeScript(f.repo);
    assert.ok(compiler);
    assert.deepEqual(optimized, await discoverCompareTargets(f.repo, f.base, target, undefined, compiler));
});
