import { create } from 'zustand';
import { api } from '../api';
import { isAbortError, runWithRequestSignal } from '../api/client';
import type {
  BranchNode,
  CompareTarget,
  CompareTargetsResponse,
  DiscoveredPageRoute,
  InstanceStatus,
  RepoTreeResponse,
} from '../types';
import {
  VIEWPORT_PRESETS,
  registerStoreBridge,
  storeBridge,
  type ViewportPreset,
  type WorkspaceMode,
} from './shared';
import { useRepoStore } from './repoStore';
import { useUiStore } from './uiStore';

export type CompareSurface = 'visual' | 'code' | 'matrix';
export type CodeDiffDisplayMode = 'plain' | 'code';
export const CODE_DIFF_MODE_STORAGE_KEY = 'branch-lens:code-diff-mode';
export const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

export function isCommitShaRef(ref: string | null | undefined): boolean {
  return Boolean(ref && COMMIT_SHA_RE.test(ref));
}

// 单调递增序号：用于拦截跨仓或快速切分支时的过期 getCompareTargets 响应（BL-QA-03）
let resolveTargetsSeq = 0;
let resolveTargetsAbortController: AbortController | null = null;

function abortInFlightResolveTargets(): void {
  if (resolveTargetsAbortController) {
    resolveTargetsAbortController.abort();
    resolveTargetsAbortController = null;
  }
}

function makePairKey(repoPath: string | null, base: string, target: string): string {
  return `${repoPath ?? ''}::${base}::${target}`;
}

function isSettledInstanceStatus(status: InstanceStatus | undefined): boolean {
  return (
    status === 'ready' ||
    status === 'starting' ||
    status === 'preparing' ||
    status === 'installing' ||
    status === 'error'
  );
}

function isBackendOnlyBranch(repo: RepoTreeResponse | null, ref: string): boolean {
  return repo?.branches.find((b) => b.ref === ref)?.changeKind === 'backend';
}

/**
 * 依据分支树已有元数据判断是否可与 compare-targets 并行预热预览服务：
 * - 强制界面对比、或涉及明确前端/混合改动的分支、或零改分支时直接并行发车；
 * - 纯后端分支或元数据尚未提供时仍等待 compare-targets 确认，保证纯后端零 Vite 启动契约。
 */
function shouldPrestartPreview(
  repo: RepoTreeResponse | null,
  base: string,
  target: string,
  forceVisual: boolean,
): boolean {
  if (forceVisual) return true;
  if (!repo) return false;
  const baseNode = repo.branches.find((b) => b.ref === base);
  const targetNode = repo.branches.find((b) => b.ref === target);
  const hasFrontend = (node: BranchNode | undefined): boolean =>
    Boolean(
      node &&
        (node.changeKind === 'frontend' ||
          node.changeKind === 'mixed' ||
          node.changedFrontendFilesCount > 0),
    );
  if (hasFrontend(targetNode) || (base !== repo.baseBranch && hasFrontend(baseNode))) {
    return true;
  }
  if (
    targetNode?.changeKind === 'none' &&
    (base === repo.baseBranch || baseNode?.changeKind === 'none')
  ) {
    return true;
  }
  return false;
}

export function readStoredCodeDiffMode(): CodeDiffDisplayMode {
  try {
    const raw = globalThis.window?.localStorage?.getItem(CODE_DIFF_MODE_STORAGE_KEY);
    return raw === 'code' || raw === 'plain' ? raw : 'plain';
  } catch {
    return 'plain';
  }
}

export function writeStoredCodeDiffMode(mode: CodeDiffDisplayMode): void {
  try {
    globalThis.window?.localStorage?.setItem(CODE_DIFF_MODE_STORAGE_KEY, mode);
  } catch {
    // 忽略无痕模式或受限环境的 storage 异常
  }
}

