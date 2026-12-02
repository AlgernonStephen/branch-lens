import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import '../../styles/features/chronicle.css';
import { api } from '../../api';
import { ApiError, isAbortError } from '../../api/client';
import { useHost } from '../../hooks/useHost';
import { isNoGitCommitsRepo, useChronicleStore, useRepoStore } from '../../stores';
import {
  getCachedChronicle,
  invalidateChronicleCache,
  setCachedChronicle,
} from '../../stores/chronicleStore';
import type {
  AgentChronicleInput,
  ChronicleGranularity,
  ChronicleNode,
} from '../../types';
import { copyTextToClipboard } from '../../ui/clipboard';
import { LiquidSelect, type LiquidSelectOption } from '../../ui/LiquidSelect';
import type { ChronicleTraceTarget } from '../trace/ExecutionTraceView';
import type { CameraState } from './canvas/camera';
import {
  collapseTrunkMilestones,
  computeFocusScope,
  revealNodeAncestors,
} from './canvas/graphView';
import { ChronicleDetailDrawer } from './ChronicleDetailDrawer';
import {
  DEFAULT_CHRONICLE_FILTERS,
  ORIGIN_META,
  filterChronicleNodes,
  formatChronicleDate,
  getAvailableConversationSources,
  hasActiveFilters,
  isRedundantAutoOverview,
  resolveTraceSourceFromChronicleNode,
  type ChronicleConversationSourceFilter,
  type ChronicleImpactFilter,
  type ChronicleOriginFilter,
  type ChronicleStatusFilter,
  type ChronicleViewMode,
} from './chronicleMeta';
import { ChronicleSubmitForm } from './ChronicleSubmitForm';
import { ChronicleSwimlaneGraph, type ChronicleCanvasHandle } from './ChronicleSwimlaneGraph';
import { ChronicleTimelineView } from './ChronicleTimelineView';
import { chronicleCanvasKey, useChronicleViewStore } from './chronicleViewStore';

const LazyExecutionTraceView = React.lazy(() =>
  import('../trace/ExecutionTraceView').then((m) => ({ default: m.ExecutionTraceView })),
);

const EMPTY_POSITIONS = {};
const EMPTY_STRING_ARRAY: string[] = [];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest('input, textarea, select') !== null ||
    target.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}

function matchesChronicleSearch(node: ChronicleNode, q: string): boolean {
  const fields = [
    node.title,
    node.subtitle,
    node.rawTitle,
    node.ref,
    node.shortSha,
    node.sha,
    node.requirementOrigin,
    node.requirementMeta?.userPrompt,
    node.requirementMeta?.sessionTitle,
    node.summary,
  ];
  return fields.some((val) => typeof val === 'string' && val.toLowerCase().includes(q));
}

const ORIGIN_FILTER_OPTIONS: ReadonlyArray<LiquidSelectOption<ChronicleOriginFilter>> = [
  { value: 'all', label: '全部来源' },
  { value: 'agent', label: '开发 Agent' },
  { value: 'task', label: 'BranchLens 任务' },
  { value: 'ai-git', label: 'AI · Git' },
];

const STATUS_FILTER_OPTIONS: ReadonlyArray<LiquidSelectOption<ChronicleStatusFilter>> = [
  { value: 'all', label: '全部状态' },
  { value: 'merged', label: '已合入 / 采纳' },
  { value: 'active', label: '进行中' },
  { value: 'trunk', label: '主干' },
  { value: 'working', label: '未提交' },
  { value: 'archived', label: '已归档' },
];

const IMPACT_FILTER_OPTIONS: ReadonlyArray<LiquidSelectOption<ChronicleImpactFilter>> = [
  { value: 'all', label: '全部类型' },
  { value: 'frontend', label: '前端' },
  { value: 'backend', label: '后端' },
  { value: 'fullstack', label: '全栈' },
  { value: 'config', label: '配置' },
  { value: 'docs', label: '文档' },
];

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
    title: '只读聚合本机 9 大 AI 编程工具对话轮次、BranchLens 任务与 Git 归纳',
  },
  {
    id: 'commit',
    label: '完整提交',
    title: '展示完整主干与分支提交拓扑（支持主干精简折叠）',
  },
];

