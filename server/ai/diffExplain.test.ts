import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ConfigStore } from '../store/configStore.js';
import { saveBranchReport, deleteBranchReport } from '../store/branchReportStore.js';
import { analyzeBranchEvolution } from './branchAnalysis.js';
import { explainCodeDiffWithCodex } from './codexExplain.js';
import { testEnv } from '../test/reportFixture.js';
import { readCodexTraffic } from '../../test/fixtures/codexTraffic.js';
import { inspectRepo, repoHash } from '../git/tree.js';
import type { AiConfigInput, AiStreamEvent, DiffExplanationResult } from '../types.js';
import { deferred } from '../test/deferred.js';
import { cancelBackgroundFlights, runFlight } from './aiStreamFlight.js';
import type { callJsonLlmStream } from './providers.js';
import { explainBranchDiff, peekBranchDiffExplain } from './diffExplain.js';

async function fixture(t: TestContext) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-explain-'));
    const repo = path.join(root, 'repo'), home = path.join(root, 'home');
    const previous = process.env.BRANCH_LENS_HOME;
    const previousKey = process.env.OPENAI_API_KEY;
    process.env.BRANCH_LENS_HOME = home;
    delete process.env.OPENAI_API_KEY;
    t.after(async () => {
        if (previous === undefined) delete process.env.BRANCH_LENS_HOME;
        else process.env.BRANCH_LENS_HOME = previous;
        if (previousKey !== undefined) process.env.OPENAI_API_KEY = previousKey;
        await rm(root, { recursive: true, force: true });
    });
    const write = async (p: string, content: string) => {
        await mkdir(path.dirname(path.join(repo, p)), { recursive: true });
        await writeFile(path.join(repo, p), content);
    };
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    const api = 'server/users.ts', ui = 'web/src/App.tsx';
    await write(api, "export interface User {\n    name: string;\n    id: number;\n}\nexport function allUsers() { return []; }\nrouter.get('/users', allUsers);\n");
    await write(ui, "export const title = '用户';\n");
    git('init', '-q', '-b', 'main');
    git('add', '.');
    const sha = git('-c', 'user.name=测试', '-c', 'user.email=test@example.com', 'commit-tree', git('write-tree'), '-m', '基准');
    git('update-ref', 'refs/heads/main', sha);
    await write(api, "export interface User {\n    displayName: string;\n    id: string;\n}\nexport function allMembers() { return []; }\nrouter.get('/members', allMembers);\n");
    await write(ui, "export const title = '成员';\n");
    const store = new ConfigStore();
    const configure = async (ai: AiConfigInput) => store.save({ ...await store.read(), ai });
    await configure({ provider: 'openai', model: 'fixture' });
    const explain = (force = false) => explainBranchDiff(repo, 'main', '__working__', store, force);
    const cacheFile = (key: string) => path.join(home, 'diff-explain', repoHash(repo), key + '.json');
    return { repo, api, ui, store, configure, explain, write, cacheFile, sha, git };
}

