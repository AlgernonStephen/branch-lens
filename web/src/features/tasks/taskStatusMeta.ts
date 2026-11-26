import type { AgentTask, TaskStatus } from '../../types';

export type DisplayTaskStatus = TaskStatus | 'queued';

export interface TaskStatusMeta {
  label: string;
  tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger';
  active: boolean;
}

export const TASK_STATUS_META: Record<DisplayTaskStatus, TaskStatusMeta> = {
  draft: { label: '草稿', tone: 'neutral', active: true },
  queued: { label: '排队中', tone: 'neutral', active: true },
  planning: { label: '方案中', tone: 'info', active: true },
  awaiting: { label: '待确认', tone: 'warning', active: false },
  running: { label: '执行中', tone: 'info', active: true },
  committing: { label: '提交中', tone: 'warning', active: true },
  verifying: { label: '验收中', tone: 'info', active: true },
  done: { label: '已完成', tone: 'success', active: false },
  failed: { label: '失败', tone: 'danger', active: false },
  cancelled: { label: '已取消', tone: 'neutral', active: false },
  interrupted: { label: '已中断', tone: 'warning', active: false },
  accepting: { label: '采纳中', tone: 'info', active: true },
  accepted: { label: '已采纳', tone: 'success', active: false },
  rejecting: { label: '拒绝中', tone: 'warning', active: true },
  rejected: { label: '已拒绝', tone: 'neutral', active: false },
};

export function getTaskStatusMeta(status: string): TaskStatusMeta {
  return (
    TASK_STATUS_META[status as DisplayTaskStatus] ?? {
      label: status,
      tone: 'neutral',
      active: false,
    }
  );
}

export function isTaskActive(status: string): boolean {
  return getTaskStatusMeta(status).active;
}

export function isTaskTerminal(status: string): boolean {
  return ['done', 'failed', 'cancelled', 'interrupted', 'accepted', 'rejected'].includes(status);
}

export function isModelUnsupportedError(error?: string | null): boolean {
  if (!error) return false;
  return /not supported|不支持.*模型|模型不受支持|unsupported model/i.test(error);
}

export function findLatestModelErrorTask(tasks: AgentTask[]): AgentTask | null {
  for (const task of tasks) {
    if (task.status === 'failed' && isModelUnsupportedError(task.error)) {
      return task;
    }
    if (task.status === 'done') {
      // 最近一次已有成功完成的任务，说明当前模型已恢复可用
      return null;
    }
  }
  return null;
}
