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

export function intersectionArea(a: BoundingBox, b: BoundingBox): number {
    const x1 = Math.max(a.x, b.x);
    const y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.width, b.x + b.width);
    const y2 = Math.min(a.y + a.height, b.y + b.height);
    if (x2 <= x1 || y2 <= y1)
        return 0;
    return (x2 - x1) * (y2 - y1);
}

export function boxesIntersect(a: BoundingBox, b: BoundingBox): boolean {
    return intersectionArea(a, b) > 0;
}

/**
 * 根据原批注目标区域与验收批注差异区域，计算命中率、命中区域列表与区域外副作用。
 * - 命中率 = 与原批注区域相交的差异面积 / 全部差异区域总面积（无差异时为 0）；
 * - 副作用 = 与所有原批注区域均不相交，且 diffRatio > sideEffectRatio（默认 0.005）的差异区域。
 */
export function evaluateVerificationRegions(
    targetRegions: AnnotatedRegion[],
    annotation: AnnotationResult,
    sideEffectRatio: number = DEFAULT_VERIFY_SIDE_EFFECT_RATIO,
    extraRouteEffects: RouteSideEffect[] = [],
    extraSideEffectRegions: AnnotatedRegion[] = []
): TaskVerification {
    const diffRegions = annotation.regions || [];
    const hitRegionIds = new Set<number>();
    const sideEffects: AnnotatedRegion[] = [];

    let totalDiffArea = 0;
    let intersectedDiffArea = 0;

    for (const diff of diffRegions) {
        const diffArea = Math.max(0, diff.box.width * diff.box.height);
        totalDiffArea += diffArea;

        let matchedAnyTarget = false;
        let matchedAreaForDiff = 0;
        for (const target of targetRegions) {
            const area = intersectionArea(diff.box, target.box);
            if (area > 0) {
                matchedAnyTarget = true;
                hitRegionIds.add(target.id);
                matchedAreaForDiff += area;
            }
        }
        if (matchedAnyTarget) {
            intersectedDiffArea += Math.min(diffArea, matchedAreaForDiff);
        }
        else if (diff.diffRatio > sideEffectRatio) {
            sideEffects.push(diff);
        }
    }

    for (const extra of extraSideEffectRegions) {
        sideEffects.push(extra);
    }

    const hitRegions = [...hitRegionIds].sort((a, b) => a - b);
    const hitRate = totalDiffArea > 0 ? Number(Math.min(1, intersectedDiffArea / totalDiffArea).toFixed(4)) : 0;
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
        note = `视觉验收未通过：命中 ${hitRegions.length}/${targetRegions.length} 个目标区域（命中率 ${Math.round(hitRate * 100)}%），但出现 ${sideEffects.length} 处超出阈值（${(sideEffectRatio * 100).toFixed(2)}%）的副作用${extraHint}`;
    }
    else {
        note = `视觉验收通过：命中 ${hitRegions.length}/${targetRegions.length} 个目标区域（命中率 ${Math.round(hitRate * 100)}%），未发现区域外副作用`;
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
