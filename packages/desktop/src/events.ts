import { setTimeout as delay } from 'node:timers/promises';
import type { AgentTask, AppConfigResponse, PreviewInstance, RecentRepoItem, RepoTreeResponse, TaskStatus } from '../../../server/types.js';

type Instance = Pick<PreviewInstance, 'ref' | 'status'>;
type Task = Pick<AgentTask, 'id' | 'title' | 'updatedAt' | 'version' | 'needsHuman' | 'verification'> & {
    status: TaskStatus | 'queued' | 'verified' | 'verify_failed' | 'needs_human' | 'awaiting_approval';
};
export type DesktopCounts = { runningInstances: number; activeTasks: number };
type StreamEvent = { type: string; data: string };

export const MAX_SEEN_NOTIFICATIONS = 500;
export const REFRESH_DEBOUNCE_MS = 300;
export const RECONNECT_BASE_DELAY_MS = 1000;
export const RECONNECT_MAX_DELAY_MS = 15000;
export const RECONNECT_JITTER_RATIO = 0.15;
export const RECONNECT_MAX_JITTER_MS = 1000;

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

export function computeReconnectDelayMs(
    attempt: number,
    random: () => number = Math.random
): number {
    const safeAttempt = Math.max(0, Math.floor(attempt));
    const base = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * (2 ** safeAttempt));
    const rawRand = random();
    const rand = Math.max(0, Math.min(1, Number.isFinite(rawRand) ? rawRand : 0));
    const maxJitter = Math.min(RECONNECT_MAX_JITTER_MS, Math.round(base * RECONNECT_JITTER_RATIO));
    return base + Math.round(maxJitter * rand);
}

export function buildMenuSignature(
    activeRepoPath: string | null | undefined,
    recentRepos: readonly RecentRepoItem[]
): string {
    return `${activeRepoPath ?? ''}|${recentRepos.map(repo => `${repo.path}\0${repo.name}`).join('\n')}`;
}

export function buildCountsSignature(counts: DesktopCounts): string {
    return `${counts.runningInstances}:${counts.activeTasks}`;
}

export function buildTaskStatusSummary(tasks: Iterable<Pick<Task, 'status'>>): string {
    const bucket = new Map<string, number>();
    for (const task of tasks) {
        bucket.set(task.status, (bucket.get(task.status) ?? 0) + 1);
    }
    return [...bucket.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([status, count]) => `${status}=${count}`)
        .join(',');
}

