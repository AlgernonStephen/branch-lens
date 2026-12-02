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
import { DEFAULT_MAX_FOLLOW_UPS, validateAgentModelName, validateCodexReasoningEffort, type ConfigStore } from '../store/configStore.js';
import type { EventBus } from '../events/bus.js';
import type { InstancePool } from '../runner/pool.js';
import type { RepoSessionStore } from '../runner/sessionStore.js';
import { createRepoLock } from '../core/repoLock.js';
import { probeProcessAlive, type ProcessProbeState } from '../core/processTree.js';
import { git, localBranchExists, repoHash } from '../git/tree.js';
import { deleteBranch, validateBranchRef, type HygieneTestHooks } from '../git/hygiene.js';
import { parseOptionalBoolean } from '../http/body.js';
import { HttpError } from '../http/errors.js';
import { CANCELLABLE_TASK_STATUSES, TERMINAL_TASK_STATUSES } from './stateMachine.js';
import { TaskStore, validateTaskId } from './taskStore.js';
import { executeTask, type QueuedTaskEntry } from './executeTask.js';
import { parsePickedElements } from './pickedElement.js';
import {
    assertTaskBranchPrefix,
    buildTaskBranchName,
    removeTaskWorktree,
    resolveTaskSourceSha,
    squashAcceptTaskBranch,
    type createTaskWorktree,
    type SquashAcceptOptions
} from './taskWorkspace.js';
import type { AnnotateForVerifyFn, DiscoverRoutesForVerifyFn } from './verify.js';
import { AgentAdapterRegistry } from './adapters/registry.js';
import { isTaskAgentId, type AgentAdapter, type AgentAdapterInput } from './adapters/types.js';
import { isCodexSessionMode, isSafeCodexId, sessionTitle } from './sessionBinding.js';
import {
    type AcceptTaskRequest,
    type AcceptTaskResult,
    type AgentEventBrief,
    type AgentTask,
    type ApproveTaskPlanRequest,
    type CreateRaceRequest,
    type CreateRaceResponse,
    type CreateTaskRequest,
    type FollowUpTaskRequest,
    type RejectTaskPlanRequest,
    type RepoOverrideConfig,
    type TaskKind,
    type TaskAgentId,
    type TaskStatus
} from '../types.js';

const VALID_KINDS = new Set<TaskKind>(['visual-fix', 'code-change', 'cleanup', 'review']);
type TaskDraft = Omit<AgentTask, 'id' | 'taskBranch'>;
type DraftQueueEntry = Omit<QueuedTaskEntry, 'taskId' | 'agent'>;

function requestedAgent(value: unknown): TaskAgentId | undefined {
    if (value === undefined) return undefined;
    if (!isTaskAgentId(value)) throw new HttpError(400, '无效的任务 Agent');
    return value;
}

function resolveSessionBinding(req: CreateTaskRequest, config: RepoOverrideConfig, adapter: AgentAdapter,
    race: boolean, sharedAgent: TaskAgentId) {
    const { id, label, capabilities } = adapter;
    const sameAgent = id === sharedAgent;
    if (req.sessionMode !== undefined && !isCodexSessionMode(req.sessionMode))
        throw new HttpError(400, '无效的会话模式，仅支持 new、fork 或 resume');
    const repoSession = id === 'codex' ? config.codexSessionId : undefined;
    let sessionMode = req.sessionMode ?? (repoSession ? config.codexSessionMode : undefined) ?? 'new';
    if (race && sessionMode === 'resume') sessionMode = 'fork';
    if (sessionMode === 'new') return { sessionMode };
    if (!capabilities.resumeSession || (sessionMode === 'fork' && !capabilities.forkSession)) {
        if (race || !req.sessionMode) return { sessionMode: 'new' as const };
        throw new HttpError(400, `${label} 不支持所选会话模式（${sessionMode}）`);
    }
    if (req.baseSessionId !== undefined && typeof req.baseSessionId !== 'string')
        throw new HttpError(400, `无效的 ${label} 对话 ID`);
    const baseSessionId = (sameAgent && req.baseSessionId?.trim()) || repoSession?.trim();
    if (!baseSessionId) {
        if (race) return { sessionMode: 'new' as const };
        throw new HttpError(400, `选择分叉或续接模式时，请先指定要关联的 ${label} 对话`);
    }
    if (!isSafeCodexId(baseSessionId)) throw new HttpError(400, `无效的 ${label} 对话 ID`);
    if (req.baseSessionTitle !== undefined && typeof req.baseSessionTitle !== 'string')
        throw new HttpError(400, `${label} 对话标题必须为字符串`);
    const title = (sameAgent && req.baseSessionTitle?.trim()) || (baseSessionId === repoSession ? config.codexSessionTitle : '');
    return { sessionMode, baseSessionId, ...(title ? { baseSessionTitle: sessionTitle(title) } : {}) };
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
    adapter?: AgentAdapterInput;
    adapters?: AgentAdapterRegistry;
    pool?: InstancePool;
    sessionStore?: RepoSessionStore;
    maxConcurrent?: number;
    timeoutMs?: number;
    cancelGraceMs?: number;
    onRepoMutated?: (repoPath: string) => Promise<void>;
    createWorktreeFn?: typeof createTaskWorktree;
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
    const explicit = req.title?.trim();
    if (explicit)
        return explicit.slice(0, 80);
    const firstLine = req.instruction.trim().split(/\r?\n/)[0];
    return firstLine.slice(0, 48);
}

