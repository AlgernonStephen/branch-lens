import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ConfigStore, dataHome } from './store/configStore.js';
import { git, inspectRepo, repoHash, resolveRefToSha } from './git/tree.js';
import { InstancePool } from './runner/pool.js';
import { buildAllowedParentOrigins } from './runner/proxy.js';
import { RepoSessionStore } from './runner/sessionStore.js';
import { analyzeBranchEvolution, loadCachedBranchAnalyses } from './ai/branchAnalysis.js';
import { createEventBus, type BusEvent, type EventBus } from './events/bus.js';
import { TaskStore } from './agent/taskStore.js';
import { CodexAdapter, type AgentAdapter } from './agent/adapters/codex.js';
import { TaskRunner, type TaskCommitHooks, type TaskRunnerOptions } from './agent/taskRunner.js';
import type { SquashAcceptOptions } from './agent/taskWorkspace.js';
import type { AnnotateForVerifyFn, DiscoverRoutesForVerifyFn } from './agent/verify.js';
import type { HygieneTestHooks } from './git/hygiene.js';
import { generateMcpToken } from './mcp/runtime.js';
import type { TerminateProcessTreeOptions } from './core/processTree.js';
import type { capturePage } from './ai/capture.js';
import type { BranchAnalysis, RepoTreeResponse } from './types.js';

export function snapshotFolder(ref: string, sha: string): string {
    const safeRef = ref.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    const refHash = createHash('sha256').update(ref).digest('hex').slice(0, 8);
    return `${safeRef}_${refHash}_${sha.startsWith('working-') ? sha : sha.slice(0, 7)}`;
}

async function latestSummaries(hash: string): Promise<Map<string, string>> {
    const root = path.join(dataHome(), 'cache', hash);
    let folders: string[];
    try {
        folders = await fs.readdir(root);
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
            return new Map();
        throw error;
    }
    const latest = new Map<string, {
        date: number;
        summary: string;
    }>();
    for (const folder of folders) {
        if (!/^[a-f0-9]{16}$/.test(folder))
            continue;
        try {
            const result = JSON.parse(await fs.readFile(path.join(root, folder, 'result.json'), 'utf8'));
            if (typeof result.targetRef !== 'string' || typeof result.targetSha !== 'string' || typeof result.summary !== 'string')
                continue;
            const date = Date.parse(result.createdAt);
            if (!Number.isFinite(date))
                continue;
            const key = JSON.stringify([result.targetRef, result.targetSha]);
            if (!latest.has(key) || latest.get(key)!.date < date)
                latest.set(key, { date, summary: result.summary });
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError))
                throw error;
        }
    }
    return new Map([...latest].map(([key, value]) => [key, value.summary]));
}

export interface AppContextOptions {
    serverPort: number;
    devMode?: boolean;
    extraOrigins?: string;
    webRootDir?: string;
    codexAdapter?: AgentAdapter;
    taskMaxConcurrent?: number;
    taskTimeoutMs?: number;
    taskCancelGraceMs?: number;
    taskCreateWorktreeFn?: TaskRunnerOptions['createWorktreeFn'];
    taskRemoveWorktreeFn?: TaskRunnerOptions['removeWorktreeFn'];
    taskProbeProcessFn?: TaskRunnerOptions['probeProcessFn'];
    taskVerifyAnnotateFn?: AnnotateForVerifyFn;
    taskVerifyDiscoverRoutesFn?: DiscoverRoutesForVerifyFn;
    taskVerifyCheckOtherRoutes?: boolean;
    taskCommitHooks?: TaskCommitHooks;
    taskSquashAcceptOptions?: SquashAcceptOptions;
    taskHygieneHooks?: HygieneTestHooks;
    /** `/api/mcp/*` 鉴权令牌，未传入时自动使用 crypto.randomBytes(32) 生成 */
    mcpToken?: string;
    /** 测试注入钩子：替代真实 Playwright 截图 */
    mcpCapturePageFn?: typeof capturePage;
    /** 测试注入钩子：覆盖 InstancePool 进程树终止实现（如注入预览进程终止失败或调整宽限期） */
    poolTerminateOptions?: Omit<TerminateProcessTreeOptions, 'initialSignal'>;
    /** 测试注入钩子：覆盖 InstancePool 端口分配器（如模拟 EADDRINUSE 竞争后自动重试） */
    poolAllocatePortFn?: () => Promise<number>;
}

