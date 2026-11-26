import { create } from 'zustand';
import { api } from '../api';
import type { BranchDiffResponse } from '../types';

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
    set({
      diffOpen: true,
      diffLoading: true,
      diffError: null,
      diffPair: { base: baseRef, target: targetRef },
    });
    try {
      set({ diffData: await api.getBranchDiff(baseRef, targetRef, filePath) });
    } catch (err) {
      set({ diffError: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ diffLoading: false });
    }
  },

  selectFile: (filePath) => {
    const pair = get().diffPair;
    if (pair) {
      void get().openFileDiff(pair.base, pair.target, filePath);
    }
  },

  closeDiff: () => set({ diffOpen: false }),
}));
