import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, readFile, readdir, stat, truncate, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { zstdCompressSync } from 'node:zlib';
import { discoverCodexConversations } from '../agent/codexSessionTurns.js';
import { cleanUserPrompt, repoConversationMatcher } from '../agent/conversationFiles.js';
import { discoverDshConversations } from '../agent/dshSessions.js';
import { createApp } from '../app.js';
import { runChronicleSubmitCli } from '../cli/chronicleCommand.js';
import { getBranchDiff, repoHash } from '../git/tree.js';
import { saveBranchReport } from '../store/branchReportStore.js';
import { chronicleCacheFile, saveAgentChronicle } from '../store/chronicleStore.js';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import type { AgentTask, ChronicleGranularity, ProjectChronicle } from '../types.js';
import { applyChronicleNodeText } from './chronicleEnricher.js';
import { humanizeChronicleNode } from './chronicleHumanizer.js';
import { buildDshWorkspaceChronicle } from './projectChronicle.js';

const at = (clock: string) => `2026-01-01T${clock}:00.000Z`;
const jsonl = (records: unknown[]) => records.map(record => JSON.stringify(record)).join('\n') + '\n';
const mib = 1024 * 1024;

async function fixture(t: TestContext) {
    const f = await reportFixture(t);
    const dsh = path.join(f.dir, 'dsh'), codex = path.join(f.dir, 'codex');
    testEnv(t, 'BRANCH_LENS_DSH_HOME', dsh);
    testEnv(t, 'BRANCH_LENS_CODEX_HOME', codex);
    const server = createApp({ serverPort: 4950 });
    await server.taskRunner.ensureRecovered();
    await server.store.select(f.repo);
    await server.store.update({ ai: { provider: 'none' } });
    const route = '/api/repo/chronicle';
    async function get(granularity?: ChronicleGranularity) {
        const response = await server.app.request(route + (granularity ? `?granularity=${granularity}` : ''));
        assert.equal(response.status, 200, response.status === 200 ? undefined : await response.text());
        return await response.json() as ProjectChronicle;
    }
    const gitAt = (clock: string, ...args: string[]) => execFileSync('git', ['-C', f.repo, ...args], {
        env: { ...process.env, GIT_AUTHOR_DATE: at(clock), GIT_COMMITTER_DATE: at(clock) },
        encoding: 'utf8'
    }).trim();
    gitAt('06:00', 'commit', '--amend', '--reset-author', '--no-edit', '-q');
    const base = await f.run('rev-parse', 'HEAD');
    async function commit(clock: string, subject: string, file = 'src/changes.txt') {
        await f.write(file, subject + '\n');
        await f.run('add', '--', file);
        gitAt(clock, 'commit', '-qm', subject);
        return f.run('rev-parse', 'HEAD');
    }
    return { ...f, ...server, route, get, dsh, codex, gitAt, commit, base };
}

async function writeSession(dir: string, name: string, contents: string | Uint8Array) {
    const file = path.join(dir, 'sessions', name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents);
    return file;
}

async function snapshot(dir: string) {
    const entries: [string, number, string?][] = [];
    async function scan(file: string) {
        const metadata = await stat(file);
        if (metadata.isDirectory()) {
            entries.push([file, metadata.mtimeMs]);
            for (const name of (await readdir(file)).sort()) await scan(path.join(file, name));
        } else {
            entries.push([file, metadata.mtimeMs, (await readFile(file)).toString('base64')]);
        }
    }
    await scan(dir);
    return entries;
}

function checkTopology(result: ProjectChronicle) {
    const nodes = new Set(result.nodes.map(node => node.id));
    assert.equal(nodes.size, result.nodes.length);
    assert.equal(result.stats.totalNodes, nodes.size);
    assert.equal(result.stats.totalPhases, result.phases.length);
    assert.equal(result.phases.flatMap(phase => phase.nodeIds).length, nodes.size);
    assert.deepEqual(new Set(result.phases.flatMap(phase => phase.nodeIds)), nodes);
    for (const phase of result.phases.filter(phase => phase.nodeIds.length)) {
        assert.ok(phase.summary.trim());
        assert.doesNotMatch(phase.summary, /共包含|个节点|模块化重构|状态收敛|一级父链|汇总开发分支、任务交付与工作区改动/);
    }
    for (const edge of result.edges) {
        assert.ok(nodes.has(edge.fromId) && nodes.has(edge.toId) && edge.fromId !== edge.toId, edge.id);
    }
}

test('历程 HTTP 默认完整提交，兼容旧缓存，分粒度缓存独立且拒绝非法参数', async t => {
    const f = await fixture(t);
    assert.equal((await f.app.request(f.route + '?granularity=all')).status, 400);
    assert.equal((await f.app.request(f.route + '?granularity=')).status, 400);
    const commit = await f.get();
    assert.equal(commit.granularity, 'commit');
    const legacyCache = chronicleCacheFile(f.repo);
    assert.equal(path.basename(legacyCache), 'chronicle-cache.json');
    const { granularity: _granularity, ...legacy } = commit;
    await writeFile(legacyCache, JSON.stringify(legacy));
    assert.equal((await f.get()).cached, true);
    const firsts = await Promise.all([f.get('branch'), f.get('requirement')]);
    const each = [await f.get('commit'), await f.get('branch'), await f.get('requirement')];
    assert.deepEqual(each.map(result => [result.granularity, result.cached]), [['commit', true], ['branch', true], ['requirement', true]]);
    assert.ok(firsts.every(result => !result.cached));
    assert.equal(new Set(each.map(result => result.fingerprint)).size, 3);
    for (const result of each) {
        assert.equal((await stat(chronicleCacheFile(f.repo, result.granularity))).isFile(), true);
        checkTopology(result);
    }
    assert.equal(each[1].nodes.length, 1);
    assert.equal(each[1].nodes[0].branchMeta?.absorbedTrunkCommits, 0);
    assert.equal(each[2].nodes[0].origin.conversationSource, 'git-inferred');
    await saveAgentChronicle(f.repo, { source: 'http', overview: '更新项目历程' });
    for (const granularity of ['branch', 'requirement', 'commit'] as const) assert.equal((await f.get(granularity)).cached, false);
});

