import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { PNG } from 'pngjs';
import { explainBranchDiff } from '../ai/diffExplain.js';
import { explainSpotlightBatch } from '../ai/spotlightExplain.js';
import type { callJsonLlmStream } from '../ai/providers.js';
import { repoHash, resolveRefToSha } from '../git/tree.js';
import { saveBranchReport } from '../store/branchReportStore.js';
import { ConfigStore } from '../store/configStore.js';
import { deferred } from '../test/deferred.js';
import { visualReportFixture } from '../test/visualReportFixture.js';
import type { AnnotationResult, BoundingBox, SpotlightBatchItemInput, VisualDiffReportPayload } from '../types.js';
import { buildVisualDiffReport, type VisualDiffReportDeps } from './visualDiffReport.js';

const refs = { baseRef: 'HEAD', targetRef: '__working__' };
const scope = { ...refs, route: '/settings' };
const frontend = 'web/src/report-fixture.tsx';
const backend = 'server/report-fixture.ts';

function png(width: number, height: number, gray = 255) {
    const image = new PNG({ width, height });
    for (let offset = 0; offset < image.data.length; offset += 4) {
        image.data.fill(gray, offset, offset + 3);
        image.data[offset + 3] = 255;
    }
    return PNG.sync.write(image);
}

const asImage: NonNullable<VisualDiffReportDeps['compress']> = async png => {
    const { width, height } = PNG.sync.read(png);
    return { dataUri: 'data:image/png;base64,' + png.toString('base64'), mimeType: 'image/png', width, height, byteLength: png.length };
};

function parseReport(html: string): VisualDiffReportPayload {
    return JSON.parse(/<script id="bl-report-data" type="application\/json">([^<]*)<\/script>/.exec(html)![1]);
}

const spotItems: SpotlightBatchItemInput[] = [
    { spotId: 1, kind: 'changed', label: '标题', elementA: { tag: 'h1', text: '旧标题', x: 16, y: 50, w: 80, h: 30 },
        elementB: { tag: 'h1', text: '新标题', selector: 'main h1' } },
    { spotId: 2, kind: 'added', label: '设置按钮', elementA: null,
        elementB: { tag: 'button', text: '打开设置', x: 10, y: 40, w: 30, h: 20 } }
];

async function fixture(t: TestContext, file = frontend) {
    const { repo, home } = await visualReportFixture(t, file);
    const store = new ConfigStore();
    await store.select(repo);
    await store.update({ ai: { provider: 'openai', apiKey: 'isolated-test-key', explainSourceMode: 'builtin' },
        repoConfig: { maxConcurrentInstances: 1 } });
    const start = t.mock.fn<VisualDiffReportDeps['pool']['start']>(async (_repo, ref) => ({
        id: ref, ref, sha: '', label: ref, status: 'ready', statusMessage: '', upstreamPort: null, proxyPort: null,
        previewUrl: ref === 'HEAD' ? 'http://127.0.0.1:4111' : 'http://127.0.0.1:4112',
        worktreePath: null, startedAt: 0, lastUsedAt: 0, logs: []
    }));
    const session = { cookies: { locale: 'zh' }, localStorage: {}, sessionStorage: {}, updatedAt: '' };
    const capture = t.mock.fn<NonNullable<VisualDiffReportDeps['capture']>>(async url => {
        const original = url.endsWith('4111');
        const spotBoxes: Record<number, BoundingBox> = original ? {} : { 1: { x: 12, y: 22, width: 80, height: 16 } };
        return { png: png(original ? 320 : 400, original ? 200 : 400, original ? 255 : 120),
            dom: original ? [] : [{ tag: 'h1', text: '新标题', role: '', className: '', rect: spotBoxes[1] }],
            documentHeight: original ? 200 : 400, spotBoxes };
    });
    const compress = t.mock.fn(asImage);
    const requestBranch = t.mock.fn<typeof callJsonLlmStream>(async () => ({
        overview: '已生成的分支摘要', contractChanges: ['接口字段更新'], risks: ['核对兼容行为'], files: []
    }));
    const requestSpots = t.mock.fn<typeof callJsonLlmStream>(async (_ai, prompt) => {
        const ids: number[] = JSON.parse(prompt.split('红框信息：')[1].split('\n', 1)[0]).spots.map((item: { spotId: number }) => item.spotId);
        return { items: ids.map(spotId => ({
            spotId, title: `已生成的红框标题 ${spotId}`, summary: `已生成的红框解读 ${spotId}`,
            beforeSummary: '旧入口', afterSummary: '新入口', differences: ['更新标题'], relatedFiles: [frontend]
        })) };
    });
    const deps = { store, pool: { start }, sessionStore: { get: async () => session }, capture, compress,
        branchExplain: { callJsonStreamFn: requestBranch }, spotlightExplain: { requestJsonStream: requestSpots } };
    return { repo, home, deps, session, requestBranch, requestSpots };
}

