import { HttpError } from '../http/errors.js';
import type { TaskStatus } from '../types.js';

/**
 * 显式任务状态迁移表（唯一真源）：
 * draft → planning → awaiting → running → committing → verifying → done / failed
 * 外加 cancelled / interrupted / accepted / rejected。
 * 任何不在此表中的迁移都会直接抛出 InvalidTaskTransitionError（409）。
 */
export const TASK_TRANSITIONS: Readonly<Record<TaskStatus, ReadonlySet<TaskStatus>>> = {
    draft: new Set<TaskStatus>(['planning', 'running', 'cancelled', 'failed']),
    planning: new Set<TaskStatus>(['awaiting', 'failed', 'cancelled', 'interrupted']),
    awaiting: new Set<TaskStatus>(['planning', 'running', 'cancelled', 'failed']),
    running: new Set<TaskStatus>(['committing', 'done', 'failed', 'cancelled', 'interrupted']),
    // committing 阶段禁止被取消（严守提交边界），只能进入 verifying / done / failed / interrupted
    committing: new Set<TaskStatus>(['verifying', 'done', 'failed', 'interrupted']),
    verifying: new Set<TaskStatus>(['done', 'failed', 'cancelled', 'interrupted']),
    done: new Set<TaskStatus>(['running', 'accepted', 'rejected']),
    failed: new Set<TaskStatus>(['rejected']),
    cancelled: new Set<TaskStatus>(),
    interrupted: new Set<TaskStatus>(),
    accepted: new Set<TaskStatus>(),
    rejected: new Set<TaskStatus>()
};

export const ACTIVE_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
    'draft',
    'planning',
    'running',
    'committing',
    'verifying'
]);

export const CANCELLABLE_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
    'draft',
    'planning',
    'awaiting',
    'running',
    'verifying'
]);

export const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
    'done',
    'failed',
    'cancelled',
    'interrupted',
    'accepted',
    'rejected'
]);

export const RECOVERABLE_INTERRUPTED_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
    'planning',
    'running',
    'committing',
    'verifying'
]);

export class InvalidTaskTransitionError extends HttpError {
    readonly taskId: string;
    readonly from: TaskStatus;
    readonly to: TaskStatus;

    constructor(taskId: string, from: TaskStatus, to: TaskStatus) {
        super(409, `非法任务状态迁移（任务「${taskId}」）：不允许从 ${from} 迁移到 ${to}`);
        this.name = 'InvalidTaskTransitionError';
        this.taskId = taskId;
        this.from = from;
        this.to = to;
    }
}

export function canTransitionTaskStatus(from: TaskStatus, to: TaskStatus): boolean {
    const allowed = TASK_TRANSITIONS[from];
    return !!allowed && allowed.has(to);
}

export function assertValidTaskTransition(taskId: string, from: TaskStatus, to: TaskStatus): void {
    if (from === to) {
        return;
    }
    if (!canTransitionTaskStatus(from, to)) {
        throw new InvalidTaskTransitionError(taskId, from, to);
    }
}