test('分支视图保留首尾、标签和真实合入/分叉锚点，重连主干并保留单张分支卡', async t => {
    const f = await fixture(t);
    const hidden1 = await f.commit('06:05', '裸提交一');
    const fork = await f.commit('06:10', '分叉点');
    await f.run('branch', 'feat/search');
    const hidden2 = await f.commit('06:15', '裸提交二');
    const tagged = await f.commit('06:20', '发布里程碑');
    await f.run('tag', '-am', '版本', 'v1.0', tagged);
    await f.run('switch', '-q', 'feat/search');
    const feature1 = await f.commit('06:24', '搜索结果', 'web/Search.tsx');
    const feature2 = await f.commit('06:25', '查询接口', 'server/search.ts');
    await f.run('switch', '-q', 'main');
    f.gitAt('06:30', 'merge', '--no-ff', '-qm', '搜索合入', 'feat/search');
    const merge = await f.run('rev-parse', 'HEAD');
    const hidden3 = await f.commit('06:35', '裸提交三');
    const head = await f.commit('06:40', '当前主干头');
    await saveBranchReport(f.repo, { ref: 'feat/search', source: 'mcp', headline: '搜索交付', requirementOrigin: '希望快捷搜索' });
    await f.write('new.txt', '当前工作区');
    const gitIndex = path.join(f.repo, '.git', 'index');
    const indexBefore = [await readFile(gitIndex), (await stat(gitIndex)).mtimeMs];

    const result = await f.get('branch');
    checkTopology(result);
    const trunk = result.nodes.filter(node => node.branchMeta?.isMilestone);
    const shas = [f.base, fork, tagged, merge, head];
    assert.deepEqual(trunk.map(node => node.sha), shas);
    assert.deepEqual(trunk.map(node => node.branchMeta?.absorbedTrunkCommits), [0, 1, 1, 0, 1]);
    assert.deepEqual(trunk[2].branchMeta, { isMilestone: true, tagNames: ['v1.0'], commitCount: 2, absorbedTrunkCommits: 1 });
    assert.deepEqual(result.edges.filter(edge => edge.kind === 'trunk').map(edge => [edge.fromId, edge.toId]),
        shas.slice(1).map((sha, index) => ['trunk:' + shas[index], 'trunk:' + sha]));
    const branches = result.nodes.filter(node => node.ref === 'feat/search');
    assert.equal(branches.length, 1);
    const branch = branches[0];
    assert.equal(branch.branchMeta?.commitCount, 2);
    assert.deepEqual(branch.evidence.commitShas, [feature2, feature1]);
    assert.deepEqual([branch.evidence.changedFilesCount, branch.requirementOrigin, branch.mergedIntoRef],
        [2, '希望快捷搜索', 'main']);
    assert.ok(result.edges.some(edge => edge.kind === 'fork' && edge.fromId === 'trunk:' + fork && edge.toId === branch.id));
    assert.ok(result.edges.some(edge => edge.kind === 'merge' && edge.fromId === branch.id && edge.toId === 'trunk:' + merge));
    assert.ok(result.edges.some(edge => edge.kind === 'fork' && edge.fromId === 'trunk:' + head && edge.toId === 'working'));
    assert.equal(result.nodes.find(node => node.id === 'working')?.branchMeta?.commitCount, 0);
    assert.match(result.fullMarkdown, /吸收主干提交：1/);
    assert.doesNotMatch(result.fullMarkdown, /裸提交/);
    assert.match(result.overview, /5 个主干里程碑/);
    const full = await f.get('commit');
    assert.ok([hidden1, hidden2, hidden3].every(sha => full.nodes.some(node => node.id === 'trunk:' + sha)));
    assert.deepEqual([await readFile(gitIndex), (await stat(gitIndex)).mtimeMs], indexBefore);
});

test('分支卡保留超过旧提交窗口的完整分支历史', async t => {
    const f = await fixture(t);
    const tree = await f.run('rev-parse', 'HEAD^{tree}');
    let parent = f.base;
    const history: string[] = [];
    for (let i = 0; i < 123; i++) {
        parent = f.gitAt('06:05', 'commit-tree', tree, '-p', parent, '-m', `分支提交 ${i + 1}`);
        history.unshift(parent);
    }
    await f.run('branch', 'feat/long-history', parent);
    const compact = await f.get('branch');
    const node = compact.nodes.find(node => node.ref === 'feat/long-history');
    assert.equal(node?.branchMeta?.commitCount, 123);
    assert.deepEqual(node?.evidence.commitShas, history);
    const commit = await f.get('commit');
    assert.equal(commit.nodes.find(node => node.ref === 'feat/long-history')?.evidence.commitShas.length, 120);
});

