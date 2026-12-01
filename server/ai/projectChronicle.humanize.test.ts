import assert from 'node:assert/strict';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createApp } from '../app.js';
import { cleanUserPrompt } from '../agent/conversationFiles.js';
import { TaskStore } from '../agent/taskStore.js';
import { repoHash } from '../git/tree.js';
import { saveBranchReport } from '../store/branchReportStore.js';
import { chronicleCacheFile, chronicleNodeCacheFile } from '../store/chronicleStore.js';
import { lookupChronicleNodeCache, updateChronicleNodeCache } from '../store/chronicleNodeCache.js';
import { ConfigStore } from '../store/configStore.js';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import type { ChronicleGranularity, ChronicleNode, ProjectChronicle } from '../types.js';
import { chronicleTitleWithTag } from './chronicleHumanizer.js';
import { buildProjectChronicle, type BuildChronicleOptions } from './projectChronicle.js';

test('BL-QA-26 对话清洗去掉已闭合和尾部未闭合代码围栏，保留行内代码和中文', () => {
    const prompt = [
        '请修改 `server/ai/chronicle.ts` 中的行为。',
        '```ts', 'export const skipped = true;', '```',
        '检查 `refName` 的回退逻辑。',
        '~~~typescript', 'const skippedAgain = 2;', '~~~~',
        '这段中文保留，孤立反引号也应清掉 `',
        '````typescript', '```', 'const tail = 3;'
    ].join('\r\n');
    const cleaned = cleanUserPrompt(prompt);
    assert.equal(cleaned, '请修改 server/ai/chronicle.ts 中的行为。 检查 refName 的回退逻辑。 这段中文保留，孤立反引号也应清掉');
    assert.doesNotMatch(cleaned, /[`~]|skipped|typescript|tail/);
    assert.equal(cleanUserPrompt('```code``` 仍是同一行的标识符'), 'code 仍是同一行的标识符');
    assert.equal(cleanUserPrompt('保留说明\n```ts'), '保留说明');
});

type InputNode = {
    id: string; ref: string; rawTitle: string; summary: string; hasRecordedRequirement: boolean; requirementOrigin?: string;
    status: string; impactCategory: string; changedFilesCount: number; changedFiles: string[]; commitMessages: string[];
    fileDistribution: Record<string, number>;
};
type InputPhase = { id: string; title: string; nodes: { title: string; subtitle?: string; summary: string }[] };

const route = '/api/repo/chronicle?granularity=branch';
const aiConfig = { provider: 'openai', apiKey: 'test-key' } as const;
const aiTitle = '整理开发改动';
const aiSummary = '将相关改动归到同一处，审阅时更容易找到。';
const aiPhaseSummary = '这阶段把原来的分支树整理了一遍，现在打开页面就能顺着主干看到各分支的来龙去脉。';
const aiPoints = ['集中查看改动'];
const input = (prompt: string): { nodes?: InputNode[]; phases?: InputPhase[] } =>
    JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
const inputNodes = (prompt: string) => input(prompt).nodes ?? [];
const aiRows = (nodes: InputNode[], title = aiTitle) => nodes.map(({ id }) => ({
    id, title, summary: aiSummary, improvements: aiPoints
}));
const phaseRows = (phases: InputPhase[], summary = aiPhaseSummary) => phases.map(({ id }) => ({ id, summary }));
const aiResponse = (init?: RequestInit, title?: string) => {
    const { nodes, phases } = input(JSON.parse(String(init?.body)).messages[0].content);
    return Response.json({ choices: [{ message: { content: JSON.stringify(phases ?
        { phases: phaseRows(phases) } : { nodes: aiRows(nodes!, title) }) } }] });
};

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
}

async function fixture(t: TestContext) {
    const f = await reportFixture(t);
    testEnv(t, 'BRANCH_LENS_DSH_HOME', path.join(f.dir, 'dsh'));
    testEnv(t, 'BRANCH_LENS_CODEX_HOME', path.join(f.dir, 'codex'));
    const store = new ConfigStore(), tasks = new TaskStore();
    await store.update({ ai: { provider: 'none' } });
    return {
        ...f, store, tasks,
        build: (granularity: ChronicleGranularity, options?: BuildChronicleOptions, refresh = false) =>
            buildProjectChronicle(f.repo, store, tasks, refresh, granularity, options)
    };
}

function assertFallbackSummary(node: ChronicleNode) {
    assert.doesNotMatch(node.summary, /本次涉及|记录了|\d+\s*个(?:改动文件|提交)/);
    assert.ok(!node.summary.startsWith(node.title), node.summary);
}

test('无密钥与仅 Agent 模式清洗 Git 标题，保留原文、标签和真实需求标记', async t => {
    const f = await fixture(t);
    const subjects = [
        'feat(web): 将分支树升级为默认全屏居中',
        'perf(tree): use git diff --name-only instead of reading every patch',
        'release: v0.2.0 — multi-branch review and AI chronicle'
    ];
    const shas: string[] = [];
    for (const [index, subject] of subjects.entries()) {
        await f.write('web/View.tsx', `export const version = ${index};\n`);
        shas.push(await f.commit(subject));
    }
    await f.run('tag', 'v0.2.0');
    await f.run('branch', 'dev/agent-integration', f.base);
    await f.run('switch', '-qc', 'feat/slim-topbar');
    await f.write('web/Topbar.tsx', 'export default null;\n');
    await f.commit('feat(web): add slim topbar');
    await f.run('switch', '-q', 'main');
    const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('不应调用外部 AI'); });

    for (const mode of ['agent-first', 'agent-only'] as const) {
        await f.store.update({ ai: { provider: 'openai', apiKey: mode === 'agent-only' ? 'test-key' : '', explainSourceMode: mode } });
        const result = await f.build('commit');
        for (const [i, sha] of shas.entries()) {
            const node = result.nodes.find(node => node.id === 'trunk:' + sha)!;
            assert.equal(node.rawTitle, subjects[i]);
            assert.match(node.title, [/分支树升级/, /^优化改动文件识别性能$/, /发布版本.*v0\.2\.0/][i]);
            assert.equal(node.summary, '改动涉及 View.tsx。');
            assertFallbackSummary(node);
        }
        const bare = result.nodes.find(node => node.ref === 'dev/agent-integration')!;
        assert.deepEqual([bare.title, bare.rawTitle], ['分支迭代：agent-integration', 'dev/agent-integration']);
        assert.equal(bare.summary, '对应项目的阶段调整，展开详情可查看提交记录。');
        assertFallbackSummary(bare);
        const branch = result.nodes.find(node => node.ref === 'feat/slim-topbar')!;
        assert.deepEqual([branch.title, branch.rawTitle], ['新增顶部工具栏', 'feat/slim-topbar']);
        assert.ok(result.nodes.every(node => node.hasRecordedRequirement === false));
        assert.deepEqual([result.aiPowered, result.aiEnriching, result.aiPendingCount], [false, false, 0]);
    }
    assert.equal(fetch.mock.callCount(), 0);
});

