import React from 'react';
import { ArrowRight, Clock } from 'lucide-react';
import type { AgentTask, TaskStatus, TaskTimelineEntry } from '../../types';
import { getAgentMeta } from '../../ui/taskAgentsMeta';
import { getTaskStatusMeta } from '../tasks/taskStatusMeta';

export interface BranchTaskTimelineProps {
  tasks: AgentTask[];
  onOpenTask?: (taskId: string) => void;
}

type StageState = 'done' | 'active' | 'pending' | 'skipped' | 'danger';

interface TimelineStage {
  key: 'create' | 'plan' | 'execute' | 'verify' | 'outcome';
  label: string;
  state: StageState;
  ts?: string;
}

function formatShortTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function resolveEntries(task: AgentTask): TaskTimelineEntry[] {
  if (Array.isArray(task.timeline) && task.timeline.length > 0) {
    return task.timeline;
  }
  const fallback: TaskTimelineEntry[] = [{ ts: task.createdAt, status: 'draft', message: '任务已创建' }];
  if (task.status !== 'draft') {
    fallback.push({ ts: task.updatedAt, status: task.status });
  }
  return fallback;
}

function findLastStatusTs(entries: TaskTimelineEntry[], statuses: TaskStatus[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (statuses.includes(entries[i].status)) {
      return entries[i].ts;
    }
  }
  return undefined;
}

/**
 * 将后端 task.timeline 状态历史映射为五段式主干里程碑：
 * 创建 → 方案 → 执行 → 验收 → 采纳/拒绝
 */
export function buildTaskStages(task: AgentTask): TimelineStage[] {
  const entries = resolveEntries(task);
  const seen = new Set<TaskStatus>(entries.map((e) => e.status));
  const cur = task.status;

  // 1. 创建
  const createTs = findLastStatusTs(entries, ['draft']) || task.createdAt;

  // 2. 方案
  const hasPlanStage = task.mode === 'plan-first' || seen.has('planning') || seen.has('awaiting');
  const planTs = findLastStatusTs(entries, ['awaiting', 'planning']);
  const planState: StageState = !hasPlanStage
    ? 'skipped'
    : cur === 'planning' || cur === 'awaiting'
      ? 'active'
      : seen.has('running') ||
          seen.has('committing') ||
          seen.has('verifying') ||
          seen.has('done') ||
          seen.has('accepting') ||
          seen.has('accepted') ||
          seen.has('rejecting') ||
          seen.has('rejected')
        ? 'done'
        : cur === 'failed'
          ? 'danger'
          : 'pending';

  // 3. 执行
  const execTs = findLastStatusTs(entries, ['committing', 'running']);
  const execState: StageState =
    cur === 'running' || cur === 'committing'
      ? 'active'
      : seen.has('verifying') ||
          seen.has('done') ||
          seen.has('accepting') ||
          seen.has('accepted') ||
          seen.has('rejecting') ||
          seen.has('rejected')
        ? 'done'
        : seen.has('running') && (cur === 'failed' || cur === 'cancelled' || cur === 'interrupted')
          ? 'danger'
          : 'pending';

  // 4. 验收
  const verifyTs =
    findLastStatusTs(entries, ['verifying']) ||
    (task.verification && 'verifiedAt' in task.verification
      ? (task.verification as { verifiedAt?: string }).verifiedAt
      : undefined);
  const verifyState: StageState =
    cur === 'verifying'
      ? 'active'
      : seen.has('done') ||
          seen.has('accepting') ||
          seen.has('accepted') ||
          seen.has('rejecting') ||
          seen.has('rejected')
        ? seen.has('verifying') || !!task.verification
          ? 'done'
          : 'skipped'
        : 'pending';

  // 5. 采纳 / 拒绝
  let outcomeLabel = '采纳/拒绝';
  let outcomeState: StageState = 'pending';
  let outcomeTs: string | undefined;

  if (cur === 'accepted') {
    outcomeLabel = '已采纳';
    outcomeState = 'done';
    outcomeTs = findLastStatusTs(entries, ['accepted']);
  } else if (cur === 'accepting') {
    outcomeLabel = '采纳中';
    outcomeState = 'active';
    outcomeTs = findLastStatusTs(entries, ['accepting']);
  } else if (cur === 'rejected') {
    outcomeLabel = '已拒绝';
    outcomeState = 'done';
    outcomeTs = findLastStatusTs(entries, ['rejected']);
  } else if (cur === 'rejecting') {
    outcomeLabel = '拒绝中';
    outcomeState = 'active';
    outcomeTs = findLastStatusTs(entries, ['rejecting']);
  } else if (cur === 'failed') {
    outcomeLabel = '失败';
    outcomeState = 'danger';
    outcomeTs = findLastStatusTs(entries, ['failed']);
  } else if (cur === 'cancelled') {
    outcomeLabel = '已取消';
    outcomeState = 'skipped';
    outcomeTs = findLastStatusTs(entries, ['cancelled']);
  } else if (cur === 'interrupted') {
    outcomeLabel = '已中断';
    outcomeState = 'danger';
    outcomeTs = findLastStatusTs(entries, ['interrupted']);
  } else if (cur === 'done') {
    outcomeLabel = '待采纳/拒绝';
    outcomeState = 'active';
    outcomeTs = findLastStatusTs(entries, ['done']);
  }

  return [
    { key: 'create', label: '创建', state: 'done', ts: createTs },
    { key: 'plan', label: '方案', state: planState, ts: planTs },
    { key: 'execute', label: '执行', state: execState, ts: execTs },
    { key: 'verify', label: '验收', state: verifyState, ts: verifyTs },
    { key: 'outcome', label: outcomeLabel, state: outcomeState, ts: outcomeTs },
  ];
}