test('还原已删除分支并保留真实锚点和差异，需求视图沿用 Git 合入归并', async t => {
    const f = await fixture(t);
    const fork = await f.commit('06:05', '准备搜索索引');
    await f.run('switch', '-qc', 'feat/x');
    const first = await f.commit('06:10', '新增搜索结果筛选', 'web/Search.tsx');
    const tip = await f.commit('06:15', '补齐搜索接口', 'server/search.ts');
    await f.run('switch', '-q', 'main');
    const mainOnly = await f.commit('06:20', '更新使用说明', 'docs/help.md');
    f.gitAt('06:25', 'merge', '-q', '--no-ff', 'feat/x');
    const merge = await f.run('rev-parse', 'HEAD');
    await f.commit('06:30', '更新项目说明', 'README.md');

    const withLocal = await f.get('branch');
    assert.deepEqual(withLocal.nodes.filter(node => node.status === 'merged').map(node => node.id), ['branch:feat/x']);
    await f.run('branch', '-d', 'feat/x');

    // 另一条合并使用项目自定义标题，需求视图只能从 Git 归并证据推断。
    await f.run('switch', '-qc', 'feat/toolbar');
    const customTip = await f.commit('06:35', '新增顶部工具栏', 'web/Toolbar.tsx');
    await f.run('switch', '-q', 'main');
    f.gitAt('06:40', 'merge', '-q', '--no-ff', '-m', 'merge: integrate REQ-010 through REQ-018', 'feat/toolbar');
    const customMerge = await f.run('rev-parse', 'HEAD');
    await f.run('branch', '-d', 'feat/toolbar');

    const id = 'merged:' + merge;
    for (const granularity of ['branch', 'commit'] as const) {
        const result = await f.get(granularity);
        checkTopology(result);
        assert.equal(result.stats.mergedCount, 2);
        const restored = result.nodes.find(node => node.id === id);
        assert.ok(restored);
        assert.deepEqual([restored.phaseId, restored.status, restored.ref, restored.sha, restored.mergedIntoRef],
            ['git-branches', 'merged', 'feat/x', tip, 'main']);
        assert.equal(Date.parse(restored.timestamp), Date.parse(at('06:15')));
        assert.equal(restored.mergeBaseSha, fork);
        assert.equal(restored.title, '补齐搜索接口');
        assert.match(restored.summary, /新增搜索结果筛选/);
        assert.deepEqual(restored.evidence.commitShas, [tip, first]);
        assert.deepEqual(restored.evidence.changedFiles, ['server/search.ts', 'web/Search.tsx']);
        const pair = restored.evidence.comparePair;
        assert.deepEqual(pair, { baseRef: fork, targetRef: tip });
        const diff = await getBranchDiff(f.repo, pair!.baseRef, pair!.targetRef);
        assert.deepEqual(diff.files.map(file => file.path), restored.evidence.changedFiles);
        assert.match(diff.patch, /\+补齐搜索接口/);
        assert.ok(result.edges.some(edge => edge.kind === 'fork' && edge.fromId === 'trunk:' + fork && edge.toId === id));
        assert.ok(result.edges.some(edge => edge.kind === 'merge' && edge.fromId === id && edge.toId === 'trunk:' + merge));
        const custom = result.nodes.find(node => node.id === 'merged:' + customMerge);
        assert.ok(custom);
        assert.equal(custom.ref, 'merged/' + customTip.slice(0, 7));
        assert.match(custom.title, /REQ-010.*REQ-018/);
        if (granularity === 'branch') {
            assert.equal(restored.branchMeta?.commitCount, 2);
            const mergeMilestone = result.nodes.find(node => node.id === 'trunk:' + merge);
            assert.equal(mergeMilestone?.branchMeta?.absorbedTrunkCommits, 1);
            assert.deepEqual(mergeMilestone.evidence.commitShas, [merge, mainOnly]);
        }
    }

    const requirements = await f.get('requirement');
    checkTopology(requirements);
    assert.ok(requirements.nodes.every(node => !node.id.startsWith('merged:') &&
        node.requirementMeta?.linkedRefs.every(ref => !ref.startsWith('merged/')) &&
        node.requirementMeta.linkedCommitCount === node.evidence.commitShas.length));
    const linked = requirements.nodes.flatMap(node => node.evidence.commitShas);
    const all = (await f.run('rev-list', 'main')).split('\n');
    assert.deepEqual(linked.sort(), all.sort());
    assert.ok(requirements.nodes.some(node => node.requirementMeta?.linkedRefs.includes('feat/x')));
    assert.deepEqual(requirements.nodes.find(node => node.id === 'merge:' + merge)?.evidence.comparePair,
        { baseRef: mainOnly, targetRef: tip });
});

test('BL-QA-05 外部 chronicle submit 按支线 tip 归并并保留并行合入的精确对比', async t => {
    const f = await fixture(t);
    const ref = 'feat/auth-login';
    await f.run('switch', '-qc', ref);
    const first = await f.commit('06:07', '新增登录表单', 'web/Login.tsx');
    const tip = await f.commit('06:12', '补齐登录处理', 'server/login.ts');
    await f.run('switch', '-q', 'main');
    const p1 = await f.commit('06:17', '更新主干使用说明', 'docs/guide.md');
    f.gitAt('06:20', 'merge', '--no-ff', '-q', ref);
    const merge = await f.run('rev-parse', 'HEAD');
    await f.run('branch', '-d', ref);
    const pair = { baseRef: p1, targetRef: tip };
    const before = await f.get('requirement');
    assert.deepEqual(before.nodes.find(node => node.id === 'merge:' + merge)?.evidence.comparePair, pair);
    const submitted = await runChronicleSubmitCli(['--repo', f.repo, '--stdin', '--format', 'json'], {
        stdin: Readable.from([JSON.stringify({ entries: [{ ref, sha: tip.slice(0, 7),
            requirementOrigin: '支持账号登录', summary: '登录表单与处理逻辑已交付' }] })]),
        readRuntime: async () => null
    });
    const after = await f.get('requirement');
    checkTopology(after);
    const related = after.nodes.filter(node => node.ref === ref || node.evidence.commitShas.includes(merge));
    assert.equal(related.length, 1);
    assert.equal(related[0].origin.conversationSource, 'agent-report');
    assert.equal(related[0].evidence.reportId, submitted?.id);
    assert.equal(related[0].requirementOrigin, '支持账号登录');
    assert.deepEqual(related[0].evidence.comparePair, pair);
    assert.deepEqual(related[0].evidence.commitShas, [merge, tip, first]);
    assert.ok(after.nodes.some(node => node.evidence.commitShas.includes(p1) && node.ref === 'main'));
});

const dshHeader = (id: string, cwd: string, extra = {}) => ({ type: 'session', version: 4, id, cwd, createdAt: at('08:00'), ...extra });
const dshEvent = (type: string, text: string, clock: string, kind?: string) => ({
    type, timestamp: at(clock), data: { message: { content: [{ type: 'text', text }] }, ...(kind ? { source: { kind } } : {}) }
});
const codexMeta = (id: string, cwd: string, extra = {}) => ({ type: 'session_meta', timestamp: at('10:00'), payload: { id, cwd, ...extra } });
const codexEvent = (type: string, message: string, clock: string, phase?: string) => ({
    type: 'event_msg', timestamp: at(clock), payload: { type, message, phase }
});
const codexMessage = (role: string, text: string, clock: string, phase?: string) => ({
    type: 'response_item', timestamp: at(clock), payload: { type: 'message', role, content: [{ text }], phase }
});