test('无密钥时用实际路由和导出声明解读前后逻辑，校验磁盘命中、强制刷新及损坏缓存重算', async t => {
    const f = await fixture(t);
    const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('测试期间不应调用 AI'); });
    const first = await f.explain();
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(first.aiPowered, false);
    assert.equal(first.cached, false);
    assert.match(first.fallbackReason!, /未配置/);
    assert.match(first.overview, /2 个文件/);
    assert.match(first.contractChanges.join('\n'), /GET \/users/);
    assert.match(first.contractChanges.join('\n'), /GET \/members/);
    assert.match(first.contractChanges.join('\n'), /User\.name/);
    assert.match(first.contractChanges.join('\n'), /User\.displayName/);
    assert.match(first.contractChanges.join('\n'), /User\.id/);
    assert.match(first.risks.join('\n'), /allUsers/);
    const plain = first.plainSummary;
    assert.ok(plain?.headline);
    assert.match(plain.headline, /后台.*页面/);
    assert.ok(plain.highlights.length >= 1 && plain.highlights.length <= 4);
    assert.ok(plain.attentionPoints.length >= 1 && plain.attentionPoints.length <= 3);
    assert.deepEqual(new Set(plain.highlights.flatMap(card => card.relatedFiles ?? [])), new Set([f.api, f.ui]));
    const business = plain.highlights.find(card => card.relatedFiles?.includes(f.api))!;
    assert.match(business.whatChanged, /旧|原有/);
    assert.match(business.whatChanged, /新/);
    for (const text of [plain.headline, ...plain.attentionPoints, ...plain.highlights.flatMap(card => [card.title, card.whatChanged, card.userImpact])]) {
        assert.match(text, /\p{Script=Han}/u);
        assert.doesNotMatch(text, /server\/users\.ts|web\/src\/App\.tsx|allUsers|allMembers|User\.(?:name|displayName|id)|\/(?:users|members)/);
    }
    assert.equal(first.baseSha, f.sha);
    const api = first.files.find(file => file.path === f.api)!;
    assert.equal(api.category, 'backend');
    assert.match(api.beforeLogic, /allUsers/);
    assert.match(api.afterLogic, /allMembers/);
    assert.match(api.impact, /GET \/members/);
    for (const file of first.files) {
        assert.ok([file.summary, file.beforeLogic, file.afterLogic, file.impact, ...file.reviewPoints].every(s => /\p{Script=Han}/u.test(s)));
        assert.ok(file.reviewPoints.length > 0);
    }

    const file = f.cacheFile(first.cacheKey);
    assert.match(first.cacheKey, /^[0-9a-f]{16}$/);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), first);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const alias = await explainBranchDiff(f.repo, 'HEAD', '__working__', new ConfigStore());
    assert.deepEqual(alias, { ...first, baseRef: 'HEAD', cached: true });
    const refreshed = await f.explain(true);
    assert.equal(refreshed.cached, false);
    assert.equal(refreshed.cacheKey, first.cacheKey);
    assert.notEqual(refreshed.createdAt, first.createdAt);
    await writeFile(file, JSON.stringify({ ...first, files: [{ path: f.api }] }));
    const repaired = await f.explain();
    assert.equal(repaired.cached, false);
    assert.deepEqual(repaired.files, first.files);
});

test('静态总结区分空差异、维护工作和带权限的后台与页面数据变更', async t => {
    const f = await fixture(t);
    f.git('restore', '--', f.api, f.ui);
    const empty = (await f.explain()).plainSummary;
    assert.ok(empty);
    assert.match(empty.headline, /暂无.*差异/);
    assert.deepEqual(empty.highlights, []);
    assert.match(empty.attentionPoints.join(''), /无需额外回归/);
    assert.equal((await f.explain()).cached, true);

    await f.write('README.md', '使用说明\n');
    await f.write('tests/members.test.ts', 'export {};\n');
    const maintenance = (await f.explain()).plainSummary!;
    assert.match(maintenance.headline, /使用说明/);
    assert.match(maintenance.headline, /自动检查/);
    assert.match(maintenance.highlights.find(card => card.relatedFiles?.includes('tests/members.test.ts'))!.whatChanged, /增加/);

    const service = 'server/access.ts', client = 'web/src/api/members.ts';
    await f.write(service, "router.get('/members/list', requirePermission, listMembers);\n");
    await f.write(client, "export const list = () => fetch('/members/list');\n");
    const plain = (await f.explain()).plainSummary!;
    assert.match(plain.headline, /后台.*页面.*资料/);
    assert.doesNotMatch(plain.headline, /样式|页面展示/);
    const access = plain.highlights.find(card => card.category === '权限与安全')!;
    assert.deepEqual(new Set(access.relatedFiles), new Set([service, client]));
    assert.match(access.whatChanged, /新的办理入口/);
    assert.match(plain.attentionPoints.join(''), /有权限和无权限/);
    assert.ok(plain.attentionPoints.length <= 3);
});

test('原业务入口迁到另一个文件时，通俗总结仍将它视作已有入口', async t => {
    const f = await fixture(t);
    f.git('restore', '--', f.api, f.ui);
    const moved = 'server/members.ts';
    await rename(path.join(f.repo, f.api), path.join(f.repo, moved));
    const plain = (await f.explain()).plainSummary!;
    const card = plain.highlights[0];
    assert.deepEqual(new Set(card.relatedFiles), new Set([f.api, moved]));
    assert.match(card.whatChanged, /沿用|保留/);
    assert.doesNotMatch(card.whatChanged + card.userImpact, /撤下|停用|新的办理入口/);
});

