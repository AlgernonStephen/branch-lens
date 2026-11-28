import { create } from 'zustand';
import { api } from '../api';
import {
  normalizeVerification,
  type AcceptTaskResult,
  type AgentEventBrief,
  type AgentStatusResponse,
  type AgentTask,
  type AnnotatedRegion,
  type CreateRaceRequest,
  type CreateRaceResponse,
  type CreateTaskRequest,
  type PickedElement,
  type PrDraftRequest,
  type TaskKind,
} from '../types';
import { registerStoreBridge } from './shared';
import { useUiStore } from './uiStore';

export const MAX_TASK_EVENTS = 500;

export interface TaskComposerDraft {
  sourceRef: string;
  /** 可选精确基准提交 SHA（7–40 位十六进制），后端据此检出任务 worktree */
  sourceSha?: string;
  /** 为 true 且 sourceRef 为空时，强制由用户在弹窗中显式选择源分支，绝不自动回退到默认/对比分支 */
  requireExplicitSourceRef?: boolean;
  annotationCacheKey?: string;
  regions: AnnotatedRegion[];
  pickedElements?: PickedElement[];
  route?: string;
  viewport?: { width: number; height: number };
  compareWith?: string;
  defaultKind?: TaskKind;
  defaultTitle?: string;
  defaultInstruction?: string;
}

export interface TaskState {
  tasks: AgentTask[];
  selectedTaskId: string | null;
  eventsByTaskId: Record<string, AgentEventBrief[]>;
  /** 按 seq 去重的事件映射表（按任务维护，仅存储带合法 seq 的事件） */
  eventMapByTaskId: Record<string, Map<number, AgentEventBrief>>;
  /** 该任务是否已完整拉取过服务端历史事件（与是否收到过 SSE 实时日志解耦） */
  historyLoaded: Record<string, boolean>;
  truncatedByTaskId: Record<string, boolean>;
  loadingTasks: boolean;
  loadingEvents: Record<string, boolean>;
  agentStatus: AgentStatusResponse | null;
  composerDraft: TaskComposerDraft | null;
  /** 当前在验收视图弹窗中查看的任务 ID */
  verificationTaskId: string | null;
  /** 当前 PR 产物弹窗请求上下文 */
  prDraftRequest: PrDraftRequest | null;

  loadAgentStatus: () => Promise<void>;
  loadTasks: () => Promise<void>;
  selectTask: (id: string | null) => Promise<void>;
  createTask: (req: CreateTaskRequest) => Promise<AgentTask>;
  createRace: (req: CreateRaceRequest) => Promise<CreateRaceResponse>;
  approveTask: (id: string, editedPlan?: string) => Promise<AgentTask>;
  rejectTaskPlan: (id: string, feedback: string) => Promise<AgentTask>;
  followUpTask: (id: string, message: string, attachVerification?: boolean) => Promise<AgentTask>;
  acceptTask: (id: string, opts?: { rejectOtherAttempts?: boolean }) => Promise<AcceptTaskResult>;
  rejectTask: (id: string) => Promise<AgentTask>;
  cancelTask: (id: string) => Promise<AgentTask>;
  cleanupTask: (id: string, force?: boolean) => Promise<AgentTask>;
  upsertTask: (task: AgentTask) => void;
  appendTaskEvent: (taskId: string, event: AgentEventBrief) => void;
  openComposer: (draft: TaskComposerDraft) => void;
  closeComposer: () => void;
  openVerificationView: (taskId: string) => void;
  closeVerificationView: () => void;
  openPrDraft: (req: PrDraftRequest) => void;
  closePrDraft: () => void;
  resetTaskState: () => void;
}

let loadTasksSeq = 0;
let resetEpoch = 0;

function normalizeTaskRecord(task: AgentTask): AgentTask {
  if (task.verification === undefined) return task;
  return {
    ...task,
    verification: normalizeVerification(task.verification),
  };
}

function readTaskVersion(task: AgentTask): number | null {
  return typeof task.version === 'number' && Number.isFinite(task.version)
    ? Math.floor(task.version)
    : null;
}

