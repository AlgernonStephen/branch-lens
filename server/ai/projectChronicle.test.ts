import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { TaskStore } from '../agent/taskStore.js';
import { repoHash } from '../git/tree.js';
import { saveBranchReport } from '../store/branchReportStore.js';
import { chronicleCacheFile, deleteStoredAgentChronicle, saveAgentChronicle } from '../store/chronicleStore.js';
import { ConfigStore, dataHome, writePrivateJson } from '../store/configStore.js';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import type { AgentTask, BranchAnalysis, ProjectChronicle } from '../types.js';
import { branchAnalysisSettings } from './branchAnalysis.js';
import { isHumanPhaseSummary } from './chronicleEnricher.js';
import { explainBranchDiff } from './diffExplain.js';
import { buildProjectChronicle } from './projectChronicle.js';

function assertGraph(result: ProjectChronicle) {
    const ids = new Set(result.nodes.map(node => node.id));
    assert.equal(ids.size, result.nodes.length);
    assert.equal(result.stats.totalNodes, result.nodes.length);
    assert.equal(result.stats.totalPhases, result.phases.length);
    for (const edge of result.edges) {
        assert.ok(ids.has(edge.fromId) && ids.has(edge.toId), edge.id);
        assert.notEqual(edge.fromId, edge.toId);
    }
    const membership = result.phases.flatMap(phase => phase.nodeIds);
    assert.equal(membership.length, ids.size);
    assert.deepEqual(new Set(membership), ids);
    for (const phase of result.phases) {
        for (const id of phase.nodeIds) assert.equal(result.nodes.find(node => node.id === id)?.phaseId, phase.id);
        if (phase.nodeIds.length) {
            assert.ok(phase.summary.trim());
            assert.doesNotMatch(phase.summary, /共包含|个节点|模块化重构|状态收敛|一级父链|汇总开发分支、任务交付与工作区改动/);
        }
    }
}

