import { isTaskAgentId } from './adapters/types.js';
import { redactText } from './providers/redact.js';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { dataHome } from '../store/configStore.js';
import { HttpError } from '../http/errors.js';
import { assertValidTaskTransition, RECOVERABLE_INTERRUPTED_STATUSES } from './stateMachine.js';
import { normalizeVerification, type AgentEventBrief, type AgentTask } from '../types.js';
import { conversationFile, conversationLines } from './conversationFiles.js';

export function validateTaskId(id: unknown): string {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
        throw new HttpError(400, '无效的任务 ID');
    }
    return id;
}

function validateRepoHash(hash: string): string {
    if (!/^[a-f0-9]{12}$/.test(hash)) {
        throw new HttpError(400, '无效的仓库哈希');
    }
    return hash;
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
    try {
        await fs.rename(tmpPath, filePath);
    }
    catch (error) {
        await fs.rm(tmpPath, { force: true }).catch(() => {});
        throw error;
    }
}

interface StoredEventLine {
    ts: string;
    brief: AgentEventBrief;
    raw: string;
}

export interface TaskBranchLink {
    taskId: string;
    sourceRef: string;
}

function normalizeVersion(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? Math.floor(value)
        : 0;
}

function normalizeSeq(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value >= 1
        ? Math.floor(value)
        : undefined;
}

