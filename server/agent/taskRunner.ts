import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ConfigStore } from '../store/configStore.js';
import type { EventBus } from '../events/bus.js';
import { git, inspectRepo, repoHash } from '../git/tree.js';
import { validateBranchRef } from '../git/hygiene.js';
import { HttpError } from '../http/errors.js';
import { TaskStore, validateTaskId } from './taskStore.js';
import { generateContextBundle } from './contextBundle.js';
import {
    buildTaskBranchName,
    commitTaskWorkspace,
    createTaskWorktree,
    removeTaskWorktree
} from './taskWorkspace.js';
import { getPromptFilePath, loadPromptTemplate, renderTemplate } from './prompts/loader.js';
import type { AgentAdapter, CodexSandboxMode } from './adapters/codex.js';
import type {
    AgentTask,
    CreateTaskRequest,
    TaskKind
} from '../types.js';

const VALID_KINDS = new Set<TaskKind>(['visual-fix', 'code-change', 'cleanup', 'review']);

const KIND_ADDONS: Record<TaskKind, string> = {
    'visual-fix': '',
    'code-change': '这是一个代码层面的改动任务。先通过搜索（rg）找出所有引用点，包括路由注册、导航菜单、i18n 文案、样式、测试、类型导出。删除代码时，要确认没有残留的 import 或引用，并保证 typecheck 和构建都能通过。',
    cleanup: '这是一个清理任务，涉及删除文件。方案阶段必须列出每一个要删除的文件，以及判断它“可以删”的依据（例如没有任何引用）。不确定的文件放进 questions，不要删除。',
    review: '对比当前目录（{{sourceRef}}）相对 {{baseRef}} 的改动，从视觉一致性、可访问性、响应式、性能这四个角度做审查，结合附图指出具体位置。不修改任何文件。'
};

interface QueuedTaskEntry {
    repoPath: string;
    repoHash: string;
    taskId: string;
    annotationCacheKey?: string;
}

export interface TaskCommitHooks {
    beforeLockCheck?: (taskId: string) => Promise<void>;
    duringCommit?: (taskId: string) => Promise<void>;
    onCancelRegistered?: (taskId: string) => void;
}

export interface TaskRunnerOptions {
    store: ConfigStore;
    taskStore: TaskStore;
    bus: EventBus;
    adapter: AgentAdapter;
    maxConcurrent?: number;
    timeoutMs?: number;
    cancelGraceMs?: number;
    onRepoMutated?: () => Promise<void>;
    removeWorktreeFn?: (repo: string, worktreePath: string) => Promise<void>;
    commitHooks?: TaskCommitHooks;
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

export class TaskRunner {
    private readonly store: ConfigStore;
    private readonly taskStore: TaskStore;
    private readonly bus: EventBus;
    private readonly adapter: AgentAdapter;
    private readonly defaultMaxConcurrent: number;
    private readonly overrideTimeoutMs?: number;
    private readonly cancelGraceMs?: number;
    private readonly onRepoMutated?: () => Promise<void>;
    private readonly removeWorktreeFn: (repo: string, worktreePath: string) => Promise<void>;
    private readonly commitHooks?: TaskCommitHooks;

    private queue: QueuedTaskEntry[] = [];
    private running = new Map<string, Promise<void>>();
    private cancelling = new Set<string>();
    private committing = new Set<string>();
    private drainPromise: Promise<void> | null = null;
    private drainRequested = false;
    private startupRecovery: Promise<number> | null = null;

