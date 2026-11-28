import React, { useCallback, useEffect, useMemo, useState } from 'react';
import '../../styles/features/chronicle.css';
import { useHost } from '../../hooks/useHost';
import { useChronicleStore, useRepoStore } from '../../stores';
import type { AgentChronicleInput, ChronicleGranularity } from '../../types';
import { copyTextToClipboard } from '../../ui/clipboard';
import type { CameraState } from './canvas/camera';
import { collapseTrunkMilestones } from './canvas/graphView';
import { ChronicleDetailDrawer } from './ChronicleDetailDrawer';
import {
  DEFAULT_CHRONICLE_FILTERS,
  ORIGIN_META,
  filterChronicleNodes,
  formatChronicleDate,
  hasActiveFilters,
  type ChronicleImpactFilter,
  type ChronicleOriginFilter,
  type ChronicleStatusFilter,
  type ChronicleViewMode,
} from './chronicleMeta';
import { ChronicleSubmitForm } from './ChronicleSubmitForm';
import { ChronicleSwimlaneGraph } from './ChronicleSwimlaneGraph';
import { ChronicleTimelineView } from './ChronicleTimelineView';
import { chronicleCanvasKey, useChronicleViewStore } from './chronicleViewStore';

const EMPTY_POSITIONS = {};
const EMPTY_STRING_ARRAY: string[] = [];

const GRANULARITY_OPTIONS: ReadonlyArray<{
  id: ChronicleGranularity;
  label: string;
  title: string;
}> = [
  {
    id: 'branch',
    label: '按分支',
    title: '按分支与主干里程碑聚合（推荐默认，结构精炼清晰）',
  },
  {
    id: 'requirement',
    label: '按对话需求',
    title: '聚合 DSH / Codex / BranchLens / 外部 Agent 对话轮次与 Git 归纳',
  },
  {
    id: 'commit',
    label: '完整提交',
    title: '展示完整主干与分支提交拓扑（支持主干精简折叠）',
  },
];

