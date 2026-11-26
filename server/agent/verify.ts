import { promises as fs } from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { annotate } from '../ai/annotate.js';
import { discoverCompareTargets } from '../git/routeFinder.js';
import { repoHash } from '../git/tree.js';
import { DEFAULT_VERIFY_SIDE_EFFECT_RATIO, dataHome, type ConfigStore } from '../store/configStore.js';
import type { InstancePool } from '../runner/pool.js';
import type { RepoSessionStore } from '../runner/sessionStore.js';
import type {
    AgentTask,
    AnnotatedRegion,
    AnnotationResult,
    BoundingBox,
    CompareTarget,
    RepoSessionData,
    RouteSideEffect,
    TaskVerification
} from '../types.js';

export type AnnotateForVerifyFn = (
    repo: string,
    pool: InstancePool,
    store: ConfigStore,
    input: {
        baseRef: string;
        targetRef: string;
        route?: string;
        width?: number;
        height?: number;
        forceRefresh?: boolean;
    },
    progress: (message: string) => void,
    session?: RepoSessionData | null
) => Promise<AnnotationResult>;

export type DiscoverRoutesForVerifyFn = (
    repo: string,
    baseRef: string,
    targetRef: string,
    devCommand?: string
) => Promise<{ recommendedRoute: string; targets: CompareTarget[] }>;

export interface VerifyTaskDeps {
    pool: InstancePool;
    store: ConfigStore;
    sessionStore?: RepoSessionStore;
    annotateFn?: AnnotateForVerifyFn;
    discoverRoutesFn?: DiscoverRoutesForVerifyFn;
    checkOtherRoutes?: boolean;
    onProgress?: (message: string) => void;
}

/**
 * pixelmatch 默认差异像素颜色约定（与 server/ai/diffRegions.ts 中 `diffMask: true` 保持一致）：
 * - `diffRegions.ts` 调用 `pixelmatch(..., { threshold: 0.12, includeAA: false, diffMask: true })`；
 * - 未变化像素与抗锯齿像素在 `diffMask: true` 模式下不绘制（保持透明 A=0）；
 * - 真实差异像素使用 pixelmatch 默认 `diffColor: [255, 0, 0]` 写出不透明纯红：RGBA = (255, 0, 0, 255)。
 */
export const PIXELMATCH_DIFF_COLOR = {
    r: 255,
    g: 0,
    b: 0,
    a: 255
} as const;

export function isPixelmatchDiffPixel(data: Buffer | Uint8Array, offset: number): boolean {
    return (
        data[offset] === PIXELMATCH_DIFF_COLOR.r
        && data[offset + 1] === PIXELMATCH_DIFF_COLOR.g
        && data[offset + 2] === PIXELMATCH_DIFF_COLOR.b
        && data[offset + 3] === PIXELMATCH_DIFF_COLOR.a
    );
}

function clampBoxToImage(box: BoundingBox, width: number, height: number): { x0: number; y0: number; x1: number; y1: number } {
    const x0 = Math.max(0, Math.min(width, Math.floor(box.x)));
    const y0 = Math.max(0, Math.min(height, Math.floor(box.y)));
    const x1 = Math.max(x0, Math.min(width, Math.ceil(box.x + Math.max(0, box.width))));
    const y1 = Math.max(y0, Math.min(height, Math.ceil(box.y + Math.max(0, box.height))));
    return { x0, y0, x1, y1 };
}

/**
 * 基于 `pixelmatch` 真实差异图（diff PNG）逐像素评估视觉验收结果：
 * 1. 先将所有原批注目标区域在整图位图（`Uint8Array(width * height)`）上取并集构建 `mask`，
 *    多个批注区域重叠时每个像素只置位一次，绝不重复计算 `maskArea` 或 `insideChanged`；
 * 2. 逐像素扫描差异图（依据 `PIXELMATCH_DIFF_COLOR` 判断变化像素）：
 *    - `insideChanged`：落在 `mask` 内的真实变化像素数；
 *    - `outsideChanged`：落在 `mask` 外的真实变化像素数；
 * 3. 命中判定与命中率：
 *    - 命中率 `hitRate = insideChanged / maskArea`（`maskArea === 0` 时为 0）；
 *    - 命中判定采用 `insideChanged > 0`（即目标区域并集内存在真实变化像素），并将每个框内存在真实变化像素的
 *      原批注区域 ID 收集至 `hitRegions`；
 * 4. 副作用判定：
 *    - 整图副作用占比 `outsideRatio = outsideChanged / (width * height)`，与配置阈值 `sideEffectRatio` 比较；
 *    - 副作用区域列表从 `annotation.regions` 过滤：逐像素统计该框内且落在 `mask` 外的真实变化像素数
 *      `regionOutsideChanged`，仅列出 `regionOutsideChanged / totalPixels > sideEffectRatio` 的区域
 *      （若多个小区域合计导致 `outsideRatio > sideEffectRatio` 且单区域均未超限，则列出全部含 mask 外变化像素的区域）。
 */