function validateTaskOverrides({ model, reasoningEffort }: Pick<CreateTaskRequest, 'model' | 'reasoningEffort'>, adapter: AgentAdapter) {
    try {
        return {
            ...(model !== undefined && { modelOverride: model === '' ? '' : validateAgentModelName(
                adapter.id === 'codex' && typeof model === 'string' ? model.trim() : model, adapter.label) }),
            ...(reasoningEffort !== undefined && { reasoningEffortOverride: validateCodexReasoningEffort(reasoningEffort, adapter.label) })
        };
    }
    catch (err) {
        throw new HttpError(400, (err as Error).message);
    }
}

function parseRaceAttempts({ attempts, count }: CreateRaceRequest) {
    if (attempts !== undefined && !Array.isArray(attempts)) {
        throw new HttpError(400, '赛马候选（attempts）必须为数组');
    }
    const total = attempts?.length ?? count;
    if (typeof total !== 'number' || !Number.isInteger(total) || total < 2 || total > 4) {
        throw new HttpError(400, '赛马候选数量必须在 2 到 4 之间');
    }
    if (count !== undefined && count !== total) {
        throw new HttpError(400, '赛马数量（count）必须与候选数组长度一致');
    }
    return Array.from({ length: total }, (_, index) => {
        const attempt = attempts === undefined ? {} : attempts[index];
        if (!attempt || typeof attempt !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(attempt))) {
            throw new HttpError(400, `第 ${index + 1} 个赛马候选必须为普通对象`);
        }
        if (attempt.label !== undefined && typeof attempt.label !== 'string') {
            throw new HttpError(400, '候选名称（label）必须为字符串');
        }
        const label = attempt.label?.trim() || `方案 ${'ABCD'[index]}`;
        if (label.length > 24) {
            throw new HttpError(400, '候选名称（label）最多为 24 个字符');
        }
        if (attempt.instructionSuffix !== undefined && typeof attempt.instructionSuffix !== 'string') {
            throw new HttpError(400, '候选方向要求（instructionSuffix）必须为字符串');
        }
        return { ...attempt, agent: requestedAgent(attempt.agent), label, instructionSuffix: attempt.instructionSuffix?.trim() };
    });
}

export class TaskRunner {
    private readonly store: ConfigStore;
    private readonly taskStore: TaskStore;
    private readonly bus: EventBus;
    private readonly options: TaskRunnerOptions & { adapters: AgentAdapterRegistry };
    private readonly pool?: InstancePool;
    private readonly removeWorktreeFn: NonNullable<TaskRunnerOptions['removeWorktreeFn']>;
    private readonly probeProcessFn: NonNullable<TaskRunnerOptions['probeProcessFn']>;
    /** 每任务独立 FIFO 互斥锁（key 为 `task:<id>`），始终作为叶子锁不嵌套获取 repoLock */
    private readonly withTaskLock = createRepoLock(key => key);

