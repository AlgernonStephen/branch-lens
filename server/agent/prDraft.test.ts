import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { PNG } from 'pngjs';
import { explainBranchDiff } from '../ai/diffExplain.js';
import { deferred } from '../test/deferred.js';
import { git, localBranchExists, repoHash } from '../git/tree.js';
import { saveBranchReport } from '../store/branchReportStore.js';
import { ConfigStore, writePrivateJson } from '../store/configStore.js';
import type { AgentTask, AnnotationResult, DiffExplanationResult, PrDraftRequest } from '../types.js';
import { generatePrDraft, type GeneratePrDraftDeps } from './prDraft.js';
import { TaskStore } from './taskStore.js';

const baseRef = 'baseline', targetRef = 'bl/task-Card-标题', cacheKey = 'a123456789abcdef';

async function fixture(t: TestContext) {
    const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'branch-lens-pr-')));
    const repo = path.join(temp, 'repo'), home = path.join(temp, 'home');
    const previousHome = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = home;
    t.after(async () => {
        if (previousHome === undefined) delete process.env.BRANCH_LENS_HOME;
        else process.env.BRANCH_LENS_HOME = previousHome;
        await rm(temp, { recursive: true, force: true });
    });
    const sourceDir = path.join(repo, 'server');
    await mkdir(sourceDir, { recursive: true });
    await git(repo, 'init', '-q', '-b', baseRef);
    async function revision(text: string, parent?: string) {
        await writeFile(path.join(sourceDir, 'banner.ts'), `export const banner = '${text}';\n`);
        await git(repo, 'add', '.');
        const tree = await git(repo, 'write-tree');
        return git(repo, '-c', 'user.name=测试', '-c', 'user.email=test@example.com',
            'commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', text);
    }
    const baseSha = await revision('旧标题');
    await git(repo, 'update-ref', 'HEAD', baseSha);
    await git(repo, 'switch', '-qc', targetRef);
    const targetSha = await revision('新标题', baseSha);
    await git(repo, 'update-ref', 'HEAD', targetSha, baseSha);
    await git(repo, 'switch', '-q', baseRef);

    const hash = repoHash(repo), cacheDir = path.join(home, 'cache', hash, cacheKey);
    const prefix = `/api/assets/cache/${hash}/${cacheKey}`;
    const viewport = { width: 320, height: 240 };
    const annotation: AnnotationResult = {
        cacheKey, cached: false, aiPowered: false, baseRef, targetRef, baseSha, targetSha,
        route: '/cards', viewport, imageSize: viewport, totalDiffRatio: 0.0312,
        baseImageUrl: `${prefix}/base.png`, targetImageUrl: `${prefix}/target.png`,
        diffImageUrl: `${prefix}/diff.png`, annotatedImageUrl: `${prefix}/annotated.png`,
        summary: '卡片外观已更新', highlights: ['首张卡片的标题居中'],
        regions: [{
            id: 3, box: { x: 0, y: 0, width: 32, height: 24 }, normBox: { x: 0, y: 0, width: 0.1, height: 0.1 },
            diffPixels: 12, diffRatio: 0.0156, category: '样式调整', title: '标题区域', description: '对齐方式变化',
            relatedFiles: [], domHints: []
        }],
        changedFiles: [], createdAt: '2026-01-01T00:00:00.000Z'
    };
    const store = new ConfigStore(), taskStore = new TaskStore();
    const task: AgentTask = {
        id: 'cards', repoHash: hash, kind: 'visual-fix', title: '调整\n  卡片标题', instruction: '标题居中',
        sourceRef: baseRef, taskBranch: targetRef, worktreePath: null, context: { route: '/cards', viewport },
        mode: 'direct', agent: 'codex', status: 'done', raceLabel: '方案 A',
        resultSummary: '统一了卡片标题的对齐方式。', notes: '请复核长标题。',
        changedFiles: [{ path: 'server/旧|标题.ts', status: 'M', additions: 4, deletions: 2, isFrontend: false }],
        verification: { passed: true, note: '目标标题已居中。', hitRegions: [3], sideEffects: [], annotation },
        createdAt: annotation.createdAt, updatedAt: annotation.createdAt
    };
    const draft = (req: PrDraftRequest, explainDiffFn?: GeneratePrDraftDeps['explainDiffFn']) =>
        generatePrDraft(sourceDir, req, { store, taskStore, explainDiffFn });
    return { repo, home, hash, cacheDir, store, taskStore, annotation, task, draft };
}


