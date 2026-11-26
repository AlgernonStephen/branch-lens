import { create } from 'zustand';
import { api } from '../api';
import { useRepoStore } from './repoStore';
import { registerStoreBridge } from './shared';
import { useUiStore } from './uiStore';

export interface AnalysisState {
  batchAnalyzing: boolean;
  analyzingRefs: Record<string, boolean>;
  analysisProgress: string;

  setAnalysisProgress: (progress: string) => void;
  setRefAnalyzing: (ref: string, analyzing: boolean) => void;
  resetAnalysisState: () => void;
  analyzeBranch: (ref: string, forceRefresh?: boolean) => Promise<void>;
  analyzeAllBranches: (forceRefresh?: boolean) => Promise<void>;
  toggleAutoAnalyze: () => Promise<void>;
}

export const useAnalysisStore = create<AnalysisState>((set) => ({
  batchAnalyzing: false,
  analyzingRefs: {},
  analysisProgress: '',

  setAnalysisProgress: (analysisProgress) => set({ analysisProgress }),

  setRefAnalyzing: (ref, analyzing) =>
    set((state) => {
      const next = { ...state.analyzingRefs };
      if (analyzing) next[ref] = true;
      else delete next[ref];
      return { analyzingRefs: next };
    }),

  resetAnalysisState: () =>
    set({
      batchAnalyzing: false,
      analyzingRefs: {},
      analysisProgress: '',
    }),

  analyzeBranch: async (ref, forceRefresh = false) => {
    set((state) => ({
      analyzingRefs: { ...state.analyzingRefs, [ref]: true },
      analysisProgress: `正在用 AI 分析分支 ${ref} 与前置版本的差别…`,
    }));
    try {
      const results = await api.analyzeBranches({ refs: [ref], forceRefresh });
      const item = results[0];
      if (item) {
        useRepoStore.getState().updateBranchAnalysis(ref, item);
      }
    } catch (err) {
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      set((state) => {
        const next = { ...state.analyzingRefs };
        delete next[ref];
        return { analyzingRefs: next };
      });
      setTimeout(() => set({ analysisProgress: '' }), 2500);
    }
  },

  analyzeAllBranches: async (forceRefresh = false) => {
    const repo = useRepoStore.getState().repo;
    if (!repo) return;
    const targets = repo.branches.filter((b) => !b.isBase).map((b) => b.ref);
    if (targets.length === 0) return;
    set({
      batchAnalyzing: true,
      analysisProgress: `正在分析 ${targets.length} 个分支与前置版本的差别…`,
    });
    try {
      await api.analyzeBranches({ refs: targets, forceRefresh });
    } catch (err) {
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      set({ batchAnalyzing: false });
      setTimeout(() => set({ analysisProgress: '' }), 3000);
    }
  },

  toggleAutoAnalyze: async () => {
    const { config, repo, setConfig, loadRepoTree } = useRepoStore.getState();
    if (!config) return;
    const next = !config.ai.autoAnalyzeNewBranches;
    const updated = await api.updateConfig({
      ai: {
        provider: config.ai.provider,
        baseUrl: config.ai.baseUrl,
        model: config.ai.model,
        autoAnalyzeNewBranches: next,
      },
    });
    setConfig(updated);
    if (next && repo) {
      void loadRepoTree();
    }
  },
}));

registerStoreBridge({
  resetAnalysisState: () => useAnalysisStore.getState().resetAnalysisState(),
});