test('关闭 AI 时只读取已预热的分支及红框缓存，缺项走本地且现场截图按统一尺寸归一化', async t => {
    const { repo, deps, session, requestBranch, requestSpots } = await fixture(t);
    await explainBranchDiff(repo, refs.baseRef, refs.targetRef, deps.store, false, { deps: deps.branchExplain });
    await explainSpotlightBatch(repo, { ...scope, spots: [spotItems[0]] }, deps.store, deps.spotlightExplain);

    const out = await buildVisualDiffReport(repo, { ...scope, spots: spotItems, enrichWithAi: false,
        viewport: { width: 1500, height: 800 }, domViewport: { width: 640, height: 100, scrollHeight: 200 } }, deps);
    assert.equal(requestBranch.mock.callCount(), 1);
    assert.equal(requestSpots.mock.callCount(), 1);
    assert.equal(out.meta.aiExplainedSpotCount, 1);
    assert.equal(out.meta.totalDiffRatio, 1);
    assert.equal(out.meta.hasPixelDiff, true);
    assert.deepEqual(out.meta.viewport, { width: 1440, height: 800 });
    assert.equal(deps.pool.start.mock.callCount(), 2);
    assert.ok(deps.pool.start.mock.calls.every(call => call.arguments[2]?.config?.maxConcurrentInstances === 2));
    assert.equal(deps.capture.mock.calls[1].arguments[3], session);
    assert.deepEqual(deps.capture.mock.calls[1].arguments[4], spotItems.map(spot => ({ id: spot.spotId, element: spot.elementB })));
    const payload = parseReport(out.html);
    assert.equal(payload.overview.summary, '已生成的分支摘要');
    assert.ok(payload.overview.contractChanges.includes('接口字段更新'));
    assert.deepEqual(Object.values(payload.images!).map(image => [image!.width, image!.height]), [[400, 400], [400, 400], [400, 400]]);
    const base = PNG.sync.read(deps.compress.mock.calls[0].arguments[0]);
    const index = (399 * 400 + 399) * 4;
    assert.deepEqual([...base.data.subarray(index, index + 4)], [255, 255, 255, 255]);
    const [first, second] = payload.spots;
    assert.match(first.summary, /已生成的红框解读 1/);
    assert.deepEqual(first.normBoxA, { x: 8 / 400, y: 50 / 400, width: 40 / 400, height: 30 / 400 });
    assert.deepEqual(first.normBoxB, { x: 12 / 400, y: 22 / 400, width: 80 / 400, height: 16 / 400 });
    assert.equal(second.normBoxA, null);
    assert.match(second.title, /打开设置/);
    assert.equal(second.aiPowered, false);
});

test('开启 AI 时请求一次分支讲解与一次缺项批量，随后复用结果', async t => {
    const { repo, deps, requestBranch, requestSpots } = await fixture(t);
    await explainSpotlightBatch(repo, { ...scope, spots: [spotItems[0]] }, deps.store, deps.spotlightExplain);
    const out = await buildVisualDiffReport(repo, { ...scope, spots: spotItems, enrichWithAi: true, includeScreenshots: false }, deps);
    assert.equal(requestBranch.mock.callCount(), 1);
    assert.equal(requestSpots.mock.callCount(), 2);
    const prompt = requestSpots.mock.calls[1].arguments[1].split('红框信息：')[1].split('\n', 1)[0];
    assert.match(prompt, /"spotId":2/);
    assert.doesNotMatch(prompt, /"spotId":1/);
    assert.equal(out.meta.aiExplainedSpotCount, 2);
    assert.deepEqual(parseReport(out.html).spots.map(spot => spot.aiPowered), [true, true]);
    await buildVisualDiffReport(repo, { ...scope, spots: spotItems, enrichWithAi: false, includeScreenshots: false }, deps);
    assert.equal(requestBranch.mock.callCount(), 1);
    assert.equal(requestSpots.mock.callCount(), 2);
});