export function evaluateVerificationFromDiffPng(
    targetRegions: AnnotatedRegion[],
    annotation: AnnotationResult,
    diffPngBuffer: Buffer,
    sideEffectRatio: number = DEFAULT_VERIFY_SIDE_EFFECT_RATIO,
    extraRouteEffects: RouteSideEffect[] = [],
    extraSideEffectRegions: AnnotatedRegion[] = []
): TaskVerification {
    const png = PNG.sync.read(diffPngBuffer);
    const { width, height, data } = png;
    const totalPixels = width * height;

    // 1. 构建原批注目标区域的逐像素并集 mask（重叠区域天然去重，不重复计数）
    const mask = new Uint8Array(totalPixels);
    for (const target of targetRegions) {
        const { x0, y0, x1, y1 } = clampBoxToImage(target.box, width, height);
        for (let y = y0; y < y1; y++) {
            const rowOffset = y * width;
            for (let x = x0; x < x1; x++) {
                mask[rowOffset + x] = 1;
            }
        }
    }

    let maskArea = 0;
    let insideChanged = 0;
    let outsideChanged = 0;

    for (let idx = 0; idx < totalPixels; idx++) {
        const inMask = mask[idx] === 1;
        if (inMask) {
            maskArea++;
        }
        if (isPixelmatchDiffPixel(data, idx * 4)) {
            if (inMask) {
                insideChanged++;
            }
            else {
                outsideChanged++;
            }
        }
    }

    // 2. 按真实变化像素判断哪些原批注区域被命中（即使跨界框几何相交，若 mask 内 0 变化像素仍判为未命中）
    const hitRegionIds = new Set<number>();
    for (const target of targetRegions) {
        const { x0, y0, x1, y1 } = clampBoxToImage(target.box, width, height);
        let hit = false;
        for (let y = y0; y < y1 && !hit; y++) {
            const rowOffset = y * width;
            for (let x = x0; x < x1; x++) {
                if (isPixelmatchDiffPixel(data, (rowOffset + x) * 4)) {
                    hit = true;
                    break;
                }
            }
        }
        if (hit) {
            hitRegionIds.add(target.id);
        }
    }

    // 3. 逐个检查 annotate 产出的差异区域：仅统计该区域内落在 mask 外的真实变化像素
    const outsideRatio = totalPixels > 0 ? outsideChanged / totalPixels : 0;
    const sideEffects: AnnotatedRegion[] = [];
    const outsideContributors: AnnotatedRegion[] = [];

    for (const region of annotation.regions || []) {
        const { x0, y0, x1, y1 } = clampBoxToImage(region.box, width, height);
        let regionOutsideChanged = 0;
        for (let y = y0; y < y1; y++) {
            const rowOffset = y * width;
            for (let x = x0; x < x1; x++) {
                const idx = rowOffset + x;
                if (mask[idx] === 0 && isPixelmatchDiffPixel(data, idx * 4)) {
                    regionOutsideChanged++;
                }
            }
        }
        if (regionOutsideChanged > 0) {
            outsideContributors.push(region);
            const regionOutsideRatio = totalPixels > 0 ? regionOutsideChanged / totalPixels : 0;
            if (regionOutsideRatio > sideEffectRatio) {
                sideEffects.push(region);
            }
        }
    }

    if (outsideRatio > sideEffectRatio && sideEffects.length === 0 && outsideContributors.length > 0) {
        sideEffects.push(...outsideContributors);
    }

    for (const extra of extraSideEffectRegions) {
        sideEffects.push(extra);
    }

    const hitRegions = [...hitRegionIds].sort((a, b) => a - b);
    const hitRate = maskArea > 0 ? Number((insideChanged / maskArea).toFixed(4)) : 0;
    const hasSideEffect = outsideRatio > sideEffectRatio || sideEffects.length > 0 || extraRouteEffects.length > 0;
    const passed = insideChanged > 0 && !hasSideEffect;

    let note: string;
    if (insideChanged === 0) {
        note = hasSideEffect
            ? `视觉验收未通过：目标区域内未检测到真实变化像素，但区域外出现 ${outsideChanged} 个变化像素（占比 ${(outsideRatio * 100).toFixed(2)}%，超过阈值 ${(sideEffectRatio * 100).toFixed(2)}%）`
            : '视觉验收未通过：在目标批注区域内未检测到真实视觉变化像素';
    }
    else if (hasSideEffect) {
        const extraHint = extraRouteEffects.length > 0
            ? `（含 ${extraRouteEffects.length} 个其他路由受波及）`
            : '';
        note = `视觉验收未通过：命中 ${hitRegions.length}/${targetRegions.length} 个目标区域（mask 内变化 ${insideChanged} px，占比 ${(hitRate * 100).toFixed(2)}%），但 mask 外变化 ${outsideChanged} px（占比 ${(outsideRatio * 100).toFixed(2)}%，超过阈值 ${(sideEffectRatio * 100).toFixed(2)}%）${extraHint}`;
    }
    else {
        note = `视觉验收通过：命中 ${hitRegions.length}/${targetRegions.length} 个目标区域（mask 内变化 ${insideChanged} px，占比 ${(hitRate * 100).toFixed(2)}%），mask 外未超出副作用阈值`;
    }

    return {
        passed,
        hitRate,
        insideChanged,
        outsideChanged,
        outsideRatio: Number(outsideRatio.toFixed(6)),
        hitRegions,
        sideEffects,
        ...(extraRouteEffects.length > 0 ? { otherRouteEffects: extraRouteEffects } : {}),
        annotation,
        note,
        verifiedAt: new Date().toISOString()
    };
}

