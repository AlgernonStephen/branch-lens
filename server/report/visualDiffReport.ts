import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { applySmartLocalFallback } from '../ai/annotate.js';
import { captureReportPage, compressImageToWebpOrJpeg, reportViewport } from '../ai/capture.js';
import { diffRegionsAsync } from '../ai/diffRegions.js';
import { explainBranchDiff, peekBranchDiffExplain, type ExplainBranchDiffOptions } from '../ai/diffExplain.js';
import { buildLocalSpotlightExplain, explainSpotlightBatch, peekSpotlightExplainStatus, type SpotlightExplainDeps } from '../ai/spotlightExplain.js';
import { classifyFile, isVisualFrontendFile, summarizeFileChanges } from '../git/fileClassifier.js';
import { getBranchChangedFiles, repoHash, resolveRefToSha, safeRefName } from '../git/tree.js';
import { HttpError } from '../http/errors.js';
import type { InstancePool } from '../runner/pool.js';
import type { RepoSessionStore } from '../runner/sessionStore.js';
import { resolveBranchReport } from '../store/branchReportStore.js';
import { dataHome, writePrivateText, type ConfigStore } from '../store/configStore.js';
import type {
    AnnotatedRegion, AnnotationCategory, AnnotationResult, BoundingBox, ChangedFileStat, RepoOverrideConfig,
    SpotlightBatchItemInput, SpotlightElementSnapshot, VisualDiffReportPayload, VisualDiffReportRequest,
    VisualDiffReportResponse, VisualDiffReportSpot, VisualDiffSpotKind
} from '../types.js';
import { APP_VERSION } from '../version.js';
import { renderVisualDiffHtml } from './renderVisualDiffHtml.js';

export interface VisualDiffReportDeps {
    store: ConfigStore;
    pool: Pick<InstancePool, 'start'>;
    sessionStore: Pick<RepoSessionStore, 'get'>;
    capture?: typeof captureReportPage;
    compress?: typeof compressImageToWebpOrJpeg;
    branchExplain?: ExplainBranchDiffOptions['deps'];
    spotlightExplain?: SpotlightExplainDeps;
}

type Comparison = Pick<VisualDiffReportPayload, 'baseRef' | 'targetRef' | 'baseSha' | 'targetSha' | 'route' | 'viewport'>;
type Side = 'a' | 'b';
type Capture = Awaited<ReturnType<typeof captureReportPage>>;
type Diff = Awaited<ReturnType<typeof diffRegionsAsync>>;
type ImageArea = { width: number; height: number; documentHeight: number };
type LiveVisual = {
    sides: Record<Side, ImageArea & Pick<Capture, 'spotBoxes'>>;
    aligned: Pick<Diff, 'width' | 'height'>;
};

const regionKinds: Record<AnnotationCategory, VisualDiffSpotKind> = {
    新增: 'added', 删除: 'removed', 文案变更: 'changed', 样式调整: 'style', 布局移动: 'layout', 综合改动: 'mixed'
};
const spotlightLabels: Record<SpotlightBatchItemInput['kind'], AnnotationCategory> = {
    added: '新增', removed: '删除', changed: '文案变更', style: '样式调整'
};

async function readAnnotationFile(dir: string, file: string) {
    try {
        return await readFile(path.join(dir, file));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(404, '未找到指定的视觉批注缓存，请重新生成批注');
        throw error;
    }
}

function annotationSpots(regions: AnnotatedRegion[], aiPowered = false, aiProvider?: string): VisualDiffReportSpot[] {
    return regions.map(region => ({
        id: region.id, kind: regionKinds[region.category] ?? 'mixed', categoryLabel: region.category,
        title: region.title, summary: region.description, beforeSummary: region.beforeDesc, afterSummary: region.afterDesc,
        normBoxA: region.category === '新增' ? null : region.normBox,
        normBoxB: region.category === '删除' ? null : region.normBox,
        box: region.box, diffRatio: region.diffRatio, differences: region.domHints,
        relatedFiles: region.relatedFiles, sourceClues: region.domHints, aiPowered, aiProvider
    }));
}