test('离线缓存路径读取 result 与三张 PNG，拒绝非法和缺失标识', async t => {
    const { repo, home, deps, requestBranch, requestSpots } = await fixture(t);
    const key = 'abcd0123abcd0123';
    const dir = path.join(home, 'cache', repoHash(repo), key);
    await mkdir(dir, { recursive: true });
    const box = { x: 2, y: 3, width: 8, height: 5 };
    const normBox = { x: 0.1, y: 0.1, width: 0.4, height: 1 / 6 };
    const result: AnnotationResult = {
        cacheKey: key, cached: false, aiPowered: true, aiProvider: 'openai', ...scope,
        baseSha: await resolveRefToSha(repo, 'HEAD'), targetSha: await resolveRefToSha(repo, '__working__'),
        viewport: { width: 800, height: 600 }, imageSize: { width: 20, height: 30 }, totalDiffRatio: 0.125,
        baseImageUrl: '/cache/base.png', targetImageUrl: '/cache/target.png', diffImageUrl: '/cache/diff.png',
        annotatedImageUrl: '/cache/annotated.png', summary: '一处批注', highlights: [], changedFiles: [], createdAt: new Date().toISOString(),
        regions: [{ id: 4, box, normBox, diffPixels: 20, diffRatio: 0.5, category: '新增', title: '增加下载项', description: '增加下载入口',
            beforeDesc: '无下载项', afterDesc: '显示下载项', relatedFiles: [frontend], domHints: ['新增：button：下载'] }]
    };
    await Promise.all([
        writeFile(path.join(dir, 'result.json'), JSON.stringify(result)),
        ...['base.png', 'target.png', 'diff.png'].map((file, i) => writeFile(path.join(dir, file), png(20, 30, i * 70)))
    ]);
    const out = await buildVisualDiffReport(repo, { ...refs, annotationCacheKey: key }, deps);
    assert.equal(deps.pool.start.mock.callCount(), 0);
    assert.equal(deps.capture.mock.callCount(), 0);
    assert.equal(deps.compress.mock.callCount(), 3);
    assert.equal(requestBranch.mock.callCount(), 0);
    assert.equal(requestSpots.mock.callCount(), 0);
    assert.equal(out.meta.totalDiffRatio, 0.125);
    assert.equal(out.meta.aiExplainedSpotCount, 1);
    assert.equal(out.meta.route, '/settings');
    assert.deepEqual(out.meta.viewport, result.viewport);
    assert.deepEqual(parseReport(out.html).spots[0], {
        id: 4, kind: 'added', categoryLabel: '新增', title: '增加下载项', summary: '增加下载入口', beforeSummary: '无下载项',
        afterSummary: '显示下载项', normBoxA: null, normBoxB: normBox, box, diffRatio: 0.5, differences: ['新增：button：下载'],
        relatedFiles: [frontend], sourceClues: ['新增：button：下载'], aiPowered: true, aiProvider: 'openai'
    });
    await assert.rejects(buildVisualDiffReport(repo, { ...refs, annotationCacheKey: 'a'.repeat(16), includeScreenshots: false }, deps), { status: 404 });
    await assert.rejects(buildVisualDiffReport(repo, { ...refs, annotationCacheKey: '../projects' }, deps), { status: 400 });
    await assert.rejects(buildVisualDiffReport(repo, { ...refs, annotationCacheKey: key, route: '/wrong' }, deps), { status: 409 });
});

test('纯后端项目跳过抓图与 LLM，保存 UTF-8 私有报告并返回实际字节数', async t => {
    const { repo, home, deps, requestBranch } = await fixture(t, backend);
    const out = await buildVisualDiffReport(repo, { ...refs, saveArtifact: true }, deps);
    assert.equal(deps.pool.start.mock.callCount(), 0);
    assert.equal(deps.capture.mock.callCount(), 0);
    assert.equal(requestBranch.mock.callCount(), 0);
    assert.equal(out.meta.hasScreenshots, false);
    assert.equal(out.meta.totalDiffRatio, null);
    assert.equal(out.meta.changedFilesCount, 1);
    const payload = parseReport(out.html);
    assert.match(payload.notice!, /纯代码改动/);
    assert.equal(payload.kpi.backendFilesCount, 1);
    assert.equal(payload.images, undefined);
    assert.equal(payload.changedFiles[0].path, backend);
    assert.match(out.filename, /^branch-lens-diff-HEAD-vs-__working__-[A-Za-z0-9]+\.html$/);
    assert.equal(out.savedPath, path.join(home, 'projects', repoHash(repo), 'visual-reports', out.filename));
    assert.equal(await readFile(out.savedPath!, 'utf8'), out.html);
    assert.equal(out.byteLength, Buffer.byteLength(out.html));
    if (process.platform !== 'win32') assert.equal((await stat(out.savedPath!)).mode & 0o777, 0o600);
});

