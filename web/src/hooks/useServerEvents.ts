import { useEffect } from 'react';
import { subscribeEvents } from '../api';
import {
  useAnalysisStore,
  useAnnotationStore,
  useChronicleStore,
  useCompareStore,
  useRepoStore,
  useSnapshotStore,
  useTaskStore,
  useUiStore,
} from '../stores';
import { storeBridge } from '../stores/shared';
import type {
  AgentEventBrief,
  AgentTask,
  BranchAnalysis,
  ChronicleGranularity,
  PreviewInstance,
  RepoTreeResponse,
  SseEventPayload,
} from '../types';

export function dispatchServerEvent(ev: SseEventPayload): void {
  if (ev.type === 'instance:update' && ev.data && typeof ev.data === 'object') {
    const inst = ev.data as PreviewInstance;
    useRepoStore.getState().upsertInstance(inst);
  } else if (ev.type === 'instance:log' && ev.data && typeof ev.data === 'object') {
    const { ref, line } = ev.data as { ref: string; line: string };
    useRepoStore.getState().appendInstanceLog(ref, line);
  } else if (ev.type === 'ai:progress' && ev.data && typeof ev.data === 'object') {
    const { message } = ev.data as { message?: string };
    if (message) useAnnotationStore.getState().setAnnotateProgress(message);
  } else if (ev.type === 'snapshot:update' && ev.data && typeof ev.data === 'object') {
    const { ref, status, thumbnailUrl, message } = ev.data as {
      ref?: string;
      status?: 'ok' | 'error';
      thumbnailUrl?: string;
      message?: string;
    };
    const snapshotStore = useSnapshotStore.getState();
    if (message) snapshotStore.setSnapshotProgress(message);
    if (status === 'ok' || status === 'error' || Boolean(thumbnailUrl)) {
      if (ref && snapshotStore.snapshottingRef === ref) {
        snapshotStore.setSnapshottingRef(null);
      }
      if (ref && thumbnailUrl) {
        useRepoStore.getState().updateBranchThumbnail(ref, thumbnailUrl);
        snapshotStore.bumpThumbnailVersion(ref);
      }
    } else if (ref) {
      snapshotStore.setSnapshottingRef(ref);
    }
  } else if (ev.type === 'analysis:update' && ev.data && typeof ev.data === 'object') {
    const { ref, status, analysis, message } = ev.data as {
      ref?: string;
      status?: 'analyzing' | 'ok' | 'error';
      analysis?: BranchAnalysis;
      message?: string;
    };
    if (message !== undefined) useAnalysisStore.getState().setAnalysisProgress(message);
    if (ref) {
      useAnalysisStore.getState().setRefAnalyzing(ref, status === 'analyzing');
    }
    if (ref && analysis) {
      useRepoStore.getState().updateBranchAnalysis(ref, analysis);
    }
  } else if (ev.type === 'repo:update') {
    if (ev.data && typeof ev.data === 'object' && 'branches' in ev.data) {
      const prevRepo = useRepoStore.getState().repo;
      const nextTree = ev.data as RepoTreeResponse;
      const repoChanged = Boolean(
        prevRepo &&
          (prevRepo.repoHash !== nextTree.repoHash || prevRepo.repoPath !== nextTree.repoPath),
      );
      useRepoStore.getState().applyRepoTreeSnapshot(nextTree);
      if (repoChanged) {
        useChronicleStore.getState().resetChronicle();
        useSnapshotStore.getState().resetSnapshotState();
        useAnalysisStore.getState().resetAnalysisState();
        storeBridge.resetCompareSelection?.(nextTree.baseBranch);
        storeBridge.clearAnnotation?.();
        useTaskStore.getState().resetTaskState();
      }
    } else {
      void useRepoStore.getState().loadRepoTree();
    }
  } else if (ev.type === 'chronicle:update') {
    const payload =
      ev.data && typeof ev.data === 'object'
        ? (ev.data as { repoHash?: string; granularity?: ChronicleGranularity })
        : null;
    const activeHash = useRepoStore.getState().repo?.repoHash;
    if (payload?.repoHash && activeHash && payload.repoHash !== activeHash) return;
    const activeGranularity = useChronicleStore.getState().granularity;
    if (payload?.granularity && payload.granularity !== activeGranularity) return;
    if (useUiStore.getState().mode === 'chronicle') {
      void useChronicleStore.getState().loadChronicle(false);
    } else {
      useChronicleStore.getState().markStale();
    }
  } else if (ev.type === 'session:update' && ev.data && typeof ev.data === 'object') {
    const { hasSession } = ev.data as { hasSession?: boolean };
    if (typeof hasSession === 'boolean') {
      useCompareStore.getState().setHasSavedSession(hasSession);
    }
    useCompareStore.getState().bumpSessionSyncVersion();
  } else if (ev.type === 'task:update' && ev.data && typeof ev.data === 'object') {
    useTaskStore.getState().upsertTask(ev.data as AgentTask);
  } else if (ev.type === 'task:log' && ev.data && typeof ev.data === 'object') {
    const { taskId, event } = ev.data as { taskId?: string; event?: AgentEventBrief };
    if (taskId && event) {
      useTaskStore.getState().appendTaskEvent(taskId, event);
    }
  }
}

export function useServerEvents(): void {
  useEffect(() => {
    return subscribeEvents(dispatchServerEvent);
  }, []);
}