test('本地历程清理需求编号和重复动词，按提交区分核心文件', async t => {
    const f = await fixture(t);
    const samples = [
        ['feat(server): REQ-002 新增账单计算', '新增账单计算'],
        ['style(web): [#123] 微调账单列表间距', '微调账单列表间距'],
        ['REQ-014: fix(server): 防止税额重复舍入', '防止税额重复舍入'],
        ['fix(server): 采用统一的金额精度', '采用统一的金额精度'],
        ['chore(server): 开启本地审计', '开启本地审计'],
        ['docs: 记录发票修订流程', '记录发票修订流程'],
        ['feat(health): expose uptime and build revision in health endpoint (#208)', '新增健康检查'],
        ['feat(api): add package endpoint', '新增接口']
    ];
    const shas: string[] = [];
    for (const [index, [subject]] of samples.entries()) {
        await f.write(index === 1 ? 'server/billing/ordersService.ts' : 'server/billing/billingEngine.ts',
            `export const revision = ${index};\n`);
        shas.push(await f.commit(subject));
    }
    const result = await f.build('commit');
    assert.equal(result.aiPowered, false);
    for (const [i, sha] of shas.entries()) {
        const node = result.nodes.find(item => item.id === 'trunk:' + sha)!;
        assert.equal(node.title, samples[i][1]);
        assert.equal(node.rawTitle, samples[i][0]);
        assert.equal(node.summary, '改动涉及 ' + (i === 1 ? 'ordersService.ts' : 'billingEngine.ts') + '。');
        assertFallbackSummary(node);
    }
    const node = result.nodes.find(item => item.id === 'trunk:' + shas[0])!;
    const tagged = { ...node, branchMeta: { commitCount: 1, tagNames: ['v0.2.0'] } };
    assert.equal(chronicleTitleWithTag('修复账单 (#17 并更新默认流程', tagged, 22), '修复账单…（v0.2.0）');
    assert.equal(chronicleTitleWithTag('调整 billingEngine.ts 的税率', tagged, 22), '调整…（v0.2.0）');
    assert.equal(chronicleTitleWithTag('调整 server/billing/engine.ts 的税率', tagged, 22), '调整…（v0.2.0）');
    assert.equal(chronicleTitleWithTag('修复账单 (#17…', tagged, 22), '修复账单（v0.2.0）');
    assert.equal(chronicleTitleWithTag('修复账单......', tagged, 22), '修复账单…（v0.2.0）');
    assert.equal(chronicleTitleWithTag('修复账单 (#17)', tagged, 22), '修复账单 (#17)（v0.2.0）');

    await t.test('标题以不可分割的长英文词开头时保留可读前缀', () => {
        const title = 'abcdefghijklmnopqrstuvwxyz';
        assert.equal(chronicleTitleWithTag(title, node, 12), 'abcdefghijk…');
        assert.equal(chronicleTitleWithTag(title, tagged, 22), 'abcdefghijklm…（v0.2.0）');
    });
});

