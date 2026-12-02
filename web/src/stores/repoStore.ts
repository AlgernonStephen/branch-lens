import { create } from 'zustand';
import { api } from '../api';
import { isAbortError, runWithRequestSignal } from '../api/client';
import type {
  AgentConfig,
  AiConfigInput,
  AnnotationResult,
  AppConfigResponse,
  BranchAnalysis,
  DepsCacheClearResponse,
  DepsPrewarmStatus,
  DshActiveContext,
  PreviewInstance,
  RepoConfigUpdate,
  RepoOverrideConfig,
  RepoTreeResponse,
  SessionSourcesConfig,
} from '../types';
import { registerStoreBridge, storeBridge } from './shared';
import { useUiStore } from './uiStore';

export type DshLayoutMode = 'split' | 'fullscreen';

export const MAX_INSTANCE_LOGS = 250;

// 单调递增序号：用于拦截跨仓切换与并发刷新引起的过期响应串台（BL-QA-03）
let repoSwitchSeq = 0;
let treeLoadSeq = 0;
let selectRepoSeq = 0;
let treeLoadAbortController: AbortController | null = null;

function abortInFlightTreeLoad(): void {
  if (treeLoadAbortController) {
    treeLoadAbortController.abort();
    treeLoadAbortController = null;
  }
}

function extractInstanceLogs(
  instances: Record<string, PreviewInstance> | undefined,
): Record<string, string[]> {
  if (!instances) return {};
  const next: Record<string, string[]> = {};
  for (const [ref, inst] of Object.entries(instances)) {
    const logs = Array.isArray(inst.logs) ? inst.logs : [];
    next[ref] = logs.length > MAX_INSTANCE_LOGS ? logs.slice(-MAX_INSTANCE_LOGS) : [...logs];
  }
  return next;
}

function mergeInstanceLogsOnUpsert(
  prevInst: PreviewInstance | undefined,
  prevLogs: string[] | undefined,
  nextInst: PreviewInstance,
): string[] {
  const incoming = Array.isArray(nextInst.logs) ? nextInst.logs : [];
  const sameRun =
    prevInst !== undefined &&
    prevInst.id === nextInst.id &&
    prevInst.startedAt === nextInst.startedAt;
  if (sameRun && incoming.length === 0 && prevLogs && prevLogs.length > 0) {
    return prevLogs;
  }
  if (sameRun && prevLogs && prevLogs.length > incoming.length) {
    const isPrefix = incoming.every((line, idx) => prevLogs[idx] === line);
    if (isPrefix) return prevLogs;
  }
  return incoming.length > MAX_INSTANCE_LOGS
    ? incoming.slice(-MAX_INSTANCE_LOGS)
    : [...incoming];
}

