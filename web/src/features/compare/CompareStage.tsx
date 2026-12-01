import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import '../../styles/features/compare.css';
import { api } from '../../api';
import { useHost } from '../../hooks/useHost';
import {
  VIEWPORT_PRESETS,
  useAnnotationStore,
  useRepoStore,
  useTaskStore,
  useUiStore,
  writeStoredCodeDiffMode,
  type CodeDiffDisplayMode,
  type CompareSurface,
  type ViewportPreset,
  type VisualDiffReportModalRequest,
} from '../../stores';
import type {
  BranchNode,
  CompareTarget,
  CompareTargetsResponse,
  DiscoveredPageRoute,
  PreviewInstance,
  ResponsiveViewportSpec,
  SpotlightBatchItemInput,
  SpotlightElementSnapshot,
} from '../../types';
import { CompareToolbar, type CompareViewMode } from './CompareToolbar';

const LazyCodeDiffStage = React.lazy(() =>
  import('./CodeDiffStage').then((m) => ({ default: m.CodeDiffStage })),
);
const LazyResponsiveMatrixStage = React.lazy(() =>
  import('./ResponsiveMatrixStage').then((m) => ({ default: m.ResponsiveMatrixStage })),
);
import { LiveDiffPanel } from './LiveDiffPanel';
import { PickedElementsTray } from './PickedElementsTray';
import { SpotlightExplainPopover } from './SpotlightExplainPopover';
import { ViewportRuler } from './ViewportRuler';
import { useElementPicker, type PickedElementEntry } from './hooks/useElementPicker';
import { useFrameBridge, type FrameSlot } from './hooks/useFrameBridge';
import { useScrollSync } from './hooks/useScrollSync';
import { useSessionCapture } from './hooks/useSessionCapture';
import { useSpaRouteSync } from './hooks/useSpaRouteSync';
import { useSpotlight } from './hooks/useSpotlight';
import { useSpotlightExplain } from './hooks/useSpotlightExplain';
import { buildFrameUrl } from './lib/buildFrameUrl';
import { computeLiveDiffs, toSpotlightElementSnapshot } from './lib/computeLiveDiffs';
import { resolveNonLoginTargetRoute } from './lib/loginRoute';
import { StageCanvas } from './views/StageCanvas';
import { computeHiddenSlots } from './views/stageLayout';

export type { CompareViewMode };

interface CompareStageProps {
  /** 跨 ModeTab 保活态门控：仅在 Compare 视图处于前台时为 true（默认 true 兼容独立渲染） */
  active?: boolean;
  /** 可选显式覆盖后台静默 AI 预加载开关；默认读取 config.ai.autoPreloadAi !== false */
  autoPreloadAi?: boolean;
  branches: BranchNode[];
  instances: Record<string, PreviewInstance>;
  baseRef: string | null;
  targetRef: string | null;
  compareSurface?: CompareSurface;
  codeDiffMode?: CodeDiffDisplayMode;
  changeSummary?: CompareTargetsResponse['changeSummary'] | null;
  onCompareSurfaceChange?: (surface: CompareSurface) => void;
  onCodeDiffModeChange?: (mode: CodeDiffDisplayMode) => void;
  onOpenBackendDiff?: (mode: CodeDiffDisplayMode) => void;
  route: string;
  onRouteChange: (route: string) => void;
  compareTargets: CompareTarget[];
  allRoutes?: DiscoveredPageRoute[];
  routeParams?: Record<string, string>;
  onSaveRouteParams?: (patch: Record<string, string>) => Promise<void> | void;
  mockAuthEnabled?: boolean;
  onToggleMockAuth?: (next: boolean) => Promise<void> | void;
  canAutoLogin?: boolean;
  onAutoLogin?: () => Promise<void> | void;
  sessionSyncVersion?: number;
  hasSavedSession: boolean;
  onSessionSaved: () => void;
  onClearSession: () => void;
  viewport: ViewportPreset;
  onViewportChange: (v: ViewportPreset) => void;
  onBaseChange: (ref: string) => void;
  onTargetChange: (ref: string) => void;
  onSwap: () => void;
  onRetryStart: (ref: string) => void;
  onGoAnnotate: () => void;
  onOpenVisualReport?: (req: VisualDiffReportModalRequest) => void;
  onOpenPrDraft?: () => void;
  onBackToTree: () => void;
  onOpenLogs: () => void;
}