    constructor(options: TaskRunnerOptions) {
        this.store = options.store;
        this.taskStore = options.taskStore;
        this.bus = options.bus;
        this.adapter = options.adapter;
        this.defaultMaxConcurrent = options.maxConcurrent ?? 2;
        this.overrideTimeoutMs = options.timeoutMs;
        this.cancelGraceMs = options.cancelGraceMs;
        this.onRepoMutated = options.onRepoMutated;
        this.removeWorktreeFn = options.removeWorktreeFn ?? removeTaskWorktree;
        this.commitHooks = options.commitHooks;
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

        // cleanup 类任务强制 plan-first；M1-B2 阶段 plan-first 尚未实现，返回 501“即将支持”
        if (req.kind === 'cleanup') {
            throw new HttpError(501, '清理类任务（cleanup）强制使用先出方案模式，即将支持');
        }
        const effectiveMode: 'plan-first' | 'direct' = req.mode ?? 'direct';
        if (effectiveMode === 'plan-first') {
            throw new HttpError(501, '先出方案模式（plan-first）即将支持，当前请使用 direct 模式');
        }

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
            worktreePath: null,
            context: {
                ...(req.context || {}),
                ...(validatedCompareWith ? { compareWith: validatedCompareWith } : {})
            },
            mode: effectiveMode,
            agent: 'codex',
            status: 'draft',
            createdAt: now,
            updatedAt: now
        };

        await this.taskStore.create(task);
        this.bus.emit({ type: 'task:update', data: task });

        this.queue.push({
            repoPath: root,
            repoHash: hash,
            taskId: id,
            annotationCacheKey: req.annotationCacheKey
        });
        void this.drainQueue();

        return task;
    }

