import { create } from 'zustand';
import { api } from '../api';
import { useCompareStore } from './compareStore';
import { useRepoStore } from './repoStore';
import { registerStoreBridge } from './shared';
import { useUiStore } from './uiStore';

export interface SnapshotState {
  showThumbs: boolean;
  batchSnapshotting: boolean;
  snapshottingRef: string | null;
  snapshotProgress: string;
  thumbnailVersions: Record<string, number>;

  setShowThumbs: (show: boolean) => void;
  setSnapshottingRef: (ref: string | null) => void;
  setSnapshotProgress: (progress: string) => void;
  bumpThumbnailVersion: (ref: string) => void;
  resetSnapshotState: () => void;
  batchSnapshot: () => Promise<void>;
  snapshotSingle: (ref: string) => Promise<void>;
}

let progressClearTimer: ReturnType<typeof setTimeout> | null = null;

function clearProgressTimer(): void {
  if (progressClearTimer !== null) {
    clearTimeout(progressClearTimer);
    progressClearTimer = null;
  }
}

export const useSnapshotStore = create<SnapshotState>((set, get) => {
  const scheduleProgressClear = (delayMs: number) => {
    clearProgressTimer();
    progressClearTimer = setTimeout(() => {
      progressClearTimer = null;
      set({ snapshotProgress: '' });
    }, delayMs);
  };

  return {
    // 默认严格关闭，不从 localStorage 自动恢复为开启
    showThumbs: false,
    batchSnapshotting: false,
    snapshottingRef: null,
    snapshotProgress: '',
    thumbnailVersions: {},

    setShowThumbs: (showThumbs) => set({ showThumbs }),
    setSnapshottingRef: (snapshottingRef) => set({ snapshottingRef }),
    setSnapshotProgress: (snapshotProgress) => {
      if (snapshotProgress) clearProgressTimer();
      set({ snapshotProgress });
    },
    bumpThumbnailVersion: (ref) =>
      set((state) => ({
        thumbnailVersions: {
          ...state.thumbnailVersions,
          [ref]: (state.thumbnailVersions[ref] ?? 0) + 1,
        },
      })),
    resetSnapshotState: () => {
      clearProgressTimer();
      set({
        showThumbs: false,
        batchSnapshotting: false,
        snapshottingRef: null,
        snapshotProgress: '',
        thumbnailVersions: {},
      });
    },

    batchSnapshot: async () => {
      if (get().batchSnapshotting) return;
      const { repo } = useRepoStore.getState();
      if (!repo || repo.branches.length === 0) return;
      const { route, viewport } = useCompareStore.getState();
      const requestRepoHash = repo.repoHash;
      const versionsBefore = { ...get().thumbnailVersions };
      clearProgressTimer();
      set({
        batchSnapshotting: true,
        snapshottingRef: null,
        snapshotProgress: '正在依次抓取各分支缩略图…',
      });
      try {
        const items = await api.batchSnapshots({
          refs: repo.branches.map((b) => b.ref),
          route,
          width: viewport.width,
          height: viewport.height,
        });
        if (useRepoStore.getState().repo?.repoHash !== requestRepoHash) return;
        // 局部同步返回的缩略图结果（兜底 SSE 断连期间的增量更新），不再冗余全量重拉分支树
        const repoState = useRepoStore.getState();
        for (const item of items ?? []) {
          if (item.status === 'ok' && item.thumbnailUrl) {
            const existingUrl = repoState.repo?.branches.find((b) => b.ref === item.ref)?.thumbnailUrl;
            if (existingUrl !== item.thumbnailUrl) {
              repoState.updateBranchThumbnail(item.ref, item.thumbnailUrl);
            }
            if ((get().thumbnailVersions[item.ref] ?? 0) === (versionsBefore[item.ref] ?? 0)) {
              get().bumpThumbnailVersion(item.ref);
            }
          }
        }
      } catch (err) {
        if (useRepoStore.getState().repo?.repoHash !== requestRepoHash) return;
        useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
      } finally {
        set({ batchSnapshotting: false, snapshottingRef: null });
        if (useRepoStore.getState().repo?.repoHash === requestRepoHash) {
          scheduleProgressClear(3000);
        }
      }
    },

    snapshotSingle: async (ref) => {
      if (get().batchSnapshotting || get().snapshottingRef === ref) return;
      const { repo } = useRepoStore.getState();
      if (!repo) return;
      const { route, viewport } = useCompareStore.getState();
      const requestRepoHash = repo.repoHash;
      const versionBefore = get().thumbnailVersions[ref] ?? 0;
      clearProgressTimer();
      set({
        snapshottingRef: ref,
        snapshotProgress: `正在抓取分支 ${ref} 的页面缩略图…`,
      });
      try {
        const items = await api.batchSnapshots({
          refs: [ref],
          route,
          width: viewport.width,
          height: viewport.height,
        });
        if (useRepoStore.getState().repo?.repoHash !== requestRepoHash) return;
        const repoState = useRepoStore.getState();
        for (const item of items ?? []) {
          if (item.status === 'ok' && item.thumbnailUrl) {
            const existingUrl = repoState.repo?.branches.find((b) => b.ref === item.ref)?.thumbnailUrl;
            if (existingUrl !== item.thumbnailUrl) {
              repoState.updateBranchThumbnail(item.ref, item.thumbnailUrl);
            }
            if ((get().thumbnailVersions[item.ref] ?? 0) === versionBefore) {
              get().bumpThumbnailVersion(item.ref);
            }
          }
        }
      } catch (err) {
        if (useRepoStore.getState().repo?.repoHash !== requestRepoHash) return;
        useUiStore.getState().setGlobalError(err instanceof Error ? err.message : String(err));
      } finally {
        set({ snapshottingRef: null });
        if (useRepoStore.getState().repo?.repoHash === requestRepoHash) {
          scheduleProgressClear(2200);
        }
      }
    },
  };
});

registerStoreBridge({
  resetSnapshotState: () => useSnapshotStore.getState().resetSnapshotState(),
});
