import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { reportFixture } from '../test/reportFixture.js';
import type { AgentTask } from '../types.js';
import { buildChronicleGraph, chronicleChangedPaths, chronicleCommitsWithFiles } from './chronicleGraph.js';
import { getBranchDiff, getFilePatch, inspectRepo, repoHash } from './tree.js';

async function fixture(t: TestContext) {
    const f = await reportFixture(t);
    return {
        ...f,
        graph: async (compact = true, tasks: AgentTask[] = []) => {
            const tree = await inspectRepo(f.repo);
            const head = tree.branches.find(branch => branch.isBase)!.sha;
            return buildChronicleGraph(tree, tasks, head, '', '', '', compact);
        },
        mergedBranch: async (ref: string, subject?: string) => {
            await f.run('switch', '-qc', ref);
            await f.write(ref + '.ts', 'export const enabled = true;\n');
            const tip = await f.commit('新增功能 ' + ref);
            await f.run('switch', '-q', 'main');
            await f.run('merge', '--no-ff', '-q', ...(subject ? ['-m', subject] : []), ref);
            const merge = await f.run('rev-parse', 'HEAD');
            await f.run('branch', '-d', ref);
            return { merge, tip };
        }
    };
}

test('批量日志按第一父提交取文件，保留根、合并、空提交及特殊文件名', async t => {
    const f = await fixture(t);
    await f.write('\n首行.txt', '一');
    await f.write('\x1e' + 'a'.repeat(40), '二');
    const normal = await f.commit('普通提交');
    const { merge, tip } = await f.mergedBranch('feat/files');
    await f.run('commit', '--allow-empty', '-qm', '空提交');
    const empty = await f.run('rev-parse', 'HEAD');
    for (const [args, shas] of [
        [['HEAD', '--'], [empty, merge, normal, f.base]],
        [['--no-walk=unsorted', tip, f.base, merge, empty, '--'], [tip, f.base, merge, empty]]
    ] as const) {
        const commits = await chronicleCommitsWithFiles(f.repo, ...args);
        assert.deepEqual(commits.map(commit => commit.sha), shas);
        for (const commit of commits) {
            assert.deepEqual(commit.files, await chronicleChangedPaths(f.repo, commit.sha, commit.parents[0]));
        }
    }
});

test('历史合入节点解析 Git、远程跟踪、PR 与自定义标题', async t => {
    const f = await fixture(t);
    const cases = [
        ['feat/plain', undefined, 'feat/plain', 'feat/plain'],
        ['feat/into', "Merge branch 'feat/into' into main", 'feat/into', 'feat/into'],
        ['feat/tracking', "Merge remote-tracking branch 'origin/feat/tracking'", 'feat/tracking', 'feat/tracking'],
        ['feat/pr-demo', 'Merge pull request #42 from org/feat/pr-demo', 'feat/pr-demo', 'PR #42 · feat/pr-demo'],
        ['feat/pr-only', 'Merge pull request #43', 'pr-43', 'PR #43'],
        ['feat/custom', 'merge: integrate REQ-010 through REQ-018', undefined, 'merge: integrate REQ-010 through REQ-018']
    ] as const;
    const expected = [];
    for (const [ref, subject, displayedRef, title] of cases) {
        const { merge, tip } = await f.mergedBranch(ref, subject);
        expected.push(['merged:' + merge, displayedRef ?? 'merged/' + tip.slice(0, 7), title]);
    }
    const { nodes } = await f.graph();
    assert.deepEqual(nodes.filter(node => node.status === 'merged').map(node => [node.id, node.ref, node.title]), expected.reverse());

    const [id, syntheticRef] = expected[0];
    await f.run('branch', syntheticRef, f.base);
    const withCollision = await f.graph();
    assert.equal(withCollision.nodes.find(node => node.id === id)?.ref, `${syntheticRef}-2`);
    assert.equal(withCollision.nodes.find(node => node.id === 'branch:' + syntheticRef)?.ref, syntheticRef);
});

test('合入尖端或合入提交已有采纳任务时沿用任务节点', async t => {
    const f = await fixture(t);
    const { merge, tip } = await f.mergedBranch('feat/accepted');
    const date = '2026-01-01T00:00:00Z';
    const task: AgentTask = {
        id: 'delivered', repoHash: repoHash(f.repo), kind: 'code-change', title: '已交付功能', instruction: '增加功能',
        sourceRef: 'main', sourceSha: f.base, taskBranch: 'feat/accepted', worktreePath: null, context: {},
        mode: 'direct', agent: 'codex', status: 'accepted', createdAt: date, updatedAt: date,
        taskBranchSha: tip, version: 1
    };
    const variants: AgentTask[] = [task, { ...task, taskBranchSha: null,
        timeline: [{ ts: date, status: 'accepted', message: `已 squash 采纳至 main（${merge.slice(0, 7)}）` }] }];
    for (const record of variants) {
        const result = await f.graph(true, [record]);
        assert.deepEqual(result.nodes.filter(node => node.status === 'accepted' || node.status === 'merged')
            .map(node => [node.id, node.status]), [['task:delivered', 'accepted']]);
    }
});

