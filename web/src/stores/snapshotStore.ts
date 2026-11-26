import { create } from 'zustand';
import { api } from '../api';
import { useCompareStore } from './compareStore';
import { useRepoStore } from './repoStore';
import { registerStoreBridge } from './shared';
import { useUiStore } from './uiStore';

export interface SnapshotState {
  batchSnapshotting: boolean;
  snapshottingRef: string | null;
  snapshotProgress: string;

  setSnapshotProgress: (progress: string) => void;
  resetSnapshotState: () => void;
  batchSnapshot: () => Promise<void>;
  snapshotSingle: (ref: string) => Promise<void>;
}

export const useSnapshotStore = create<SnapshotState>((set) => ({
  batchSnapshotting: false,
  snapshottingRef: null,
  snapshotProgress: '',

  setSnapshotProgress: (snapshotProgress) => set({ snapshotProgress }),
  resetSnapshotState: () => set({ batchSnapshotting: false, snapshotProgress: '' }),

  batchSnapshot: async () => {
    const { repo, loadRepoTree } = useRepoStore.getState();
    if (!repo) return;
    const { route, viewport } = useCompareStore.getState();
    set({
      batchSnapshotting: true,
      snapshotProgress: '正在依次抓取各分支缩略图…',
    });
    try {
      await api.batchSnapshots({
        refs: repo.branches.map((b) => b.ref),
        route,
        width: viewport.width,
        height: viewport.height,
      });
      await loadRepoTree();
    } catch (err) {
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      set({ batchSnapshotting: false });
      setTimeout(() => set({ snapshotProgress: '' }), 3000);
    }
  },

  snapshotSingle: async (ref) => {
    const { repo, loadRepoTree } = useRepoStore.getState();
    if (!repo) return;
    const { route, viewport } = useCompareStore.getState();
    set({
      snapshottingRef: ref,
      snapshotProgress: `正在抓取分支 ${ref} 的页面缩略图…`,
    });
    try {
      await api.batchSnapshots({
        refs: [ref],
        route,
        width: viewport.width,
        height: viewport.height,
      });
      await loadRepoTree();
    } catch (err) {
      useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      set({ snapshottingRef: null });
      setTimeout(() => set({ snapshotProgress: '' }), 2200);
    }
  },
}));

registerStoreBridge({
  resetSnapshotState: () => useSnapshotStore.getState().resetSnapshotState(),
});