async function codeOverview(root: string, comparison: Comparison, files: ChangedFileStat[], req: VisualDiffReportRequest,
    { store, branchExplain }: VisualDiffReportDeps): Promise<Pick<VisualDiffReportPayload, 'overview' | 'fileExplanations'>> {
    const { baseRef, targetRef, targetSha } = comparison;
    const peek = await peekBranchDiffExplain(root, baseRef, targetRef, store);
    const result = peek.cached ?? (req.enrichWithAi === true
        ? await explainBranchDiff(root, baseRef, targetRef, store, false, { deps: branchExplain }) : undefined);
    const headline = files.length ? `本次改动涉及 ${files.length} 个文件` : '两个版本之间没有文件差异';
    if (result) return {
        overview: {
            headline: result.plainSummary?.headline ?? headline, summary: result.overview,
            highlights: result.plainSummary?.highlights ?? [], attentionPoints: result.plainSummary?.attentionPoints ?? [],
            contractChanges: result.contractChanges, risks: result.risks, aiPowered: result.aiPowered,
            aiProvider: result.agentName ?? result.aiProvider
        },
        fileExplanations: result.files
    };
    if ((await store.effectiveAi()).explainSourceMode !== 'builtin') {
        const report = await resolveBranchReport(root, targetRef, targetSha);
        if (report && !report.stale) return {
            overview: {
                headline: report.headline, summary: report.overview, highlights: report.plainChanges,
                attentionPoints: report.attentionPoints, contractChanges: report.contractChanges, risks: report.risks,
                aiPowered: true, aiProvider: report.agentName
            }
        };
    }
    const { frontendFiles, backendFiles, configOrTestFiles } = summarizeFileChanges(files);
    return {
        overview: {
            headline, summary: files.length ? `变更涵盖前端 ${frontendFiles} 个、后端 ${backendFiles} 个和其他 ${configOrTestFiles} 个文件。各文件的状态与增删行数见文件改动区。`
                : '当前对比范围内没有检测到代码文件变更。',
            highlights: [], attentionPoints: [], contractChanges: [], risks: [], aiPowered: false
        }
    };
}

async function captureComparison(root: string, comparison: Comparison, config: RepoOverrideConfig, spots: SpotlightBatchItemInput[],
    { pool, sessionStore, capture = captureReportPage }: VisualDiffReportDeps) {
    const { baseRef, targetRef, baseSha, targetSha, route, viewport } = comparison;
    const session = await sessionStore.get(repoHash(root));
    const previewConfig = config.maxConcurrentInstances === 1 ? { ...config, maxConcurrentInstances: 2 } : config;
    const [base, target] = await Promise.all([
        pool.start(root, baseRef, { sha: baseSha, waitReady: true, config: previewConfig }),
        pool.start(root, targetRef, { sha: targetSha, waitReady: true, config: previewConfig })
    ]);
    if (base.status !== 'ready' || !base.previewUrl) throw new Error('原版预览无法启动，请检查项目能否正常启动');
    if (target.status !== 'ready' || !target.previewUrl) throw new Error('新版预览无法启动，请检查项目能否正常启动');
    const queries = (key: 'elementA' | 'elementB') => spots.flatMap(spot =>
        spot[key] ? [{ id: spot.spotId, element: spot[key] }] : []);
    const [a, b] = await Promise.all([
        capture(base.previewUrl, route, viewport, session, queries('elementA')),
        capture(target.previewUrl, route, viewport, session, queries('elementB'))
    ]);
    return { a, b };
}

function alignedBox(element: SpotlightElementSnapshot | null | undefined, measured: BoundingBox | undefined,
    source: VisualDiffReportRequest['domViewport'], captured: ImageArea,
    aligned: Pick<Diff, 'width' | 'height'>): BoundingBox | null {
    // 实测坐标以截图 CSS 像素为准。快照兜底先映射到未补白的单侧文档。
    let rect = measured;
    if (!rect) {
        if (!element) return null;
        const { x, y, w, h } = element;
        if (x === undefined || y === undefined || w === undefined || h === undefined) return null;
        const scaleX = source ? captured.width / source.width : 1;
        const scaleY = source ? captured.documentHeight / (source.scrollHeight ?? source.height) : 1;
        rect = { x: x * scaleX, y: y * scaleY, width: w * scaleX, height: h * scaleY };
    }
    const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
    const right = Math.min(captured.width, rect.x + rect.width), bottom = Math.min(captured.height, rect.y + rect.height);
    return right > x && bottom > y ? {
        x: x / aligned.width, y: y / aligned.height, width: (right - x) / aligned.width, height: (bottom - y) / aligned.height
    } : null;
}

function captureDimensions(capture: Capture) {
    // captureReportPage 返回 PNG，IHDR 保存补白之前的截图尺寸。
    return { width: capture.png.readUInt32BE(16), height: capture.png.readUInt32BE(20),
        documentHeight: capture.documentHeight, spotBoxes: capture.spotBoxes };
}