test('无 AI Key 时按改动行数突出计费核心文件，保留次要权限检查提示', async t => {
    const f = await fixture(t);
    f.git('restore', '--', f.api, f.ui);
    f.git('switch', '-qc', 'fix/billing-tax-rounding');
    const billing = 'server/billing/billingEngine.ts', security = 'server/auth/securityMiddleware.ts';
    await f.write(security, 'export function requirePermission() {\n    return true;\n}\n\n');
    await f.write(billing, Array.from({ length: 28 }, (_value, i) =>
        `export const taxRoundingCase${i} = Math.round(${i} * 1.13 * 100) / 100;\n`).join(''));
    f.git('add', '.');
    f.git('-c', 'user.name=测试', '-c', 'user.email=test@example.com', 'commit', '-qm', '修复计费税额舍入');
    const result = await explainBranchDiff(f.repo, 'main', 'fix/billing-tax-rounding', new ConfigStore());
    assert.equal(result.aiPowered, false);
    assert.equal(result.files[0].path, billing);
    assert.match(result.overview, /billingEngine\.ts/);
    assert.match(result.plainSummary!.headline, /billingEngine\.ts/);
    assert.doesNotMatch(result.plainSummary!.headline, /权限|securityMiddleware/);
    assert.deepEqual(result.plainSummary!.highlights[0].relatedFiles, [billing, security]);
    assert.match(result.plainSummary!.attentionPoints.join(''), /核对各自能看到和办理的内容/);
});

test('未暂存内容继续编辑、同大小同时间戳的未跟踪文件改变都会使旧讲解失效', async t => {
    const f = await fixture(t);
    const untracked = 'scripts/seed.ts';
    const stamp = new Date('2026-01-01T00:00:00Z');
    await f.write(untracked, 'export const seed = 1;\n');
    await utimes(path.join(f.repo, untracked), stamp, stamp);
    const first = await f.explain();
    await f.write(f.ui, "export const title = '同事';\n");
    const second = await f.explain();
    assert.notEqual(second.targetSha, first.targetSha);
    assert.equal(second.cached, false);
    assert.match(second.files.find(file => file.path === f.ui)!.afterLogic, /同事/);
    await f.write(untracked, 'export const seed = 2;\n');
    await utimes(path.join(f.repo, untracked), stamp, stamp);
    const third = await f.explain();
    assert.notEqual(third.cacheKey, second.cacheKey);
    assert.match(third.files.find(file => file.path === untracked)!.afterLogic, /seed = 2/);
    const reverse = await explainBranchDiff(f.repo, '__working__', 'main', f.store);
    assert.match(reverse.files.find(file => file.path === untracked)!.afterLogic, /移除/);
});