export interface CompareState {
  compareBaseRef: string | null;
  compareTargetRef: string | null;
  resolvedPairKey: string | null;
  route: string;
  viewport: ViewportPreset;
  compareTargets: CompareTarget[];
  allRoutes: DiscoveredPageRoute[];
  changeSummary: CompareTargetsResponse['changeSummary'] | null;
  compareSurface: CompareSurface;
  codeDiffMode: CodeDiffDisplayMode;
  hasSavedSession: boolean;
  mockAuthEnabled: boolean;
  sessionSyncVersion: number;

  setCompareBaseRef: (ref: string | null) => void;
  setCompareTargetRef: (ref: string | null) => void;
  setRoute: (route: string) => void;
  setViewport: (viewport: ViewportPreset) => void;
  setCompareSurface: (surface: CompareSurface) => void;
  setCodeDiffMode: (mode: CodeDiffDisplayMode) => void;
  openBackendDiff: (displayMode?: CodeDiffDisplayMode) => void;
  startPreviewPair: () => Promise<void>;
  setHasSavedSession: (hasSavedSession: boolean) => void;
  setMockAuthEnabled: (mockAuthEnabled: boolean) => void;
  bumpSessionSyncVersion: () => void;
  clearSelection: () => void;
  swapSelection: () => void;
  syncSelectionWithTree: (tree: RepoTreeResponse) => void;

  resolveTargetsForPair: (base: string, target: string, autoJump?: boolean) => Promise<string>;
  selectBase: (ref: string) => Promise<void>;
  selectTarget: (ref: string) => Promise<void>;
  togglePick: (ref: string) => void;
  enterCompare: (
    baseOverride?: string,
    targetOverride?: string,
    preserveRoute?: boolean,
    forceVisual?: boolean,
  ) => Promise<void>;
  quickCompareWithBase: (branch: BranchNode, openAnnotate?: boolean) => Promise<void>;
  changeMode: (next: WorkspaceMode) => void;
  applyRoute: (nextRoute: string) => void;
}