test('分支与已采纳任务草稿引用新鲜报告标题、验收要点及来源，遵循 builtin 与显式关闭开关', async t => {
    const f = await fixture(t);
    const report = await saveBranchReport(f.repo, { ref: targetRef, agentName: '开发助手', headline: '统一卡片对齐',
        attentionPoints: ['复核多行标题'], source: 'task' });
    const pair = await f.draft({ baseRef, targetRef });
    assert.equal(pair.title, report.headline);
    for (const content of [report.headline, report.agentName, '复核多行标题']) assert.ok(pair.markdown.includes(content));
    await f.taskStore.create({ ...f.task, status: 'accepted', taskBranchSha: report.headSha });
    await git(f.repo, 'branch', '-D', '--', targetRef);
    const taskDraft = await f.draft({ taskId: f.task.id });
    assert.equal(taskDraft.title, '调整 卡片标题');
    assert.match(taskDraft.markdown, /统一卡片对齐/);
    assert.match(taskDraft.markdown, /复核多行标题/);
    assert.doesNotMatch((await f.draft({ taskId: f.task.id, includeDiffExplain: false })).markdown, /开发助手/);
    await f.store.update({ ai: { explainSourceMode: 'builtin' } });
    assert.doesNotMatch((await f.draft({ taskId: f.task.id })).markdown, /开发助手/);
});

test('已完成任务优先使用持久化结果和批注，只为实际存在的 PNG 提供本地路径', async t => {
    const f = await fixture(t);
    await f.taskStore.create(f.task);
    await mkdir(f.cacheDir, { recursive: true });
    await writeFile(path.join(f.cacheDir, 'annotated.png'), PNG.sync.write(new PNG(f.annotation.imageSize)));
    const draft = await f.draft({ taskId: f.task.id });
    assert.equal(draft.title, '调整 卡片标题');
    assert.deepEqual([draft.taskId, draft.baseRef, draft.targetRef], [f.task.id, baseRef, targetRef]);
    assert.deepEqual(draft.changedFiles, f.task.changedFiles);
    for (const detail of ['视觉验收通过', '目标标题已居中', '命中区域：3', '副作用：无', '/cards', '320 × 240', '3.12%']) {
        assert.ok(draft.verificationSummary?.includes(detail), detail);
    }
    for (const content of [
        `# ${draft.title}`, '## 变更摘要', '方案 A', f.task.resultSummary!, f.task.notes!,
        '## 视觉验收与对比', '目标标题已居中', '命中区域：3', '副作用：无', '/cards', '320 × 240', '3.12%',
        '首张卡片的标题居中', '## 改动文件清单（1 个文件）', '| 后端 | M | server/旧\\|标题.ts | +4 / -2 |',
        '- [ ] 类型检查', '- [x] 视觉验收', '- [ ] 已复核改动影响面'
    ]) assert.ok(draft.markdown.includes(content), content);
    assert.deepEqual(draft.assets.map(a => a.kind), ['annotated', 'diff', 'base', 'target']);
    for (const asset of draft.assets) {
        assert.equal(asset.url, f.annotation[`${asset.kind}ImageUrl`]);
        assert.ok(draft.markdown.includes(`[${asset.label}](${asset.url})`));
        if (asset.kind === 'annotated') assert.equal(asset.filePath, path.join(f.cacheDir, 'annotated.png'));
        else assert.ok(!('filePath' in asset));
    }
    assert.ok(!draft.markdown.includes(f.home));
    assert.ok(!('savedPath' in draft));
    assert.equal(new Date(draft.createdAt).toISOString(), draft.createdAt);
});

test('采纳后分支已删除，旧格式验收、改动文件和历史截图仍能生成草稿', async t => {
    const f = await fixture(t);
    await f.taskStore.create({ ...f.task, status: 'accepted', verification: f.annotation });
    await git(f.repo, 'branch', '-D', '--', targetRef);
    assert.equal(await localBranchExists(f.repo, targetRef), false);
    const draft = await f.draft({ taskId: f.task.id, baseRef, targetRef: '__working__' });
    assert.equal(draft.targetRef, targetRef);
    assert.deepEqual(draft.changedFiles, f.task.changedFiles);
    assert.ok(draft.markdown.includes(f.task.resultSummary!));
    assert.ok(draft.markdown.includes(f.annotation.summary));
    assert.match(draft.verificationSummary!, /待复核/);
    assert.ok(draft.markdown.includes('- [ ] 视觉验收通过'));
    assert.deepEqual(draft.assets.map(a => a.url),
        [f.annotation.annotatedImageUrl, f.annotation.diffImageUrl, f.annotation.baseImageUrl, f.annotation.targetImageUrl]);
    assert.ok(draft.assets.every(a => !('filePath' in a)));

    await f.taskStore.update(f.hash, f.task.id, { changedFiles: [] });
    assert.deepEqual((await f.draft({ taskId: f.task.id })).changedFiles, []);
});

