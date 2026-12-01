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
  DepsPrewarmStatus,
  PreviewInstance,
  RepoTreeResponse,
  SseEventPayload,
} from '../types';

export const SSE_LOG_BATCH_MS = 80;

export function dispatchServerEvent(ev: SseEventPayload): void {
  if (ev.type === 'instance:update' && ev.data && typeof ev.data === 'object') {
    const inst = ev.data as PreviewInstance;
    useRepoStore.getState().upsertInstance(inst);
  } else if (ev.type === 'instance:log' && ev.data && typeof ev.data === 'object') {
    const { ref, line, lines } = ev.data as { ref?: string; line?: string; lines?: string[] };
    if (ref && Array.isArray(lines) && lines.length > 0) {
      useRepoStore.getState().appendInstanceLogsBatch({ [ref]: lines });
    } else if (ref && typeof line === 'string') {
      useRepoStore.getState().appendInstanceLog(ref, line);
    }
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
  } else if (ev.type === 'deps-prewarm:update' && ev.data && typeof ev.data === 'object') {
    const payload = ev.data as DepsPrewarmStatus;
    const activeHash = useRepoStore.getState().repo?.repoHash;
    if (payload.repoHash && activeHash && payload.repoHash !== activeHash) return;
    useRepoStore.getState().setDepsPrewarmStatus(payload);
  } else if (ev.type === 'task:update' && ev.data && typeof ev.data === 'object') {
    useTaskStore.getState().upsertTask(ev.data as AgentTask);
  } else if (ev.type === 'task:log' && ev.data && typeof ev.data === 'object') {
    const { taskId, event } = ev.data as { taskId?: string; event?: AgentEventBrief };
    if (taskId && event) {
      useTaskStore.getState().appendTaskEvent(taskId, event);
    }
  }
}

export interface ServerEventBatcher {
  dispatch: (ev: SseEventPayload) => void;
  flush: () => void;
  dispose: () => void;
}

export function createServerEventBatcher(intervalMs = SSE_LOG_BATCH_MS): ServerEventBatcher {
  let pendingInstanceLogs: Record<string, string[]> = {};
  let hasPendingInstanceLogs = false;
  let pendingTaskEvents: Record<string, AgentEventBrief[]> = {};
  let hasPendingTaskEvents = false;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimerIfEmpty = () => {
    if (!hasPendingInstanceLogs && !hasPendingTaskEvents && flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  const flushInstanceLogs = () => {
    if (!hasPendingInstanceLogs) return;
    const batch = pendingInstanceLogs;
    pendingInstanceLogs = {};
    hasPendingInstanceLogs = false;
    useRepoStore.getState().appendInstanceLogsBatch(batch);
    clearTimerIfEmpty();
  };

  const flushTaskEvents = () => {
    if (!hasPendingTaskEvents) return;
    const batch = pendingTaskEvents;
    pendingTaskEvents = {};
    hasPendingTaskEvents = false;
    useTaskStore.getState().appendTaskEventsBatch(batch);
    clearTimerIfEmpty();
  };

  const flush = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    flushInstanceLogs();
    flushTaskEvents();
  };

  const scheduleFlush = () => {
    if (flushTimer !== null) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush();
    }, intervalMs);
  };

  const dispatch = (ev: SseEventPayload) => {
    if (ev.type === 'instance:log' && ev.data && typeof ev.data === 'object') {
      const { ref, line, lines } = ev.data as { ref?: string; line?: string; lines?: string[] };
      if (!ref) return;
      if (Array.isArray(lines) && lines.length > 0) {
        const bucket = pendingInstanceLogs[ref] ?? (pendingInstanceLogs[ref] = []);
        bucket.push(...lines);
        hasPendingInstanceLogs = true;
        scheduleFlush();
      } else if (typeof line === 'string') {
        const bucket = pendingInstanceLogs[ref] ?? (pendingInstanceLogs[ref] = []);
        bucket.push(line);
        hasPendingInstanceLogs = true;
        scheduleFlush();
      }
      return;
    }

    if (ev.type === 'task:log' && ev.data && typeof ev.data === 'object') {
      const { taskId, event } = ev.data as { taskId?: string; event?: AgentEventBrief };
      if (taskId && event) {
        const bucket = pendingTaskEvents[taskId] ?? (pendingTaskEvents[taskId] = []);
        bucket.push(event);
        hasPendingTaskEvents = true;
        scheduleFlush();
      }
      return;
    }

    // 关键状态事件到达前先立即 flush 对应缓冲，确保顺序与完整性
    if (ev.type === 'instance:update') {
      flushInstanceLogs();
    } else if (ev.type === 'task:update') {
      flushTaskEvents();
    } else if (ev.type === 'repo:update') {
      flush();
    }

    dispatchServerEvent(ev);
  };

  const dispose = () => {
    flush();
  };

  return { dispatch, flush, dispose };
}

export function useServerEvents(): void {
  useEffect(() => {
    const batcher = createServerEventBatcher(SSE_LOG_BATCH_MS);
    const unsubscribe = subscribeEvents(batcher.dispatch);
    return () => {
      unsubscribe();
      batcher.dispose();
    };
  }, []);
}
