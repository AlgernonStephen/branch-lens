import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  LayoutGrid,
  MonitorSmartphone,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { api, resolveApiUrl } from '../../api';
import {
  VIEWPORT_PRESETS,
  useAnnotationStore,
  useRepoStore,
  useTaskStore,
  type ViewportPreset,
} from '../../stores';
import type {
  AnnotationResult,
  BranchNode,
  CompareTarget,
  DiscoveredPageRoute,
  ResponsiveMatrixCell,
  ResponsiveMatrixResult,
  ResponsiveViewportSpec,
} from '../../types';
import { ChromeMissingBanner } from '../../ui/ChromeMissingBanner';
import {
  getAgentMeta,
  getEffectiveDefaultAgent,
  getInitialComposerAgent,
  resolveAgentStatuses,
} from '../../ui/taskAgentsMeta';
import {
  buildStageCacheKey,
  matrixStageCache,
  type MatrixLayerId,
} from './lib/stageCache';

const MATRIX_VIEWPORT_ORDER: ReadonlyArray<{ id: ViewportPreset['id']; label: string }> = [
  { id: 'mobile', label: '手机' },
  { id: 'tablet', label: '平板' },
  { id: 'desktop', label: '桌面' },
  { id: 'laptop', label: '笔记本' },
];

export const MATRIX_VIEWPORT_PRESETS: ReadonlyArray<ResponsiveViewportSpec> =
  MATRIX_VIEWPORT_ORDER.map(({ id, label }) => {
    const preset = VIEWPORT_PRESETS.find((p) => p.id === id)!;
    return { id, label, width: preset.width, height: preset.height };
  });

const DEFAULT_VIEWPORT_IDS = ['mobile', 'tablet', 'desktop'];
const EMPTY_ROUTES: DiscoveredPageRoute[] = [];
const MAX_ROUTES = 6;
const MAX_CELLS = 12;

type MatrixLayer = MatrixLayerId;

const LAYER_OPTIONS: ReadonlyArray<{ id: MatrixLayer; label: string }> = [
  { id: 'annotated', label: '红框标注' },
  { id: 'diff', label: '像素差异' },
  { id: 'target', label: '改后新版' },
  { id: 'base', label: '改前原版' },
];

export interface ResponsiveMatrixStageProps {
  branches: BranchNode[];
  baseRef: string | null;
  targetRef: string | null;
  route: string;
  compareTargets: CompareTarget[];
  allRoutes?: DiscoveredPageRoute[];
  onJumpToViewport: (route: string, viewport: ResponsiveViewportSpec) => void;
}

function normalizeRoute(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('//')) return '/';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function getLayerImageUrl(ann: AnnotationResult, layer: MatrixLayer): string {
  switch (layer) {
    case 'diff':
      return resolveApiUrl(ann.diffImageUrl);
    case 'target':
      return resolveApiUrl(ann.targetImageUrl);
    case 'base':
      return resolveApiUrl(ann.baseImageUrl);
    default:
      return resolveApiUrl(ann.annotatedImageUrl);
  }
}