test('真实 Git 历程融合项目与分支报告、任务、缓存和静态证据，展示合入前分叉点与过期资料', async t => {
    const f = await reportFixture(t), store = new ConfigStore(), taskStore = new TaskStore();
    await store.update({ ai: { provider: 'openai', apiKey: 'testing', explainSourceMode: 'agent-first' } });
    const api = t.mock.method(globalThis, 'fetch', async () => { throw new Error('模拟 AI 服务不可用'); });
    const hash = repoHash(f.repo);
    await f.run('switch', '-qc', 'bl/task-search');
    await f.write('web/src/Search.tsx', 'export function Search() { return null; }\n');
    const feature = await f.commit('实现搜索入口');
    await f.run('switch', '-q', 'main');
    await f.write('package.json', '{}\n');
    const previousMain = await f.commit('配置清单');
    await f.run('merge', '-q', '--no-ff', '-m', '搜索功能合入', 'bl/task-search');
    const mergedAt = await f.run('rev-parse', 'HEAD');
    await f.run('tag', '-a', 'v1.0', '-m', '首个版本', mergedAt);
    await f.run('switch', '-qc', 'bl/task-api');
    await f.write('server/api.ts', 'export const api = true;\n');
    const apiSha = await f.commit('增加查询接口');
    const thumbnail = `/api/assets/cache/${hash}/0123456789abcdef/target.png`;
    const task = (id: string, branch: string, sourceSha: string): AgentTask => ({
        id, repoHash: hash, kind: 'code-change', title: id, instruction: 'BranchLens 任务需求', sourceRef: 'main', sourceSha,
        taskBranch: branch, worktreePath: null, context: { route: '/search', screenshots: [thumbnail, '/private/screenshot.png'] },
        mode: 'direct', agent: 'codex', status: 'done', resultSummary: 'BranchLens 任务交付摘要',
        createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z'
    });
    await taskStore.create(task('search', 'bl/task-search', f.base));
    await taskStore.create(task('api', 'bl/task-api', mergedAt));
    await f.run('switch', '-qc', 'docs/review', 'main');
    await f.write('docs/review.md', '接口复核说明');
    const docsSha = await f.commit('新增文档');
    const analysis: BranchAnalysis = {
        ref: 'docs/review', sha: docsSha, comparedToRef: 'main', comparedToSha: mergedAt, comparedToLabel: 'main',
        summary: '本地缓存的文档摘要', highlights: ['说明接口用法'], usedScreenshots: false,
        tags: [], aiPowered: false, sourceKind: 'static', createdAt: new Date().toISOString()
    };
    await writePrivateJson(path.join(dataHome(), 'branch-analysis', hash, 'fixture.json'), {
        ...analysis, profile: (await branchAnalysisSettings(store)).profile
    });
    const report = await saveBranchReport(f.repo, {
        ref: 'bl/task-search', agentName: '搜索交付组', overview: '分支报告摘要', markdown: '## 需求由来\n保留关键词上下文。'
    });
    await saveBranchReport(f.repo, { ref: 'main', agentName: '集成组', overview: '主干集成报告' });
    await f.run('switch', '-q', 'main');
    await f.write('web/src/Pending.tsx', 'export default null;\n');
    const chronicle = await saveAgentChronicle(f.repo, {
        source: 'mcp', agentName: '原开发组', overview: '项目一手摘要', markdown: '# 原开发记录',
        phases: [
            { id: 'delivery', title: '搜索首版', goal: '让用户找到内容', order: 1, summary: '把搜到的内容直接展示在入口下方。' },
            { id: 'setup', title: '配置准备', summary: '按主干的一级父链排列里程碑。' }
        ],
        entries: [
            { sha: feature.slice(0, 9), ref: 'bl/task-search', phaseId: 'delivery', requirementOrigin: '原始搜索需求',
                summary: '项目历程优先摘要', improvements: ['交付搜索入口'] },
            { sha: previousMain, phaseId: 'setup' }
        ]
    });
    const first = await buildProjectChronicle(f.repo, store, taskStore);
    assertGraph(first);
    assert.equal(api.mock.callCount(), 2);
    assert.equal(first.cached, false);
    assert.equal(first.primaryOrigin, 'agent-chronicle');
    assert.equal(first.aiPowered, false);
    assert.equal(first.overview, '项目一手摘要');
    const featureNode = first.nodes.find(node => node.ref === 'bl/task-search')!;
    assert.deepEqual([featureNode.origin.kind, featureNode.origin.agentName, featureNode.origin.stale, featureNode.summary,
        featureNode.requirementOrigin, featureNode.impactCategory, featureNode.status, featureNode.mergedIntoRef],
    ['agent-chronicle', '原开发组', false, '项目历程优先摘要', '原始搜索需求', 'frontend', 'merged', 'main']);
    assert.deepEqual(featureNode.improvements, ['交付搜索入口']);
    assert.deepEqual([featureNode.mergeBaseSha, featureNode.evidence.commitShas[0], featureNode.evidence.reportId,
        featureNode.evidence.reportMarkdown, featureNode.evidence.taskId], [f.base, feature, report.id, report.markdown, 'search']);
    assert.deepEqual(featureNode.evidence.comparePair, { baseRef: f.base, targetRef: 'bl/task-search' });
    assert.deepEqual(featureNode.evidence.previewThumbnails, [thumbnail]);
    assert.ok(first.edges.some(edge => edge.fromId === 'trunk:' + f.base && edge.toId === featureNode.id && edge.kind === 'fork'));
    assert.ok(first.edges.some(edge => edge.fromId === featureNode.id && edge.toId === 'trunk:' + mergedAt && edge.kind === 'merge'));
    assert.ok(first.edges.some(edge => edge.fromId === 'trunk:' + previousMain && edge.toId === 'trunk:' + mergedAt && edge.kind === 'trunk'));
    assert.match(first.nodes.find(node => node.id === 'trunk:' + mergedAt)!.title, /v1\.0/);
    assert.equal(first.nodes.find(node => node.id === 'trunk:' + mergedAt)!.origin.kind, 'agent-report');
    const apiNode = first.nodes.find(node => node.sha === apiSha)!;
    assert.deepEqual([apiNode.origin.kind, apiNode.impactCategory, apiNode.requirementOrigin, apiNode.evidence.taskStatus],
        ['branch-lens-task', 'backend', 'BranchLens 任务需求', 'done']);
    const docs = first.nodes.find(node => node.sha === docsSha)!;
    assert.deepEqual([docs.origin.kind, docs.impactCategory, docs.summary], ['git-static', 'docs', analysis.summary]);
    assert.equal(first.nodes.find(node => node.ref === '__working__')?.status, 'working');
    assert.match(first.fullMarkdown, /搜索首版/);
    assert.equal(first.phases.find(phase => phase.title === '搜索首版')?.summary, '把搜到的内容直接展示在入口下方。');
    assert.match(first.phases.find(phase => phase.title === '配置准备')!.summary, /配置清单/);
    assert.ok(first.fullMarkdown.includes(chronicle.markdown!));
    assert.ok(first.fullMarkdown.includes(`${f.base}\` → bl/task-search \`${feature.slice(0, 7)}`));
    assert.equal((await stat(chronicleCacheFile(f.repo))).mode & 0o777, 0o600);

    const hit = await buildProjectChronicle(f.repo, store, taskStore);
    assert.deepEqual([hit.cached, hit.fingerprint, hit.generatedAt], [true, first.fingerprint, first.generatedAt]);
    const forced = await buildProjectChronicle(f.repo, store, taskStore, true);
    assert.deepEqual([forced.cached, forced.fingerprint], [false, first.fingerprint]);
    await f.write('web/src/Pending.tsx', 'export default "same status, new content";\n');
    const changed = await buildProjectChronicle(f.repo, store, taskStore);
    assert.notEqual(changed.fingerprint, forced.fingerprint);
    assert.equal(changed.cached, false);

    await store.update({ ai: { explainSourceMode: 'agent-only', provider: 'codex-agent' } });
    const codexPid = path.join(f.dir, 'codex.pid');
    testEnv(t, 'BRANCH_LENS_CODEX_BIN', path.resolve('test/fixtures/fake-codex.mjs'));
    testEnv(t, 'FAKE_CODEX_PID_FILE', codexPid);
    await f.commit('提交当前变化');
    const stale = await buildProjectChronicle(f.repo, store, taskStore);
    assert.deepEqual([stale.nodes.find(node => node.id === featureNode.id)?.origin.stale, stale.aiPowered], [true, false]);
    assert.equal(stale.nodes.some(node => node.ref === '__working__'), false);
    await assert.rejects(stat(codexPid), { code: 'ENOENT' });

    await deleteStoredAgentChronicle(f.repo);
    const removed = await buildProjectChronicle(f.repo, store, taskStore);
    assert.equal(removed.nodes.find(node => node.id === featureNode.id)?.origin.kind, 'agent-report');
    assert.equal(removed.nodes.find(node => node.id === featureNode.id)?.requirementOrigin, '保留关键词上下文。');
    assert.notEqual(removed.fingerprint, stale.fingerprint);
    assertGraph(removed);
});