    async cancelTask(hash: string, rawId: string): Promise<AgentTask> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);
        const current = await this.taskStore.get(hash, id);
        if (!current) {
            throw new HttpError(404, `任务「${id}」不存在`);
        }

        // 0. 已进入提交边界：严格禁止取消，避免出现“状态显示已取消但已建分支”的不一致
        if (this.committing.has(id) || current.status === 'committing') {
            throw new HttpError(409, '任务正在提交结果，无法取消');
        }

        // 1. 尚在等待队列中（未启动）
        const queueIndex = this.queue.findIndex(item => item.repoHash === hash && item.taskId === id);
        if (queueIndex !== -1) {
            this.queue.splice(queueIndex, 1);
            const updated = await this.taskStore.update(hash, id, {
                status: 'cancelled',
                error: '任务已取消'
            });
            this.bus.emit({ type: 'task:update', data: updated });
            return updated;
        }

        // 2. 正在运行中（此处的 checking committing -> adding cancelling 之间无 await，保证原子互斥）
        const runningPromise = this.running.get(id);
        if (runningPromise || current.status === 'running' || current.status === 'planning') {
            this.cancelling.add(id);
            this.commitHooks?.onCancelRegistered?.(id);
            let terminationError: Error | null = null;
            try {
                await this.adapter.cancel(id);
            }
            catch (error) {
                terminationError = error instanceof Error ? error : new Error(String(error));
            }
            if (runningPromise) {
                await runningPromise;
            }
            if (terminationError) {
                const latest = await this.taskStore.get(hash, id);
                const msg = `终止任务进程树失败，已保留临时工作区：${terminationError.message}`;
                if (latest && !latest.cleanupError) {
                    const updated = await this.taskStore.update(hash, id, {
                        status: 'failed',
                        error: msg,
                        cleanupError: msg
                    });
                    this.bus.emit({ type: 'task:update', data: updated });
                }
                throw new HttpError(500, msg);
            }
            const latest = await this.taskStore.get(hash, id);
            if (latest && latest.status !== 'cancelled') {
                const updated = await this.taskStore.update(hash, id, {
                    status: 'cancelled',
                    error: '任务已取消'
                });
                this.bus.emit({ type: 'task:update', data: updated });
                return updated;
            }
            return latest || current;
        }

        throw new HttpError(409, `任务「${id}」当前状态为 ${current.status}，无法取消`);
    }

    /**
     * 幂等重试清理残留的任务 worktree（供 POST /api/tasks/:id/cleanup 调用）。
     */
    async cleanupTask(repoPath: string, hash: string, rawId: string): Promise<AgentTask> {
        await this.ensureRecovered();
        const id = validateTaskId(rawId);
        const current = await this.taskStore.get(hash, id);
        if (!current) {
            throw new HttpError(404, `任务「${id}」不存在`);
        }
        if (
            this.running.has(id)
            || this.committing.has(id)
            || current.status === 'running'
            || current.status === 'planning'
            || current.status === 'committing'
        ) {
            throw new HttpError(409, '任务仍在执行中，无法清理临时工作区');
        }
        if (!current.worktreePath) {
            if (current.cleanupError) {
                const cleared = await this.taskStore.update(hash, id, { cleanupError: null });
                this.bus.emit({ type: 'task:update', data: cleared });
                return cleared;
            }
            return current;
        }
        try {
            await this.removeWorktreeFn(repoPath, current.worktreePath);
            const updated = await this.taskStore.update(hash, id, {
                worktreePath: null,
                cleanupError: null
            });
            this.bus.emit({ type: 'task:update', data: updated });
            return updated;
        }
        catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            const msg = `清理临时 worktree 失败：${detail}`;
            const updated = await this.taskStore.update(hash, id, {
                cleanupError: msg
            });
            this.bus.emit({ type: 'task:update', data: updated });
            throw new HttpError(500, msg);
        }
    }

    private async tryRemoveWorktree(
        repoPath: string,
        wtPath: string
    ): Promise<{ worktreePath: string | null; cleanupError: string | null }> {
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

    async cancelAll(): Promise<void> {
        // 先清空未启动队列，再取消所有正在运行的任务
        const queued = this.queue.splice(0, this.queue.length);
        for (const item of queued) {
            await this.taskStore.update(item.repoHash, item.taskId, {
                status: 'cancelled',
                error: '任务已取消'
            }).catch(() => {});
        }
        const activeIds = [...this.running.keys()].filter(id => !this.committing.has(id));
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
                            this.committing.delete(next.taskId);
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

    private async executeEntry(entry: QueuedTaskEntry): Promise<void> {
        const { repoPath, repoHash: hash, taskId, annotationCacheKey } = entry;
        let worktreePath: string | null = null;

        const updateAndEmit = async (patch: Partial<AgentTask>): Promise<AgentTask> => {
            const updated = await this.taskStore.update(hash, taskId, patch);
            this.bus.emit({ type: 'task:update', data: updated });
            return updated;
        };

        try {
            let task = await this.taskStore.get(hash, taskId);
            if (!task || this.cancelling.has(taskId)) {
                if (task && task.status !== 'cancelled') {
                    await updateAndEmit({ status: 'cancelled', error: '任务已取消' });
                }
                return;
            }

            task = await updateAndEmit({ status: 'running', error: null });

            const [pubConfig, agentConfig] = await Promise.all([
                this.store.public(),
                this.store.effectiveAgent()
            ]);

            // 1. 在 withRepoLock 内创建独立 detached worktree（完成后即释放锁）
            const workspace = await createTaskWorktree(
                repoPath,
                taskId,
                task.sourceRef,
                pubConfig.repoConfig.copyFiles
            );
            worktreePath = workspace.worktreePath;
            task = await updateAndEmit({
                worktreePath,
                sourceSha: workspace.sourceSha
            });

            if (this.cancelling.has(taskId)) {
                const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                await updateAndEmit({
                    status: 'cancelled',
                    worktreePath: cleanup.worktreePath,
                    cleanupError: cleanup.cleanupError,
                    error: '任务已取消'
                });
                return;
            }

            // 2. 生成 context.md（仅写入 <taskDir>，不污染 worktree）与批注截图/区域裁剪图
            const treeInfo = await inspectRepo(repoPath, pubConfig.repoConfig.baseBranch);
            const currentSourceRef = task.sourceRef;
            const sourceNode = treeInfo.branches.find(b => b.ref === currentSourceRef);
            const typecheckCommand = await detectTypecheckCommand(repoPath);
            const taskDir = this.taskStore.taskDir(hash, taskId);
            const bundle = await generateContextBundle({
                task,
                taskDir,
                sourceShortSha: workspace.sourceSha.slice(0, 7),
                framework: treeInfo.framework,
                packageManager: treeInfo.packageManager,
                devCommand: pubConfig.repoConfig.devCommand || treeInfo.detectedDevCommand,
                typecheckCommand,
                changedFiles: sourceNode?.changedFiles || [],
                annotationCacheKey
            });

            task = await updateAndEmit({
                context: {
                    ...task.context,
                    regions: bundle.regions,
                    screenshots: bundle.screenshots
                }
            });

            // 3. 拼装执行提示词（使用 <taskDir>/context.md 绝对路径；无图时不提及附图）
            const executeTemplate = await loadPromptTemplate('execute.prompt.md');
            const kindAddonRaw = KIND_ADDONS[task.kind] || '';
            const kindAddon = kindAddonRaw
                ? renderTemplate(kindAddonRaw, {
                    sourceRef: task.sourceRef,
                    baseRef: treeInfo.baseBranch
                })
                : '';
            const prompt = renderTemplate(executeTemplate, {
                resumed: false,
                contextPath: bundle.contextMdPath,
                hasImages: bundle.screenshots.length > 0,
                approvedPlan: task.instruction,
                editedPlan: '',
                typecheckCommand,
                kindAddon
            });

            const sandbox: CodexSandboxMode = task.kind === 'review' ? 'read-only' : 'workspace-write';
            const schemaPath = await getPromptFilePath('result.schema.json');
            const resultPath = this.taskStore.resultFilePath(hash, taskId);
            const timeoutMs = this.overrideTimeoutMs
                ?? ((agentConfig.timeoutMinutes ?? 20) * 60 * 1000);

            if (this.cancelling.has(taskId)) {
                const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                await updateAndEmit({
                    status: 'cancelled',
                    worktreePath: cleanup.worktreePath,
                    cleanupError: cleanup.cleanupError,
                    error: '任务已取消'
                });
                return;
            }

            // 4. 运行 Codex（不持有仓库锁）
            const outcome = await this.adapter.run({
                taskId,
                worktreePath,
                sandbox,
                model: agentConfig.codexModel,
                prompt,
                images: bundle.screenshots,
                schemaPath,
                resultPath,
                timeoutMs,
                cancelGraceMs: this.cancelGraceMs,
                onSessionId: async (sessionId) => {
                    await updateAndEmit({ codexSessionId: sessionId });
                },
                onEvent: async (rawLine, brief) => {
                    await this.taskStore.appendEvent(hash, taskId, rawLine, brief);
                    this.bus.emit({
                        type: 'task:log',
                        data: { taskId, event: brief }
                    });
                }
            });

            // 若进程树终止失败（如 EPERM / taskkill 失败），严禁继续清理 worktree，保留路径并记录错误
            if (outcome.terminationFailed) {
                const msg = outcome.error || '终止 Codex 进程树失败，已保留临时工作区';
                await updateAndEmit({
                    status: 'failed',
                    worktreePath,
                    codexSessionId: outcome.codexSessionId || task.codexSessionId,
                    error: msg,
                    cleanupError: msg
                });
                return;
            }

            if (outcome.status === 'cancelled' || this.cancelling.has(taskId)) {
                const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                await updateAndEmit({
                    status: 'cancelled',
                    worktreePath: cleanup.worktreePath,
                    cleanupError: cleanup.cleanupError,
                    codexSessionId: outcome.codexSessionId || task.codexSessionId,
                    error: '任务已取消'
                });
                return;
            }

            if (outcome.status === 'failed') {
                const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                await updateAndEmit({
                    status: 'failed',
                    worktreePath: cleanup.worktreePath,
                    cleanupError: cleanup.cleanupError,
                    codexSessionId: outcome.codexSessionId || task.codexSessionId,
                    error: outcome.error || 'Codex 执行失败'
                });
                return;
            }

            const structured = outcome.structured;

            if (task.kind === 'review') {
                const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                await updateAndEmit({
                    status: 'done',
                    worktreePath: cleanup.worktreePath,
                    cleanupError: cleanup.cleanupError,
                    taskBranch: '',
                    codexSessionId: outcome.codexSessionId || task.codexSessionId,
                    resultSummary: structured?.summary || '审查已完成',
                    notes: structured?.notes ?? null,
                    needsHuman: structured?.needsHuman ?? null
                });
                return;
            }

            // 5. 在 withRepoLock 内检查取消边界 → 标记 committing → 提交改动并创建任务分支
            const commitRes = await commitTaskWorkspace(
                repoPath,
                worktreePath,
                task.taskBranch,
                task.title,
                workspace.untrackedCopiedFiles,
                {
                    beforeLockCheck: this.commitHooks?.beforeLockCheck
                        ? () => this.commitHooks!.beforeLockCheck!(taskId)
                        : undefined,
                    checkCancelled: () => this.cancelling.has(taskId),
                    onBeginCommit: () => {
                        // 同步标记 committing，保证 cancelTask 立即返回 409
                        this.committing.add(taskId);
                        return updateAndEmit({ status: 'committing' }).then(() => {});
                    },
                    duringCommit: this.commitHooks?.duringCommit
                        ? () => this.commitHooks!.duringCommit!(taskId)
                        : undefined
                }
            );

            if (commitRes.cancelledBeforeCommit) {
                const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                await updateAndEmit({
                    status: 'cancelled',
                    worktreePath: cleanup.worktreePath,
                    cleanupError: cleanup.cleanupError,
                    taskBranch: '',
                    codexSessionId: outcome.codexSessionId || task.codexSessionId,
                    error: '任务已取消'
                });
                return;
            }

            if (!commitRes.hasChanges) {
                const cleanup = await this.tryRemoveWorktree(repoPath, worktreePath);
                await updateAndEmit({
                    status: 'done',
                    worktreePath: cleanup.worktreePath,
                    cleanupError: cleanup.cleanupError,
                    taskBranch: '',
                    changedFiles: [],
                    codexSessionId: outcome.codexSessionId || task.codexSessionId,
                    resultSummary: structured?.summary
                        ? `${structured.summary}（未产生代码改动）`
                        : '未产生代码改动',
                    notes: structured?.notes ?? null,
                    needsHuman: structured?.needsHuman ?? null
                });
                this.committing.delete(taskId);
                return;
            }

            await updateAndEmit({
                status: 'done',
                taskBranch: commitRes.taskBranch!,
                changedFiles: commitRes.changedFiles,
                codexSessionId: outcome.codexSessionId || task.codexSessionId,
                cleanupError: null,
                resultSummary: structured?.summary || `已完成修改并生成任务分支 ${commitRes.taskBranch}`,
                notes: structured?.notes ?? null,
                needsHuman: structured?.needsHuman ?? null
            });
            this.committing.delete(taskId);

            try {
                await this.onRepoMutated?.();
            }
            catch (error) {
                console.error('任务完成后广播 repo:update 失败：', error);
            }
        }
        catch (error) {
            const cleanup = worktreePath
                ? await this.tryRemoveWorktree(repoPath, worktreePath)
                : { worktreePath: null, cleanupError: null };
            const message = error instanceof Error ? error.message : '任务执行发生未知错误';
            await updateAndEmit({
                status: this.cancelling.has(taskId) ? 'cancelled' : 'failed',
                worktreePath: cleanup.worktreePath,
                cleanupError: cleanup.cleanupError,
                error: this.cancelling.has(taskId) ? '任务已取消' : message
            }).catch(() => {});
        }
    }
}