export const useCompareStore = create<CompareState>((set, get) => {
  const autoStartSingleRef = (ref: string): void => {
    if (get().compareSurface !== 'visual') return;
    const { repo, instances, ensureStart } = useRepoStore.getState();
    if (isBackendOnlyBranch(repo, ref)) return;
    if (isSettledInstanceStatus(instances[ref]?.status)) return;
    void ensureStart(ref);
  };

  return {
    compareBaseRef: null,
    compareTargetRef: null,
    resolvedPairKey: null,
    route: '/',
    viewport: VIEWPORT_PRESETS[0],
    compareTargets: [],
    allRoutes: [],
    changeSummary: null,
    compareSurface: 'visual',
    codeDiffMode: readStoredCodeDiffMode(),
    hasSavedSession: false,
    mockAuthEnabled: false,
    sessionSyncVersion: 0,

    setCompareBaseRef: (compareBaseRef) =>
      set((state) => ({
        compareBaseRef,
        ...(state.compareBaseRef !== compareBaseRef ? { resolvedPairKey: null } : {}),
      })),
    setCompareTargetRef: (compareTargetRef) =>
      set((state) => ({
        compareTargetRef,
        ...(state.compareTargetRef !== compareTargetRef ? { resolvedPairKey: null } : {}),
      })),
    setRoute: (route) => set({ route }),
    setViewport: (viewport) => set({ viewport }),
    setCompareSurface: (compareSurface) => {
      set({ compareSurface });
      if (compareSurface === 'visual') {
        void get().startPreviewPair();
      }
    },
    setCodeDiffMode: (codeDiffMode) => {
      set({ codeDiffMode });
      writeStoredCodeDiffMode(codeDiffMode);
    },
    openBackendDiff: (displayMode) => {
      if (displayMode) {
        get().setCodeDiffMode(displayMode);
      }
      set({ compareSurface: 'code' });
      useUiStore.getState().setMode('compare');
    },
    startPreviewPair: async () => {
      const { compareBaseRef, compareTargetRef } = get();
      const { ensureStart, instances } = useRepoStore.getState();
      const isActive = (ref: string) => {
        const s = instances[ref]?.status;
        return s === 'ready' || s === 'starting' || s === 'preparing' || s === 'installing';
      };
      const jobs: Promise<void>[] = [];
      if (compareBaseRef && !isActive(compareBaseRef)) {
        jobs.push(ensureStart(compareBaseRef));
      }
      if (compareTargetRef && !isActive(compareTargetRef)) {
        jobs.push(ensureStart(compareTargetRef));
      }
      await Promise.all(jobs);
    },
    setHasSavedSession: (hasSavedSession) => set({ hasSavedSession }),
    setMockAuthEnabled: (mockAuthEnabled) => set({ mockAuthEnabled }),
    bumpSessionSyncVersion: () =>
      set((state) => ({ sessionSyncVersion: state.sessionSyncVersion + 1 })),

    clearSelection: () => {
      abortInFlightResolveTargets();
      resolveTargetsSeq += 1;
      set({ compareBaseRef: null, compareTargetRef: null, resolvedPairKey: null });
    },

    swapSelection: () =>
      set((state) => ({
        compareBaseRef: state.compareTargetRef,
        compareTargetRef: state.compareBaseRef,
        resolvedPairKey: null,
      })),

    syncSelectionWithTree: (tree) =>
      set((state) => {
        const hasRefInTree = (ref: string | null) =>
          Boolean(
            ref &&
              (tree.branches.some((b) => b.ref === ref) ||
                tree.trunkCommits?.some((c) => c.sha === ref) ||
                isCommitShaRef(ref)),
          );
        const nextBase = hasRefInTree(state.compareBaseRef)
          ? state.compareBaseRef
          : tree.baseBranch;
        const nextTarget = hasRefInTree(state.compareTargetRef)
          ? state.compareTargetRef
          : null;
        const pairChanged =
          nextBase !== state.compareBaseRef || nextTarget !== state.compareTargetRef;
        return {
          compareBaseRef: nextBase,
          compareTargetRef: nextTarget,
          ...(pairChanged ? { resolvedPairKey: null } : {}),
        };
      }),

    resolveTargetsForPair: async (base, target, autoJump = true) => {
      abortInFlightResolveTargets();
      const controller = new AbortController();
      resolveTargetsAbortController = controller;
      const mySeq = ++resolveTargetsSeq;
      const capturedRoute = get().route;
      const capturedRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
      try {
        const res = await runWithRequestSignal(controller.signal, () =>
          api.getCompareTargets(base, target),
        );
        if (mySeq !== resolveTargetsSeq) {
          return capturedRoute;
        }
        const currentRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
        if (capturedRepoPath && currentRepoPath && capturedRepoPath !== currentRepoPath) {
          return capturedRoute;
        }
        const cur = get();
        if (
          (cur.compareBaseRef !== null && cur.compareBaseRef !== base) ||
          (cur.compareTargetRef !== null && cur.compareTargetRef !== target)
        ) {
          return capturedRoute;
        }
        set({
          compareTargets: res.targets || [],
          allRoutes: res.allRoutes || [],
          changeSummary: res.changeSummary ?? null,
          mockAuthEnabled: !!res.mockAuthEnabled,
          hasSavedSession: !!res.hasSavedSession,
          resolvedPairKey: makePairKey(capturedRepoPath, base, target),
        });
        if (autoJump && res.recommendedRoute) {
          set({ route: res.recommendedRoute });
          return res.recommendedRoute;
        }
        return capturedRoute;
      } catch (err) {
        if (isAbortError(err)) {
          return capturedRoute;
        }
        return capturedRoute;
      } finally {
        if (resolveTargetsAbortController === controller) {
          resolveTargetsAbortController = null;
        }
      }
    },

    selectBase: async (ref) => {
      const target = get().compareTargetRef;
      const surface = get().compareSurface;
      set({
        compareBaseRef: ref,
        resolvedPairKey: null,
        ...(target ? { changeSummary: null } : {}),
      });
      if (!target) {
        autoStartSingleRef(ref);
        return;
      }
      if (surface !== 'visual') {
        await get().resolveTargetsForPair(ref, target, true);
        return;
      }
      const capturedRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
      const prestart = shouldPrestartPreview(useRepoStore.getState().repo, ref, target, false);
      const targetsPromise = get().resolveTargetsForPair(ref, target, true);
      const previewPromise = prestart ? get().startPreviewPair() : null;
      await targetsPromise;
      const currentRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
      if (capturedRepoPath && currentRepoPath && capturedRepoPath !== currentRepoPath) return;
      if (
        get().compareBaseRef !== ref ||
        get().compareTargetRef !== target ||
        get().compareSurface !== 'visual'
      ) {
        return;
      }
      if (get().changeSummary?.mode === 'code') {
        set({ compareSurface: 'code' });
        return;
      }
      if (previewPromise) {
        await previewPromise;
      } else {
        await get().startPreviewPair();
      }
    },

    selectTarget: async (ref) => {
      const base = get().compareBaseRef;
      const surface = get().compareSurface;
      set({
        compareTargetRef: ref,
        resolvedPairKey: null,
        ...(base ? { changeSummary: null } : {}),
      });
      if (!base) {
        autoStartSingleRef(ref);
        return;
      }
      if (surface !== 'visual') {
        await get().resolveTargetsForPair(base, ref, true);
        return;
      }
      const capturedRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
      const prestart = shouldPrestartPreview(useRepoStore.getState().repo, base, ref, false);
      const targetsPromise = get().resolveTargetsForPair(base, ref, true);
      const previewPromise = prestart ? get().startPreviewPair() : null;
      await targetsPromise;
      const currentRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
      if (capturedRepoPath && currentRepoPath && capturedRepoPath !== currentRepoPath) return;
      if (
        get().compareBaseRef !== base ||
        get().compareTargetRef !== ref ||
        get().compareSurface !== 'visual'
      ) {
        return;
      }
      if (get().changeSummary?.mode === 'code') {
        set({ compareSurface: 'code' });
        return;
      }
      if (previewPromise) {
        await previewPromise;
      } else {
        await get().startPreviewPair();
      }
    },

    // 在全屏分支树上点选两个节点（A & B）
    togglePick: (ref) =>
      set((state) => {
        if (state.compareBaseRef === ref) {
          return { compareBaseRef: null, resolvedPairKey: null };
        }
        if (state.compareTargetRef === ref) {
          return { compareTargetRef: null, resolvedPairKey: null };
        }
        if (!state.compareBaseRef) {
          return { compareBaseRef: ref, resolvedPairKey: null };
        }
        if (!state.compareTargetRef) {
          return { compareTargetRef: ref, resolvedPairKey: null };
        }
        // A 与 B 都已选时，点第三个节点直接替换 B
        return { compareTargetRef: ref, resolvedPairKey: null };
      }),

    enterCompare: async (
      baseOverride,
      targetOverride,
      preserveRoute = false,
      forceVisual = false,
    ) => {
      const base = baseOverride ?? get().compareBaseRef;
      const target = targetOverride ?? get().compareTargetRef;
      if (!base || !target) return;
      const capturedRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
      const prestart = shouldPrestartPreview(useRepoStore.getState().repo, base, target, forceVisual);
      set({
        compareBaseRef: base,
        compareTargetRef: target,
        resolvedPairKey: null,
        changeSummary: null,
        ...(prestart ? { compareSurface: 'visual' as CompareSurface } : {}),
      });
      useUiStore.getState().setMode('compare', { userInitiated: true });
      // 并行拉取 compare-targets 与预热预览实例（startPreviewPair 自动跳过已 ready/starting 实例，避免误杀健康 __working__）
      const targetsPromise = get().resolveTargetsForPair(base, target, !preserveRoute);
      const previewPromise = prestart ? get().startPreviewPair() : null;
      await targetsPromise;
      const currentRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
      if (capturedRepoPath && currentRepoPath && capturedRepoPath !== currentRepoPath) return;
      if (get().compareBaseRef !== base || get().compareTargetRef !== target) return;
      if (!forceVisual && get().changeSummary?.mode === 'code') {
        set({ compareSurface: 'code' });
        return;
      }
      set({ compareSurface: 'visual' });
      if (previewPromise) {
        await previewPromise;
      } else {
        await get().startPreviewPair();
      }
    },

    quickCompareWithBase: async (branch, openAnnotate = false) => {
      const repo = useRepoStore.getState().repo;
      if (!repo) return;
      // 若分支已并入主干或有明确前置对比版本，优先对比其前置版本以直接呈现改动差异
      const base =
        branch.aiAnalysis?.comparedToRef && branch.aiAnalysis.comparedToRef !== branch.ref
          ? branch.aiAnalysis.comparedToRef
          : repo.baseBranch;
      if (openAnnotate) {
        await storeBridge.enterAnnotate?.(base, branch.ref);
      } else {
        await get().enterCompare(base, branch.ref);
      }
    },

    changeMode: (next) => {
      if (next === 'chronicle') {
        useUiStore.getState().setMode('chronicle', { userInitiated: true });
        return;
      }
      if (next === 'compare') {
        const { compareBaseRef, compareTargetRef, compareSurface, resolvedPairKey } = get();
        if (compareBaseRef && compareTargetRef) {
          const repoPath = storeBridge.getActiveRepoPath?.() ?? null;
          const pairKey = makePairKey(repoPath, compareBaseRef, compareTargetRef);
          const instances = useRepoStore.getState().instances;
          const baseStatus = instances[compareBaseRef]?.status;
          const targetStatus = instances[compareTargetRef]?.status;
          if (
            resolvedPairKey === pairKey &&
            (compareSurface === 'code' ||
              (isSettledInstanceStatus(baseStatus) && isSettledInstanceStatus(targetStatus)))
          ) {
            // 已解析且运行态稳态的对比对往返分支树时直接切回，零额外请求并原样保留现态
            useUiStore.getState().setMode('compare', { userInitiated: true });
            return;
          }
          void get().enterCompare(compareBaseRef, compareTargetRef, true);
          return;
        }
        useUiStore.getState().setMode('compare', { userInitiated: true });
        const onlyRef = compareBaseRef ?? compareTargetRef;
        if (onlyRef) {
          autoStartSingleRef(onlyRef);
        }
        return;
      }
      useUiStore.getState().setMode(next, { userInitiated: true });
    },

    applyRoute: (nextRoute) => {
      set({ route: nextRoute });
      const mode = useUiStore.getState().mode;
      const { compareBaseRef, compareTargetRef } = get();
      if (mode === 'annotate' && compareBaseRef && compareTargetRef) {
        void storeBridge.runAnnotationPair?.(compareBaseRef, compareTargetRef, false, nextRoute);
      }
    },
  };
});

registerStoreBridge({
  syncCompareWithTree: (tree) => useCompareStore.getState().syncSelectionWithTree(tree),
  setDefaultRoute: (route) => useCompareStore.getState().setRoute(route),
  resetCompareSelection: (baseBranch) => {
    abortInFlightResolveTargets();
    resolveTargetsSeq += 1;
    useCompareStore.setState({
      compareBaseRef: baseBranch,
      compareTargetRef: null,
      resolvedPairKey: null,
      route: '/',
      compareTargets: [],
      allRoutes: [],
      changeSummary: null,
      compareSurface: 'visual',
      hasSavedSession: false,
      mockAuthEnabled: false,
    });
  },
  clearSavedSessionFlag: () => useCompareStore.getState().setHasSavedSession(false),
  syncMockAuthEnabled: (enabled) => useCompareStore.getState().setMockAuthEnabled(enabled),
});