test('项目历程返回选中的 Agent 来源，包含仓内记录和私有提交', async t => {
    const f = await reportFixture(t), store = new ConfigStore(), taskStore = new TaskStore();
    await store.update({ ai: { provider: 'none' } });
    const read = () => buildProjectChronicle(f.repo, store, taskStore);
    assert.equal((await read()).agentChronicleSource, undefined);
    for (const source of ['http', 'mcp', 'cli'] as const) {
        await saveAgentChronicle(f.repo, { source, overview: '私有开发记录' });
        assert.equal((await read()).agentChronicleSource, source);
    }
    await deleteStoredAgentChronicle(f.repo);
    await f.write('.branch-lens/chronicle.json', JSON.stringify({ overview: '仓内开发记录' }));
    await f.commit('保存仓内历程');
    assert.equal((await read()).agentChronicleSource, 'repo-file');
    const cached = await read();
    assert.deepEqual([cached.cached, cached.agentChronicleSource], [true, 'repo-file']);
});

test('任务历程缓存忽略日志字段，仅按任务投影判断变化', async t => {
    const f = await reportFixture(t), store = new ConfigStore(), taskStore = new TaskStore();
    await store.update({ ai: { provider: 'none' } });
    const task = await taskStore.create({
        id: 'history', repoHash: repoHash(f.repo), kind: 'code-change', title: '开发任务', instruction: '补充实现',
        sourceRef: 'main', taskBranch: 'bl/task-history', worktreePath: null, context: {}, mode: 'direct',
        agent: 'codex', status: 'done', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z'
    });
    // 隔离投影字段，避免 TaskStore.update 同时修改 updatedAt。
    let snapshot = task;
    t.mock.method(taskStore, 'list', async () => [snapshot]);
    const read = () => buildProjectChronicle(f.repo, store, taskStore);
    const first = await read();
    snapshot = { ...snapshot, notes: '执行日志', timeline: [{ ts: task.updatedAt, status: 'done', message: '补充日志' }] };
    const hit = await read();
    assert.deepEqual([hit.cached, hit.fingerprint], [true, first.fingerprint]);

    let previous = hit;
    for (const patch of [{ status: 'accepted' }, { sourceSha: f.base }, { updatedAt: '2026-01-01T00:00:02Z' }] as const) {
        snapshot = { ...snapshot, ...patch };
        const next = await read();
        assert.equal(next.cached, false);
        assert.notEqual(next.fingerprint, previous.fingerprint);
        previous = next;
    }
});

