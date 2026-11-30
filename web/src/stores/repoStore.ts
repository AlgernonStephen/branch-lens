import { create } from 'zustand';
import { api } from '../api';
import type {
  AgentConfig,
  AiConfigInput,
  AnnotationResult,
  AppConfigResponse,
  BranchAnalysis,
  DshActiveContext,
  PreviewInstance,
  RepoConfigUpdate,
  RepoOverrideConfig,
  RepoTreeResponse,
} from '../types';
import { registerStoreBridge, storeBridge } from './shared';
import { useUiStore } from './uiStore';

export type DshLayoutMode = 'split' | 'fullscreen';

// 单调递增序号：用于拦截跨仓切换与并发刷新引起的过期响应串台（BL-QA-03）
let repoSwitchSeq = 0;
let treeLoadSeq = 0;
let selectRepoSeq = 0;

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
  refreshing: boolean;
  cleaning: boolean;
  dshContext: DshActiveContext | null;
  dshLayoutMode: DshLayoutMode | null;

  setConfig: (config: AppConfigResponse | null) => void;
  setDshContext: (context: DshActiveContext | null) => void;
  setDshLayoutMode: (mode: DshLayoutMode | null) => void;
  applyRepoTreeSnapshot: (tree: RepoTreeResponse) => void;
  upsertInstance: (inst: PreviewInstance) => void;
  appendInstanceLog: (ref: string, line: string) => void;
  updateBranchThumbnail: (ref: string, thumbnailUrl: string) => void;
  updateBranchAnalysis: (ref: string, analysis: BranchAnalysis) => void;
  applyAnnotationToBranches: (baseRef: string, targetRef: string, res: AnnotationResult) => void;

  loadRepoTree: (forceRefresh?: boolean) => Promise<void>;
  loadInitial: () => Promise<void>;
  selectRepo: (repoPath: string) => Promise<void>;
  ensureStart: (ref: string, shaOverride?: string, labelOverride?: string) => Promise<void>;
  stopBranch: (ref: string) => Promise<void>;
  stopAll: () => Promise<void>;
  cleanWorktrees: () => Promise<void>;
  saveSettings: (payload: {
    ai?: AiConfigInput;
    repoConfig?: RepoOverrideConfig | RepoConfigUpdate;
    agent?: Partial<AgentConfig>;
  }) => Promise<void>;
  clearSession: () => Promise<void>;
}

