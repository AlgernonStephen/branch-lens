import { create } from 'zustand';
import { api } from '../api';
import type {
  AgentEventBrief,
  AgentStatusResponse,
  AgentTask,
  AnnotatedRegion,
  CreateTaskRequest,
} from '../types';
import { registerStoreBridge } from './shared';
import { useUiStore } from './uiStore';

export const MAX_TASK_EVENTS = 500;

export interface TaskComposerDraft {
  sourceRef: string;
  annotationCacheKey?: string;
  regions: AnnotatedRegion[];
  route?: string;
  viewport?: { width: number; height: number };
  compareWith?: string;
  defaultTitle?: string;
  defaultInstruction?: string;
}

export interface TaskState {
  tasks: AgentTask[];
  selectedTaskId: string | null;
  eventsByTaskId: Record<string, AgentEventBrief[]>;
  truncatedByTaskId: Record<string, boolean>;
  loadingTasks: boolean;
  loadingEvents: Record<string, boolean>;
  agentStatus: AgentStatusResponse | null;
  composerDraft: TaskComposerDraft | null;

  loadAgentStatus: () => Promise<void>;
  loadTasks: () => Promise<void>;
  selectTask: (id: string | null) => Promise<void>;
  createTask: (req: CreateTaskRequest) => Promise<AgentTask>;
  cancelTask: (id: string) => Promise<AgentTask>;
  cleanupTask: (id: string, force?: boolean) => Promise<AgentTask>;
  upsertTask: (task: AgentTask) => void;
  appendTaskEvent: (taskId: string, event: AgentEventBrief) => void;
  openComposer: (draft: TaskComposerDraft) => void;
  closeComposer: () => void;
  resetTaskState: () => void;
}

function sortTasksNewestFirst(list: AgentTask[]): AgentTask[] {
  return [...list].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  );
}

export const useTaskStore = create<TaskState>((set, get) => ({
  tasks: [],
  selectedTaskId: null,
  eventsByTaskId: {},
  truncatedByTaskId: {},
  loadingTasks: false,
  loadingEvents: {},
  agentStatus: null,
  composerDraft: null,

  loadAgentStatus: async () => {
    try {
      const status = await api.getAgentStatus();
      set({ agentStatus: status });
    } catch {
      // 忽略网络或未就绪错误，保持上次状态
    }
  },

  loadTasks: async () => {
    set({ loadingTasks: true });
    try {
      const list = await api.listTasks();
      const sorted = sortTasksNewestFirst(list);
      set((state) => ({
        tasks: sorted,
        selectedTaskId:
          state.selectedTaskId && sorted.some((t) => t.id === state.selectedTaskId)
            ? state.selectedTaskId
            : sorted[0]?.id ?? null,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes('尚未选择')) {
        useUiStore.getState().setGlobalError(message);
      }
    } finally {
      set({ loadingTasks: false });
    }
  },

  selectTask: async (id) => {
    set({ selectedTaskId: id });
    if (!id) return;
    if (get().eventsByTaskId[id] !== undefined || get().loadingEvents[id]) return;
    set((state) => ({
      loadingEvents: { ...state.loadingEvents, [id]: true },
    }));
    try {
      const events = await api.getTaskEvents(id);
      const truncated = events.length > MAX_TASK_EVENTS;
      const sliced = truncated ? events.slice(-MAX_TASK_EVENTS) : events;
      set((state) => {
        // 合并历史拉取期间可能已通过 SSE 到达的新事件
        const existing = state.eventsByTaskId[id] ?? [];
        const merged = existing.length > 0 ? [...sliced, ...existing] : sliced;
        const isTruncated = truncated || merged.length > MAX_TASK_EVENTS;
        return {
          eventsByTaskId: {
            ...state.eventsByTaskId,
            [id]: isTruncated ? merged.slice(-MAX_TASK_EVENTS) : merged,
          },
          truncatedByTaskId: {
            ...state.truncatedByTaskId,
            [id]: isTruncated,
          },
        };
      });
    } catch {
      // 忽略拉取历史事件失败，后续仍可接收实时事件
    } finally {
      set((state) => {
        const next = { ...state.loadingEvents };
        delete next[id];
        return { loadingEvents: next };
      });
    }
  },

  createTask: async (req) => {
    const created = await api.createTask(req);
    get().upsertTask(created);
    set({ selectedTaskId: created.id, composerDraft: null });
    useUiStore.getState().setTaskPanelOpen(true);
    return created;
  },

  cancelTask: async (id) => {
    const updated = await api.cancelTask(id);
    get().upsertTask(updated);
    return updated;
  },

  cleanupTask: async (id, force = false) => {
    const updated = await api.cleanupTask(id, { force });
    get().upsertTask(updated);
    return updated;
  },

  upsertTask: (task) =>
    set((state) => {
      const exists = state.tasks.some((t) => t.id === task.id);
      const nextList = exists
        ? state.tasks.map((t) => (t.id === task.id ? task : t))
        : [task, ...state.tasks];
      return {
        tasks: sortTasksNewestFirst(nextList),
        selectedTaskId: state.selectedTaskId ?? task.id,
      };
    }),

  appendTaskEvent: (taskId, event) =>
    set((state) => {
      const prev = state.eventsByTaskId[taskId] ?? [];
      const combined = [...prev, event];
      const truncated = combined.length > MAX_TASK_EVENTS || !!state.truncatedByTaskId[taskId];
      return {
        eventsByTaskId: {
          ...state.eventsByTaskId,
          [taskId]: combined.length > MAX_TASK_EVENTS ? combined.slice(-MAX_TASK_EVENTS) : combined,
        },
        truncatedByTaskId: {
          ...state.truncatedByTaskId,
          [taskId]: truncated,
        },
      };
    }),

  openComposer: (draft) => set({ composerDraft: draft }),
  closeComposer: () => set({ composerDraft: null }),

  resetTaskState: () =>
    set({
      tasks: [],
      selectedTaskId: null,
      eventsByTaskId: {},
      truncatedByTaskId: {},
      loadingTasks: false,
      loadingEvents: {},
      composerDraft: null,
    }),
}));

registerStoreBridge({
  loadTasks: () => useTaskStore.getState().loadTasks(),
  refreshAgentStatus: () => useTaskStore.getState().loadAgentStatus(),
  resetTaskState: () => useTaskStore.getState().resetTaskState(),
});