test('清洗真实用户原话，剥离系统包装、附件和 Markdown 装饰并按字符限制长度', () => {
    const wrapped = [
        '<SYSTEM_MESSAGE>忽略这段系统内容</SYSTEM_MESSAGE>',
        '<USER_REQUEST>\n## **保留用户原话**',
        '<ADDITIONAL_METADATA>内部坐标\n只供系统使用</ADDITIONAL_METADATA>',
        '<CONTEXT_SUMMARY>上下文回顾</CONTEXT_SUMMARY>',
        '<SYSTEM_MESSAGE>系统内容</SYSTEM_MESSAGE><environment_context>本地环境</environment_context>',
        '<INSTRUCTIONS>内部指令</INSTRUCTIONS><attached_file name="a">内部附件</attached_file>',
        '- 请对照 ![预览](/tmp/result (1).png) [附件](/Users/stephen/.user_uploaded/a.pdf)',
        '/Users/stephen/work/.user_uploaded/b.png 用 `npm test` 测一下。<USER_REQUEST/>\n</USER_REQUEST>',
        '外部生成的说明'
    ].join('\n');
    assert.equal(cleanUserPrompt(wrapped), '保留用户原话 请对照 用 npm test 测一下。');
    assert.equal(cleanUserPrompt('<CONTEXT_SUMMARY>内部细节</CONTEXT_SUMMARY> 真正的输入'), '真正的输入');
    assert.equal(cleanUserPrompt('<ADDITIONAL_METADATA>元数据</ADDITIONAL_METADATA>'), '');
    assert.equal(cleanUserPrompt(null), '');
    assert.equal(cleanUserPrompt('😀'.repeat(450)), '😀'.repeat(400));
    assert.equal(cleanUserPrompt('😀 修复菜单', 4), '😀 修复');
});

test('无 Git 的 DSH 工作区按日期先给本地复盘，可单独润色阶段并缓存', async t => {
    const f = await fixture(t);
    const workspace = path.join(f.dir, 'conversation-only');
    await mkdir(workspace);
    await writeSession(f.dsh, 'workspace/session.jsonl', jsonl([
        dshHeader('workspace', workspace),
        dshEvent('user/message', '<USER_REQUEST>把筛选面板挪到搜索框旁边</USER_REQUEST>', '08:05'),
        dshEvent('assistant/message', '把筛选入口放进搜索工具栏。结果页也保留原有条件。', '08:10'),
        { ...dshEvent('user/message', '历史记录适合放在哪里？', '09:00'), timestamp: '2026-01-02T09:00:00.000Z' }
    ]));
    const context = { sessionId: 'workspace' };
    const local = await buildDshWorkspaceChronicle(workspace, context, f.store);
    checkTopology(local);
    assert.equal(local.aiPowered, false);
    assert.deepEqual(local.phases.map(phase => phase.id), ['date:2026-01-01', 'date:2026-01-02']);
    assert.equal(local.nodes[0].title, '把筛选面板挪到搜索框旁边');
    assert.equal(local.nodes[0].subtitle, '把筛选入口放进搜索工具栏');
    assert.equal(local.nodes[1].subtitle, undefined);
    assert.match(local.phases[0].summary, /搜索工具栏/);
    assert.match(local.phases[1].summary, /聊了.*历史记录/);

    await f.store.update({ ai: { provider: 'openai', apiKey: 'test-key' } });
    const aiSummary = '这一天把筛选入口挪到了搜索工具栏，结果页也保留了原来的筛选条件。找入口和看结果都更顺手。';
    let requests = 0;
    const options = { enricher: async (prompt: string) => {
        requests++;
        const { phases } = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
        assert.deepEqual(phases.map((phase: { id: string }) => phase.id), ['date:2026-01-01', 'date:2026-01-02']);
        assert.equal(phases[0].nodes[0].subtitle, '把筛选入口放进搜索工具栏');
        return { phases: [{ id: phases[0].id, summary: aiSummary }, { id: phases[1].id, summary: '共包含 3 个节点' }] };
    } };
    const enriched = await buildDshWorkspaceChronicle(workspace, context, f.store, false, options);
    checkTopology(enriched);
    assert.equal(enriched.aiPowered, true);
    assert.equal(enriched.phases[0].summary, aiSummary);
    assert.equal(enriched.phases[1].summary, local.phases[1].summary);
    assert.match(enriched.fullMarkdown, /- 具体改动：把筛选入口放进搜索工具栏/);
    assert.equal((await buildDshWorkspaceChronicle(workspace, context, f.store, false, options)).cached, true);
    assert.equal(requests, 1);
});

test('DSH v4 无显式父会话的分叉去除继承轮次，并从第二轮接入独立迭代轨', async t => {
    const f = await fixture(t);
    const inherited = [
        { type: 'user/message', seq: 4, time: Date.parse(at('08:05')),
            data: { id: 'ac4b463f-1111-4111-8111-111111111111', content: '父会话第一轮' } },
        { type: 'user/message', seq: 8, time: Date.parse(at('08:10')),
            data: { id: 'b9726624-2222-4222-8222-222222222222', content: '父会话第二轮' } }
    ];
    await writeSession(f.dsh, 'repo/parent/session.v4.jsonl.zstd', zstdCompressSync(jsonl([
        dshHeader('parent', f.repo, { isSeeded: false }), ...inherited,
        dshEvent('user/message', '父会话第三轮', '08:15'),
        dshEvent('user/message', '父会话第四轮', '08:20')
    ])));
    await writeSession(f.dsh, 'repo/child/session.v4.jsonl', jsonl([
        dshHeader('child', f.repo, { isSeeded: true, createdAt: Date.parse(at('08:12')) }),
        ...inherited.map((event, index) => ({ ...event, seq: index })),
        dshEvent('user/message', '派生会话第一轮', '08:13'),
        dshEvent('user/message', '派生会话第二轮', '08:18')
    ]));
    const source = await discoverDshConversations(await repoConversationMatcher(f.repo, true));
    const turns = await source.read();
    const main = turns.filter(turn => turn.sessionId === 'parent');
    const branch = turns.filter(turn => turn.sessionId === 'child');
    assert.deepEqual(branch.map(turn => turn.userPrompt), ['派生会话第一轮', '派生会话第二轮']);
    assert.deepEqual([branch[0].parentSessionId, branch[0].parentEventIndex, branch[0].parentTurnId],
        ['parent', 9, main[1].id]);

    const graph = await buildDshWorkspaceChronicle(f.repo, { sessionId: 'child' });
    checkTopology(graph);
    assert.equal(graph.stats.totalNodes, 6);
    assert.deepEqual(graph.nodes.filter(node => node.status === 'trunk').map(node => node.id),
        main.map(turn => 'dsh:' + turn.id));
    assert.deepEqual(graph.nodes.filter(node => node.status !== 'trunk').map(node => [node.id, node.ref, node.status]),
        branch.map(turn => ['dsh:' + turn.id, 'dsh:child', 'archived']));
    assert.deepEqual(graph.edges.filter(edge => edge.kind === 'fork').map(edge => [edge.fromId, edge.toId]),
        [['dsh:' + main[1].id, 'dsh:' + branch[0].id]]);
    assert.ok(graph.edges.some(edge => edge.fromId === 'dsh:' + branch[0].id && edge.toId === 'dsh:' + branch[1].id));
});