export function createDesktopEventState(options?: { maxSeen?: number }) {
    const maxSeen = Math.max(1, Math.floor(options?.maxSeen ?? MAX_SEEN_NOTIFICATIONS));
    const instances = new Map<string, Instance['status']>();
    const tasks = new Map<string, Task>();
    const seen = new Set<string>();

    function markSeen(key: string) {
        if (seen.has(key)) return;
        seen.add(key);
        while (seen.size > maxSeen) {
            const oldest = seen.values().next().value;
            if (oldest === undefined) break;
            seen.delete(oldest);
        }
    }

    return {
        replaceInstances(snapshot: Instance[]) {
            instances.clear();
            for (const instance of snapshot) instances.set(instance.ref, instance.status);
        },
        replaceTasks(snapshot: Task[]) {
            tasks.clear();
            for (const task of snapshot) {
                tasks.set(task.id, task);
                if (notificationTitle(task)) markSeen(notificationKey(task));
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
            markSeen(key);
            return { title, body: task.title, taskId: task.id };
        },
        counts(): DesktopCounts {
            return {
                runningInstances: [...instances.values()].filter(status => runningStatuses.has(status)).length,
                activeTasks: [...tasks.values()].filter(task => activeStatuses.has(task.status)).length
            };
        },
        taskSummary(): string {
            return buildTaskStatusSummary(tasks.values());
        },
        seenSize(): number {
            return seen.size;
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
    onActiveRepo?: (repoPath: string | null) => void;
    refreshDebounceMs?: number;
    reconnectDelayMs?: (attempt: number) => number;
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}): () => void {
    const controller = new AbortController();
    const { signal } = controller;
    const api = createDesktopApi(origin);
    const get = <T>(url: string) => api<T>(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
    const state = createDesktopEventState();
    const refreshDebounceMs = options.refreshDebounceMs ?? REFRESH_DEBOUNCE_MS;
    const getReconnectDelay = options.reconnectDelayMs ?? (attempt => computeReconnectDelayMs(attempt));
    const sleep = options.sleep ?? ((ms, abortSignal) => delay(ms, undefined, { signal: abortSignal }));

    let lastMenuSignature: string | null = null;
    let lastCountsSignature: string | null = null;
    let lastRefreshSignature: string | null = null;
    let reconnectAttempt = 0;

    function emitRecentReposIfChanged(activeRepoPath: string | null, recentRepos: RecentRepoItem[]) {
        const signature = buildMenuSignature(activeRepoPath, recentRepos);
        if (signature === lastMenuSignature) return;
        lastMenuSignature = signature;
        options.onRecentRepos(recentRepos);
    }

    function emitCountsIfChanged() {
        const nextCounts = state.counts();
        const signature = buildCountsSignature(nextCounts);
        if (signature === lastCountsSignature) return;
        lastCountsSignature = signature;
        options.onCounts(nextCounts);
    }

    async function connect() {
        // 先订阅再读取快照，期间到达的事件会留在流中。
        const response = await fetch(origin + '/api/events', { signal, redirect: 'error' });
        if (!response.ok || !response.body) throw new Error(`无法订阅本机服务事件（HTTP ${response.status}）`);
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        const parse = createSseParser();

        let repoPath: string | null = null;
        let refreshTimer: ReturnType<typeof setTimeout> | null = null;
        let refreshSeq = 0;
        let pendingRepo: RepoTreeResponse | null = null;

        const cancelPendingRefresh = () => {
            if (refreshTimer !== null) {
                clearTimeout(refreshTimer);
                refreshTimer = null;
            }
            refreshSeq += 1;
            pendingRepo = null;
        };

        const runDebouncedRefresh = async (mySeq: number, targetRepo: RepoTreeResponse | null) => {
            try {
                const [current, tasksResult] = await Promise.all([
                    get<AppConfigResponse>('/api/config'),
                    targetRepo?.repoPath
                        ? get<AgentTask[]>('/api/tasks').catch(error => ({ __failed: true as const, error }))
                        : Promise.resolve([] as AgentTask[])
                ]);
                if (signal.aborted || mySeq !== refreshSeq) return;

                const nextRepoPath = current.activeRepoPath ?? null;
                let tasks: AgentTask[] = [];
                if (nextRepoPath) {
                    if (tasksResult && !Array.isArray(tasksResult)) {
                        throw tasksResult.error;
                    }
                    tasks = Array.isArray(tasksResult) ? tasksResult : await get<AgentTask[]>('/api/tasks');
                    if (signal.aborted || mySeq !== refreshSeq) return;
                }

                repoPath = nextRepoPath;
                options.onActiveRepo?.(repoPath);
                if (targetRepo && targetRepo.repoPath === repoPath && targetRepo.instances) {
                    state.replaceInstances(Object.values(targetRepo.instances));
                }
                state.replaceTasks(tasks);

                const nextCounts = state.counts();
                const menuSignature = buildMenuSignature(repoPath, current.recentRepos);
                const countsSignature = buildCountsSignature(nextCounts);
                const refreshSignature = `${repoPath ?? ''}|${menuSignature}|${countsSignature}|${state.taskSummary()}`;
                if (
                    refreshSignature === lastRefreshSignature &&
                    menuSignature === lastMenuSignature &&
                    countsSignature === lastCountsSignature
                ) {
                    return;
                }
                lastRefreshSignature = refreshSignature;

                emitRecentReposIfChanged(repoPath, current.recentRepos);
                emitCountsIfChanged();
            } catch (error) {
                if (!signal.aborted && mySeq === refreshSeq) {
                    options.onError(error);
                }
            }
        };

        const scheduleRepoRefresh = (repo: RepoTreeResponse) => {
            pendingRepo = repo;
            if (refreshTimer !== null) {
                clearTimeout(refreshTimer);
            }
            refreshSeq += 1;
            const mySeq = refreshSeq;
            refreshTimer = setTimeout(() => {
                refreshTimer = null;
                const snapshotRepo = pendingRepo;
                pendingRepo = null;
                void runDebouncedRefresh(mySeq, snapshotRepo);
            }, refreshDebounceMs);
        };

        try {
            const [instances, config] = await Promise.all([
                get<Record<string, PreviewInstance>>('/api/instances'),
                get<AppConfigResponse>('/api/config')
            ]);
            repoPath = config.activeRepoPath ?? null;
            options.onActiveRepo?.(repoPath);
            state.replaceInstances(Object.values(instances));
            state.replaceTasks(repoPath ? await get<AgentTask[]>('/api/tasks') : []);
            lastRefreshSignature = `${repoPath ?? ''}|${buildMenuSignature(repoPath, config.recentRepos)}|${buildCountsSignature(state.counts())}|${state.taskSummary()}`;
            emitRecentReposIfChanged(repoPath, config.recentRepos);
            emitCountsIfChanged();
            // 连接成功并拉取快照后立刻重置指数退避计数
            reconnectAttempt = 0;

            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                for (const event of parse(value)) {
                    switch (event.type) {
                        case 'instance:update':
                            state.updateInstance(JSON.parse(event.data) as PreviewInstance);
                            emitCountsIfChanged();
                            break;
                        case 'task:update': {
                            const notice = state.updateTask(JSON.parse(event.data) as AgentTask);
                            if (notice) options.onNotification(notice);
                            emitCountsIfChanged();
                            break;
                        }
                        case 'repo:update': {
                            const repo = JSON.parse(event.data) as RepoTreeResponse;
                            if (repo.instances) {
                                state.replaceInstances(Object.values(repo.instances));
                                emitCountsIfChanged();
                            }
                            if (repoPath !== repo.repoPath || pendingRepo !== null) {
                                scheduleRepoRefresh(repo);
                            }
                            break;
                        }
                        default:
                            continue;
                    }
                }
            }
        } finally {
            cancelPendingRefresh();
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
            if (signal.aborted) break;
            const waitMs = getReconnectDelay(reconnectAttempt);
            reconnectAttempt += 1;
            await sleep(waitMs, signal).catch(error => {
                if (!signal.aborted) throw error;
            });
        }
    })();
    return () => controller.abort();
}