export interface AppContext {
    store: ConfigStore;
    sessionStore: RepoSessionStore;
    pool: InstancePool;
    bus: EventBus;
    taskStore: TaskStore;
    codexAdapter: AgentAdapter;
    taskRunner: TaskRunner;
    mcpToken: string;
    mcpCapturePageFn?: typeof capturePage;
    webRootDir?: string;
    emit: (type: BusEvent['type'], data: unknown) => void;
    repo: () => Promise<string>;
    tree: (triggerAutoAnalyze?: boolean, forceRefresh?: boolean) => Promise<RepoTreeResponse>;
    runAnalysisBatch: (
        repoPath: string,
        t: RepoTreeResponse,
        targetRefs: string[],
        forceRefresh: boolean,
        gen: number
    ) => Promise<BranchAnalysis[]>;
    getRepoGeneration: () => number;
    bumpRepoGeneration: () => number;
    setCachedBranchThumbnail: (repoPath: string, ref: string, thumbnailUrl: string) => void;
}

export function createAppContext(options: AppContextOptions): AppContext {
    const serverPort = options?.serverPort;
    if (typeof serverPort !== 'number' || !Number.isInteger(serverPort) || serverPort < 1 || serverPort > 65535) {
        throw new Error('必须提供实际监听端口');
    }
    const allowedParentOrigins = buildAllowedParentOrigins(serverPort, {
        devMode: options.devMode,
        extraOrigins: options.extraOrigins
    });
    const store = new ConfigStore();
    const sessionStore = new RepoSessionStore();
    const pool = new InstancePool(
        sessionStore,
        allowedParentOrigins,
        options.poolTerminateOptions,
        options.poolAllocatePortFn,
        async hash => Object.entries((await store.read()).repoConfigs).find(([root]) => repoHash(root) === hash)?.[1]
    );
    const bus = createEventBus();
    const taskStore = new TaskStore();
    const codexAdapter = options.codexAdapter ?? new CodexAdapter();
    const mcpToken = options.mcpToken || generateMcpToken();
    let repoGeneration = 0;
    const inFlightAnalysis = new Map<string, Promise<BranchAnalysis | null>>();
    const treeCache = new Map<string, { data: RepoTreeResponse; workingSha?: string; ts: number }>();
    const treeInFlight = new Map<string, Promise<RepoTreeResponse>>();

    const emit = (type: BusEvent['type'], data: unknown) => {
        bus.emit({ type, data });
    };

    const poolEvents = [
        'instance:update',
        'instance:log',
        'session:update'
    ] as const;
    for (const type of poolEvents) {
        pool.on(type, data => emit(type, data));
    }

    const repo = async () => {
        const c = await store.public();
        if (!c.activeRepoPath)
            throw new Error('尚未选择仓库');
        return c.activeRepoPath;
    };

    const runAnalysisBatch = async (
        repoPath: string,
        t: RepoTreeResponse,
        targetRefs: string[],
        forceRefresh: boolean,
        gen: number
    ): Promise<BranchAnalysis[]> => {
        const results: BranchAnalysis[] = [];
        const queue: string[] = [];
        const awaitedPromises: Promise<BranchAnalysis | null>[] = [];
        for (const ref of targetRefs) {
            const b = t.branches.find(x => x.ref === ref);
            if (!b) continue;
            const k = `${t.repoHash}:${b.ref}:${b.sha}`;
            const existing = inFlightAnalysis.get(k);
            if (!forceRefresh && existing) {
                awaitedPromises.push(existing);
            }
            else {
                queue.push(ref);
            }
        }
        const total = queue.length;
        let done = 0;
        let cursor = 0;
        const concurrency = Math.min(4, Math.max(1, total));
        const worker = async () => {
            while (cursor < total) {
                if (gen !== repoGeneration) return;
                const ref = queue[cursor++];
                const branch = t.branches.find(b => b.ref === ref);
                if (!branch) continue;
                const key = `${t.repoHash}:${branch.ref}:${branch.sha}`;
                emit('analysis:update', {
                    ref,
                    status: 'analyzing',
                    message: `AI 正在分析 (${Math.min(done + 1, total)}/${total})：${branch.label}`
                });
                const task = (async (): Promise<BranchAnalysis | null> => {
                    try {
                        const analysis = await analyzeBranchEvolution(repoPath, branch, t.branches, t.baseBranch, store, forceRefresh);
                        done++;
                        branch.aiAnalysis = analysis;
                        branch.aiSummary = analysis.summary;
                        emit('analysis:update', {
                            ref,
                            status: 'ok',
                            analysis,
                            message: done >= total ? '' : `已完成 AI 分析 (${done}/${total})：${branch.label}`
                        });
                        return analysis;
                    }
                    catch (e) {
                        done++;
                        emit('analysis:update', {
                            ref,
                            status: 'error',
                            error: e instanceof Error ? e.message : '分析失败',
                            message: done >= total ? '' : `分析失败 (${done}/${total})：${branch.label}`
                        });
                        return null;
                    }
                    finally {
                        inFlightAnalysis.delete(key);
                    }
                })();
                inFlightAnalysis.set(key, task);
                const analysis = await task;
                if (analysis) results.push(analysis);
            }
        };
        if (total > 0) {
            await Promise.all(Array.from({ length: concurrency }, () => worker()));
        }
        if (awaitedPromises.length > 0) {
            const awaited = await Promise.all(awaitedPromises);
            for (const item of awaited) {
                if (item) results.push(item);
            }
        }
        return results;
    };

    const scheduleAutoAnalyze = async (repoPath: string, t: RepoTreeResponse, gen: number) => {
        const ai = await store.effectiveAi();
        if (ai.provider === 'none' || !ai.apiKey || ai.autoAnalyzeNewBranches === false) return;
        const pending = t.branches
            .filter(b => !b.isBase && !b.aiAnalysis?.aiPowered)
            .map(b => b.ref);
        if (pending.length === 0) return;
        void runAnalysisBatch(repoPath, t, pending, false, gen).catch(() => {});
    };

    const hydrateTreeMeta = async (r: string, t: RepoTreeResponse, workingShaOverride?: string) => {
        t.instances = Object.fromEntries(pool.instances);
        const [summaries, analyses] = await Promise.all([
            latestSummaries(t.repoHash),
            loadCachedBranchAnalyses(t.repoHash)
        ]);
        let computedWorkingSha = workingShaOverride;
        await Promise.all(t.branches.map(async (b) => {
            const sha = b.isWorkingTree
                ? (computedWorkingSha ?? (computedWorkingSha = await resolveRefToSha(r, b.ref)))
                : b.sha;
            const folder = snapshotFolder(b.ref, sha);
            const key = JSON.stringify([b.ref, sha]);
            b.aiAnalysis = analyses.get(key) || null;
            b.aiSummary = b.aiAnalysis?.summary || summaries.get(key) || null;
            try {
                await fs.access(path.join(dataHome(), 'snapshots', t.repoHash, folder, 'thumbnail.png'));
                b.thumbnailUrl = `/api/assets/snapshots/${t.repoHash}/${folder}/thumbnail.png`;
            }
            catch (e) {
                if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
                    throw e;
                b.thumbnailUrl = null;
            }
        }));
        return { tree: t, workingSha: computedWorkingSha };
    };

    const buildTreeFresh = async (r: string, triggerAutoAnalyze = true) => {
        const existing = treeInFlight.get(r);
        if (existing) {
            const data = await existing;
            data.instances = Object.fromEntries(pool.instances);
            return data;
        }
        const task = (async () => {
            const [c, root] = await Promise.all([
                store.public(),
                git(r, 'rev-parse', '--show-toplevel')
            ]);
            const taskBranchMap = await taskStore.getTaskBranchMap(repoHash(root));
            const t = await inspectRepo(r, c.repoConfig.baseBranch, undefined, taskBranchMap);
            const recent = c.recentRepos.find(item => item.path === t.repoPath);
            if (recent?.name) t.repoName = recent.name;
            const { workingSha } = await hydrateTreeMeta(r, t);
            treeCache.set(r, { data: t, workingSha, ts: Date.now() });
            if (triggerAutoAnalyze)
                void scheduleAutoAnalyze(r, t, repoGeneration);
            return t;
        })().finally(() => treeInFlight.delete(r));
        treeInFlight.set(r, task);
        return task;
    };

    const tree = async (triggerAutoAnalyze = true, forceRefresh = false) => {
        const r = await repo();
        const cached = treeCache.get(r);
        if (!forceRefresh && cached && Date.now() - cached.ts < 5 * 60 * 1000) {
            await hydrateTreeMeta(r, cached.data, cached.workingSha);
            if (Date.now() - cached.ts > 60000) {
                // 超过 60s 时后台静默更新 Git 拓扑，前台 0 阻塞毫秒秒出
                void buildTreeFresh(r, triggerAutoAnalyze)
                    .then(fresh => emit('repo:update', fresh))
                    .catch(() => {});
            }
            else if (triggerAutoAnalyze) {
                void scheduleAutoAnalyze(r, cached.data, repoGeneration);
            }
            return cached.data;
        }
        return buildTreeFresh(r, triggerAutoAnalyze);
    };

    const taskRunner = new TaskRunner({
        store,
        taskStore,
        bus,
        adapter: codexAdapter,
        pool,
        sessionStore,
        maxConcurrent: options.taskMaxConcurrent,
        timeoutMs: options.taskTimeoutMs,
        cancelGraceMs: options.taskCancelGraceMs,
        createWorktreeFn: options.taskCreateWorktreeFn,
        removeWorktreeFn: options.taskRemoveWorktreeFn,
        probeProcessFn: options.taskProbeProcessFn,
        verifyAnnotateFn: options.taskVerifyAnnotateFn,
        verifyDiscoverRoutesFn: options.taskVerifyDiscoverRoutesFn,
        verifyCheckOtherRoutes: options.taskVerifyCheckOtherRoutes,
        commitHooks: options.taskCommitHooks,
        squashAcceptOptions: options.taskSquashAcceptOptions,
        hygieneHooks: options.taskHygieneHooks,
        onRepoMutated: async () => {
            const fresh = await tree(false, true);
            emit('repo:update', fresh);
        }
    });
    // 服务启动时恢复遗留的 running/planning 任务为 interrupted（由 TaskRunner 单次去重，且在新任务创建前保证完成）
    void taskRunner.ensureRecovered();

    return {
        store,
        sessionStore,
        pool,
        bus,
        taskStore,
        codexAdapter,
        taskRunner,
        mcpToken,
        mcpCapturePageFn: options.mcpCapturePageFn,
        webRootDir: options?.webRootDir,
        emit,
        repo,
        tree,
        runAnalysisBatch,
        getRepoGeneration: () => repoGeneration,
        bumpRepoGeneration: () => ++repoGeneration,
        setCachedBranchThumbnail: (repoPath: string, ref: string, thumbnailUrl: string) => {
            const cachedNode = treeCache.get(repoPath)?.data.branches.find(b => b.ref === ref);
            if (cachedNode) cachedNode.thumbnailUrl = thumbnailUrl;
        }
    };
}