test('关闭 AI 时未命中缓存可复用新鲜外部说明', async t => {
    const { repo, deps, requestBranch } = await fixture(t, backend);
    await deps.store.update({ ai: { explainSourceMode: 'agent-first' } });
    await saveBranchReport(repo, {
        ref: '__working__', agentName: '验收助手', headline: '外部说明标题', overview: '本地提交的说明',
        markdown: '# 外部说明', plainChanges: [], contractChanges: ['核对字段'], risks: ['旧客户端可能需要升级'], attentionPoints: []
    });
    const payload = parseReport((await buildVisualDiffReport(repo, refs, deps)).html);
    assert.equal(payload.overview.headline, '外部说明标题');
    assert.equal(payload.overview.aiProvider, '验收助手');
    assert.deepEqual(payload.overview.risks, ['旧客户端可能需要升级']);
    assert.equal(requestBranch.mock.callCount(), 0);
});

test('抓图异常保留代码改动与本地 DOM 红框解读，正常自动抓图提供本地差异标题', async t => {
    const { repo, deps, requestBranch, requestSpots } = await fixture(t);
    const failed = await buildVisualDiffReport(repo, { ...scope, spots: spotItems }, {
        ...deps, capture: async () => { throw new Error('未找到 Chrome 或 Chromium'); }
    });
    const payload = parseReport(failed.html);
    assert.match(payload.notice!, /未找到 Chrome 或 Chromium/);
    assert.equal(payload.changedFiles[0].path, frontend);
    assert.equal(payload.spots.length, spotItems.length);
    assert.match(payload.spots[1].title, /打开设置/);
    assert.equal(failed.meta.hasScreenshots, false);
    assert.equal(requestBranch.mock.callCount(), 0);
    assert.equal(requestSpots.mock.callCount(), 0);

    const automatic = parseReport((await buildVisualDiffReport(repo, scope, deps)).html);
    assert.ok(automatic.spots.length);
    assert.match(automatic.spots[0].title, /新标题/);
    assert.ok(automatic.spots[0].summary.length > '该区域存在视觉差异。'.length);
});


test('未开启 AI 的报告在已有分支讲解进行中时立即使用本地汇总', { timeout: 6000 }, async t => {
    const { repo, deps } = await fixture(t, backend);
    const started = deferred(), finish = deferred();
    const preheat = explainBranchDiff(repo, refs.baseRef, refs.targetRef, deps.store, false, {
        priority: 'background', scopeKey: 'visual-report-test',
        deps: { callJsonStreamFn: async () => {
            started.resolve();
            await finish.promise;
            return { overview: '稍后完成的分支说明', contractChanges: [], risks: [], files: [] };
        } }
    });
    t.after(() => { finish.resolve(); return preheat.then(() => {}); });
    await started.promise;
    const report = parseReport((await buildVisualDiffReport(repo, { ...refs, enrichWithAi: false }, deps)).html);
    assert.equal(report.overview.aiPowered, false);
    assert.match(report.overview.summary, /后端 1 个/);
    finish.resolve();
    assert.equal((await preheat).overview, '稍后完成的分支说明');
});

test('整套图像超过体积预算时，再用统一宽度压缩三张图，红框仍使用首次对齐坐标', async t => {
    const { repo, deps } = await fixture(t);
    const compress = t.mock.fn<NonNullable<VisualDiffReportDeps['compress']>>(async (buffer, maxWidth = 1440) => {
        const source = await asImage(buffer);
        const width = Math.min(source.width, maxWidth);
        return { ...source, width, height: width, mimeType: 'image/webp', byteLength: width === 400 ? 500_000 : 150_000 };
    });
    const report = parseReport((await buildVisualDiffReport(repo, { ...scope, spots: [spotItems[0]] }, { ...deps, compress })).html);
    assert.equal(compress.mock.callCount(), 6);
    const retry = compress.mock.calls.slice(3).map(call => call.arguments.slice(1));
    assert.deepEqual(retry, [[293, 0.78], [293, 0.78], [293, 0.78]]);
    assert.deepEqual(Object.values(report.images!).map(image => image!.width), [293, 293, 293]);
    assert.deepEqual(report.spots[0].normBoxB, { x: 0.03, y: 0.055, width: 0.2, height: 0.04 });
});