function normalizeBaseBranch(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isDifferentRepo(
  prev: RepoTreeResponse | null,
  next: RepoTreeResponse | null,
): boolean {
  if (!prev || !next) return false;
  return prev.repoPath !== next.repoPath || prev.repoHash !== next.repoHash;
}

export function isNoGitCommitsRepo(repo: RepoTreeResponse | null | undefined): boolean {
  if (!repo) return false;
  return repo.hasGitCommits === false || repo.isGitRepo === false;
}

export interface RepoState {
  config: AppConfigResponse | null;
  repo: RepoTreeResponse | null;
  booting: boolean;
  instances: Record<string, PreviewInstance>;
  instanceLogsByRef: Record<string, string[]>;
  depsPrewarmStatus: DepsPrewarmStatus | null;
  clearingDepsCache: boolean;
  refreshing: boolean;
  cleaning: boolean;
  dshContext: DshActiveContext | null;
  dshLayoutMode: DshLayoutMode | null;

  setConfig: (config: AppConfigResponse | null) => void;
  setDshContext: (context: DshActiveContext | null) => void;
  setDshLayoutMode: (mode: DshLayoutMode | null) => void;
  setDepsPrewarmStatus: (status: DepsPrewarmStatus | null) => void;
  applyRepoTreeSnapshot: (tree: RepoTreeResponse) => void;
  upsertInstance: (inst: PreviewInstance) => void;
  appendInstanceLog: (ref: string, line: string) => void;
  appendInstanceLogsBatch: (logsByRef: Record<string, string[]>) => void;
  updateBranchThumbnail: (ref: string, thumbnailUrl: string) => void;
  updateBranchAnalysis: (ref: string, analysis: BranchAnalysis) => void;
  applyAnnotationToBranches: (baseRef: string, targetRef: string, res: AnnotationResult) => void;

  loadRepoTree: (forceRefresh?: boolean) => Promise<void>;
  loadInitial: () => Promise<void>;
  selectRepo: (repoPath: string, options?: { prewarmAllBranches?: boolean }) => Promise<void>;
  refreshDepsPrewarmStatus: () => Promise<void>;
  clearDepsCache: () => Promise<DepsCacheClearResponse>;
  ensureStart: (ref: string, shaOverride?: string, labelOverride?: string) => Promise<void>;
  stopBranch: (ref: string) => Promise<void>;
  stopAll: () => Promise<void>;
  cleanWorktrees: () => Promise<void>;
  saveSettings: (payload: {
    ai?: AiConfigInput;
    repoConfig?: RepoOverrideConfig | RepoConfigUpdate;
    agent?: Partial<AgentConfig>;
    sessionSources?: SessionSourcesConfig;
  }) => Promise<void>;
  clearSession: () => Promise<void>;
}

export const useRepoStore = create<RepoState>((set, get) => ({
  config: null,
  repo: null,
  booting: true,
  instances: {},
  instanceLogsByRef: {},
  depsPrewarmStatus: null,
  clearingDepsCache: false,
  refreshing: false,
  cleaning: false,
  dshContext: null,
  dshLayoutMode: null,

  setConfig: (config) => set({ config }),

  setDepsPrewarmStatus: (status) => {
    if (status === null) {
      set({ depsPrewarmStatus: null });
      return;
    }
    const activeHash = get().repo?.repoHash;
    if (status.repoHash && activeHash && status.repoHash !== activeHash) {
      return;
    }
    set({ depsPrewarmStatus: status });
  },

  setDshContext: (context) =>
    set((state) => ({
      dshContext: context,
      repo:
        state.repo && context
          ? {
              ...state.repo,
              ...(context.sessionId ? { activeDshSessionId: context.sessionId } : {}),
              ...(context.sessionTitle ? { activeDshSessionTitle: context.sessionTitle } : {}),
              ...(context.workspaceTitle ? { dshWorkspaceTitle: context.workspaceTitle } : {}),
            }
          : state.repo,
    })),

  setDshLayoutMode: (dshLayoutMode) => set({ dshLayoutMode }),

  applyRepoTreeSnapshot: (tree) => {
    const repoChanged = isDifferentRepo(get().repo, tree);
    if (repoChanged) {
      abortInFlightTreeLoad();
      repoSwitchSeq += 1;
      treeLoadSeq += 1;
    }
    const nextInstances = tree.instances || {};
    set((state) => ({
      repo: tree,
      instances: nextInstances,
      ...(repoChanged ? { depsPrewarmStatus: null, clearingDepsCache: false } : {}),
      instanceLogsByRef: repoChanged
        ? extractInstanceLogs(nextInstances)
        : Object.fromEntries(
            Object.entries(nextInstances).map(([ref, inst]) => [
              ref,
              mergeInstanceLogsOnUpsert(state.instances[ref], state.instanceLogsByRef[ref], inst),
            ]),
          ),
    }));
    if (repoChanged) {
      void get().refreshDepsPrewarmStatus();
    }
  },

  upsertInstance: (inst) =>
    set((state) => ({
      instances: { ...state.instances, [inst.ref]: inst },
      instanceLogsByRef: {
        ...state.instanceLogsByRef,
        [inst.ref]: mergeInstanceLogsOnUpsert(
          state.instances[inst.ref],
          state.instanceLogsByRef[inst.ref],
          inst,
        ),
      },
    })),

  appendInstanceLog: (ref, line) =>
    set((state) => {
      const cur = state.instances[ref];
      if (!cur) return state;
      const existing = state.instanceLogsByRef[ref] ?? cur.logs ?? [];
      const nextLogs =
        existing.length >= MAX_INSTANCE_LOGS
          ? [...existing.slice(-(MAX_INSTANCE_LOGS - 1)), line]
          : [...existing, line];
      return {
        instanceLogsByRef: {
          ...state.instanceLogsByRef,
          [ref]: nextLogs,
        },
      };
    }),

  appendInstanceLogsBatch: (logsByRef) =>
    set((state) => {
      let nextLogsMap: Record<string, string[]> | null = null;
      for (const [ref, lines] of Object.entries(logsByRef)) {
        if (!lines || lines.length === 0) continue;
        const cur = state.instances[ref];
        if (!cur) continue;
        const existing =
          (nextLogsMap ? nextLogsMap[ref] : state.instanceLogsByRef[ref]) ?? cur.logs ?? [];
        let nextLogs: string[];
        if (lines.length >= MAX_INSTANCE_LOGS) {
          nextLogs = lines.slice(-MAX_INSTANCE_LOGS);
        } else {
          const total = existing.length + lines.length;
          nextLogs =
            total > MAX_INSTANCE_LOGS
              ? [...existing.slice(total - MAX_INSTANCE_LOGS), ...lines]
              : [...existing, ...lines];
        }
        if (!nextLogsMap) {
          nextLogsMap = { ...state.instanceLogsByRef };
        }
        nextLogsMap[ref] = nextLogs;
      }
      if (!nextLogsMap) return state;
      return { instanceLogsByRef: nextLogsMap };
    }),

  updateBranchThumbnail: (ref, thumbnailUrl) =>
    set((state) => {
      if (!state.repo) return state;
      return {
        repo: {
          ...state.repo,
          branches: state.repo.branches.map((b) =>
            b.ref === ref ? { ...b, thumbnailUrl } : b,
          ),
        },
      };
    }),

  updateBranchAnalysis: (ref, analysis) =>
    set((state) => {
      if (!state.repo) return state;
      return {
        repo: {
          ...state.repo,
          branches: state.repo.branches.map((b) =>
            b.ref === ref ? { ...b, aiAnalysis: analysis, aiSummary: analysis.summary } : b,
          ),
        },
      };
    }),

  applyAnnotationToBranches: (baseRef, targetRef, res) =>
    set((state) => {
      if (!state.repo) return state;
      return {
        repo: {
          ...state.repo,
          branches: state.repo.branches.map((b) =>
            b.ref === targetRef
              ? { ...b, thumbnailUrl: res.targetImageUrl, aiSummary: b.aiAnalysis?.summary || res.summary }
              : b.ref === baseRef
                ? { ...b, thumbnailUrl: b.thumbnailUrl || res.baseImageUrl }
                : b,
          ),
        },
      };
    }),

  loadRepoTree: async (forceRefresh = false) => {
    abortInFlightTreeLoad();
    const controller = new AbortController();
    treeLoadAbortController = controller;
    const mySwitchSeq = repoSwitchSeq;
    const myTreeSeq = ++treeLoadSeq;
    set({ refreshing: true });
    useUiStore.getState().setGlobalError(null);
    try {
      const tree = await runWithRequestSignal(controller.signal, () =>
        api.getRepoTree(forceRefresh),
      );
      if (mySwitchSeq !== repoSwitchSeq || myTreeSeq !== treeLoadSeq) {
        return;
      }
      const prevRepo = get().repo;
      const repoChanged = isDifferentRepo(prevRepo, tree);
      const nextInstances = tree.instances || {};
      set((state) => ({
        repo: tree,
        instances: nextInstances,
        ...(repoChanged ? { depsPrewarmStatus: null, clearingDepsCache: false } : {}),
        instanceLogsByRef: repoChanged
          ? extractInstanceLogs(nextInstances)
          : Object.fromEntries(
              Object.entries(nextInstances).map(([ref, inst]) => [
                ref,
                mergeInstanceLogsOnUpsert(state.instances[ref], state.instanceLogsByRef[ref], inst),
              ]),
            ),
      }));
      if (repoChanged) {
        storeBridge.resetChronicleState?.();
        storeBridge.resetSnapshotState?.();
        storeBridge.resetAnalysisState?.();
        storeBridge.resetCompareSelection?.(tree.baseBranch);
        storeBridge.clearAnnotation?.();
        storeBridge.resetTaskState?.();
        void get().refreshDepsPrewarmStatus();
      } else {
        // 默认把主干预选为 A 原版，用户再点任意 1 个分支即可成对开启对比（也可点掉重选任意两分支）
        storeBridge.syncCompareWithTree?.(tree);
      }
    } catch (err) {
      if (isAbortError(err) || mySwitchSeq !== repoSwitchSeq || myTreeSeq !== treeLoadSeq) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes('尚未选择')) {
        useUiStore.getState().setGlobalError(message);
      }
    } finally {
      if (treeLoadAbortController === controller) {
        treeLoadAbortController = null;
      }
      if (mySwitchSeq === repoSwitchSeq && myTreeSeq === treeLoadSeq) {
        set({ refreshing: false });
      }
    }
  },

  loadInitial: async () => {
    const mySwitchSeq = repoSwitchSeq;
    // 次要状态拉取与配置并发启动，不阻塞核心首屏链路
    void storeBridge.refreshAgentStatus?.();
    try {
      const cfg = await api.getConfig();
      if (mySwitchSeq !== repoSwitchSeq) return;
      set({ config: cfg });
      storeBridge.syncMockAuthEnabled?.(!!cfg.repoConfig?.auth?.mockAuthEnabled);
      if (cfg.repoConfig?.defaultRoute) {
        storeBridge.setDefaultRoute?.(cfg.repoConfig.defaultRoute);
      }
      if (cfg.activeRepoPath) {
        void storeBridge.loadTasks?.();
        await get().loadRepoTree();
        if (mySwitchSeq === repoSwitchSeq && get().repo) {
          void get().refreshDepsPrewarmStatus();
        }
      }
    } catch (err) {
      if (mySwitchSeq !== repoSwitchSeq) return;
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      set({ booting: false });
    }
  },

  selectRepo: async (repoPath, options) => {
    const mySelectSeq = ++selectRepoSeq;
    useUiStore.getState().setGlobalError(null);
    const tree =
      options?.prewarmAllBranches !== undefined
        ? await api.selectRepo(repoPath, { prewarmAllBranches: options.prewarmAllBranches })
        : await api.selectRepo(repoPath);
    if (mySelectSeq !== selectRepoSeq) return;

    // 切仓成功后再推进序号使旧仓在途请求失效并重置各域状态（BL-QA-03 & BL-QA-18）
    abortInFlightTreeLoad();
    repoSwitchSeq += 1;
    treeLoadSeq += 1;
    storeBridge.invalidateChronicleRequest?.();
    storeBridge.resetSnapshotState?.();
    storeBridge.resetAnalysisState?.();
    storeBridge.resetTaskState?.();
    const nextInstances = tree.instances || {};
    set({
      repo: tree,
      instances: nextInstances,
      instanceLogsByRef: extractInstanceLogs(nextInstances),
      depsPrewarmStatus: null,
      clearingDepsCache: false,
      refreshing: false,
    });
    storeBridge.resetChronicleState?.();
    storeBridge.resetCompareSelection?.(tree.baseBranch);
    storeBridge.clearAnnotation?.();
    // BL-P2-16: 跨仓库切换时若当前已在「开发历程」模式，保留在 chronicle 视图并由 ChronicleStage 自动拉取新仓历程
    if (useUiStore.getState().mode !== 'chronicle') {
      useUiStore.getState().setMode('tree');
    }
    // 任务列表、Agent 状态与依赖预热状态与 getConfig 并行拉取，避免串行排队
    void storeBridge.loadTasks?.();
    void storeBridge.refreshAgentStatus?.();
    void get().refreshDepsPrewarmStatus();
    const cfg = await api.getConfig();
    if (mySelectSeq !== selectRepoSeq) return;
    set({ config: cfg });
    storeBridge.syncMockAuthEnabled?.(!!cfg.repoConfig?.auth?.mockAuthEnabled);
    if (cfg.repoConfig?.defaultRoute) {
      storeBridge.setDefaultRoute?.(cfg.repoConfig.defaultRoute);
    }
  },

  refreshDepsPrewarmStatus: async () => {
    const mySwitchSeq = repoSwitchSeq;
    try {
      const status = await api.getDepsPrewarmStatus();
      if (mySwitchSeq !== repoSwitchSeq) return;
      get().setDepsPrewarmStatus(status);
    } catch {
      // 静默兜底，不阻塞主流程
    }
  },

  clearDepsCache: async () => {
    const mySwitchSeq = repoSwitchSeq;
    set({ clearingDepsCache: true });
    try {
      const res = await api.clearDepsCache();
      if (mySwitchSeq === repoSwitchSeq && res?.status) {
        get().setDepsPrewarmStatus(res.status);
      }
      return res;
    } finally {
      if (mySwitchSeq === repoSwitchSeq) {
        set({ clearingDepsCache: false });
      }
    }
  },

  ensureStart: async (ref, shaOverride, labelOverride) => {
    const mySwitchSeq = repoSwitchSeq;
    const node = get().repo?.branches.find((b) => b.ref === ref);
    try {
      const inst = await api.startInstance({
        ref,
        sha: shaOverride ?? node?.sha,
        label: labelOverride ?? node?.label ?? ref,
      });
      if (mySwitchSeq !== repoSwitchSeq) return;
      set((state) => ({
        instances: { ...state.instances, [inst.ref]: inst },
        instanceLogsByRef: {
          ...state.instanceLogsByRef,
          [inst.ref]: mergeInstanceLogsOnUpsert(
            state.instances[inst.ref],
            state.instanceLogsByRef[inst.ref],
            inst,
          ),
        },
      }));
    } catch (err) {
      if (mySwitchSeq !== repoSwitchSeq) return;
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    }
  },

  stopBranch: async (ref) => {
    const mySwitchSeq = repoSwitchSeq;
    try {
      await api.stopInstance({ ref });
      const instances = await api.getInstances();
      if (mySwitchSeq !== repoSwitchSeq) return;
      set((state) => ({
        instances,
        instanceLogsByRef: Object.fromEntries(
          Object.entries(instances).map(([k, inst]) => [
            k,
            mergeInstanceLogsOnUpsert(state.instances[k], state.instanceLogsByRef[k], inst),
          ]),
        ),
      }));
    } catch (err) {
      if (mySwitchSeq !== repoSwitchSeq) return;
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    }
  },

  stopAll: async () => {
    const mySwitchSeq = repoSwitchSeq;
    try {
      await api.stopInstance({ all: true });
      const instances = await api.getInstances();
      if (mySwitchSeq !== repoSwitchSeq) return;
      set((state) => ({
        instances,
        instanceLogsByRef: Object.fromEntries(
          Object.entries(instances).map(([k, inst]) => [
            k,
            mergeInstanceLogsOnUpsert(state.instances[k], state.instanceLogsByRef[k], inst),
          ]),
        ),
      }));
    } catch (err) {
      if (mySwitchSeq !== repoSwitchSeq) return;
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    }
  },

  cleanWorktrees: async () => {
    const mySwitchSeq = repoSwitchSeq;
    set({ cleaning: true });
    try {
      await api.cleanWorktrees();
      const instances = await api.getInstances();
      if (mySwitchSeq !== repoSwitchSeq) return;
      set((state) => ({
        instances,
        instanceLogsByRef: Object.fromEntries(
          Object.entries(instances).map(([k, inst]) => [
            k,
            mergeInstanceLogsOnUpsert(state.instances[k], state.instanceLogsByRef[k], inst),
          ]),
        ),
      }));
    } catch (err) {
      if (mySwitchSeq !== repoSwitchSeq) return;
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mySwitchSeq === repoSwitchSeq) {
        set({ cleaning: false });
      }
    }
  },

  saveSettings: async (payload) => {
    const prevRepo = get().repo;
    const prevConfig = get().config;
    const hasRepo = !!prevRepo;
    const mySwitchSeq = repoSwitchSeq;
    const hasOptimisticMockAuth =
      typeof payload.repoConfig?.auth?.mockAuthEnabled === 'boolean';
    const prevMockAuth = !!prevConfig?.repoConfig?.auth?.mockAuthEnabled;
    if (hasOptimisticMockAuth) {
      storeBridge.syncMockAuthEnabled?.(!!payload.repoConfig?.auth?.mockAuthEnabled);
    }

    let updated: AppConfigResponse;
    try {
      updated = await api.updateConfig(payload as Parameters<typeof api.updateConfig>[0]);
    } catch (err) {
      if (hasOptimisticMockAuth && mySwitchSeq === repoSwitchSeq) {
        storeBridge.syncMockAuthEnabled?.(prevMockAuth);
      }
      throw err;
    }
    if (mySwitchSeq !== repoSwitchSeq) return;

    set({ config: updated });
    storeBridge.syncMockAuthEnabled?.(!!updated.repoConfig?.auth?.mockAuthEnabled);

    const prevConfiguredBase = normalizeBaseBranch(prevConfig?.repoConfig?.baseBranch);
    const prevEffectiveBase = prevConfiguredBase || normalizeBaseBranch(prevRepo?.baseBranch);
    const nextConfiguredBase = normalizeBaseBranch(updated.repoConfig?.baseBranch);
    const clearedBaseOverride =
      Boolean(prevConfiguredBase) &&
      nextConfiguredBase === '' &&
      payload.repoConfig !== undefined &&
      'baseBranch' in payload.repoConfig;
    const baseBranchChanged =
      (nextConfiguredBase !== '' && nextConfiguredBase !== prevEffectiveBase) ||
      clearedBaseOverride;

    if (
      baseBranchChanged ||
      payload.ai !== undefined ||
      payload.agent !== undefined ||
      payload.sessionSources !== undefined
    ) {
      storeBridge.markChronicleStale?.();
    }
    if (payload.agent !== undefined || payload.ai !== undefined) {
      void storeBridge.refreshAgentStatus?.();
    }
    if (hasRepo && payload.repoConfig !== undefined) {
      void get().refreshDepsPrewarmStatus();
    }
    if (hasRepo && baseBranchChanged) {
      await get().loadRepoTree(true);
    }
  },

  clearSession: async () => {
    await api.clearRepoSession();
    storeBridge.clearSavedSessionFlag?.();
  },
}));

registerStoreBridge({
  getActiveRepoPath: () => useRepoStore.getState().repo?.repoPath ?? null,
});
