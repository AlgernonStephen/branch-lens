import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import type { BranchNode } from '../types.js';
import { buildChronicleGraph } from './chronicleGraph.js';
import { loadCommitGraph } from './commitGraph.js';
import { inspectRepo } from './tree.js';

function topology(branches: BranchNode[]) {
    return branches.filter(branch => !branch.isWorkingTree).map(({
        ref, parentBranch, mergeBaseSha, mergeBaseShortSha, ahead, behind, aheadOfParent, lane, colorIndex
    }) => ({ ref, parentBranch, mergeBaseSha, mergeBaseShortSha, ahead, behind, aheadOfParent, lane, colorIndex }));
}

test('内存提交图与 Git 回退逐字段一致，覆盖堆叠、合入、菱形、交叉和孤儿历史', async t => {
    const f = await reportFixture(t);
    const change = async (ref: string, source = 'main') => {
        await f.run('switch', '-qc', ref, source);
        await f.write(`src/${ref}.ts`, `export const ref = ${JSON.stringify(ref)};\n`);
        return f.commit(`新增 ${ref}`);
    };

    await change('merged-normal');
    await f.run('switch', '-q', 'main');
    await f.run('merge', '-q', '--no-ff', 'merged-normal');
    await change('merged-ff');
    await f.run('switch', '-q', 'main');
    await f.run('merge', '-q', '--ff-only', 'merged-ff');
    const trunk = await f.run('rev-parse', 'main');
    for (let i = 1; i <= 5; i++) await change(`stack-${i}`, i === 1 ? 'main' : `stack-${i - 1}`);

    const left = await change('diamond-Z');
    const right = await change('diamond-a');
    await f.run('switch', '-qc', 'diamond-tip', 'diamond-a');
    await f.run('merge', '-q', '--no-ff', 'diamond-Z');

    // 分别从 A、B 出发合并对方的原始提交，得到两个互不可达的最佳基点。
    const tree = await f.run('rev-parse', 'diamond-tip^{tree}');
    const leftMerge = await f.run('commit-tree', tree, '-p', left, '-p', right, '-m', '交叉合并 A');
    const rightMerge = await f.run('commit-tree', tree, '-p', right, '-p', left, '-m', '交叉合并 B');
    await f.run('branch', 'cross-base', leftMerge);
    await f.run('branch', 'cross-tip', rightMerge);
    await f.run('branch', 'bl/task-cross', rightMerge);
    const taskLinks = new Map([['bl/task-cross', { taskId: 'cross', sourceRef: 'cross-base' }]]);
    await f.run('switch', '-q', '--orphan', 'orphan');
    await f.write('src/orphan.ts', 'export const orphan = true;\n');
    const orphan = await f.commit('孤儿提交');
    await f.run('switch', '-q', 'main');

    const graph = await loadCommitGraph(f.repo);
    assert.ok(graph);
    assert.equal(await loadCommitGraph(f.repo, { maxCommits: 2 }), null);
    assert.equal(await loadCommitGraph(f.dir), null);
    assert.deepEqual(graph.mergeBases(trunk, orphan), []);
    assert.deepEqual(graph.mergeBases(trunk, trunk), [trunk]);
    assert.deepEqual(new Set(graph.mergeBases(leftMerge, rightMerge)),
        new Set((await f.run('merge-base', '--all', leftMerge, rightMerge)).split('\n')));
    assert.deepEqual(new Set(graph.mergeBases(leftMerge, rightMerge)), new Set([left, right]));
    for (const [a, b] of [[trunk, orphan], [left, right], [leftMerge, rightMerge], [trunk, leftMerge]]) {
        const [behind, ahead] = (await f.run('rev-list', '--left-right', '--count', `${a}...${b}`)).split(/\s+/).map(Number);
        assert.deepEqual(graph.leftRightCount(a, b), { behind, ahead });
        assert.equal(graph.countExclusive(a, b), ahead);
        assert.equal(graph.isAncestor(a, b), behind === 0);
    }

    const trace = path.join(f.dir, 'git.jsonl');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    const optimized = topology((await inspectRepo(f.repo, undefined, undefined, taskLinks)).branches);
    assert.equal(optimized.find(branch => branch.ref === 'diamond-tip')?.parentBranch, 'diamond-Z');
    assert.equal(optimized.find(branch => branch.ref === 'orphan')?.mergeBaseSha, null);
    assert.equal(optimized.find(branch => branch.ref === 'stack-5')?.parentBranch, 'stack-4');
    assert.equal(optimized.find(branch => branch.ref === 'bl/task-cross')?.mergeBaseSha,
        await f.run('merge-base', leftMerge, rightMerge));
    const cross = topology((await inspectRepo(f.repo, 'cross-base', undefined, taskLinks)).branches);
    assert.equal(cross.find(branch => branch.ref === 'cross-tip')?.mergeBaseSha, await f.run('merge-base', leftMerge, rightMerge));
    const optimizedTrace = await readFile(trace, 'utf8');
    assert.doesNotMatch(optimizedTrace, /--merged=|--left-right/);
    await writeFile(trace, '');
    const legacyOptions = { maxCommits: 2 };
    assert.deepEqual(optimized, topology((await inspectRepo(f.repo, undefined, undefined, taskLinks, legacyOptions)).branches));
    assert.deepEqual(cross, topology((await inspectRepo(f.repo, 'cross-base', undefined, taskLinks, legacyOptions)).branches));
    const fallbackTrace = await readFile(trace, 'utf8');
    assert.match(fallbackTrace, /--merged=/);
    assert.match(fallbackTrace, /--left-right/);
});