test('任务缺少文件清单时从现存分支补全，并可显式选择另一份截图', async t => {
    const f = await fixture(t);
    await f.taskStore.create({ ...f.task, changedFiles: [], verification: {
        passed: false, hitRegions: [], sideEffects: f.annotation.regions, note: '标题影响了导航', annotation: f.annotation
    } });
    const key = 'bbbbbbbbbbbbbbbb';
    const annotation = { ...f.annotation, cacheKey: key, route: '/mobile', highlights: [] };
    for (const kind of ['base', 'target', 'diff', 'annotated'] as const) {
        annotation[`${kind}ImageUrl`] = f.annotation[`${kind}ImageUrl`].replace(cacheKey, key);
    }
    await writePrivateJson(path.join(f.home, 'cache', f.hash, key, 'result.json'), annotation);
    const draft = await f.draft({ taskId: f.task.id, annotationCacheKey: key });
    assert.deepEqual(draft.changedFiles.map(f => f.path), ['server/banner.ts']);
    assert.ok(draft.assets.every(a => a.url.includes(key)));
    for (const content of ['视觉验收未通过', '副作用：标题区域', '/cards', '/mobile', '  - 标题区域', '- [ ] 视觉验收通过']) {
        assert.ok(draft.markdown.includes(content), content);
    }
});

test('分支对组合 Git 差异、讲解与缓存截图，讲解失败仍返回草稿', async t => {
    const f = await fixture(t);
    await writePrivateJson(path.join(f.cacheDir, 'result.json'), f.annotation);
    const explanation: DiffExplanationResult = {
        cacheKey: 'cccccccccccccccc', cached: false, aiPowered: false, baseRef, targetRef,
        baseSha: f.annotation.baseSha, targetSha: f.annotation.targetSha, files: [], createdAt: f.annotation.createdAt,
        overview: '更新卡片接口。标题可以为空。', contractChanges: ['标题字段改为可选'], risks: ['旧调用需复核']
    };
    const explain = t.mock.fn<NonNullable<GeneratePrDraftDeps['explainDiffFn']>>(async () => explanation);
    const pair = { baseRef, targetRef, annotationCacheKey: cacheKey };
    const draft = await f.draft({ ...pair, includeDiffExplain: true }, explain);
    assert.deepEqual(explain.mock.calls[0].arguments, [f.repo, baseRef, targetRef, f.store, false]);
    assert.equal(draft.title, '更新卡片接口');
    assert.ok(!('taskId' in draft));
    assert.deepEqual(draft.changedFiles, [{ path: 'server/banner.ts', status: 'M', additions: 1, deletions: 1, category: 'backend', isFrontend: false }]);
    for (const content of [explanation.overview, '## 关键代码与契约变化', ...explanation.contractChanges, ...explanation.risks,
        '## 视觉验收与对比', f.annotation.diffImageUrl, '- [ ] 视觉验收通过']) assert.ok(draft.markdown.includes(content), content);

    explain.mock.mockImplementation(async () => { throw new Error('讲解服务暂时不可用'); });
    const fallback = await f.draft(pair, explain);
    assert.equal(explain.mock.callCount(), 2);
    assert.deepEqual(fallback.changedFiles, draft.changedFiles);
    assert.deepEqual(fallback.assets, draft.assets);
    assert.ok(fallback.title.includes(targetRef));
    assert.ok(!fallback.markdown.includes('## 关键代码与契约变化'));
    await f.draft({ ...pair, includeDiffExplain: false }, explain);
    assert.deepEqual((await f.draft({ baseRef, targetRef: '__working__' }, explain)).changedFiles, []);
    assert.equal(explain.mock.callCount(), 2);

    await f.store.update({ ai: { provider: 'none' } });
    const local = await f.draft({ baseRef, targetRef });
    assert.match(local.markdown, /共改动 1 个文件/);
    assert.deepEqual(local.changedFiles, draft.changedFiles);
});

test('并发保存各自的 Markdown，文件名仅含安全字符且权限为 0600', async t => {
    const f = await fixture(t);
    const req = { baseRef, targetRef, saveArtifact: true, includeDiffExplain: false };
    const drafts = await Promise.all([f.draft(req), f.draft(req)]);
    const dir = path.join(f.home, 'projects', f.hash, 'pr-drafts');
    assert.notEqual(drafts[0].savedPath, drafts[1].savedPath);
    for (const draft of drafts) {
        const file = draft.savedPath!;
        assert.equal(path.dirname(file), dir);
        assert.match(path.basename(file), /^[a-z0-9_-]+-\d+\.md$/);
        assert.equal((await stat(file)).mode & 0o777, 0o600);
        assert.equal(await readFile(file, 'utf8'), draft.markdown);
    }
    assert.equal((await readdir(dir)).length, 2);
});