export const ResponsiveMatrixStage: React.FC<ResponsiveMatrixStageProps> = ({
  branches,
  baseRef,
  targetRef,
  route,
  compareTargets,
  allRoutes = EMPTY_ROUTES,
  onJumpToViewport,
}) => {
  const annotateProgress = useAnnotationStore((s) => s.annotateProgress);
  const setAnnotateProgress = useAnnotationStore((s) => s.setAnnotateProgress);
  const chromeMissing = useRepoStore((s) => s.config?.chromePath === null);
  const agentConfig = useRepoStore((s) => s.config?.agent);
  const agentStatus = useTaskStore((s) => s.agentStatus);
  const targetAgentMeta = useMemo(
    () =>
      getAgentMeta(
        getInitialComposerAgent(
          resolveAgentStatuses(agentStatus, agentConfig),
          getEffectiveDefaultAgent(agentStatus, agentConfig),
          agentStatus !== null,
        ),
      ),
    [agentConfig, agentStatus],
  );
  const repoHash = useRepoStore((s) => s.repo?.repoHash ?? null);
  const baseSha = useRepoStore(
    (s) => (baseRef ? s.repo?.branches.find((b) => b.ref === baseRef)?.sha ?? null : null),
  );
  const targetSha = useRepoStore(
    (s) => (targetRef ? s.repo?.branches.find((b) => b.ref === targetRef)?.sha ?? null : null),
  );
  const stageCacheKey = useMemo(
    () => buildStageCacheKey(repoHash, baseRef, targetRef, baseSha, targetSha),
    [repoHash, baseRef, targetRef, baseSha, targetSha],
  );
  const stageCacheKeyRef = useRef<string | null>(stageCacheKey);
  stageCacheKeyRef.current = stageCacheKey;

  const routeOptions = useMemo(() => {
    const seen = new Map<string, { route: string; label: string }>();
    const add = (rawRoute: string, label: string) => {
      const cleaned = normalizeRoute(rawRoute);
      if (!seen.has(cleaned)) {
        seen.set(cleaned, { route: cleaned, label: label || cleaned });
      }
    };
    add(route || '/', route || '/');
    for (const t of compareTargets) add(t.route, t.label);
    for (const r of allRoutes) add(r.resolvedRoute, r.label);
    return Array.from(seen.values());
  }, [route, compareTargets, allRoutes]);

  const defaultSelectedRoutes = useMemo(() => {
    const initial = [normalizeRoute(route || '/')];
    const firstTarget = compareTargets[0]?.route ? normalizeRoute(compareTargets[0].route) : null;
    if (firstTarget && !initial.includes(firstTarget)) {
      initial.push(firstTarget);
    }
    return initial;
  }, [route, compareTargets]);

  const [selectedRoutes, setSelectedRoutes] = useState<string[]>(() => {
    const cached = stageCacheKey ? matrixStageCache.get(stageCacheKey) : undefined;
    return cached?.selectedRoutes.length ? cached.selectedRoutes : defaultSelectedRoutes;
  });
  const [selectedViewportIds, setSelectedViewportIds] = useState<string[]>(() => {
    const cached = stageCacheKey ? matrixStageCache.get(stageCacheKey) : undefined;
    return cached?.selectedViewportIds.length ? cached.selectedViewportIds : DEFAULT_VIEWPORT_IDS;
  });
  const [layer, setLayer] = useState<MatrixLayer>(() => {
    const cached = stageCacheKey ? matrixStageCache.get(stageCacheKey) : undefined;
    return cached?.layer ?? 'annotated';
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ResponsiveMatrixResult | null>(() => {
    const cached = stageCacheKey ? matrixStageCache.get(stageCacheKey) : undefined;
    return cached?.result ?? null;
  });

  const reqSeqRef = useRef(0);
  const prevPairKeyRef = useRef(`${baseRef ?? ''}::${targetRef ?? ''}::${stageCacheKey ?? ''}`);

  // 切换对比分支对时优先命中模块级 LRU 缓存；未命中则重置结果与错误，并同步最新候选路由默认勾选项
  useEffect(() => {
    const nextPairKey = `${baseRef ?? ''}::${targetRef ?? ''}::${stageCacheKey ?? ''}`;
    if (prevPairKeyRef.current === nextPairKey) return;
    prevPairKeyRef.current = nextPairKey;
    reqSeqRef.current += 1;
    setLoading(false);
    setError(null);
    const cached = stageCacheKey ? matrixStageCache.get(stageCacheKey) : undefined;
    if (cached) {
      setResult(cached.result);
      setSelectedRoutes(
        cached.selectedRoutes.length > 0 ? cached.selectedRoutes : defaultSelectedRoutes,
      );
      setSelectedViewportIds(
        cached.selectedViewportIds.length > 0 ? cached.selectedViewportIds : DEFAULT_VIEWPORT_IDS,
      );
      setLayer(cached.layer);
    } else {
      setResult(null);
      setSelectedRoutes(defaultSelectedRoutes);
    }
  }, [baseRef, targetRef, stageCacheKey, defaultSelectedRoutes]);

  // 路由列表更新时清理失效项；若全部有效则保持原引用避免多余重渲染
  useEffect(() => {
    setSelectedRoutes((prev) => {
      if (prev.length === 0) return defaultSelectedRoutes;
      const valid = prev.filter((r) => routeOptions.some((o) => o.route === r));
      if (valid.length === prev.length) return prev;
      return valid.length > 0 ? valid : defaultSelectedRoutes;
    });
  }, [routeOptions, defaultSelectedRoutes]);

  const selectedViewports = useMemo(
    () => MATRIX_VIEWPORT_PRESETS.filter((vp) => selectedViewportIds.includes(vp.id)),
    [selectedViewportIds],
  );

  const comboCount = selectedRoutes.length * selectedViewports.length;
  const guardrailReason =
    !baseRef || !targetRef
      ? '请先选择原版 A 与对比 B 分支'
      : selectedRoutes.length === 0 || selectedViewports.length === 0
        ? '请至少选择 1 条路由与 1 个视口'
        : selectedRoutes.length > MAX_ROUTES
          ? `单次最多选择 ${MAX_ROUTES} 条路由（当前 ${selectedRoutes.length} 条）`
          : comboCount > MAX_CELLS
            ? `单次最多生成 ${MAX_CELLS} 格（当前 ${comboCount} 格），请减少路由或视口`
            : null;

  const canRun = !loading && !guardrailReason;

  const toggleRoute = (r: string) => {
    setSelectedRoutes((prev) => (prev.includes(r) ? prev.filter((x) => x !== r) : [...prev, r]));
  };

  const toggleViewport = (id: string) => {
    setSelectedViewportIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleRunMatrix = async (forceRefresh: boolean) => {
    if (!canRun || !baseRef || !targetRef) return;
    const seq = ++reqSeqRef.current;
    const keyAtCall = stageCacheKeyRef.current;
    const routesSnapshot = [...selectedRoutes];
    const viewportsSnapshot = [...selectedViewportIds];
    setLoading(true);
    setError(null);
    setAnnotateProgress(`准备抓取 ${comboCount} 个响应式矩阵格子…`);
    try {
      const res = await api.runResponsiveMatrix({
        baseRef,
        targetRef,
        routes: selectedRoutes,
        viewports: selectedViewports,
        forceRefresh,
      });
      if (seq !== reqSeqRef.current) return;
      setResult(res);
      if (keyAtCall) {
        matrixStageCache.set(keyAtCall, {
          result: res,
          selectedRoutes: routesSnapshot,
          selectedViewportIds: viewportsSnapshot,
          layer,
        });
      }
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
        setAnnotateProgress('');
      }
    }
  };

  const handleDispatchCell = (cell: ResponsiveMatrixCell) => {
    const ann = cell.annotation;
    if (!ann) return;
    const repoBranches = useRepoStore.getState().repo?.branches ?? [];
    const currentNonWorkingBranch =
      branches.find((b) => b.isCurrent && !b.isWorkingTree)?.ref ||
      repoBranches.find((b) => b.isCurrent && !b.isWorkingTree)?.ref ||
      '';

    let sourceRef = '';
    let requireExplicitSourceRef = false;
    if (targetRef === '__working__') {
      if (currentNonWorkingBranch) {
        sourceRef = currentNonWorkingBranch;
      } else {
        sourceRef = '';
        requireExplicitSourceRef = true;
      }
    } else {
      sourceRef = targetRef || '';
    }
    const safeBase = baseRef && baseRef !== '__working__' ? baseRef : undefined;
    const compareWith = safeBase && safeBase !== sourceRef ? safeBase : undefined;

    useTaskStore.getState().openComposer({
      sourceRef,
      ...(requireExplicitSourceRef ? { requireExplicitSourceRef: true } : {}),
      annotationCacheKey: ann.cacheKey,
      regions: ann.regions,
      route: cell.route,
      viewport: { width: cell.viewport.width, height: cell.viewport.height },
      compareWith,
      defaultTitle: `修复响应式问题（${cell.route} · ${cell.viewport.label}）`,
    });
  };

  const cellMap = useMemo(() => {
    const map = new Map<string, ResponsiveMatrixCell>();
    for (const c of result?.cells ?? []) {
      map.set(`${c.route}::${c.viewport.id}`, c);
    }
    return map;
  }, [result]);

  const routeLabelMap = useMemo(
    () => new Map(routeOptions.map((o) => [o.route, o.label])),
    [routeOptions],
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden" data-matrix-stage="true">
      {/* 顶部控制面板 */}
      <div
        className="px-6 py-3 shrink-0 space-y-2.5 text-xs"
        style={{ borderBottom: '1px solid var(--hair)', background: 'var(--surface)' }}
      >
        {/* 行 1：路由多选 */}
        <div className="flex items-start gap-2.5 flex-wrap">
          <span className="caps shrink-0 pt-1">路由多选（1–6）</span>
          <div className="flex items-center gap-1.5 flex-wrap flex-1 min-w-0">
            {routeOptions.map((opt) => {
              const active = selectedRoutes.includes(opt.route);
              return (
                <button
                  key={opt.route}
                  type="button"
                  aria-pressed={active}
                  data-matrix-route={opt.route}
                  onClick={() => toggleRoute(opt.route)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full transition-colors text-[11.5px]"
                  style={{
                    background: active ? 'var(--accent-soft)' : 'transparent',
                    color: active ? 'var(--accent)' : 'var(--ink)',
                    border: `1px solid ${active ? 'var(--accent)' : 'var(--hair-strong)'}`,
                    fontWeight: active ? 600 : 450,
                  }}
                >
                  {opt.label !== opt.route && <span>{opt.label}</span>}
                  <span className="mono text-[10.5px] opacity-80">{opt.route}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 行 2：视口多选 + 图面切换 + 操作按钮 */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="caps shrink-0">视口断点</span>
            {MATRIX_VIEWPORT_PRESETS.map((vp) => {
              const active = selectedViewportIds.includes(vp.id);
              return (
                <button
                  key={vp.id}
                  type="button"
                  aria-pressed={active}
                  data-matrix-viewport={vp.id}
                  onClick={() => toggleViewport(vp.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full transition-colors text-[11.5px]"
                  style={{
                    background: active ? 'var(--accent-soft)' : 'transparent',
                    color: active ? 'var(--accent)' : 'var(--ink)',
                    border: `1px solid ${active ? 'var(--accent)' : 'var(--hair-strong)'}`,
                    fontWeight: active ? 600 : 450,
                  }}
                >
                  <span>{vp.label}</span>
                  <span className="mono text-[10px] opacity-75">
                    {vp.width}×{vp.height}
                  </span>
                </button>
              );
            })}

            <span
              className="mono text-[11px] px-2 py-0.5 rounded"
              data-matrix-combo-count={comboCount}
              style={{
                background: guardrailReason ? 'var(--redline-soft, var(--accent-soft))' : 'var(--bg)',
                color: guardrailReason ? 'var(--redline, var(--accent))' : 'var(--muted)',
                border: '1px solid var(--hair)',
              }}
            >
              {selectedRoutes.length} 路由 × {selectedViewports.length} 视口 = {comboCount}/{MAX_CELLS} 格
            </span>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {/* 图面切换 */}
            <div className="inline-flex items-center gap-1" role="group" aria-label="矩阵图面切换">
              {LAYER_OPTIONS.map((opt) => {
                const active = layer === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    data-matrix-layer={opt.id}
                    onClick={() => setLayer(opt.id)}
                    className="bl-card-action text-[11.5px]"
                    style={{
                      color: active ? 'var(--accent)' : 'var(--muted)',
                      fontWeight: active ? 600 : 450,
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              disabled={!canRun}
              onClick={() => void handleRunMatrix(false)}
              className="sheet-btn sheet-btn-primary text-xs py-1 px-3 disabled:opacity-40"
            >
              <LayoutGrid size={12} />
              <span>{loading ? '抓取中…' : '生成响应式矩阵'}</span>
            </button>

            <button
              type="button"
              disabled={!canRun}
              onClick={() => void handleRunMatrix(true)}
              className="sheet-btn text-xs py-1 px-2.5 disabled:opacity-40"
              title="忽略缓存，强制重新截图与分析全部选中格子"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : undefined} />
              <span>强制重抓</span>
            </button>
          </div>
        </div>

        {/* 缺 Chrome 非阻塞降级提示 */}
        {chromeMissing && <ChromeMissingBanner context="matrix" />}

        {/* 护栏提示或实时 SSE 进度 */}
        {guardrailReason && (
          <div
            role="status"
            className="text-[11.5px] flex items-center gap-1.5"
            style={{ color: 'var(--redline, var(--accent))' }}
          >
            <AlertTriangle size={12} />
            <span>{guardrailReason}</span>
          </div>
        )}

        {loading && annotateProgress && (
          <div
            role="status"
            className="text-[11.5px] mono flex items-center gap-2"
            style={{ color: 'var(--accent)' }}
          >
            <span className="bl-picker-dot" aria-hidden="true" />
            <span>{annotateProgress}</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="p-2 rounded-lg text-[11.5px]"
            style={{
              background: 'var(--redline-soft, var(--accent-soft))',
              color: 'var(--redline, var(--accent))',
            }}
          >
            {error}
          </div>
        )}
      </div>

      {/* 下半区：路由 × 视口二维矩阵网格 */}
      <div className="flex-1 min-h-0 overflow-auto p-5">
        {!result ? (
          <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center gap-2.5 px-6">
            <MonitorSmartphone size={28} style={{ color: 'var(--faint)' }} />
            <div className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
              多路由 × 多视口响应式视觉对比矩阵
            </div>
            <p className="text-xs max-w-md leading-relaxed" style={{ color: 'var(--muted)' }}>
              在上方勾选需要巡检的路由与断点视口（默认手机 / 平板 / 桌面，上限 12 格），点击「生成响应式矩阵」一次对比各断点画面差异，并可一键切回对应视口或派发给编程助手（Agent）修复。
            </p>
          </div>
        ) : (
          <div className="bl-matrix-table-wrap overflow-x-auto">
            <table className="bl-matrix-table w-full border-collapse text-xs">
              <thead>
                <tr>
                  <th
                    className="bl-matrix-th text-left px-3 py-2 w-[180px] align-bottom"
                    style={{ color: 'var(--muted)' }}
                  >
                    <span className="caps">路由 \ 视口</span>
                  </th>
                  {result.viewports.map((vp) => (
                    <th key={vp.id} className="bl-matrix-th text-left px-3 py-2 min-w-[260px]">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-semibold" style={{ color: 'var(--ink)' }}>
                          {vp.label}
                        </span>
                        <span className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
                          {vp.width}×{vp.height}
                        </span>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.routes.map((rowRoute) => {
                  const rowLabel = routeLabelMap.get(rowRoute);
                  return (
                    <tr key={rowRoute}>
                      <th className="bl-matrix-rowhead text-left px-3 py-3 align-top">
                        <div className="mono font-semibold text-[12px] break-all" style={{ color: 'var(--ink)' }}>
                          {rowRoute}
                        </div>
                        {rowLabel && rowLabel !== rowRoute && (
                          <div className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>
                            {rowLabel}
                          </div>
                        )}
                      </th>

                      {result.viewports.map((vp) => {
                        const cell = cellMap.get(`${rowRoute}::${vp.id}`);
                        if (!cell) {
                          return (
                            <td key={vp.id} className="bl-matrix-td p-2.5 align-top">
                              <div className="text-[11px]" style={{ color: 'var(--faint)' }}>
                                无结果
                              </div>
                            </td>
                          );
                        }

                        if (cell.status === 'error' || !cell.annotation) {
                          return (
                            <td
                              key={vp.id}
                              data-matrix-cell={`${rowRoute}::${vp.id}`}
                              data-cell-status="error"
                              className="bl-matrix-td p-2.5 align-top"
                            >
                              <div
                                className="bl-matrix-cell-card p-3 space-y-1.5"
                                style={{
                                  borderColor: 'var(--redline, var(--accent))',
                                  background: 'var(--redline-soft, var(--accent-soft))',
                                }}
                              >
                                <div
                                  className="flex items-center gap-1.5 font-medium text-[11.5px]"
                                  style={{ color: 'var(--redline, var(--accent))' }}
                                >
                                  <AlertTriangle size={13} className="shrink-0" />
                                  <span>抓取失败</span>
                                </div>
                                <div
                                  className="text-[11px] leading-relaxed break-words"
                                  style={{ color: 'var(--ink)' }}
                                >
                                  {cell.error || '该视口截图分析失败'}
                                </div>
                              </div>
                            </td>
                          );
                        }

                        const ann = cell.annotation;
                        const imgUrl = getLayerImageUrl(ann, layer);
                        const diffPct = `${(ann.totalDiffRatio * 100).toFixed(2)}%`;

                        return (
                          <td
                            key={vp.id}
                            data-matrix-cell={`${rowRoute}::${vp.id}`}
                            data-cell-status="ok"
                            className="bl-matrix-td p-2.5 align-top"
                          >
                            <div className="bl-matrix-cell-card overflow-hidden flex flex-col">
                              <a
                                href={imgUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="block relative aspect-[16/10] overflow-hidden group"
                                style={{
                                  background: 'var(--surface)',
                                  borderBottom: '1px solid var(--hair)',
                                }}
                                title="在新标签页查看大图"
                              >
                                <img
                                  src={imgUrl}
                                  alt={`${cell.route} ${vp.label} ${layer}`}
                                  className="w-full h-full object-cover object-top block transition-transform duration-300 group-hover:scale-[1.02]"
                                />
                                <span
                                  className="absolute right-2 top-2 p-1 rounded opacity-0 group-hover:opacity-100 transition-opacity"
                                  style={{ background: 'rgba(15, 23, 42, 0.65)', color: '#fff' }}
                                >
                                  <ExternalLink size={11} />
                                </span>
                              </a>

                              <div className="p-2.5 space-y-2">
                                <div className="flex items-center justify-between gap-1.5 flex-wrap mono text-[10.5px]">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span
                                      className="px-1.5 py-0.5 rounded font-semibold"
                                      style={
                                        ann.totalDiffRatio > 0
                                          ? {
                                              background: 'var(--redline-soft, var(--accent-soft))',
                                              color: 'var(--redline, var(--accent))',
                                            }
                                          : {
                                              background: 'var(--diff-add-bg)',
                                              color: 'var(--diff-add-ink)',
                                            }
                                      }
                                    >
                                      {diffPct}
                                    </span>
                                    <span style={{ color: 'var(--muted)' }}>
                                      {ann.regions.length > 0
                                        ? `${ann.regions.length} 处变化`
                                        : '画面一致'}
                                    </span>
                                  </div>
                                  {ann.cached && (
                                    <span
                                      className="px-1.5 py-0.5 rounded text-[10px]"
                                      style={{
                                        background: 'var(--surface)',
                                        color: 'var(--faint)',
                                        border: '1px solid var(--hair)',
                                      }}
                                    >
                                      缓存
                                    </span>
                                  )}
                                </div>

                                {ann.summary && (
                                  <p
                                    className="text-[11px] leading-snug line-clamp-2"
                                    style={{ color: 'var(--muted)' }}
                                  >
                                    {ann.summary}
                                  </p>
                                )}

                                <div
                                  className="pt-1.5 flex items-center justify-between gap-2"
                                  style={{ borderTop: '1px solid var(--hair)' }}
                                >
                                  <button
                                    type="button"
                                    onClick={() => onJumpToViewport(cell.route, cell.viewport)}
                                    className="bl-card-action text-[11px]"
                                    style={{ color: 'var(--ink)' }}
                                  >
                                    切到该视口
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDispatchCell(cell)}
                                    className="bl-card-action inline-flex items-center gap-1 text-[11px] font-medium"
                                    style={{ color: 'var(--accent)' }}
                                    title={`派发给 ${targetAgentMeta.label}（可在弹窗中切换任意已安装 Agent 或多 Agent 赛马）`}
                                  >
                                    <Sparkles size={11} />
                                    <span>交给 {targetAgentMeta.shortLabel}</span>
                                  </button>
                                </div>
                              </div>
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