test('分支兜底摘要提炼两条次要改动，跳过合并和重复要点', async t => {
    const f = await fixture(t);
    await f.run('switch', '-qc', 'feat/billing');
    const subjects = [
        'feat: add preview',
        'fix: 修正账单状态提示。',
        'fix: guard webhook retries',
        'fix(webhook): handle API timeout',
        'fix: stop billing from looping',
        'merge: sync sidebar updates',
        '临时提交 2',
        'fix: handle uncategorized changes',
        'fix(billing): handle API timeout'
    ];
    for (const [index, subject] of subjects.entries()) {
        await f.write('server/billing/ledger.ts', `export const version = ${index};\n`);
        await f.commit(subject);
    }
    const { nodes } = await f.build('branch');
    const branch = nodes.find(node => node.ref === 'feat/billing')!;
    assert.equal(branch.title, '修复账单');
    assert.equal(branch.summary, '同时修复 Webhook 回调，并修正账单状态提示。');
    assertFallbackSummary(branch);
});

test('提交与工作区兜底摘要去重并列出最多三个具体模块', async t => {
    const f = await fixture(t);
    const paths = [
        'packages/dsh-plugin/src/index.ts', 'server/src/features/billing/invoice.ts', 'server/tests/Billing/ledger.test.ts',
        'server/utils/webhook.ts', 'web/src/features/components/settings/Panel.tsx'
    ];
    for (const file of paths) await f.write(file, 'export default 1;\n');
    const sha = await f.commit('fix: prevent stale changes in preview');
    for (const file of paths) await f.write(file, 'export default 2;\n');

    const { nodes } = await f.build('commit');
    const commit = nodes.find(node => node.sha === sha)!;
    assert.equal(commit.title, '修复预览');
    assert.match(commit.summary, /^改动涉及 .+\.ts[、。]/);
    const working = nodes.find(node => node.ref === '__working__')!;
    assert.equal(working.summary, '本地工作区有未提交改动，涉及 dsh-plugin、billing、webhook 模块。');
    for (const node of [commit, working]) assertFallbackSummary(node);

    await f.run('restore', '.');
    await f.write('web/View.tsx', 'export default null;\n');
    const withoutModule = (await f.build('commit')).nodes.find(node => node.ref === '__working__')!;
    assert.equal(withoutModule.summary, '本地有尚未提交的改动，可直接对比或继续调整。');
    assertFallbackSummary(withoutModule);
});

