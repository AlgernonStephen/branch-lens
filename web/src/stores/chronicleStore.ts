import { create } from 'zustand';
import { api } from '../api';
import type {
  AgentChronicleInput,
  ChronicleGranularity,
  ProjectChronicle,
  StoredAgentChronicle,
} from '../types';
import { registerStoreBridge, storeBridge } from './shared';

export const CHRONICLE_GRANULARITY_STORAGE_KEY = 'branch-lens:chronicle-granularity:v1';
export const DEFAULT_CHRONICLE_GRANULARITY: ChronicleGranularity = 'branch';

export function isChronicleGranularity(value: unknown): value is ChronicleGranularity {
  return value === 'branch' || value === 'requirement' || value === 'commit';
}

export function loadStoredGranularity(): ChronicleGranularity {
  try {
    const raw = window.localStorage.getItem(CHRONICLE_GRANULARITY_STORAGE_KEY);
    if (isChronicleGranularity(raw)) return raw;
  } catch {
    // Ignore storage access failures (e.g. private browsing / SSR).
  }
  return DEFAULT_CHRONICLE_GRANULARITY;
}

export function persistStoredGranularity(granularity: ChronicleGranularity): void {
  try {
    window.localStorage.setItem(CHRONICLE_GRANULARITY_STORAGE_KEY, granularity);
  } catch {
    // Ignore storage quota or private mode errors.
  }
}

export interface ChronicleState {
  granularity: ChronicleGranularity;
  chronicle: ProjectChronicle | null;
  loading: boolean;
  submitting: boolean;
  error: string | null;
  staleVersion: number;

  setGranularity: (next: ChronicleGranularity, options?: { persist?: boolean }) => void;
  loadChronicle: (
    refresh?: boolean,
    granularityOverride?: ChronicleGranularity,
  ) => Promise<ProjectChronicle | null>;
  submitChronicle: (body: AgentChronicleInput) => Promise<StoredAgentChronicle | null>;
  clearChronicle: () => Promise<boolean>;
  markStale: () => void;
  invalidateRequest: () => void;
  resetChronicle: () => void;
}

let requestSeq = 0;

export const useChronicleStore = create<ChronicleState>((set, get) => ({
  granularity: loadStoredGranularity(),
  chronicle: null,
  loading: false,
  submitting: false,
  error: null,
  staleVersion: 0,

  setGranularity: (next, options) => {
    if (!isChronicleGranularity(next)) return;
    if (options?.persist !== false) {
      persistStoredGranularity(next);
    }
    if (get().granularity === next) return;
    requestSeq += 1;
    set({
      granularity: next,
      error: null,
      staleVersion: 0,
    });
    if (storeBridge.getActiveRepoPath?.()) {
      void get().loadChronicle(false, next);
    }
  },

  loadChronicle: async (refresh = false, granularityOverride?: ChronicleGranularity) => {
    const targetGranularity = isChronicleGranularity(granularityOverride)
      ? granularityOverride
      : get().granularity;
    const seq = ++requestSeq;
    set({ loading: true, error: null });
    try {
      const data = await api.getProjectChronicle(refresh, targetGranularity);
      if (seq !== requestSeq) return null;
      const activeRepoPath = storeBridge.getActiveRepoPath?.();
      if (activeRepoPath && data.repoPath && data.repoPath !== activeRepoPath) {
        set({ loading: false });
        return null;
      }
      if (get().granularity !== targetGranularity) {
        return null;
      }
      if (data.granularity && data.granularity !== targetGranularity) {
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
      granularity: loadStoredGranularity(),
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
