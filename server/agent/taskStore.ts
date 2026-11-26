import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { dataHome } from '../store/configStore.js';
import { HttpError } from '../http/errors.js';
import type { AgentEventBrief, AgentTask } from '../types.js';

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

export class TaskStore {
    private writeChains = new Map<string, Promise<unknown>>();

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

    resultFilePath(repoHash: string, id: string): string {
        return path.join(this.taskDir(repoHash, id), 'result.json');
    }

    async list(repoHash: string): Promise<AgentTask[]> {
        const root = this.tasksRoot(repoHash);
        let dirs: string[];
        try {
            dirs = await fs.readdir(root);
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT')
                return [];
            throw error;
        }
        const tasks: AgentTask[] = [];
        for (const dir of dirs) {
            if (!/^[a-zA-Z0-9_-]{1,64}$/.test(dir))
                continue;
            const task = await this.get(repoHash, dir);
            if (task)
                tasks.push(task);
        }
        tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
        return tasks;
    }

    async get(repoHash: string, id: string): Promise<AgentTask | null> {
        const file = this.taskFilePath(repoHash, id);
        try {
            return JSON.parse(await fs.readFile(file, 'utf8')) as AgentTask;
        }
        catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ENOENT' || error instanceof SyntaxError)
                return null;
            throw error;
        }
    }

    async create(task: AgentTask): Promise<AgentTask> {
        validateRepoHash(task.repoHash);
        validateTaskId(task.id);
        await writeJsonAtomic(this.taskFilePath(task.repoHash, task.id), task);
        return task;
    }

    async update(
        repoHash: string,
        id: string,
        patch: Partial<AgentTask> | ((current: AgentTask) => AgentTask)
    ): Promise<AgentTask> {
        const validHash = validateRepoHash(repoHash);
        const validId = validateTaskId(id);
        return this.enqueueWrite(`${validHash}:${validId}`, async () => {
            const current = await this.get(validHash, validId);
            if (!current) {
                throw new HttpError(404, `任务「${validId}」不存在`);
            }
            const next: AgentTask = typeof patch === 'function'
                ? patch(current)
                : {
                    ...current,
                    ...patch,
                    updatedAt: new Date().toISOString()
                };
            await writeJsonAtomic(this.taskFilePath(validHash, validId), next);
            return next;
        });
    }

    async appendEvent(repoHash: string, id: string, rawLine: string, brief: AgentEventBrief): Promise<void> {
        const file = this.eventsFilePath(repoHash, id);
        await fs.mkdir(path.dirname(file), { recursive: true });
        const record: StoredEventLine = {
            ts: brief.ts,
            brief,
            raw: rawLine
        };
        await fs.appendFile(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    }

    async readEvents(repoHash: string, id: string): Promise<AgentEventBrief[]> {
        const file = this.eventsFilePath(repoHash, id);
        let raw: string;
        try {
            raw = await fs.readFile(file, 'utf8');
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT')
                return [];
            throw error;
        }
        const events: AgentEventBrief[] = [];
        for (const line of raw.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed)
                continue;
            try {
                const parsed = JSON.parse(trimmed) as Partial<StoredEventLine>;
                if (parsed.brief && typeof parsed.brief.kind === 'string' && typeof parsed.brief.text === 'string') {
                    events.push(parsed.brief);
                }
                else {
                    events.push({
                        ts: typeof parsed.ts === 'string' ? parsed.ts : new Date().toISOString(),
                        kind: 'status',
                        text: trimmed
                    });
                }
            }
            catch {
                events.push({
                    ts: new Date().toISOString(),
                    kind: 'status',
                    text: trimmed
                });
            }
        }
        return events;
    }

    /**
     * 服务启动时恢复：将遗留为 running / planning 状态的任务标记为 interrupted，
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
            const tasks = await this.list(hash);
            for (const task of tasks) {
                if (task.status === 'running' || task.status === 'planning' || task.status === 'committing') {
                    await this.enqueueWrite(`${hash}:${task.id}`, async () => {
                        const latest = await this.get(hash, task.id);
                        if (!latest || (latest.status !== 'running' && latest.status !== 'planning' && latest.status !== 'committing'))
                            return;
                        await writeJsonAtomic(this.taskFilePath(hash, task.id), {
                            ...latest,
                            status: 'interrupted',
                            // 若崩溃前已启动 Codex 子进程，恢复为 interrupted 时尚未确认进程退出，留给 /cleanup 重新探测
                            processExitConfirmed: latest.codexPid ? false : (latest.processExitConfirmed ?? true),
                            error: '服务重启，任务已中断',
                            updatedAt: now
                        } satisfies AgentTask);
                        recovered++;
                    });
                }
            }
        }
        return recovered;
    }
}
