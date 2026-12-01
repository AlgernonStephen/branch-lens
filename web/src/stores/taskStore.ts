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
  type VisualDiffReportRequest,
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

export interface VisualDiffReportModalRequest extends VisualDiffReportRequest {
  source?: 'compare' | 'annotate';
  regionCount?: number;
  regionAiReadyCount?: number;
  isPureCode?: boolean;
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
  /** 当前差异可视化 HTML 导出弹窗请求上下文 */
  visualReportRequest: VisualDiffReportModalRequest | null;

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
  appendTaskEventsBatch: (eventsByTask: Record<string, AgentEventBrief[]>) => void;
  openComposer: (draft: TaskComposerDraft) => void;
  closeComposer: () => void;
  openVerificationView: (taskId: string) => void;
  closeVerificationView: () => void;
  openPrDraft: (req: PrDraftRequest) => void;
  closePrDraft: () => void;
  openVisualReport: (req: VisualDiffReportModalRequest) => void;
  closeVisualReport: () => void;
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

function sortUnsequencedIfNeeded(list: AgentEventBrief[]): AgentEventBrief[] {
  if (list.length <= 1) return list;
  let outOfOrder = false;
  for (let i = 1; i < list.length; i++) {
    const prevTs = list[i - 1].ts;
    const curTs = list[i].ts;
    if (prevTs && curTs && curTs < prevTs) {
      outOfOrder = true;
      break;
    }
  }
  if (!outOfOrder) return list;
  return [...list].sort((a, b) => (a.ts || '').localeCompare(b.ts || ''));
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

  const orderedUnsequenced = sortUnsequencedIfNeeded(unsequenced);
  const combined =
    orderedUnsequenced.length > 0
      ? [...orderedSequenced, ...orderedUnsequenced]
      : orderedSequenced;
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

/**
 * O(1)/O(K) 快速尾部追加路径：
 * 仅当新事件顺序严格追加在尾部（带 seq 时严格递增且无重复、无 seq 时时间戳不早于尾条）时生效，
 * 避免高频 SSE 日志下每次克隆整张 500 条 Map 并全量 O(N log N) 排序；乱序或需去重时自动回退 mergeTaskEvents。
 */
function appendTaskEventsFast(
  existingMap: Map<number, AgentEventBrief> | undefined,
  existingList: AgentEventBrief[],
  incoming: AgentEventBrief[],
  prevTruncated: boolean,
): {
  eventMap: Map<number, AgentEventBrief>;
  events: AgentEventBrief[];
  truncated: boolean;
  reusedMap: boolean;
} {
  if (incoming.length === 0) {
    return {
      eventMap: existingMap ?? new Map<number, AgentEventBrief>(),
      events: existingList,
      truncated: prevTruncated,
      reusedMap: existingMap !== undefined,
    };
  }

  // 若外部直接 setState 填充了非空 eventsByTaskId 但未初始化 eventMap，回退一次 merge 以建立索引
  if (existingList.length > 0 && !existingMap) {
    const merged = mergeTaskEvents(existingMap, existingList, incoming, prevTruncated);
    return { ...merged, reusedMap: false };
  }

  const lastExisting = existingList.length > 0 ? existingList[existingList.length - 1] : undefined;
  let tailSeq = lastExisting ? readEventSeq(lastExisting) : null;
  let tailTs = lastExisting?.ts ?? '';
  let hasUnsequencedTail = existingList.length > 0 && tailSeq === null;

  let canFastAppend = true;
  for (let i = 0; i < incoming.length; i++) {
    const ev = incoming[i];
    const seq = readEventSeq(ev);
    if (seq !== null) {
      if (hasUnsequencedTail || (tailSeq !== null && seq <= tailSeq) || existingMap?.has(seq)) {
        canFastAppend = false;
        break;
      }
      tailSeq = seq;
      if (ev.ts) tailTs = ev.ts;
    } else {
      if (hasUnsequencedTail && tailTs && ev.ts && ev.ts < tailTs) {
        canFastAppend = false;
        break;
      }
      hasUnsequencedTail = true;
      if (ev.ts) tailTs = ev.ts;
    }
  }

  if (!canFastAppend) {
    const merged = mergeTaskEvents(existingMap, existingList, incoming, prevTruncated);
    return { ...merged, reusedMap: false };
  }

  const map = existingMap ?? new Map<number, AgentEventBrief>();
  const reusedMap = existingMap !== undefined;
  const total = existingList.length + incoming.length;
  const overflow = total > MAX_TASK_EVENTS ? total - MAX_TASK_EVENTS : 0;
  const truncated = prevTruncated || overflow > 0;

  let nextEvents: AgentEventBrief[];
  if (overflow === 0) {
    nextEvents = existingList.length === 0 ? [...incoming] : [...existingList, ...incoming];
    for (let i = 0; i < incoming.length; i++) {
      const seq = readEventSeq(incoming[i]);
      if (seq !== null) map.set(seq, incoming[i]);
    }
  } else if (overflow >= existingList.length) {
    map.clear();
    nextEvents = incoming.slice(-MAX_TASK_EVENTS);
    for (let i = 0; i < nextEvents.length; i++) {
      const seq = readEventSeq(nextEvents[i]);
      if (seq !== null) map.set(seq, nextEvents[i]);
    }
  } else {
    for (let i = 0; i < overflow; i++) {
      const evictedSeq = readEventSeq(existingList[i]);
      if (evictedSeq !== null) map.delete(evictedSeq);
    }
    nextEvents = [...existingList.slice(overflow), ...incoming];
    for (let i = 0; i < incoming.length; i++) {
      const seq = readEventSeq(incoming[i]);
      if (seq !== null) map.set(seq, incoming[i]);
    }
  }

  return {
    eventMap: map,
    events: nextEvents,
    truncated,
    reusedMap,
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
  visualReportRequest: null,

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
      const prevTruncated = !!state.truncatedByTaskId[taskId];
      const res = appendTaskEventsFast(
        state.eventMapByTaskId[taskId],
        state.eventsByTaskId[taskId] ?? [],
        [event],
        prevTruncated,
      );
      return {
        eventsByTaskId: {
          ...state.eventsByTaskId,
          [taskId]: res.events,
        },
        ...(res.reusedMap
          ? {}
          : {
              eventMapByTaskId: {
                ...state.eventMapByTaskId,
                [taskId]: res.eventMap,
              },
            }),
        ...(res.truncated === prevTruncated
          ? {}
          : {
              truncatedByTaskId: {
                ...state.truncatedByTaskId,
                [taskId]: res.truncated,
              },
            }),
      };
    }),

  appendTaskEventsBatch: (eventsByTask) =>
    set((state) => {
      let nextEventsByTaskId: Record<string, AgentEventBrief[]> | null = null;
      let nextEventMapByTaskId: Record<string, Map<number, AgentEventBrief>> | null = null;
      let nextTruncatedByTaskId: Record<string, boolean> | null = null;

      for (const [taskId, batch] of Object.entries(eventsByTask)) {
        if (!batch || batch.length === 0) continue;
        const existingMap = nextEventMapByTaskId
          ? nextEventMapByTaskId[taskId]
          : state.eventMapByTaskId[taskId];
        const existingList =
          (nextEventsByTaskId ? nextEventsByTaskId[taskId] : state.eventsByTaskId[taskId]) ?? [];
        const prevTruncated = Boolean(
          nextTruncatedByTaskId ? nextTruncatedByTaskId[taskId] : state.truncatedByTaskId[taskId],
        );
        const res = appendTaskEventsFast(existingMap, existingList, batch, prevTruncated);
        if (!nextEventsByTaskId) {
          nextEventsByTaskId = { ...state.eventsByTaskId };
        }
        nextEventsByTaskId[taskId] = res.events;
        if (!res.reusedMap) {
          if (!nextEventMapByTaskId) {
            nextEventMapByTaskId = { ...state.eventMapByTaskId };
          }
          nextEventMapByTaskId[taskId] = res.eventMap;
        }
        if (res.truncated !== prevTruncated) {
          if (!nextTruncatedByTaskId) {
            nextTruncatedByTaskId = { ...state.truncatedByTaskId };
          }
          nextTruncatedByTaskId[taskId] = res.truncated;
        }
      }

      if (!nextEventsByTaskId) return state;
      return {
        eventsByTaskId: nextEventsByTaskId,
        ...(nextEventMapByTaskId ? { eventMapByTaskId: nextEventMapByTaskId } : {}),
        ...(nextTruncatedByTaskId ? { truncatedByTaskId: nextTruncatedByTaskId } : {}),
      };
    }),

  openComposer: (draft) => set({ composerDraft: draft }),
  closeComposer: () => set({ composerDraft: null }),
  openVerificationView: (taskId) => set({ verificationTaskId: taskId }),
  closeVerificationView: () => set({ verificationTaskId: null }),
  openPrDraft: (req) => set({ prDraftRequest: req }),
  closePrDraft: () => set({ prDraftRequest: null }),
  openVisualReport: (req) => set({ visualReportRequest: req }),
  closeVisualReport: () => set({ visualReportRequest: null }),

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
      visualReportRequest: null,
    });
  },
}));

registerStoreBridge({
  loadTasks: () => useTaskStore.getState().loadTasks(),
  refreshAgentStatus: () => useTaskStore.getState().loadAgentStatus(),
  resetTaskState: () => useTaskStore.getState().resetTaskState(),
});