test('三种粒度润色并只修改呈现字段，保留对话原文和一手报告来源', async t => {
    const f = await fixture(t);
    const gitTitle = 'feat(web): add branch tree';
    await f.write('web/View.tsx', 'export default null;\n');
    const sha = await f.commit(gitTitle);
    await f.run('switch', '-qc', 'feat/report');
    await f.write('server/entry.ts', 'export default 1;\n');
    await f.commit('feat(server): add route');
    await saveBranchReport(f.repo, {
        ref: 'feat/report', headline: '补充分支服务', overview: '已补充分支服务说明。', requirementOrigin: '记录真实的服务接入任务。',
        agentName: '原始开发组'
    });
    await f.run('switch', '-q', 'main');

    const userPrompt = 'REQ-014: feat/typecheck 请运行 npm run typecheck 并修复影响发布的界面类型问题，保持用户已有的数据和操作路径。';
    const codexDir = path.join(f.dir, 'codex', 'sessions');
    await mkdir(codexDir, { recursive: true });
    const timestamp = '2025-01-01T10:00:00.000Z';
    await writeFile(path.join(codexDir, 'test.jsonl'), [
        { type: 'session_meta', timestamp, payload: { id: 'fixture-codex', cwd: f.repo } },
        { type: 'event_msg', timestamp, payload: { type: 'user_message', message: userPrompt } }
    ].map(row => JSON.stringify(row)).join('\n') + '\n');

    const before = await f.build('requirement');
    const original = before.nodes.find(node => node.requirementMeta?.userPrompt === userPrompt)!;
    assert.equal(original.title, [...userPrompt].slice(0, 71).join('').trimEnd() + '…');
    assert.equal(original.requirementOrigin, userPrompt);
    await f.store.update({ ai: aiConfig });
    const seen: InputNode[][] = [];
    const enricher: BuildChronicleOptions['enricher'] = async prompt => {
        const { phases } = input(prompt);
        if (phases) return { phases: phaseRows(phases) };
        assert.match(prompt, /严禁编造需求/);
        const nodes = inputNodes(prompt);
        seen.push(nodes);
        return { nodes: aiRows(nodes) };
    };
    for (const granularity of ['branch', 'requirement', 'commit'] as const) {
        const result = await f.build(granularity, { enricher });
        assert.deepEqual([result.aiPowered, result.aiEnriching, result.aiPendingCount], [true, false, 0]);
        assert.ok(result.phases.filter(phase => phase.nodeIds.length).every(phase => phase.summary === aiPhaseSummary));
        const git = result.nodes.find(node => node.sha === sha && node.rawTitle === gitTitle)!;
        assert.deepEqual([git.title, git.summary, git.improvements, git.hasRecordedRequirement], [aiTitle, aiSummary, aiPoints, false]);
        assert.equal(git.origin.kind, 'ai-synthesis');
        const evidence = seen.at(-1)!.find(node => node.id === git.id)!;
        assert.ok(evidence.commitMessages.includes(gitTitle));
        assert.equal(evidence.changedFilesCount, 1);
        assert.deepEqual(evidence.changedFiles, ['web/View.tsx']);
        assert.deepEqual(evidence.fileDistribution, { frontend: 1 });
        assert.equal(evidence.requirementOrigin, undefined);
        if (granularity === 'requirement') {
            assert.equal(git.origin.conversationSource, 'git-inferred');
            const prior = before.nodes.find(node => node.requirementMeta?.userPrompt === userPrompt)!;
            const after = result.nodes.find(node => node.id === prior.id)!;
            assert.equal(after.title, prior.title);
            assert.equal(after.subtitle, aiTitle);
            assert.match(result.fullMarkdown, /- 具体改动：整理开发改动/);
            assert.equal(after.requirementOrigin, userPrompt);
            assert.deepEqual(after.requirementMeta, prior.requirementMeta);
            assert.deepEqual(after.origin, prior.origin);
            assert.equal(after.hasRecordedRequirement, true);
            assert.equal(seen.at(-1)!.find(node => node.id === prior.id)?.requirementOrigin, userPrompt);
        } else {
            const reported = result.nodes.find(node => node.ref === 'feat/report')!;
            assert.deepEqual([reported.title, reported.origin.kind, reported.origin.agentName, reported.hasRecordedRequirement],
                ['补充分支服务', 'agent-report', '原始开发组', true]);
            assert.ok(seen.at(-1)!.every(node => node.id !== reported.id));
        }
        assert.ok(result.nodes.filter(node => node.origin.kind === 'ai-synthesis').every(node => [...node.title].length <= 22));
    }
    await f.store.update({ ai: { ...aiConfig, explainSourceMode: 'builtin' } });
    const builtin = await f.build('branch', { enricher });
    const reported = builtin.nodes.find(node => node.ref === 'feat/report')!;
    assert.equal(reported.title, aiTitle);
    assert.deepEqual(reported.origin, { kind: 'agent-report', label: '开发 Agent 分支说明', agentName: '原始开发组',
        sourceChannel: 'cli', stale: false });
    assert.equal(reported.requirementOrigin, '记录真实的服务接入任务。');
});