function sortTasksNewestFirst(tasks: AgentTask[]): AgentTask[] {
    return [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

function buildBranchMapFromTasks(tasks: AgentTask[]): Map<string, TaskBranchLink> {
    const map = new Map<string, TaskBranchLink>();
    // tasks 已按创建时间由新到旧排列，同名分支取最新任务
    for (const t of tasks) {
        if (t.taskBranch && t.taskBranch.startsWith('bl/task-') && !map.has(t.taskBranch)) {
            map.set(t.taskBranch, {
                taskId: t.id,
                sourceRef: t.sourceRef
            });
        }
    }
    return map;
}

export class TaskStore {
    private writeChains = new Map<string, Promise<unknown>>();
    private eventSeqs = new Map<string, number>();
    /** 按 `${dataHome()}:${repoHash}` 缓存任务列表与 bl/task-* 分支映射，避免 inspectRepo 重复扫盘 */
    private listCache = new Map<string, AgentTask[]>();
    private branchMapCache = new Map<string, Map<string, TaskBranchLink>>();
    private diskScanCounter = 0;

    get diskScans(): number {
        return this.diskScanCounter;
    }

    private cacheKey(validHash: string): string {
        return `${dataHome()}:${validHash}`;
    }

    private updateCachedTask(validHash: string, task: AgentTask): void {
        const key = this.cacheKey(validHash);
        const existing = this.listCache.get(key);
        if (!existing) {
            // 尚未预热列表缓存时，仅使分支索引失效即可（下次按需扫描）
            this.branchMapCache.delete(key);
            return;
        }
        const idx = existing.findIndex(item => item.id === task.id);
        const nextList = idx === -1
            ? sortTasksNewestFirst([task, ...existing])
            : sortTasksNewestFirst(existing.map((item, i) => (i === idx ? task : item)));
        this.listCache.set(key, nextList);
        this.branchMapCache.set(key, buildBranchMapFromTasks(nextList));
    }

    invalidateCache(repoHash?: string): void {
        if (!repoHash) {
            this.listCache.clear();
            this.branchMapCache.clear();
            return;
        }
        const key = this.cacheKey(validateRepoHash(repoHash));
        this.listCache.delete(key);
        this.branchMapCache.delete(key);
    }

    private enqueueWrite<T>(key: string, fn: () => Promise<T>): Promise<T> {
        const prev = this.writeChains.get(key) ?? Promise.resolve();
        const next = prev.then(fn, fn);
        const cleanup = () => {
            if (this.writeChains.get(key) === next) {
                this.writeChains.delete(key);
            }
        };
        this.writeChains.set(key, next);
        next.then(cleanup, cleanup);
        return next;
    }

    tasksRoot(repoHash: string): string {
        return path.join(dataHome(), 'projects', validateRepoHash(repoHash), 'tasks');
    }

    taskDir(repoHash: string, id: string): string {
        return path.join(this.tasksRoot(repoHash), validateTaskId(id));
    }

    taskFilePath(repoHash: string, id: string): string {
        return path.join(this.taskDir(repoHash, id), 'task.json');
    }

    eventsFilePath(repoHash: string, id: string): string {
        return path.join(this.taskDir(repoHash, id), 'events.jsonl');
    }

    planFilePath(repoHash: string, id: string): string {
        return path.join(this.taskDir(repoHash, id), 'plan.json');
    }

    resultFilePath(repoHash: string, id: string): string {
        return path.join(this.taskDir(repoHash, id), 'result.json');
    }

    async list(repoHash: string, opts: { forceReload?: boolean } = {}): Promise<AgentTask[]> {
        const validHash = validateRepoHash(repoHash);
        const key = this.cacheKey(validHash);
        if (!opts.forceReload) {
            const cached = this.listCache.get(key);
            if (cached) {
                return cached.map(t => ({ ...t }));
            }
        }

        this.diskScanCounter++;
        const root = this.tasksRoot(validHash);
        let dirs: string[];
        try {
            dirs = await fs.readdir(root);
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                this.listCache.set(key, []);
                this.branchMapCache.set(key, new Map());
                return [];
            }
            throw error;
        }
        const tasks: AgentTask[] = [];
        for (const dir of dirs) {
            if (!/^[a-zA-Z0-9_-]{1,64}$/.test(dir))
                continue;
            const task = await this.get(validHash, dir);
            if (task)
                tasks.push(task);
        }
        const sorted = sortTasksNewestFirst(tasks);
        this.listCache.set(key, sorted);
        this.branchMapCache.set(key, buildBranchMapFromTasks(sorted));
        return sorted.map(t => ({ ...t }));
    }

    /**
     * 查询 `bl/task-* -> { taskId, sourceRef }` 映射（走内存缓存，避免 inspectRepo 每次扫盘）。
     */
    async getTaskBranchMap(repoHash: string): Promise<Map<string, TaskBranchLink>> {
        const validHash = validateRepoHash(repoHash);
        const key = this.cacheKey(validHash);
        const cached = this.branchMapCache.get(key);
        if (cached) {
            return new Map(cached);
        }
        await this.list(validHash);
        return new Map(this.branchMapCache.get(key) ?? []);
    }

    async get(repoHash: string, id: string): Promise<AgentTask | null> {
        const file = this.taskFilePath(repoHash, id);
        try {
            const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as AgentTask;
            const normalizedVerification = parsed.verification !== undefined
                ? normalizeVerification(parsed.verification)
                : undefined;
            const agent = isTaskAgentId(parsed.agent) ? parsed.agent : 'codex';
            const agentSessionId = parsed.agentSessionId ?? parsed.codexSessionId;
            const agentPid = parsed.agentPid !== undefined ? parsed.agentPid : parsed.codexPid;
            return {
                ...parsed, agent, agentSessionId, agentPid,
                ...(agent === 'codex' && { codexSessionId: agentSessionId, codexPid: agentPid }),
                ...(normalizedVerification !== undefined ? { verification: normalizedVerification } : {}),
                version: normalizeVersion(parsed.version)
            };
        }
        catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ENOENT' || error instanceof SyntaxError)
                return null;
            throw error;
        }
    }

    async require(hash: string, id: string): Promise<AgentTask> {
        const task = await this.get(hash, id);
        if (!task) throw new HttpError(404, `任务「${id}」不存在`);
        return task;
    }

    async create(task: AgentTask): Promise<AgentTask> {
        const validHash = validateRepoHash(task.repoHash);
        const validId = validateTaskId(task.id);
        return this.enqueueWrite(`${this.cacheKey(validHash)}:${validId}`, async () => {
            const saved: AgentTask = {
                ...task,
                version: Math.max(1, normalizeVersion(task.version)),
                timeline: task.timeline ?? [{ ts: task.createdAt, status: task.status }]
            };
            await writeJsonAtomic(this.taskFilePath(validHash, validId), saved);
            this.updateCachedTask(validHash, saved);
            return saved;
        });
    }

    async update(
        repoHash: string,
        id: string,
        patch: Partial<AgentTask> | ((current: AgentTask) => AgentTask),
        options: { timelineMessage?: string } = {}
    ): Promise<AgentTask> {
        const validHash = validateRepoHash(repoHash);
        const validId = validateTaskId(id);
        return this.enqueueWrite(`${this.cacheKey(validHash)}:${validId}`, async () => {
            const current = await this.get(validHash, validId);
            if (!current) {
                throw new HttpError(404, `任务「${validId}」不存在`);
            }
            const nextVersion = normalizeVersion(current.version) + 1;
            const now = new Date().toISOString();
            const nextBase: AgentTask = typeof patch === 'function'
                ? patch(current)
                : {
                    ...current,
                    ...patch,
                    updatedAt: now
                };

            if (nextBase.agent === 'codex') {
                // 旧调用方仍可只写 codex 字段。两套名称在内存、事件和磁盘中指向同一轮次。
                const id = nextBase.agentSessionId === current.agentSessionId ? nextBase.codexSessionId : nextBase.agentSessionId;
                const pid = nextBase.agentPid === current.agentPid ? nextBase.codexPid : nextBase.agentPid;
                Object.assign(nextBase, { agentSessionId: id, codexSessionId: id, agentPid: pid, codexPid: pid });
            }

            // 显式状态机强校验：任何跨状态持久化都必须通过 TASK_TRANSITIONS 迁移表
            if (nextBase.status !== current.status) {
                assertValidTaskTransition(validId, current.status, nextBase.status);
            }

            let timeline = nextBase.timeline ?? current.timeline ?? [];
            if (nextBase.status !== current.status || options.timelineMessage) {
                timeline = [
                    ...timeline,
                    {
                        ts: nextBase.updatedAt || now,
                        status: nextBase.status,
                        ...(options.timelineMessage ? { message: options.timelineMessage } : {})
                    }
                ];
            }

            const next: AgentTask = {
                ...nextBase,
                timeline,
                version: nextVersion
            };
            await writeJsonAtomic(this.taskFilePath(validHash, validId), next);
            this.updateCachedTask(validHash, next);
            return next;
        });
    }

    async appendEvent(repoHash: string, id: string, rawLine: string, brief: AgentEventBrief): Promise<AgentEventBrief> {
        const validHash = validateRepoHash(repoHash);
        const validId = validateTaskId(id);
        const seqKey = `${this.cacheKey(validHash)}:${validId}`;
        return this.enqueueWrite(`events:${seqKey}`, async () => {
            const file = this.eventsFilePath(validHash, validId);
            let currentSeq = this.eventSeqs.get(seqKey);
            if (currentSeq === undefined) {
                const existing = await this.readEvents(validHash, validId);
                currentSeq = existing.reduce((max, ev) => Math.max(max, normalizeSeq(ev.seq) ?? 0), 0);
            }
            const seq = currentSeq + 1;
            this.eventSeqs.set(seqKey, seq);

            const sequencedBrief: AgentEventBrief = {
                ...brief, text: redactText(brief.text),
                seq
            };
            await fs.mkdir(path.dirname(file), { recursive: true });
            const record: StoredEventLine = {
                ts: sequencedBrief.ts,
                brief: sequencedBrief,
                raw: redactText(rawLine)
            };
            await fs.appendFile(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
            return sequencedBrief;
        });
    }

    async readEvents(repoHash: string, id: string, limits?: { input: number; output: number; line: number }): Promise<AgentEventBrief[]> {
        const file = this.eventsFilePath(repoHash, id);
        const info = await conversationFile(file);
        if (!info) return [];
        const bounds = limits ?? { input: Infinity, output: Infinity, line: Infinity };
        const lines = conversationLines(info, bounds);
        return this.parseEvents(lines, !limits).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return [];
            throw error;
        });
    }

    private async parseEvents(lines: AsyncIterable<{ text: string }>, legacyTimeFallback: boolean) {
        const events: AgentEventBrief[] = [];
        let fallbackSeq = 0;
        for await (const { text } of lines) {
            const trimmed = text.trim();
            if (!trimmed) continue;
            fallbackSeq++;
            let parsed: Partial<StoredEventLine> | null = null;
            try { parsed = JSON.parse(trimmed); }
            catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
            }
            if (parsed?.brief && typeof parsed.brief.kind === 'string' && typeof parsed.brief.text === 'string') {
                const seq = normalizeSeq(parsed.brief.seq) ?? fallbackSeq;
                fallbackSeq = Math.max(fallbackSeq, seq);
                events.push({ ...parsed.brief, seq });
            } else {
                events.push({
                    seq: fallbackSeq,
                    ts: typeof parsed?.ts === 'string' ? parsed.ts : legacyTimeFallback ? new Date().toISOString() : '',
                    kind: 'status',
                    text: trimmed
                });
            }
        }
        return events;
    }

    /**
     * 服务启动时恢复：将遗留为 planning / running / committing / verifying 状态的任务标记为 interrupted，
     * 避免服务意外重启后任务永久卡在运行中。
     */
    async recoverInterrupted(targetRepoHash?: string): Promise<number> {
        const projectsRoot = path.join(dataHome(), 'projects');
        let repoHashes: string[];
        if (targetRepoHash) {
            repoHashes = [validateRepoHash(targetRepoHash)];
        }
        else {
            try {
                repoHashes = (await fs.readdir(projectsRoot)).filter(name => /^[a-f0-9]{12}$/.test(name));
            }
            catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT')
                    return 0;
                throw error;
            }
        }

        let recovered = 0;
        const now = new Date().toISOString();
        for (const hash of repoHashes) {
            const tasks = await this.list(hash, { forceReload: true });
            for (const task of tasks) {
                if (RECOVERABLE_INTERRUPTED_STATUSES.has(task.status)) {
                    await this.enqueueWrite(`${this.cacheKey(hash)}:${task.id}`, async () => {
                        const latest = await this.get(hash, task.id);
                        if (!latest || !RECOVERABLE_INTERRUPTED_STATUSES.has(latest.status))
                            return;
                        assertValidTaskTransition(task.id, latest.status, 'interrupted');
                        const nextTask: AgentTask = {
                            ...latest,
                            status: 'interrupted',
                            // 安全底线：重启恢复时只要 worktreePath 存在，一律设为 false（无论是否记录 codexPid）
                            processExitConfirmed: latest.worktreePath ? false : true,
                            error: '服务重启，任务已中断',
                            timeline: [
                                ...(latest.timeline ?? []),
                                { ts: now, status: 'interrupted', message: '服务重启，任务已中断' }
                            ],
                            version: normalizeVersion(latest.version) + 1,
                            updatedAt: now
                        };
                        await writeJsonAtomic(this.taskFilePath(hash, task.id), nextTask);
                        this.updateCachedTask(hash, nextTask);
                        recovered++;
                    });
                }
            }
        }
        return recovered;
    }
}