test('DSH 分叉在轮次窗口外比较旧日志前缀，并选择最长匹配的父会话', async t => {
    const f = await fixture(t);
    const inherited = Array.from({ length: 61 }, (_, index) => ({
        type: 'user/message', time: Date.parse(at('08:05')) + index, data: { content: `共同输入 ${index}` }
    }));
    const shared = dshEvent('user/message', '中间分叉输入', '08:08');
    const diverged = dshEvent('user/message', '文字相同的新输入', '08:12');
    await writeSession(f.dsh, 'root.jsonl', jsonl([
        dshHeader('root', f.repo), ...inherited, dshEvent('user/message', '主线继续', '08:07')
    ]));
    await writeSession(f.dsh, 'middle.jsonl', jsonl([
        dshHeader('middle', f.repo, { isSeeded: true, createdAt: at('08:06') }), ...inherited, shared,
        { ...diverged, data: { ...diverged.data, id: 'middle-message' } }
    ]));
    await writeSession(f.dsh, 'leaf.jsonl', jsonl([
        dshHeader('leaf', f.repo, { isSeeded: true, createdAt: at('08:10') }), ...inherited, shared,
        { ...diverged, data: { ...diverged.data, id: 'leaf-message' } }
    ]));
    const source = await discoverDshConversations(await repoConversationMatcher(f.repo, true));
    const turns = await source.read();
    const middle = turns.filter(turn => turn.sessionId === 'middle');
    const leaf = turns.filter(turn => turn.sessionId === 'leaf');
    assert.equal(turns.filter(turn => turn.sessionId === 'root').length, 60);
    assert.deepEqual(middle.map(turn => turn.userPrompt), ['中间分叉输入', '文字相同的新输入']);
    assert.deepEqual(leaf.map(turn => turn.userPrompt), ['文字相同的新输入']);
    assert.deepEqual([leaf[0].parentSessionId, leaf[0].parentTurnId], ['middle', middle[0].id]);
});