test('模拟 Anthropic 中文讲解，规范化字段、过滤多报文件、补齐遗漏并复用磁盘缓存', async t => {
    const f = await fixture(t);
    const noKey = await f.explain();
    await f.configure({ provider: 'anthropic', model: 'fixture', apiKey: 'fixture-only' });
    await f.write('README.md', '配置说明\n');
    for (let i = 0; i < 6; i++) await f.write(`server/module${i}.ts`, 'export const startsHere = 1;\n' + '// 说明\n'.repeat(800) + '// 片段末尾标记\n');
    const modelFile = { path: f.api, category: 'config', summary: ' 调整成员接口 ', beforeLogic: '原入口读取用户。',
        afterLogic: '新入口读取成员。', impact: '调用方需要使用新入口。', reviewPoints: [' 检查调用方 ', '', 1, '检查调用方'] };
    const plain = {
        headline: '成员名单换了查询入口。',
        highlights: [
            { title: '查询名单', whatChanged: '以前从旧入口查找用户，现在从新入口查找成员。', userImpact: '仍使用旧入口的人可能查不到名单。', category: '体验与逻辑优化', relatedFiles: [f.api] },
            { title: '统一称呼', whatChanged: '页面上的用户改称成员。', userImpact: '查找名单时会看到新的称呼。', category: '体验与逻辑优化' }
        ],
        attentionPoints: ['核对名单是否齐全。']
    };
    const content = JSON.stringify({
        overview: ' 更新成员接口和页面文案 ', contractChanges: [' 使用新的入口 ', null], risks: [false, ' 旧入口仍可能被引用 '],
        files: [modelFile, { ...modelFile, path: '不存在.ts' }, { path: f.ui, summary: '缺少其余讲解字段' }],
        plainSummary: {
            headline: ` ${plain.headline} `, attentionPoints: [' 核对名单是否齐全。 '],
            highlights: [
                { ...plain.highlights[0], title: ' 查询名单 ', whatChanged: ` ${plain.highlights[0].whatChanged} `, userImpact: ` ${plain.highlights[0].userImpact} `,
                    relatedFiles: [` ${f.api} `, f.api, '不存在.ts', 'README.md'] },
                { ...plain.highlights[1], relatedFiles: ['不存在.ts'] }
            ]
        }
    });
    const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ content: [{ text: content }] }));
    const result = await f.explain();
    assert.equal(result.aiPowered, true);
    assert.equal(result.aiProvider, 'anthropic');
    assert.equal(result.aiModel, 'fixture');
    assert.equal(result.overview, '更新成员接口和页面文案');
    assert.deepEqual(result.plainSummary, plain);
    assert.equal(result.contractChanges[0], '使用新的入口');
    assert.match(result.contractChanges.join('\n'), /web\/src\/App\.tsx.*title/);
    assert.equal(result.risks[0], '旧入口仍可能被引用');
    assert.match(result.risks.join('\n'), /web\/src\/App\.tsx.*title/);
    assert.ok(!result.files.some(f => f.path === '不存在.ts'));
    assert.deepEqual(result.files.find(file => file.path === f.api), {
        ...modelFile, summary: '调整成员接口', category: 'backend', reviewPoints: ['检查调用方']
    });
    assert.match(result.files.find(file => file.path === f.ui)!.afterLogic, /成员/);
    assert.equal(result.files.length, 9);
    const request = JSON.parse(String(mock.mock.calls[0].arguments[1]?.body));
    assert.equal(request.max_tokens, 4096);
    const prompt = request.messages[0].content[0].text as string;
    assert.match(prompt, /plainSummary/);
    assert.match(prompt, /GET|allUsers/);
    assert.match(prompt, /-router\.get\('\/users', allUsers\)/);
    assert.match(prompt, /\+router\.get\('\/members', allMembers\)/);
    assert.ok(prompt.length < 14500);
    t.diagnostic(`实测提示词长度 ${prompt.length} 字符`);
    assert.doesNotMatch(prompt, /片段末尾标记|文件 README\.md/);
    const key = createHash('sha256').update(JSON.stringify(['v4', repoHash(f.repo), result.baseSha, result.targetSha, 'anthropic', 'fixture', true, 'agent-first'])).digest('hex').slice(0, 16);
    assert.equal(result.cacheKey, key);
    assert.deepEqual(await f.explain(), { ...result, cached: true });
    assert.equal(mock.mock.callCount(), 1);
    assert.equal((await f.explain(true)).cached, false);
    assert.equal(mock.mock.callCount(), 2);
    assert.notEqual(noKey.cacheKey, result.cacheKey);
    const file = f.cacheFile(key);
    await writeFile(file, JSON.stringify({ ...result, plainSummary: undefined }));
    const repaired = await f.explain();
    assert.equal(repaired.cached, false);
    assert.deepEqual(repaired.plainSummary, plain);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).plainSummary, plain);
    assert.equal(mock.mock.callCount(), 3);
});

test('AI 通俗总结缺失、不完整或卡片无效时只补齐通俗部分', async t => {
    const f = await fixture(t);
    const local = await f.explain();
    assert.ok(local.plainSummary);
    await f.configure({ provider: 'openai', model: 'fixture', apiKey: 'fixture-only' });
    const modelFile = { ...local.files.find(file => file.path === f.api)!, summary: '模型给出的成员入口说明' };
    const narrative = { overview: '模型概述了成员入口变动。', contractChanges: ['改用成员入口'], risks: ['旧入口需要迁移'], files: [modelFile] };
    const mock = t.mock.method(globalThis, 'fetch');
    const invalid = [undefined, { headline: '缺少清单', highlights: local.plainSummary.highlights },
        { ...local.plainSummary, highlights: [] }, { ...local.plainSummary, highlights: [{ ...local.plainSummary.highlights[0], category: '其他' }] }];
    for (const plainSummary of invalid) {
        mock.mock.mockImplementation(async () => Response.json({
            choices: [{ message: { content: JSON.stringify({ ...narrative, plainSummary }) } }]
        }));
        const result = await f.explain(true);
        assert.equal(result.aiPowered, true);
        assert.equal(result.overview, narrative.overview);
        assert.equal(result.contractChanges[0], narrative.contractChanges[0]);
        assert.equal(result.risks[0], narrative.risks[0]);
        assert.deepEqual(result.files.find(file => file.path === f.api), modelFile);
        assert.deepEqual(result.plainSummary, local.plainSummary);
    }
    assert.equal(mock.mock.callCount(), invalid.length);
});