test('没有密钥时仅使用 Git 与已缓存差异，AI 输出失败或包含未知节点时确定性降级', async t => {
    const f = await reportFixture(t), store = new ConfigStore(), taskStore = new TaskStore();
    await f.run('switch', '-qc', 'feature/fullstack');
    await f.write('web/src/View.tsx', 'export default null;\n');
    await f.write('server/api.ts', 'export const route = 1;\n');
    await f.commit('交付两端');
    await store.update({ ai: { provider: 'none' } });
    const fetchFn = t.mock.method(globalThis, 'fetch', async () => { throw new Error('不应调用外部 API'); });
    const initial = await buildProjectChronicle(f.repo, store, taskStore);
    assert.deepEqual([initial.primaryOrigin, initial.aiPowered, fetchFn.mock.callCount()], ['git-static', false, 0]);
    const diff = await explainBranchDiff(f.repo, 'main', 'feature/fullstack', store);
    const cachedDiff = await buildProjectChronicle(f.repo, store, taskStore);
    assert.notEqual(cachedDiff.fingerprint, initial.fingerprint);
    const node = cachedDiff.nodes.find(node => node.ref === 'feature/fullstack')!;
    assert.deepEqual([node.summary, node.impactCategory], [diff.plainSummary?.headline, 'fullstack']);

    await store.update({ ai: { provider: 'openai', apiKey: 'test-key', explainSourceMode: 'builtin' } });
    const failed = await buildProjectChronicle(f.repo, store, taskStore);
    assert.deepEqual([failed.aiPowered, fetchFn.mock.callCount()], [false, 2]);
    assert.match(failed.aiFallbackReason!, /AI 服务.*本地资料/);
    fetchFn.mock.mockImplementation(async () => Response.json({
        choices: [{ message: { content: JSON.stringify({
            overview: '不会应用', phases: [{ title: '无效', goal: '无效', summary: '无效', nodeIds: ['fake'] }], nodes: []
        }) } }]
    }));
    const invalid = await buildProjectChronicle(f.repo, store, taskStore, true);
    assert.equal(invalid.aiPowered, false);
    assert.match(invalid.aiFallbackReason!, /格式无效/);
    assertGraph(invalid);

    fetchFn.mock.mockImplementation(async () => Response.json({
        choices: [{ message: { content: JSON.stringify({
            overview: '从界面到服务完成首次交付', phases: [{ title: '交付', goal: '完成上线准备', summary: '前后端协作', nodeIds: [node.id] }],
            nodes: [{ id: node.id, title: '交付页面与服务', summary: '补齐演进描述', improvements: ['增加页面和服务'] }]
        }) } }]
    }));
    const built = await buildProjectChronicle(f.repo, store, taskStore, true);
    assert.deepEqual([built.aiPowered, built.aiProvider, built.primaryOrigin], [true, 'openai', 'ai-synthesis']);
    assert.equal(built.nodes.find(item => item.id === node.id)?.summary, '补齐演进描述');
    assert.equal(built.phases.find(phase => phase.nodeIds.includes(node.id))?.title, '交付');
    assert.match(built.phases.find(phase => phase.nodeIds.includes(node.id))!.summary, /交付页面与服务/);
    assertGraph(built);
});