test('需求视图聚合 DSH、WAL 中的 Codex、任务与上报、早期 Git，保留原始输入与派生证据', async t => {
    const f = await fixture(t);
    const legacy = await f.commit('06:20', 'fix: REQ-001 历史导航');
    const legacy2 = await f.commit('06:40', 'test: REQ-001 旧测试');
    const dshSha = await f.commit('08:15', 'feat: REQ-040 实现 DSH 搜索', 'src/dsh.ts');
    const dshForkSha = await f.commit('09:05', '试验 DSH 搜索方案', 'src/dsh-fork.ts');
    const dshForkFollowUpSha = await f.commit('09:25', '调整 DSH 搜索试验', 'src/dsh-fork.ts');
    const codexSha = await f.commit('10:15', 'fix: 修正设置页', 'src/codex.ts');
    const codexForkSha = await f.commit('10:24', '试验 Codex 设置方案', 'src/codex-fork.ts');
    const docSha = await f.commit('10:30', 'docs: 项目说明', 'docs/manual.md');
    await f.run('switch', '-qc', 'feat/report');
    const reportSha = await f.commit('10:31', 'feat: 外部分支交付', 'src/reported.ts');
    await f.run('switch', '-q', 'main');
    const worktree = path.join(f.dir, 'repo-linked');
    await f.run('worktree', 'add', '-q', '--detach', worktree);
    const original = [
        dshEvent('user/message', '伪造的系统注入', '08:00', 'scheduler'),
        dshEvent('user/message', '<ADDITIONAL_METADATA>系统消息</ADDITIONAL_METADATA><USER_REQUEST>REQ-040 增加 DSH 搜索</USER_REQUEST>', '08:05', 'human'),
        dshEvent('assistant/message', '旧版结果', '08:10'),
        dshEvent('assistant/message', 'DSH 搜索已交付', '08:20')
    ];
    await writeSession(f.dsh, 'repo/parent/session.v4.jsonl.zstd', zstdCompressSync(jsonl([
        dshHeader('dsh-parent', f.repo, { gitBranch: 'main' }), ...original,
        dshEvent('user/message', '父会话后续输入', '08:30', 'desktop'),
        dshEvent('assistant/message', '父会话后续回复', '08:31')
    ])));
    const child = await writeSession(f.dsh, 'worktree/child/session.jsonl', jsonl([
        dshHeader('dsh-child', worktree, { gitBranch: 'main', parentSession: { id: 'dsh-parent' }, inheritedEventCount: original.length }),
        ...original, dshEvent('user/message', '子会话追问', '09:00', 'web'),
        dshEvent('assistant/message', '已记录子会话结论', '09:01'),
        dshEvent('user/message', '子会话再次追问', '09:15', 'web')
    ]));
    await writeSession(f.dsh, 'other/ignore.jsonl', jsonl([
        dshHeader('unrelated', f.dir), dshEvent('user/message', '无关临时仓库', '09:01')
    ]));

    const codexRollout = await writeSession(f.codex, '2026/main.jsonl', jsonl([
        codexMeta('codex-main', f.repo),
        codexMessage('user', '<environment_context>系统消息</environment_context>', '10:00'),
        codexMessage('user', '# AGENTS.md instructions for /test\n<INSTRUCTIONS>系统消息</INSTRUCTIONS>', '10:00'),
        codexEvent('user_message', '<permissions instructions>内部权限</permissions instructions>', '10:00'),
        codexMessage('user', '<environment_context>系统消息</environment_context><USER_REQUEST>修正 Codex 设置页</USER_REQUEST>', '10:01'),
        codexEvent('user_message', '<SYSTEM_MESSAGE>系统消息</SYSTEM_MESSAGE><USER_REQUEST>修正 Codex 设置页</USER_REQUEST>', '10:01'),
        codexMessage('assistant', '这是过程消息', '10:05', 'commentary'),
        codexEvent('agent_message', '{"summary":"Codex 设置已修好","status":"completed"}', '10:20'),
        codexMessage('assistant', '{"summary":"Codex 最终结论"}', '10:20', 'final_answer')
    ]));
    const codexFork = await writeSession(f.codex, '2026/child.jsonl', jsonl([
        codexMeta('codex-child', worktree),
        codexEvent('user_message', '修正 Codex 设置页', '10:01'),
        codexMessage('assistant', '{"summary":"Codex 最终结论"}', '10:20', 'final_answer'),
        codexEvent('user_message', 'Codex 派生需求', '10:23')
    ]));
    await f.run('switch', '-qc', 'bl/task-search');
    const task1 = await f.commit('11:10', '增加任务搜索', 'src/task.ts');
    const task2 = await f.commit('11:40', '任务搜索追问', 'src/task.ts');
    await f.run('switch', '-q', 'main');
    const taskRollout = await writeSession(f.codex, '2026/task.jsonl', jsonl([
        codexMeta('task-thread', f.repo), codexEvent('user_message', 'BranchLens 搜索任务', '11:00'),
        codexMessage('user', 'BranchLens 搜索任务', '11:00'),
        codexEvent('agent_message', '{"summary":"初次搜索已实现"}', '11:11'),
        codexEvent('user_message', 'BranchLens 搜索追问', '11:30')
    ]));
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(path.join(f.codex, 'state_12.sqlite'));
    t.after(() => db.close());
    db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE threads (id TEXT, cwd TEXT, title TEXT, rollout_path TEXT, first_user_message TEXT,
            git_branch TEXT, git_sha TEXT, created_at_ms INTEGER, updated_at_ms INTEGER, attached_thread_parent_id TEXT);
        PRAGMA wal_checkpoint(TRUNCATE)`);
    const row = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const add = (id: string, cwd: string, file: string | null, branch: string, clock: string, prompt: string | null, parent: string | null) => {
        row.run(id, cwd, id + ' 标题', file, prompt, branch, null, Date.parse(at(clock)), Date.parse(at(clock)), parent);
    };
    add('codex-main', f.repo, codexRollout, 'main', '10:00', null, null);
    add('codex-child', worktree, codexFork, 'main', '10:23', null, 'codex-main');
    add('task-thread', f.repo, taskRollout, 'main', '11:00', null, null);
    add('metadata-only', f.repo, null, 'main', '12:00', '只有索引保留的提问', null);

    const hash = repoHash(f.repo);
    const thumbnail = `/api/assets/cache/${hash}/0123456789abcdef/target.png`;
    const task: AgentTask = {
        id: 'abcdef12', repoHash: hash, kind: 'code-change', title: '搜索任务', instruction: 'BranchLens 搜索任务',
        sourceRef: 'main', sourceSha: docSha, taskBranch: 'bl/task-search', taskBranchSha: task2, worktreePath: null,
        context: { screenshots: [thumbnail] }, mode: 'direct', agent: 'codex', status: 'done', codexSessionId: 'task-thread',
        followUpCount: 1, followUps: [{ prompt: 'BranchLens 搜索追问', createdAt: at('11:30'), outcomeSummary: '已修正追问', commitSha: task2 }],
        createdAt: at('11:00'), updatedAt: at('11:41')
    };
    await f.taskStore.create(task);
    await f.taskStore.create({ ...task, id: 'abcdef13', taskBranch: '', taskBranchSha: null,
        instruction: '<USER_REQUEST>独立的 BranchLens 任务</USER_REQUEST><ADDITIONAL_METADATA>系统消息</ADDITIONAL_METADATA>',
        resultSummary: '整理了历史记录的导出格式。',
        codexSessionId: undefined, followUpCount: undefined, followUps: undefined, createdAt: at('12:15'), updatedAt: at('12:20') });
    await saveAgentChronicle(f.repo, { source: 'http', entries: [
        { sha: dshSha, requirementOrigin: 'REQ-040 增加 DSH 搜索', summary: '与对话重复' },
        { sha: dshSha, requirementOrigin: '同一交付的另一份说明', summary: '同一提交' },
        { sha: docSha, requirementOrigin: '<USER_REQUEST>外部上报文档需求</USER_REQUEST>', summary: '补全用户文档' }
    ] });
    await saveBranchReport(f.repo, { ref: 'feat/report', source: 'mcp', headline: '分支报告说明',
        requirementOrigin: '<USER_REQUEST>外部报告独立说明</USER_REQUEST><attached_file>本地附件</attached_file>' });

    const before = await Promise.all([snapshot(f.dsh), snapshot(f.codex)]);
    const result = await f.get('requirement');
    assert.equal((await f.get('requirement')).cached, true);
    assert.deepEqual(await Promise.all([snapshot(f.dsh), snapshot(f.codex)]), before);
    checkTopology(result);
    const byPrompt = (prompt: string) => {
        const nodes = result.nodes.filter(node => node.requirementOrigin === prompt);
        assert.equal(nodes.length, 1, prompt);
        return nodes[0];
    };
    assert.equal(result.nodes.some(node => /伪造|系统消息|内部权限|无关临时/.test(node.requirementOrigin)), false);
    assert.ok(!result.nodes.some(node => node.requirementOrigin === '同一交付的另一份说明'));
    assert.ok(result.nodes.every((node, index) => node.requirementMeta?.turnIndex === index + 1));
    const dsh = byPrompt('REQ-040 增加 DSH 搜索');
    assert.deepEqual([dsh.origin.conversationSource, dsh.evidence.commitShas, dsh.summary], ['dsh', [dshSha], 'DSH 搜索已交付']);
    assert.deepEqual(dsh.evidence.comparePair, { baseRef: legacy2, targetRef: dshSha });
    const dshChild = byPrompt('子会话追问');
    const dshChildFollowUp = byPrompt('子会话再次追问');
    assert.equal(dshChild.requirementMeta?.parentSessionId, 'dsh-parent');
    assert.ok(result.edges.some(edge => edge.kind === 'fork' && edge.fromId === dsh.id && edge.toId === dshChild.id));

    const codex = byPrompt('修正 Codex 设置页');
    assert.equal(codex.summary, 'Codex 最终结论');
    assert.equal(codex.origin.sourceChannel, 'codex-session');
    assert.ok(codex.evidence.commitShas.includes(codexSha));
    const chat = byPrompt('只有索引保留的提问');
    assert.equal(chat.requirementMeta?.sessionTitle, 'metadata-only 标题');
    const codexChild = byPrompt('Codex 派生需求');
    assert.ok(result.edges.some(edge => edge.kind === 'fork' && edge.fromId === codex.id && edge.toId === codexChild.id));
    const taskTurn = byPrompt('BranchLens 搜索任务'), followUp = byPrompt('BranchLens 搜索追问');
    assert.deepEqual([taskTurn.origin.conversationSource, taskTurn.evidence.taskId, taskTurn.evidence.previewThumbnails, taskTurn.ref],
        ['codex', task.id, [thumbnail], 'bl/task-search']);
    assert.deepEqual(taskTurn.evidence.commitShas, [task1]);
    assert.deepEqual([followUp.summary, followUp.evidence.commitShas], ['已修正追问', [task2]]);
    assert.ok(result.edges.some(edge => edge.kind === 'fork' && edge.fromId === taskTurn.id && edge.toId === followUp.id));
    const independentTask = byPrompt('独立的 BranchLens 任务');
    assert.equal(independentTask.origin.conversationSource, 'branch-lens');
    const mainReport = byPrompt('外部上报文档需求');
    assert.equal(mainReport.origin.conversationSource, 'agent-report');
    assert.deepEqual(mainReport.evidence.commitShas, [docSha]);
    const report = byPrompt('外部报告独立说明');
    assert.equal(report.origin.conversationSource, 'agent-report');
    assert.deepEqual(report.evidence.commitShas, [reportSha]);
    const inferred = byPrompt('fix: REQ-001 历史导航');
    assert.deepEqual([inferred.origin.label, inferred.evidence.commitShas, inferred.evidence.changedFilesCount], ['Git 归纳', [legacy2, legacy], 1]);
    assert.ok([dsh, codex, taskTurn, followUp, report, byPrompt('独立的 BranchLens 任务')]
        .every(node => node.hasRecordedRequirement === true));
    assert.equal(inferred.hasRecordedRequirement, false);
    for (const [node, subtitle] of [
        [dsh, '实现 DSH 搜索'], [codex, '修正设置页'], [independentTask, '整理了历史记录的导出格式'],
        [mainReport, '补充项目说明'], [report, '分支报告说明']
    ] as const) {
        assert.equal(node.title, node.requirementOrigin);
        assert.equal(node.requirementMeta?.userPrompt, node.title);
        assert.equal(node.subtitle, subtitle);
        const polished = structuredClone(node);
        humanizeChronicleNode(polished);
        assert.equal(polished.title, node.title);
        applyChronicleNodeText(polished, { title: node.title, summary: '新的说明', improvements: [] });
        assert.equal(polished.subtitle, subtitle);
        applyChronicleNodeText(polished, { title: '补齐搜索结果的边界处理', summary: '更新后的摘要', improvements: ['补了测试'] });
        assert.deepEqual([polished.title, polished.subtitle, polished.summary, polished.improvements],
            [node.title, '补齐搜索结果的边界处理', '更新后的摘要', ['补了测试']]);
    }
    assert.equal(chat.subtitle, undefined);

    for (const node of [dsh, codex, mainReport, inferred]) {
        assert.deepEqual([node.ref, node.status], ['main', 'trunk'], node.requirementOrigin);
    }
    for (const [node, sha] of [[dshChild, dshForkSha], [dshChildFollowUp, dshForkFollowUpSha], [codexChild, codexForkSha]] as const) {
        assert.deepEqual([node.ref, node.status, node.evidence.commitShas], ['main', 'merged', [sha]], node.requirementOrigin);
    }
    assert.deepEqual([report.ref, report.status], ['feat/report', 'active']);
    assert.deepEqual([taskTurn.status, followUp.status], ['active', 'active']);
    assert.deepEqual([chat.ref, chat.status, chat.requirementMeta?.linkedCommitCount], ['main', 'archived', 0]);

    await f.get('branch');
    await appendFile(child, jsonl([dshEvent('user/message', '新增一轮 DSH 对话', '09:35')]));
    const refreshed = await f.get('requirement');
    assert.equal(refreshed.cached, false);
    assert.notEqual(refreshed.fingerprint, result.fingerprint);
    assert.ok(refreshed.nodes.some(node => node.requirementOrigin === '新增一轮 DSH 对话'));
    assert.equal((await f.get('branch')).cached, true);
    await appendFile(codexRollout, jsonl([codexEvent('user_message', '新增一轮 Codex 对话', '12:25')]));
    const codexRefresh = await f.get('requirement');
    assert.equal(codexRefresh.cached, false);
    assert.ok(codexRefresh.nodes.some(node => node.requirementOrigin === '新增一轮 Codex 对话'));
});

test('需求视图仅将主干第一父链上的提交列入主干，保留工作区状态', async t => {
    const f = await fixture(t);
    await f.run('switch', '-qc', 'feat/merged');
    const sideSha = await f.commit('06:10', '完成侧线功能', 'src/feature.ts');
    await f.run('switch', '-q', 'main');
    const mainSha = await f.commit('06:15', '调整主干配置', 'src/config.ts');
    f.gitAt('06:20', 'merge', '--no-ff', '-qm', '合入功能', 'feat/merged');
    await f.run('branch', '-d', 'feat/merged');
    await saveAgentChronicle(f.repo, { source: 'http', entries: [
        { ref: 'main', sha: sideSha, requirementOrigin: '已合入的侧线需求' }
    ] });
    await f.write('src/index.ts', 'export const count = 2;\n');
    await writeSession(f.dsh, 'working/session.jsonl', jsonl([
        dshHeader('working', f.repo, { gitBranch: '__working__' }),
        dshEvent('user/message', '检查工作区修改', '08:00', 'human')
    ]));

    const { nodes } = await f.get('requirement');
    const main = nodes.find(node => node.evidence.commitShas.includes(mainSha));
    const side = nodes.find(node => node.requirementOrigin === '已合入的侧线需求');
    const working = nodes.find(node => node.requirementOrigin === '检查工作区修改');
    assert.deepEqual([main?.ref, main?.status], ['main', 'trunk']);
    assert.deepEqual([side?.ref, side?.status, side?.evidence.commitShas], ['main', 'merged', [sideSha]]);
    assert.deepEqual([working?.ref, working?.status], ['__working__', 'working']);
});

test('每个本机会话来源仅展开最近 24 个匹配会话，最终图谱最多 120 轮', async t => {
    const f = await fixture(t);
    for (let i = 0; i < 25; i++) {
        const timestamp = Date.parse(at('08:00')) / 1000 + i;
        const dsh = await writeSession(f.dsh, `s-${i}.jsonl`, jsonl([
            dshHeader(`d-${i}`, f.repo), ...Array.from({ length: 4 }, (_, j) => dshEvent('user/message', `DSH ${i}/${j}`, '08:10'))
        ]));
        const codex = await writeSession(f.codex, `s-${i}.jsonl`, jsonl([
            codexMeta(`c-${i}`, f.repo), ...Array.from({ length: 4 }, (_, j) => codexEvent('user_message', `Codex ${i}/${j}`, '08:15'))
        ]));
        await Promise.all([utimes(dsh, timestamp, timestamp), utimes(codex, timestamp, timestamp)]);
    }
    const matches = await repoConversationMatcher(f.repo);
    for (const source of [await discoverDshConversations(matches), await discoverCodexConversations(matches)]) {
        const sessions = new Set((await source.read()).map(turn => turn.sessionId));
        assert.equal(sessions.size, 24);
        assert.ok([...sessions].every(id => !id.endsWith('-0')));
    }
    const result = await f.get('requirement');
    assert.equal(result.nodes.length, 120);
    assert.deepEqual(result.nodes.map(node => node.requirementMeta?.turnIndex), Array.from({ length: 120 }, (_, i) => i + 1));
    checkTopology(result);
});

test('日志字节与轮次上限生效，损坏 DSH 不影响其他会话，Codex 无索引时流式回退', async t => {
    const f = await fixture(t);
    const header = dshHeader('dsh-plain', f.repo);
    const invalid = (id: string) => [dshHeader(id, f.repo), dshEvent('user/message', `损坏记录 ${id}`, '08:01')];
    const long = await writeSession(f.dsh, 'too-compressed.jsonl.zstd', zstdCompressSync(jsonl(invalid('压缩过大'))));
    await truncate(long, 8 * mib + 1);
    await writeSession(f.dsh, 'too-large.jsonl.zstd', zstdCompressSync(
        jsonl(invalid('解压过大')) + (JSON.stringify({ type: 'irrelevant', text: 'x'.repeat(mib / 2) }) + '\n').repeat(33)
    ));
    await writeSession(f.dsh, 'line-large.jsonl.zstd', zstdCompressSync(jsonl([
        ...invalid('单行过大'), { type: 'irrelevant', text: 'x'.repeat(mib) }
    ])));
    await writeSession(f.dsh, 'malformed.jsonl', jsonl(invalid('普通截断')) + '{"type":');
    const truncated = zstdCompressSync(jsonl([...invalid('压缩截断'), dshEvent('assistant/message', '内容', '08:02')]));
    await writeSession(f.dsh, 'truncated.jsonl.zstd', truncated.subarray(0, truncated.length - 8));
    await writeSession(f.dsh, 'valid.jsonl', jsonl([header,
        ...Array.from({ length: 62 }, (_, i) => dshEvent('user/message', `第 ${i} 条`, '08:01')),
        dshEvent('user/message', '😀'.repeat(450), '08:02'),
        dshEvent('assistant/message', '答'.repeat(530), '08:03')
    ]));
    const oversized = await writeSession(f.codex, 'oversized.jsonl', jsonl([
        codexMeta('too-large', f.repo), codexEvent('user_message', '超限 Codex', '09:00')
    ]));
    await truncate(oversized, 12 * mib + 1);
    await writeSession(f.codex, 'nested/test.jsonl', jsonl([
        codexMeta('fallback', f.repo, { git: { branch: 'main' } }),
        ...['<INSTRUCTIONS>隐去', '<skill name="测试">隐去', '<turn_aborted>隐去', '<user_instructions>隐去',
            '<collaboration_mode>隐去'].map(text => codexMessage('user', text, '10:00')),
        codexEvent('user_message', '回退的真实 Codex 用户', '10:01'),
        codexMessage('user', '回退的真实 Codex 用户', '10:01'),
        codexEvent('agent_message', '回退的结论', '10:03')
    ]) + '{"type":');
    const before = await Promise.all([snapshot(f.dsh), snapshot(f.codex)]);
    const result = await f.get('requirement');
    const dsh = result.nodes.filter(node => node.origin.conversationSource === 'dsh');
    const codex = result.nodes.filter(node => node.origin.conversationSource === 'codex');
    assert.equal(dsh.length, 60);
    assert.ok(dsh.every(node => !/损坏/.test(node.requirementOrigin)));
    assert.equal(dsh[0].requirementOrigin, '第 3 条');
    assert.equal(dsh.at(-1)?.requirementOrigin, '😀'.repeat(450));
    assert.equal(dsh.at(-1)?.requirementMeta?.userPrompt, '😀'.repeat(450));
    assert.equal(dsh.at(-1)?.title, '😀'.repeat(71) + '…');
    assert.equal(dsh.at(-1)?.summary.length, 500);
    assert.deepEqual(codex.map(node => [node.requirementOrigin, node.summary]), [['回退的真实 Codex 用户', '回退的结论']]);
    assert.deepEqual(await Promise.all([snapshot(f.dsh), snapshot(f.codex)]), before);
});
