import assert from 'node:assert/strict';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createAppContext } from './context.js';
import { repoHash } from './git/tree.js';
import { reportFixture } from './test/reportFixture.js';
import type { AgentTask } from './types.js';

async function chronicleFixture(t: TestContext, chronicleDebounceMs?: number) {
    const f = await reportFixture(t);
    const ctx = createAppContext({ serverPort: 4950, chronicleDebounceMs });
    await ctx.taskRunner.ensureRecovered();
    await ctx.store.select(f.repo);
    await ctx.store.update({ ai: { provider: 'none' } });
    const hashes: string[] = [];
    t.after(ctx.bus.subscribe(event => {
        if (event.type === 'chronicle:update') hashes.push((event.data as { repoHash: string }).repoHash);
    }));
    t.mock.timers.enable({ apis: ['setTimeout'] });
    return { f, ctx, hashes, hash: repoHash(f.repo) };
}

test('任务终态在默认 800ms 窗口内只广播一次，进行中任务不触发', async t => {
    const { ctx, hash, hashes } = await chronicleFixture(t);
    const task: AgentTask = {
        id: 'task', repoHash: hash, kind: 'code-change', title: '测试任务', instruction: '执行任务', sourceRef: 'main',
        taskBranch: 'bl/task-test', worktreePath: null, context: {}, mode: 'direct', agent: 'codex', status: 'running',
        createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z'
    };
    ctx.bus.emit({ type: 'task:update', data: task });
    t.mock.timers.tick(800);
    assert.deepEqual(hashes, []);

    ctx.bus.emit({ type: 'task:update', data: { ...task, status: 'done' } });
    t.mock.timers.tick(400);
    for (const status of ['accepted', 'rejected', 'failed', 'cancelled'] as const) {
        ctx.bus.emit({ type: 'task:update', data: { ...task, id: status, status } });
    }
    t.mock.timers.tick(799);
    assert.deepEqual(hashes, []);
    t.mock.timers.tick(1);
    assert.deepEqual(hashes, [hash]);
    t.mock.timers.tick(800);
    assert.deepEqual(hashes, [hash]);
});

test('分支报告广播按仓库合并，显式历程更新只清除同仓库的计时器', async t => {
    const { f, ctx, hash, hashes } = await chronicleFixture(t, 10);
    const other = path.join(f.dir, 'other');
    await f.run('clone', '-q', f.repo, other);
    await ctx.publishReportUpdate(f.repo, 'main');
    t.mock.timers.tick(5);
    await ctx.publishReportUpdate(f.repo, 'main');
    t.mock.timers.tick(9);
    assert.deepEqual(hashes, []);
    t.mock.timers.tick(1);
    assert.deepEqual(hashes, [hash]);

    await ctx.publishReportUpdate(f.repo, 'main');
    await ctx.store.select(other);
    await ctx.publishReportUpdate(other, 'main');
    await ctx.publishChronicleUpdate(f.repo);
    assert.deepEqual(hashes, [hash, hash]);
    t.mock.timers.tick(20);
    assert.deepEqual(hashes, [hash, hash, repoHash(other)]);
});

test('树检测到分支 SHA、数量或 HEAD 变化时合并广播，树读取本身不广播', async t => {
    const { f, ctx, hash, hashes } = await chronicleFixture(t, 10);
    await ctx.tree(false);
    t.mock.timers.tick(10);
    assert.deepEqual(hashes, []);

    await f.write('src/index.ts', 'export const count = 2;\n');
    const main = await f.commit('推进主干');
    assert.equal((await ctx.tree(false)).branches.find(b => b.ref === 'main')?.sha, main);
    t.mock.timers.tick(5);
    await f.run('branch', 'feature');
    assert.ok((await ctx.tree(false)).branches.some(b => b.ref === 'feature'));
    await f.run('switch', 'feature');
    assert.equal((await ctx.tree(false, true)).currentBranch, 'feature');
    t.mock.timers.tick(9);
    assert.deepEqual(hashes, []);
    t.mock.timers.tick(1);
    assert.deepEqual(hashes, [hash]);

    await f.run('switch', '--detach', main);
    await ctx.tree(false);
    t.mock.timers.tick(10);
    assert.deepEqual(hashes, [hash, hash]);
    await f.run('switch', '--detach', f.base);
    await ctx.tree(false);
    t.mock.timers.tick(10);
    assert.deepEqual(hashes, [hash, hash, hash]);
    await ctx.tree(false);
    t.mock.timers.tick(10);
    assert.deepEqual(hashes, [hash, hash, hash]);
});