test('33 个真实提交分支冷建树与 Chronicle 均用提交图完成祖先查询', { timeout: 15000 }, async t => {
    const f = await reportFixture(t);
    // 32 个不同的分支提交共享一份非空变更，工作区保持在主干。
    await f.write('src/feature.ts', 'export const enabled = true;\n');
    await f.run('add', 'src/feature.ts');
    const gitTree = await f.run('write-tree');
    await f.run('reset', '--hard', 'main');
    for (let i = 0; i < 32; i++) {
        const sha = await f.run('commit-tree', gitTree, '-p', f.base, '-m', `独立改动 ${i}`);
        await f.run('update-ref', `refs/heads/branch-${i}`, sha);
    }
    const trace = path.join(f.dir, 'git.jsonl');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    const commands = async () => (await readFile(trace, 'utf8')).trimEnd().split('\n')
        .map(line => JSON.parse(line) as { event: string; argv?: string[] })
        .flatMap(event => event.event === 'start' ? [event.argv!] : []);
    const isGraphRead = (args: string[]) => ['rev-list', '--parents', '--branches'].every(arg => args.includes(arg));

    const start = performance.now();
    const tree = await inspectRepo(f.repo);
    const treeMs = performance.now() - start;
    const treeCommands = await commands();
    assert.equal(topology(tree.branches).length, 33);
    assert.equal(treeCommands.filter(isGraphRead).length, 1);
    assert.ok(!treeCommands.flat().some(arg => arg.startsWith('--merged=') || arg === '--left-right'));

    await writeFile(trace, '');
    const graphStart = performance.now();
    const graph = await buildChronicleGraph(tree, [], f.base, '', '', new Date().toISOString());
    const graphMs = performance.now() - graphStart;
    const graphCommands = await commands();
    assert.equal(graphCommands.filter(isGraphRead).length, 1);
    assert.ok(!graphCommands.flat().includes('--is-ancestor'));
    const active = graph.nodes.filter(node => node.status === 'active');
    assert.equal(active.length, 32);
    for (const node of active) {
        assert.deepEqual(node.evidence.changedFiles, ['src/feature.ts']);
        assert.deepEqual(node.evidence.commitShas, [node.sha]);
    }
    t.diagnostic(`33 分支冷建树 ${treeMs.toFixed(2)} ms，Chronicle 冷图谱 ${graphMs.toFixed(2)} ms`);
    assert.ok(treeMs < 2500, `冷建树耗时 ${treeMs.toFixed(2)} ms`);
    assert.ok(graphMs < 2500, `Chronicle 冷图谱耗时 ${graphMs.toFixed(2)} ms`);
});