    private queue: QueuedTaskEntry[] = [];
    private running = new Map<string, { done: Promise<void>; agent: TaskAgentId }>();
    private cancelling = new Set<string>();
    private cleaning = new Set<string>();
    private drainPromise: Promise<void> | null = null;
    private startupRecovery: Promise<number> | null = null;

    constructor(options: TaskRunnerOptions) {
        this.store = options.store;
        this.taskStore = options.taskStore;
        this.bus = options.bus;
        this.options = { ...options, adapters: options.adapters ?? new AgentAdapterRegistry({ codex: options.adapter }) };
        this.pool = options.pool;
        this.removeWorktreeFn = options.removeWorktreeFn ?? removeTaskWorktree;
        this.probeProcessFn = options.probeProcessFn ?? probeProcessAlive;
    }

    get activeCount(): number {
        return this.running.size;
    }

    get queuedCount(): number {
        return this.queue.length;
    }

    ensureRecovered(): Promise<number> {
        if (!this.startupRecovery) {
            this.startupRecovery = this.taskStore.recoverInterrupted().catch(error => {
                this.startupRecovery = null;
                throw error;
            });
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
        const { draftFor, entry } = await this.prepareTask(repoPath, req);
        const [task] = await this.enqueueDrafts([draftFor(req)], entry);
        return task;
    }

    async createRace(repoPath: string, req: CreateRaceRequest): Promise<CreateRaceResponse> {
        await this.ensureRecovered();
        if (req.kind === 'review') {
            throw new HttpError(400, '只读审查任务不支持多方案赛马');
        }
        const attempts = parseRaceAttempts(req);
        const { draftFor, entry } = await this.prepareTask(repoPath, req);
        const raceId = generateTaskId();
        const drafts = attempts.map((attempt, raceIndex) => {
            const { label, instructionSuffix } = attempt;
            const draft = draftFor(attempt, true);
            const titleSuffix = ` · ${label}`;
            return {
                ...draft,
                title: draft.title.slice(0, 80 - titleSuffix.length).trimEnd() + titleSuffix,
                instruction: instructionSuffix
                    ? `${draft.instruction}\n\n【${label} 方向要求】\n${instructionSuffix}`
                    : draft.instruction,
                raceId, raceIndex, raceTotal: attempts.length, raceLabel: label
            };
        });
        return { raceId, tasks: await this.enqueueDrafts(drafts, entry) };
    }

    private async prepareTask(repoPath: string, req: CreateTaskRequest) {
        if (!VALID_KINDS.has(req.kind)) {
            throw new HttpError(400, '无效的任务类型（kind）');
        }
        if (typeof req.instruction !== 'string' || !req.instruction.trim()) {
            throw new HttpError(400, '请填写任务指令（instruction）');
        }
        const sourceRef = validateBranchRef(req.sourceRef);
        let sourceSha: string | undefined;
        if (req.sourceSha !== undefined) {
            if (typeof req.sourceSha !== 'string' || !/^[0-9a-f]{7,40}$/i.test(req.sourceSha.trim())) {
                throw new HttpError(400, '无效的源提交标识（sourceSha）');
            }
            sourceSha = req.sourceSha.trim().toLowerCase();
        }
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
        if (sourceSha !== undefined) sourceSha = await resolveTaskSourceSha(root, sourceSha);

        const config = await this.store.read();
        const sharedAgent = requestedAgent(req.agent) ?? config.agent.defaultAgent ?? 'codex';
        const repoConfig = config.repoConfigs[root] ?? {};
        const hash = repoHash(root);
        const now = new Date().toISOString();
        const { pickedElements, ...context } = req.context ?? {};
        const picked = parsePickedElements(pickedElements);
        const nextContext = {
            ...context,
            ...(validatedCompareWith ? { compareWith: validatedCompareWith } : {}),
            // draft 尚无任务检出目录，保留元素和路由，源码候选随队列交给实际 worktree 校验。
            ...(picked.length ? { pickedElements: picked.map(({ source, ...element }) => element) } : {})
        };

        const common: Omit<TaskDraft, 'agent'> = {
            repoHash: hash,
            kind: req.kind,
            title: deriveTitle(req),
            instruction: req.instruction.trim(),
            sourceRef,
            ...(sourceSha !== undefined ? { sourceSha } : {}),
            taskBranchSha: null,
            worktreePath: null,
            context: nextContext,
            mode: effectiveMode,
            status: 'draft',
            agentPid: null,
            processExitConfirmed: true,
            followUpCount: 0,
            createdAt: now,
            updatedAt: now
        };

        const entry: DraftQueueEntry = {
            stage: effectiveMode === 'plan-first' ? 'plan' : 'direct',
            repoPath: root,
            repoHash: hash,
            pickedElements: picked,
            annotationCacheKey: req.annotationCacheKey
        };
        const draftFor = (input: Pick<CreateTaskRequest, 'agent' | 'model' | 'reasoningEffort'>, race = false): TaskDraft => {
            const agent = input.agent ?? sharedAgent;
            const adapter = this.options.adapters.get(agent);
            return { ...common, agent, ...(agent === 'codex' && { codexPid: null }),
                ...resolveSessionBinding(req, repoConfig, adapter, race, sharedAgent), ...validateTaskOverrides(input, adapter) };
        };
        return { draftFor, entry };
    }

    private async saveDraft(draft: TaskDraft): Promise<AgentTask> {
        for (;;) {
            const id = generateTaskId();
            const saved = await this.withTaskLock(`task:${id}`, async () => {
                if (await this.taskStore.get(draft.repoHash, id)) return null;
                const taskBranch = draft.kind === 'review' ? '' : buildTaskBranchName(id, draft.title);
                const created = await this.taskStore.create({ ...draft, id, taskBranch });
                this.bus.emit({ type: 'task:update', data: created });
                return created;
            });
            if (saved) return saved;
        }
    }

    private async enqueueDrafts(drafts: TaskDraft[], entry: DraftQueueEntry): Promise<AgentTask[]> {
        const tasks: AgentTask[] = [];
        for (const draft of drafts) {
            tasks.push(await this.saveDraft(draft));
        }
        this.queue.push(...tasks.map(task => ({ ...entry, taskId: task.id, agent: task.agent })));
        void this.drainQueue();
        return tasks;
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

        const updated = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.require(hash, id);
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
                    completionIntent: null,
                    error: null
                },
                editedPlan ? '用户修改方案后确认执行' : '用户确认方案并开始执行'
            );
        });

        this.queue.push({
            stage: 'execute', agent: updated.agent,
            repoPath,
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

        const updated = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.require(hash, id);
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
            stage: 'plan', agent: updated.agent,
            repoPath,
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

        const agentCfg = await this.store.effectiveAgent();
        const maxFollowUps = agentCfg.maxFollowUps ?? DEFAULT_MAX_FOLLOW_UPS;

        const { updated, expectedOldBranchSha } = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.require(hash, id);
            if (current.status === 'accepting' || current.status === 'rejecting') {
                throw new HttpError(409, `任务「${id}」正在${current.status === 'accepting' ? '采纳' : '拒绝'}处理中，无法发起追问`);
            }
            if (current.status !== 'done' && current.status !== 'failed') {
                throw new HttpError(409, `任务「${id}」当前状态为 ${current.status}，仅已完成（done）或失败（failed）任务支持追问`);
            }
            if (!current.taskBranch.startsWith('bl/task-')) {
                throw new HttpError(409, '该任务未生成可继续修改的任务分支，无法发起追问');
            }
            if (current.processExitConfirmed === false) throw new HttpError(409, '上一轮进程退出状态未确认，无法发起追问');
            if (this.cleaning.has(id)) throw new HttpError(409, '正在清理临时工作区，无法发起追问');
            if (!current.worktreePath) {
                throw new HttpError(409, '该任务的临时工作区已清理，无法在原工作区继续追问');
            }
            try {
                await fs.access(current.worktreePath);
            }
            catch {
                throw new HttpError(409, '任务临时工作区目录不存在，无法发起追问');
            }
            let expectedOldBranchSha = current.taskBranchSha || '';
            if (!expectedOldBranchSha) {
                try {
                    expectedOldBranchSha = await git(repoPath, 'rev-parse', '--verify', `refs/heads/${current.taskBranch}`);
                }
                catch {
                    throw new HttpError(409, `任务分支「${current.taskBranch}」已不存在，无法发起追问`);
                }
            }
            const usedFollowUps = current.followUpCount ?? 0;
            if (usedFollowUps >= maxFollowUps) {
                throw new HttpError(409, `已达到单任务追问次数上限（${maxFollowUps} 次），请采纳或重新创建任务`);
            }
            this.cancelling.delete(id);
            const updated = await this.updateAndEmitUnlocked(
                hash,
                id,
                {
                    status: 'running',
                    followUpCount: usedFollowUps + 1,
                    ...(usedFollowUps === 0 ? { initialDelivery: {
                        outcomeSummary: current.resultSummary, commitSha: expectedOldBranchSha
                    } } : {}),
                    followUps: [...current.followUps ?? [], { prompt: message, createdAt: new Date().toISOString() }],
                    completionIntent: null,
                    error: null
                },
                `发起第 ${usedFollowUps + 1} 轮追问`
            );
            return { updated, expectedOldBranchSha };
        });

        this.queue.push({
            stage: 'follow-up', agent: updated.agent,
            repoPath,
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
        const rejectOtherAttempts = parseOptionalBoolean(req?.rejectOtherAttempts, 'rejectOtherAttempts');

        // 1. 在 task:<id> 锁内先持久化迁移 done → accepting，阻断并发追问 / 重复采纳 / 拒绝 / 取消
        const snapshot = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.require(hash, id);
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
                repoPath,
                id,
                snapshot.sourceRef,
                snapshot.taskBranch,
                commitMessage,
                this.options.squashAcceptOptions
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
                const cleanup = await this.cleanupTaskWorktree(repoPath, snapshot.worktreePath);
                remainingWorktreePath = cleanup.worktreePath;
                if (cleanup.cleanupError) {
                    cleanupError = cleanup.cleanupError;
                    warnings.push(cleanup.cleanupError);
                }
            }
        }

        let deletedBranch: string | undefined;
        try {
            if (await this.deleteTaskBranch(repoPath, snapshot.taskBranch, false)) deletedBranch = snapshot.taskBranch;
        }
        catch (err) {
            const msg = `清理任务分支「${snapshot.taskBranch}」失败：${err instanceof Error ? err.message : String(err)}`;
            cleanupError = cleanupError ? `${cleanupError}；${msg}` : msg;
            warnings.push(msg);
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

        // 优胜任务已持久化并释放任务锁，再逐个处理同组候选。
        const rejectedSiblingIds = rejectOtherAttempts && acceptedTask.raceId
            ? await this.rejectRaceSiblings(repoPath, acceptedTask, warnings)
            : [];
        await this.options.onRepoMutated?.(repoPath).catch(() => {});
        return {
            task: acceptedTask,
            sourceRef: squash.sourceRef,
            commitSha: squash.newSourceSha,
            ...(deletedBranch ? { deletedBranch } : {}),
            ...(rejectedSiblingIds.length ? { rejectedSiblingIds } : {}),
            ...(warnings.length > 0 ? { warnings } : {})
        };
    }

    private async rejectRaceSiblings(repoPath: string, winner: AgentTask, warnings: string[]): Promise<string[]> {
        const hash = winner.repoHash;
        const allTasks = await this.taskStore.list(hash).catch(error => {
            warnings.push(`无法读取赛马候选列表，自动清理未完成：${error instanceof Error ? error.message : String(error)}`);
            return [];
        });
        const ids: string[] = [];
        for (const sibling of allTasks) {
            if (sibling.raceId !== winner.raceId || sibling.id === winner.id) continue;
            const name = `候选任务「${sibling.id}」`;
            try {
                if (sibling.status === 'done' || sibling.status === 'failed') {
                    await this.rejectTask(repoPath, hash, sibling.id, false);
                    ids.push(sibling.id);
                }
                else if (CANCELLABLE_TASK_STATUSES.has(sibling.status)) {
                    const task = await this.cancelTask(hash, sibling.id, repoPath);
                    if (task.status === 'cancelled') ids.push(sibling.id);
                    if (task.cleanupError || task.status !== 'cancelled') {
                        warnings.push(`${name}自动清理未完成：${task.cleanupError || task.error || task.status}`);
                    }
                }
                else if (sibling.status === 'committing') {
                    warnings.push(`${name}正在提交结果，无法自动取消`);
                }
            }
            catch (err) {
                warnings.push(`自动清理${name}失败：${err instanceof Error ? err.message : String(err)}`);
            }
        }
        return ids;
    }

    /**
     * 拒绝任务：校验 `bl/task-*` 前缀后复用 hygiene 删除流程清理任务分支与 worktree，状态记为 rejected。
     */
    async rejectTask(repoPath: string, hash: string, rawId: string, notify = true): Promise<AgentTask> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);

        // 1. 在 task:<id> 锁内先持久化迁移 done/failed → rejecting，阻断并发追问/采纳/取消
        const { snapshot, previousStatus } = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.require(hash, id);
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
            const cleanup = await this.cleanupTaskWorktree(repoPath, snapshot.worktreePath);
            remainingWorktreePath = cleanup.worktreePath;
            if (cleanup.cleanupError) {
                errors.push(cleanup.cleanupError);
            }
        }

        // 仅在临时工作区清理未报错时才删除任务分支，确保任意失败回退到 done/failed 时绝不丢失任务分支
        if (errors.length === 0 && snapshot.taskBranch) {
            try {
                repoMutated = await this.deleteTaskBranch(repoPath, snapshot.taskBranch, notify);
            }
            catch (error) {
                errors.push(`清理任务分支「${snapshot.taskBranch}」失败：${error instanceof Error ? error.message : String(error)}`);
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

        if (notify && !repoMutated) {
            await this.options.onRepoMutated?.(repoPath).catch(() => {});
        }
        return rejectedTask;
    }

    private async deleteTaskBranch(repoPath: string, ref: string, notify = true): Promise<boolean> {
        if (!await localBranchExists(repoPath, ref)) return false;
        if (this.pool) {
            const { repoConfig } = await this.store.public();
            await deleteBranch(repoPath, { ref, force: true, deleteRemote: false }, {
                pool: this.pool, baseBranchOverride: repoConfig.baseBranch,
                onRepoMutated: notify ? async () => { await this.options.onRepoMutated?.(repoPath); } : undefined, hooks: this.options.hygieneHooks
            });
        }
        else {
            await git(repoPath, 'branch', '-D', '--', ref);
            if (notify) await this.options.onRepoMutated?.(repoPath);
        }
        return true;
    }

    /**
     * 取消任务（严格遵循原则 A）：
     * 仅在 `task:<id>` 互斥锁内根据持久化的 `task.status` 判定是否可取消。
     */
    async cancelTask(hash: string, rawId: string, repoPath?: string): Promise<AgentTask> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);

        const decision = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.require(hash, id);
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
            if (queueIndex !== -1 || current.status === 'awaiting') {
                const queued = queueIndex !== -1 ? this.queue.splice(queueIndex, 1)[0] : undefined;
                const repo = repoPath ?? queued?.repoPath;
                const cleanupError = current.worktreePath && current.processExitConfirmed === false
                    ? '任务进程退出状态尚未确认，已保留临时工作区'
                    : null;
                const task = await this.updateAndEmitUnlocked(hash, id, {
                    status: 'cancelled', processExitConfirmed: current.processExitConfirmed ?? true, cleanupError, error: '任务已取消'
                }, '任务已取消');
                const cleanup = current.worktreePath && repo && !cleanupError && !this.cleaning.has(id)
                    ? { repo, worktreePath: current.worktreePath } : undefined;
                if (cleanup) this.cleaning.add(id);
                return { queued: true as const, task, cleanup };
            }

            this.cancelling.add(id);
            this.options.commitHooks?.onCancelRegistered?.(id);
            return { queued: false as const, agent: current.agent, running: this.running.get(id)?.done };
        });

        if (decision.queued) {
            if (!decision.cleanup) return decision.task;
            try {
                const cleanup = await this.cleanupTaskWorktree(decision.cleanup.repo, decision.cleanup.worktreePath);
                return await this.lockedUpdate(hash, id, cleanup);
            }
            finally {
                this.cleaning.delete(id);
            }
        }

        let terminationError: Error | null = null;
        try {
            await this.options.adapters.get(decision.agent).cancel(id);
        }
        catch (error) {
            terminationError = error instanceof Error ? error : new Error(String(error));
        }

        await decision.running;

        return this.withTaskLock(`task:${id}`, async () => {
            const latest = await this.taskStore.require(hash, id);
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
                        processExitConfirmed: latest.processExitConfirmed ?? true,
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
     * - 旧 Codex 中断任务允许通过 `force=1` 手动确认当次清理，不持久化退出证据；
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

        const prep = await this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.require(hash, id);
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
                // 旧 Codex 中断任务允许用户手动确认。运行期终止失败及其他 Agent 必须取得退出证据。
                const manualRecovery = current.agent === 'codex' && current.status === 'interrupted';
                if (!(opts.force && manualRecovery)) {
                    const name = this.options.adapters.get(current.agent).label.replace(/ CLI$/, '');
                    const hint = manualRecovery ? `；请确认 ${name} 进程已经退出后，使用强制清理` : '';
                    const pid = current.agentPid ?? current.codexPid;
                    if (!pid) throw new HttpError(409, `无法确认进程状态（未记录 PID）${hint}`);
                    if (await this.probeProcessFn(pid) !== 'exited')
                        throw new HttpError(409, `${name} 进程仍可能在运行，已拒绝清理工作区${hint}`);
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

        if (prep.doneTask) return prep.doneTask;

        let remainingWtPath = prep.wtPath;

        try {
            // 1. 先清理残留临时 worktree（统一经由 cleanupTaskWorktree，先停止预览再删 worktree）
            if (prep.wtPath) {
                const cleanup = await this.cleanupTaskWorktree(repoPath, prep.wtPath);
                remainingWtPath = cleanup.worktreePath;
                if (cleanup.cleanupError) {
                    await this.lockedUpdate(hash, id, {
                        worktreePath: cleanup.worktreePath,
                        cleanupError: cleanup.cleanupError
                    });
                    throw new HttpError(500, cleanup.cleanupError);
                }
            }

            // 2. 对于 accepted / rejected 任务，再复用 hygiene 清理残留的 bl/task-* 分支（绝不重复合并）
            if (prep.branchToDelete) {
                try {
                    await this.deleteTaskBranch(repoPath, prep.branchToDelete);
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

    /**
     * 唯一的任务临时工作区清理入口（采纳、拒绝、重试清理、取消、失败、无改动、审查全部经由此方法）：
     * 1. 若存在实例池，先调用 `pool.stopByWorktreePath(wtPath)` 停止绑定该工作区的预览进程树并确认退出；
     * 2. 若停止预览失败，严禁删除 worktree，保留工作区并通过 `cleanupError` 报告；
     * 3. 确认预览彻底退出后，再调用 `removeWorktreeFn` 删除 git worktree 与目录。
     */
    private async cleanupTaskWorktree(
        repoPath: string,
        wtPath: string
    ): Promise<{ worktreePath: string | null; cleanupError: string | null }> {
        if (this.pool) {
            try {
                await this.pool.stopByWorktreePath(wtPath);
            }
            catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                return {
                    worktreePath: wtPath,
                    cleanupError: `停止任务预览进程失败，已保留临时工作区：${detail}`
                };
            }
        }
        try {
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
        return this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.require(hash, id);
            if (current.status !== 'running') {
                throw new HttpError(409, `任务「${id}」当前状态为 ${current.status}，仅运行中（running）的任务可汇报进度`);
            }
            const ts = new Date().toISOString();
            const event = await this.taskStore.appendEvent(
                hash,
                id,
                JSON.stringify({ type: 'mcp.progress', ts, text }),
                { ts, kind: 'status', text }
            );
            this.bus.emit({ type: 'task:log', data: { taskId: id, event } });
            return { taskId: id, event };
        });
    }

    /**
     * MCP `complete_task`：仅允许作用于 `running` 状态任务，只记录“完成意图”（`completionIntent`）
     * 并写入带 seq 的事件日志，绝不立即提交或改动工作区；
     * 执行流程在确认任务进程退出后合并本轮输出与 `completionIntent`，随后提交、验收并清理。
     */
    async completeMcpTask(
        hash: string,
        rawId: string,
        summary: string,
        needsHuman?: string | null
    ): Promise<AgentTask> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);
        return this.withTaskLock(`task:${id}`, async () => {
            const current = await this.taskStore.require(hash, id);
            if (current.status !== 'running') {
                throw new HttpError(409, `任务「${id}」当前状态为 ${current.status}，仅运行中（running）的任务可标记完成`);
            }
            const reportedAt = new Date().toISOString();
            const event = await this.taskStore.appendEvent(
                hash,
                id,
                JSON.stringify({
                    type: 'mcp.complete_task',
                    ts: reportedAt,
                    summary,
                    needsHuman
                }),
                {
                    ts: reportedAt,
                    kind: 'message',
                    text: needsHuman
                        ? `已通过 MCP 记录完成意图：${summary}（需人工决定：${needsHuman}）`
                        : `已通过 MCP 记录完成意图：${summary}`
                }
            );
            this.bus.emit({ type: 'task:log', data: { taskId: id, event } });

            return this.updateAndEmitUnlocked(hash, id, {
                completionIntent: {
                    summary,
                    needsHuman,
                    reportedAt
                }
            });
        });
    }

    async cancelAll(): Promise<void> {
        const queued = this.queue.splice(0, this.queue.length);
        for (const item of queued) {
            await this.withTaskLock(`task:${item.taskId}`, async () => {
                const cur = await this.taskStore.get(item.repoHash, item.taskId);
                if (cur && CANCELLABLE_TASK_STATUSES.has(cur.status)) {
                    await this.taskStore.update(item.repoHash, item.taskId, {
                        status: 'cancelled',
                        processExitConfirmed: cur.processExitConfirmed ?? true,
                        error: '任务已取消'
                    });
                }
            }).catch(() => {});
        }
        const active = [...this.running];
        for (const [id] of active) this.cancelling.add(id);
        await Promise.all(active.map(([id, { agent }]) => this.options.adapters.get(agent).cancel(id).catch(error => {
            console.error(`取消任务 ${id} 失败`, error);
        })));
        await this.waitForIdle();
    }

    async waitForIdle(): Promise<void> {
        while (this.running.size > 0 || this.queue.length > 0 || this.drainPromise) {
            if (this.drainPromise) {
                await this.drainPromise;
            }
            if (this.running.size > 0) {
                await Promise.all([...this.running.values()].map(worker => worker.done));
            }
            else if (this.queue.length > 0) {
                await this.drainQueue();
            }
        }
    }

    private async getMaxConcurrent(): Promise<number> {
        try {
            const cfg = await this.store.effectiveAgent();
            const configured = cfg.maxConcurrentTasks ?? (this.options.maxConcurrent ?? 2);
            return Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : (this.options.maxConcurrent ?? 2);
        }
        catch {
            return Math.max(1, (this.options.maxConcurrent ?? 2));
        }
    }

    private drainQueue(): Promise<void> {
        if (this.drainPromise) return this.drainPromise;
        if (!this.queue.length) return Promise.resolve();
        this.drainPromise = (async () => {
            try {
                const limit = await this.getMaxConcurrent();
                while (this.running.size < limit && this.queue.length) {
                    const next = this.queue[0];
                    if (this.running.has(next.taskId)) break;
                    this.queue.shift();
                    const worker = this.executeEntry(next).finally(() => {
                        this.running.delete(next.taskId);
                        this.cancelling.delete(next.taskId);
                        void this.drainQueue();
                    });
                    this.running.set(next.taskId, { done: worker, agent: next.agent });
                    worker.catch(error => console.error('保存任务执行结果失败：', error));
                }
            }
            finally {
                this.drainPromise = null;
            }
        })();
        return this.drainPromise;
    }

    private executeEntry(entry: QueuedTaskEntry) {
        const { taskId, repoHash } = entry;
        return executeTask(entry, this.options, {
            lock: fn => this.withTaskLock(`task:${taskId}`, fn),
            update: (patch, message) => this.updateAndEmitUnlocked(repoHash, taskId, patch, message),
            cleanup: path => this.cleanupTaskWorktree(entry.repoPath, path),
            isCancelling: () => this.cancelling.has(taskId)
        });
    }
}