test('服务错误与无效 JSON 返回静态讲解且不落盘，下次请求重试', async t => {
    const f = await fixture(t);
    const noKey = await f.explain();
    await f.configure({ provider: 'openai', model: 'fixture', apiKey: 'fixture-secret' });
    const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: 'fixture-secret' } }, { status: 503 }));
    const failed = await f.explain();
    assert.match(failed.fallbackReason!, /503/);
    assert.equal(failed.aiPowered, false);
    assert.notEqual(noKey.cacheKey, failed.cacheKey);
    assert.deepEqual(failed.files, noKey.files);
    assert.doesNotMatch(JSON.stringify(failed), /fixture-secret/);
    await assert.rejects(access(f.cacheFile(failed.cacheKey)), { code: 'ENOENT' });
    const retry = await f.explain();
    assert.equal(retry.cacheKey, failed.cacheKey);
    assert.equal(retry.cached, false);
    assert.equal(mock.mock.callCount(), 2);
    await f.configure({ provider: 'openai', model: 'another-fixture', apiKey: 'fixture-secret' });
    mock.mock.mockImplementation(async () => Response.json({ choices: [{ message: { content: '{' } }] }));
    const badJson = await f.explain();
    assert.match(badJson.fallbackReason!, /格式无效/);
    assert.notEqual(badJson.cacheKey, failed.cacheKey);
    assert.deepEqual(badJson.contractChanges, noKey.contractChanges);
    await assert.rejects(access(f.cacheFile(badJson.cacheKey)), { code: 'ENOENT' });
    assert.equal(mock.mock.callCount(), 3);
});

test('历史 AI 失败缓存自动失效，成功重试后用新结果覆盖', async t => {
    const f = await fixture(t);
    await f.configure({ provider: 'openai', apiKey: 'fixture-key' });
    const mock = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
    const oldResult = await f.explain();
    assert.equal(oldResult.aiPowered, false);
    assert.ok(oldResult.fallbackReason);
    const file = f.cacheFile(oldResult.cacheKey);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(oldResult));
    const peek = () => peekBranchDiffExplain(f.repo, 'main', '__working__', f.store);
    assert.equal((await peek()).status, 'idle');
    mock.mock.mockImplementation(async () => Response.json({
        choices: [{ message: { content: JSON.stringify({ overview: '恢复后更新成员接口。' }) } }]
    }));
    const result = await f.explain();
    assert.deepEqual([result.cacheKey, result.aiPowered, result.cached], [oldResult.cacheKey, true, false]);
    assert.equal(mock.mock.callCount(), 2);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), result);
    assert.equal((await peek()).status, 'cached');
    const unchanged = () => explainBranchDiff(f.repo, 'main', 'main', f.store);
    const staticResult = await unchanged();
    assert.deepEqual([staticResult.aiPowered, staticResult.fallbackReason], [false, undefined]);
    assert.equal((await unchanged()).cached, true);
    assert.equal(mock.mock.callCount(), 2);
});

test('差异讲解将模型思考转成状态，再流式输出有效 JSON 正文', async t => {
    const f = await fixture(t);
    await f.configure({ provider: 'openai', model: 'deepseek-reasoner', apiKey: 'fixture-key' });
    const answer = JSON.stringify({ overview: '更新成员接口。' });
    const frames = [{ reasoning_content: '检查路由' }, { reasoning_content: '想'.repeat(120) }, { content: answer }];
    t.mock.method(globalThis, 'fetch', async () => new Response(frames.map(delta =>
        'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n').join(''), {
        headers: { 'content-type': 'text/event-stream' }
    }));
    const events: AiStreamEvent<DiffExplanationResult>[] = [];
    const result = await explainBranchDiff(f.repo, 'main', '__working__', f.store, false, { onEvent: event => events.push(event) });
    assert.deepEqual(events.slice(2), [
        { type: 'status', message: 'AI 正在思考中…' },
        { type: 'status', message: 'AI 正在思考中（已思考 124 字）…' },
        { type: 'delta', text: answer }, { type: 'done', result, cached: false }
    ]);
    assert.deepEqual([result.aiPowered, result.overview], [true, '更新成员接口。']);
});