test('已删除的 PR 支线保留本地标题并进入两种粒度的 AI 润色', async t => {
    const f = await fixture(t);
    await f.run('switch', '-qc', 'feat/pr-demo');
    await f.write('server/search.ts', 'export const searchable = true;\n');
    const tip = await f.commit('支持搜索结果筛选');
    await f.run('switch', '-q', 'main');
    await f.run('merge', '--no-ff', '-qm', 'Merge pull request #42 from org/feat/pr-demo', 'feat/pr-demo');
    const merge = await f.run('rev-parse', 'HEAD');
    await f.run('branch', '-d', 'feat/pr-demo');
    const id = 'merged:' + merge;

    for (const granularity of ['branch', 'commit'] as const) {
        const local = await f.build(granularity);
        const node = local.nodes.find(node => node.id === id);
        assert.ok(node);
        assert.equal(node.title, 'PR #42 · feat/pr-demo');
        assert.match(node.summary, /搜索结果筛选/);
    }

    await f.store.update({ ai: aiConfig });
    for (const granularity of ['branch', 'commit'] as const) {
        const candidates: InputNode[] = [];
        const result = await f.build(granularity, { enricher: async prompt => {
            if (input(prompt).phases) return { phases: [] };
            const nodes = inputNodes(prompt);
            candidates.push(...nodes);
            return { nodes: aiRows(nodes) };
        } });
        const candidate = candidates.find(node => node.id === id);
        assert.ok(candidate);
        assert.deepEqual([candidate.status, candidate.rawTitle, candidate.commitMessages],
            ['merged', 'PR #42 · feat/pr-demo', ['支持搜索结果筛选']]);
        const node = result.nodes.find(node => node.id === id);
        assert.ok(node);
        assert.deepEqual([node.title, node.summary, node.origin.kind, node.phaseId], [aiTitle, aiSummary, 'ai-synthesis', 'git-branches']);
        assert.deepEqual(node.evidence.comparePair, { baseRef: f.base, targetRef: tip });
    }
});

test('每批 15 个且最多两批并发，忽略未知、重复和字段异常的单项', async t => {
    const f = await fixture(t);
    await f.store.update({ ai: aiConfig });
    for (let i = 0; i < 30; i++) await f.run('branch', `dev/iteration-${i}`);
    const batchSizes: number[] = [];
    let active = 0, maxActive = 0, invalidId = '';
    const result = await f.build('branch', {
        enricher: async prompt => {
            if (input(prompt).phases) return { phases: [] };
            const nodes = inputNodes(prompt);
            batchSizes.push(nodes.length);
            maxActive = Math.max(maxActive, ++active);
            await setImmediate();
            active--;
            const rows = aiRows(nodes);
            if (nodes.length === 1) {
                invalidId = nodes[0].id;
                return { nodes: [{ id: invalidId, summary: '缺少标题和要点' }] };
            }
            return { nodes: [null, { ...rows[0], id: 'unknown-id' }, rows[0], { ...rows[0], title: '来自重复条目' }, ...rows.slice(1)] };
        }
    });
    assert.deepEqual(batchSizes, [15, 15, 1]);
    assert.equal(maxActive, 2);
    assert.equal(result.nodes.filter(node => node.title === aiTitle).length, 30);
    assert.equal(result.nodes.find(node => node.id === invalidId)?.origin.kind, 'git-static');
    assert.ok(result.nodes.every(node => node.title !== '来自重复条目'));
});