test('请求校验返回 400，找不到任务或显式指定的批注缓存返回 404', async t => {
    const f = await fixture(t);
    const pair = { baseRef, targetRef };
    for (const req of [
        {}, { taskId: '' }, { taskId: '../cards' }, { baseRef }, { targetRef },
        { taskId: 'cards', baseRef }, { taskId: 'cards', targetRef }, { ...pair, taskId: null },
        { ...pair, baseRef: 42 }, { ...pair, targetRef: '' }, { ...pair, baseRef: 'a..b' },
        { taskId: 'cards', ...pair, targetRef: '--help' }, { ...pair, annotationCacheKey: '../cache' },
        { ...pair, annotationCacheKey: 'A123456789abcdef' }, { ...pair, annotationCacheKey: [cacheKey] },
        { ...pair, includeDiffExplain: 'false' }, { ...pair, saveArtifact: 1 }
    ]) await assert.rejects(f.draft(req as PrDraftRequest), { name: 'HttpError', status: 400 });
    await assert.rejects(f.draft({ taskId: 'missing' }), { name: 'HttpError', status: 404 });
    await f.taskStore.create(f.task);
    for (const source of [pair, { taskId: f.task.id }]) {
        await assert.rejects(f.draft({ ...source, annotationCacheKey: cacheKey }), { name: 'HttpError', status: 404 });
    }
});

test('默认快速草稿在慢速 AI 返回前生成文件和视觉验收清单，缓存完成后直接复用', { timeout: 8000 }, async t => {
    const f = await fixture(t);
    await f.store.update({ ai: { provider: 'openai', apiKey: 'fixture-key', explainSourceMode: 'builtin' } });
    await writePrivateJson(path.join(f.cacheDir, 'result.json'), f.annotation);
    const modelStarted = deferred(), modelResponse = deferred<Response>();
    const fetch = t.mock.method(globalThis, 'fetch', async () => {
        modelStarted.resolve();
        return modelResponse.promise;
    });
    const request = { baseRef, targetRef, annotationCacheKey: cacheKey };

    const pending = await f.draft(request);
    assert.deepEqual([pending.aiExplainStatus, pending.aiPending, pending.diffExplain], ['pending', true, undefined]);
    assert.equal(fetch.mock.callCount(), 0);
    assert.deepEqual(pending.changedFiles.map(file => file.path), ['server/banner.ts']);
    assert.match(pending.markdown, /共改动 1 个文件，新增 1 行，删除 1 行/);
    assert.match(pending.markdown, /卡片外观已更新/);
    assert.match(pending.markdown, /## 自检清单/);

    const flight = explainBranchDiff(f.repo, baseRef, targetRef, f.store);
    await modelStarted.promise;
    const inFlight = await f.draft({ ...request, fastMode: true });
    assert.deepEqual([inFlight.aiExplainStatus, inFlight.aiPending], ['in-flight', true]);
    assert.equal(inFlight.markdown, pending.markdown);
    modelResponse.resolve(Response.json({ choices: [{ message: { content: JSON.stringify({
        overview: '卡片展示使用新标题。', contractChanges: ['更新标题字段'], risks: [], files: []
    }) } }] }));
    const explanation = await flight;
    const ready = await f.draft(request);
    assert.deepEqual([ready.aiExplainStatus, ready.aiPending, ready.diffExplain], ['ready', false, { ...explanation, cached: true }]);
    assert.match(ready.markdown, /卡片展示使用新标题/);
    assert.match(ready.markdown, /更新标题字段/);
    assert.equal(fetch.mock.callCount(), 1);
});

test('快速草稿使用本地统计并校验 fastMode，显式关闭仍调用同步讲解', async t => {
    const f = await fixture(t);
    await f.store.update({ ai: { provider: 'none', explainSourceMode: 'builtin' } });
    const request = { baseRef, targetRef };
    const draft = await f.draft(request);
    assert.deepEqual([draft.aiExplainStatus, draft.aiPending], ['static', false]);
    assert.match(draft.markdown, /共改动 1 个文件/);
    await assert.rejects(f.draft({ ...request, fastMode: 'true' as unknown as boolean }), /fastMode.*布尔值/);
    const explain = t.mock.fn(async () => explainBranchDiff(f.repo, baseRef, targetRef, f.store));
    await f.draft({ ...request, fastMode: false }, explain);
    assert.equal(explain.mock.callCount(), 1);
    await f.draft({ ...request, fastMode: true }, explain);
    assert.equal(explain.mock.callCount(), 1);
});