test('agent-first 优先当次外部说明，保留 Git 文件；重交、过期和删除及时生效，builtin 独立缓存', async t => {
    const f = await fixture(t);
    const ref = '__working__';
    const ai = { provider: 'openai', apiKey: 'fixture', model: 'test' } as const;
    await f.configure(ai);
    const http = t.mock.method(globalThis, 'fetch', async () => Response.json({
        choices: [{ message: { content: JSON.stringify({ overview: '来自 HTTP 的概述', files: [] }) } }]
    }));
    const report = await saveBranchReport(f.repo, { ref, source: 'mcp', agentName: '开发团队', overview: '可以查找成员。',
        contractChanges: ['返回成员'], risks: ['核对旧入口'], attentionPoints: ['查询一个成员'] });
    const fresh = await f.explain();
    assert.deepEqual([fresh.aiPowered, fresh.sourceKind, fresh.agentName, fresh.reportSource, fresh.reportStale, fresh.reportSha],
        [true, 'external-agent', '开发团队', 'mcp', false, report.headSha]);
    assert.deepEqual([fresh.reportMarkdown, fresh.overview, fresh.contractChanges, fresh.risks],
        [report.markdown, report.overview, report.contractChanges, report.risks]);
    assert.equal(fresh.plainSummary?.headline, report.headline);
    assert.ok(fresh.plainSummary?.highlights.length);
    assert.deepEqual(fresh.plainSummary.attentionPoints, ['查询一个成员']);
    assert.deepEqual(fresh.files.map(file => file.path), [f.api, f.ui]);
    assert.match(fresh.files[0].afterLogic, /allMembers/);
    assert.deepEqual(await f.explain(), { ...fresh, cached: true });
    const updated = await saveBranchReport(f.repo, { ref, headline: '改写同一版本的说明' });
    assert.equal((await f.explain()).plainSummary?.headline, updated.headline);
    assert.equal(http.mock.callCount(), 0);

    await f.configure({ ...ai, explainSourceMode: 'builtin' });
    const builtin = await f.explain();
    assert.equal(builtin.sourceKind, 'builtin-api');
    assert.equal(builtin.reportMarkdown, undefined);
    assert.equal(builtin.staleReport, undefined);
    assert.equal(builtin.explainSourceMode, 'builtin');
    await f.configure(ai);
    await f.write(f.ui, 'export const title = "已更新";\n');
    const fallback = await f.explain();
    assert.equal(fallback.sourceKind, 'builtin-api');
    assert.equal(fallback.reportStale, true);
    assert.equal(fallback.reportSha, updated.headSha);
    assert.equal(fallback.staleReport?.id, updated.id);
    assert.equal(fallback.staleReport?.currentHeadSha, fallback.targetSha);
    assert.deepEqual(await f.explain(), { ...fallback, cached: true });
    assert.equal(http.mock.callCount(), 2);
    await deleteBranchReport(f.repo, ref);
    assert.equal((await f.explain()).staleReport, undefined);
});

test('agent-only 对缺失和过期报告都只生成静态解读、分支摘要，HTTP 与 Codex 调用数均为零', async t => {
    const f = await fixture(t);
    const log = path.join(path.dirname(f.repo), 'traffic');
    testEnv(t, 'BRANCH_LENS_CODEX_BIN', path.resolve('test/fixtures/fake-codex.mjs'));
    testEnv(t, 'FAKE_CODEX_LOG_FILE', log);
    const http = t.mock.method(globalThis, 'fetch', async () => { throw new Error('不应调用 HTTP'); });
    const tree = await inspectRepo(f.repo), branch = tree.branches.find(b => b.isWorkingTree)!;
    for (const provider of ['openai', 'codex-agent'] as const) {
        await f.configure({ provider, apiKey: 'fixture', explainSourceMode: 'agent-only' });
        for (const stale of [false, true]) {
            if (stale) await saveBranchReport(f.repo, { ref: branch.ref, headSha: f.sha, headline: '旧版说明' });
            const diff = await f.explain(true);
            const branchAnalysis = await analyzeBranchEvolution(f.repo, branch, tree.branches, tree.baseBranch, f.store, true);
            for (const result of [diff, branchAnalysis]) {
                assert.deepEqual([result.sourceKind, result.aiPowered], ['static', false]);
                assert.match(result.fallbackReason!, stale ? /旧提交/ : /尚未收到/);
                assert.equal(result.reportStale, stale ? true : undefined);
                assert.equal(result.reportSha, stale ? f.sha : undefined);
            }
            assert.equal(diff.explainSourceMode, 'agent-only');
            assert.equal(diff.staleReport?.headline, stale ? '旧版说明' : undefined);
        }
        await deleteBranchReport(f.repo, branch.ref);
    }
    assert.equal(http.mock.callCount(), 0);
    await assert.rejects(readFile(log), { code: 'ENOENT' });
});