test('语义缓存只润色新增节点，节点全命中时仍生成阶段总结，完整缓存命中时不请求 AI', async t => {
    const f = await fixture(t);
    await f.store.update({ ai: aiConfig });
    await f.write('server/api.ts', 'export const api = 1;\n');
    const oldTip = await f.commit('feat(server): add API');
    await f.run('tag', 'v1.0', oldTip);
    const requested: string[][] = [];
    const requestedPhases: string[][] = [];
    const { promise: phaseGate, resolve: finishPhase } = deferred<void>();
    t.after(() => finishPhase());
    let nodeSignal: AbortSignal | undefined;
    let holdPhase = false;
    const phaseSignals: AbortSignal[] = [];
    const enricher: BuildChronicleOptions['enricher'] = async (prompt, signal) => {
        const { phases } = input(prompt);
        if (phases) {
            requestedPhases.push(phases.map(phase => phase.id));
            phaseSignals.push(signal);
            if (holdPhase) await phaseGate;
            return { phases: phaseRows(phases) };
        }
        nodeSignal = signal;
        const nodes = inputNodes(prompt);
        requested.push(nodes.map(node => node.id));
        return { nodes: aiRows(nodes) };
    };

    const file = chronicleNodeCacheFile(f.repo);
    const first = await f.build('branch', { enricher });
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.ok(nodeSignal);
    assert.equal(phaseSignals[0], nodeSignal);
    assert.equal(Object.keys(JSON.parse(await readFile(file, 'utf8'))).length, 2);
    assert.match(first.nodes.find(node => node.sha === oldTip)!.title, /v1\.0/);
    assert.deepEqual([first.aiPendingCount, first.aiPowered], [0, true]);

    await f.write('server/api.ts', 'export const api = 2;\n');
    const newSha = await f.commit('fix(server): update API');
    const second = await f.build('branch', { enricher });
    assert.equal(phaseSignals[1], nodeSignal);
    assert.deepEqual(requested[1], ['trunk:' + newSha]);
    assert.equal(second.nodes.find(node => node.sha === oldTip)?.title, first.nodes.find(node => node.sha === oldTip)?.title);

    await rm(chronicleCacheFile(f.repo, 'branch'));
    holdPhase = true;
    const nodeCacheOnly = await f.build('branch', { asyncEnrich: true, enricher });
    assert.equal(requested.length, 2);
    assert.deepEqual([nodeCacheOnly.aiEnriching, nodeCacheOnly.aiPendingCount, nodeCacheOnly.aiPowered], [true, 0, true]);
    assert.notEqual(nodeCacheOnly.phases[0].summary, aiPhaseSummary);
    assert.ok(nodeCacheOnly.phases[0].summary);
    finishPhase();
    const polished = await f.build('branch', { enricher });
    assert.equal(polished.phases[0].summary, aiPhaseSummary);
    assert.deepEqual(requestedPhases, [['git-history'], ['git-history'], ['git-history']]);
    assert.equal(requested.length, 2);
    const cached = await f.build('branch', { enricher });
    assert.equal(cached.cached, true);
    assert.equal(cached.phases[0].summary, aiPhaseSummary);
    assert.equal(requestedPhases.length, 3);

    await writeFile(file, '{');
    await rm(chronicleCacheFile(f.repo, 'branch'));
    const rebuilt = await f.build('branch', { enricher });
    assert.equal(rebuilt.aiPowered, true);
    assert.equal(requested[2].length, 3);
    assert.equal(Object.keys(JSON.parse(await readFile(file, 'utf8'))).length, 3);
});

test('节点缓存保留最近使用的 600 条记录', async t => {
    const f = await fixture(t);
    const file = chronicleNodeCacheFile(f.repo);
    const key = (i: number) => i.toString(16).padStart(64, '0');
    const update = { title: aiTitle, summary: aiSummary, improvements: aiPoints };
    await updateChronicleNodeCache(file, new Map(Array.from({ length: 600 }, (_, i) => [key(i), update])));
    await lookupChronicleNodeCache(file, [key(599)]);
    await updateChronicleNodeCache(file, new Map([[key(600), update]]));
    const stored = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(Object.keys(stored).length, 600);
    assert.equal(stored[key(598)], undefined);
    assert.equal(stored[key(599)].title, aiTitle);
    assert.equal(stored[key(600)].title, aiTitle);
});