test('章鱼合并按父提交保留 ID，现存的第一支线只去重自身', async t => {
    const f = await fixture(t);
    await f.run('switch', '-qc', 'feat/first');
    await f.write('first.txt', '一');
    const first = await f.commit('第一支线');
    await f.run('switch', '-qc', 'feat/second', f.base);
    await f.write('second.txt', '二');
    const second = await f.commit('第二支线');
    await f.run('switch', '-q', 'main');
    await f.run('merge', '-q', '--no-ff', '-m', '合入两条支线', 'feat/first', 'feat/second');
    const merge = await f.run('rev-parse', 'HEAD');
    await f.run('branch', '-d', 'feat/second');

    const withLocal = await f.graph();
    const id = 'merged:' + merge;
    assert.deepEqual(withLocal.nodes.filter(node => node.status === 'merged').map(node => [node.id, node.sha]),
        [['branch:feat/first', first], [id + ':2', second]]);
    await f.run('branch', '-d', 'feat/first');
    const { nodes, edges } = await f.graph();
    assert.deepEqual(nodes.filter(node => node.status === 'merged').map(node => [node.id, node.sha]), [[id, first], [id + ':2', second]]);
    assert.deepEqual(edges.filter(edge => edge.kind === 'merge').map(edge => [edge.fromId, edge.toId]),
        [[id, 'trunk:' + merge], [id + ':2', 'trunk:' + merge]]);
});

test('快进及已可达的多父提交不生成空支线', async t => {
    const f = await fixture(t);
    await f.run('switch', '-qc', 'feat/fast');
    await f.write('fast.txt', '快进');
    await f.commit('快进提交');
    await f.run('switch', '-q', 'main');
    await f.run('merge', '--ff-only', '-q', 'feat/fast');
    await f.run('branch', '-d', 'feat/fast');
    assert.ok((await f.graph()).nodes.every(node => !node.id.startsWith('merged:')));

    const { merge, tip } = await f.mergedBranch('feat/reachable');
    const tree = await f.run('rev-parse', 'HEAD^{tree}');
    const repeated = await f.run('commit-tree', tree, '-p', merge, '-p', tip, '-m', '重复已经可达的支线');
    const onTrunk = await f.run('commit-tree', tree, '-p', repeated, '-p', f.base, '-m', '多父提交指向主干祖先');
    await f.run('reset', '-q', '--hard', onTrunk);
    assert.deepEqual((await f.graph()).nodes.filter(node => node.status === 'merged').map(node => node.id), ['merged:' + merge]);
});

test('无共同祖先的合并仍保留合入边，并支持精确 SHA 差异', async t => {
    const f = await fixture(t);
    await f.run('switch', '-q', '--orphan', 'feat/unrelated');
    await f.write('standalone.ts', 'export const id = 42;\n');
    const tip = await f.commit('添加独立模块');
    await f.run('switch', '-q', 'main');
    await f.run('merge', '--no-ff', '--allow-unrelated-histories', '-q', 'feat/unrelated');
    const merge = await f.run('rev-parse', 'HEAD');
    await f.run('branch', '-d', 'feat/unrelated');
    const { nodes, edges } = await f.graph();
    const id = 'merged:' + merge;
    const node = nodes.find(node => node.id === id);
    assert.ok(node);
    assert.equal(node.mergeBaseSha, '');
    assert.deepEqual(node.evidence.changedFiles, ['standalone.ts']);
    assert.deepEqual(node.evidence.commitShas, [tip]);
    assert.deepEqual(node.evidence.comparePair, { baseRef: f.base, targetRef: tip });
    assert.deepEqual(edges.filter(edge => edge.fromId === id || edge.toId === id).map(edge => [edge.kind, edge.toId]),
        [['merge', 'trunk:' + merge]]);
    const diff = await getBranchDiff(f.repo, f.base, tip);
    assert.ok(diff.files.some(file => file.path === 'standalone.ts' && file.status === 'A'));
    const single = await getFilePatch(f.repo, f.base, tip, 'standalone.ts');
    assert.match(single.patch, /\+export const id = 42/);
});

test('历史还原只扫描最近五十个合并提交，紧凑分支保留完整提交数', async t => {
    const f = await fixture(t);
    const tree = await f.run('rev-parse', 'HEAD^{tree}');
    let main = f.base;
    const merges: string[] = [];
    for (let i = 0; i < 51; i++) {
        let tip = main;
        const commits = i === 50 ? 121 : 1;
        for (let j = 0; j < commits; j++) {
            tip = await f.run('commit-tree', tree, '-p', tip, '-m', `支线 ${i} 提交 ${j}`);
        }
        main = await f.run('commit-tree', tree, '-p', main, '-p', tip, '-m', `合入支线 ${i}`);
        merges.unshift('merged:' + main);
    }
    await f.run('reset', '-q', '--hard', main);
    for (const compact of [true, false]) {
        const { nodes } = await f.graph(compact);
        const restored = nodes.filter(node => node.status === 'merged');
        assert.deepEqual(restored.map(node => node.id), merges.slice(0, 50));
        assert.equal(restored[0].evidence.commitShas.length, compact ? 121 : 120);
        assert.equal(restored[0].branchMeta?.commitCount, compact ? 121 : undefined);
    }
});