async function liveSpots(repo: string, { baseRef, targetRef, route }: Comparison, inputs: SpotlightBatchItemInput[],
    files: ChangedFileStat[], req: VisualDiffReportRequest, deps: VisualDiffReportDeps,
    visual?: LiveVisual): Promise<VisualDiffReportSpot[]> {
    const scope = { baseRef, targetRef, route, spots: inputs };
    const { cachedBySpotId, aiConfigured } = await peekSpotlightExplainStatus(repo, scope, deps.store);
    const missing = inputs.filter(spot => !cachedBySpotId[spot.spotId]);
    // 传回完整范围，让前台请求复用正在运行的同一预热批次，批处理只补缺项。
    const batch = req.enrichWithAi === true && aiConfigured && missing.length
        ? await explainSpotlightBatch(repo, { ...scope, priority: 'foreground' }, deps.store, deps.spotlightExplain)
        : undefined;
    const relatedFiles = files.filter(file => isVisualFrontendFile(file.path)).slice(0, 5).map(file => file.path);
    return inputs.map(input => {
        const { spotId: id, kind, elementA, elementB } = input;
        const result = cachedBySpotId[id] ?? batch?.results[id] ??
            buildLocalSpotlightExplain({ ...input, baseRef, targetRef, route, sideClicked: elementB ? 'b' : 'a' }, relatedFiles);
        const { title, summary, beforeSummary, afterSummary, differences, impact, relatedFiles: files, isFallback, provider } = result;
        const box = (side: Side, element?: SpotlightElementSnapshot | null) => {
            const image = visual?.sides[side];
            return visual && image ? alignedBox(element, image.spotBoxes[id], req.domViewport, image, visual.aligned) : undefined;
        };
        return {
            id, kind, categoryLabel: spotlightLabels[kind], title, summary, beforeSummary, afterSummary, differences, impact,
            relatedFiles: files, sourceClues: [...new Set([elementA?.selector, elementB?.selector].filter(value => value !== undefined))],
            normBoxA: box('a', elementA), normBoxB: box('b', elementB), elementA, elementB,
            aiPowered: !isFallback, aiProvider: isFallback ? undefined : provider
        };
    });
}