test('大量完整提交只润色主干首尾、标签、分叉和合入锚点及非主干节点', async t => {
    const f = await fixture(t);
    await f.store.update({ ai: aiConfig });
    const trunk = [f.base];
    for (let i = 0; i < 25; i++) {
        await f.write('web/State.tsx', `export const state = ${i};\n`);
        trunk.push(await f.commit('feat(web): update state'));
    }
    await f.run('tag', 'v1.0', trunk[4]);
    await f.run('switch', '-qc', 'feat/child', trunk[10]);
    await f.write('server/child.ts', 'export default 1;\n');
    await f.commit('feat(server): add API');
    await f.run('switch', '-q', 'main');
    await f.run('merge', '-q', '--no-ff', '-m', '合入分支改动', 'feat/child');
    const merge = await f.run('rev-parse', 'HEAD');
    await f.write('server/child.ts', 'export default 2;\n');
    const tip = await f.commit('fix(server): update API');
    await f.write('web/State.tsx', 'export const state = 26;\n');

    const requested: string[] = [];
    const result = await f.build('commit', {
        enricher: async prompt => {
            if (input(prompt).phases) return { phases: [] };
            const nodes = inputNodes(prompt);
            requested.push(...nodes.map(node => node.id));
            return { nodes: aiRows(nodes) };
        }
    });
    assert.deepEqual(new Set(requested), new Set([
        ...[f.base, trunk[4], trunk[10], merge, tip].map(sha => 'trunk:' + sha), 'branch:feat/child', 'working'
    ]));
    const folded = result.nodes.find(node => node.sha === trunk[8])!;
    assert.equal(folded.origin.kind, 'git-static');
    assert.match(folded.title, /^新增前端界面$/);
    assert.equal(folded.rawTitle, 'feat(web): update state');
    assert.match(result.nodes.find(node => node.sha === trunk[4])!.title, /v1\.0/);
});

async function httpFixture(t: TestContext) {
    const f = await reportFixture(t);
    const server = createApp({ serverPort: 5517 });
    await server.taskRunner.ensureRecovered();
    await server.store.select(f.repo);
    await server.store.update({ ai: aiConfig });
    await f.write('web/View.tsx', 'export default null;\n');
    const sha = await f.commit('feat(web): add branch tree');
    async function get(refresh = false) {
        const response = await server.app.request(route + (refresh ? '&refresh=1' : ''));
        assert.equal(response.status, 200);
        return await response.json() as ProjectChronicle;
    }
    return { ...f, ...server, sha, get };
}

async function openEvents(app: ReturnType<typeof createApp>['app']) {
    const controller = new AbortController();
    const response = await app.request('/api/events', { signal: controller.signal });
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    assert.match((await reader.read()).value ?? '', /心跳/);
    return {
        async nextUpdate() {
            let data = '';
            while (!data.includes('\n\n')) {
                const next = await reader.read();
                assert.equal(next.done, false);
                data += next.value;
            }
            assert.match(data, /event: chronicle:update/);
            return JSON.parse(/^data: (.+)$/m.exec(data)![1]);
        },
        async close() {
            controller.abort();
            await reader.cancel();
        }
    };
}

