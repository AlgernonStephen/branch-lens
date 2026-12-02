import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Brain,
  Check,
  Copy,
  FileCode2,
  Flame,
  GitCompare,
  MessageSquare,
  RefreshCw,
  Terminal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';

const LazyExecutionTraceView = React.lazy(() =>
  import('../trace/ExecutionTraceView').then((m) => ({ default: m.ExecutionTraceView })),
);
import { ApiError } from '../../api';
import {
  MAX_TASK_EVENTS,
  useCompareStore,
  useRepoStore,
  useTaskStore,
  useUiStore,
} from '../../stores';
import { normalizeVerification, type AgentEventBrief, type AgentTask } from '../../types';
import { ConfirmDialog } from '../../ui/ConfirmDialog';
import { copyTextToClipboard } from '../../ui/clipboard';
import {
  formatResumeCommand,
  getAgentMeta,
  getTaskSessionId,
  resolveAgentStatuses,
} from '../../ui/taskAgentsMeta';
import { PlanCard } from './PlanCard';
import { RaceComparisonStrip, formatRaceLabel } from './RaceComparisonStrip';
import { TaskActionBar } from './TaskActionBar';
import { VerificationSummaryCard } from './VerificationSummaryCard';
import {
  getTaskStatusMeta,
  isModelUnsupportedError,
  isTaskActive,
  isTaskTerminal,
} from './taskStatusMeta';

export const TaskStatusBadge: React.FC<{ status: string }> = ({ status }) => {
  const meta = getTaskStatusMeta(status);
  return (
    <span
      className="bl-task-badge mono shrink-0"
      data-tone={meta.tone}
      data-task-status={status}
    >
      {meta.label}
    </span>
  );
};

const EventKindIcon: React.FC<{ kind: AgentEventBrief['kind'] }> = ({ kind }) => {
  switch (kind) {
    case 'thinking':
      return <Brain size={13} className="shrink-0 mt-0.5 opacity-80" aria-label="思考" />;
    case 'command':
      return <Terminal size={13} className="shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} aria-label="命令" />;
    case 'file_change':
      return <FileCode2 size={13} className="shrink-0 mt-0.5" style={{ color: 'var(--diff-add-ink)' }} aria-label="文件改动" />;
    case 'message':
      return <MessageSquare size={13} className="shrink-0 mt-0.5" style={{ color: 'var(--ink)' }} aria-label="消息" />;
    case 'error':
      return <AlertTriangle size={13} className="shrink-0 mt-0.5" style={{ color: 'var(--redline, var(--accent))' }} aria-label="错误" />;
    default:
      return <Activity size={13} className="shrink-0 mt-0.5 opacity-70" aria-label="状态" />;
  }
};

const EVENT_KIND_LABELS: Record<AgentEventBrief['kind'], string> = {
  thinking: '思考',
  command: '命令',
  file_change: '文件改动',
  message: '消息',
  error: '错误',
  status: '状态',
};

const EMPTY_TASK_EVENTS: AgentEventBrief[] = [];

const TASK_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  hour12: false,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return TASK_TIME_FORMATTER.format(d);
}

const TaskEventRow: React.FC<{ ev: AgentEventBrief }> = React.memo(({ ev }) => (
  <div
    className="bl-event-row flex items-start gap-2 leading-relaxed"
    data-event-kind={ev.kind}
  >
    <EventKindIcon kind={ev.kind} />
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-1.5 text-[10.5px] mono" style={{ color: 'var(--faint)' }}>
        <span>{EVENT_KIND_LABELS[ev.kind] ?? ev.kind}</span>
        <span>·</span>
        <span>{formatTime(ev.ts)}</span>
      </div>
      {/* 严格使用 React 文本节点渲染，防止 Agent 输出触发 XSS */}
      <div
        className="whitespace-pre-wrap break-words mono text-[11.5px]"
        style={{
          color:
            ev.kind === 'error'
              ? 'var(--redline, var(--accent))'
              : 'var(--ink)',
        }}
      >
        {ev.text}
      </div>
    </div>
  </div>
));
TaskEventRow.displayName = 'TaskEventRow';