test('AI 历程兼容阶段整理，过滤不存在的阶段归属和节点说明', async t => {
    const f = await reportFixture(t), store = new ConfigStore(), taskStore = new TaskStore();
    const firstId = 'trunk:' + f.base;
    await f.write('src/index.ts', 'export const count = 2;\n');
    const nextId = 'trunk:' + await f.commit('更新计数');
    await store.update({ ai: { provider: 'openai', apiKey: 'test-key', explainSourceMode: 'builtin' } });
    let narrative: object;
    const human = '这阶段先把初始版本搭起来，项目有了可以继续往下改的底子。后来调整计数时就能沿着这版接着做。';
    const mechanical = '这个阶段共包含 3 个节点，项目通过模块化重构完成状态收敛并提升可维护性。';
    const phaseRequests: string[][] = [];
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
        const prompt: string = JSON.parse(String(init?.body)).messages[0].content;
        const data = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
        let response = narrative;
        if (data.phases) {
            const ids = data.phases.map((phase: { id: string }) => phase.id);
            phaseRequests.push(ids);
            response = { phases: [
                { id: 'fake', summary: human },
                { id: 'ai:1', summary: human },
                { id: 'ai:2', summary: mechanical }
            ] };
        }
        return Response.json({ choices: [{ message: { content: JSON.stringify(response) } }] });
    });
    assert.equal(isHumanPhaseSummary(human), true);
    assert.equal(isHumanPhaseSummary(mechanical), false);
    assert.equal(isHumanPhaseSummary('共包含 3 个节点'), false);
    assert.equal(isHumanPhaseSummary('太短'), false);
    assert.equal(isHumanPhaseSummary(null), false);
    const read = () => buildProjectChronicle(f.repo, store, taskStore, true);
    const phases = [{ title: '初始阶段', nodeIds: [firstId] }, { title: '后续阶段', nodeIds: [firstId, nextId] }];
    const nodes = [
        { id: firstId, title: '建立初版', summary: '初始版本说明', improvements: [] },
        { id: nextId, title: '更新计数', summary: '更新版本说明', improvements: ['', '  更新计数  ', ' \t '] }
    ];
    const overview = '开发概述';
    for (const input of [
        { overview, phases, nodes }, { overview, phases }, { overview, nodes },
        { overview, phases: [...phases, { title: '未知阶段', nodeIds: ['fake'] }], nodes },
        { overview, phases, nodes: [...nodes, { id: 'fake', title: '虚构功能', summary: '编造说明', improvements: [] }] }
    ]) {
        narrative = input;
        const result = await read();
        assert.equal(result.aiPowered, true);
        assert.equal(result.aiFallbackReason, undefined);
        if ('phases' in input) {
            assert.deepEqual(result.phases.map(({ title, goal, nodeIds }) => [title, goal, nodeIds]), [
                ['初始阶段', '', [firstId]], ['后续阶段', '', [nextId]]
            ]);
            assert.deepEqual(phaseRequests.at(-1), ['ai:1', 'ai:2']);
            assert.equal(result.phases[0].summary, human);
            assert.match(result.phases[1].summary, /更新计数/);
            assert.match(result.fullMarkdown, new RegExp(human));
        }
        if ('nodes' in input) {
            assert.equal(result.nodes.find(node => node.id === firstId)?.summary, '初始版本说明');
            assert.deepEqual(result.nodes.find(node => node.id === nextId)?.improvements, ['更新计数']);
        }
        assertGraph(result);
    }

    for (const input of [{ overview, nodes: [{ id: firstId, summary: '缺少标题' }] }, { overview }]) {
        narrative = input;
        const result = await read();
        assert.equal(result.aiPowered, false);
        assert.match(result.aiFallbackReason!, /格式无效/);
        assert.ok(result.nodes.every(node => node.origin.kind === 'git-static'));
        assert.ok(result.phases.every(phase => !phase.id.startsWith('ai:')));
        assertGraph(result);
    }
});

