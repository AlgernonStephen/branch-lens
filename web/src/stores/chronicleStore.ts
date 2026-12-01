import { create } from 'zustand';
import { api } from '../api';
import { isAbortError, runWithRequestSignal } from '../api/client';
import type {
  AgentChronicleInput,
  ChronicleGranularity,
  ProjectChronicle,
  StoredAgentChronicle,
} from '../types';
import { registerStoreBridge, storeBridge } from './shared';

export const CHRONICLE_GRANULARITY_STORAGE_KEY = 'branch-lens:chronicle-granularity:v1';
export const DEFAULT_CHRONICLE_GRANULARITY: ChronicleGranularity = 'branch';

/** 前端历程内存缓存 LRU 上限：最多保留 2 个仓库 × 3 种粒度 = 6 条，消除跨仓长时切换的堆缓增 */
export const MAX_CHRONICLE_CACHE_REPOS = 2;
export const MAX_CHRONICLE_CACHE_ENTRIES = MAX_CHRONICLE_CACHE_REPOS * 3;

const chronicleCacheByRepo = new Map<string, Map<ChronicleGranularity, ProjectChronicle>>();

export function getCachedChronicle(
  repoPath: string | undefined,
  granularity: ChronicleGranularity,
): ProjectChronicle | null {
  if (!repoPath) return null;
  const bucket = chronicleCacheByRepo.get(repoPath);
  if (!bucket) return null;
  const hit = bucket.get(granularity) ?? null;
  if (hit) {
    // 刷新仓库与粒度两级 LRU 顺序
    chronicleCacheByRepo.delete(repoPath);
    chronicleCacheByRepo.set(repoPath, bucket);
    bucket.delete(granularity);
    bucket.set(granularity, hit);
  }
  return hit;
}

export function setCachedChronicle(
  repoPath: string,
  granularity: ChronicleGranularity,
  data: ProjectChronicle,
): void {
  if (!repoPath) return;
  let bucket = chronicleCacheByRepo.get(repoPath);
  if (bucket) {
    chronicleCacheByRepo.delete(repoPath);
  } else {
    bucket = new Map<ChronicleGranularity, ProjectChronicle>();
  }
  bucket.delete(granularity);
  bucket.set(granularity, data);
  chronicleCacheByRepo.set(repoPath, bucket);
  while (chronicleCacheByRepo.size > MAX_CHRONICLE_CACHE_REPOS) {
    const oldestRepo = chronicleCacheByRepo.keys().next().value;
    if (oldestRepo === undefined) break;
    chronicleCacheByRepo.delete(oldestRepo);
  }
}

export function invalidateChronicleCache(
  repoPath?: string,
  granularity?: ChronicleGranularity,
): void {
  if (!repoPath) {
    chronicleCacheByRepo.clear();
    return;
  }
  if (granularity) {
    const bucket = chronicleCacheByRepo.get(repoPath);
    if (!bucket) return;
    bucket.delete(granularity);
    if (bucket.size === 0) {
      chronicleCacheByRepo.delete(repoPath);
    }
    return;
  }
  chronicleCacheByRepo.delete(repoPath);
}

export function getChronicleCacheStats(): { repoCount: number; entryCount: number } {
  let entryCount = 0;
  for (const bucket of chronicleCacheByRepo.values()) {
    entryCount += bucket.size;
  }
  return { repoCount: chronicleCacheByRepo.size, entryCount };
}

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
  resetChronicle: (options?: { keepCache?: boolean }) => void;
}

let requestSeq = 0;
let chronicleAbortController: AbortController | null = null;

function abortInFlightChronicle(): void {
  if (chronicleAbortController) {
    chronicleAbortController.abort();
    chronicleAbortController = null;
  }
}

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
    abortInFlightChronicle();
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
    abortInFlightChronicle();
    const targetGranularity = isChronicleGranularity(granularityOverride)
      ? granularityOverride
      : get().granularity;
    if (refresh) {
      const activeRepoPath = storeBridge.getActiveRepoPath?.();
      if (activeRepoPath) {
        invalidateChronicleCache(activeRepoPath, targetGranularity);
      }
    }
    const controller = new AbortController();
    chronicleAbortController = controller;
    const seq = ++requestSeq;
    set({ loading: true, error: null });
    try {
      const data = await runWithRequestSignal(controller.signal, () =>
        api.getProjectChronicle(refresh, targetGranularity),
      );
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
      if (data.repoPath) {
        setCachedChronicle(data.repoPath, data.granularity ?? targetGranularity, data);
      }
      set({
        chronicle: data,
        loading: false,
        error: null,
        staleVersion: 0,
      });
      return data;
    } catch (err) {
      if (isAbortError(err) || seq !== requestSeq) {
        if (seq === requestSeq) {
          set({ loading: false });
        }
        return null;
      }
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    } finally {
      if (chronicleAbortController === controller) {
        chronicleAbortController = null;
      }
    }
  },

  submitChronicle: async (body) => {
    set({ submitting: true, error: null });
    try {
      const res = await api.submitProjectChronicle(body);
      const activeRepoPath = storeBridge.getActiveRepoPath?.();
      if (activeRepoPath) {
        invalidateChronicleCache(activeRepoPath);
      }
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
      const activeRepoPath = storeBridge.getActiveRepoPath?.();
      if (activeRepoPath) {
        invalidateChronicleCache(activeRepoPath);
      }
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

  markStale: () => {
    const activeRepoPath = storeBridge.getActiveRepoPath?.();
    if (activeRepoPath) {
      invalidateChronicleCache(activeRepoPath, get().granularity);
    }
    set((state) => ({ staleVersion: state.staleVersion + 1 }));
  },

  invalidateRequest: () => {
    abortInFlightChronicle();
    requestSeq += 1;
  },

  resetChronicle: (options) => {
    abortInFlightChronicle();
    requestSeq += 1;
    if (!options?.keepCache) {
      invalidateChronicleCache();
    }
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
  resetChronicleState: () => useChronicleStore.getState().resetChronicle({ keepCache: true }),
  markChronicleStale: () => useChronicleStore.getState().markStale(),
});
