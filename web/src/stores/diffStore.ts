import { create } from 'zustand';
import { api } from '../api';
import { isAbortError, runWithRequestSignal } from '../api/client';
import type { BranchDiffResponse } from '../types';
import { useRepoStore } from './repoStore';

export const MAX_DIFF_CACHE_ENTRIES = 40;
const DIFF_CACHE_TTL_MS = 60_000;

interface DiffCacheEntry {
  data: BranchDiffResponse;
  cachedAt: number;
  involvesWorking: boolean;
}

const diffCache = new Map<string, DiffCacheEntry>();
let diffReqSeq = 0;
let diffAbortController: AbortController | null = null;

function abortInFlightDiff(): void {
  if (diffAbortController) {
    diffAbortController.abort();
    diffAbortController = null;
  }
}

function resolveRefCacheToken(ref: string): string {
  if (ref === '__working__') return ref;
  const sha = useRepoStore.getState().repo?.branches.find((b) => b.ref === ref)?.sha;
  return sha ? `${ref}@${sha}` : ref;
}

function buildDiffCacheKey(
  repoHash: string,
  baseToken: string,
  targetToken: string,
  filePath?: string,
): string {
  return `${repoHash}::${baseToken}::${targetToken}::${filePath ?? ''}`;
}

function readDiffCache(key: string): BranchDiffResponse | null {
  const hit = diffCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.cachedAt > DIFF_CACHE_TTL_MS) {
    diffCache.delete(key);
    return null;
  }
  // 刷新 LRU 顺序
  diffCache.delete(key);
  diffCache.set(key, hit);
  return hit.data;
}

function writeDiffCache(
  key: string,
  data: BranchDiffResponse,
  involvesWorking: boolean,
): void {
  if (diffCache.has(key)) {
    diffCache.delete(key);
  }
  diffCache.set(key, { data, cachedAt: Date.now(), involvesWorking });
  while (diffCache.size > MAX_DIFF_CACHE_ENTRIES) {
    const oldestKey = diffCache.keys().next().value;
    if (oldestKey === undefined) break;
    diffCache.delete(oldestKey);
  }
}

function evictWorkingDiffCache(): void {
  for (const [key, entry] of diffCache.entries()) {
    if (entry.involvesWorking) {
      diffCache.delete(key);
    }
  }
}

export function clearDiffCache(): void {
  diffCache.clear();
}

export interface DiffState {
  diffOpen: boolean;
  diffLoading: boolean;
  diffData: BranchDiffResponse | null;
  diffError: string | null;
  diffPair: { base: string; target: string } | null;

  openFileDiff: (baseRef: string, targetRef: string, filePath?: string) => Promise<void>;
  selectFile: (filePath: string) => void;
  closeDiff: () => void;
}

export const useDiffStore = create<DiffState>((set, get) => ({
  diffOpen: false,
  diffLoading: false,
  diffData: null,
  diffError: null,
  diffPair: null,

  openFileDiff: async (baseRef, targetRef, filePath) => {
    abortInFlightDiff();
    const repoHash = useRepoStore.getState().repo?.repoHash ?? '';
    const baseToken = resolveRefCacheToken(baseRef);
    const targetToken = resolveRefCacheToken(targetRef);
    const involvesWorking = baseRef === '__working__' || targetRef === '__working__';
    const cacheKey = buildDiffCacheKey(repoHash, baseToken, targetToken, filePath);
    const cached = readDiffCache(cacheKey);
    const mySeq = ++diffReqSeq;

    if (cached) {
      set({
        diffOpen: true,
        diffLoading: false,
        diffError: null,
        diffPair: { base: baseRef, target: targetRef },
        diffData: cached,
      });
      return;
    }

    const controller = new AbortController();
    diffAbortController = controller;

    set({
      diffOpen: true,
      diffLoading: true,
      diffError: null,
      diffPair: { base: baseRef, target: targetRef },
    });
    try {
      const data = await runWithRequestSignal(controller.signal, () =>
        api.getBranchDiff(baseRef, targetRef, filePath),
      );
      if (mySeq !== diffReqSeq) return;
      writeDiffCache(cacheKey, data, involvesWorking);
      if (!filePath && data.selectedFile) {
        writeDiffCache(
          buildDiffCacheKey(repoHash, baseToken, targetToken, data.selectedFile),
          data,
          involvesWorking,
        );
      }
      set({ diffData: data });
    } catch (err) {
      if (isAbortError(err) || mySeq !== diffReqSeq) return;
      set({ diffError: err instanceof Error ? err.message : String(err) });
    } finally {
      if (diffAbortController === controller) {
        diffAbortController = null;
      }
      if (mySeq === diffReqSeq) {
        set({ diffLoading: false });
      }
    }
  },

  selectFile: (filePath) => {
    const pair = get().diffPair;
    if (pair) {
      void get().openFileDiff(pair.base, pair.target, filePath);
    }
  },

  closeDiff: () => {
    abortInFlightDiff();
    diffReqSeq += 1;
    evictWorkingDiffCache();
    set({ diffOpen: false, diffLoading: false });
  },
}));
