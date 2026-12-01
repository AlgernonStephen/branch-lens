import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { annotationSummaryDirectoryMtime, createAppContext, recordAnnotationSummary } from './context.js';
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

test('树热读复用批注摘要，增量写入立即可见，外部目录变化和切换数据目录会刷新', async t => {
    const f = await reportFixture(t);
    const ctx = createAppContext({ serverPort: 14950 });
    t.after(ctx.closeChronicleEnrichment);
    await ctx.taskRunner.ensureRecovered();
    await ctx.store.select(f.repo);
    await ctx.store.update({ ai: { provider: 'none' } });
    const hash = repoHash(f.repo);
    const root = path.join(f.home, 'cache', hash);
    const summary = async () => (await ctx.tree(false)).branches.find(b => b.ref === 'main')?.aiSummary;
    const write = async (dir: string, name: string, summary: string, createdAt: string) => {
        const cacheKey = name.repeat(16);
        const folder = path.join(dir, cacheKey);
        await fs.mkdir(folder, { recursive: true });
        await fs.writeFile(path.join(folder, 'result.json'), JSON.stringify({ cacheKey, targetRef: 'main', targetSha: f.base, summary, createdAt }));
    };
    const read = t.mock.method(fs, 'readFile');
    const reads = () => read.mock.calls.filter(call => String(call.arguments[0]).startsWith(root) && String(call.arguments[0]).endsWith('result.json')).length;
    await write(root, 'a', '首次批注', '2026-01-01T00:00:00Z');
    assert.equal(await summary(), '首次批注');
    assert.equal(reads(), 1);
    assert.equal(await summary(), '首次批注');
    assert.equal(reads(), 1);
    const before = await annotationSummaryDirectoryMtime(root);
    const createdAt = '2026-01-02T00:00:00Z';
    await write(root, 'b', '增量批注', createdAt);
    const after = await annotationSummaryDirectoryMtime(root);
    recordAnnotationSummary(hash, 'main', f.base, '增量批注', createdAt, { root, before, after });
    assert.equal(await summary(), '增量批注');
    assert.equal(reads(), 1);
    await write(root, 'c', '外部批注', '2026-01-03T00:00:00Z');
    await fs.utimes(root, new Date(), new Date(Date.now() + 2000));
    assert.equal(await summary(), '外部批注');
    assert.equal(reads(), 4);
    await fs.rm(root, { recursive: true });
    assert.equal(await summary(), null);
    const otherHome = path.join(f.dir, 'other-home');
    process.env.BRANCH_LENS_HOME = otherHome;
    await ctx.store.select(f.repo);
    await write(path.join(otherHome, 'cache', hash), 'd', '另一个数据目录', '2026-01-01T00:00:00Z');
    assert.equal(await summary(), '另一个数据目录');
});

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