export const ChronicleStage: React.FC = () => {
  const repo = useRepoStore((s) => s.repo);
  const granularity = useChronicleStore((s) => s.granularity);
  const setGranularity = useChronicleStore((s) => s.setGranularity);
  const chronicle = useChronicleStore((s) => s.chronicle);
  const loading = useChronicleStore((s) => s.loading);
  const submitting = useChronicleStore((s) => s.submitting);
  const error = useChronicleStore((s) => s.error);
  const staleVersion = useChronicleStore((s) => s.staleVersion);
  const loadChronicle = useChronicleStore((s) => s.loadChronicle);
  const submitChronicle = useChronicleStore((s) => s.submitChronicle);
  const clearChronicle = useChronicleStore((s) => s.clearChronicle);

  const { isHarnessPanel } = useHost();
  const repoKey = repo?.repoHash || chronicle?.repoPath || '__default__';
  const canvasKey = chronicleCanvasKey(repoKey, granularity);
  const defaultViewMode: ChronicleViewMode = isHarnessPanel ? 'timeline' : 'swimlane';

  // 跨粒度共享 viewMode；画布镜头、锁位、筛选与选中态按 `${repoKey}::${granularity}` 隔离
  // 细粒度订阅非镜头字段，避免相机边界写回触发 ChronicleStage 重渲染
  const ensureRepo = useChronicleViewStore((s) => s.ensureRepo);
  const hasRepoSlice = useChronicleViewStore((s) => Boolean(s.byRepo[repoKey]));
  const viewMode = useChronicleViewStore((s) => s.byRepo[repoKey]?.viewMode ?? defaultViewMode);
  const userPickedView = useChronicleViewStore((s) => s.byRepo[repoKey]?.userPickedView ?? false);
  const filters = useChronicleViewStore(
    (s) => s.byRepo[canvasKey]?.filters ?? DEFAULT_CHRONICLE_FILTERS,
  );
  const selectedNodeId = useChronicleViewStore(
    (s) => s.byRepo[canvasKey]?.selectedNodeId ?? null,
  );
  const focusedNodeId = useChronicleViewStore(
    (s) => s.byRepo[canvasKey]?.focusedNodeId ?? null,
  );
  const trunkCollapseEnabled = useChronicleViewStore(
    (s) => s.byRepo[canvasKey]?.trunkCollapseEnabled ?? true,
  );
  const expandedTrunkSegmentIds = useChronicleViewStore(
    (s) => s.byRepo[canvasKey]?.expandedTrunkSegmentIds ?? EMPTY_STRING_ARRAY,
  );
  const collapsedBranchIds = useChronicleViewStore(
    (s) => s.byRepo[canvasKey]?.collapsedBranchIds ?? EMPTY_STRING_ARRAY,
  );
  const arrangeSeq = useChronicleViewStore((s) => s.byRepo[canvasKey]?.arrangeSeq ?? 0);
  const lockedPositions = useChronicleViewStore(
    (s) => s.lockedPositionsByRepo[canvasKey] ?? EMPTY_POSITIONS,
  );
  const setRepoViewMode = useChronicleViewStore((s) => s.setViewMode);
  const setRepoFilters = useChronicleViewStore((s) => s.setFilters);
  const setRepoSelectedNodeId = useChronicleViewStore((s) => s.setSelectedNodeId);
  const setRepoFocusedNodeId = useChronicleViewStore((s) => s.setFocusedNodeId);
  const setTrunkCollapseEnabled = useChronicleViewStore((s) => s.setTrunkCollapseEnabled);
  const toggleExpandTrunkSegment = useChronicleViewStore((s) => s.toggleExpandTrunkSegment);
  const toggleCollapseBranch = useChronicleViewStore((s) => s.toggleCollapseBranch);
  const setRepoCamera = useChronicleViewStore((s) => s.setCamera);
  const setLockedPosition = useChronicleViewStore((s) => s.setLockedPosition);
  const autoArrange = useChronicleViewStore((s) => s.autoArrange);

  const [submitOpen, setSubmitOpen] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    ensureRepo(repoKey, defaultViewMode);
    ensureRepo(canvasKey, defaultViewMode);
  }, [ensureRepo, repoKey, canvasKey, defaultViewMode]);

  useEffect(() => {
    if (isHarnessPanel && hasRepoSlice && !userPickedView && viewMode !== 'timeline') {
      setRepoViewMode(repoKey, 'timeline', false);
    }
  }, [hasRepoSlice, isHarnessPanel, repoKey, setRepoViewMode, userPickedView, viewMode]);

  const expandedTrunkSet = useMemo(
    () => new Set(expandedTrunkSegmentIds),
    [expandedTrunkSegmentIds],
  );
  const collapsedBranchSet = useMemo(() => new Set(collapsedBranchIds), [collapsedBranchIds]);

  const chronicleMismatch = Boolean(repo && chronicle && chronicle.repoPath !== repo.repoPath);
  const granularityMismatch = Boolean(
    chronicle && chronicle.granularity && chronicle.granularity !== granularity,
  );

  // 初次进入、切换仓库或切换粒度发现未对齐、或收到 SSE chronicle:update 标记过期时自动拉取；
  // 首次报错后不再无限重试，由用户点击「重新加载」、切换粒度或切仓清除 error 后恢复。
  useEffect(() => {
    if (!repo) return;
    if (
      !loading &&
      ((!chronicle && !error) || chronicleMismatch || granularityMismatch || staleVersion > 0)
    ) {
      void loadChronicle(false, granularity);
    }
  }, [
    repo,
    chronicle,
    chronicleMismatch,
    granularityMismatch,
    error,
    staleVersion,
    loading,
    loadChronicle,
    granularity,
  ]);

  // 节点列表变化时，若当前选中/聚焦节点不存在则自动清理（粒度不匹配过渡期不误清）
  useEffect(() => {
    if (!chronicle || chronicleMismatch || granularityMismatch) return;
    if (selectedNodeId && !chronicle.nodes.some((n) => n.id === selectedNodeId)) {
      setRepoSelectedNodeId(canvasKey, null);
    }
    if (focusedNodeId && !chronicle.nodes.some((n) => n.id === focusedNodeId)) {
      setRepoFocusedNodeId(canvasKey, null);
    }
  }, [
    chronicle,
    chronicleMismatch,
    granularityMismatch,
    focusedNodeId,
    canvasKey,
    selectedNodeId,
    setRepoFocusedNodeId,
    setRepoSelectedNodeId,
  ]);

  // Escape 关闭详情抽屉（仅在画布未消费 Escape 取消手势时生效）
  useEffect(() => {
    if (!selectedNodeId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        setRepoSelectedNodeId(canvasKey, null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canvasKey, selectedNodeId, setRepoSelectedNodeId]);

  const filteredNodes = useMemo(
    () => (chronicle ? filterChronicleNodes(chronicle.nodes, filters) : []),
    [chronicle, filters],
  );

  // 仅在「完整提交」粒度启用主干里程碑折叠，避免「按分支 / 按对话需求」被误折叠
  const effectiveTrunkCollapseEnabled = granularity === 'commit' && trunkCollapseEnabled;

  // 与画布 computeSwimlaneLayout 共享同一次主干折叠计算，消除首屏重复计算
  const sharedTrunkFold = useMemo(
    () =>
      chronicle
        ? collapseTrunkMilestones(chronicle.nodes, chronicle.edges, {
            enabled: effectiveTrunkCollapseEnabled,
            expandedSegmentIds: expandedTrunkSet,
          })
        : undefined,
    [chronicle, expandedTrunkSet, effectiveTrunkCollapseEnabled],
  );

  const trunkPreviewSummary = useMemo(
    () => ({
      hiddenCount: sharedTrunkFold?.hiddenTrunkIds.size ?? 0,
      segmentCount: sharedTrunkFold?.segments.length ?? 0,
    }),
    [sharedTrunkFold],
  );

  const hasStaleNodes = useMemo(
    () => Boolean(chronicle?.nodes.some((n) => n.origin.stale)),
    [chronicle],
  );

  const selectedNode = useMemo(
    () => chronicle?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [chronicle, selectedNodeId],
  );

  const focusedNode = useMemo(
    () => chronicle?.nodes.find((n) => n.id === focusedNodeId) ?? null,
    [chronicle, focusedNodeId],
  );

  const selectedNodeHasForkChildren = useMemo(() => {
    if (!selectedNode || !chronicle) return false;
    return chronicle.edges.some((e) => e.kind === 'fork' && e.fromId === selectedNode.id);
  }, [chronicle, selectedNode]);

  const selectedPhase = useMemo(
    () =>
      selectedNode && chronicle
        ? chronicle.phases.find((p) => p.id === selectedNode.phaseId)
        : undefined,
    [chronicle, selectedNode],
  );

  const handlePersistCamera = useCallback(
    (cam: CameraState, initialized = true) => {
      setRepoCamera(canvasKey, cam, initialized);
    },
    [canvasKey, setRepoCamera],
  );

  const handleCommitCardDrag = useCallback(
    (nodeId: string, pos: { x: number; y: number }) => {
      setLockedPosition(canvasKey, nodeId, pos);
    },
    [canvasKey, setLockedPosition],
  );

  const handleSelectNode = useCallback(
    (id: string) => {
      const current = useChronicleViewStore.getState().byRepo[canvasKey]?.selectedNodeId ?? null;
      setRepoSelectedNodeId(canvasKey, current === id ? null : id);
    },
    [canvasKey, setRepoSelectedNodeId],
  );

  const handleFocusNode = useCallback(
    (id: string | null) => {
      setRepoFocusedNodeId(canvasKey, id);
    },
    [canvasKey, setRepoFocusedNodeId],
  );

  const handleToggleCollapseBranch = useCallback(
    (id: string) => {
      toggleCollapseBranch(canvasKey, id);
    },
    [canvasKey, toggleCollapseBranch],
  );

  const handleExpandTrunkSegment = useCallback(
    (segId: string) => {
      toggleExpandTrunkSegment(canvasKey, segId);
    },
    [canvasKey, toggleExpandTrunkSegment],
  );

  const handleCloseDrawer = useCallback(() => {
    setRepoSelectedNodeId(canvasKey, null);
  }, [canvasKey, setRepoSelectedNodeId]);

  const handleSelectTimelineNode = useCallback(
    (id: string) => {
      setRepoSelectedNodeId(canvasKey, id);
    },
    [canvasKey, setRepoSelectedNodeId],
  );

  const handleCopyMarkdown = async () => {
    if (!chronicle?.fullMarkdown) return;
    const ok = await copyTextToClipboard(chronicle.fullMarkdown);
    setCopyFeedback(ok ? 'copied' : 'failed');
    window.setTimeout(() => setCopyFeedback('idle'), 2200);
  };

  const handleDownloadMarkdown = () => {
    if (!chronicle?.fullMarkdown) return;
    const blob = new Blob([chronicle.fullMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${chronicle.repoName || 'project'}-chronicle.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleSubmitChronicle = async (payload: AgentChronicleInput): Promise<boolean> => {
    const saved = await submitChronicle(payload);
    return Boolean(saved);
  };

  const handleClearChronicle = async () => {
    await clearChronicle();
    setSubmitOpen(false);
  };

  if ((loading && !chronicle) || chronicleMismatch) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8">
        <div className="bl-spinner" />
        <span className="text-[13px]" style={{ color: 'var(--muted)' }}>
          正在聚合开发 Agent 产物、任务交付与 Git 拓扑，梳理软件开发历程…
        </span>
      </div>
    );
  }

  if (error && !chronicle) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8">
        <div className="text-[14px] font-semibold" style={{ color: 'var(--accent)' }}>
          加载开发历程失败
        </div>
        <div className="text-[12.5px] max-w-md text-center" style={{ color: 'var(--muted)' }}>
          {error}
        </div>
        <button type="button" onClick={() => void loadChronicle(true)} className="sheet-btn sheet-btn-primary">
          重新加载
        </button>
      </div>
    );
  }

  if (!chronicle) return null;

  const primaryMeta = ORIGIN_META[chronicle.primaryOrigin];
  const engineStatusLabel = chronicle.aiPowered
    ? `AI 辅助编排（${chronicle.aiProvider || '内置模型'}）`
    : chronicle.sourceMode === 'agent-only'
      ? '仅外部 Agent / 本地静态（零 API）'
      : chronicle.primaryOrigin === 'agent-chronicle'
        ? '原开发 Agent 一手档案驱动'
        : '本地 Git 拓扑与已沉淀产物驱动';

  // PRE #2：仅当存在私有提交来源（mcp/cli/http，且非仓内只读 repo-file）时显示「清除私有提交」
  const canClearPrivateChronicle = Boolean(
    chronicle.agentChronicleSource && chronicle.agentChronicleSource !== 'repo-file',
  );
  const isRepoFileChronicle = chronicle.agentChronicleSource === 'repo-file';

  const filtersActive = hasActiveFilters(filters);
  const hasLockedPositions = Object.keys(lockedPositions).length > 0;

  return (
    <div className="bl-ch-stage" data-testid="chronicle-stage">
      {/* 顶栏摘要与统计区 */}
      <header className="bl-ch-header">
        <div className="bl-ch-header-main">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="caps">{chronicle.repoName} · PROJECT CHRONICLE</span>
              <span className="bl-ch-badge" data-tone={primaryMeta.tone} data-testid="chronicle-primary-origin">
                {primaryMeta.shortLabel}
              </span>
              <span className="bl-ch-engine-pill" data-testid="chronicle-engine-status">
                {engineStatusLabel}
              </span>
              {chronicle.aiEnriching && (
                <span
                  className="bl-ch-enriching-pill"
                  data-testid="chronicle-ai-enriching-pill"
                  role="status"
                  aria-live="polite"
                >
                  <span className="bl-ch-enriching-dot" aria-hidden="true" />
                  <span>
                    ✦ AI 正在通俗润色节点…
                    {typeof chronicle.aiPendingCount === 'number' && chronicle.aiPendingCount > 0
                      ? `（剩余 ${chronicle.aiPendingCount}）`
                      : ''}
                  </span>
                </span>
              )}
              {isRepoFileChronicle && (
                <span
                  className="bl-ch-engine-pill"
                  data-testid="chronicle-repo-file-badge"
                  title="来自仓库内 .branch-lens/chronicle.* 文件，只读不可在界面直接删除"
                >
                  仓内历程文件（只读）
                </span>
              )}
              {chronicle.generatedAt && (
                <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>
                  更新于 {formatChronicleDate(chronicle.generatedAt)}
                </span>
              )}
            </div>
            <p className="bl-ch-overview">{chronicle.overview}</p>
          </div>

          {/* 统计指标条 */}
          <div className="bl-ch-stats-strip" aria-label="开发历程统计">
            <div className="bl-ch-stat-cell">
              <span className="bl-ch-stat-val mono">{chronicle.stats.totalPhases}</span>
              <span className="bl-ch-stat-lbl">演进阶段</span>
            </div>
            <div className="bl-ch-stat-cell">
              <span className="bl-ch-stat-val mono">{chronicle.stats.totalNodes}</span>
              <span className="bl-ch-stat-lbl">迭代节点</span>
            </div>
            <div className="bl-ch-stat-cell">
              <span className="bl-ch-stat-val mono">{chronicle.stats.mergedCount}</span>
              <span className="bl-ch-stat-lbl">已合入/采纳</span>
            </div>
            <div className="bl-ch-stat-cell bl-ch-stat-sources">
              <span className="mono text-[11.5px] font-semibold">
                Agent {chronicle.stats.agentNativeCount} · 任务 {chronicle.stats.branchLensTaskCount} · AI/Git{' '}
                {chronicle.stats.aiOrStaticCount}
              </span>
              <span className="bl-ch-stat-lbl">三层来源分布</span>
            </div>
          </div>
        </div>

        {/* 温和提醒条：降级原因 / 过期资料 / 聚焦范围 / 请求错误 */}
        {(chronicle.aiFallbackReason || hasStaleNodes || focusedNode || error) && (
          <div className="bl-ch-notices">
            {focusedNode && (
              <div
                className="bl-ch-notice flex items-center justify-between gap-2"
                data-testid="chronicle-focus-banner"
              >
                <span>
                  当前聚焦子树：<strong>{focusedNode.title}</strong>（仅展示该节点及派生分支，镜头保持原位）
                </span>
                <button
                  type="button"
                  data-testid="chronicle-exit-focus-btn"
                  onClick={() => setRepoFocusedNodeId(canvasKey, null)}
                  className="bl-pill-action text-[11.5px] shrink-0"
                >
                  退出聚焦
                </button>
              </div>
            )}
            {chronicle.aiFallbackReason && (
              <div className="bl-ch-notice" data-tone="info" data-testid="chronicle-fallback-notice">
                <span>提示：{chronicle.aiFallbackReason}</span>
              </div>
            )}
            {hasStaleNodes && (
              <div className="bl-ch-notice" data-tone="warn" data-testid="chronicle-stale-notice">
                <span>
                  部分原开发 Agent 资料基于旧提交（已在对应节点标注「旧提交」），仍可正常追溯并随时点击「重新梳理历程」。
                </span>
              </div>
            )}
            {error && (
              <div className="bl-ch-notice" data-tone="error">
                <span>最近一次操作失败：{error}</span>
              </div>
            )}
          </div>
        )}

        {/* 操作栏 + 三粒度切换 + 多维筛选栏 */}
        <div className="bl-ch-toolbar">
          <div className="flex flex-wrap items-center gap-2">
            {/* 三粒度切换器：按分支（默认） / 按对话需求 / 完整提交 */}
            <div
              className="bl-ch-view-switch bl-ch-granularity-switch"
              role="radiogroup"
              aria-label="开发历程聚合粒度"
              data-testid="chronicle-granularity-switch"
            >
              {GRANULARITY_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={granularity === opt.id}
                  data-testid={`chronicle-granularity-${opt.id}`}
                  data-active={granularity === opt.id ? 'true' : 'false'}
                  onClick={() => setGranularity(opt.id)}
                  className="bl-ch-switch-btn"
                  title={opt.title}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* 视图切换 */}
            <div className="bl-ch-view-switch" role="tablist" aria-label="历程视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'swimlane'}
                data-testid="chronicle-tab-swimlane"
                onClick={() => setRepoViewMode(repoKey, 'swimlane', true)}
                className="bl-ch-switch-btn"
                data-active={viewMode === 'swimlane' ? 'true' : 'false'}
              >
                演进泳道图
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'timeline'}
                data-testid="chronicle-tab-timeline"
                onClick={() => setRepoViewMode(repoKey, 'timeline', true)}
                className="bl-ch-switch-btn"
                data-active={viewMode === 'timeline' ? 'true' : 'false'}
              >
                纵向编年汇报
              </button>
            </div>
          </div>

          {/* 4 维筛选 */}
          <div className="bl-ch-filters">
            <select
              aria-label="按阶段筛选"
              value={filters.phaseId}
              onChange={(e) =>
                setRepoFilters(canvasKey, (prev) => ({ ...prev, phaseId: e.target.value }))
              }
              className="sheet-select bl-ch-filter-select"
            >
              <option value="all">全部阶段 ({chronicle.phases.length})</option>
              {chronicle.phases.map((p) => (
                <option key={p.id} value={p.id}>
                  {String(p.order).padStart(2, '0')} · {p.title}
                </option>
              ))}
            </select>

            <select
              aria-label="按来源筛选"
              value={filters.originGroup}
              onChange={(e) =>
                setRepoFilters(canvasKey, (prev) => ({
                  ...prev,
                  originGroup: e.target.value as ChronicleOriginFilter,
                }))
              }
              className="sheet-select bl-ch-filter-select"
            >
              <option value="all">全部来源</option>
              <option value="agent">开发 Agent</option>
              <option value="task">BranchLens 任务</option>
              <option value="ai-git">AI · Git</option>
            </select>

            <select
              aria-label="按状态筛选"
              value={filters.statusGroup}
              onChange={(e) =>
                setRepoFilters(canvasKey, (prev) => ({
                  ...prev,
                  statusGroup: e.target.value as ChronicleStatusFilter,
                }))
              }
              className="sheet-select bl-ch-filter-select"
            >
              <option value="all">全部状态</option>
              <option value="merged">已合入 / 采纳</option>
              <option value="active">进行中</option>
              <option value="trunk">主干</option>
              <option value="working">未提交</option>
              <option value="archived">已归档</option>
            </select>

            <select
              aria-label="按前后端类型筛选"
              value={filters.impact}
              onChange={(e) =>
                setRepoFilters(canvasKey, (prev) => ({
                  ...prev,
                  impact: e.target.value as ChronicleImpactFilter,
                }))
              }
              className="sheet-select bl-ch-filter-select"
            >
              <option value="all">全部类型</option>
              <option value="frontend">前端</option>
              <option value="backend">后端</option>
              <option value="fullstack">全栈</option>
              <option value="config">配置</option>
              <option value="docs">文档</option>
            </select>

            {filtersActive && (
              <button
                type="button"
                onClick={() => setRepoFilters(canvasKey, DEFAULT_CHRONICLE_FILTERS)}
                className="bl-pill-action text-[12px]"
              >
                重置 ({filteredNodes.length}/{chronicle.nodes.length})
              </button>
            )}
          </div>

          {/* 右侧操作组 */}
          <div className="bl-ch-actions">
            {viewMode === 'swimlane' && (
              <>
                {granularity === 'commit' && (
                  <button
                    type="button"
                    aria-pressed={trunkCollapseEnabled}
                    onClick={() => setTrunkCollapseEnabled(canvasKey, !trunkCollapseEnabled)}
                    data-testid="chronicle-trunk-collapse-toggle"
                    className="bl-pill-action text-[12px] font-medium whitespace-nowrap"
                    style={{ color: trunkCollapseEnabled ? 'var(--accent)' : undefined }}
                    title="开启时折叠无分叉/合入锚点且无标签的常规主干提交，点击折叠胶囊可单段展开"
                  >
                    主干精简：{trunkCollapseEnabled ? '开' : '关'}
                    {trunkCollapseEnabled && trunkPreviewSummary.hiddenCount > 0
                      ? ` (-${trunkPreviewSummary.hiddenCount})`
                      : ''}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => autoArrange(canvasKey)}
                  data-testid="chronicle-auto-arrange-btn"
                  className="bl-pill-action text-[12px] font-medium whitespace-nowrap"
                  title="清空手动拖拽位置并重新适配画布视角"
                >
                  自动整理{hasLockedPositions ? ' *' : ''}
                </button>
              </>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadChronicle(true, granularity)}
              data-testid="chronicle-refresh-btn"
              className="bl-pill-action text-[12.5px] font-medium whitespace-nowrap"
            >
              {loading ? '梳理中…' : '↻ 重新梳理历程'}
            </button>
            <button
              type="button"
              onClick={() => void handleCopyMarkdown()}
              data-testid="chronicle-copy-md-btn"
              className="bl-pill-action text-[12.5px] font-medium whitespace-nowrap"
            >
              {copyFeedback === 'copied'
                ? '✓ 已复制 Markdown'
                : copyFeedback === 'failed'
                  ? '复制失败'
                  : '复制 .md'}
            </button>
            <button
              type="button"
              onClick={handleDownloadMarkdown}
              data-testid="chronicle-download-md-btn"
              className="bl-pill-action text-[12.5px] font-medium whitespace-nowrap"
            >
              导出开发历程 (.md)
            </button>
            <button
              type="button"
              onClick={() => setSubmitOpen((v) => !v)}
              data-testid="chronicle-toggle-submit-btn"
              className="bl-pill-action text-[12.5px] font-medium whitespace-nowrap"
              style={{ color: submitOpen ? 'var(--accent)' : undefined }}
            >
              录入 / 更新历程
            </button>
            {canClearPrivateChronicle && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleClearChronicle()}
                data-testid="chronicle-toolbar-clear-btn"
                className="bl-pill-action text-[12px] whitespace-nowrap"
                style={{ color: 'var(--accent)' }}
              >
                清除私有提交
              </button>
            )}
          </div>
        </div>

        {/* 可折叠手动录入 / 更新原 Agent 历程面板 */}
        {submitOpen && (
          <ChronicleSubmitForm
            submitting={submitting}
            canClearPrivate={canClearPrivateChronicle}
            isRepoFileSource={isRepoFileChronicle}
            onSubmit={handleSubmitChronicle}
            onClear={handleClearChronicle}
            onClose={() => setSubmitOpen(false)}
          />
        )}
      </header>

      {/* 主内容分栏：交互式画布 / 纵向编年 + 节点溯源详情抽屉 */}
      <div className="bl-ch-workspace">
        <div className="bl-ch-main-pane">
          {granularityMismatch && loading ? (
            <div
              className="flex-1 flex flex-col items-center justify-center gap-3 p-10 text-center"
              data-testid="chronicle-granularity-loading"
            >
              <div className="bl-spinner" />
              <span className="text-[13px]" style={{ color: 'var(--muted)' }}>
                正在切换并聚合当前粒度历程…
              </span>
            </div>
          ) : filteredNodes.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 p-10 text-center">
              <div className="text-[14px] font-medium">当前筛选条件下暂无匹配节点</div>
              <div className="text-[12px]" style={{ color: 'var(--muted)' }}>
                尝试放宽阶段、来源、状态或前后端类型筛选条件。
              </div>
              {filtersActive && (
                <button
                  type="button"
                  onClick={() => setRepoFilters(canvasKey, DEFAULT_CHRONICLE_FILTERS)}
                  className="sheet-btn"
                >
                  重置全部筛选
                </button>
              )}
            </div>
          ) : viewMode === 'swimlane' ? (
            <ChronicleSwimlaneGraph
              repoKey={canvasKey}
              baseBranch={chronicle.baseBranch}
              phases={chronicle.phases}
              nodes={chronicle.nodes}
              edges={chronicle.edges}
              filters={filters}
              selectedNodeId={selectedNodeId}
              focusedNodeId={focusedNodeId}
              trunkCollapseEnabled={effectiveTrunkCollapseEnabled}
              expandedTrunkSegmentIds={expandedTrunkSet}
              collapsedBranchIds={collapsedBranchSet}
              lockedPositions={lockedPositions}
              trunkFold={sharedTrunkFold}
              arrangeSeq={arrangeSeq}
              onSelectNode={handleSelectNode}
              onFocusNode={handleFocusNode}
              onToggleCollapseBranch={handleToggleCollapseBranch}
              onExpandTrunkSegment={handleExpandTrunkSegment}
              onPersistCamera={handlePersistCamera}
              onCommitCardDrag={handleCommitCardDrag}
            />
          ) : (
            <ChronicleTimelineView
              phases={chronicle.phases}
              nodes={filteredNodes}
              selectedNodeId={selectedNodeId}
              onSelectNode={handleSelectTimelineNode}
            />
          )}
        </div>

        {selectedNode && !granularityMismatch && (
          <ChronicleDetailDrawer
            key={selectedNode.id}
            node={selectedNode}
            baseBranch={chronicle.baseBranch}
            phase={selectedPhase}
            hasForkChildren={selectedNodeHasForkChildren}
            isFocused={focusedNodeId === selectedNode.id}
            onFocusNode={handleFocusNode}
            onClose={handleCloseDrawer}
          />
        )}
      </div>
    </div>
  );
};