export const CompareStage: React.FC<CompareStageProps> = ({
  active = true,
  autoPreloadAi,
  branches,
  instances,
  baseRef,
  targetRef,
  compareSurface = 'visual',
  codeDiffMode,
  changeSummary,
  onCompareSurfaceChange,
  onCodeDiffModeChange,
  onOpenBackendDiff,
  route,
  onRouteChange,
  compareTargets,
  allRoutes,
  routeParams,
  onSaveRouteParams,
  mockAuthEnabled,
  onToggleMockAuth,
  canAutoLogin,
  onAutoLogin,
  sessionSyncVersion,
  hasSavedSession,
  onSessionSaved,
  onClearSession,
  viewport,
  onViewportChange,
  onBaseChange,
  onTargetChange,
  onSwap,
  onRetryStart,
  onGoAnnotate,
  onOpenVisualReport,
  onOpenPrDraft,
  onBackToTree,
  onOpenLogs,
}) => {
  const { isHarnessPanel } = useHost();
  const userChangedViewModeRef = useRef(false);
  const [viewMode, setViewModeState] = useState<CompareViewMode>(() =>
    isHarnessPanel ? 'single' : 'split',
  );
  const setViewMode = useCallback((next: CompareViewMode) => {
    userChangedViewModeRef.current = true;
    setViewModeState(next);
  }, []);

  useEffect(() => {
    if (isHarnessPanel && !userChangedViewModeRef.current) {
      setViewModeState('single');
    }
  }, [isHarnessPanel]);
  const [sliderPos, setSliderPos] = useState(50);
  const [opacity, setOpacity] = useState(50);
  const [draggingSlider, setDraggingSlider] = useState(false);
  const [holdingOriginal, setHoldingOriginal] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [syncEnabled, setSyncEnabled] = useState(true);
  const [mockAuthBusy, setMockAuthBusy] = useState(false);
  const [autoLoginBusy, setAutoLoginBusy] = useState(false);
  const [localCodeDiffMode, setLocalCodeDiffMode] = useState<CodeDiffDisplayMode | undefined>(
    undefined,
  );
  const [preferredCodeFile, setPreferredCodeFile] = useState<string | null>(null);
  const [spotlightEnabled, setSpotlightEnabled] = useState(true);
  const [activeDiffIdx, setActiveDiffIdx] = useState(0);
  const effectiveCodeDiffMode = codeDiffMode ?? localCodeDiffMode;

  const stageBodyRef = useRef<HTMLDivElement>(null);
  const sliderContainerRef = useRef<HTMLDivElement>(null);
  const sliderPercentRef = useRef<HTMLSpanElement>(null);
  const sliderPosRef = useRef(sliderPos);
  sliderPosRef.current = sliderPos;
  const iframeARef = useRef<HTMLIFrameElement>(null);
  const iframeBRef = useRef<HTMLIFrameElement>(null);
  const rescanTimerRef = useRef<number | null>(null);
  const prevLayoutRef = useRef<{
    key: string;
    paused: boolean;
  } | null>(null);
  const prevContainerSizeRef = useRef<{ width: number; height: number } | null>(null);
  const spotlightHoverSyncRef = useRef<((id: number | null) => void) | null>(null);
  const handleSpotlightHoverChange = useCallback((id: number | null) => {
    spotlightHoverSyncRef.current?.(id);
  }, []);

  // 一级/二级统一安全保活门控：仅当前台处于 compare 且子舞台为 visual 时激活
  const stageActive = active && compareSurface === 'visual';
  const [hasMountedVisual, setHasMountedVisual] = useState(() => stageActive);
  useEffect(() => {
    if (stageActive && !hasMountedVisual) {
      setHasMountedVisual(true);
    }
  }, [stageActive, hasMountedVisual]);

  const baseInst = baseRef ? instances[baseRef] : undefined;
  const targetInst = targetRef ? instances[targetRef] : undefined;
  const baseLabel = branches.find((b) => b.ref === baseRef)?.label || baseRef || '未选择';
  const targetLabel = branches.find((b) => b.ref === targetRef)?.label || targetRef || '未选择';

  const trustedBasePreviewUrl = baseInst?.status === 'ready' ? baseInst.previewUrl : null;
  const trustedTargetPreviewUrl = targetInst?.status === 'ready' ? targetInst.previewUrl : null;
  const baseInstanceId = baseInst?.status === 'ready' ? baseInst.id : null;
  const targetInstanceId = targetInst?.status === 'ready' ? targetInst.id : null;
  const baseInstanceStartedAt = baseInst?.status === 'ready' ? baseInst.startedAt : null;
  const targetInstanceStartedAt = targetInst?.status === 'ready' ? targetInst.startedAt : null;
  const baseUrl = buildFrameUrl(trustedBasePreviewUrl, route, reloadNonce, 'a');
  const targetUrl = buildFrameUrl(trustedTargetPreviewUrl, route, reloadNonce, 'b');
  const rawHiddenSlots = computeHiddenSlots(viewMode, holdingOriginal, baseUrl, targetUrl);
  // 护栏 1：非激活时强制双侧隐藏，暂停桥接/同步/采集并自动 blur iframe 焦点
  const hiddenSlots = useMemo(
    () => (stageActive ? rawHiddenSlots : { a: true, b: true }),
    [stageActive, rawHiddenSlots.a, rawHiddenSlots.b],
  );
  const anySlotHidden = hiddenSlots.a || hiddenSlots.b;

  const bridgeA = useFrameBridge(iframeARef, 'a', baseUrl, route, hiddenSlots.a);
  const bridgeB = useFrameBridge(iframeBRef, 'b', targetUrl, route, hiddenSlots.b);
  const { post: postA, rescan: rescanA, resetSnapshot: resetSnapshotA } = bridgeA;
  const { post: postB, rescan: rescanB, resetSnapshot: resetSnapshotB } = bridgeB;

  const liveDiffs = useMemo(
    () => computeLiveDiffs(bridgeA.snapshot, bridgeB.snapshot),
    [bridgeA.snapshot, bridgeB.snapshot],
  );
  const isOnLoginScreen = !!(bridgeA.snapshot?.isLoginLike || bridgeB.snapshot?.isLoginLike);

  const postToFrame = useCallback(
    (slot: FrameSlot, payload: Record<string, unknown>) => {
      if (slot === 'a') postA(payload);
      else postB(payload);
    },
    [postA, postB],
  );

  const triggerDomRescan = useCallback(() => {
    if (!hiddenSlots.a) rescanA();
    if (!hiddenSlots.b) rescanB();
  }, [rescanA, rescanB, hiddenSlots.a, hiddenSlots.b]);

  const rescanSlot = useCallback(
    (slot: FrameSlot) => {
      if (slot === 'a') {
        if (!hiddenSlots.a) rescanA();
      } else if (!hiddenSlots.b) {
        rescanB();
      }
    },
    [rescanA, rescanB, hiddenSlots.a, hiddenSlots.b],
  );

  const { baseFrameSrc, targetFrameSrc, onFrameLoadA, onFrameLoadB } = useSpaRouteSync({
    route,
    reloadNonce,
    slotA: {
      iframeRef: iframeARef,
      previewUrl: trustedBasePreviewUrl,
      refName: baseRef,
      instanceId: baseInstanceId,
      startedAt: baseInstanceStartedAt,
      hidden: hiddenSlots.a,
    },
    slotB: {
      iframeRef: iframeBRef,
      previewUrl: trustedTargetPreviewUrl,
      refName: targetRef,
      instanceId: targetInstanceId,
      startedAt: targetInstanceStartedAt,
      hidden: hiddenSlots.b,
    },
    postToFrame,
    rescanSlot,
  });

  const clearSpotlightBoxes = useCallback(() => {
    postToFrame('a', { type: 'bl:highlight', highlights: [], activeId: null });
    postToFrame('b', { type: 'bl:highlight', highlights: [], activeId: null });
  }, [postToFrame]);

  // blend（像素差异）模式下暂停推送高亮红框，避免 mix-blend-mode: difference 反色产生青色噪框
  const spotlightPaused = anySlotHidden || viewMode === 'blend';

  const toggleSpotlight = useCallback(() => {
    setSpotlightEnabled((v) => !v);
  }, []);
  const enableSpotlight = useCallback(() => {
    setSpotlightEnabled(true);
  }, []);
  const resetActiveDiff = useCallback(() => {
    setActiveDiffIdx(0);
  }, []);

  const scheduleLayoutRescan = useCallback(
    (clearFirst: boolean) => {
      if (rescanTimerRef.current !== null) {
        window.clearTimeout(rescanTimerRef.current);
        rescanTimerRef.current = null;
      }
      if (clearFirst) {
        clearSpotlightBoxes();
      }
      if (!stageActive || spotlightPaused) return;
      rescanTimerRef.current = window.setTimeout(() => {
        rescanTimerRef.current = null;
        triggerDomRescan();
      }, 120);
    },
    [clearSpotlightBoxes, stageActive, spotlightPaused, triggerDomRescan],
  );

  // 切换对比模式或视口尺寸（含 auto/满屏 ↔ 固定 1280px 等预设 id 变化）时，先清旧高亮并短防抖重算最新 DOM 坐标
  useEffect(() => {
    const layoutKey = `${viewMode}:${viewport.id}:${viewport.width}x${viewport.height}`;
    const prev = prevLayoutRef.current;
    prevLayoutRef.current = { key: layoutKey, paused: spotlightPaused };
    if (!prev || prev.key === layoutKey) return;
    const clearFirst = !prev.paused && !spotlightPaused;
    scheduleLayoutRescan(clearFirst);
  }, [viewMode, viewport.id, viewport.width, viewport.height, spotlightPaused, scheduleLayoutRescan]);

  // 护栏 3：非激活时暂停 ResizeObserver，防止 display:none 的 0×0 假尺寸触发 bl:scan-dom 污染 liveDiffs
  useEffect(() => {
    if (!stageActive || typeof ResizeObserver === 'undefined') return;
    const el = stageBodyRef.current;
    if (!el) return;
    prevContainerSizeRef.current = null;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      if (w <= 0 || h <= 0) return;
      const prev = prevContainerSizeRef.current;
      prevContainerSizeRef.current = { width: w, height: h };
      if (!prev) return;
      if (Math.abs(prev.width - w) < 2 && Math.abs(prev.height - h) < 2) return;
      scheduleLayoutRescan(!spotlightPaused);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [stageActive, spotlightPaused, scheduleLayoutRescan]);

  // 护栏 5：切离激活态立刻取消挂起重扫；切回激活态时触发一次防抖 rescanAll()
  const prevStageActiveRef = useRef(stageActive);
  useEffect(() => {
    const wasActive = prevStageActiveRef.current;
    prevStageActiveRef.current = stageActive;
    if (!stageActive) {
      if (rescanTimerRef.current !== null) {
        window.clearTimeout(rescanTimerRef.current);
        rescanTimerRef.current = null;
      }
      return;
    }
    if (!wasActive) {
      scheduleLayoutRescan(false);
    }
  }, [stageActive, scheduleLayoutRescan]);

  useEffect(() => {
    return () => {
      if (rescanTimerRef.current !== null) {
        window.clearTimeout(rescanTimerRef.current);
        rescanTimerRef.current = null;
      }
    };
  }, []);

  const {
    picking,
    canPick,
    pickedItems,
    stopPicking,
    togglePicking,
    removePicked,
    clearPicked,
  } = useElementPicker({
    iframeARef,
    iframeBRef,
    basePreviewUrl: trustedBasePreviewUrl,
    targetPreviewUrl: trustedTargetPreviewUrl,
    baseInstanceId,
    targetInstanceId,
    baseRef,
    targetRef,
    route,
    reloadNonce,
    hiddenSlots,
    postToFrame,
  });

  // 护栏 4：非激活态自动退出元素点选模式，清除全局 Escape 键盘监听
  useEffect(() => {
    if (!stageActive && picking) {
      stopPicking();
    }
  }, [stageActive, picking, stopPicking]);

  const storeAutoPreloadAi = useRepoStore((s) => s.config?.ai?.autoPreloadAi);
  const repoHash = useRepoStore((s) => s.repo?.repoHash ?? '');
  const repoPath = useRepoStore((s) => s.repo?.repoPath ?? '');
  const effectiveAutoPreloadAi = autoPreloadAi ?? storeAutoPreloadAi !== false;
  const activeDiffPreloadScopeRef = useRef<string | null>(null);
  const lastDiffPreloadKeyRef = useRef<string | null>(null);

  const baseSha = branches.find((b) => b.ref === baseRef)?.sha ?? '';
  const targetSha = branches.find((b) => b.ref === targetRef)?.sha ?? '';

  // REQ-042：进入对比页且分支对就绪时，防抖 350ms 后台静默预加载 diff-explain；切分支/切仓/离开自动取消
  useEffect(() => {
    const scopeKey =
      baseRef && targetRef
        ? `diff::${repoHash || repoPath || 'repo'}::${baseRef}::${targetRef}`
        : null;
    const dedupeKey = scopeKey ? `${scopeKey}::${baseSha}::${targetSha}` : null;

    if (!effectiveAutoPreloadAi || !active || !baseRef || !targetRef || !scopeKey || !dedupeKey) {
      const prevScope = activeDiffPreloadScopeRef.current;
      if (prevScope) {
        activeDiffPreloadScopeRef.current = null;
        lastDiffPreloadKeyRef.current = null;
        void api.preloadAi({ kind: 'cancel', scopeKey: prevScope }).catch(() => {});
      }
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      if (lastDiffPreloadKeyRef.current === dedupeKey) return;
      lastDiffPreloadKeyRef.current = dedupeKey;
      activeDiffPreloadScopeRef.current = scopeKey;
      void api
        .preloadAi({
          kind: 'diff-explain',
          baseRef,
          targetRef,
          scopeKey,
        })
        .catch(() => {});
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (activeDiffPreloadScopeRef.current === scopeKey) {
        activeDiffPreloadScopeRef.current = null;
        lastDiffPreloadKeyRef.current = null;
        void api.preloadAi({ kind: 'cancel', scopeKey }).catch(() => {});
      }
    };
  }, [effectiveAutoPreloadAi, active, baseRef, targetRef, baseSha, targetSha, repoHash, repoPath]);

  const {
    aiExplainMode,
    interactive: spotlightInteractive,
    activeExplain,
    batchProgress,
    toggleAiExplainMode,
    disableAiExplainMode,
    closeExplain,
    retryExplain,
    explainSpotAt,
  } = useSpotlightExplain({
    active,
    autoPreloadAi: effectiveAutoPreloadAi,
    baseRef,
    targetRef,
    route,
    reloadNonce,
    compareSurface,
    liveDiffs,
    spotlightEnabled,
    spotlightPaused,
    picking,
    iframeARef,
    iframeBRef,
    basePreviewUrl: trustedBasePreviewUrl,
    targetPreviewUrl: trustedTargetPreviewUrl,
    hiddenSlots,
    onEnableSpotlight: enableSpotlight,
    onStopPicking: stopPicking,
    onSelectDiffIdx: setActiveDiffIdx,
    onHoverSpotChange: handleSpotlightHoverChange,
  });

  const { focusDiffSpot, setHoverId: setSpotlightHoverId } = useSpotlight({
    liveDiffs,
    postToFrame,
    paused: spotlightPaused,
    spotlightEnabled,
    activeDiffIdx,
    onActiveDiffIdxChange: setActiveDiffIdx,
    interactive: spotlightInteractive,
  });
  spotlightHoverSyncRef.current = setSpotlightHoverId;

  const handleNavigateExplain = useCallback(
    (delta: -1 | 1) => {
      if (liveDiffs.length === 0) return;
      const curIdx = activeExplain
        ? Math.max(0, liveDiffs.findIndex((d) => d.id === activeExplain.spot.id))
        : activeDiffIdx;
      const nextIdx = ((curIdx + delta) % liveDiffs.length + liveDiffs.length) % liveDiffs.length;
      focusDiffSpot(nextIdx);
      explainSpotAt(nextIdx);
    },
    [activeDiffIdx, activeExplain, explainSpotAt, focusDiffSpot, liveDiffs],
  );

  const handleSendPickedToCodex = useCallback(
    (entries: PickedElementEntry[]) => {
      if (entries.length === 0 || entries.some((e) => e.sourceVerifying)) return;
      stopPicking();
      const repoBranches = useRepoStore.getState().repo?.branches ?? [];
      const currentNonWorkingBranch =
        branches.find((b) => b.isCurrent && !b.isWorkingTree)?.ref ||
        repoBranches.find((b) => b.isCurrent && !b.isWorkingTree)?.ref ||
        '';
      const nonWorking = (ref: string | null | undefined) =>
        ref && ref !== '__working__' ? ref : null;

      const entryRef = (e: PickedElementEntry) => (e.slot === 'a' ? baseRef : targetRef) || e.ref;
      const hasDetachedWorkingEntry =
        !currentNonWorkingBranch && entries.some((e) => entryRef(e) === '__working__');

      const uniqueSlots = new Set(entries.map((e) => e.slot));
      let sourceRef = '';
      let requireExplicitSourceRef = false;
      let compareWith: string | undefined;

      if (hasDetachedWorkingEntry) {
        // 含游离工作区（detached HEAD）条目时强制显式选择基准分支，绝不静默回退另一侧对比分支或 baseBranch
        sourceRef = '';
        requireExplicitSourceRef = true;
        compareWith = nonWorking(targetRef) || nonWorking(baseRef) || undefined;
      } else if (uniqueSlots.size === 1) {
        const onlySlot = entries[0].slot;
        const rawSlotRef = entryRef(entries[0]);
        const otherSlotRef = onlySlot === 'a' ? targetRef : baseRef;
        sourceRef = rawSlotRef === '__working__' ? currentNonWorkingBranch : rawSlotRef || '';
        const safeOther = nonWorking(otherSlotRef);
        if (safeOther && safeOther !== sourceRef) {
          compareWith = safeOther;
        }
      } else {
        const resolvedTarget = targetRef === '__working__' ? currentNonWorkingBranch : targetRef || '';
        const resolvedBase = baseRef === '__working__' ? currentNonWorkingBranch : baseRef || '';
        sourceRef =
          nonWorking(resolvedTarget) ||
          nonWorking(resolvedBase) ||
          useRepoStore.getState().repo?.baseBranch ||
          'main';
        const other = sourceRef === nonWorking(resolvedTarget)
          ? nonWorking(resolvedBase)
          : nonWorking(resolvedTarget);
        if (other && other !== sourceRef) {
          compareWith = other;
        }
      }

      const effectiveRoute = entries[entries.length - 1]?.route || route;

      useTaskStore.getState().openComposer({
        sourceRef,
        ...(requireExplicitSourceRef ? { requireExplicitSourceRef: true } : {}),
        regions: [],
        pickedElements: entries.map((e) => ({ ...e.element, route: e.route || route })),
        route: effectiveRoute,
        viewport: { width: viewport.width, height: viewport.height },
        compareWith,
      });
    },
    [stopPicking, branches, targetRef, baseRef, route, viewport.width, viewport.height],
  );

  useEffect(() => {
    resetSnapshotA();
    resetSnapshotB();
    resetActiveDiff();
    setPreferredCodeFile(null);
  }, [route, baseRef, targetRef, reloadNonce, resetSnapshotA, resetSnapshotB, resetActiveDiff]);

  useEffect(() => {
    if (hiddenSlots.a && document.activeElement === iframeARef.current) iframeARef.current?.blur();
    if (hiddenSlots.b && document.activeElement === iframeBRef.current) iframeBRef.current?.blur();
  }, [hiddenSlots.a, hiddenSlots.b]);

  const nonLoginTargetRoute = useMemo(
    () => resolveNonLoginTargetRoute(route, compareTargets),
    [route, compareTargets],
  );

  const handleToggleMockAuth = useCallback(async () => {
    if (!onToggleMockAuth || mockAuthBusy) return;
    setMockAuthBusy(true);
    try {
      await onToggleMockAuth(!mockAuthEnabled);
      setReloadNonce((n) => n + 1);
    } catch (err) {
      useUiStore.getState().pushToast({
        tone: 'warning',
        title: '切换 Mock 免登失败',
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setMockAuthBusy(false);
    }
  }, [onToggleMockAuth, mockAuthBusy, mockAuthEnabled]);

  const handleAutoLogin = useCallback(async () => {
    if (!onAutoLogin || autoLoginBusy) return;
    setAutoLoginBusy(true);
    try {
      await onAutoLogin();
      setReloadNonce((n) => n + 1);
    } catch (err) {
      useUiStore.getState().pushToast({
        tone: 'warning',
        title: '一键测试登录失败',
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setAutoLoginBusy(false);
    }
  }, [onAutoLogin, autoLoginBusy]);

  useScrollSync(syncEnabled, {
    iframeARef,
    iframeBRef,
    baseUrl,
    targetUrl,
    postToFrame,
    rescanAll: triggerDomRescan,
    isLoginLikeA: bridgeA.snapshot?.isLoginLike,
    isLoginLikeB: bridgeB.snapshot?.isLoginLike,
    hiddenSlots,
  });
  useSessionCapture({
    iframeARef,
    iframeBRef,
    baseUrl,
    targetUrl,
    postToFrame,
    onSessionSaved,
    isLoginLikeA: bridgeA.snapshot?.isLoginLike,
    isLoginLikeB: bridgeB.snapshot?.isLoginLike,
    targetRoute: nonLoginTargetRoute,
    sessionSyncVersion,
    hiddenSlots,
  });

  const handleCodeDiffModeChange = useCallback(
    (mode: CodeDiffDisplayMode) => {
      if (onCodeDiffModeChange) {
        onCodeDiffModeChange(mode);
      } else {
        setLocalCodeDiffMode(mode);
        writeStoredCodeDiffMode(mode);
      }
    },
    [onCodeDiffModeChange],
  );

  const handleJumpBackendDiff = useCallback(
    (mode: CodeDiffDisplayMode) => {
      if (onOpenBackendDiff) {
        onOpenBackendDiff(mode);
        return;
      }
      handleCodeDiffModeChange(mode);
      onCompareSurfaceChange?.('code');
    },
    [onOpenBackendDiff, handleCodeDiffModeChange, onCompareSurfaceChange],
  );

  const handleOpenCodeDiffFromExplain = useCallback(
    (filePath?: string) => {
      closeExplain();
      setPreferredCodeFile(filePath ?? null);
      handleJumpBackendDiff('code');
    },
    [closeExplain, handleJumpBackendDiff],
  );

  const handleOpenVisualReport = useCallback(() => {
    if (!onOpenVisualReport || !baseRef || !targetRef) return;
    const normalizedRoute = route.trim() || '/';
    const validViewport =
      viewport.width >= 100 && viewport.height >= 100
        ? {
            width: Math.min(4096, Math.round(viewport.width)),
            height: Math.min(4096, Math.round(viewport.height)),
          }
        : undefined;

    const sanitizeSnapshot = (
      snap: SpotlightElementSnapshot | null,
    ): SpotlightElementSnapshot | null => {
      if (!snap) return null;
      const next: SpotlightElementSnapshot = { ...snap };
      if (next.w !== undefined && !(next.w > 0)) {
        delete next.w;
      }
      if (next.h !== undefined && !(next.h > 0)) {
        delete next.h;
      }
      return next;
    };

    const spots: SpotlightBatchItemInput[] = liveDiffs.map((spot) => ({
      spotId: spot.id,
      kind: spot.kind,
      label: spot.label,
      elementA: sanitizeSnapshot(toSpotlightElementSnapshot(spot.itemA)),
      elementB: sanitizeSnapshot(toSpotlightElementSnapshot(spot.itemB)),
    }));

    const readDomViewport = (): { width: number; height: number; scrollHeight?: number } | undefined => {
      const candidates: Array<{ el: HTMLIFrameElement | null; snapHeight?: number }> = [
        { el: iframeBRef.current, snapHeight: bridgeB.snapshot?.scrollHeight },
        { el: iframeARef.current, snapHeight: bridgeA.snapshot?.scrollHeight },
      ];
      for (const { el, snapHeight } of candidates) {
        if (!el) continue;
        const w = Math.round(el.clientWidth);
        const h = Math.round(el.clientHeight);
        if (w >= 100 && w <= 4096 && h >= 100 && h <= 4096) {
          let rawScroll = snapHeight;
          if (!(typeof rawScroll === 'number' && Number.isFinite(rawScroll) && rawScroll > 0)) {
            try {
              rawScroll = el.contentDocument?.documentElement?.scrollHeight;
            } catch {
              rawScroll = undefined;
            }
          }
          const sh =
            typeof rawScroll === 'number' && Number.isFinite(rawScroll)
              ? Math.round(rawScroll)
              : 0;
          return sh > 0 ? { width: w, height: h, scrollHeight: sh } : { width: w, height: h };
        }
      }
      return undefined;
    };
    const domViewport = readDomViewport();

    const ann = useAnnotationStore.getState().annotation;
    const annRoute = (ann?.route || '/').trim() || '/';
    const matchingCacheKey =
      ann &&
      ann.baseRef === baseRef &&
      ann.targetRef === targetRef &&
      annRoute === normalizedRoute &&
      ann.cacheKey
        ? ann.cacheKey
        : undefined;

    onOpenVisualReport({
      baseRef,
      targetRef,
      route: normalizedRoute,
      ...(validViewport ? { viewport: validViewport } : {}),
      ...(spots.length > 0 ? { spots } : {}),
      ...(domViewport ? { domViewport } : {}),
      ...(matchingCacheKey ? { annotationCacheKey: matchingCacheKey } : {}),
      isPureCode: changeSummary?.mode === 'code',
      source: 'compare',
    });
  }, [
    baseRef,
    bridgeA.snapshot?.scrollHeight,
    bridgeB.snapshot?.scrollHeight,
    changeSummary?.mode,
    liveDiffs,
    onOpenVisualReport,
    route,
    targetRef,
    viewport.height,
    viewport.width,
  ]);

  const backendFilesCount = changeSummary?.backendFiles ?? 0;
  const showNoVisualDiffBanner =
    compareSurface === 'visual' &&
    Boolean(bridgeA.snapshot && bridgeB.snapshot) &&
    !anySlotHidden &&
    liveDiffs.length === 0 &&
    !isOnLoginScreen &&
    backendFilesCount > 0;

  const handleJumpToViewport = useCallback(
    (nextRoute: string, spec: ResponsiveViewportSpec) => {
      onRouteChange(nextRoute);
      const matched =
        VIEWPORT_PRESETS.find((p) => p.id === spec.id) ||
        VIEWPORT_PRESETS.find((p) => p.width === spec.width && p.height === spec.height) ||
        VIEWPORT_PRESETS[0];
      onViewportChange(matched);
      onCompareSurfaceChange?.('visual');
    },
    [onRouteChange, onViewportChange, onCompareSurfaceChange],
  );

  // 护栏 2：非激活态解绑全局 Space 快捷键，绝不劫持 Annotate 或其他页面的 Space
  useEffect(() => {
    if (!stageActive) return;
    const isInteractiveOrDialogElement = (el: HTMLElement | null): boolean => {
      if (!el) return false;
      const tag = el.tagName;
      if (
        tag === 'BUTTON' ||
        tag === 'A' ||
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        el.isContentEditable
      ) {
        return true;
      }
      return Boolean(
        el.closest('button, a, input, textarea, select, [contenteditable="true"], [role="dialog"]'),
      );
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const targetEl =
          (e.target instanceof HTMLElement ? e.target : null) ??
          (document.activeElement instanceof HTMLElement ? document.activeElement : null);
        if (
          isInteractiveOrDialogElement(targetEl) ||
          document.querySelector('[role="dialog"][aria-modal="true"]')
        ) {
          return;
        }
        e.preventDefault();
        setHoldingOriginal(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setHoldingOriginal(false);
    };
    const resetHolding = () => setHoldingOriginal(false);
    const onVisibilityChange = () => {
      if (document.hidden) setHoldingOriginal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', resetHolding);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', resetHolding);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      setHoldingOriginal(false);
    };
  }, [stageActive]);

  // 卷帘滑杆拖拽：rAF 合帧直写 CSS 变量与百分比 DOM ref，松手时再提交 React state，消灭每像素整页重渲染
  useEffect(() => {
    if (!draggingSlider) return;
    if (!stageActive) {
      setDraggingSlider(false);
      return;
    }
    let cachedRect = sliderContainerRef.current?.getBoundingClientRect() ?? null;
    let pendingPct: number | null = null;
    let rafId = 0;

    const applyPctToDom = (pct: number) => {
      sliderPosRef.current = pct;
      sliderContainerRef.current?.style.setProperty('--bl-slider-pos', `${pct}%`);
      if (sliderPercentRef.current) {
        sliderPercentRef.current.textContent = String(Math.round(pct));
      }
    };

    const onMove = (e: MouseEvent) => {
      if (!cachedRect || cachedRect.width <= 0) {
        cachedRect = sliderContainerRef.current?.getBoundingClientRect() ?? null;
      }
      if (!cachedRect || cachedRect.width <= 0) return;
      pendingPct = Math.max(2, Math.min(98, ((e.clientX - cachedRect.left) / cachedRect.width) * 100));
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          if (pendingPct !== null) {
            applyPctToDom(pendingPct);
          }
        });
      }
    };
    const onUp = () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      const finalPct = pendingPct ?? sliderPosRef.current;
      applyPctToDom(finalPct);
      setSliderPos(finalPct);
      setDraggingSlider(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingSlider, stageActive]);

  return (
    <div className="bl-stage-enter flex-1 flex flex-col min-w-0 h-full relative z-10">
      <CompareToolbar
        branches={branches}
        baseRef={baseRef}
        targetRef={targetRef}
        compareSurface={compareSurface}
        changeSummary={changeSummary}
        onCompareSurfaceChange={onCompareSurfaceChange}
        viewMode={viewMode}
        opacity={opacity}
        holdingOriginal={holdingOriginal}
        picking={picking}
        pickedCount={pickedItems.length}
        canPick={canPick}
        onViewModeChange={setViewMode}
        onOpacityChange={setOpacity}
        onHoldingOriginalChange={setHoldingOriginal}
        onTogglePicking={togglePicking}
        onBaseChange={onBaseChange}
        onTargetChange={onTargetChange}
        onSwap={onSwap}
        onReload={() => setReloadNonce((n) => n + 1)}
        onGoAnnotate={onGoAnnotate}
        onOpenVisualReport={onOpenVisualReport ? handleOpenVisualReport : undefined}
        onOpenPrDraft={onOpenPrDraft}
        onBackToTree={onBackToTree}
      />

      {compareSurface === 'code' ? (
        <Suspense
          fallback={
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs" style={{ color: 'var(--muted)' }}>
              <div className="bl-spinner" />
              <span>正在加载后端差异与 AI 总结…</span>
            </div>
          }
        >
          <LazyCodeDiffStage
            baseRef={baseRef}
            targetRef={targetRef}
            baseLabel={baseLabel}
            targetLabel={targetLabel}
            changeSummary={changeSummary}
            displayMode={effectiveCodeDiffMode}
            initialFilePath={preferredCodeFile}
            onDisplayModeChange={
              onCodeDiffModeChange || localCodeDiffMode !== undefined
                ? handleCodeDiffModeChange
                : undefined
            }
          />
        </Suspense>
      ) : null}

      {compareSurface === 'matrix' ? (
        <Suspense
          fallback={
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs" style={{ color: 'var(--muted)' }}>
              <div className="bl-spinner" />
              <span>正在加载响应式矩阵…</span>
            </div>
          }
        >
          <LazyResponsiveMatrixStage
            branches={branches}
            baseRef={baseRef}
            targetRef={targetRef}
            route={route}
            compareTargets={compareTargets}
            allRoutes={allRoutes}
            onJumpToViewport={handleJumpToViewport}
          />
        </Suspense>
      ) : null}

      {compareSurface === 'visual' ? (
        <>
          <LiveDiffPanel
            route={route}
            onRouteChange={onRouteChange}
            compareTargets={compareTargets}
            allRoutes={allRoutes}
            routeParams={routeParams}
            onSaveRouteParams={onSaveRouteParams}
            mockAuthEnabled={mockAuthEnabled}
            mockAuthBusy={mockAuthBusy}
            onToggleMockAuth={onToggleMockAuth ? () => void handleToggleMockAuth() : undefined}
            canAutoLogin={canAutoLogin}
            autoLoginBusy={autoLoginBusy}
            onAutoLogin={onAutoLogin ? () => void handleAutoLogin() : undefined}
            liveDiffs={anySlotHidden ? [] : liveDiffs}
            activeDiffIdx={activeDiffIdx}
            baseUrl={baseUrl}
            targetUrl={targetUrl}
            spotlightEnabled={spotlightEnabled}
            aiExplainMode={aiExplainMode}
            batchProgress={batchProgress}
            syncEnabled={syncEnabled}
            hasSavedSession={hasSavedSession}
            isOnLoginScreen={isOnLoginScreen}
            onFocusDiffSpot={focusDiffSpot}
            onToggleSpotlight={toggleSpotlight}
            onToggleAiExplain={toggleAiExplainMode}
            onTriggerRescan={triggerDomRescan}
            onToggleSync={() => setSyncEnabled((v) => !v)}
            onClearSession={onClearSession}
          />

          {showNoVisualDiffBanner && (
            <div
              role="status"
              data-testid="no-visual-diff-banner"
              className="bl-handoff-banner px-6 py-2 shrink-0 flex items-center justify-between gap-3 flex-wrap text-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Sparkles size={13} style={{ color: 'var(--accent)' }} className="shrink-0" />
                <span className="font-medium" style={{ color: 'var(--ink)' }}>
                  当前前端界面未发现明显视觉差异，检测到 {backendFilesCount} 处后端变动
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleJumpBackendDiff('plain')}
                  className="sheet-btn sheet-btn-primary text-xs py-1 px-2.5"
                >
                  查看 AI 通俗总结
                </button>
                <button
                  type="button"
                  onClick={() => handleJumpBackendDiff('code')}
                  className="sheet-btn text-xs py-1 px-2.5"
                >
                  查看代码差异
                </button>
              </div>
            </div>
          )}

          <PickedElementsTray
            picking={picking}
            items={pickedItems}
            onStopPicking={stopPicking}
            onRemoveItem={removePicked}
            onClearAll={clearPicked}
            onSendToCodex={handleSendPickedToCodex}
          />
        </>
      ) : null}

      {/* 一级保活：视觉舞台切换至 code/matrix 时通过 CSS hidden 保留双 iframe 实例与登录态，由 stageActive 门控 5 大副作用 */}
      {hasMountedVisual ? (
        <div
          key="compare-visual-stage"
          ref={stageBodyRef}
          data-testid="compare-visual-stage"
          data-stage-active={stageActive ? 'true' : 'false'}
          aria-hidden={!stageActive ? 'true' : undefined}
          className={
            compareSurface === 'visual'
              ? 'bl-compare-stage-body flex-1 min-h-0 relative overflow-hidden p-3 sm:p-4 flex flex-col'
              : 'hidden'
          }
          data-compare-view-mode={viewMode}
        >
          <div className="relative flex-1 min-h-0 flex flex-col">
            <StageCanvas
              viewMode={viewMode}
              holdingOriginal={holdingOriginal}
              sliderPos={sliderPos}
              opacity={opacity}
              draggingSlider={draggingSlider}
              viewport={viewport}
              branches={branches}
              baseRef={baseRef}
              targetRef={targetRef}
              baseLabel={baseLabel}
              targetLabel={targetLabel}
              baseUrl={baseUrl}
              targetUrl={targetUrl}
              baseFrameSrc={baseFrameSrc}
              targetFrameSrc={targetFrameSrc}
              onFrameLoadA={onFrameLoadA}
              onFrameLoadB={onFrameLoadB}
              baseInst={baseInst}
              targetInst={targetInst}
              sliderContainerRef={sliderContainerRef}
              sliderPercentRef={sliderPercentRef}
              iframeARef={iframeARef}
              iframeBRef={iframeBRef}
              stageActive={stageActive}
              onDragStart={() => setDraggingSlider(true)}
              onBaseChange={onBaseChange}
              onTargetChange={onTargetChange}
              onRetryStart={onRetryStart}
              onBackToTree={onBackToTree}
              onOpenLogs={onOpenLogs}
            />

            {spotlightInteractive && !activeExplain && (
              <div
                role="status"
                data-testid="spotlight-explain-guide"
                className="bl-spotlight-guide-pill"
              >
                <span className="bl-picker-dot" aria-hidden="true" />
                <span>
                  {batchProgress?.aiConfigured &&
                  batchProgress.inFlight &&
                  batchProgress.totalCount > 0 ? (
                    <>
                      批量 AI 解读中 (
                      <span className="bl-ai-explain-count">
                        {batchProgress.readyCount}/{batchProgress.totalCount}
                      </span>
                      ) · 点击任意红框可优先查看
                    </>
                  ) : (
                    '悬停并点击任意红框查看 AI 对比讲解'
                  )}
                </span>
                <button
                  type="button"
                  onClick={disableAiExplainMode}
                  className="bl-spotlight-guide-exit"
                >
                  退出
                </button>
              </div>
            )}
          </div>

          <ViewportRuler route={route} viewport={viewport} onViewportChange={onViewportChange} />
        </div>
      ) : null}

      {compareSurface === 'visual' ? (
        <SpotlightExplainPopover
          activeExplain={activeExplain}
          baseLabel={baseLabel}
          targetLabel={targetLabel}
          totalDiffs={liveDiffs.length}
          currentIdx={
            activeExplain
              ? Math.max(0, liveDiffs.findIndex((d) => d.id === activeExplain.spot.id))
              : activeDiffIdx
          }
          onClose={closeExplain}
          onNavigate={handleNavigateExplain}
          onRetry={retryExplain}
          onOpenCodeDiff={
            onCompareSurfaceChange || onOpenBackendDiff
              ? handleOpenCodeDiffFromExplain
              : undefined
          }
        />
      ) : null}
    </div>
  );
};
