/**
 * Agent 任务调度器与执行器（TaskRunner，M2 闭环版）。
 *
 * 统一并发、安全与状态机原则：
 * A. 显式状态机（stateMachine.ts）：所有状态迁移均在每任务互斥锁（`task:<id>`）内经由
 *    `TASK_TRANSITIONS` 迁移表校验，非法迁移直接抛出 `InvalidTaskTransitionError`（409）。
 *    锁顺序：`task:<id>` 永远作为叶子锁，绝不在持有任务锁期间获取 `withRepoLock`。
 * B. 进程退出边界：只有确认进程已退出（`processExitConfirmed === true`），才允许删除 worktree；
 *    `cleanup?force=1` 仅跳过当次探测，绝不持久化 `processExitConfirmed = true`。
 * C. 方案阶段只读约束：plan 阶段以 `-s read-only` 执行，结束后断言 `git status --porcelain` 为空；
 *    若有脏改动则立即丢弃并判为 `failed`。
 * D. 采纳 / 追问乐观锁：均通过 `git update-ref <ref> <new> <old>` 防并发覆盖；
 *    采纳和拒绝统一复用 `git/hygiene.ts` 的安全删除流程，且强制校验 `bl/task-*` 前缀。
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DEFAULT_MAX_FOLLOW_UPS, dataHome, type ConfigStore } from '../store/configStore.js';
import type { EventBus } from '../events/bus.js';
import type { InstancePool } from '../runner/pool.js';
import type { RepoSessionStore } from '../runner/sessionStore.js';
import { createRepoLock } from '../core/repoLock.js';
import { probeProcessAlive, type ProcessProbeState } from '../core/processTree.js';
import { git, inspectRepo, repoHash } from '../git/tree.js';
import { deleteBranch, parseOptionalBoolean, validateBranchRef, type HygieneTestHooks } from '../git/hygiene.js';
import { HttpError } from '../http/errors.js';
import { CANCELLABLE_TASK_STATUSES, TERMINAL_TASK_STATUSES } from './stateMachine.js';
import { TaskStore, validateTaskId } from './taskStore.js';
import { generateContextBundle } from './contextBundle.js';
import {
    TaskWorkspaceError,
    assertTaskBranchPrefix,
    buildTaskBranchName,
    commitFollowUpWorkspace,
    commitTaskWorkspace,
    createTaskWorktree,
    removeTaskWorktree,
    squashAcceptTaskBranch,
    verifyWorktreeReadOnlyAndDiscard,
    type CreatedTaskWorkspace,
    type SquashAcceptOptions
} from './taskWorkspace.js';
import {
    verifyTask,
    type AnnotateForVerifyFn,
    type DiscoverRoutesForVerifyFn
} from './verify.js';
import { getPromptFilePath, loadPromptTemplate, renderTemplate } from './prompts/loader.js';
import type { AgentAdapter, CodexSandboxMode } from './adapters/codex.js';
import {
    normalizeVerification,
    type AcceptTaskRequest,
    type AcceptTaskResult,
    type AgentEventBrief,
    type AgentTask,
    type ApproveTaskPlanRequest,
    type CreateTaskRequest,
    type FollowUpTaskRequest,
    type RejectTaskPlanRequest,
    type TaskKind,
    type TaskPlan,
    type TaskStatus,
    type TaskVerification
} from '../types.js';

const VALID_KINDS = new Set<TaskKind>(['visual-fix', 'code-change', 'cleanup', 'review']);

const KIND_ADDONS: Record<TaskKind, string> = {
    'visual-fix': '',
    'code-change': '这是一个代码层面的改动任务。先通过搜索（rg）找出所有引用点，包括路由注册、导航菜单、i18n 文案、样式、测试、类型导出，在方案中逐条列出。删除代码时，要确认没有残留的 import 或引用，并保证 typecheck 和构建都能通过。',
    cleanup: '这是一个清理任务，涉及删除文件。方案阶段必须列出每一个要删除的文件，以及判断它“可以删”的依据（例如没有任何引用）。不确定的文件放进 questions，不要删除。',
    review: '对比当前目录（{{sourceRef}}）相对 {{baseRef}} 的改动，从视觉一致性、可访问性、响应式、性能这四个角度做审查，结合附图指出具体位置。不修改任何文件。'
};

type ExecutionStage = 'plan' | 'direct' | 'execute' | 'follow-up';

interface QueuedTaskEntry {
    stage: ExecutionStage;
    repoPath: string;
    repoHash: string;
    taskId: string;
    annotationCacheKey?: string;
    followUpMessage?: string;
    attachVerification?: boolean;
    expectedOldBranchSha?: string;
}

export interface TaskCommitHooks {
    beforeLockCheck?: (taskId: string) => Promise<void>;
    duringCommit?: (taskId: string) => Promise<void>;
    onCancelRegistered?: (taskId: string) => void;
    beforeRepoMutated?: (taskId: string) => Promise<void>;
}

export interface TaskRunnerOptions {
    store: ConfigStore;
    taskStore: TaskStore;
    bus: EventBus;
    adapter: AgentAdapter;
    pool?: InstancePool;
    sessionStore?: RepoSessionStore;
    maxConcurrent?: number;
    timeoutMs?: number;
    cancelGraceMs?: number;
    onRepoMutated?: () => Promise<void>;
    createWorktreeFn?: (
        repo: string,
        taskId: string,
        sourceRef: string,
        copyFiles?: string[]
    ) => Promise<CreatedTaskWorkspace>;
    removeWorktreeFn?: (repo: string, worktreePath: string) => Promise<void>;
    probeProcessFn?: (pid: number | undefined | null) => Promise<ProcessProbeState>;
    verifyAnnotateFn?: AnnotateForVerifyFn;
    verifyDiscoverRoutesFn?: DiscoverRoutesForVerifyFn;
    verifyCheckOtherRoutes?: boolean;
    commitHooks?: TaskCommitHooks;
    squashAcceptOptions?: SquashAcceptOptions;
    hygieneHooks?: HygieneTestHooks;
}

function generateTaskId(): string {
    return randomBytes(4).toString('hex');
}

function deriveTitle(req: CreateTaskRequest): string {
    const explicit = typeof req.title === 'string' ? req.title.trim() : '';
    if (explicit)
        return explicit.slice(0, 80);
    const firstLine = req.instruction.trim().split(/\r?\n/)[0] || '视觉修改任务';
    return firstLine.slice(0, 48);
}

async function detectTypecheckCommand(repoPath: string): Promise<string> {
    try {
        const pkg = JSON.parse(await fs.readFile(path.join(repoPath, 'package.json'), 'utf8')) as {
            scripts?: Record<string, string>;
        };
        if (pkg.scripts?.typecheck)
            return 'npm run typecheck';
        if (pkg.scripts?.build)
            return 'npm run build';
    }
    catch {
    }
    return 'npm run typecheck';
}

function formatPlanMarkdown(plan: TaskPlan | undefined, fallbackText?: string): string {
    if (!plan) {
        return fallbackText?.trim() || 'Codex 未输出结构化方案正文';
    }
    const lines: string[] = [];
    lines.push(`## 方案概要`);
    lines.push(plan.summary || '（无概要）');
    if (plan.steps.length > 0) {
        lines.push('', '## 修改步骤');
        plan.steps.forEach((step, idx) => {
            const regionTag = step.regionId !== null && step.regionId !== undefined ? `[区域 ${step.regionId}] ` : '';
            lines.push(`${idx + 1}. **${regionTag}${step.action}**：${step.detail}`);
        });
    }
    if (plan.files.length > 0) {
        lines.push('', '## 计划涉及文件');
        for (const f of plan.files) {
            lines.push(`- \`${f.path}\`（${f.change}）`);
        }
    }
    if (plan.risks.length > 0) {
        lines.push('', '## 潜在风险');
        for (const r of plan.risks) {
            lines.push(`- ${r}`);
        }
    }
    if (plan.questions.length > 0) {
        lines.push('', '## 待确认问题');
        for (const q of plan.questions) {
            lines.push(`- ${q}`);
        }
    }
    lines.push('', `> 置信度：${plan.confidence}`);
    return lines.join('\n');
}

async function filterExistingPaths(paths: string[] | undefined): Promise<string[]> {
    if (!paths || paths.length === 0)
        return [];
    const out: string[] = [];
    for (const p of paths) {
        try {
            await fs.access(p);
            out.push(p);
        }
        catch {
        }
    }
    return out;
}

export class TaskRunner {
    private readonly store: ConfigStore;
    private readonly taskStore: TaskStore;
    private readonly bus: EventBus;
    private readonly adapter: AgentAdapter;
    private readonly pool?: InstancePool;
    private readonly sessionStore?: RepoSessionStore;
    private readonly defaultMaxConcurrent: number;
    private readonly overrideTimeoutMs?: number;
    private readonly cancelGraceMs?: number;
    private readonly onRepoMutated?: () => Promise<void>;
    private readonly createWorktreeFn: (
        repo: string,
        taskId: string,
        sourceRef: string,
        copyFiles?: string[]
    ) => Promise<CreatedTaskWorkspace>;
    private readonly removeWorktreeFn: (repo: string, worktreePath: string) => Promise<void>;
    private readonly probeProcessFn: (pid: number | undefined | null) => Promise<ProcessProbeState>;
    private readonly verifyAnnotateFn?: AnnotateForVerifyFn;
    private readonly verifyDiscoverRoutesFn?: DiscoverRoutesForVerifyFn;
    private readonly verifyCheckOtherRoutes?: boolean;
    private readonly commitHooks?: TaskCommitHooks;
    private readonly squashAcceptOptions?: SquashAcceptOptions;
    private readonly hygieneHooks?: HygieneTestHooks;
    /** 每任务独立 FIFO 互斥锁（key 为 `task:<id>`），始终作为叶子锁不嵌套获取 repoLock */
    private readonly withTaskLock = createRepoLock(key => key);

    private queue: QueuedTaskEntry[] = [];
    private running = new Map<string, Promise<void>>();
    private cancelling = new Set<string>();
    private cleaning = new Set<string>();
    private drainPromise: Promise<void> | null = null;
    private drainRequested = false;
    private startupRecovery: Promise<number> | null = null;

    constructor(options: TaskRunnerOptions) {
        this.store = options.store;
        this.taskStore = options.taskStore;
        this.bus = options.bus;
        this.adapter = options.adapter;
        this.pool = options.pool;
        this.sessionStore = options.sessionStore;
        this.defaultMaxConcurrent = options.maxConcurrent ?? 2;
        this.overrideTimeoutMs = options.timeoutMs;
        this.cancelGraceMs = options.cancelGraceMs;
        this.onRepoMutated = options.onRepoMutated;
        this.createWorktreeFn = options.createWorktreeFn ?? createTaskWorktree;
        this.removeWorktreeFn = options.removeWorktreeFn ?? removeTaskWorktree;
        this.probeProcessFn = options.probeProcessFn ?? (pid => probeProcessAlive(pid));
        this.verifyAnnotateFn = options.verifyAnnotateFn;
        this.verifyDiscoverRoutesFn = options.verifyDiscoverRoutesFn;
        this.verifyCheckOtherRoutes = options.verifyCheckOtherRoutes;
        this.commitHooks = options.commitHooks;
        this.squashAcceptOptions = options.squashAcceptOptions;
        this.hygieneHooks = options.hygieneHooks;
    }

    get activeCount(): number {
        return this.running.size;
    }

    get queuedCount(): number {
        return this.queue.length;
    }

    ensureRecovered(): Promise<number> {
        if (!this.startupRecovery) {
            this.startupRecovery = this.taskStore.recoverInterrupted().catch(() => 0);
        }
        return this.startupRecovery;
    }

    async recoverInterrupted(hash?: string): Promise<number> {
        return this.taskStore.recoverInterrupted(hash);
    }

    private async updateAndEmitUnlocked(
        hash: string,
        taskId: string,
        patch: Partial<AgentTask>,
        timelineMessage?: string
    ): Promise<AgentTask> {
        const updated = await this.taskStore.update(hash, taskId, patch, { timelineMessage });
        this.bus.emit({ type: 'task:update', data: updated });
        return updated;
    }

    private lockedUpdate(
        hash: string,
        taskId: string,
        patch: Partial<AgentTask>,
        timelineMessage?: string
    ): Promise<AgentTask> {
        return this.withTaskLock(`task:${taskId}`, () =>
            this.updateAndEmitUnlocked(hash, taskId, patch, timelineMessage)
        );
    }

    async createTask(repoPath: string, req: CreateTaskRequest): Promise<AgentTask> {
        await this.ensureRecovered();
        if (!req || typeof req !== 'object') {
            throw new HttpError(400, '请求体必须为合法的任务对象');
        }
        if (!VALID_KINDS.has(req.kind)) {
            throw new HttpError(400, '无效的任务类型（kind）');
        }
        if (typeof req.instruction !== 'string' || !req.instruction.trim()) {
            throw new HttpError(400, '请填写任务指令（instruction）');
        }
        const sourceRef = validateBranchRef(req.sourceRef);
        if (req.mode !== undefined && req.mode !== 'direct' && req.mode !== 'plan-first') {
            throw new HttpError(400, '无效的执行模式（mode），仅支持 direct 或 plan-first');
        }

        // cleanup 类任务强制 plan-first；review 类只读审查直接执行
        const effectiveMode: 'plan-first' | 'direct' = req.kind === 'cleanup'
            ? 'plan-first'
            : req.kind === 'review'
                ? 'direct'
                : (req.mode ?? 'direct');

        if (req.title !== undefined && typeof req.title !== 'string') {
            throw new HttpError(400, '任务标题（title）必须为字符串');
        }
        if (req.context !== undefined && (!req.context || typeof req.context !== 'object' || Array.isArray(req.context))) {
            throw new HttpError(400, '任务上下文（context）必须为 JSON 对象');
        }
        const validatedCompareWith = req.context?.compareWith !== undefined && req.context.compareWith !== ''
            ? validateBranchRef(req.context.compareWith)
            : undefined;
        if (req.annotationCacheKey !== undefined && (typeof req.annotationCacheKey !== 'string' || !/^[a-f0-9]{16}$/.test(req.annotationCacheKey))) {
            throw new HttpError(400, '无效的批注缓存标识（annotationCacheKey）');
        }

        const root = await git(repoPath, 'rev-parse', '--show-toplevel');
        try {
            await git(root, 'rev-parse', '--verify', `${sourceRef}^{commit}`);
        }
        catch {
            throw new HttpError(404, `源分支「${sourceRef}」不存在`);
        }

        const hash = repoHash(root);
        const id = generateTaskId();
        const title = deriveTitle(req);
        const plannedBranch = req.kind === 'review' ? '' : buildTaskBranchName(id, title);
        const now = new Date().toISOString();

        const task: AgentTask = {
            id,
            repoHash: hash,
            kind: req.kind,
            title,
            instruction: req.instruction.trim(),
            sourceRef,
            taskBranch: plannedBranch,
            taskBranchSha: null,
            worktreePath: null,
            context: {
                ...(req.context || {}),
                ...(validatedCompareWith ? { compareWith: validatedCompareWith } : {})
            },
            mode: effectiveMode,
            agent: 'codex',
            status: 'draft',
            codexPid: null,
            processExitConfirmed: true,
            followUpCount: 0,
            createdAt: now,
            updatedAt: now
        };

        const saved = await this.withTaskLock(`task:${id}`, async () => {
            const created = await this.taskStore.create(task);
            this.bus.emit({ type: 'task:update', data: created });
            return created;
        });

        this.queue.push({
            stage: effectiveMode === 'plan-first' ? 'plan' : 'direct',
            repoPath: root,
            repoHash: hash,
            taskId: id,
            annotationCacheKey: req.annotationCacheKey
        });
        void this.drainQueue();

        return saved;
    }

    /**
     * 确认方案并进入执行阶段（awaiting → running）。
     */
    async approvePlan(
        repoPath: string,
        hash: string,
        rawId: string,
        req: ApproveTaskPlanRequest = {}
    ): Promise<AgentTask> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);
        if (req.editedPlan !== undefined && typeof req.editedPlan !== 'string') {
            throw new HttpError(400, 'editedPlan 必须为字符串');
        }
        const root = await git(repoPath, 'rev-parse', '--show-toplevel');

        const updated = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.get(hash, id);
            if (!current) {
                throw new HttpError(404, `任务「${id}」不存在`);
            }
            if (current.status !== 'awaiting') {
                throw new HttpError(409, `任务「${id}」当前状态为 ${current.status}，仅 awaiting 状态允许确认执行`);
            }
            this.cancelling.delete(id);
            const editedPlan = req.editedPlan !== undefined && req.editedPlan.trim()
                ? req.editedPlan.trim()
                : null;
            return this.updateAndEmitUnlocked(
                hash,
                id,
                {
                    status: 'running',
                    editedPlan,
                    error: null
                },
                editedPlan ? '用户修改方案后确认执行' : '用户确认方案并开始执行'
            );
        });

        this.queue.push({
            stage: 'execute',
            repoPath: root,
            repoHash: hash,
            taskId: id
        });
        void this.drainQueue();
        return updated;
    }

    /**
     * 否决方案并携带反馈重新出方案（awaiting → planning）。
     */
    async rejectPlan(
        repoPath: string,
        hash: string,
        rawId: string,
        req: RejectTaskPlanRequest
    ): Promise<AgentTask> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);
        if (!req || typeof req.feedback !== 'string' || !req.feedback.trim()) {
            throw new HttpError(400, '请提供方案修改反馈（feedback）');
        }
        const feedback = req.feedback.trim();
        const root = await git(repoPath, 'rev-parse', '--show-toplevel');

        const updated = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.get(hash, id);
            if (!current) {
                throw new HttpError(404, `任务「${id}」不存在`);
            }
            if (current.status !== 'awaiting') {
                throw new HttpError(409, `任务「${id}」当前状态为 ${current.status}，仅 awaiting 状态允许打回重做方案`);
            }
            this.cancelling.delete(id);
            return this.updateAndEmitUnlocked(
                hash,
                id,
                {
                    status: 'planning',
                    planRejectFeedback: feedback,
                    error: null
                },
                '用户打回方案并要求重新规划'
            );
        });

        this.queue.push({
            stage: 'plan',
            repoPath: root,
            repoHash: hash,
            taskId: id
        });
        void this.drainQueue();
        return updated;
    }

    /**
     * 追问：在同一任务 worktree 中续接会话修改、提交新 commit 并乐观锁推进任务分支、重新验收（done → running）。
     */
    async followUpTask(
        repoPath: string,
        hash: string,
        rawId: string,
        req: FollowUpTaskRequest
    ): Promise<AgentTask> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);
        if (!req || typeof req.message !== 'string' || !req.message.trim()) {
            throw new HttpError(400, '请填写追问说明（message）');
        }
        const message = req.message.trim();
        const attachVerification = req.attachVerification === undefined
            ? true
            : parseOptionalBoolean(req.attachVerification, 'attachVerification');

        const root = await git(repoPath, 'rev-parse', '--show-toplevel');
        const agentCfg = await this.store.effectiveAgent();
        const maxFollowUps = agentCfg.maxFollowUps ?? DEFAULT_MAX_FOLLOW_UPS;

        // 预先在锁外读取并检查准备条件（采纳/拒绝进行中直接拦截 409；锁内会再次原子复核状态机）
        const preTask = await this.taskStore.get(hash, id);
        if (!preTask) {
            throw new HttpError(404, `任务「${id}」不存在`);
        }
        if (preTask.status === 'accepting' || preTask.status === 'rejecting') {
            throw new HttpError(409, `任务「${id}」正在${preTask.status === 'accepting' ? '采纳' : '拒绝'}处理中，无法发起追问`);
        }
        if (preTask.status !== 'done' && preTask.status !== 'failed') {
            throw new HttpError(409, `任务「${id}」当前状态为 ${preTask.status}，仅已完成（done）或失败（failed）任务支持追问`);
        }
        if (!preTask.taskBranch || !preTask.taskBranch.startsWith('bl/task-')) {
            throw new HttpError(409, '该任务未生成可继续修改的任务分支，无法发起追问');
        }
        if (!preTask.worktreePath) {
            throw new HttpError(409, '该任务的临时工作区已清理，无法在原工作区继续追问');
        }
        try {
            await fs.access(preTask.worktreePath);
        }
        catch {
            throw new HttpError(409, '任务临时工作区目录不存在，无法发起追问');
        }
        let expectedOldBranchSha = preTask.taskBranchSha || '';
        if (!expectedOldBranchSha) {
            try {
                expectedOldBranchSha = await git(root, 'rev-parse', '--verify', `refs/heads/${preTask.taskBranch}`);
            }
            catch {
                throw new HttpError(409, `任务分支「${preTask.taskBranch}」已不存在，无法发起追问`);
            }
        }

        const updated = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.get(hash, id);
            if (!current) {
                throw new HttpError(404, `任务「${id}」不存在`);
            }
            if (current.status === 'accepting' || current.status === 'rejecting') {
                throw new HttpError(409, `任务「${id}」正在${current.status === 'accepting' ? '采纳' : '拒绝'}处理中，无法发起追问`);
            }
            if (current.status !== 'done' && current.status !== 'failed') {
                throw new HttpError(409, `任务「${id}」当前状态为 ${current.status}，仅已完成（done）或失败（failed）任务支持追问`);
            }
            const usedFollowUps = current.followUpCount ?? 0;
            if (usedFollowUps >= maxFollowUps) {
                throw new HttpError(409, `已达到单任务追问次数上限（${maxFollowUps} 次），请采纳或重新创建任务`);
            }
            this.cancelling.delete(id);
            return this.updateAndEmitUnlocked(
                hash,
                id,
                {
                    status: 'running',
                    followUpCount: usedFollowUps + 1,
                    error: null
                },
                `发起第 ${usedFollowUps + 1} 轮追问`
            );
        });

        this.queue.push({
            stage: 'follow-up',
            repoPath: root,
            repoHash: hash,
            taskId: id,
            followUpMessage: message,
            attachVerification,
            expectedOldBranchSha
        });
        void this.drainQueue();
        return updated;
    }

    /**
     * 采纳任务（squash 合并至源分支，乐观锁更新 refs/heads/<sourceRef>，成功后复用 hygiene 清理任务分支和 worktree）。
     */
    async acceptTask(
        repoPath: string,
        hash: string,
        rawId: string,
        req: AcceptTaskRequest
    ): Promise<AcceptTaskResult> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);
        const strategy = req?.strategy;
        if (strategy !== 'squash') {
            throw new HttpError(400, '采纳策略（strategy）目前仅支持 squash');
        }
        const root = await git(repoPath, 'rev-parse', '--show-toplevel');

        // 1. 在 task:<id> 锁内先持久化迁移 done → accepting，阻断并发追问 / 重复采纳 / 拒绝 / 取消
        const snapshot = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.get(hash, id);
            if (!current) {
                throw new HttpError(404, `任务「${id}」不存在`);
            }
            if (current.status === 'accepting' || current.status === 'rejecting') {
                throw new HttpError(409, `任务「${id}」正在${current.status === 'accepting' ? '采纳' : '拒绝'}处理中，请稍候`);
            }
            if (current.status !== 'done') {
                throw new HttpError(409, `任务「${id}」当前状态为 ${current.status}，仅已完成（done）任务可采纳`);
            }
            if (!current.taskBranch) {
                throw new HttpError(409, '该任务未生成代码分支，无法执行 squash 采纳');
            }
            assertTaskBranchPrefix(current.taskBranch);
            return this.updateAndEmitUnlocked(
                hash,
                id,
                {
                    status: 'accepting',
                    error: null
                },
                '开始 squash 采纳并清理任务分支'
            );
        });

        const titleLine = snapshot.title.replace(/[\r\n]+/g, ' ').trim().slice(0, 100) || `采纳任务 ${id}`;
        const summaryBody = snapshot.resultSummary?.trim();
        const commitMessage = summaryBody ? `${titleLine}\n\n${summaryBody}` : titleLine;

        let squash: Awaited<ReturnType<typeof squashAcceptTaskBranch>>;
        try {
            squash = await squashAcceptTaskBranch(
                root,
                id,
                snapshot.sourceRef,
                snapshot.taskBranch,
                commitMessage,
                this.squashAcceptOptions
            );
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            // squash 尚未前移源分支，回退到 done 并记录 error 以便用户解决冲突后重试
            await this.lockedUpdate(
                hash,
                id,
                {
                    status: 'done',
                    error: msg
                },
                `采纳失败并回退：${msg}`
            ).catch(() => {});
            throw err;
        }

        // 2. 采纳成功后在 accepting 状态下清理任务 worktree 并复用 hygiene 删除任务分支
        const warnings: string[] = [];
        let remainingWorktreePath: string | null = snapshot.worktreePath;
        let cleanupError: string | null = null;

        if (snapshot.worktreePath) {
            if (snapshot.processExitConfirmed === false) {
                const msg = '任务进程退出状态尚未确认，已跳过清理临时工作区，请确认进程退出后通过清理接口重试';
                cleanupError = msg;
                warnings.push(msg);
            }
            else {
                try {
                    await this.removeWorktreeFn(root, snapshot.worktreePath);
                    remainingWorktreePath = null;
                }
                catch (err) {
                    const msg = `清理任务临时工作区失败：${err instanceof Error ? err.message : String(err)}`;
                    cleanupError = msg;
                    warnings.push(msg);
                }
            }
        }

        let deletedBranch: string | undefined;
        try {
            const pub = await this.store.public();
            const branchExists = await this.localBranchExists(root, snapshot.taskBranch);
            if (branchExists) {
                if (this.pool) {
                    await deleteBranch(
                        root,
                        { ref: snapshot.taskBranch, force: true, deleteRemote: false },
                        {
                            pool: this.pool,
                            baseBranchOverride: pub.repoConfig.baseBranch,
                            onRepoMutated: this.onRepoMutated,
                            hooks: this.hygieneHooks
                        }
                    );
                }
                else {
                    await git(root, 'branch', '-D', '--', snapshot.taskBranch);
                    await this.onRepoMutated?.();
                }
                deletedBranch = snapshot.taskBranch;
            }
            else {
                await this.onRepoMutated?.();
            }
        }
        catch (err) {
            const msg = `清理任务分支「${snapshot.taskBranch}」失败：${err instanceof Error ? err.message : String(err)}`;
            cleanupError = cleanupError ? `${cleanupError}；${msg}` : msg;
            warnings.push(msg);
            // squash 已实际推进源分支，即使后续删除任务分支失败也要刷新仓库树状态
            await this.onRepoMutated?.().catch(() => {});
        }

        const acceptedTask = await this.lockedUpdate(
            hash,
            id,
            {
                status: 'accepted',
                worktreePath: remainingWorktreePath,
                cleanupError,
                error: null
            },
            `已 squash 采纳至 ${squash.sourceRef}（${squash.newSourceSha.slice(0, 7)}）`
        );

        return {
            task: acceptedTask,
            sourceRef: squash.sourceRef,
            commitSha: squash.newSourceSha,
            ...(deletedBranch ? { deletedBranch } : {}),
            ...(warnings.length > 0 ? { warnings } : {})
        };
    }

    /**
     * 拒绝任务：校验 `bl/task-*` 前缀后复用 hygiene 删除流程清理任务分支与 worktree，状态记为 rejected。
     */
    async rejectTask(repoPath: string, hash: string, rawId: string): Promise<AgentTask> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);
        const root = await git(repoPath, 'rev-parse', '--show-toplevel');

        // 1. 在 task:<id> 锁内先持久化迁移 done/failed → rejecting，阻断并发追问/采纳/取消
        const { snapshot, previousStatus } = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.get(hash, id);
            if (!current) {
                throw new HttpError(404, `任务「${id}」不存在`);
            }
            if (current.status === 'accepting' || current.status === 'rejecting') {
                throw new HttpError(409, `任务「${id}」正在${current.status === 'accepting' ? '采纳' : '拒绝'}处理中，请稍候`);
            }
            if (current.status !== 'done' && current.status !== 'failed') {
                throw new HttpError(409, `任务「${id}」当前状态为 ${current.status}，无法拒绝`);
            }
            if (current.taskBranch) {
                // 严守安全红线：force 删除仅允许作用于 bl/task-* 前缀分支
                assertTaskBranchPrefix(current.taskBranch);
            }
            if (current.worktreePath && current.processExitConfirmed === false) {
                throw new HttpError(409, '任务进程退出状态尚未确认，请先确认退出或使用清理残留接口');
            }
            const prev: 'done' | 'failed' = current.status;
            const updated = await this.updateAndEmitUnlocked(
                hash,
                id,
                {
                    status: 'rejecting',
                    error: null
                },
                '开始拒绝任务并清理任务分支与工作区'
            );
            return { snapshot: updated, previousStatus: prev };
        });

        let remainingWorktreePath: string | null = snapshot.worktreePath;
        let repoMutated = false;
        const errors: string[] = [];

        if (snapshot.worktreePath) {
            try {
                await this.removeWorktreeFn(root, snapshot.worktreePath);
                remainingWorktreePath = null;
            }
            catch (err) {
                errors.push(`清理任务临时工作区失败：${err instanceof Error ? err.message : String(err)}`);
            }
        }

        // 仅在临时工作区清理未报错时才删除任务分支，确保任意失败回退到 done/failed 时绝不丢失任务分支
        if (errors.length === 0 && snapshot.taskBranch) {
            const branchExists = await this.localBranchExists(root, snapshot.taskBranch);
            if (branchExists) {
                try {
                    const pub = await this.store.public();
                    if (this.pool) {
                        await deleteBranch(
                            root,
                            { ref: snapshot.taskBranch, force: true, deleteRemote: false },
                            {
                                pool: this.pool,
                                baseBranchOverride: pub.repoConfig.baseBranch,
                                onRepoMutated: this.onRepoMutated,
                                hooks: this.hygieneHooks
                            }
                        );
                    }
                    else {
                        await git(root, 'branch', '-D', '--', snapshot.taskBranch);
                        await this.onRepoMutated?.();
                    }
                    repoMutated = true;
                }
                catch (err) {
                    errors.push(`清理任务分支「${snapshot.taskBranch}」失败：${err instanceof Error ? err.message : String(err)}`);
                }
            }
        }

        // 若清理失败则从 rejecting 回退至原状态（done/failed）并记录 error 以便用户重试
        if (errors.length > 0) {
            const msg = errors.join('；');
            await this.lockedUpdate(
                hash,
                id,
                {
                    status: previousStatus,
                    worktreePath: remainingWorktreePath,
                    cleanupError: msg,
                    error: msg
                },
                `拒绝清理失败并回退：${msg}`
            );
            throw new HttpError(500, msg);
        }

        const rejectedTask = await this.lockedUpdate(
            hash,
            id,
            {
                status: 'rejected',
                worktreePath: remainingWorktreePath,
                cleanupError: null,
                error: null
            },
            '已拒绝任务并清理任务分支与工作区'
        );

        if (!repoMutated) {
            await this.onRepoMutated?.().catch(() => {});
        }
        return rejectedTask;
    }

    private async localBranchExists(root: string, ref: string): Promise<boolean> {
        try {
            await git(root, 'show-ref', '--verify', '--quiet', `refs/heads/${ref}`);
            return true;
        }
        catch {
            return false;
        }
    }

    /**
     * 取消任务（严格遵循原则 A）：
     * 仅在 `task:<id>` 互斥锁内根据持久化的 `task.status` 判定是否可取消。
     */
    async cancelTask(hash: string, rawId: string, repoPath?: string): Promise<AgentTask> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);

        const decision = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.get(hash, id);
            if (!current) {
                throw new HttpError(404, `任务「${id}」不存在`);
            }
            if (current.status === 'committing') {
                throw new HttpError(409, '任务正在提交结果，无法取消');
            }
            if (TERMINAL_TASK_STATUSES.has(current.status)) {
                throw new HttpError(409, `任务已结束（${current.status}）`);
            }
            if (!CANCELLABLE_TASK_STATUSES.has(current.status)) {
                throw new HttpError(409, `任务「${id}」当前状态为 ${current.status}，无法取消`);
            }

            // 1. 尚在等待队列中（未启动）→ 直接出队并写入 cancelled
            const queueIndex = this.queue.findIndex(item => item.repoHash === hash && item.taskId === id);
            if (queueIndex !== -1) {
                const queuedEntry = this.queue.splice(queueIndex, 1)[0];
                return {
                    immediate: null as AgentTask | null,
                    cleanupQueuedWt: current.worktreePath,
                    cleanupRepoPath: repoPath || queuedEntry.repoPath,
                    runningPromise: undefined as Promise<void> | undefined,
                    wasAwaitingOrQueued: true
                };
            }

            // 2. 等待用户确认方案（awaiting）→ 无活跃子进程，直接释放工作区并取消
            if (current.status === 'awaiting' && !this.running.has(id)) {
                return {
                    immediate: null as AgentTask | null,
                    cleanupQueuedWt: current.worktreePath,
                    cleanupRepoPath: repoPath,
                    runningPromise: undefined as Promise<void> | undefined,
                    wasAwaitingOrQueued: true
                };
            }

            // 3. 处于运行中/规划中/验收中：在任务锁内登记取消标记，释放锁后终止进程并等待执行协程落盘
            this.cancelling.add(id);
            this.commitHooks?.onCancelRegistered?.(id);
            return {
                immediate: null as AgentTask | null,
                cleanupQueuedWt: null as string | null,
                cleanupRepoPath: repoPath,
                runningPromise: this.running.get(id),
                wasAwaitingOrQueued: false
            };
        });

        if (decision.immediate) {
            return decision.immediate;
        }

        if (decision.wasAwaitingOrQueued) {
            let wtPath: string | null = decision.cleanupQueuedWt;
            let cleanupError: string | null = null;
            if (wtPath && decision.cleanupRepoPath) {
                const cleanup = await this.tryRemoveWorktree(decision.cleanupRepoPath, wtPath);
                wtPath = cleanup.worktreePath;
                cleanupError = cleanup.cleanupError;
            }
            return this.lockedUpdate(
                hash,
                id,
                {
                    status: 'cancelled',
                    worktreePath: wtPath,
                    cleanupError,
                    processExitConfirmed: true,
                    error: '任务已取消'
                },
                '任务已取消'
            );
        }

        let terminationError: Error | null = null;
        try {
            await this.adapter.cancel(id);
        }
        catch (error) {
            terminationError = error instanceof Error ? error : new Error(String(error));
        }

        if (decision.runningPromise) {
            await decision.runningPromise;
        }

        return this.withTaskLock(`task:${id}`, async () => {
            const latest = await this.taskStore.get(hash, id);
            if (!latest) {
                throw new HttpError(404, `任务「${id}」不存在`);
            }
            if (terminationError) {
                const msg = `终止任务进程树失败，已保留临时工作区：${terminationError.message}`;
                if (latest.processExitConfirmed !== false || !latest.cleanupError) {
                    const nextStatus: TaskStatus = TERMINAL_TASK_STATUSES.has(latest.status)
                        ? latest.status
                        : 'failed';
                    await this.updateAndEmitUnlocked(hash, id, {
                        status: nextStatus,
                        processExitConfirmed: false,
                        error: msg,
                        cleanupError: msg
                    });
                }
                throw new HttpError(500, msg);
            }
            if (latest.status === 'cancelled') {
                return latest;
            }
            if (CANCELLABLE_TASK_STATUSES.has(latest.status)) {
                return this.updateAndEmitUnlocked(
                    hash,
                    id,
                    {
                        status: 'cancelled',
                        processExitConfirmed: true,
                        error: '任务已取消'
                    },
                    '任务已取消'
                );
            }
            if (latest.status === 'committing') {
                throw new HttpError(409, '任务正在提交结果，无法取消');
            }
            return latest;
        });
    }

    /**
     * 幂等重试清理残留的任务 worktree（以及 accepted / rejected 任务残留的 `bl/task-*` 分支）：
     * - 仅在确认进程已退出（`processExitConfirmed === true`，或重新探测 PID 确认已退出）时才允许删除 worktree；
     * - 仅当 PID 探测真实返回 `'exited'` 时才持久化 `processExitConfirmed = true`；
     * - `force=1` 仅对当次请求跳过探测，绝不持久化 `processExitConfirmed = true`；
     * - 对 `accepted` / `rejected` 状态任务，若存在残留的 `bl/task-*` 分支，校验前缀后复用 hygiene 删除流程清理，
     *   绝不重新执行 squash 合并。
     */
    async cleanupTask(
        repoPath: string,
        hash: string,
        rawId: string,
        opts: { force?: boolean } = {}
    ): Promise<AgentTask> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);
        const root = await git(repoPath, 'rev-parse', '--show-toplevel');

        const prep = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.get(hash, id);
            if (!current) {
                throw new HttpError(404, `任务「${id}」不存在`);
            }
            if (
                current.status === 'running'
                || current.status === 'planning'
                || current.status === 'committing'
                || current.status === 'verifying'
                || current.status === 'accepting'
                || current.status === 'rejecting'
                || this.cleaning.has(id)
            ) {
                throw new HttpError(409, '任务仍在执行或清理中，无法清理临时工作区');
            }

            const shouldCleanBranch = (current.status === 'accepted' || current.status === 'rejected') && !!current.taskBranch;
            if (shouldCleanBranch) {
                // 严守安全红线：仅允许删除 bl/task-* 前缀的任务分支
                assertTaskBranchPrefix(current.taskBranch);
            }

            if (!current.worktreePath && !shouldCleanBranch) {
                if (current.cleanupError) {
                    const cleared = await this.updateAndEmitUnlocked(hash, id, { cleanupError: null });
                    return { doneTask: cleared, wtPath: null as string | null, branchToDelete: null as string | null };
                }
                return { doneTask: current, wtPath: null as string | null, branchToDelete: null as string | null };
            }

            if (current.worktreePath && current.processExitConfirmed === false) {
                if (!opts.force) {
                    if (!current.codexPid) {
                        throw new HttpError(409, '无法确认进程状态（未记录 PID），请确认 Codex 进程已经退出后，使用强制清理');
                    }
                    const probe = await this.probeProcessFn(current.codexPid);
                    if (probe !== 'exited') {
                        throw new HttpError(409, 'Codex 进程仍可能在运行，已拒绝清理工作区；请确认 Codex 进程已经退出后，使用强制清理');
                    }
                    await this.updateAndEmitUnlocked(hash, id, { processExitConfirmed: true });
                }
            }

            this.cleaning.add(id);
            return {
                doneTask: null as AgentTask | null,
                wtPath: current.worktreePath,
                branchToDelete: shouldCleanBranch ? current.taskBranch : null
            };
        });

        if (prep.doneTask || (!prep.wtPath && !prep.branchToDelete)) {
            return prep.doneTask!;
        }

        let remainingWtPath = prep.wtPath;

        try {
            // 1. 先清理残留临时 worktree
            if (prep.wtPath) {
                try {
                    await this.removeWorktreeFn(root, prep.wtPath);
                    remainingWtPath = null;
                }
                catch (error) {
                    const detail = error instanceof Error ? error.message : String(error);
                    const msg = `清理临时 worktree 失败：${detail}`;
                    await this.lockedUpdate(hash, id, { cleanupError: msg });
                    throw new HttpError(500, msg);
                }
            }

            // 2. 对于 accepted / rejected 任务，再复用 hygiene 清理残留的 bl/task-* 分支（绝不重复合并）
            if (prep.branchToDelete) {
                try {
                    const branchExists = await this.localBranchExists(root, prep.branchToDelete);
                    if (branchExists) {
                        const pub = await this.store.public();
                        if (this.pool) {
                            await deleteBranch(
                                root,
                                { ref: prep.branchToDelete, force: true, deleteRemote: false },
                                {
                                    pool: this.pool,
                                    baseBranchOverride: pub.repoConfig.baseBranch,
                                    onRepoMutated: this.onRepoMutated,
                                    hooks: this.hygieneHooks
                                }
                            );
                        }
                        else {
                            await git(root, 'branch', '-D', '--', prep.branchToDelete);
                            await this.onRepoMutated?.();
                        }
                    }
                }
                catch (error) {
                    const detail = error instanceof Error ? error.message : String(error);
                    const msg = `清理任务分支「${prep.branchToDelete}」失败：${detail}`;
                    await this.lockedUpdate(hash, id, {
                        worktreePath: remainingWtPath,
                        cleanupError: msg
                    });
                    throw new HttpError(500, msg);
                }
            }

            return this.lockedUpdate(hash, id, {
                worktreePath: null,
                cleanupError: null
            });
        }
        finally {
            this.cleaning.delete(id);
        }
    }

    private async tryRemoveWorktree(
        repoPath: string,
        wtPath: string
    ): Promise<{ worktreePath: string | null; cleanupError: string | null }> {
        try {
            if (this.pool) {
                await this.pool.stopByWorktreePath(wtPath).catch(() => {});
            }
            await this.removeWorktreeFn(repoPath, wtPath);
            return { worktreePath: null, cleanupError: null };
        }
        catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            return {
                worktreePath: wtPath,
                cleanupError: `清理临时 worktree 失败：${detail}`
            };
        }
    }

    /**
     * MCP `report_progress`：仅允许作用于 `running` 状态任务，写入事件流并分配单调递增 seq。
     */
    async reportMcpProgress(
        hash: string,
        rawId: string,
        text: string
    ): Promise<{ taskId: string; event: AgentEventBrief }> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);
        const cleanText = typeof text === 'string' ? text.trim().slice(0, 500) : '';
        if (!cleanText) {
            throw new HttpError(400, '请提供非空的进度文本（text）');
        }

        return this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.get(hash, id);
            if (!current) {
                throw new HttpError(404, `任务「${id}」不存在`);
            }
            if (current.status !== 'running') {
                throw new HttpError(409, `任务「${id}」当前状态为 ${current.status}，仅运行中（running）的任务可汇报进度`);
            }
            const ts = new Date().toISOString();
            const event = await this.taskStore.appendEvent(
                hash,
                id,
                JSON.stringify({ type: 'mcp.progress', ts, text: cleanText }),
                { ts, kind: 'status', text: cleanText }
            );
            this.bus.emit({ type: 'task:log', data: { taskId: id, event } });
            return { taskId: id, event };
        });
    }

    /**
     * MCP `complete_task`：仅允许作用于 `running` 状态任务，遵守状态迁移表（running → committing → verifying → done），
     * 写入事件时分配 seq，提交工作区改动并触发自动视觉验收。
     */
    async completeMcpTask(
        repoPath: string,
        hash: string,
        rawId: string,
        summary: string,
        needsHuman?: string | null
    ): Promise<AgentTask> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);
        const cleanSummary = typeof summary === 'string' ? summary.trim() : '';
        if (!cleanSummary) {
            throw new HttpError(400, '请提供中文完成总结（summary）');
        }
        const cleanNeedsHuman = typeof needsHuman === 'string' && needsHuman.trim()
            ? needsHuman.trim()
            : null;
        const root = await git(repoPath, 'rev-parse', '--show-toplevel');

        const committingTask = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.get(hash, id);
            if (!current) {
                throw new HttpError(404, `任务「${id}」不存在`);
            }
            if (current.status !== 'running') {
                throw new HttpError(409, `任务「${id}」当前状态为 ${current.status}，仅运行中（running）的任务可标记完成`);
            }
            const ts = new Date().toISOString();
            const event = await this.taskStore.appendEvent(
                hash,
                id,
                JSON.stringify({
                    type: 'mcp.complete_task',
                    ts,
                    summary: cleanSummary,
                    needsHuman: cleanNeedsHuman
                }),
                {
                    ts,
                    kind: 'message',
                    text: cleanNeedsHuman
                        ? `任务完成：${cleanSummary}（需人工决定：${cleanNeedsHuman}）`
                        : `任务完成：${cleanSummary}`
                }
            );
            this.bus.emit({ type: 'task:log', data: { taskId: id, event } });

            return this.updateAndEmitUnlocked(
                hash,
                id,
                {
                    status: 'committing',
                    resultSummary: cleanSummary,
                    needsHuman: cleanNeedsHuman
                },
                '通过 MCP 标记完成，开始提交与视觉验收'
            );
        });

        try {
            let finalTaskBranch = committingTask.taskBranch;
            let finalTaskBranchSha = committingTask.taskBranchSha || null;
            let finalChangedFiles = committingTask.changedFiles;
            let worktreePath = committingTask.worktreePath;
            let hasWorktreeOnDisk = false;
            if (worktreePath) {
                try {
                    await fs.access(worktreePath);
                    hasWorktreeOnDisk = true;
                }
                catch {
                    hasWorktreeOnDisk = false;
                }
            }

            if (hasWorktreeOnDisk && worktreePath) {
                const excludeFiles = committingTask.untrackedCopiedFiles || [];
                const branchExists = finalTaskBranch
                    ? await this.localBranchExists(root, finalTaskBranch)
                    : false;

                const commitRes = branchExists && finalTaskBranch && finalTaskBranchSha
                    ? await commitFollowUpWorkspace(
                        root,
                        worktreePath,
                        finalTaskBranch,
                        finalTaskBranchSha,
                        committingTask.sourceRef,
                        committingTask.title,
                        excludeFiles
                    )
                    : await commitTaskWorkspace(
                        root,
                        worktreePath,
                        finalTaskBranch || buildTaskBranchName(id, committingTask.title),
                        committingTask.title,
                        excludeFiles
                    );

                if (!commitRes.hasChanges && !branchExists) {
                    const cleanup = await this.tryRemoveWorktree(root, worktreePath);
                    const skipReason = '未产生代码改动，已跳过视觉验收';
                    return this.lockedUpdate(
                        hash,
                        id,
                        {
                            status: 'done',
                            worktreePath: cleanup.worktreePath,
                            cleanupError: cleanup.cleanupError,
                            taskBranch: '',
                            taskBranchSha: null,
                            changedFiles: [],
                            resultSummary: cleanSummary,
                            needsHuman: cleanNeedsHuman,
                            verification: {
                                skipped: true,
                                reason: skipReason,
                                passed: true,
                                hitRegions: [],
                                sideEffects: [],
                                note: skipReason,
                                verifiedAt: new Date().toISOString()
                            }
                        },
                        '通过 MCP 完成（未产生代码改动）'
                    );
                }

                finalTaskBranch = commitRes.taskBranch || finalTaskBranch;
                finalTaskBranchSha = commitRes.commitSha || finalTaskBranchSha;
                finalChangedFiles = commitRes.changedFiles;
            }

            const verifyingTask = await this.lockedUpdate(
                hash,
                id,
                {
                    status: 'verifying',
                    taskBranch: finalTaskBranch,
                    taskBranchSha: finalTaskBranchSha,
                    ...(finalChangedFiles ? { changedFiles: finalChangedFiles } : {}),
                    resultSummary: cleanSummary,
                    needsHuman: cleanNeedsHuman
                },
                '开始自动视觉验收'
            );

            const verification = await this.runAutoVerification(root, hash, id, verifyingTask);

            const doneTask = await this.lockedUpdate(
                hash,
                id,
                {
                    status: 'done',
                    verification,
                    resultSummary: cleanSummary,
                    needsHuman: cleanNeedsHuman
                },
                verification.skipped ? '已完成（已跳过视觉验收）' : verification.passed ? '视觉验收通过' : '视觉验收发现待改进项'
            );

            if (finalTaskBranch) {
                await this.onRepoMutated?.().catch(() => {});
            }
            return doneTask;
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await this.lockedUpdate(
                hash,
                id,
                {
                    status: 'failed',
                    error: msg
                },
                `MCP 完成流程失败：${msg}`
            ).catch(() => {});
            throw err;
        }
    }

    async cancelAll(): Promise<void> {
        const queued = this.queue.splice(0, this.queue.length);
        for (const item of queued) {
            await this.withTaskLock(`task:${item.taskId}`, async () => {
                const cur = await this.taskStore.get(item.repoHash, item.taskId);
                if (cur && CANCELLABLE_TASK_STATUSES.has(cur.status)) {
                    await this.taskStore.update(item.repoHash, item.taskId, {
                        status: 'cancelled',
                        processExitConfirmed: true,
                        error: '任务已取消'
                    });
                }
            }).catch(() => {});
        }
        const activeIds = [...this.running.keys()];
        for (const id of activeIds) {
            this.cancelling.add(id);
        }
        await Promise.all(activeIds.map(id => this.adapter.cancel(id).catch(() => false)));
        await this.waitForIdle();
    }

    async waitForIdle(): Promise<void> {
        while (this.running.size > 0 || this.queue.length > 0 || this.drainPromise) {
            if (this.drainPromise) {
                await this.drainPromise;
            }
            if (this.running.size > 0) {
                await Promise.all([...this.running.values()]);
            }
            else if (this.queue.length > 0) {
                await this.drainQueue();
            }
        }
    }

    private async getMaxConcurrent(): Promise<number> {
        try {
            const cfg = await this.store.effectiveAgent();
            const configured = cfg.maxConcurrentTasks ?? this.defaultMaxConcurrent;
            return Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : this.defaultMaxConcurrent;
        }
        catch {
            return Math.max(1, this.defaultMaxConcurrent);
        }
    }

    private drainQueue(): Promise<void> {
        if (this.drainPromise) {
            this.drainRequested = true;
            return this.drainPromise;
        }
        this.drainPromise = (async () => {
            try {
                let limit = Math.max(1, this.defaultMaxConcurrent);
                do {
                    this.drainRequested = false;
                    limit = await this.getMaxConcurrent();
                    while (this.running.size < limit && this.queue.length > 0) {
                        const next = this.queue.shift()!;
                        const p = this.executeEntry(next).finally(() => {
                            this.running.delete(next.taskId);
                            this.cancelling.delete(next.taskId);
                            void this.drainQueue();
                        });
                        this.running.set(next.taskId, p);
                    }
                } while (this.drainRequested && this.queue.length > 0 && this.running.size < limit);
            }
            finally {
                this.drainPromise = null;
            }
        })();
        return this.drainPromise;
    }

    private async runAutoVerification(
        repoPath: string,
        hash: string,
        taskId: string,
        verifyingTask: AgentTask
    ): Promise<TaskVerification> {
        if (!this.pool && !this.verifyAnnotateFn && (verifyingTask.context?.regions?.length ?? 0) > 0) {
            const reason = '预览实例池未初始化，已跳过自动视觉验收';
            return {
                skipped: true,
                reason,
                passed: true,
                hitRegions: [],
                sideEffects: [],
                note: reason,
                verifiedAt: new Date().toISOString()
            };
        }
        try {
            return await verifyTask(repoPath, verifyingTask, {
                pool: this.pool!,
                store: this.store,
                sessionStore: this.sessionStore,
                annotateFn: this.verifyAnnotateFn,
                discoverRoutesFn: this.verifyDiscoverRoutesFn,
                checkOtherRoutes: this.verifyCheckOtherRoutes,
                onProgress: (message) => {
                    void this.taskStore.appendEvent(
                        hash,
                        taskId,
                        JSON.stringify({ type: 'branch_lens.verify', message }),
                        { ts: new Date().toISOString(), kind: 'status', text: message }
                    ).then((stored) => {
                        this.bus.emit({ type: 'task:log', data: { taskId, event: stored } });
                    }).catch(() => {});
                }
            });
        }
        catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            const reason = `自动视觉验收执行失败：${detail}`;
            return {
                skipped: true,
                reason,
                passed: false,
                hitRegions: [],
                sideEffects: [],
                note: reason,
                verifiedAt: new Date().toISOString()
            };
        }
    }

    private async buildKindAddon(repoPath: string, task: AgentTask, baseBranch: string): Promise<string> {
        const raw = KIND_ADDONS[task.kind] || '';
        if (!raw)
            return '';
        return renderTemplate(raw, {
            sourceRef: task.sourceRef,
            baseRef: baseBranch
        });
    }

    private async executeEntry(entry: QueuedTaskEntry): Promise<void> {
        const { stage, repoPath, repoHash: hash, taskId, annotationCacheKey } = entry;
        let worktreePath: string | null = null;
        let currentCodexPid: number | null = null;
        let processExitConfirmed = true;
        let untrackedCopiedFiles: string[] = [];
        // 追问阶段失败时如果原任务分支已存在，切勿删除仍被后续采纳/拒绝使用的 worktree
        const preserveWorktreeOnFailure = stage === 'follow-up';

        const emitEvent = async (rawLine: string, brief: { ts: string; kind: 'thinking' | 'command' | 'file_change' | 'message' | 'error' | 'status'; text: string }) => {
            const stored = await this.taskStore.appendEvent(hash, taskId, rawLine, brief);
            this.bus.emit({
                type: 'task:log',
                data: { taskId, event: stored }
            });
        };

        try {
            // 1. 进入活跃状态（在 task:<id> 锁内完成状态迁移检查）
            const targetActiveStatus: TaskStatus = stage === 'plan' ? 'planning' : 'running';
            const started = await this.withTaskLock(`task:${taskId}`, async () => {
                const current = await this.taskStore.get(hash, taskId);
                if (!current || this.cancelling.has(taskId) || current.status === 'cancelled') {
                    if (current && current.status !== 'cancelled' && CANCELLABLE_TASK_STATUSES.has(current.status)) {
                        await this.updateAndEmitUnlocked(hash, taskId, {
                            status: 'cancelled',
                            processExitConfirmed: true,
                            error: '任务已取消'
                        }, '任务已取消');
                    }
                    return null;
                }
                if (current.status === targetActiveStatus) {
                    return this.updateAndEmitUnlocked(hash, taskId, {
                        error: null,
                        cleanupError: null,
                        processExitConfirmed: true
                    });
                }
                return this.updateAndEmitUnlocked(
                    hash,
                    taskId,
                    {
                        status: targetActiveStatus,
                        error: null,
                        cleanupError: null,
                        processExitConfirmed: true
                    },
                    targetActiveStatus === 'planning' ? '开始生成修改方案' : '开始执行任务'
                );
            });
            if (!started) {
                return;
            }
            let task = started;
            worktreePath = task.worktreePath;
            untrackedCopiedFiles = task.untrackedCopiedFiles || [];

            const [pubConfig, agentConfig] = await Promise.all([
                this.store.public(),
                this.store.effectiveAgent()
            ]);

            // 2. 确保独立 detached worktree 存在（plan/direct 创建，approve/reject-plan/follow-up 复用）
            if (!worktreePath) {
                const workspace = await this.createWorktreeFn(
                    repoPath,
                    taskId,
                    task.sourceRef,
                    pubConfig.repoConfig.copyFiles
                );
                worktreePath = workspace.worktreePath;
                untrackedCopiedFiles = workspace.untrackedCopiedFiles;
                task = await this.lockedUpdate(hash, taskId, {
                    worktreePath,
                    sourceSha: workspace.sourceSha,
                    untrackedCopiedFiles
                });
            }

            if (this.cancelling.has(taskId)) {
                const cleanup = preserveWorktreeOnFailure
                    ? { worktreePath, cleanupError: null }
                    : await this.tryRemoveWorktree(repoPath, worktreePath);
                await this.lockedUpdate(hash, taskId, {
                    status: 'cancelled',
                    worktreePath: cleanup.worktreePath,
                    cleanupError: cleanup.cleanupError,
                    processExitConfirmed: true,
                    error: '任务已取消'
                }, '任务已取消');
                return;
            }

            // 3. 确保 context.md 与批注图片就绪（仅写入 <taskDir>，不污染 worktree）
            const treeInfo = await inspectRepo(repoPath, pubConfig.repoConfig.baseBranch);
            const typecheckCommand = await detectTypecheckCommand(repoPath);
            const taskDir = this.taskStore.taskDir(hash, taskId);
            const contextMdPath = path.join(taskDir, 'context.md');
            let screenshots = await filterExistingPaths(task.context.screenshots);

            const hasContextFile = await fs.access(contextMdPath).then(() => true).catch(() => false);
            if (!hasContextFile || stage === 'direct' || (stage === 'plan' && !task.plan)) {
                const sourceNode = treeInfo.branches.find(b => b.ref === task.sourceRef);
                const bundle = await generateContextBundle({
                    task,
                    taskDir,
                    sourceShortSha: (task.sourceSha || '').slice(0, 7) || 'HEAD',
                    framework: treeInfo.framework,
                    packageManager: treeInfo.packageManager,
                    devCommand: pubConfig.repoConfig.devCommand || treeInfo.detectedDevCommand,
                    typecheckCommand,
                    changedFiles: sourceNode?.changedFiles || [],
                    annotationCacheKey
                });
                screenshots = bundle.screenshots;
                task = await this.lockedUpdate(hash, taskId, {
                    context: {
                        ...task.context,
                        regions: bundle.regions,
                        screenshots: bundle.screenshots
                    }
                });
            }

            const kindAddon = await this.buildKindAddon(repoPath, task, treeInfo.baseBranch);
            const timeoutMs = this.overrideTimeoutMs
                ?? ((agentConfig.timeoutMinutes ?? 20) * 60 * 1000);

            // =================================================================
            // 分支 A：方案阶段（stage === 'plan'，强制 -s read-only + 事后只读断言）
            // =================================================================
            if (stage === 'plan') {
                const planTemplate = await loadPromptTemplate('plan.prompt.md');
                const planPrompt = renderTemplate(planTemplate, {
                    contextPath: contextMdPath,
                    hasImages: screenshots.length > 0,
                    rejectFeedback: task.planRejectFeedback || '',
                    kindAddon
                });
                const planSchemaPath = await getPromptFilePath('plan.schema.json');
                const planResultPath = this.taskStore.planFilePath(hash, taskId);

                if (this.cancelling.has(taskId)) {
                    const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                    await this.lockedUpdate(hash, taskId, {
                        status: 'cancelled',
                        worktreePath: cleanup.worktreePath,
                        cleanupError: cleanup.cleanupError,
                        processExitConfirmed: true,
                        error: '任务已取消'
                    }, '任务已取消');
                    return;
                }

                const planOutcome = await this.adapter.run({
                    taskId,
                    worktreePath,
                    sandbox: 'read-only',
                    model: agentConfig.codexModel,
                    prompt: planPrompt,
                    images: screenshots,
                    schemaPath: planSchemaPath,
                    resultPath: planResultPath,
                    timeoutMs,
                    cancelGraceMs: this.cancelGraceMs,
                    onPid: async (pid) => {
                        currentCodexPid = pid;
                        processExitConfirmed = false;
                        await this.lockedUpdate(hash, taskId, { codexPid: pid, processExitConfirmed: false });
                    },
                    onSessionId: async (sessionId) => {
                        await this.lockedUpdate(hash, taskId, { codexSessionId: sessionId });
                    },
                    onEvent: emitEvent
                });

                if (planOutcome.codexPid !== undefined)
                    currentCodexPid = planOutcome.codexPid;
                processExitConfirmed = planOutcome.processExitConfirmed;

                if (planOutcome.terminationFailed || !planOutcome.processExitConfirmed) {
                    const msg = planOutcome.error || '终止 Codex 进程树失败，已保留临时工作区';
                    await this.lockedUpdate(hash, taskId, {
                        status: 'failed',
                        worktreePath,
                        codexPid: currentCodexPid,
                        processExitConfirmed: false,
                        codexSessionId: planOutcome.codexSessionId || task.codexSessionId,
                        error: msg,
                        cleanupError: msg
                    });
                    return;
                }

                if (planOutcome.status === 'cancelled' || this.cancelling.has(taskId)) {
                    const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                    await this.lockedUpdate(hash, taskId, {
                        status: 'cancelled',
                        worktreePath: cleanup.worktreePath,
                        cleanupError: cleanup.cleanupError,
                        codexPid: currentCodexPid,
                        processExitConfirmed: true,
                        codexSessionId: planOutcome.codexSessionId || task.codexSessionId,
                        error: '任务已取消'
                    }, '任务已取消');
                    return;
                }

                if (planOutcome.status === 'failed') {
                    const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                    await this.lockedUpdate(hash, taskId, {
                        status: 'failed',
                        worktreePath: cleanup.worktreePath,
                        cleanupError: cleanup.cleanupError,
                        codexPid: currentCodexPid,
                        processExitConfirmed: true,
                        codexSessionId: planOutcome.codexSessionId || task.codexSessionId,
                        error: planOutcome.error || '方案生成失败'
                    });
                    return;
                }

                // 强制只读约束断言：方案阶段结束后 worktree 必须保持干净，否则丢弃改动并判定失败
                const roCheck = await verifyWorktreeReadOnlyAndDiscard(worktreePath, untrackedCopiedFiles);
                if (!roCheck.clean) {
                    const fileSummary = roCheck.dirtyFiles.slice(0, 8).join('、');
                    const violationMsg = `方案阶段违反只读约束：Codex 在分析阶段修改了工作区文件（${fileSummary || '存在未提交改动'}），已丢弃全部改动并中止任务，请重新发起。`;
                    await emitEvent(
                        JSON.stringify({ type: 'branch_lens.readonly_violation', files: roCheck.dirtyFiles }),
                        { ts: new Date().toISOString(), kind: 'error', text: violationMsg }
                    );
                    const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                    await this.lockedUpdate(hash, taskId, {
                        status: 'failed',
                        worktreePath: cleanup.worktreePath,
                        cleanupError: cleanup.cleanupError,
                        codexPid: currentCodexPid,
                        processExitConfirmed: true,
                        codexSessionId: planOutcome.codexSessionId || task.codexSessionId,
                        error: violationMsg
                    }, '方案阶段违反只读约束');
                    return;
                }

                const planMarkdown = formatPlanMarkdown(
                    planOutcome.planStructured,
                    planOutcome.structured?.summary
                );

                // 在 task:<id> 锁内做最终取消边界检查后再进入 awaiting
                const finalAwaiting = await this.withTaskLock(`task:${taskId}`, async () => {
                    const latest = await this.taskStore.get(hash, taskId);
                    if (this.cancelling.has(taskId) || latest?.status === 'cancelled') {
                        return null;
                    }
                    return this.updateAndEmitUnlocked(
                        hash,
                        taskId,
                        {
                            status: 'awaiting',
                            plan: planMarkdown,
                            planStructured: planOutcome.planStructured,
                            codexPid: currentCodexPid,
                            processExitConfirmed: true,
                            codexSessionId: planOutcome.codexSessionId || task.codexSessionId,
                            error: null
                        },
                        '方案已生成，等待用户确认'
                    );
                });
                if (!finalAwaiting) {
                    const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                    await this.lockedUpdate(hash, taskId, {
                        status: 'cancelled',
                        worktreePath: cleanup.worktreePath,
                        cleanupError: cleanup.cleanupError,
                        codexPid: currentCodexPid,
                        processExitConfirmed: true,
                        error: '任务已取消'
                    }, '任务已取消');
                }
                return;
            }

            // =================================================================
            // 分支 B：执行 / 追问阶段（direct | execute | follow-up）
            // =================================================================
            let primaryPrompt = '';
            let fallbackPrompt: string | undefined;
            let runImages = screenshots;
            let fallbackImages = screenshots;
            let resumeSessionId: string | undefined;

            if (stage === 'follow-up') {
                const verification = normalizeVerification(task.verification);
                const passedText = verification
                    ? (verification.skipped
                        ? `已跳过（${verification.reason || verification.note}）`
                        : verification.legacy
                            ? '历史视觉批注记录（旧版格式）'
                            : verification.passed === true
                                ? '通过'
                                : '未通过')
                    : '尚未验收';
                const hitRegionsText = verification && verification.hitRegions.length > 0
                    ? verification.hitRegions.map(r => `区域 ${r}`).join('、')
                    : '无';
                const sideEffectsView = (verification?.sideEffects || []).map(r => ({
                    ...r,
                    diffRatioPct: (r.diffRatio * 100).toFixed(2)
                }));
                const otherRoutes = (verification?.otherRouteEffects || []).map(r => r.route).join('、');

                const followUpTemplate = await loadPromptTemplate('followup.prompt.md');
                primaryPrompt = renderTemplate(followUpTemplate, {
                    passedText,
                    hitRegionsText,
                    sideEffects: sideEffectsView,
                    otherRoutes,
                    userMessage: entry.followUpMessage || '',
                    typecheckCommand
                });

                // 追问附图：若勾选附带验收截图且缓存存在，依次附带改前、改后、差异热力图
                const verifyImgs: string[] = [];
                if (entry.attachVerification && verification?.annotation?.cacheKey) {
                    const normalizedCache = path.join(dataHome(), 'cache', hash, verification.annotation.cacheKey);
                    for (const name of ['base.png', 'target.png', 'diff.png']) {
                        const imgPath = path.join(normalizedCache, name);
                        try {
                            await fs.access(imgPath);
                            verifyImgs.push(imgPath);
                        }
                        catch {
                        }
                    }
                }
                runImages = verifyImgs;
                fallbackImages = verifyImgs.length > 0 ? verifyImgs : screenshots;
                resumeSessionId = task.codexSessionId;
                fallbackPrompt = `请先阅读 ${contextMdPath} 了解原任务上下文（原始要求：${task.instruction}），然后按以下追问反馈继续在当前目录修改：\n\n${primaryPrompt}`;
            }
            else {
                const executeTemplate = await loadPromptTemplate('execute.prompt.md');
                const approvedPlanText = task.editedPlan || task.plan || task.instruction;
                fallbackPrompt = renderTemplate(executeTemplate, {
                    resumed: false,
                    contextPath: contextMdPath,
                    hasImages: screenshots.length > 0,
                    approvedPlan: approvedPlanText,
                    editedPlan: '',
                    typecheckCommand,
                    kindAddon
                });

                if (stage === 'execute' && task.codexSessionId) {
                    resumeSessionId = task.codexSessionId;
                    primaryPrompt = renderTemplate(executeTemplate, {
                        resumed: true,
                        contextPath: contextMdPath,
                        hasImages: false,
                        approvedPlan: '',
                        editedPlan: task.editedPlan || '',
                        typecheckCommand,
                        kindAddon
                    });
                    // resume 时已在原会话中拥有上下文图片，不再重复传大图；若回退新会话则通过 fallbackImages 传入
                    runImages = [];
                    fallbackImages = screenshots;
                }
                else {
                    primaryPrompt = fallbackPrompt;
                }
            }

            const sandbox: CodexSandboxMode = task.kind === 'review' ? 'read-only' : 'workspace-write';
            const schemaPath = await getPromptFilePath('result.schema.json');
            const resultPath = this.taskStore.resultFilePath(hash, taskId);

            if (this.cancelling.has(taskId)) {
                const cleanup = preserveWorktreeOnFailure
                    ? { worktreePath, cleanupError: null }
                    : await this.tryRemoveWorktree(repoPath, worktreePath);
                await this.lockedUpdate(hash, taskId, {
                    status: 'cancelled',
                    worktreePath: cleanup.worktreePath,
                    cleanupError: cleanup.cleanupError,
                    processExitConfirmed: true,
                    error: '任务已取消'
                }, '任务已取消');
                return;
            }

            // 4. 运行 Codex（不持有仓库锁）
            const outcome = await this.adapter.run({
                taskId,
                worktreePath,
                sandbox,
                model: agentConfig.codexModel,
                prompt: primaryPrompt,
                images: runImages,
                resumeSessionId,
                fallbackPrompt,
                fallbackImages,
                schemaPath,
                resultPath,
                timeoutMs,
                cancelGraceMs: this.cancelGraceMs,
                onPid: async (pid) => {
                    currentCodexPid = pid;
                    processExitConfirmed = false;
                    await this.lockedUpdate(hash, taskId, { codexPid: pid, processExitConfirmed: false });
                },
                onSessionId: async (sessionId) => {
                    await this.lockedUpdate(hash, taskId, { codexSessionId: sessionId });
                },
                onEvent: emitEvent
            });

            if (outcome.codexPid !== undefined)
                currentCodexPid = outcome.codexPid;
            processExitConfirmed = outcome.processExitConfirmed;

            // 原则 B：进程退出未获确认时严禁清理 worktree
            if (outcome.terminationFailed || !outcome.processExitConfirmed) {
                const msg = outcome.error || '终止 Codex 进程树失败，已保留临时工作区';
                await this.lockedUpdate(hash, taskId, {
                    status: 'failed',
                    worktreePath,
                    codexPid: currentCodexPid,
                    processExitConfirmed: false,
                    codexSessionId: outcome.codexSessionId || task.codexSessionId,
                    error: msg,
                    cleanupError: msg
                });
                return;
            }

            if (outcome.status === 'cancelled' || this.cancelling.has(taskId)) {
                const cleanup = preserveWorktreeOnFailure
                    ? { worktreePath, cleanupError: null }
                    : await this.tryRemoveWorktree(repoPath, worktreePath);
                await this.lockedUpdate(hash, taskId, {
                    status: 'cancelled',
                    worktreePath: cleanup.worktreePath,
                    cleanupError: cleanup.cleanupError,
                    codexPid: currentCodexPid,
                    processExitConfirmed: true,
                    codexSessionId: outcome.codexSessionId || task.codexSessionId,
                    error: '任务已取消'
                }, '任务已取消');
                return;
            }

            if (outcome.status === 'failed') {
                const cleanup = preserveWorktreeOnFailure
                    ? { worktreePath, cleanupError: null }
                    : await this.tryRemoveWorktree(repoPath, worktreePath);
                await this.lockedUpdate(hash, taskId, {
                    status: 'failed',
                    worktreePath: cleanup.worktreePath,
                    cleanupError: cleanup.cleanupError,
                    codexPid: currentCodexPid,
                    processExitConfirmed: true,
                    codexSessionId: outcome.codexSessionId || task.codexSessionId,
                    error: outcome.error || 'Codex 执行失败'
                });
                return;
            }

            const structured = outcome.structured;

            // 5. review 只读审查任务（修复 BACKLOG B2：清理后在 task:<id> 锁内检查取消，绝不覆盖 cancelled 为 done）
            if (task.kind === 'review') {
                const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                await this.withTaskLock(`task:${taskId}`, async () => {
                    const latest = await this.taskStore.get(hash, taskId);
                    if (this.cancelling.has(taskId) || latest?.status === 'cancelled') {
                        if (latest && latest.status !== 'cancelled') {
                            await this.updateAndEmitUnlocked(hash, taskId, {
                                status: 'cancelled',
                                worktreePath: cleanup.worktreePath,
                                cleanupError: cleanup.cleanupError,
                                codexPid: currentCodexPid,
                                processExitConfirmed: true,
                                taskBranch: '',
                                codexSessionId: outcome.codexSessionId || task.codexSessionId,
                                error: '任务已取消'
                            }, '审查任务已取消');
                        }
                        return;
                    }
                    await this.updateAndEmitUnlocked(hash, taskId, {
                        status: 'done',
                        worktreePath: cleanup.worktreePath,
                        cleanupError: cleanup.cleanupError,
                        codexPid: currentCodexPid,
                        processExitConfirmed: true,
                        taskBranch: '',
                        codexSessionId: outcome.codexSessionId || task.codexSessionId,
                        resultSummary: structured?.summary || '审查已完成',
                        notes: structured?.notes ?? null,
                        needsHuman: structured?.needsHuman ?? null
                    }, '只读审查完成');
                });
                return;
            }

            // 若运行中的任务已由 MCP complete_task 提前收尾（committing/verifying/done），直接结束不重复提交
            const postExecSnapshot = await this.taskStore.get(hash, taskId);
            if (
                postExecSnapshot
                && (postExecSnapshot.status === 'committing'
                    || postExecSnapshot.status === 'verifying'
                    || postExecSnapshot.status === 'done')
            ) {
                return;
            }

            // 6. 提交阶段（running → committing）：遵循提交取消边界，创建或以 update-ref 乐观锁更新任务分支
            const commitHooks = {
                beforeLockCheck: this.commitHooks?.beforeLockCheck
                    ? () => this.commitHooks!.beforeLockCheck!(taskId)
                    : undefined,
                tryBeginCommit: () => this.withTaskLock(`task:${taskId}`, async () => {
                    const latest = await this.taskStore.get(hash, taskId);
                    if (this.cancelling.has(taskId) || latest?.status === 'cancelled') {
                        return false;
                    }
                    await this.updateAndEmitUnlocked(hash, taskId, {
                        status: 'committing',
                        codexPid: currentCodexPid,
                        processExitConfirmed: true
                    }, '正在提交修改到任务分支');
                    return true;
                }),
                duringCommit: this.commitHooks?.duringCommit
                    ? () => this.commitHooks!.duringCommit!(taskId)
                    : undefined
            };

            const commitRes = stage === 'follow-up'
                ? await commitFollowUpWorkspace(
                    repoPath,
                    worktreePath,
                    task.taskBranch,
                    entry.expectedOldBranchSha || task.taskBranchSha || '',
                    task.sourceRef,
                    entry.followUpMessage || task.title,
                    untrackedCopiedFiles,
                    commitHooks
                )
                : await commitTaskWorkspace(
                    repoPath,
                    worktreePath,
                    task.taskBranch,
                    task.title,
                    untrackedCopiedFiles,
                    commitHooks
                );

            if (commitRes.cancelledBeforeCommit) {
                const cleanup = preserveWorktreeOnFailure
                    ? { worktreePath, cleanupError: null }
                    : await this.tryRemoveWorktree(repoPath, worktreePath);
                await this.lockedUpdate(hash, taskId, {
                    status: 'cancelled',
                    worktreePath: cleanup.worktreePath,
                    cleanupError: cleanup.cleanupError,
                    codexPid: currentCodexPid,
                    processExitConfirmed: true,
                    ...(stage === 'follow-up' ? {} : { taskBranch: '' }),
                    codexSessionId: outcome.codexSessionId || task.codexSessionId,
                    error: '任务已取消'
                }, '任务已取消');
                return;
            }

            if (!commitRes.hasChanges && stage !== 'follow-up') {
                const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                const skipReason = '未产生代码改动，已跳过视觉验收';
                await this.lockedUpdate(hash, taskId, {
                    status: 'done',
                    worktreePath: cleanup.worktreePath,
                    cleanupError: cleanup.cleanupError,
                    codexPid: currentCodexPid,
                    processExitConfirmed: true,
                    taskBranch: '',
                    taskBranchSha: null,
                    changedFiles: [],
                    codexSessionId: outcome.codexSessionId || task.codexSessionId,
                    resultSummary: structured?.summary
                        ? `${structured.summary}（未产生代码改动）`
                        : '未产生代码改动',
                    verification: {
                        skipped: true,
                        reason: skipReason,
                        passed: true,
                        hitRegions: [],
                        sideEffects: [],
                        note: skipReason,
                        verifiedAt: new Date().toISOString()
                    },
                    notes: structured?.notes ?? null,
                    needsHuman: structured?.needsHuman ?? null
                }, '未产生代码改动');
                return;
            }

            // 7. 自动视觉验收阶段（committing → verifying → done）
            const verifyingTask = await this.lockedUpdate(hash, taskId, {
                status: 'verifying',
                taskBranch: commitRes.taskBranch || task.taskBranch,
                taskBranchSha: commitRes.commitSha || task.taskBranchSha || null,
                changedFiles: commitRes.changedFiles,
                codexPid: currentCodexPid,
                processExitConfirmed: true,
                codexSessionId: outcome.codexSessionId || task.codexSessionId,
                cleanupError: null,
                resultSummary: structured?.summary || `已完成修改并更新任务分支 ${commitRes.taskBranch || task.taskBranch}`,
                notes: structured?.notes ?? null,
                needsHuman: structured?.needsHuman ?? null
            }, '开始自动视觉验收');

            const verification = await this.runAutoVerification(repoPath, hash, taskId, verifyingTask);

            await this.withTaskLock(`task:${taskId}`, async () => {
                const latest = await this.taskStore.get(hash, taskId);
                if (this.cancelling.has(taskId) || latest?.status === 'cancelled') {
                    if (latest && latest.status !== 'cancelled') {
                        await this.updateAndEmitUnlocked(hash, taskId, {
                            status: 'cancelled',
                            verification,
                            error: '任务已取消'
                        }, '验收阶段任务已取消');
                    }
                    return;
                }
                await this.updateAndEmitUnlocked(hash, taskId, {
                    status: 'done',
                    verification
                }, verification.skipped ? '已完成（已跳过视觉验收）' : verification.passed ? '视觉验收通过' : '视觉验收发现待改进项');
            });

            if (this.commitHooks?.beforeRepoMutated) {
                await this.commitHooks.beforeRepoMutated(taskId);
            }

            try {
                await this.onRepoMutated?.();
            }
            catch (error) {
                console.error('任务完成后广播 repo:update 失败：', error);
            }
        }
        catch (error) {
            if (error instanceof TaskWorkspaceError && error.worktreePath) {
                await this.lockedUpdate(hash, taskId, {
                    status: this.cancelling.has(taskId) ? 'cancelled' : 'failed',
                    worktreePath: error.worktreePath,
                    cleanupError: error.cleanupError || error.message,
                    codexPid: currentCodexPid,
                    processExitConfirmed: true,
                    error: this.cancelling.has(taskId) ? '任务已取消' : error.message
                }).catch(() => {});
                return;
            }

            const message = error instanceof Error ? error.message : '任务执行发生未知错误';
            const cleanup = preserveWorktreeOnFailure
                ? { worktreePath, cleanupError: null }
                : (worktreePath && processExitConfirmed
                    ? await this.tryRemoveWorktree(repoPath, worktreePath)
                    : {
                        worktreePath,
                        cleanupError: worktreePath ? `进程退出状态未确认，已保留临时工作区：${message}` : null
                    });
            await this.lockedUpdate(hash, taskId, {
                status: this.cancelling.has(taskId) ? 'cancelled' : 'failed',
                worktreePath: cleanup.worktreePath,
                cleanupError: cleanup.cleanupError,
                codexPid: currentCodexPid,
                processExitConfirmed,
                error: this.cancelling.has(taskId) ? '任务已取消' : message
            }).catch(() => {});
        }
    }
}