/**
 * 按后端单调递增版本号决定是否用 incoming 覆盖 existing：
 * - 双方均有合法 version 时，仅当 incoming.version > existing.version 才覆盖；
 * - 已有合法 version 时，拒绝无 version 的旧响应回退覆盖；
 * - 向后兼容纯无 version 的遗留数据。
 */
function shouldReplaceTask(existing: AgentTask, incoming: AgentTask): boolean {
  const existingVer = readTaskVersion(existing);
  const incomingVer = readTaskVersion(incoming);
  if (existingVer !== null && incomingVer !== null) {
    return incomingVer > existingVer;
  }
  if (existingVer !== null && incomingVer === null) {
    return false;
  }
  return true;
}

function sortTasksNewestFirst(list: AgentTask[]): AgentTask[] {
  return [...list].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  );
}

function readEventSeq(ev: AgentEventBrief): number | null {
  return typeof ev.seq === 'number' && Number.isFinite(ev.seq) && ev.seq >= 1
    ? Math.floor(ev.seq)
    : null;
}

/**
 * 将历史事件与实时 SSE 事件按 seq 合并、排序、去重，并在最后统一截取最近 MAX_TASK_EVENTS 条。
 */
function mergeTaskEvents(
  existingMap: Map<number, AgentEventBrief> | undefined,
  existingList: AgentEventBrief[],
  incoming: AgentEventBrief[],
  prevTruncated: boolean,
): {
  eventMap: Map<number, AgentEventBrief>;
  events: AgentEventBrief[];
  truncated: boolean;
} {
  const seqMap = new Map<number, AgentEventBrief>(existingMap ?? []);
  const unsequenced: AgentEventBrief[] = [];

  // 兼容外部直接通过 setState 写入 eventsByTaskId 但未填充 eventMapByTaskId 的情况
  for (const ev of existingList) {
    const seq = readEventSeq(ev);
    if (seq !== null) {
      if (!seqMap.has(seq)) seqMap.set(seq, ev);
    } else {
      unsequenced.push(ev);
    }
  }

  for (const ev of incoming) {
    const seq = readEventSeq(ev);
    if (seq !== null) {
      seqMap.set(seq, ev);
    } else {
      unsequenced.push(ev);
    }
  }

  const orderedSequenced = Array.from(seqMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map((entry) => entry[1]);

  const combined =
    unsequenced.length > 0 ? [...orderedSequenced, ...unsequenced] : orderedSequenced;
  const truncated = prevTruncated || combined.length > MAX_TASK_EVENTS;
  const capped =
    combined.length > MAX_TASK_EVENTS ? combined.slice(-MAX_TASK_EVENTS) : combined;

  // 同步裁剪 seqMap，避免长时间运行的任务在内存中无限膨胀
  const cappedMap = new Map<number, AgentEventBrief>();
  for (const ev of capped) {
    const seq = readEventSeq(ev);
    if (seq !== null) {
      cappedMap.set(seq, ev);
    }
  }

  return {
    eventMap: cappedMap,
    events: capped,
    truncated,
  };
}

export const useTaskStore = create<TaskState>((set, get) => ({
  tasks: [],
  selectedTaskId: null,
  eventsByTaskId: {},
  eventMapByTaskId: {},
  historyLoaded: {},
  truncatedByTaskId: {},
  loadingTasks: false,
  loadingEvents: {},
  agentStatus: null,
  composerDraft: null,
  verificationTaskId: null,
  prDraftRequest: null,

  loadAgentStatus: async () => {
    try {
      const status = await api.getAgentStatus();
      set({ agentStatus: status });
    } catch {
      // 忽略网络或未就绪错误，保持上次状态
    }
  },

  loadTasks: async () => {
    const myEpoch = resetEpoch;
    const mySeq = ++loadTasksSeq;
    const snapshotBefore = get().tasks;
    const existedBefore = new Set(snapshotBefore.map((t) => t.id));
    const versionBefore = new Map(snapshotBefore.map((t) => [t.id, readTaskVersion(t)]));

    set({ loadingTasks: true });
    try {
      const list = await api.listTasks();
      // 若请求期间发生切仓重置，或已有更新的 loadTasks 请求发出，则丢弃本次过期响应
      if (myEpoch !== resetEpoch || mySeq !== loadTasksSeq) {
        return;
      }

      set((state) => {
        const existingById = new Map(state.tasks.map((t) => [t.id, t]));
        const incomingIds = new Set<string>();
        const merged: AgentTask[] = [];

        // 1. 逐条按版本号合并服务端返回的任务（不整体覆盖），并统一归一化 verification
        for (const rawIncoming of list) {
          const incoming = normalizeTaskRecord(rawIncoming);
          incomingIds.add(incoming.id);
          const existing = existingById.get(incoming.id);
          if (!existing) {
            merged.push(incoming);
          } else {
            merged.push(shouldReplaceTask(existing, incoming) ? incoming : existing);
          }
        }

        // 2. 处理列表中不再出现的本地任务：
        //    - 请求发起后通过 SSE/createTask 新到达的任务必须保留；
        //    - 请求期间版本号继续推进的任务说明列表快照较旧，予以保留；
        //    - 其余已从服务端移除的任务可安全删除。
        for (const existing of state.tasks) {
          if (incomingIds.has(existing.id)) continue;
          if (!existedBefore.has(existing.id)) {
            merged.push(existing);
            continue;
          }
          const beforeVer = versionBefore.get(existing.id) ?? null;
          const nowVer = readTaskVersion(existing);
          if (beforeVer !== null && nowVer !== null && nowVer > beforeVer) {
            merged.push(existing);
          }
        }

        const sorted = sortTasksNewestFirst(merged);
        return {
          tasks: sorted,
          selectedTaskId:
            state.selectedTaskId && sorted.some((t) => t.id === state.selectedTaskId)
              ? state.selectedTaskId
              : sorted[0]?.id ?? null,
        };
      });
    } catch (err) {
      if (myEpoch !== resetEpoch || mySeq !== loadTasksSeq) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes('尚未选择')) {
        useUiStore.getState().setGlobalError(message);
      }
    } finally {
      if (myEpoch === resetEpoch && mySeq === loadTasksSeq) {
        set({ loadingTasks: false });
      }
    }
  },

  selectTask: async (id) => {
    set({ selectedTaskId: id });
    if (!id) return;
    // 只要尚未拉取过完整历史（无论是否已收到过 SSE 实时日志），首次打开必须拉取历史
    if (get().historyLoaded[id] || get().loadingEvents[id]) return;

    const myEpoch = resetEpoch;
    set((state) => ({
      loadingEvents: { ...state.loadingEvents, [id]: true },
    }));
    try {
      const history = await api.getTaskEvents(id);
      if (myEpoch !== resetEpoch) return;

      set((state) => {
        const merged = mergeTaskEvents(
          state.eventMapByTaskId[id],
          state.eventsByTaskId[id] ?? [],
          history,
          !!state.truncatedByTaskId[id],
        );
        return {
          eventsByTaskId: {
            ...state.eventsByTaskId,
            [id]: merged.events,
          },
          eventMapByTaskId: {
            ...state.eventMapByTaskId,
            [id]: merged.eventMap,
          },
          historyLoaded: {
            ...state.historyLoaded,
            [id]: true,
          },
          truncatedByTaskId: {
            ...state.truncatedByTaskId,
            [id]: merged.truncated,
          },
        };
      });
    } catch {
      // 拉取历史失败时不将 historyLoaded 置为 true，保留已有实时日志并允许后续重试
    } finally {
      if (myEpoch === resetEpoch) {
        set((state) => {
          const next = { ...state.loadingEvents };
          delete next[id];
          return { loadingEvents: next };
        });
      }
    }
  },

  createTask: async (req) => {
    const created = await api.createTask(req);
    get().upsertTask(created);
    set({ selectedTaskId: created.id, composerDraft: null });
    useUiStore.getState().setTaskPanelOpen(true);
    return created;
  },

  createRace: async (req) => {
    const res = await api.createRace(req);
    for (const task of res.tasks) {
      get().upsertTask(task);
    }
    set({
      selectedTaskId: res.tasks[0]?.id ?? get().selectedTaskId,
      composerDraft: null,
    });
    useUiStore.getState().setTaskPanelOpen(true);
    return res;
  },

  approveTask: async (id, editedPlan) => {
    const updated = await api.approveTask(
      id,
      editedPlan !== undefined ? { editedPlan } : {},
    );
    get().upsertTask(updated);
    return updated;
  },

  rejectTaskPlan: async (id, feedback) => {
    const updated = await api.rejectTaskPlan(id, { feedback });
    get().upsertTask(updated);
    return updated;
  },

  followUpTask: async (id, message, attachVerification) => {
    const updated = await api.followUpTask(id, {
      message,
      ...(attachVerification !== undefined ? { attachVerification } : {}),
    });
    get().upsertTask(updated);
    return updated;
  },

  acceptTask: async (id, opts) => {
    const result = await api.acceptTask(id, {
      strategy: 'squash',
      ...(opts?.rejectOtherAttempts !== undefined
        ? { rejectOtherAttempts: opts.rejectOtherAttempts }
        : {}),
    });
    get().upsertTask(result.task);
    if (opts?.rejectOtherAttempts || (result.rejectedSiblingIds?.length ?? 0) > 0) {
      void get().loadTasks();
    }
    return result;
  },

  rejectTask: async (id) => {
    const updated = await api.rejectTask(id);
    get().upsertTask(updated);
    return updated;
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

  upsertTask: (rawTask) =>
    set((state) => {
      const task = normalizeTaskRecord(rawTask);
      const existing = state.tasks.find((t) => t.id === task.id);
      if (existing && !shouldReplaceTask(existing, task)) {
        return state;
      }
      const nextList = existing
        ? state.tasks.map((t) => (t.id === task.id ? task : t))
        : [task, ...state.tasks];
      return {
        tasks: sortTasksNewestFirst(nextList),
        selectedTaskId: state.selectedTaskId ?? task.id,
      };
    }),

  appendTaskEvent: (taskId, event) =>
    set((state) => {
      const merged = mergeTaskEvents(
        state.eventMapByTaskId[taskId],
        state.eventsByTaskId[taskId] ?? [],
        [event],
        !!state.truncatedByTaskId[taskId],
      );
      return {
        eventsByTaskId: {
          ...state.eventsByTaskId,
          [taskId]: merged.events,
        },
        eventMapByTaskId: {
          ...state.eventMapByTaskId,
          [taskId]: merged.eventMap,
        },
        truncatedByTaskId: {
          ...state.truncatedByTaskId,
          [taskId]: merged.truncated,
        },
      };
    }),

  openComposer: (draft) => set({ composerDraft: draft }),
  closeComposer: () => set({ composerDraft: null }),
  openVerificationView: (taskId) => set({ verificationTaskId: taskId }),
  closeVerificationView: () => set({ verificationTaskId: null }),
  openPrDraft: (req) => set({ prDraftRequest: req }),
  closePrDraft: () => set({ prDraftRequest: null }),

  resetTaskState: () => {
    resetEpoch++;
    loadTasksSeq++;
    set({
      tasks: [],
      selectedTaskId: null,
      eventsByTaskId: {},
      eventMapByTaskId: {},
      historyLoaded: {},
      truncatedByTaskId: {},
      loadingTasks: false,
      loadingEvents: {},
      composerDraft: null,
      verificationTaskId: null,
      prDraftRequest: null,
    });
  },
}));

registerStoreBridge({
  loadTasks: () => useTaskStore.getState().loadTasks(),
  refreshAgentStatus: () => useTaskStore.getState().loadAgentStatus(),
  resetTaskState: () => useTaskStore.getState().resetTaskState(),
});