export async function buildVisualDiffReport(repoPath: string, req: VisualDiffReportRequest,
    deps: VisualDiffReportDeps): Promise<VisualDiffReportResponse> {
    const { baseRef, targetRef, annotationCacheKey, spots: requestedSpots = [] } = req;
    const root = path.resolve(repoPath), hash = repoHash(root);
    if (annotationCacheKey !== undefined && !/^[a-f0-9]{16}$/.test(annotationCacheKey)) throw new HttpError(400, '视觉批注缓存标识无效');
    const cacheDir = annotationCacheKey === undefined ? undefined : path.join(dataHome(), 'cache', hash, annotationCacheKey);
    const [baseSha, targetSha, config, annotation] = await Promise.all([
        resolveRefToSha(root, baseRef),
        resolveRefToSha(root, targetRef),
        deps.store.getRepoConfig(root),
        cacheDir ? readAnnotationFile(cacheDir, 'result.json').then(data => JSON.parse(data.toString('utf8')) as AnnotationResult) : undefined
    ]);
    if (annotation && (annotation.baseSha !== baseSha || annotation.targetSha !== targetSha
        || (req.route !== undefined && annotation.route !== req.route))) {
        throw new HttpError(409, '视觉批注缓存与当前对比的分支版本或页面路径不一致，请重新生成批注');
    }
    const comparison: Comparison = {
        baseRef, targetRef, baseSha, targetSha, route: annotation?.route ?? req.route ?? config.defaultRoute ?? '/',
        viewport: annotation?.viewport ?? reportViewport(req.viewport)
    };
    const files = (await getBranchChangedFiles(root, baseRef === '__working__' ? baseRef : baseSha,
        targetRef === '__working__' ? targetRef : targetSha)).map(file => ({
        ...file, category: file.category ?? classifyFile(file.path)
    }));
    const compress = deps.compress ?? compressImageToWebpOrJpeg;
    let images: VisualDiffReportPayload['images'], notice: string | undefined;
    let totalDiffRatio: number | null = null;
    let spots = annotation ? annotationSpots(annotation.regions, annotation.aiPowered, annotation.aiProvider) : [];
    let visual: LiveVisual | undefined;
    const embed = async (...pngs: [Buffer, Buffer, Buffer]) => {
        const encode = (width?: number, quality?: number) => Promise.all(pngs.map(png => compress(png, width, quality)));
        let encoded = await encode();
        const byteLength = encoded.reduce((sum, image) => sum + image.byteLength, 0);
        const budget = 1_000_000; // Base64 约变为 1.33 MB，给报告正文留出空间。
        if (byteLength > budget && encoded.every(image => image.mimeType !== 'image/png')) {
            const width = Math.max(1, Math.floor(encoded[0].width * Math.sqrt(budget / byteLength) * 0.9));
            encoded = await encode(width, 0.78);
        }
        const [base, target, pixelDiff] = encoded;
        return { base, target, pixelDiff };
    };
    async function collectVisual() {
        if (req.includeScreenshots === false) {
            notice = '本次导出未包含页面截图，代码改动与现有解读已保留。';
        } else if (cacheDir && annotation) {
            const [a, b, mask] = await Promise.all(['base.png', 'target.png', 'diff.png'].map(file => readAnnotationFile(cacheDir, file)));
            images = await embed(a, b, mask);
            totalDiffRatio = annotation.totalDiffRatio;
            const { width, height } = annotation.imageSize;
            const side = { width, height, documentHeight: height, spotBoxes: {} };
            visual = { sides: { a: side, b: side }, aligned: { width, height } };
        } else if (!requestedSpots.length && files.length && files.every(file => !isVisualFrontendFile(file.path))) {
            notice = '本次是纯代码改动，无需启动预览，已保留代码改动与总结。';
        } else {
            let captures: Awaited<ReturnType<typeof captureComparison>>;
            try {
                captures = await captureComparison(root, comparison, config, requestedSpots, deps);
            } catch (error) {
                const message = error instanceof Error ? error.message : '';
                const reason = /未找到 Chrome/.test(message) ? '当前环境未找到 Chrome 或 Chromium。'
                    : /预览无法启动/.test(message) ? message + '。' : '页面预览或截图浏览器暂不可用。';
                notice = `${reason} 本次已保留代码改动与现有解读。`;
                return;
            }
            const { a, b } = captures;
            // 差异引擎将两侧 PNG 补白到同一尺寸，生成同尺寸的透明像素掩码。
            const diff = await diffRegionsAsync(a.png, b.png, a.dom, b.dom);
            images = await embed(diff.basePng, diff.targetPng, diff.diffPng);
            totalDiffRatio = diff.totalDiffRatio;
            const sides = { a: captureDimensions(a), b: captureDimensions(b) };
            visual = { sides, aligned: diff };
            if (sides.a.height < a.documentHeight || sides.b.height < b.documentHeight) {
                notice = '页面较长，整页截图只保留顶部 4200 像素。';
            }
            if (!requestedSpots.length) {
                applySmartLocalFallback(diff.regions, files, '');
                spots = annotationSpots(diff.regions);
            }
        }
    }
    const [code] = await Promise.all([codeOverview(root, comparison, files, req, deps), collectVisual()]);
    if (requestedSpots.length) spots = await liveSpots(root, comparison, requestedSpots, files, req, deps, visual);
    const generatedAt = new Date().toISOString(), repoName = path.basename(root);
    const aiExplainedSpotCount = spots.filter(spot => spot.aiPowered).length;
    const { frontendFiles, backendFiles, configOrTestFiles } = summarizeFileChanges(files);
    const kpi = {
        spotCount: spots.length, aiExplainedSpotCount, changedFilesCount: files.length, totalDiffRatio,
        frontendFilesCount: frontendFiles, backendFilesCount: backendFiles, otherFilesCount: configOrTestFiles,
        additions: files.reduce((sum, file) => sum + file.additions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0)
    };
    const html = renderVisualDiffHtml({ schemaVersion: 1, ...comparison, ...code, repoName, generatedAt, branchLensVersion: APP_VERSION,
        kpi, images, spots, changedFiles: files, notice });
    const slug = (ref: string) => safeRefName(ref).slice(0, 72);
    const timestamp = generatedAt.replace(/[-:.]/g, '');
    const filename = `branch-lens-diff-${slug(baseRef)}-vs-${slug(targetRef)}-${timestamp}.html`;
    const savedPath = req.saveArtifact === true ? path.join(dataHome(), 'projects', hash, 'visual-reports', filename) : undefined;
    if (savedPath) await writePrivateText(savedPath, html);
    return {
        filename, html, byteLength: Buffer.byteLength(html), ...(savedPath ? { savedPath } : {}), generatedAt,
        meta: {
            repoName, baseRef, targetRef, route: comparison.route, viewport: comparison.viewport,
            spotCount: spots.length, aiExplainedSpotCount, changedFilesCount: files.length,
            hasScreenshots: !!images, hasPixelDiff: !!images?.pixelDiff, totalDiffRatio
        }
    };
}
