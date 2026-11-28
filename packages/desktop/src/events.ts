import { setTimeout as delay } from 'node:timers/promises';
import type { AgentTask, AppConfigResponse, PreviewInstance, RecentRepoItem, RepoTreeResponse, TaskStatus } from '../../../server/types.js';

type Instance = Pick<PreviewInstance, 'ref' | 'status'>;
type Task = Pick<AgentTask, 'id' | 'title' | 'updatedAt' | 'version' | 'needsHuman' | 'verification'> & {
    status: TaskStatus | 'queued' | 'verified' | 'verify_failed' | 'needs_human' | 'awaiting_approval';
};
export type DesktopCounts = { runningInstances: number; activeTasks: number };
type StreamEvent = { type: string; data: string };

const runningStatuses = new Set<Instance['status']>(['preparing', 'installing', 'starting', 'ready']);
// 现有服务把排队中的任务记作 draft，将提交阶段单列为 committing。
const activeStatuses = new Set<Task['status']>(['queued', 'draft', 'planning', 'running', 'committing', 'verifying']);
const taskMessages: Partial<Record<Task['status'], string>> = {
    done: '任务已完成',
    verified: '任务已通过验证',
    verify_failed: '任务验证未通过',
    failed: '任务失败',
    needs_human: '任务需要人工处理',
    awaiting_approval: '任务方案等待确认',
    awaiting: '任务方案等待确认'
};

function notificationTitle(task: Task): string | undefined {
    if (task.status === 'done') {
        if (task.needsHuman) return taskMessages.needs_human;
        const verification = task.verification;
        if (verification && 'passed' in verification && !verification.skipped && verification.passed !== null) {
            return verification.passed ? taskMessages.verified : taskMessages.verify_failed;
        }
    }
    return taskMessages[task.status];
}

function notificationKey(task: Task) {
    return `${task.id}:${task.status}:${task.updatedAt}`;
}

export function createDesktopEventState() {
    const instances = new Map<string, Instance['status']>();
    const tasks = new Map<string, Task>();
    const seen = new Set<string>();
    return {
        replaceInstances(snapshot: Instance[]) {
            instances.clear();
            for (const instance of snapshot) instances.set(instance.ref, instance.status);
        },
        replaceTasks(snapshot: Task[]) {
            tasks.clear();
            for (const task of snapshot) {
                tasks.set(task.id, task);
                if (notificationTitle(task)) seen.add(notificationKey(task));
            }
        },
        updateInstance(instance: Instance) {
            instances.set(instance.ref, instance.status);
        },
        updateTask(task: Task) {
            const previous = tasks.get(task.id);
            if (previous && (task.version !== undefined && previous.version !== undefined
                ? task.version < previous.version
                : task.updatedAt < previous.updatedAt)) return;

            tasks.set(task.id, task);
            const title = notificationTitle(task);
            const key = notificationKey(task);
            if (!title || seen.has(key)) return;
            seen.add(key);
            return { title, body: task.title, taskId: task.id };
        },
        counts(): DesktopCounts {
            return {
                runningInstances: [...instances.values()].filter(status => runningStatuses.has(status)).length,
                activeTasks: [...tasks.values()].filter(task => activeStatuses.has(task.status)).length
            };
        }
    };
}

export function createSseParser() {
    let pending = '';
    return (chunk: string): StreamEvent[] => {
        const frames = (pending + chunk).split(/\r?\n\r?\n/);
        pending = frames.pop()!;
        return frames.flatMap(frame => {
            let type = 'message';
            const data: string[] = [];
            for (const line of frame.split(/\r?\n/)) {
                if (line.startsWith('event:')) type = line.slice(6).trimStart();
                if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
            }
            return data.length ? [{ type, data: data.join('\n') }] : [];
        });
    };
}

export function createDesktopApi(origin: string) {
    return async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
        const response = await fetch(origin + endpoint, {
            signal: AbortSignal.timeout(15000), ...options, redirect: 'error'
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || `本机服务请求失败（HTTP ${response.status}）`);
        return body as T;
    };
}

export function subscribeDesktopEvents(origin: string, options: {
    onCounts: (counts: DesktopCounts) => void;
    onRecentRepos: (repos: RecentRepoItem[]) => void;
    onNotification: (notification: { title: string; body: string; taskId: string }) => void;
    onError: (error: unknown) => void;
}): () => void {
    const controller = new AbortController();
    const { signal } = controller;
    const api = createDesktopApi(origin);
    const get = <T>(url: string) => api<T>(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
    const state = createDesktopEventState();

    async function connect() {
        // 先订阅再读取快照，期间到达的事件会留在流中。
        const response = await fetch(origin + '/api/events', { signal, redirect: 'error' });
        if (!response.ok || !response.body) throw new Error(`无法订阅本机服务事件（HTTP ${response.status}）`);
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        const parse = createSseParser();
        try {
            const [instances, config] = await Promise.all([
                get<Record<string, PreviewInstance>>('/api/instances'), get<AppConfigResponse>('/api/config')
            ]);
            let repoPath = config.activeRepoPath;
            state.replaceInstances(Object.values(instances));
            state.replaceTasks(repoPath ? await get<AgentTask[]>('/api/tasks') : []);
            options.onRecentRepos(config.recentRepos);
            options.onCounts(state.counts());

            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                for (const event of parse(value)) {
                    switch (event.type) {
                        case 'instance:update':
                            state.updateInstance(JSON.parse(event.data) as PreviewInstance);
                            break;
                        case 'task:update': {
                            const notice = state.updateTask(JSON.parse(event.data) as AgentTask);
                            if (notice) options.onNotification(notice);
                            break;
                        }
                        case 'repo:update': {
                            const repo = JSON.parse(event.data) as RepoTreeResponse;
                            if (repoPath === repo.repoPath) continue;
                            const current = await get<AppConfigResponse>('/api/config');
                            if (current.activeRepoPath !== repo.repoPath) continue;
                            repoPath = repo.repoPath;
                            state.replaceInstances(Object.values(repo.instances));
                            state.replaceTasks(await get<AgentTask[]>('/api/tasks'));
                            options.onRecentRepos(current.recentRepos);
                            break;
                        }
                        default:
                            continue;
                    }
                    options.onCounts(state.counts());
                }
            }
        } finally {
            if (!signal.aborted) await reader.cancel();
            reader.releaseLock();
        }
    }

    void (async () => {
        while (!signal.aborted) {
            try {
                await connect();
            } catch (error) {
                if (!signal.aborted) options.onError(error);
            }
            await delay(1000, undefined, { signal }).catch(error => {
                if (!signal.aborted) throw error;
            });
        }
    })();
    return () => controller.abort();
}
