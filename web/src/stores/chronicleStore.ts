import { create } from 'zustand';
import { api } from '../api';
import type { AgentChronicleInput, ProjectChronicle, StoredAgentChronicle } from '../types';
import { registerStoreBridge, storeBridge } from './shared';

export interface ChronicleState {
  chronicle: ProjectChronicle | null;
  loading: boolean;
  submitting: boolean;
  error: string | null;
  staleVersion: number;

  loadChronicle: (refresh?: boolean) => Promise<ProjectChronicle | null>;
  submitChronicle: (body: AgentChronicleInput) => Promise<StoredAgentChronicle | null>;
  clearChronicle: () => Promise<boolean>;
  markStale: () => void;
  invalidateRequest: () => void;
  resetChronicle: () => void;
}

let requestSeq = 0;

export const useChronicleStore = create<ChronicleState>((set, get) => ({
  chronicle: null,
  loading: false,
  submitting: false,
  error: null,
  staleVersion: 0,

  loadChronicle: async (refresh = false) => {
    const seq = ++requestSeq;
    set({ loading: true, error: null });
    try {
      const data = await api.getProjectChronicle(refresh);
      if (seq !== requestSeq) return null;
      const activeRepoPath = storeBridge.getActiveRepoPath?.();
      if (activeRepoPath && data.repoPath && data.repoPath !== activeRepoPath) {
        set({ loading: false });
        return null;
      }
      set({
        chronicle: data,
        loading: false,
        error: null,
        staleVersion: 0,
      });
      return data;
    } catch (err) {
      if (seq !== requestSeq) return null;
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  },

  submitChronicle: async (body) => {
    set({ submitting: true, error: null });
    try {
      const res = await api.submitProjectChronicle(body);
      set({ submitting: false });
      await get().loadChronicle(false);
      return res.chronicle;
    } catch (err) {
      set({
        submitting: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  },

  clearChronicle: async () => {
    set({ submitting: true, error: null });
    try {
      const res = await api.deleteProjectChronicle();
      set({ submitting: false });
      await get().loadChronicle(false);
      return res.deleted;
    } catch (err) {
      set({
        submitting: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  },

  markStale: () => set((state) => ({ staleVersion: state.staleVersion + 1 })),

  invalidateRequest: () => {
    requestSeq += 1;
  },

  resetChronicle: () => {
    requestSeq += 1;
    set({
      chronicle: null,
      loading: false,
      submitting: false,
      error: null,
      staleVersion: 0,
    });
  },
}));

registerStoreBridge({
  invalidateChronicleRequest: () => useChronicleStore.getState().invalidateRequest(),
  resetChronicleState: () => useChronicleStore.getState().resetChronicle(),
  markChronicleStale: () => useChronicleStore.getState().markStale(),
});