test('本机 Codex 历程编排复用只读通道且无需密钥', async t => {
    const f = await reportFixture(t), store = new ConfigStore(), taskStore = new TaskStore();
    const log = path.join(f.dir, 'codex.log');
    testEnv(t, 'BRANCH_LENS_CODEX_BIN', path.resolve('test/fixtures/fake-codex.mjs'));
    testEnv(t, 'FAKE_CODEX_LOG_FILE', log);
    testEnv(t, 'FAKE_CODEX_RESULT_JSON', JSON.stringify({
        overview: '首个里程碑', nodes: [{ id: 'trunk:' + f.base, title: '建立项目', summary: '初始化项目', improvements: [] }]
    }));
    await store.update({ ai: { provider: 'codex-agent' } });
    const output = await buildProjectChronicle(f.repo, store, taskStore);
    assert.deepEqual([output.aiPowered, output.aiProvider, output.overview], [true, 'codex-agent', '首个里程碑']);
    assertGraph(output);
    assert.match(await readFile(log, 'utf8'), /readOnly|read-only/);
});

test('Git 图谱保留非主干合入点、已清理分支的采纳记录与独立历史', async t => {
    const f = await reportFixture(t), store = new ConfigStore(), taskStore = new TaskStore();
    await store.update({ ai: { provider: 'none' } });
    await f.run('switch', '-qc', 'integration');
    await f.write('server/integration.ts', 'export const enabled = true;\n');
    const fork = await f.commit('建立集成分支');
    await f.run('switch', '-qc', 'feature/nested');
    await f.write('web/src/Nested.tsx', 'export default null;\n');
    await f.commit('实现子分支');
    await f.run('switch', '-q', 'integration');
    await f.write('README.md', '集成说明\n');
    await f.commit('更新集成说明');
    await f.run('merge', '-q', '--no-ff', '-m', '合入子分支', 'feature/nested');
    const integrated = await f.run('rev-parse', 'HEAD');

    await f.run('switch', '-q', 'main');
    await f.write('web/src/Squash.tsx', 'export default null;\n');
    const accepted = await f.commit('采纳任务');
    const history = await taskStore.create({
        id: 'archived-task', repoHash: repoHash(f.repo), kind: 'code-change', title: '历史任务', instruction: '完成功能',
        sourceRef: 'main', sourceSha: f.base, taskBranch: 'bl/task-archived', worktreePath: null, context: {},
        mode: 'direct', agent: 'codex', status: 'accepted', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:02Z',
        timeline: [{ ts: '2026-01-01T00:00:02Z', status: 'accepted', message: `已 squash 采纳至 main（${accepted.slice(0, 7)}）` }]
    });
    await taskStore.create({ ...history, id: 'lost-task', taskBranch: 'bl/task-lost', sourceRef: 'deleted-source',
        sourceSha: undefined, status: 'rejected', timeline: [] });

    await f.run('switch', '-q', '--orphan', 'standalone');
    await f.write('docs/index.md', '单独发布的文档。');
    const standalone = await f.commit('建立独立历史');
    await f.run('switch', '-q', 'main');

    const result = await buildProjectChronicle(f.repo, store, taskStore);
    assertGraph(result);
    const nested = result.nodes.find(node => node.ref === 'feature/nested')!;
    assert.deepEqual([nested.status, nested.mergedIntoRef, nested.mergeBaseSha], ['merged', 'integration', fork]);
    assert.ok(result.edges.some(edge => edge.kind === 'merge' && edge.fromId === nested.id &&
        result.nodes.find(node => node.id === edge.toId)?.sha === integrated));
    const task = result.nodes.find(node => node.evidence.taskId === 'archived-task')!;
    assert.deepEqual([task.status, task.sha, task.mergedIntoRef], ['accepted', accepted, 'main']);
    assert.deepEqual(task.evidence.comparePair, { baseRef: f.base, targetRef: accepted });
    const lost = result.nodes.find(node => node.evidence.taskId === 'lost-task')!;
    assert.equal(lost.status, 'archived');
    assert.equal(lost.evidence.comparePair, undefined);
    assert.match(result.fullMarkdown, /历史分支与提交已不可用/);
    const independent = result.nodes.find(node => node.sha === standalone)!;
    assert.deepEqual([independent.status, independent.impactCategory, independent.evidence.comparePair], ['active', 'docs', undefined]);
});