test('本机 Codex 无密钥只读握手、分支与差异 Schema、配置模型与推理强度、失败降级及进程回收', async t => {
    const f = await fixture(t);
    const dir = path.dirname(f.repo), log = path.join(dir, 'traffic'), script = path.join(dir, 'script.json');
    const orphan = path.join(dir, 'child.pid');
    testEnv(t, 'BRANCH_LENS_CODEX_BIN', path.resolve('test/fixtures/fake-codex.mjs'));
    testEnv(t, 'FAKE_CODEX_LOG_FILE', log);
    testEnv(t, 'FAKE_CODEX_SCRIPT_FILE', script);
    const resultJson = { overview: '只读引擎概述', contractChanges: [], risks: [], files: [] };
    await writeFile(script, JSON.stringify([
        { resultJson, orphanPidFile: orphan }, { resultJson: { summary: '只读分支摘要', highlights: ['已更新成员列表'], tags: ['逻辑调整'] } },
        { turnError: '模拟错误' }, { holdMs: 5000 }
    ]));
    await f.store.update({ ai: { provider: 'codex-agent' }, agent: { codexModel: 'test-codex', codexReasoningEffort: 'low' } });
    const external = await saveBranchReport(f.repo, { ref: '__working__', headline: '外部说明' });
    const tree = await inspectRepo(f.repo), branch = tree.branches.find(b => b.isWorkingTree)!;
    const analyze = () => analyzeBranchEvolution(f.repo, branch, tree.branches, tree.baseBranch, f.store);
    assert.equal((await f.explain()).sourceKind, 'external-agent');
    assert.equal((await analyze()).reportSha, external.headSha);
    await assert.rejects(readFile(log), { code: 'ENOENT' });

    // 工作区继续变化，agent-first 自动转用只读 Codex。
    await f.write(f.ui, 'export const title = "新成员";\n');
    const oldStatus = f.git('status', '--porcelain');
    const diff = await f.explain();
    assert.deepEqual([diff.sourceKind, diff.aiPowered, diff.aiModel, diff.agentName], ['builtin-agent', true, 'test-codex', 'Codex (本地只读 Agent)']);
    assert.equal(diff.overview, resultJson.overview);
    assert.equal(diff.staleReport?.headSha, external.headSha);
    assert.ok(diff.plainSummary?.highlights.length);
    assert.equal((await f.explain()).cached, true);
    const analysis = await analyze();
    assert.deepEqual([analysis.sourceKind, analysis.summary, analysis.usedScreenshots, analysis.reportStale], ['builtin-agent', '只读分支摘要', false, true]);
    await f.store.update({ ai: { model: 'custom-codex' } });
    const failed = await f.explain();
    assert.equal(failed.sourceKind, 'static');
    assert.equal(failed.aiPowered, false);
    assert.match(failed.fallbackReason!, /Codex/);
    assert.equal(failed.reportStale, true);
    await assert.rejects(explainCodeDiffWithCodex(f.repo, branch.ref, { paths: [], patch: '' },
        { model: 'test-codex', effort: 'low', timeoutMs: 2000 }), /Codex/);

    const traffic = await readCodexTraffic(log);
    const starts = traffic.filter(m => m.method === 'thread/start');
    assert.equal(starts.length, 4);
    for (const start of starts) {
        assert.equal(start.params.sandbox, 'read-only');
        assert.equal(start.params.approvalPolicy, 'never');
        assert.equal(start.params.config.model_reasoning_effort, 'low');
        assert.equal(start.params.cwd, f.repo);
        assert.deepEqual(start.argv, ['app-server', '--stdio']);
        assert.throws(() => process.kill(start.pid, 0), { code: 'ESRCH' });
    }
    const orphanPid = await readFile(orphan, 'utf8');
    assert.throws(() => process.kill(Number(orphanPid), 0), { code: 'ESRCH' });
    const turns = traffic.filter(m => m.method === 'turn/start');
    for (const turn of turns) {
        assert.equal(turn.params.approvalPolicy, 'never');
        assert.deepEqual(turn.params.sandboxPolicy, { type: 'readOnly', networkAccess: false });
        assert.equal(turn.params.effort, 'low');
    }
    assert.equal(turns[2].params.model, 'custom-codex');
    assert.match(turns[0].params.input[0].text, /allMembers/);
    assert.match(JSON.stringify(turns[0].params.outputSchema), /plainSummary/);
    assert.match(JSON.stringify(turns[1].params.outputSchema), /highlights/);
    assert.ok(traffic.some(m => m.method === 'thread/name/set' && m.params.name.startsWith('[枝镜解读] ')));
    assert.equal(f.git('status', '--porcelain'), oldStatus);
});

