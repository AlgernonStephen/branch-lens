import { annotate } from '../ai/annotate.js';
import { discoverCompareTargets } from '../git/routeFinder.js';
import { repoHash } from '../git/tree.js';
import { DEFAULT_VERIFY_SIDE_EFFECT_RATIO, type ConfigStore } from '../store/configStore.js';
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

export function intersectBox(a: BoundingBox, b: BoundingBox): BoundingBox | null {
    const x1 = Math.max(a.x, b.x);
    const y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + Math.max(0, a.width), b.x + Math.max(0, b.width));
    const y2 = Math.min(a.y + Math.max(0, a.height), b.y + Math.max(0, b.height));
    if (x2 <= x1 || y2 <= y1)
        return null;
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

export function intersectionArea(a: BoundingBox, b: BoundingBox): number {
    const inter = intersectBox(a, b);
    return inter ? inter.width * inter.height : 0;
}

export function boxesIntersect(a: BoundingBox, b: BoundingBox): boolean {
    return intersectionArea(a, b) > 0;
}

/**
 * 基于坐标离散化精确计算任意多个矩形并集的总面积（不重复计算任何重叠部分）。
 */
export function unionArea(rects: BoundingBox[]): number {
    const valid = rects.filter(r => r.width > 0 && r.height > 0);
    if (valid.length === 0)
        return 0;
    if (valid.length === 1)
        return valid[0].width * valid[0].height;

    const xs = Array.from(new Set(valid.flatMap(r => [r.x, r.x + r.width]))).sort((a, b) => a - b);
    const ys = Array.from(new Set(valid.flatMap(r => [r.y, r.y + r.height]))).sort((a, b) => a - b);

    let area = 0;
    for (let i = 0; i < xs.length - 1; i++) {
        const x0 = xs[i];
        const x1 = xs[i + 1];
        const dx = x1 - x0;
        if (dx <= 0)
            continue;
        for (let j = 0; j < ys.length - 1; j++) {
            const y0 = ys[j];
            const y1 = ys[j + 1];
            const dy = y1 - y0;
            if (dy <= 0)
                continue;
            let covered = false;
            for (const r of valid) {
                if (r.x <= x0 && r.x + r.width >= x1 && r.y <= y0 && r.y + r.height >= y1) {
                    covered = true;
                    break;
                }
            }
            if (covered) {
                area += dx * dy;
            }
        }
    }
    return area;
}

/**
 * 基于精确矩形并集 mask 评估视觉验收结果：
 * 1. 将全部原批注目标区域取精确并集作为 mask，避免重叠批注重复计面积；
 * 2. 命中率 = `Union(diffBoxes) ∩ mask` 的面积 / `mask` 总面积（严格在 [0, 1] 内，无重复计数）；
 * 3. 逐个检查差异区域：计算其落在 mask 外的面积 `outsideArea = diffArea - unionArea(diff ∩ target_i)`，
 *    按落在外面的部分独立计算 `outsideDiffRatio = diff.diffRatio * (outsideArea / diffArea)`，
 *    凡 `outsideArea > 0 && outsideDiffRatio > sideEffectRatio` 即报告为副作用（即便一小角落在 mask 内也会被捕获）。
 */