export const ChronicleStage: React.FC = () => {
  const repo = useRepoStore((s) => s.repo);
  const dshContext = useRepoStore((s) => s.dshContext);
  const granularity = useChronicleStore((s) => s.granularity);
  const setGranularity = useChronicleStore((s) => s.setGranularity);
  const noGitCommits = isNoGitCommitsRepo(repo);
  const activeDshSessionId = dshContext?.sessionId || repo?.activeDshSessionId || null;
  const storeChronicle = useChronicleStore((s) => s.chronicle);
  const loading = useChronicleStore((s) => s.loading);
  const submitting = useChronicleStore((s) => s.submitting);
  const error = useChronicleStore((s) => s.error);
  const staleVersion = useChronicleStore((s) => s.staleVersion);
  const loadChronicle = useChronicleStore((s) => s.loadChronicle);
  const submitChronicle = useChronicleStore((s) => s.submitChronicle);
  const clearChronicle = useChronicleStore((s) => s.clearChronicle);

  const { isHarnessPanel } = useHost();
  const repoKey = repo?.repoHash || storeChronicle?.repoPath || '__default__';
  const canvasKey = chronicleCanvasKey(repoKey, granularity);
  const defaultViewMode: ChronicleViewMode = isHarnessPanel ? 'timeline' : 'swimlane';

  const chronicleMismatch = Boolean(
    repo && storeChronicle && storeChronicle.repoPath !== repo.repoPath,
  );
  const granularityMismatch = Boolean(
    storeChronicle && storeChronicle.granularity && storeChronicle.granularity !== granularity,
  );

  // BL-P2-16: Lightweight in-memory cache by (repoPath, granularity).
  // - Cache hit on granularity switch -> display target granularity immediately (0ms).
  // - Cache miss on granularity switch -> keep previous granularity canvas visible + subtle top loading bar (zero white flash).
  const cachedForTarget =
    repo && storeChronicle && !chronicleMismatch && granularityMismatch
      ? getCachedChronicle(repo.repoPath, granularity)
      : null;
  const isShowingPreviousGranularity = Boolean(
    storeChronicle && !chronicleMismatch && granularityMismatch && !cachedForTarget,
  );
  const chronicle =
    !storeChronicle || chronicleMismatch
      ? null
      : granularityMismatch
        ? (cachedForTarget ?? storeChronicle)
        : storeChronicle;
  const effectiveDisplayGranularity: ChronicleGranularity = isShowingPreviousGranularity
    ? (storeChronicle?.granularity ?? granularity)
    : granularity;
  const displayCanvasKey = chronicleCanvasKey(repoKey, effectiveDisplayGranularity);

  // 跨粒度共享 viewMode；画布镜头、锁位、筛选与选中态按 `${repoKey}::${granularity}` 隔离
  // 细粒度订阅非镜头字段，避免相机边界写回触发 ChronicleStage 重渲染
  const ensureRepo = useChronicleViewStore((s) => s.ensureRepo);
  const hasRepoSlice = useChronicleViewStore((s) => Boolean(s.byRepo[repoKey]));
  const viewMode = useChronicleViewStore((s) => s.byRepo[repoKey]?.viewMode ?? defaultViewMode);
  const userPickedView = useChronicleViewStore((s) => s.byRepo[repoKey]?.userPickedView ?? false);
  const filters = useChronicleViewStore(
    (s) => s.byRepo[displayCanvasKey]?.filters ?? DEFAULT_CHRONICLE_FILTERS,
  );
  const selectedNodeId = useChronicleViewStore(
    (s) => s.byRepo[displayCanvasKey]?.selectedNodeId ?? null,
  );
  const focusedNodeId = useChronicleViewStore(
    (s) => s.byRepo[displayCanvasKey]?.focusedNodeId ?? null,
  );
  const trunkCollapseEnabled = useChronicleViewStore(
    (s) => s.byRepo[displayCanvasKey]?.trunkCollapseEnabled ?? true,
  );
  const expandedTrunkSegmentIds = useChronicleViewStore(
    (s) => s.byRepo[displayCanvasKey]?.expandedTrunkSegmentIds ?? EMPTY_STRING_ARRAY,
  );
  const collapsedBranchIds = useChronicleViewStore(
    (s) => s.byRepo[displayCanvasKey]?.collapsedBranchIds ?? EMPTY_STRING_ARRAY,
  );
  const arrangeSeq = useChronicleViewStore((s) => s.byRepo[displayCanvasKey]?.arrangeSeq ?? 0);
  const lockedPositions = useChronicleViewStore(
    (s) => s.lockedPositionsByRepo[displayCanvasKey] ?? EMPTY_POSITIONS,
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
  const showPhaseSummary = useChronicleViewStore((s) => s.showPhaseSummary);
  const toggleShowPhaseSummary = useChronicleViewStore((s) => s.toggleShowPhaseSummary);

  const [submitOpen, setSubmitOpen] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<'idle' | 'copied' | 'failed' | 'export-failed'>(
    'idle',
  );
  const [markdownLoading, setMarkdownLoading] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatchIndex, setSearchMatchIndex] = useState(0);
  const [traceTarget, setTraceTarget] = useState<ChronicleTraceTarget | null>(null);
  // 保活「执行轨迹」子 Tab：首次切入时挂载，同仓内来回切换保留已拉取会话与选中状态
  const [traceMountedRepoKey, setTraceMountedRepoKey] = useState<string | null>(null);

  // REQ-027 Sub-item D: Non-Git or zero-commit workspace defaults cleanly to 'requirement' granularity
  useEffect(() => {
    if (noGitCommits && granularity !== 'requirement') {
      setGranularity('requirement', { persist: false });
    }
  }, [noGitCommits, granularity, setGranularity]);

  useEffect(() => {
    if (viewMode === 'trace' && repoKey) {
      setTraceMountedRepoKey((prev) => (prev === repoKey ? prev : repoKey));
    }
  }, [viewMode, repoKey]);

  const canvasHandleRef = useRef<ChronicleCanvasHandle | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const preSearchCameraRef = useRef<CameraState | null>(null);
  const hasJumpedSearchRef = useRef(false);
  const prevRepoRef = useRef<{ repoPath: string; repoKey: string } | null>(null);
  const copyFeedbackTimerRef = useRef<number | null>(null);
  const markdownAbortRef = useRef<AbortController | null>(null);
  const markdownCacheRef = useRef<{ key: string; markdown: string } | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      markdownAbortRef.current?.abort();
      markdownAbortRef.current = null;
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current);
        copyFeedbackTimerRef.current = null;
      }
    };
  }, []);

  // BL-P2-16: Populate per-(repoPath, granularity) memory cache on fresh server responses
  useEffect(() => {
    if (!storeChronicle || chronicleMismatch || granularityMismatch) return;
    if (storeChronicle.repoPath) {
      setCachedChronicle(
        storeChronicle.repoPath,
        storeChronicle.granularity ?? granularity,
        storeChronicle,
      );
    }
  }, [storeChronicle, chronicleMismatch, granularityMismatch, granularity]);

  // BL-P2-16: When staying on Chronicle across a repo switch, clear old repo cache,
  // transient forms, and stale drawer selection so the newly selected repo loads cleanly.
  useEffect(() => {
    const nextPath = repo?.repoPath;
    if (!nextPath) return;
    const prev = prevRepoRef.current;
    if (prev && prev.repoPath !== nextPath) {
      markdownAbortRef.current?.abort();
      markdownAbortRef.current = null;
      markdownCacheRef.current = null;
      setTraceMountedRepoKey(null);
      setSubmitOpen(false);
      setMoreMenuOpen(false);
      setTraceTarget(null);
      for (const g of ['branch', 'requirement', 'commit'] as const) {
        const oldKey = chronicleCanvasKey(prev.repoKey, g);
        const newKey = chronicleCanvasKey(repoKey, g);
        if (useChronicleViewStore.getState().byRepo[oldKey]?.selectedNodeId) {
          setRepoSelectedNodeId(oldKey, null);
        }
        if (useChronicleViewStore.getState().byRepo[newKey]?.selectedNodeId) {
          setRepoSelectedNodeId(newKey, null);
        }
      }
    }
    prevRepoRef.current = { repoPath: nextPath, repoKey };
  }, [repo?.repoPath, repoKey, setRepoSelectedNodeId]);

  // Invalidate cached data for this repo when marked stale via SSE or reset to null
  useEffect(() => {
    if (!repo?.repoPath) return;
    if (staleVersion > 0) {
      invalidateChronicleCache(repo.repoPath);
    }
  }, [repo?.repoPath, staleVersion]);

  // Reset transient search / menu state when switching repo or granularity
  useEffect(() => {
    setMoreMenuOpen(false);
    setSearchQuery('');
    setSearchMatchIndex(0);
    preSearchCameraRef.current = null;
    hasJumpedSearchRef.current = false;
  }, [canvasKey]);

  // P1-3: Close "⋯ 更多" dropdown on outside click or Escape
  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (moreMenuRef.current && e.target instanceof Node && !moreMenuRef.current.contains(e.target)) {
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [moreMenuOpen]);

  // P1-6 / BL-QA-19: Global "/" shortcut to focus quick search (respecting editable elements, IME, modal dialogs, and Shift+/ for "?")
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.key !== '/') return;
      if (isEditableTarget(document.activeElement) || isEditableTarget(e.target)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return;
      const input = searchInputRef.current;
      if (!input) return;
      e.preventDefault();
      input.focus();
      input.select();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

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

  // 初次进入、切换仓库或切换粒度发现未对齐、或收到 SSE chronicle:update 标记过期时自动拉取；
  // 首次报错后不再无限重试，由用户点击「重新加载」、切换粒度或切仓清除 error 后恢复。
  useEffect(() => {
    if (!repo) return;
    if (
      !loading &&
      ((!storeChronicle && !error) || chronicleMismatch || granularityMismatch || staleVersion > 0)
    ) {
      void loadChronicle(false, granularity);
    }
  }, [
    repo,
    storeChronicle,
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
    if (!storeChronicle || chronicleMismatch || granularityMismatch) return;
    if (selectedNodeId && !storeChronicle.nodes.some((n) => n.id === selectedNodeId)) {
      setRepoSelectedNodeId(canvasKey, null);
    }
    if (focusedNodeId && !storeChronicle.nodes.some((n) => n.id === focusedNodeId)) {
      setRepoFocusedNodeId(canvasKey, null);
    }
  }, [
    storeChronicle,
    chronicleMismatch,
    granularityMismatch,
    focusedNodeId,
    canvasKey,
    selectedNodeId,
    setRepoFocusedNodeId,
    setRepoSelectedNodeId,
  ]);

  // Escape 关闭详情抽屉（仅在画布未消费 Escape 且无上层模态框打开时生效）
  useEffect(() => {
    if (!selectedNodeId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.defaultPrevented || document.querySelector('[role="dialog"][aria-modal="true"]') !== null) {
        return;
      }
      setRepoSelectedNodeId(canvasKey, null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canvasKey, selectedNodeId, setRepoSelectedNodeId]);

  const availableConversationSources = useMemo(
    () => (chronicle ? getAvailableConversationSources(chronicle.nodes) : []),
    [chronicle],
  );

  const conversationSourceOptions = useMemo<
    LiquidSelectOption<ChronicleConversationSourceFilter>[]
  >(() => {
    if (availableConversationSources.length < 2) return [];
    const totalCount = availableConversationSources.reduce((sum, item) => sum + item.count, 0);
    return [
      { value: 'all', label: `全部对话来源 (${totalCount})` },
      ...availableConversationSources.map((item) => ({
        value: item.source,
        label: `${item.label} (${item.count})`,
      })),
    ];
  }, [availableConversationSources]);

  useEffect(() => {
    if (!storeChronicle || chronicleMismatch || granularityMismatch) return;
    if (
      filters.conversationSource &&
      filters.conversationSource !== 'all' &&
      (availableConversationSources.length < 2 ||
        !availableConversationSources.some((item) => item.source === filters.conversationSource))
    ) {
      setRepoFilters(canvasKey, (prev) => ({ ...prev, conversationSource: 'all' }));
    }
  }, [
    storeChronicle,
    chronicleMismatch,
    granularityMismatch,
    filters.conversationSource,
    availableConversationSources,
    canvasKey,
    setRepoFilters,
  ]);

  const filteredNodes = useMemo(
    () => (chronicle ? filterChronicleNodes(chronicle.nodes, filters) : []),
    [chronicle, filters],
  );

  // P1-6: Quick node search across filteredNodes (including folded branches & trunk segments)
  const trimmedSearch = searchQuery.trim().toLowerCase();
  const searchMatches = useMemo(() => {
    if (!trimmedSearch) return [];
    return filteredNodes.filter((n) => matchesChronicleSearch(n, trimmedSearch));
  }, [filteredNodes, trimmedSearch]);

  const searchMatchIds = useMemo(() => {
    if (!trimmedSearch || searchMatches.length === 0) return undefined;
    return new Set(searchMatches.map((n) => n.id));
  }, [trimmedSearch, searchMatches]);

  const activeSearchIdx =
    searchMatches.length > 0 ? Math.min(searchMatchIndex, searchMatches.length - 1) : 0;

  // 仅在「完整提交」粒度启用主干里程碑折叠，避免「按分支 / 按对话需求」被误折叠
  const effectiveTrunkCollapseEnabled =
    effectiveDisplayGranularity === 'commit' && trunkCollapseEnabled;

  const trunkNodeCount = useMemo(
    () => (chronicle ? chronicle.nodes.filter((n) => n.status === 'trunk').length : 0),
    [chronicle],
  );
  const showTrunkLimitHint = effectiveDisplayGranularity === 'commit' && trunkNodeCount >= 120;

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

  const jumpToSearchIndex = useCallback(
    (nextIdx: number) => {
      if (!chronicle || searchMatches.length === 0) return;
      const idx = ((nextIdx % searchMatches.length) + searchMatches.length) % searchMatches.length;
      setSearchMatchIndex(idx);
      hasJumpedSearchRef.current = true;
      const target = searchMatches[idx];

      if (!preSearchCameraRef.current && canvasHandleRef.current) {
        const snap = canvasHandleRef.current.getCamera();
        preSearchCameraRef.current = { x: snap.x, y: snap.y, zoom: snap.zoom };
      }

      // Auto-expand any collapsed trunk segment concealing target
      if (effectiveTrunkCollapseEnabled && sharedTrunkFold) {
        for (const seg of sharedTrunkFold.segments) {
          if (seg.nodes.some((n) => n.id === target.id) && !expandedTrunkSet.has(seg.id)) {
            toggleExpandTrunkSegment(canvasKey, seg.id);
          }
        }
      }

      // Auto-expand any collapsed branch ancestor concealing target
      if (collapsedBranchSet.size > 0) {
        const nextCollapsed = revealNodeAncestors(
          chronicle.nodes,
          chronicle.edges,
          target.id,
          collapsedBranchSet,
        );
        for (const id of collapsedBranchSet) {
          if (!nextCollapsed.has(id)) {
            toggleCollapseBranch(canvasKey, id);
          }
        }
      }

      // Clear focus scope only if it hides the matched node
      if (focusedNodeId) {
        const scope = computeFocusScope(chronicle.nodes, chronicle.edges, focusedNodeId);
        if (scope && !scope.has(target.id)) {
          setRepoFocusedNodeId(canvasKey, null);
        }
      }

      setRepoSelectedNodeId(canvasKey, target.id);
      canvasHandleRef.current?.focusNodeInView(target.id);
    },
    [
      canvasKey,
      chronicle,
      collapsedBranchSet,
      effectiveTrunkCollapseEnabled,
      expandedTrunkSet,
      focusedNodeId,
      searchMatches,
      setRepoFocusedNodeId,
      setRepoSelectedNodeId,
      sharedTrunkFold,
      toggleCollapseBranch,
      toggleExpandTrunkSegment,
    ],
  );

  const cancelSearchAndRestore = useCallback(() => {
    const saved = preSearchCameraRef.current;
    preSearchCameraRef.current = null;
    hasJumpedSearchRef.current = false;
    setSearchQuery('');
    setSearchMatchIndex(0);
    if (saved) {
      canvasHandleRef.current?.restoreCamera(saved);
    }
  }, []);

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
    setSearchMatchIndex(0);
    hasJumpedSearchRef.current = false;
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (searchMatches.length === 0) return;
      const targetIdx = !hasJumpedSearchRef.current
        ? activeSearchIdx
        : e.shiftKey
          ? activeSearchIdx - 1
          : activeSearchIdx + 1;
      jumpToSearchIndex(targetIdx);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancelSearchAndRestore();
      searchInputRef.current?.blur();
    }
  };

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
      setRepoCamera(displayCanvasKey, cam, initialized);
    },
    [displayCanvasKey, setRepoCamera],
  );

  const handleCommitCardDrag = useCallback(
    (nodeId: string, pos: { x: number; y: number }) => {
      setLockedPosition(displayCanvasKey, nodeId, pos);
    },
    [displayCanvasKey, setLockedPosition],
  );

  const handleSelectNode = useCallback(
    (id: string) => {
      const current = useChronicleViewStore.getState().byRepo[displayCanvasKey]?.selectedNodeId ?? null;
      setRepoSelectedNodeId(displayCanvasKey, current === id ? null : id);
    },
    [displayCanvasKey, setRepoSelectedNodeId],
  );

  const handleFocusNode = useCallback(
    (id: string | null) => {
      setRepoFocusedNodeId(displayCanvasKey, id);
    },
    [displayCanvasKey, setRepoFocusedNodeId],
  );

  const handleToggleCollapseBranch = useCallback(
    (id: string) => {
      toggleCollapseBranch(displayCanvasKey, id);
    },
    [displayCanvasKey, toggleCollapseBranch],
  );

  const handleExpandTrunkSegment = useCallback(
    (segId: string) => {
      toggleExpandTrunkSegment(displayCanvasKey, segId);
    },
    [displayCanvasKey, toggleExpandTrunkSegment],
  );

  const handleCloseDrawer = useCallback(() => {
    setRepoSelectedNodeId(displayCanvasKey, null);
  }, [displayCanvasKey, setRepoSelectedNodeId]);

  const handleSelectTimelineNode = useCallback(
    (id: string) => {
      setRepoSelectedNodeId(displayCanvasKey, id);
    },
    [displayCanvasKey, setRepoSelectedNodeId],
  );

  const handleBackToCanvas = useCallback(() => {
    setRepoViewMode(repoKey, 'swimlane', true);
  }, [repoKey, setRepoViewMode]);

  const resolvedTraceTarget = useMemo<ChronicleTraceTarget | null>(
    () =>
      traceTarget ??
      (activeDshSessionId ? { source: 'dsh', sessionId: activeDshSessionId } : null),
    [traceTarget, activeDshSessionId],
  );

  const showCopyFeedback = useCallback((next: 'copied' | 'failed' | 'export-failed') => {
    setCopyFeedback(next);
    if (copyFeedbackTimerRef.current !== null) {
      window.clearTimeout(copyFeedbackTimerRef.current);
    }
    copyFeedbackTimerRef.current = window.setTimeout(() => {
      copyFeedbackTimerRef.current = null;
      if (mountedRef.current) {
        setCopyFeedback('idle');
      }
    }, 2200);
  }, []);

  const resolveChronicleMarkdown = useCallback(async (): Promise<{
    markdown: string | null;
    aborted?: boolean;
  }> => {
    if (!chronicle) return { markdown: null };
    if (chronicle.fullMarkdown) {
      return { markdown: chronicle.fullMarkdown };
    }
    const targetGranularity = chronicle.granularity ?? effectiveDisplayGranularity;
    const cacheKey = `${chronicle.repoPath}::${targetGranularity}::${chronicle.fingerprint}::${chronicle.generatedAt}`;
    if (markdownCacheRef.current?.key === cacheKey && markdownCacheRef.current.markdown) {
      return { markdown: markdownCacheRef.current.markdown };
    }

    markdownAbortRef.current?.abort();
    const controller = new AbortController();
    markdownAbortRef.current = controller;
    setMarkdownLoading(true);
    try {
      const res = await api.getProjectChronicleMarkdown(targetGranularity, controller.signal);
      const md = typeof res?.markdown === 'string' ? res.markdown : '';
      if (md) {
        markdownCacheRef.current = { key: cacheKey, markdown: md };
        return { markdown: md };
      }
      return { markdown: null };
    } catch (err) {
      if (isAbortError(err)) {
        return { markdown: null, aborted: true };
      }
      // 兼容旧后端（尚未实现 /api/repo/chronicle/markdown 返回 404）时优雅回退到完整历程接口
      if (err instanceof ApiError && err.status === 404) {
        try {
          const fallback = await api.getProjectChronicle(false, targetGranularity, {
            includeMarkdown: true,
            signal: controller.signal,
          });
          const fallbackMd =
            typeof fallback?.fullMarkdown === 'string' ? fallback.fullMarkdown : '';
          if (fallbackMd) {
            markdownCacheRef.current = { key: cacheKey, markdown: fallbackMd };
            return { markdown: fallbackMd };
          }
        } catch (fallbackErr) {
          if (isAbortError(fallbackErr)) {
            return { markdown: null, aborted: true };
          }
        }
      }
      return { markdown: null };
    } finally {
      if (markdownAbortRef.current === controller) {
        markdownAbortRef.current = null;
      }
      if (mountedRef.current) {
        setMarkdownLoading(false);
      }
    }
  }, [chronicle, effectiveDisplayGranularity]);

  const handleCopyMarkdown = async () => {
    if (!chronicle) return;
    let markdown = chronicle.fullMarkdown;
    if (!markdown) {
      const resolved = await resolveChronicleMarkdown();
      if (!mountedRef.current || resolved.aborted) return;
      markdown = resolved.markdown ?? '';
    }
    if (!markdown) {
      showCopyFeedback('failed');
      return;
    }
    const ok = await copyTextToClipboard(markdown);
    if (!mountedRef.current) return;
    showCopyFeedback(ok ? 'copied' : 'failed');
  };

  const handleDownloadMarkdown = async () => {
    if (!chronicle) return;
    let markdown = chronicle.fullMarkdown;
    if (!markdown) {
      const resolved = await resolveChronicleMarkdown();
      if (!mountedRef.current || resolved.aborted) return;
      markdown = resolved.markdown ?? '';
    }
    if (!markdown) {
      showCopyFeedback('export-failed');
      return;
    }
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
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
    markdownCacheRef.current = null;
    if (repo?.repoPath) invalidateChronicleCache(repo.repoPath);
    const saved = await submitChronicle(payload);
    return Boolean(saved);
  };

  const handleClearChronicle = async () => {
    markdownCacheRef.current = null;
    if (repo?.repoPath) invalidateChronicleCache(repo.repoPath);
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
      {/* P1-3 瘦身双行顶栏：Row 1 单行摘要+统计，Row 2 单行粒度/视图+搜索/筛选+主干精简/⋯更多 */}
      <header className="bl-ch-header" data-testid="chronicle-header">
        <div className="bl-ch-header-row1">
          <div className="bl-ch-header-identity">
            <span className="caps bl-ch-repo-title shrink-0">
              {chronicle.repoName} · PROJECT CHRONICLE
            </span>
            <span
              className="bl-ch-badge shrink-0"
              data-tone={primaryMeta.tone}
              data-testid="chronicle-primary-origin"
            >
              {primaryMeta.shortLabel}
            </span>
            <span
              className="bl-ch-engine-pill shrink-0"
              data-testid="chronicle-engine-status"
              title={
                chronicle.generatedAt
                  ? `${engineStatusLabel} · 更新于 ${formatChronicleDate(chronicle.generatedAt)}`
                  : engineStatusLabel
              }
            >
              {engineStatusLabel}
            </span>
            {chronicle.aiEnriching && (
              <span
                className="bl-ch-enriching-pill shrink-0"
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
                className="bl-ch-engine-pill shrink-0"
                data-testid="chronicle-repo-file-badge"
                title="来自仓库内 .branch-lens/chronicle.* 文件，只读不可在界面直接删除"
              >
                仓内只读
              </span>
            )}
            {showTrunkLimitHint && (
              <span
                className="bl-ch-engine-pill bl-ch-trunk-limit-pill shrink-0"
                data-testid="chronicle-trunk-limit-hint"
                title="完整提交模式默认仅展示最近 120 条主干提交，以保证大仓库画布 60fps 流畅交互"
              >
                仅展示最近 120 条主干提交
              </span>
            )}
            {!isRedundantAutoOverview(chronicle) && (
              <p
                className="bl-ch-overview-inline"
                data-testid="chronicle-overview-inline"
                title={chronicle.overview}
              >
                {chronicle.overview}
              </p>
            )}
          </div>

          <div
            className="bl-ch-stats-inline"
            aria-label="开发历程统计"
            title={
              chronicle.generatedAt
                ? `更新于 ${formatChronicleDate(chronicle.generatedAt)} · 三层来源分布：Agent ${chronicle.stats.agentNativeCount} / 任务 ${chronicle.stats.branchLensTaskCount} / AI·Git ${chronicle.stats.aiOrStaticCount}`
                : undefined
            }
          >
            <span>
              <strong className="mono">{chronicle.stats.totalPhases}</strong> 阶段
            </span>
            <span className="bl-ch-stat-dot" aria-hidden="true">·</span>
            <span>
              <strong className="mono">{chronicle.stats.totalNodes}</strong> 节点
            </span>
            <span className="bl-ch-stat-dot" aria-hidden="true">·</span>
            <span>
              <strong className="mono">{chronicle.stats.mergedCount}</strong> 已合入
            </span>
            <span className="bl-ch-stat-sep" aria-hidden="true">|</span>
            <span className="mono bl-ch-stats-sources-inline">
              Agent {chronicle.stats.agentNativeCount} · 任务 {chronicle.stats.branchLensTaskCount} · Git{' '}
              {chronicle.stats.aiOrStaticCount}
            </span>
          </div>
        </div>

        {/* 温和提醒条：聚焦范围 / 降级原因 / 过期资料 / 请求错误 */}
        {(chronicle.aiFallbackReason || hasStaleNodes || focusedNode || error) && (
          <div className="bl-ch-notices">
            {focusedNode && (
              <div
                className="bl-ch-notice flex items-center justify-between gap-2"
                data-testid="chronicle-focus-banner"
              >
                <span className="truncate">
                  当前聚焦子树：<strong>{focusedNode.title}</strong>（仅展示该节点及派生分支，镜头保持原位）
                </span>
                <button
                  type="button"
                  data-testid="chronicle-exit-focus-btn"
                  onClick={() => setRepoFocusedNodeId(canvasKey, null)}
                  className="bl-pill-action text-[11px] shrink-0"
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

        {/* Row 2：统一单行控制栏（左：粒度 + 视图；中：搜索定位 + 4 维筛选；右：主干精简 + ⋯ 更多） */}
        <div className="bl-ch-toolbar" data-testid="chronicle-toolbar">
          <div className="bl-ch-toolbar-left">
            <div
              className="bl-ch-view-switch bl-ch-granularity-switch"
              role="radiogroup"
              aria-label="开发历程聚合粒度"
              data-testid="chronicle-granularity-switch"
            >
              {GRANULARITY_OPTIONS.map((opt) => {
                const disabledByNoGit = noGitCommits && opt.id !== 'requirement';
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={granularity === opt.id}
                    disabled={disabledByNoGit}
                    data-testid={`chronicle-granularity-${opt.id}`}
                    data-active={granularity === opt.id ? 'true' : 'false'}
                    onClick={() => {
                      if (!disabledByNoGit) setGranularity(opt.id);
                    }}
                    className="bl-ch-switch-btn disabled:opacity-40 disabled:cursor-not-allowed"
                    title={
                      disabledByNoGit
                        ? '当前工作区尚未产生 Git 提交，首次提交后解锁'
                        : opt.title
                    }
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="bl-ch-view-switch" role="tablist" aria-label="历程视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'swimlane'}
                data-testid="chronicle-tab-swimlane"
                onClick={() => setRepoViewMode(repoKey, 'swimlane', true)}
                className="bl-ch-switch-btn"
                data-active={viewMode === 'swimlane' ? 'true' : 'false'}
                title="演进泳道图"
              >
                泳道
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'timeline'}
                data-testid="chronicle-tab-timeline"
                onClick={() => setRepoViewMode(repoKey, 'timeline', true)}
                className="bl-ch-switch-btn"
                data-active={viewMode === 'timeline' ? 'true' : 'false'}
                title="纵向编年汇报"
              >
                编年
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'trace'}
                data-testid="chronicle-view-trace"
                onClick={() => setRepoViewMode(repoKey, 'trace', true)}
                className="bl-ch-switch-btn"
                data-active={viewMode === 'trace' ? 'true' : 'false'}
                title="执行轨迹检查器（三轨时间轴与单步明细）"
              >
                轨迹
              </button>
            </div>
          </div>

          {viewMode !== 'trace' && (
          <div className="bl-ch-toolbar-mid">
            {/* P1-6 节点快速搜索定位 */}
            <div className="bl-ch-search-box" data-active={trimmedSearch ? 'true' : 'false'}>
              <span className="bl-ch-search-icon" aria-hidden="true">⌕</span>
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={handleSearchChange}
                onKeyDown={handleSearchKeyDown}
                placeholder="定位节点 / 分支 / SHA…"
                aria-label="搜索历程节点"
                data-testid="chronicle-search-input"
                className="bl-ch-search-input"
              />
              {trimmedSearch ? (
                <div className="bl-ch-search-controls">
                  <span
                    className="bl-ch-search-count mono"
                    data-testid="chronicle-search-count"
                    data-empty={searchMatches.length === 0 ? 'true' : 'false'}
                  >
                    {searchMatches.length > 0 ? `${activeSearchIdx + 1}/${searchMatches.length}` : '0/0'}
                  </span>
                  {searchMatches.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={() => jumpToSearchIndex(activeSearchIdx - 1)}
                        aria-label="上一条匹配"
                        title="上一条匹配 (Shift+Enter)"
                        data-testid="chronicle-search-prev"
                        className="bl-ch-search-btn"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        onClick={() => jumpToSearchIndex(activeSearchIdx + 1)}
                        aria-label="下一条匹配"
                        title="下一条匹配 (Enter)"
                        data-testid="chronicle-search-next"
                        className="bl-ch-search-btn"
                      >
                        ↓
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={cancelSearchAndRestore}
                    aria-label="清空搜索并恢复视角"
                    title="清空搜索并恢复视角 (Esc)"
                    data-testid="chronicle-search-clear"
                    className="bl-ch-search-btn"
                  >
                    ×
                  </button>
                </div>
              ) : (
                <kbd className="bl-ch-search-kbd mono" aria-hidden="true">/</kbd>
              )}
            </div>

            {/* 4 维筛选（Apple Liquid Glass 3D 锚定下拉框） */}
            <div className="bl-ch-filters">
              <LiquidSelect
                ariaLabel="按阶段筛选"
                testId="chronicle-filter-phase"
                value={filters.phaseId}
                defaultValue="all"
                minMenuWidth={184}
                options={[
                  { value: 'all', label: `全部阶段 (${chronicle.phases.length})` },
                  ...chronicle.phases.map((p) => ({
                    value: p.id,
                    label: `${String(p.order).padStart(2, '0')} · ${p.title}`,
                  })),
                ]}
                onChange={(next) =>
                  setRepoFilters(canvasKey, (prev) => ({ ...prev, phaseId: next }))
                }
                className="bl-ch-filter-select"
              />

              <LiquidSelect
                ariaLabel="按来源筛选"
                testId="chronicle-filter-origin"
                value={filters.originGroup}
                defaultValue="all"
                minMenuWidth={164}
                options={ORIGIN_FILTER_OPTIONS}
                onChange={(next) =>
                  setRepoFilters(canvasKey, (prev) => ({ ...prev, originGroup: next }))
                }
                className="bl-ch-filter-select"
              />

              {conversationSourceOptions.length > 0 && (
                <LiquidSelect
                  ariaLabel="按对话来源筛选"
                  testId="chronicle-filter-conversation-source"
                  value={filters.conversationSource ?? 'all'}
                  defaultValue="all"
                  minMenuWidth={172}
                  options={conversationSourceOptions}
                  onChange={(next) =>
                    setRepoFilters(canvasKey, (prev) => ({ ...prev, conversationSource: next }))
                  }
                  className="bl-ch-filter-select bl-ch-filter-source-select"
                />
              )}

              <LiquidSelect
                ariaLabel="按状态筛选"
                testId="chronicle-filter-status"
                value={filters.statusGroup}
                defaultValue="all"
                minMenuWidth={154}
                options={STATUS_FILTER_OPTIONS}
                onChange={(next) =>
                  setRepoFilters(canvasKey, (prev) => ({ ...prev, statusGroup: next }))
                }
                className="bl-ch-filter-select"
              />

              <LiquidSelect
                ariaLabel="按前后端类型筛选"
                testId="chronicle-filter-impact"
                value={filters.impact}
                defaultValue="all"
                minMenuWidth={140}
                options={IMPACT_FILTER_OPTIONS}
                onChange={(next) =>
                  setRepoFilters(canvasKey, (prev) => ({ ...prev, impact: next }))
                }
                className="bl-ch-filter-select"
              />

              {filtersActive && (
                <button
                  type="button"
                  onClick={() => setRepoFilters(canvasKey, DEFAULT_CHRONICLE_FILTERS)}
                  className="bl-pill-action text-[11.5px] whitespace-nowrap"
                >
                  重置 ({filteredNodes.length}/{chronicle.nodes.length})
                </button>
              )}
            </div>
          </div>
          )}

          {/* 右侧操作组：阶段总结直达开关 + 完整提交主干精简开关 + ⋯ 更多下拉菜单 */}
          <div className="bl-ch-actions">
            {viewMode !== 'trace' && (
              <button
                type="button"
                aria-pressed={showPhaseSummary}
                data-active={showPhaseSummary ? 'true' : undefined}
                onClick={toggleShowPhaseSummary}
                data-testid="chronicle-phase-summary-toggle"
                className="bl-pill-action bl-ch-summary-toggle text-[11.5px] font-medium whitespace-nowrap"
                title={
                  showPhaseSummary
                    ? '当前展示每个阶段 / 每天的说人话总结（点击隐藏以收紧画布高度）'
                    : '展开每个阶段 / 每天的说人话 AI 总结'
                }
              >
                <span aria-hidden="true">✦</span>
                <span>阶段总结</span>
              </button>
            )}

            {viewMode === 'swimlane' && granularity === 'commit' && (
              <button
                type="button"
                aria-pressed={trunkCollapseEnabled}
                onClick={() => setTrunkCollapseEnabled(canvasKey, !trunkCollapseEnabled)}
                data-testid="chronicle-trunk-collapse-toggle"
                className="bl-pill-action text-[11.5px] font-medium whitespace-nowrap"
                style={{ color: trunkCollapseEnabled ? 'var(--accent)' : undefined }}
                title="开启时折叠无分叉/合入锚点且无标签的常规主干提交，点击折叠胶囊可单段展开"
              >
                主干精简：{trunkCollapseEnabled ? '开' : '关'}
                {trunkCollapseEnabled && trunkPreviewSummary.hiddenCount > 0
                  ? ` (-${trunkPreviewSummary.hiddenCount})`
                  : ''}
              </button>
            )}

            {copyFeedback !== 'idle' && (
              <span
                className="bl-ch-copy-toast mono shrink-0"
                data-testid="chronicle-copy-toast"
                role="status"
                aria-live="polite"
              >
                {copyFeedback === 'copied'
                  ? '✓ 已复制'
                  : copyFeedback === 'export-failed'
                    ? '导出失败'
                    : '复制失败'}
              </span>
            )}

            <div ref={moreMenuRef} className="bl-ch-more-wrap">
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={moreMenuOpen}
                onClick={() => setMoreMenuOpen((v) => !v)}
                data-testid="chronicle-more-menu-btn"
                data-active={moreMenuOpen || submitOpen ? 'true' : 'false'}
                className="bl-pill-action text-[12px] font-medium whitespace-nowrap"
                title="更多操作（自动整理、重新梳理、导出与录入历程）"
              >
                ⋯ 更多{hasLockedPositions ? ' *' : ''}
              </button>

              {moreMenuOpen && (
                <div
                  role="menu"
                  aria-label="开发历程更多操作"
                  data-testid="chronicle-more-menu"
                  className="bl-ch-more-menu"
                >
                  {viewMode === 'swimlane' && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        autoArrange(canvasKey);
                        setMoreMenuOpen(false);
                      }}
                      data-testid="chronicle-auto-arrange-btn"
                      className="bl-ch-more-item"
                      title="清空手动拖拽位置并重新适配画布视角"
                    >
                      <span>自动整理{hasLockedPositions ? ' *' : ''}</span>
                      <span className="bl-ch-more-hint">重置布局</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    disabled={loading}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      markdownCacheRef.current = null;
                      if (repo?.repoPath) invalidateChronicleCache(repo.repoPath, granularity);
                      void loadChronicle(true, granularity);
                    }}
                    data-testid="chronicle-refresh-btn"
                    className="bl-ch-more-item"
                  >
                    <span>{loading ? '梳理中…' : '↻ 重新梳理历程'}</span>
                  </button>

                  <div className="bl-ch-more-sep" role="separator" />

                  <button
                    type="button"
                    role="menuitem"
                    disabled={markdownLoading}
                    onClick={() => void handleCopyMarkdown()}
                    data-testid="chronicle-copy-md-btn"
                    className="bl-ch-more-item"
                  >
                    <span>
                      {markdownLoading
                        ? '拉取 Markdown 中…'
                        : copyFeedback === 'copied'
                          ? '✓ 已复制 Markdown'
                          : copyFeedback === 'failed'
                            ? '复制失败'
                            : '复制 .md'}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={markdownLoading}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void handleDownloadMarkdown();
                    }}
                    data-testid="chronicle-download-md-btn"
                    className="bl-ch-more-item"
                  >
                    <span>{markdownLoading ? '准备导出中…' : '导出开发历程 (.md)'}</span>
                  </button>

                  <div className="bl-ch-more-sep" role="separator" />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setSubmitOpen((v) => !v);
                      setMoreMenuOpen(false);
                    }}
                    data-testid="chronicle-toggle-submit-btn"
                    className="bl-ch-more-item"
                    data-active={submitOpen ? 'true' : 'false'}
                  >
                    <span>录入 / 更新历程</span>
                  </button>
                  {canClearPrivateChronicle && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={submitting}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        void handleClearChronicle();
                      }}
                      data-testid="chronicle-toolbar-clear-btn"
                      className="bl-ch-more-item bl-ch-more-item-danger"
                    >
                      <span>清除私有提交</span>
                    </button>
                  )}
                </div>
              )}
            </div>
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
        <div
          className="bl-ch-main-pane"
          data-granularity-switching={isShowingPreviousGranularity ? 'true' : 'false'}
        >
          {granularityMismatch && loading && (
            <div
              className="bl-ch-granularity-loading-bar"
              data-testid="chronicle-granularity-loading"
              role="status"
              aria-live="polite"
            >
              <span className="bl-ch-granularity-spinner" aria-hidden="true" />
              <span>
                {cachedForTarget ? '正在后台同步最新粒度数据…' : '正在切换并聚合当前粒度历程…'}
              </span>
            </div>
          )}

          {(viewMode === 'trace' || traceMountedRepoKey === repoKey) && (
            <div
              data-testid="chronicle-trace-keepalive-pane"
              data-active={viewMode === 'trace' ? 'true' : 'false'}
              hidden={viewMode !== 'trace'}
              style={viewMode === 'trace' ? undefined : { display: 'none' }}
              className={
                viewMode === 'trace'
                  ? 'flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden'
                  : undefined
              }
            >
              <Suspense
                fallback={
                  <div className="flex-1 flex flex-col items-center justify-center gap-3">
                    <div className="bl-spinner" />
                    <span className="text-xs" style={{ color: 'var(--muted)' }}>
                      正在加载执行轨迹检查器…
                    </span>
                  </div>
                }
              >
                <LazyExecutionTraceView
                  key={repoKey}
                  mode="chronicle"
                  repoKey={repoKey}
                  target={resolvedTraceTarget}
                  onTargetChange={setTraceTarget}
                  onBackToCanvas={handleBackToCanvas}
                />
              </Suspense>
            </div>
          )}

          {viewMode !== 'trace' &&
            (filteredNodes.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-3 p-10 text-center">
                <div className="text-[14px] font-medium">当前筛选条件下暂无匹配节点</div>
                <div className="text-[12px]" style={{ color: 'var(--muted)' }}>
                  尝试放宽阶段、来源、状态或前后端类型筛选条件。
                </div>
                {filtersActive && (
                  <button
                    type="button"
                    onClick={() => setRepoFilters(displayCanvasKey, DEFAULT_CHRONICLE_FILTERS)}
                    className="sheet-btn"
                  >
                    重置全部筛选
                  </button>
                )}
              </div>
            ) : viewMode === 'swimlane' ? (
              <ChronicleSwimlaneGraph
                repoKey={displayCanvasKey}
                baseBranch={chronicle.baseBranch}
                phases={chronicle.phases}
                nodes={chronicle.nodes}
                edges={chronicle.edges}
                filters={filters}
                selectedNodeId={isShowingPreviousGranularity ? null : selectedNodeId}
                focusedNodeId={focusedNodeId}
                trunkCollapseEnabled={effectiveTrunkCollapseEnabled}
                expandedTrunkSegmentIds={expandedTrunkSet}
                collapsedBranchIds={collapsedBranchSet}
                lockedPositions={lockedPositions}
                trunkFold={sharedTrunkFold}
                arrangeSeq={arrangeSeq}
                canvasHandleRef={canvasHandleRef}
                searchMatchIds={searchMatchIds}
                activeDshSessionId={activeDshSessionId}
                showPhaseSummary={showPhaseSummary}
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
                selectedNodeId={isShowingPreviousGranularity ? null : selectedNodeId}
                showPhaseSummary={showPhaseSummary}
                onSelectNode={handleSelectTimelineNode}
              />
            ))}
        </div>

        {viewMode !== 'trace' && selectedNode && !isShowingPreviousGranularity && (
          <ChronicleDetailDrawer
            key={selectedNode.id}
            node={selectedNode}
            baseBranch={chronicle.baseBranch}
            phase={selectedPhase}
            hasForkChildren={selectedNodeHasForkChildren}
            isFocused={focusedNodeId === selectedNode.id}
            onFocusNode={handleFocusNode}
            onOpenTrace={(node) => {
              const source = resolveTraceSourceFromChronicleNode(node);
              setTraceTarget({
                source,
                sessionId: node.requirementMeta?.sessionId,
                taskId: node.evidence.taskId,
                nodeId: node.id,
                turnIndex: node.requirementMeta?.turnIndex,
              });
              setRepoViewMode(repoKey, 'trace', true);
            }}
            onClose={handleCloseDrawer}
          />
        )}
      </div>
    </div>
  );
};