test('后台差异讲解向前台回放并续推同一次流，完成后探测命中磁盘缓存', { timeout: 8000 }, async t => {
    const f = await fixture(t);
    await f.configure({ provider: 'openai', apiKey: 'fixture-key', explainSourceMode: 'builtin' });
    const first = deferred(), attached = deferred(), finish = deferred();
    const answer = { overview: '更新成员接口。', contractChanges: [], risks: [], files: [] };
    const provider = t.mock.fn<typeof callJsonLlmStream>(async (_ai, _prompt, options) => {
        options?.onDelta?.('{"overview":');
        first.resolve();
        await finish.promise;
        options?.onDelta?.('"更新成员接口。"}');
        return answer;
    });
    const deps = { callJsonStreamFn: provider };
    const run = (options: Parameters<typeof explainBranchDiff>[5]) =>
        explainBranchDiff(f.repo, 'main', '__working__', f.store, false, { ...options, deps });
    const background = run({ priority: 'background', scopeKey: 'diff-fixture' });
    await first.promise;
    assert.equal((await peekBranchDiffExplain(f.repo, 'main', '__working__', f.store)).status, 'in-flight');
    const events: string[] = [];
    const foreground = run({ onEvent: event => {
        if (event.type === 'delta') {
            events.push(event.text);
            attached.resolve();
        } else events.push(event.type);
    } });
    await attached.promise;
    assert.equal(cancelBackgroundFlights('diff-fixture'), 0);
    assert.equal(provider.mock.callCount(), 1);
    finish.resolve();
    const [a, b] = await Promise.all([background, foreground]);
    assert.deepEqual(a, b);
    assert.deepEqual(events, ['status', 'status', '{"overview":', '"更新成员接口。"}', 'done']);
    const peek = await peekBranchDiffExplain(f.repo, 'main', '__working__', f.store);
    assert.deepEqual(peek, { status: 'cached', cached: { ...a, cached: true }, aiConfigured: true, cacheKey: a.cacheKey });
});

test('差异讲解被抢占后，迟到的供应商结果不落盘', { timeout: 8000 }, async t => {
    const f = await fixture(t);
    await f.configure({ provider: 'openai', apiKey: 'fixture-key', explainSourceMode: 'builtin' });
    const started = deferred<AbortSignal>(), finish = deferred();
    const peek = await peekBranchDiffExplain(f.repo, 'main', '__working__', f.store);
    const pending = explainBranchDiff(f.repo, 'main', '__working__', f.store, false, {
        priority: 'background', scopeKey: 'old', deps: { callJsonStreamFn: async (_ai, _prompt, options) => {
            started.resolve(options!.signal!);
            await finish.promise;
            return { overview: '迟到的结果', contractChanges: [], risks: [], files: [] };
        } }
    });
    const cancelled = assert.rejects(pending, { name: 'AbortError' });
    const signal = await started.promise;
    await runFlight('unrelated-foreground', {}, async () => {});
    assert.equal(signal.aborted, true);
    finish.resolve();
    await cancelled;
    await runFlight('cleanup-barrier', { priority: 'background', scopeKey: 'new' }, async () => {});
    await assert.rejects(access(f.cacheFile(peek.cacheKey)), { code: 'ENOENT' });
    assert.equal((await peekBranchDiffExplain(f.repo, 'main', '__working__', f.store)).status, 'idle');
});