export function evaluateVerificationRegions(
    targetRegions: AnnotatedRegion[],
    annotation: AnnotationResult,
    sideEffectRatio: number = DEFAULT_VERIFY_SIDE_EFFECT_RATIO,
    extraRouteEffects: RouteSideEffect[] = [],
    extraSideEffectRegions: AnnotatedRegion[] = []
): TaskVerification {
    const targetBoxes = targetRegions.map(t => t.box);
    const maskArea = unionArea(targetBoxes);
    const diffRegions = annotation.regions || [];
    const hitRegionIds = new Set<number>();
    const allHitIntersections: BoundingBox[] = [];
    const sideEffects: AnnotatedRegion[] = [];

    for (const diff of diffRegions) {
        const diffArea = Math.max(0, diff.box.width) * Math.max(0, diff.box.height);
        const insideRects: BoundingBox[] = [];

        for (const target of targetRegions) {
            const inter = intersectBox(diff.box, target.box);
            if (inter) {
                hitRegionIds.add(target.id);
                insideRects.push(inter);
                allHitIntersections.push(inter);
            }
        }

        const insideArea = unionArea(insideRects);
        const outsideArea = Math.max(0, diffArea - insideArea);
        if (outsideArea > 0 && diffArea > 0) {
            const outsideShare = outsideArea / diffArea;
            const outsideDiffRatio = diff.diffRatio * outsideShare;
            if (outsideDiffRatio > sideEffectRatio) {
                sideEffects.push(diff);
            }
        }
    }

    for (const extra of extraSideEffectRegions) {
        sideEffects.push(extra);
    }

    const hitRegions = [...hitRegionIds].sort((a, b) => a - b);
    const hitMaskArea = unionArea(allHitIntersections);
    const hitRate = maskArea > 0 ? Number(Math.min(1, hitMaskArea / maskArea).toFixed(4)) : 0;
    const passed = hitRegions.length > 0 && sideEffects.length === 0 && extraRouteEffects.length === 0;

    let note: string;
    if (hitRegions.length === 0) {
        note = sideEffects.length > 0
            ? `视觉验收未通过：目标区域内未检测到预期变化，且区域外出现 ${sideEffects.length} 处非预期变化`
            : '视觉验收未通过：在目标批注区域内未检测到预期视觉变化';
    }
    else if (sideEffects.length > 0 || extraRouteEffects.length > 0) {
        const extraHint = extraRouteEffects.length > 0
            ? `（含 ${extraRouteEffects.length} 个其他路由受波及）`
            : '';
        note = `视觉验收未通过：命中 ${hitRegions.length}/${targetRegions.length} 个目标区域（目标区覆盖率 ${Math.round(hitRate * 100)}%），但区域外出现 ${sideEffects.length} 处超出阈值（${(sideEffectRatio * 100).toFixed(2)}%）的副作用${extraHint}`;
    }
    else {
        note = `视觉验收通过：命中 ${hitRegions.length}/${targetRegions.length} 个目标区域（目标区覆盖率 ${Math.round(hitRate * 100)}%），未发现区域外副作用`;
    }

    return {
        passed,
        hitRate,
        hitRegions,
        sideEffects,
        ...(extraRouteEffects.length > 0 ? { otherRouteEffects: extraRouteEffects } : {}),
        annotation,
        note,
        verifiedAt: new Date().toISOString()
    };
}

/**
 * 任务自动视觉验收：
 * - 若任务未关联任何视觉批注区域（纯代码任务），直接跳过视觉验收并返回 `{ skipped: true, reason }`；
 * - 否则复用 `annotate()`，以 `task.sourceRef` 为 base、`task.taskBranch` 为 target 执行视觉对比，
 *   按 `agent.verify.sideEffectRatio`（默认 0.005）判定命中率与副作用，并可选检查前 3 个受影响的其他路由。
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
                    const badRegions = (otherAnn.regions || []).filter(r => r.diffRatio > sideEffectRatio);
                    if (otherAnn.totalDiffRatio > sideEffectRatio || badRegions.length > 0) {
                        otherRouteEffects.push({
                            route: other.route,
                            label: other.label,
                            totalDiffRatio: otherAnn.totalDiffRatio,
                            regionsCount: badRegions.length || otherAnn.regions.length,
                            annotationCacheKey: otherAnn.cacheKey
                        });
                        for (const r of badRegions) {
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

    return evaluateVerificationRegions(
        targetRegions,
        primaryAnnotation,
        sideEffectRatio,
        otherRouteEffects,
        extraSideEffectRegions
    );
}