export const TaskPanel: React.FC = () => {
  const open = useUiStore((s) => s.taskPanelOpen);
  const setTaskPanelOpen = useUiStore((s) => s.setTaskPanelOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const pushToast = useUiStore((s) => s.pushToast);

  const config = useRepoStore((s) => s.config);
  const agentStatus = useTaskStore((s) => s.agentStatus);
  const tasks = useTaskStore((s) => s.tasks);
  const selectedTaskId = useTaskStore((s) => s.selectedTaskId);
  const loadingTasks = useTaskStore((s) => s.loadingTasks);
  const loadTasks = useTaskStore((s) => s.loadTasks);
  const selectTask = useTaskStore((s) => s.selectTask);
  const approveTask = useTaskStore((s) => s.approveTask);
  const rejectTaskPlan = useTaskStore((s) => s.rejectTaskPlan);
  const followUpTask = useTaskStore((s) => s.followUpTask);
  const acceptTask = useTaskStore((s) => s.acceptTask);
  const rejectTask = useTaskStore((s) => s.rejectTask);
  const cancelTask = useTaskStore((s) => s.cancelTask);
  const cleanupTask = useTaskStore((s) => s.cleanupTask);
  const openVerificationView = useTaskStore((s) => s.openVerificationView);
  const openPrDraft = useTaskStore((s) => s.openPrDraft);

  const enterCompare = useCompareStore((s) => s.enterCompare);

  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cleaningId, setCleaningId] = useState<string | null>(null);
  const [cleanupConflict, setCleanupConflict] = useState<{ taskId: string; reason: string } | null>(null);
  const [forceConfirmTask, setForceConfirmTask] = useState<AgentTask | null>(null);
  const [detailTab, setDetailTab] = useState<'overview' | 'trace'>('overview');
  const [copyResumeStatus, setCopyResumeStatus] = useState<{
    taskId: string;
    state: 'copied' | 'failed';
  } | null>(null);
  const eventListRef = useRef<HTMLDivElement>(null);
  const detailScrollRef = useRef<HTMLDivElement>(null);

  const selectedTask = tasks.find((t) => t.id === selectedTaskId) ?? tasks[0] ?? null;
  const activeTaskId = selectedTask?.id ?? null;
  const selectedVerification = useMemo(
    () => (selectedTask ? normalizeVerification(selectedTask.verification) : undefined),
    [selectedTask],
  );
  const selectedEvents = useTaskStore((s) =>
    activeTaskId ? s.eventsByTaskId[activeTaskId] ?? EMPTY_TASK_EVENTS : EMPTY_TASK_EVENTS,
  );
  const isTruncated = useTaskStore((s) =>
    activeTaskId ? !!s.truncatedByTaskId[activeTaskId] : false,
  );
  const maxFollowUps = config?.agent?.maxFollowUps ?? 5;
  const resolvedAgentStatuses = useMemo(
    () => resolveAgentStatuses(agentStatus, config?.agent),
    [agentStatus, config?.agent],
  );
  const selectedAgentMeta = selectedTask ? getAgentMeta(selectedTask.agent) : null;
  const selectedSessionId = selectedTask ? getTaskSessionId(selectedTask) ?? '' : '';

  const handleCopyResumeCommand = async (task: AgentTask) => {
    const sessionId = getTaskSessionId(task);
    if (!sessionId) return;
    const cmd = formatResumeCommand(task.agent, sessionId);
    const ok = await copyTextToClipboard(cmd);
    setCopyResumeStatus({ taskId: task.id, state: ok ? 'copied' : 'failed' });
  };

  const groupedList = useMemo(() => {
    const out: Array<
      | { kind: 'single'; task: AgentTask }
      | { kind: 'race'; raceId: string; tasks: AgentTask[] }
    > = [];
    const raceGroups = new Map<string, AgentTask[]>();
    for (const task of tasks) {
      if (!task.raceId) {
        out.push({ kind: 'single', task });
        continue;
      }
      let bucket = raceGroups.get(task.raceId);
      if (!bucket) {
        bucket = [];
        raceGroups.set(task.raceId, bucket);
        out.push({ kind: 'race', raceId: task.raceId, tasks: bucket });
      }
      bucket.push(task);
    }
    for (const bucket of raceGroups.values()) {
      bucket.sort((a, b) => (a.raceIndex ?? 0) - (b.raceIndex ?? 0) || a.id.localeCompare(b.id));
    }
    return out;
  }, [tasks]);

  const selectedRaceTasks = useMemo(
    () =>
      selectedTask?.raceId
        ? tasks
            .filter((t) => t.raceId === selectedTask.raceId)
            .sort((a, b) => (a.raceIndex ?? 0) - (b.raceIndex ?? 0) || a.id.localeCompare(b.id))
        : [],
    [tasks, selectedTask?.raceId],
  );

  const cleanableRaceSiblings = useMemo(
    () =>
      selectedTask?.raceId
        ? tasks.filter(
            (sibling) =>
              sibling.raceId === selectedTask.raceId &&
              sibling.id !== selectedTask.id &&
              sibling.status !== 'accepted' &&
              sibling.status !== 'rejected' &&
              sibling.status !== 'cancelled',
          )
        : [],
    [tasks, selectedTask?.raceId, selectedTask?.id],
  );

  useEffect(() => {
    if (!open || !selectedTask) return;
    const { historyLoaded, loadingEvents } = useTaskStore.getState();
    if (!historyLoaded[selectedTask.id] && !loadingEvents[selectedTask.id]) {
      void selectTask(selectedTask.id);
    }
  }, [open, selectedTask?.id, selectTask]);

  useEffect(() => {
    setActionError(null);
    setCleanupConflict(null);
    if (detailScrollRef.current) {
      detailScrollRef.current.scrollTop = 0;
    }
  }, [selectedTask?.id]);

  useEffect(() => {
    // 仅滚动事件流内部容器，绝不把外层详情区（方案卡片/疑问提示/验收摘要）挤出视口顶部；使用 rAF 避免提交期同步回流
    if (!open || detailTab !== 'overview' || selectedEvents.length === 0) return;
    const scrollToBottom = () => {
      const el = eventListRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      const rafId = requestAnimationFrame(scrollToBottom);
      return () => cancelAnimationFrame(rafId);
    }
    scrollToBottom();
  }, [open, detailTab, selectedEvents]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !forceConfirmTask &&
        !useTaskStore.getState().prDraftRequest &&
        !useTaskStore.getState().verificationTaskId
      ) {
        setTaskPanelOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, forceConfirmTask, setTaskPanelOpen]);

  if (!open) return null;

  const handleCancel = async (task: AgentTask) => {
    if (task.status === 'committing' || task.status === 'accepting' || task.status === 'rejecting') return;
    setCancellingId(task.id);
    setActionError(null);
    try {
      await cancelTask(task.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setCancellingId(null);
    }
  };

  const handleCleanup = async (task: AgentTask, force = false) => {
    setCleaningId(task.id);
    setActionError(null);
    setCleanupConflict(null);
    try {
      await cleanupTask(task.id, force);
      setForceConfirmTask(null);
      pushToast({
        tone: 'success',
        title: '残留清理完成',
        detail: `任务 #${task.id} 的残留资源已清理`,
        durationMs: 4000,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && !force) {
        setCleanupConflict({ taskId: task.id, reason: err.message });
      } else {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setCleaningId(null);
    }
  };

  const handleAccept = async (taskId: string, opts?: { rejectOtherAttempts?: boolean }) => {
    const res = await acceptTask(taskId, opts);
    const rejectedCount = res.rejectedSiblingIds?.length ?? 0;
    const siblingSummary =
      rejectedCount > 0 ? `，已同步清理同组 ${rejectedCount} 个候选方案` : '';
    const hasWarnings = Boolean(res.warnings && res.warnings.length > 0);
    pushToast({
      tone: hasWarnings ? 'warning' : 'success',
      title: `已采纳并合入 ${res.sourceRef}`,
      detail: hasWarnings
        ? `提交 ${res.commitSha.slice(0, 7)} 已生效${siblingSummary}，但清理存在告警：${res.warnings!.join('；')}`
        : `源分支已前移一个 squash 提交（${res.commitSha.slice(0, 7)}）${siblingSummary}。`,
      durationMs: 6500,
    });
    return res;
  };

  const handleReject = async (taskId: string) => {
    const updated = await rejectTask(taskId);
    if (updated.cleanupError) {
      pushToast({
        tone: 'warning',
        title: `已拒绝，但清理残留失败：${updated.cleanupError}`,
        detail: '请在任务面板中点击“重试清理”按钮，重新删除残留任务分支或临时工作区。',
        durationMs: 7000,
      });
    } else {
      pushToast({
        tone: 'info',
        title: '已拒绝任务',
        detail: `任务 #${taskId} 对应的任务分支与临时工作区已清理。`,
        durationMs: 4000,
      });
    }
    return updated;
  };

  const hasResidualWorktree = (task: AgentTask) =>
    !!task.cleanupError || (isTaskTerminal(task.status) && !!task.worktreePath);

  const isAcceptedOrRejectedCleanup = (task: AgentTask) =>
    (task.status === 'accepted' || task.status === 'rejected') && !!task.cleanupError;

  return (
    <>
      <aside
        role="complementary"
        aria-label="Agent 任务面板"
        data-trace-expanded={detailTab === 'trace' && selectedTask ? 'true' : 'false'}
        className="bl-task-drawer fixed right-0 bottom-0 z-40 w-[480px] max-w-[94vw] flex flex-col"
      >
        {/* 顶栏 */}
        <div
          className="h-13 px-5 flex items-center justify-between gap-3 shrink-0"
          style={{ borderBottom: '1px solid var(--hair)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-semibold">Agent 任务</span>
            <span className="bl-count-badge">{tasks.length}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadTasks()}
              disabled={loadingTasks}
              aria-label="刷新任务列表"
              className="opacity-70 hover:opacity-100 p-1"
              title="刷新任务列表"
            >
              <RefreshCw size={14} className={loadingTasks ? 'animate-spin' : ''} />
            </button>
            <button
              type="button"
              onClick={() => setTaskPanelOpen(false)}
              aria-label="关闭任务面板"
              className="opacity-70 hover:opacity-100 p-1"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* 上半区：任务列表（按 raceId 聚合赛马组） */}
        <div
          className="max-h-[26%] overflow-y-auto px-3 py-1.5 space-y-1.5 shrink-0"
          style={{ borderBottom: '1px solid var(--hair)' }}
        >
          {groupedList.length === 0 ? (
            <div className="py-6 text-center text-xs" style={{ color: 'var(--faint)' }}>
              暂无 Agent 任务。在「AI 批注」或「点选元素」中选中目标后，即可派发给已安装的编程助手 CLI。
            </div>
          ) : (
            groupedList.map((entry) => {
              if (entry.kind === 'single') {
                const { task } = entry;
                const selected = selectedTask?.id === task.id;
                const taskAgentMeta = getAgentMeta(task.agent);
                return (
                  <button
                    key={task.id}
                    type="button"
                    onClick={() => void selectTask(task.id)}
                    className="bl-task-card w-full text-left px-2.5 py-2 space-y-1"
                    data-selected={selected ? 'true' : undefined}
                    data-task-agent={taskAgentMeta.id}
                  >
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <span className="text-xs font-medium truncate">{task.title}</span>
                      <TaskStatusBadge status={task.status} />
                    </div>
                    <div
                      className="flex items-center justify-between gap-2 text-[11px] mono"
                      style={{ color: 'var(--faint)' }}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="bl-agent-pill-badge mono shrink-0"
                          title={`执行 Agent：${taskAgentMeta.label}`}
                        >
                          <span
                            className="bl-agent-dot"
                            style={{ background: taskAgentMeta.colorToken }}
                          />
                          <span>{taskAgentMeta.shortLabel}</span>
                        </span>
                        <span className="truncate">
                          {task.sourceRef}
                          {task.taskBranch ? ` → ${task.taskBranch}` : ''}
                        </span>
                      </div>
                      <span className="shrink-0">{formatTime(task.createdAt)}</span>
                    </div>
                  </button>
                );
              }

              const groupSelected = selectedTask?.raceId === entry.raceId;
              const leadTask = entry.tasks[0];
              const groupTitle = leadTask.title.replace(/\s*[·-]\s*方案\s*[A-Z0-9]+$/i, '').trim() || leadTask.title;
              const groupMultiAgents =
                new Set(entry.tasks.map((t) => getAgentMeta(t.agent).id)).size > 1;

              return (
                <div
                  key={entry.raceId}
                  data-race-group={entry.raceId}
                  data-selected={groupSelected ? 'true' : undefined}
                  className="bl-task-card px-2.5 py-2 space-y-1.5"
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (!groupSelected) void selectTask(leadTask.id);
                    }}
                    className="w-full text-left flex items-center justify-between gap-2 min-w-0"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Flame size={12} style={{ color: 'var(--accent)' }} className="shrink-0" />
                      <span className="text-xs font-medium truncate">{groupTitle}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className="mono text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
                        style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                      >
                        {entry.tasks.length} 路赛马
                      </span>
                      <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
                        {formatTime(leadTask.createdAt)}
                      </span>
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    {entry.tasks.map((attempt, idx) => {
                      const chipSelected = selectedTask?.id === attempt.id;
                      const chipAgentMeta = getAgentMeta(attempt.agent);
                      return (
                        <button
                          key={attempt.id}
                          type="button"
                          data-race-chip={attempt.id}
                          data-race-chip-agent={chipAgentMeta.id}
                          data-active={chipSelected ? 'true' : undefined}
                          onClick={() => void selectTask(attempt.id)}
                          title={`${formatRaceLabel(attempt, idx)} · ${chipAgentMeta.label}`}
                          className="bl-race-chip inline-flex items-center gap-1"
                        >
                          <span
                            className="bl-agent-dot"
                            style={{ background: chipAgentMeta.colorToken }}
                          />
                          <span className="text-[11px] font-medium">
                            {formatRaceLabel(attempt, idx)}
                          </span>
                          {groupMultiAgents && (
                            <span
                              className="mono text-[10px]"
                              style={{ color: 'var(--muted)' }}
                            >
                              {chipAgentMeta.shortLabel}
                            </span>
                          )}
                          <TaskStatusBadge status={attempt.status} />
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* 下半区：两档切换（概览与事件 | 执行轨迹） */}
        {selectedTask ? (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div
              className="px-4 py-1.5 flex items-center justify-between gap-2 shrink-0"
              style={{ borderBottom: '1px solid var(--hair)', background: 'var(--surface)' }}
            >
              <div className="bl-task-subtabs" role="tablist" aria-label="任务详情视图">
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailTab === 'overview'}
                  data-testid="task-view-overview-tab"
                  data-active={detailTab === 'overview' ? 'true' : 'false'}
                  onClick={() => setDetailTab('overview')}
                  className="bl-task-subtab"
                >
                  概览与事件
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailTab === 'trace'}
                  data-testid="task-view-trace-tab"
                  data-active={detailTab === 'trace' ? 'true' : 'false'}
                  onClick={() => setDetailTab('trace')}
                  className="bl-task-subtab"
                >
                  执行轨迹
                </button>
              </div>
              <span className="mono text-[10.5px] truncate" style={{ color: 'var(--faint)' }}>
                #{selectedTask.id}
              </span>
            </div>

            {detailTab === 'trace' ? (
              <Suspense
                fallback={
                  <div className="flex-1 flex flex-col items-center justify-center gap-2.5 p-6">
                    <div className="bl-spinner" />
                    <span className="text-xs" style={{ color: 'var(--muted)' }}>
                      正在加载任务执行轨迹…
                    </span>
                  </div>
                }
              >
                <LazyExecutionTraceView mode="task" taskId={selectedTask.id} compact />
              </Suspense>
            ) : (
            <div ref={detailScrollRef} className="flex-1 min-h-0 overflow-y-auto flex flex-col">
              <div className="px-4 py-2.5 space-y-2.5 text-xs">
              {/* 多方案赛马同组对比条 */}
              {selectedTask.raceId && selectedRaceTasks.length > 0 && (
                <RaceComparisonStrip
                  attempts={selectedRaceTasks}
                  selectedTaskId={selectedTask.id}
                  onSelectTask={(id) => void selectTask(id)}
                  onCompareAttempts={(branchA, branchB) => {
                    void enterCompare(branchA, branchB);
                  }}
                />
              )}

              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="font-semibold text-[13px] break-words">{selectedTask.title}</div>
                  <div className="mono text-[11px] flex items-center gap-1.5 flex-wrap" style={{ color: 'var(--muted)' }}>
                    {selectedAgentMeta && (
                      <span
                        className="bl-agent-pill-badge mono"
                        data-testid="task-detail-agent-badge"
                        data-task-agent={selectedAgentMeta.id}
                        title={`执行 Agent：${selectedAgentMeta.label}`}
                      >
                        <span
                          className="bl-agent-dot"
                          style={{ background: selectedAgentMeta.colorToken }}
                        />
                        <span>{selectedAgentMeta.label}</span>
                      </span>
                    )}
                    <span>
                      #{selectedTask.id} · {selectedTask.sourceRef}
                      {selectedTask.taskBranch ? ` → ${selectedTask.taskBranch}` : ''}
                    </span>
                    {(() => {
                      const effectiveModel =
                        selectedTask.modelOverride ||
                        (selectedAgentMeta ? resolvedAgentStatuses[selectedAgentMeta.id]?.model : undefined);
                      const tags = [effectiveModel, selectedTask.reasoningEffortOverride].filter(Boolean);
                      if (tags.length === 0) return null;
                      return (
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px]"
                          style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
                          data-testid="task-detail-model-tag"
                        >
                          {tags.join(' · ')}
                        </span>
                      );
                    })()}
                  </div>
                </div>
                <TaskStatusBadge status={selectedTask.status} />
              </div>

              {(selectedTask.sessionMode === 'fork' ||
                selectedTask.sessionMode === 'resume' ||
                Boolean(selectedSessionId)) && (
                <div
                  data-task-session-binding="true"
                  className="px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-[11px]"
                  style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
                >
                  <div className="min-w-0 truncate" style={{ color: 'var(--muted)' }}>
                    {(() => {
                      const sessionDisplay =
                        selectedTask.baseSessionTitle?.trim() ||
                        selectedTask.baseSessionId?.trim().slice(0, 8) ||
                        selectedSessionId.slice(0, 8) ||
                        '';
                      if (
                        selectedTask.sessionMode === 'fork' &&
                        selectedTask.usedSessionMode !== 'new'
                      ) {
                        return (
                          <>
                            <span className="font-semibold" style={{ color: 'var(--accent)' }}>
                              分叉继承
                            </span>
                            {sessionDisplay && <span>：{sessionDisplay}</span>}
                          </>
                        );
                      }
                      if (
                        selectedTask.sessionMode === 'resume' &&
                        selectedTask.usedSessionMode !== 'new'
                      ) {
                        return (
                          <>
                            <span className="font-semibold" style={{ color: 'var(--accent)' }}>
                              直接续接
                            </span>
                            {sessionDisplay && <span>：{sessionDisplay}</span>}
                          </>
                        );
                      }
                      if (
                        (selectedTask.sessionMode === 'fork' ||
                          selectedTask.sessionMode === 'resume') &&
                        selectedTask.usedSessionMode === 'new'
                      ) {
                        return <span style={{ color: '#d97706' }}>关联已降级为独立会话</span>;
                      }
                      const shortId = selectedSessionId.slice(0, 8);
                      const agentLabel = selectedAgentMeta?.shortLabel ?? 'Agent';
                      return (
                        <span className="mono">
                          {shortId ? `${agentLabel} 会话：${shortId}` : `${agentLabel} 会话`}
                        </span>
                      );
                    })()}
                  </div>

                  {selectedSessionId && selectedAgentMeta && (
                    <button
                      type="button"
                      data-testid="task-copy-resume-btn"
                      onClick={() => void handleCopyResumeCommand(selectedTask)}
                      className="inline-flex items-center gap-1 shrink-0 mono text-[10.5px] hover:underline underline-offset-4"
                      style={{
                        color:
                          copyResumeStatus?.taskId === selectedTask.id &&
                          copyResumeStatus.state === 'failed'
                            ? '#d97706'
                            : 'var(--accent)',
                      }}
                      title={`复制并在终端续接：${formatResumeCommand(selectedTask.agent, selectedSessionId)}`}
                    >
                      {copyResumeStatus?.taskId === selectedTask.id &&
                      copyResumeStatus.state === 'copied' ? (
                        <>
                          <Check size={11} />
                          <span>已复制</span>
                        </>
                      ) : copyResumeStatus?.taskId === selectedTask.id &&
                        copyResumeStatus.state === 'failed' ? (
                        <span>复制失败</span>
                      ) : (
                        <>
                          <Copy size={11} />
                          <span>复制 {selectedAgentMeta.resumeCommandPrefix}</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              )}

              {selectedTask.resultSummary && (
                <p className="leading-relaxed break-words" style={{ color: 'var(--muted)' }}>
                  {selectedTask.resultSummary}
                </p>
              )}

              {/* 方案确认卡片（Markdown 消毒 + 结构化步骤/文件/风险/疑问 + 仅 awaiting 可点三按钮） */}
              <PlanCard
                task={selectedTask}
                onApprove={async (id, editedPlan) => {
                  await approveTask(id, editedPlan);
                }}
                onRejectPlan={async (id, feedback) => {
                  await rejectTaskPlan(id, feedback);
                }}
              />

              {/* 自动视觉验收卡片（复用 AiAnnotator 完整验收视图入口） */}
              {selectedVerification && (
                <VerificationSummaryCard
                  task={selectedTask}
                  onOpenFullView={openVerificationView}
                />
              )}

              {selectedTask.error && (
                <div
                  className="p-2.5 rounded-lg space-y-1.5"
                  style={{
                    background: 'var(--redline-soft, var(--accent-soft))',
                    color: 'var(--redline, var(--accent))',
                  }}
                >
                  <div className="break-words">{selectedTask.error}</div>
                  {isModelUnsupportedError(selectedTask.error) && (
                    <button
                      type="button"
                      onClick={() => setSettingsOpen(true, 'agent')}
                      className="underline underline-offset-4 font-medium"
                    >
                      前往设置调整 Agent 模型 →
                    </button>
                  )}
                </div>
              )}

              {/* 残留 worktree / cleanupError 提示与清理入口 */}
              {hasResidualWorktree(selectedTask) && (
                <div
                  className="p-2.5 rounded-lg space-y-2"
                  style={{
                    background: 'var(--surface)',
                    border: '1px solid var(--hair-strong)',
                  }}
                >
                  <div className="flex items-start gap-1.5" style={{ color: '#d97706' }}>
                    <AlertTriangle size={13} className="shrink-0 mt-0.5" />
                    <span className="break-words">
                      {selectedTask.cleanupError ||
                        `存在残留临时工作区：${selectedTask.worktreePath}`}
                    </span>
                  </div>

                  {cleanupConflict && cleanupConflict.taskId === selectedTask.id && (
                    <div
                      className="text-[11px] break-words"
                      style={{ color: 'var(--redline, var(--accent))' }}
                    >
                      {cleanupConflict.reason}
                    </div>
                  )}

                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      disabled={cleaningId === selectedTask.id}
                      onClick={() => void handleCleanup(selectedTask, false)}
                      className="sheet-btn"
                      style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
                    >
                      <Trash2 size={12} />
                      <span>
                        {cleaningId === selectedTask.id
                          ? '清理中…'
                          : isAcceptedOrRejectedCleanup(selectedTask)
                            ? '重试清理'
                            : '清理残留'}
                      </span>
                    </button>

                    {cleanupConflict && cleanupConflict.taskId === selectedTask.id && (
                      <button
                        type="button"
                        disabled={cleaningId === selectedTask.id}
                        onClick={() => setForceConfirmTask(selectedTask)}
                        className="sheet-btn sheet-btn-accent"
                        style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
                      >
                        强制清理…
                      </button>
                    )}
                  </div>
                </div>
              )}

              {actionError && (
                <div
                  role="alert"
                  className="p-2 rounded-lg text-[11.5px]"
                  style={{
                    background: 'var(--redline-soft, var(--accent-soft))',
                    color: 'var(--redline, var(--accent))',
                  }}
                >
                  {actionError}
                </div>
              )}

              {/* 结果操作栏：采纳(squash) / 拒绝 / 追问 / 409 冲突展示 */}
              <TaskActionBar
                task={selectedTask}
                maxFollowUps={maxFollowUps}
                cleanableRaceSiblingCount={cleanableRaceSiblings.length}
                onAccept={handleAccept}
                onReject={handleReject}
                onFollowUp={followUpTask}
                onOpenPrDraft={(t) => openPrDraft({ taskId: t.id })}
                onRetryCleanup={(t) => handleCleanup(t, false)}
                cleaning={cleaningId === selectedTask.id}
              />

              {/* 快捷操作按钮区（取消 / 实时对比） */}
              {(isTaskActive(selectedTask.status) ||
                (selectedTask.taskBranch && selectedTask.status === 'done')) && (
                <div className="flex items-center gap-2 flex-wrap">
                  {isTaskActive(selectedTask.status) && (
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        disabled={
                          selectedTask.status === 'committing' ||
                          selectedTask.status === 'accepting' ||
                          selectedTask.status === 'rejecting' ||
                          cancellingId === selectedTask.id
                        }
                        onClick={() => void handleCancel(selectedTask)}
                        title={
                          selectedTask.status === 'committing'
                            ? '任务正在提交结果，无法取消'
                            : selectedTask.status === 'accepting'
                              ? '任务正在采纳合入，无法取消'
                              : selectedTask.status === 'rejecting'
                                ? '任务正在拒绝清理，无法取消'
                                : '取消当前任务'
                        }
                        className="sheet-btn sheet-btn-accent disabled:opacity-40"
                        style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
                      >
                        <XCircle size={12} />
                        <span>
                          {cancellingId === selectedTask.id ? '取消中…' : '取消任务'}
                        </span>
                      </button>
                      {selectedTask.status === 'committing' && (
                        <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
                          任务正在提交结果，无法取消
                        </span>
                      )}
                      {selectedTask.status === 'accepting' && (
                        <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
                          任务正在采纳合入，无法取消
                        </span>
                      )}
                      {selectedTask.status === 'rejecting' && (
                        <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
                          任务正在拒绝清理，无法取消
                        </span>
                      )}
                    </div>
                  )}

                  {selectedTask.taskBranch && selectedTask.status === 'done' && (
                    <button
                      type="button"
                      onClick={() => {
                        void enterCompare(selectedTask.sourceRef, selectedTask.taskBranch);
                      }}
                      className="sheet-btn"
                      style={{ height: 28, padding: '0 12px', fontSize: 11.5 }}
                    >
                      <GitCompare size={12} />
                      <span>和源分支对比</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* 实时事件流（纯文本渲染，禁止 dangerouslySetInnerHTML，最多保留 500 条） */}
            <div
              className="flex flex-col shrink-0"
              style={{ borderTop: '1px solid var(--hair)' }}
            >
              <div
                className="px-4 py-1.5 flex items-center justify-between text-[11px] shrink-0"
                style={{ background: 'var(--surface)', borderBottom: '1px solid var(--hair)' }}
              >
                <span className="caps">实时事件流</span>
                <span className="mono" style={{ color: 'var(--faint)' }}>
                  {isTruncated
                    ? `仅保留最近 ${MAX_TASK_EVENTS} 条`
                    : `${selectedEvents.length} 条`}
                </span>
              </div>

              <div ref={eventListRef} className="max-h-[260px] overflow-y-auto px-4 py-2.5 space-y-2 text-xs">
                {selectedEvents.length === 0 ? (
                  <div className="py-6 text-center" style={{ color: 'var(--faint)' }}>
                    暂无事件日志
                  </div>
                ) : (
                  selectedEvents.map((ev, idx) => (
                    <TaskEventRow
                      key={ev.seq !== undefined ? `seq-${ev.seq}` : `${ev.ts}-${idx}`}
                      ev={ev}
                    />
                  ))
                )}
              </div>
            </div>
          </div>
            )}
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center p-6 text-xs" style={{ color: 'var(--faint)' }}>
            选择上方任务以查看方案、验收视图、结果操作与实时事件流
          </div>
        )}
      </aside>

      {/* 强制清理 worktree 二次确认弹窗 */}
      <ConfirmDialog
        open={!!forceConfirmTask}
        title="确认强制清理残留工作区"
        description={
          forceConfirmTask
            ? `后端无法确认任务 #${forceConfirmTask.id} 的 ${getAgentMeta(forceConfirmTask.agent).label} 进程是否已完全退出。请确认本机已无对应任务进程运行后，再继续强制删除临时 worktree：${forceConfirmTask.worktreePath}`
            : undefined
        }
        warnings={[
          '强制清理将跳过进程存活探测，直接删除临时 worktree 目录。',
          '若进程仍在写入该目录，可能导致残留锁文件或写入中断。',
        ]}
        confirmLabel="我已确认退出，强制清理"
        danger
        loading={!!forceConfirmTask && cleaningId === forceConfirmTask.id}
        onClose={() => setForceConfirmTask(null)}
        onConfirm={() => {
          if (forceConfirmTask) {
            return handleCleanup(forceConfirmTask, true);
          }
        }}
      />
    </>
  );
};