export const useRepoStore = create<RepoState>((set, get) => ({
  config: null,
  repo: null,
  booting: true,
  instances: {},
  refreshing: false,
  cleaning: false,
  dshContext: null,
  dshLayoutMode: null,

  setConfig: (config) => set({ config }),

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
    if (isDifferentRepo(get().repo, tree)) {
      repoSwitchSeq += 1;
      treeLoadSeq += 1;
    }
    set({
      repo: tree,
      instances: tree.instances || {},
    });
  },

  upsertInstance: (inst) =>
    set((state) => ({
      instances: { ...state.instances, [inst.ref]: inst },
    })),

  appendInstanceLog: (ref, line) =>
    set((state) => {
      const cur = state.instances[ref];
      if (!cur) return state;
      return {
        instances: {
          ...state.instances,
          [ref]: { ...cur, logs: [...cur.logs.slice(-249), line] },
        },
      };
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
    const mySwitchSeq = repoSwitchSeq;
    const myTreeSeq = ++treeLoadSeq;
    set({ refreshing: true });
    useUiStore.getState().setGlobalError(null);
    try {
      const tree = await api.getRepoTree(forceRefresh);
      if (mySwitchSeq !== repoSwitchSeq || myTreeSeq !== treeLoadSeq) {
        return;
      }
      const prevRepo = get().repo;
      const repoChanged = isDifferentRepo(prevRepo, tree);
      set({
        repo: tree,
        instances: tree.instances || {},
      });
      if (repoChanged) {
        storeBridge.resetChronicleState?.();
        storeBridge.resetSnapshotState?.();
        storeBridge.resetAnalysisState?.();
        storeBridge.resetCompareSelection?.(tree.baseBranch);
        storeBridge.clearAnnotation?.();
        storeBridge.resetTaskState?.();
      } else {
        // 默认把主干预选为 A 原版，用户再点任意 1 个分支即可成对开启对比（也可点掉重选任意两分支）
        storeBridge.syncCompareWithTree?.(tree);
      }
    } catch (err) {
      if (mySwitchSeq !== repoSwitchSeq || myTreeSeq !== treeLoadSeq) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes('尚未选择')) {
        useUiStore.getState().setGlobalError(message);
      }
    } finally {
      if (mySwitchSeq === repoSwitchSeq && myTreeSeq === treeLoadSeq) {
        set({ refreshing: false });
      }
    }
  },

  loadInitial: async () => {
    const mySwitchSeq = repoSwitchSeq;
    try {
      const cfg = await api.getConfig();
      if (mySwitchSeq !== repoSwitchSeq) return;
      set({ config: cfg });
      storeBridge.syncMockAuthEnabled?.(!!cfg.repoConfig?.auth?.mockAuthEnabled);
      if (cfg.repoConfig?.defaultRoute) {
        storeBridge.setDefaultRoute?.(cfg.repoConfig.defaultRoute);
      }
      if (cfg.activeRepoPath) {
        await get().loadRepoTree();
        if (mySwitchSeq !== repoSwitchSeq) return;
        void storeBridge.loadTasks?.();
      }
      void storeBridge.refreshAgentStatus?.();
    } catch (err) {
      if (mySwitchSeq !== repoSwitchSeq) return;
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      set({ booting: false });
    }
  },

  selectRepo: async (repoPath) => {
    const mySelectSeq = ++selectRepoSeq;
    useUiStore.getState().setGlobalError(null);
    const tree = await api.selectRepo(repoPath);
    if (mySelectSeq !== selectRepoSeq) return;

    // 切仓成功后再推进序号使旧仓在途请求失效并重置各域状态（BL-QA-03 & BL-QA-18）
    repoSwitchSeq += 1;
    treeLoadSeq += 1;
    storeBridge.invalidateChronicleRequest?.();
    storeBridge.resetSnapshotState?.();
    storeBridge.resetAnalysisState?.();
    storeBridge.resetTaskState?.();
    set({
      repo: tree,
      instances: tree.instances || {},
      refreshing: false,
    });
    storeBridge.resetChronicleState?.();
    storeBridge.resetCompareSelection?.(tree.baseBranch);
    storeBridge.clearAnnotation?.();
    // BL-P2-16: 跨仓库切换时若当前已在「开发历程」模式，保留在 chronicle 视图并由 ChronicleStage 自动拉取新仓历程
    if (useUiStore.getState().mode !== 'chronicle') {
      useUiStore.getState().setMode('tree');
    }
    const cfg = await api.getConfig();
    if (mySelectSeq !== selectRepoSeq) return;
    set({ config: cfg });
    storeBridge.syncMockAuthEnabled?.(!!cfg.repoConfig?.auth?.mockAuthEnabled);
    if (cfg.repoConfig?.defaultRoute) {
      storeBridge.setDefaultRoute?.(cfg.repoConfig.defaultRoute);
    }
    void storeBridge.loadTasks?.();
    void storeBridge.refreshAgentStatus?.();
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
      set({ instances });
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
      set({ instances });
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
      set({ instances });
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
    const hasRepo = !!get().repo;
    const mySwitchSeq = repoSwitchSeq;
    const updated = await api.updateConfig(payload as Parameters<typeof api.updateConfig>[0]);
    if (mySwitchSeq !== repoSwitchSeq) return;
    set({ config: updated });
    storeBridge.syncMockAuthEnabled?.(!!updated.repoConfig?.auth?.mockAuthEnabled);
    storeBridge.markChronicleStale?.();
    void storeBridge.refreshAgentStatus?.();
    if (hasRepo) await get().loadRepoTree(true);
  },

  clearSession: async () => {
    await api.clearRepoSession();
    storeBridge.clearSavedSessionFlag?.();
  },
}));

registerStoreBridge({
  getActiveRepoPath: () => useRepoStore.getState().repo?.repoPath ?? null,
});