/**
 * 解析 annotate 产出的差异图 diff.png 磁盘路径：
 * 优先按 `diffImageUrl`（`/api/assets/cache/<12hex>/<16hex>/<filename>`）定位，其次回落到
 * `<HOME>/cache/<repoHash>/<cacheKey>/diff.png`。
 */
async function readAnnotationDiffPng(repoPath: string, annotation: AnnotationResult): Promise<Buffer> {
    const candidates: string[] = [];
    if (typeof annotation.diffImageUrl === 'string') {
        const m = annotation.diffImageUrl.match(/^\/api\/assets\/cache\/([a-f0-9]{12})\/([a-f0-9]{16})\/([a-zA-Z0-9._-]+)$/);
        if (m) {
            candidates.push(path.join(dataHome(), 'cache', m[1], m[2], m[3]));
        }
    }
    if (typeof annotation.cacheKey === 'string' && /^[a-f0-9]{16}$/.test(annotation.cacheKey)) {
        candidates.push(path.join(dataHome(), 'cache', repoHash(repoPath), annotation.cacheKey, 'diff.png'));
    }

    for (const candidate of candidates) {
        try {
            return await fs.readFile(candidate);
        }
        catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
                throw err;
        }
    }
    throw new Error(`找不到验收差异图 diff.png（cacheKey=${annotation.cacheKey || '未知'}），无法完成逐像素视觉验收`);
}

function countDiffPixelsInPng(diffPngBuffer: Buffer): { changed: number; total: number; ratio: number } {
    const png = PNG.sync.read(diffPngBuffer);
    const total = png.width * png.height;
    let changed = 0;
    for (let idx = 0; idx < total; idx++) {
        if (isPixelmatchDiffPixel(png.data, idx * 4)) {
            changed++;
        }
    }
    return { changed, total, ratio: total > 0 ? changed / total : 0 };
}

/**
 * 任务自动视觉验收：
 * - 若任务未关联任何视觉批注区域（纯代码任务），直接跳过视觉验收并返回 `{ skipped: true, reason }`；
 * - 否则复用 `annotate()`，以 `task.sourceRef` 为 base、`task.taskBranch` 为 target 生成 `diff.png`，
 *   读取 `diff.png` 逐像素统计 mask 内外变化像素数，按 `agent.verify.sideEffectRatio`（默认 0.005）判定通过与副作用，
 *   并可选检查前 3 个受影响的其他路由。
 */