export const BranchTaskTimeline: React.FC<BranchTaskTimelineProps> = ({ tasks, onOpenTask }) => {
  if (tasks.length === 0) return null;

  return (
    <div
      data-branch-task-timeline="true"
      onClick={(e) => e.stopPropagation()}
      className="bl-task-timeline mt-3 p-2.5 space-y-2.5 text-xs text-left relative z-10"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="caps text-[10px] flex items-center gap-1" style={{ color: 'var(--accent)' }}>
          <Clock size={11} />
          <span>关联任务时间线（{tasks.length}）</span>
        </span>
      </div>

      <div className="space-y-2.5">
        {tasks.map((task) => {
          const stages = buildTaskStages(task);
          const entries = resolveEntries(task);
          const statusMeta = getTaskStatusMeta(task.status);
          const agentMeta = getAgentMeta(task.agent);
          return (
            <div
              key={task.id}
              data-timeline-task={task.id}
              className="p-2 rounded-lg space-y-2"
              style={{ background: 'var(--bg)', border: '1px solid var(--hair)' }}
            >
              <div className="flex items-center justify-between gap-2 min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="bl-agent-pill-badge mono shrink-0"
                    data-task-agent={task.agent}
                    title={agentMeta.label}
                  >
                    <span
                      className="bl-agent-dot"
                      style={{ background: agentMeta.colorToken }}
                      aria-hidden="true"
                    />
                    <span>{agentMeta.shortLabel}</span>
                  </span>
                  <span className="font-medium truncate">{task.title}</span>
                  <span
                    className="bl-task-badge mono shrink-0"
                    data-tone={statusMeta.tone}
                    data-task-status={task.status}
                  >
                    {statusMeta.label}
                  </span>
                </div>
                {onOpenTask && (
                  <button
                    type="button"
                    onClick={() => onOpenTask(task.id)}
                    className="text-[11px] font-medium hover:underline underline-offset-2 shrink-0"
                    style={{ color: 'var(--accent)' }}
                  >
                    查看任务 →
                  </button>
                )}
              </div>

              {/* 创建 → 方案 → 执行 → 验收 → 采纳/拒绝 五阶段进度条 */}
              <div className="flex items-center gap-1 flex-wrap" aria-label="任务阶段时间线">
                {stages.map((stage, idx) => (
                  <React.Fragment key={stage.key}>
                    <span
                      className="bl-timeline-pill mono inline-flex items-center gap-1"
                      data-stage-key={stage.key}
                      data-stage-state={stage.state}
                      title={stage.ts ? `${stage.label} · ${formatShortTime(stage.ts)}` : stage.label}
                    >
                      <span>{stage.label}</span>
                      {stage.ts && stage.state !== 'skipped' && (
                        <span className="opacity-70 text-[9.5px]">{formatShortTime(stage.ts)}</span>
                      )}
                    </span>
                    {idx < stages.length - 1 && (
                      <ArrowRight size={10} className="shrink-0 opacity-45" aria-hidden="true" />
                    )}
                  </React.Fragment>
                ))}
              </div>

              {/* 详细状态历史记录 */}
              {entries.length > 0 && (
                <ol
                  className="pl-2.5 space-y-1 text-[11px]"
                  style={{ borderLeft: '1.5px solid var(--hair-strong)' }}
                >
                  {entries.map((entry, idx) => {
                    const m = getTaskStatusMeta(entry.status);
                    return (
                      <li key={`${entry.ts}-${entry.status}-${idx}`} className="flex items-baseline gap-1.5 min-w-0">
                        <span className="mono text-[10px] shrink-0" style={{ color: 'var(--faint)' }}>
                          {formatShortTime(entry.ts)}
                        </span>
                        <span className="font-medium shrink-0">{m.label}</span>
                        {entry.message && (
                          <span className="truncate" style={{ color: 'var(--muted)' }} title={entry.message}>
                            · {entry.message}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
