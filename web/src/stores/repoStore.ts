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
  RepoOverrideConfig,
  RepoTreeResponse,
} from '../types';
import { registerStoreBridge, storeBridge } from './shared';
import { useUiStore } from './uiStore';

export type DshLayoutMode = 'split' | 'fullscreen';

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
    repoConfig?: RepoOverrideConfig;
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

  applyRepoTreeSnapshot: (tree) =>
    set({
      repo: tree,
      instances: tree.instances || {},
    }),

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
    set({ refreshing: true });
    useUiStore.getState().setGlobalError(null);
    try {
      const tree = await api.getRepoTree(forceRefresh);
      set({
        repo: tree,
        instances: tree.instances || {},
      });
      // 默认把主干预选为 A 原版，用户再点任意 1 个分支即可成对开启对比（也可点掉重选任意两分支）
      storeBridge.syncCompareWithTree?.(tree);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes('尚未选择')) {
        useUiStore.getState().setGlobalError(message);
      }
    } finally {
      set({ refreshing: false });
    }
  },

  loadInitial: async () => {
    try {
      const cfg = await api.getConfig();
      set({ config: cfg });
      storeBridge.syncMockAuthEnabled?.(!!cfg.repoConfig?.auth?.mockAuthEnabled);
      if (cfg.repoConfig?.defaultRoute) {
        storeBridge.setDefaultRoute?.(cfg.repoConfig.defaultRoute);
      }
      if (cfg.activeRepoPath) {
        await get().loadRepoTree();
        void storeBridge.loadTasks?.();
      }
      void storeBridge.refreshAgentStatus?.();
    } catch (err) {
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      set({ booting: false });
    }
  },

  selectRepo: async (repoPath) => {
    useUiStore.getState().setGlobalError(null);
    // 先使旧仓库在途 chronicle 请求失效，但暂不清空 chronicle，避免停留在历程页时提前按旧仓库重拉
    storeBridge.invalidateChronicleRequest?.();
    storeBridge.resetSnapshotState?.();
    storeBridge.resetAnalysisState?.();
    storeBridge.resetTaskState?.();
    const tree = await api.selectRepo(repoPath);
    set({
      repo: tree,
      instances: tree.instances || {},
    });
    storeBridge.resetChronicleState?.();
    storeBridge.resetCompareSelection?.(tree.baseBranch);
    storeBridge.clearAnnotation?.();
    // BL-P2-16: 跨仓库切换时若当前已在「开发历程」模式，保留在 chronicle 视图并由 ChronicleStage 自动拉取新仓历程
    if (useUiStore.getState().mode !== 'chronicle') {
      useUiStore.getState().setMode('tree');
    }
    const cfg = await api.getConfig();
    set({ config: cfg });
    storeBridge.syncMockAuthEnabled?.(!!cfg.repoConfig?.auth?.mockAuthEnabled);
    if (cfg.repoConfig?.defaultRoute) {
      storeBridge.setDefaultRoute?.(cfg.repoConfig.defaultRoute);
    }
    void storeBridge.loadTasks?.();
    void storeBridge.refreshAgentStatus?.();
  },

  ensureStart: async (ref, shaOverride, labelOverride) => {
    const node = get().repo?.branches.find((b) => b.ref === ref);
    try {
      const inst = await api.startInstance({
        ref,
        sha: shaOverride ?? node?.sha,
        label: labelOverride ?? node?.label ?? ref,
      });
      set((state) => ({
        instances: { ...state.instances, [inst.ref]: inst },
      }));
    } catch (err) {
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    }
  },

  stopBranch: async (ref) => {
    try {
      await api.stopInstance({ ref });
      set({ instances: await api.getInstances() });
    } catch (err) {
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    }
  },

  stopAll: async () => {
    try {
      await api.stopInstance({ all: true });
      set({ instances: await api.getInstances() });
    } catch (err) {
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    }
  },

  cleanWorktrees: async () => {
    set({ cleaning: true });
    try {
      await api.cleanWorktrees();
      set({ instances: await api.getInstances() });
    } catch (err) {
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      set({ cleaning: false });
    }
  },

  saveSettings: async (payload) => {
    const hasRepo = !!get().repo;
    const updated = await api.updateConfig(payload);
    set({ config: updated });
    storeBridge.syncMockAuthEnabled?.(!!updated.repoConfig?.auth?.mockAuthEnabled);
    storeBridge.markChronicleStale?.();
    void storeBridge.refreshAgentStatus?.();
    if (hasRepo) await get().loadRepoTree();
  },

  clearSession: async () => {
    await api.clearRepoSession();
    storeBridge.clearSavedSessionFlag?.();
  },
}));

registerStoreBridge({
  getActiveRepoPath: () => useRepoStore.getState().repo?.repoPath ?? null,
});