export async function verifyTask(
    repoPath: string,
    task: AgentTask,
    deps: VerifyTaskDeps
): Promise<TaskVerification> {
    const targetRegions = task.context?.regions || [];
    if (targetRegions.length === 0) {
        const reason = '任务未关联视觉批注区域（纯代码任务），已跳过自动视觉验收';
        return {
            skipped: true,
            reason,
            passed: true,
            hitRegions: [],
            sideEffects: [],
            note: reason,
            verifiedAt: new Date().toISOString()
        };
    }

    if (!task.taskBranch) {
        const reason = '任务未产生代码分支，已跳过自动视觉验收';
        return {
            skipped: true,
            reason,
            passed: true,
            hitRegions: [],
            sideEffects: [],
            note: reason,
            verifiedAt: new Date().toISOString()
        };
    }

    const [pubConfig, agentConfig] = await Promise.all([
        deps.store.public(),
        deps.store.effectiveAgent()
    ]);
    const sideEffectRatio = agentConfig.verify?.sideEffectRatio ?? DEFAULT_VERIFY_SIDE_EFFECT_RATIO;
    const primaryRoute = task.context.route || pubConfig.repoConfig.defaultRoute || '/';
    const width = task.context.viewport?.width || 1280;
    const height = task.context.viewport?.height || 800;
    const session = deps.sessionStore ? await deps.sessionStore.get(repoHash(repoPath)) : null;
    const runAnnotate = deps.annotateFn ?? annotate;
    const runDiscoverRoutes = deps.discoverRoutesFn ?? discoverCompareTargets;
    const progress = deps.onProgress ?? (() => {});

    progress(`正在对路由 ${primaryRoute} 执行视觉验收`);
    const primaryAnnotation = await runAnnotate(
        repoPath,
        deps.pool,
        deps.store,
        {
            baseRef: task.sourceRef,
            targetRef: task.taskBranch,
            route: primaryRoute,
            width,
            height,
            forceRefresh: true
        },
        progress,
        session
    );

    const primaryDiffPng = await readAnnotationDiffPng(repoPath, primaryAnnotation);

    const otherRouteEffects: RouteSideEffect[] = [];
    const extraSideEffectRegions: AnnotatedRegion[] = [];

    if (deps.checkOtherRoutes !== false) {
        try {
            const discovered = await runDiscoverRoutes(
                repoPath,
                task.sourceRef,
                task.taskBranch,
                pubConfig.repoConfig.devCommand
            );
            const otherTargets = (discovered.targets || [])
                .filter(t => t.route !== primaryRoute && t.noLogin && t.score > 1)
                .slice(0, 3);

            for (const other of otherTargets) {
                try {
                    progress(`正在检查关联路由 ${other.route} 是否受波及`);
                    const otherAnn = await runAnnotate(
                        repoPath,
                        deps.pool,
                        deps.store,
                        {
                            baseRef: task.sourceRef,
                            targetRef: task.taskBranch,
                            route: other.route,
                            width,
                            height,
                            forceRefresh: true
                        },
                        progress,
                        session
                    );
                    let routeRatio = otherAnn.totalDiffRatio;
                    try {
                        const otherDiffPng = await readAnnotationDiffPng(repoPath, otherAnn);
                        routeRatio = countDiffPixelsInPng(otherDiffPng).ratio;
                    }
                    catch {
                        // 若其他路由未生成 diff.png 则回落到 annotation.totalDiffRatio
                    }
                    if (routeRatio > sideEffectRatio) {
                        otherRouteEffects.push({
                            route: other.route,
                            label: other.label,
                            totalDiffRatio: Number(routeRatio.toFixed(6)),
                            regionsCount: otherAnn.regions.length,
                            annotationCacheKey: otherAnn.cacheKey
                        });
                        for (const r of otherAnn.regions || []) {
                            extraSideEffectRegions.push({
                                ...r,
                                title: `[${other.route}] ${r.title}`
                            });
                        }
                    }
                }
                catch {
                    // 单个关联路由检查失败不阻断主验收结果
                }
            }
        }
        catch {
            // 路由发现失败不阻断主验收结果
        }
    }

    return evaluateVerificationFromDiffPng(
        targetRegions,
        primaryAnnotation,
        primaryDiffPng,
        sideEffectRatio,
        otherRouteEffects,
        extraSideEffectRegions
    );
}