test('HTTP 首屏先返回本地结果，相同请求共享后台任务，完成和失败均通过 SSE 收尾', { timeout: 15000 }, async t => {
    const f = await httpFixture(t);
    const events = await openEvents(f.app);
    const { promise: gate, resolve: finish } = deferred<void>();
    const fetch = t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
        await gate;
        return aiResponse(init);
    });
    try {
        const first = await f.get();
        assert.deepEqual([first.aiEnriching, first.aiPendingCount, first.aiPowered], [true, 2, false]);
        assert.equal(first.nodes.find(node => node.sha === f.sha)?.title, '新增分支树');
        assert.match(first.phases[0].summary, /分支树/);
        const duplicate = await f.get();
        assert.equal(duplicate.fingerprint, first.fingerprint);
        assert.equal(duplicate.aiEnriching, true);
        assert.equal(fetch.mock.callCount(), 1);

        finish();
        const expected = { repoHash: repoHash(f.repo), granularity: 'branch' };
        assert.deepEqual(await events.nextUpdate(), expected);
        const second = await f.get();
        assert.deepEqual([second.cached, second.aiEnriching, second.aiPendingCount, second.aiPowered], [true, false, 0, true]);
        assert.equal(second.nodes.find(node => node.sha === f.sha)?.title, aiTitle);
        assert.equal(second.phases[0].summary, aiPhaseSummary);
        assert.equal(fetch.mock.callCount(), 2);

        await f.write('web/View.tsx', 'export default 2;\n');
        const failingSha = await f.commit('fix(web): fix branch tree');
        fetch.mock.mockImplementation(async () => { throw new Error('测试服务不可用'); });
        const failedPreview = await f.get();
        assert.deepEqual([failedPreview.aiEnriching, failedPreview.aiPendingCount], [true, 1]);
        assert.deepEqual(await events.nextUpdate(), expected);
        const failed = await f.get();
        assert.deepEqual([failed.aiEnriching, failed.aiPendingCount, failed.aiPowered], [false, 0, true]);
        assert.equal(failed.nodes.find(node => node.sha === failingSha)?.title, '修复分支树');
        assert.match(failed.aiFallbackReason ?? '', /AI 服务整理失败/);
        assert.equal(fetch.mock.callCount(), 4);
    } finally {
        finish();
        await events.close();
        await f.closeChronicleEnrichment();
    }
    assert.equal(f.bus.subscriberCount, 0);
});

test('HTTP 主动刷新取消旧任务，关闭服务取消并回收其待完成请求', { timeout: 15000 }, async t => {
    const f = await httpFixture(t);
    const { promise: started, resolve: onStarted } = deferred<AbortSignal>();
    const { promise: oldResponse, resolve: finishOld } = deferred<void>();
    const { promise: nextResponse, resolve: finishNext } = deferred<void>();
    const events = await openEvents(f.app);
    const fetch = t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
        onStarted(init!.signal!);
        await oldResponse;
        return aiResponse(init, '较早的后台结果');
    });
    try {
        assert.equal((await f.get()).aiEnriching, true);
        const oldSignal = await started;
        fetch.mock.mockImplementation(async (_url: unknown, init?: RequestInit) => {
            await nextResponse;
            return aiResponse(init, '用户主动重新梳理');
        });
        const refreshed = await f.get(true);
        assert.equal(oldSignal.aborted, true);
        assert.equal(refreshed.aiEnriching, true);
        assert.ok(refreshed.aiPendingCount! > 0);
        finishNext();
        assert.deepEqual(await events.nextUpdate(), { repoHash: repoHash(f.repo), granularity: 'branch' });
        finishOld();
        const savedRefresh = await f.get();
        assert.equal(savedRefresh.cached, true);
        assert.ok(savedRefresh.nodes.every(node => node.title === '用户主动重新梳理'));

        await f.write('web/View.tsx', 'export default 3;\n');
        await f.commit('fix(web): update branch tree');
        const { promise: running, resolve: onRunning } = deferred<AbortSignal>();
        fetch.mock.mockImplementation(async (_url: unknown, init?: RequestInit) => {
            const signal = init!.signal!;
            onRunning(signal);
            await new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
            throw new Error('测试请求应取消');
        });
        assert.equal((await f.get()).aiEnriching, true);
        const closingSignal = await running;
        await f.closeChronicleEnrichment();
        assert.equal(closingSignal.aborted, true);
        const saved = JSON.parse(await readFile(chronicleCacheFile(f.repo, 'branch'), 'utf8')) as ProjectChronicle;
        assert.ok(saved.nodes.every(node => node.title === '用户主动重新梳理'));
        const nodeCache = JSON.parse(await readFile(chronicleNodeCacheFile(f.repo), 'utf8')) as Record<string, { title: string }>;
        assert.ok(Object.values(nodeCache).every(node => node.title === '用户主动重新梳理'));
    } finally {
        finishOld();
        finishNext();
        await events.close();
        await f.closeChronicleEnrichment();
    }
});
