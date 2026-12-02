import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ConfigStore, dataHome } from './store/configStore.js';
import { drainChronicleJobs } from './store/chronicleStore.js';
import { branchHeadsSignature, git, inspectRepo, mapLimit, repoHash, resolveRefToSha, snapshotFolder } from './git/tree.js';
import { InstancePool, type PoolDepsOptions } from './runner/pool.js';
import { buildAllowedParentOrigins, parseExtraParentOrigins } from './runner/proxy.js';
import { RepoSessionStore } from './runner/sessionStore.js';
import { analyzeBranchEvolution, branchAnalysisSettings, loadCachedBranchAnalyses, localNodeAnalysis } from './ai/branchAnalysis.js';
import { isAiConfigured } from './ai/apiConfig.js';
import { resolveBranchReport } from './store/branchReportStore.js';
import { agentOnlyReason, reportBranchAnalysis } from './ai/reportAnalysis.js';
import { createEventBus, type BusEvent, type EventBus } from './events/bus.js';
import { TaskStore } from './agent/taskStore.js';
import { TERMINAL_TASK_STATUSES } from './agent/stateMachine.js';
import { AgentAdapterRegistry } from './agent/adapters/registry.js';
import type { AgentAdapter, AgentAdapterInput } from './agent/adapters/types.js';
import { TaskRunner, type TaskCommitHooks, type TaskRunnerOptions } from './agent/taskRunner.js';
import type { SquashAcceptOptions } from './agent/taskWorkspace.js';
import type { AnnotateForVerifyFn, DiscoverRoutesForVerifyFn } from './agent/verify.js';
import type { HygieneTestHooks } from './git/hygiene.js';
import { generateMcpToken } from './mcp/runtime.js';
import { HttpError } from './http/errors.js';
import type { TerminateProcessTreeOptions } from './core/processTree.js';
import type { capturePage } from './ai/capture.js';
import type { TaskAgentId, AgentTask, BranchAnalysis, BranchLensHost, DshActiveContext, RepoTreeResponse } from './types.js';

export { snapshotFolder };

type AnnotationSummaries = Map<string, { date: number; summary: string }>;
interface AnnotationSummaryIndex {
    mtimeMs: number;
    latest: AnnotationSummaries;
    legacyFiles: Map<string, string | undefined>;
    targetsByCacheKey: Map<string, string>;
    loading?: Promise<void>;
}
const summaryIndexes = new Map<string, AnnotationSummaryIndex>();
const summaryRoot = (hash: string) => path.resolve(dataHome(), 'cache', hash);

export async function annotationSummaryDirectoryMtime(root: string) {
    try { return (await fs.stat(root)).mtimeMs; }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
}

async function annotationFileKey(file: string) {
    try {
        const stat = await fs.stat(file, { bigint: true });
        return `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
}

function setLatestSummary(latest: AnnotationSummaries, targetRef: string, targetSha: string, summary: string, createdAt: string) {
    const date = Date.parse(createdAt);
    if (!Number.isFinite(date)) return;
    const key = JSON.stringify([targetRef, targetSha]);
    if ((latest.get(key)?.date ?? -Infinity) < date) latest.set(key, { date, summary });
}

export function recordAnnotationSummary(hash: string, targetRef: string, targetSha: string, summary: string, createdAt: string,
    directory?: { root: string; cacheKey?: string; before?: number; after?: number }) {
    const root = directory?.root ?? summaryRoot(hash);
    const index = summaryIndexes.get(root);
    if (!index) return;
    if (directory?.cacheKey) {
        const targetKey = JSON.stringify([targetRef, targetSha]);
        const previousTarget = index.targetsByCacheKey.get(directory.cacheKey);
        if (previousTarget && previousTarget !== targetKey) {
            // 指向同一提交的不同分支可以共用图像缓存，覆写后重新择取旧分支的最新摘要。
            summaryIndexes.delete(root);
            return;
        }
        index.targetsByCacheKey.set(directory.cacheKey, targetKey);
        index.legacyFiles.delete(path.join(root, directory.cacheKey, 'result.json'));
    }
    setLatestSummary(index.latest, targetRef, targetSha, summary, createdAt);
    // 只吸收本次写入前后一致的目录快照，保留外部目录变动触发的重读。
    if (directory?.after !== undefined && index.mtimeMs === directory.before) index.mtimeMs = directory.after;
}

async function loadSummaries(root: string, index: AnnotationSummaryIndex) {
    const folders = await fs.readdir(root).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    const results = await mapLimit(folders.filter(folder => /^[a-f0-9]{16}$/.test(folder)), 16, async folder => {
        const file = path.join(root, folder, 'result.json');
        try {
            const result = JSON.parse(await fs.readFile(file, 'utf8'));
            // 旧版或外部写入的结果可能复用目录保存不同目标，按文件签名兼容原地覆盖。
            if (result?.cacheKey !== folder) index.legacyFiles.set(file, await annotationFileKey(file));
            return { result, folder };
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError))
                throw error;
        }
    });
    for (const entry of results) {
        if (!entry) continue;
        const { result, folder } = entry;
        if (typeof result?.targetRef === 'string' && typeof result.targetSha === 'string' && typeof result.summary === 'string') {
            const targetKey = JSON.stringify([result.targetRef, result.targetSha]);
            const recorded = index.targetsByCacheKey.get(folder);
            if (recorded && recorded !== targetKey) continue;
            index.targetsByCacheKey.set(folder, targetKey);
            setLatestSummary(index.latest, result.targetRef, result.targetSha, result.summary, result.createdAt);
        }
    }
}

async function latestSummaries(hash: string): Promise<AnnotationSummaries> {
    const root = summaryRoot(hash);
    const mtimeMs = await annotationSummaryDirectoryMtime(root);
    if (mtimeMs === undefined) {
        summaryIndexes.delete(root);
        return new Map();
    }
    let hit = summaryIndexes.get(root);
    if (hit?.mtimeMs === mtimeMs && hit.legacyFiles.size > 0 && !hit.loading) {
        const matches = await mapLimit([...hit.legacyFiles], 16, async ([file, key]) => await annotationFileKey(file) === key);
        if (matches.includes(false)) hit = undefined;
    }
    summaryIndexes.delete(root);
    const index: AnnotationSummaryIndex = hit?.mtimeMs === mtimeMs ? hit
        : { mtimeMs, latest: new Map(), legacyFiles: new Map(), targetsByCacheKey: new Map() };
    summaryIndexes.set(root, index);
    if (summaryIndexes.size > 32) summaryIndexes.delete(summaryIndexes.keys().next().value!);
    if (index !== hit) {
        index.loading = loadSummaries(root, index).catch(error => {
            if (summaryIndexes.get(root) === index) summaryIndexes.delete(root);
            throw error;
        }).finally(() => { index.loading = undefined; });
    }
    await index.loading;
    return index.latest;
}

export interface AppContextOptions {
    serverPort: number;
    devMode?: boolean;
    extraOrigins?: string | string[];
    webRootDir?: string;
    host?: BranchLensHost;
    startedAt?: string;
    cwd?: string;
    agentAdapters?: Partial<Record<TaskAgentId, AgentAdapter>>;
    codexAdapter?: AgentAdapterInput;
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
    chronicleDebounceMs?: number;
    treeCacheMaxEntries?: number;
    /** `/api/mcp/*` 鉴权令牌，未传入时自动使用 crypto.randomBytes(32) 生成 */
    mcpToken?: string;
    /** 测试注入钩子：替代真实 Playwright 截图 */
    mcpCapturePageFn?: typeof capturePage;
    /** 测试注入钩子：覆盖 InstancePool 进程树终止实现（如注入预览进程终止失败或调整宽限期） */
    poolTerminateOptions?: Omit<TerminateProcessTreeOptions, 'initialSignal'>;
    /** 测试注入钩子：覆盖 InstancePool 端口分配器（如模拟 EADDRINUSE 竞争后自动重试） */
    poolAllocatePortFn?: () => Promise<number>;
    poolDepsOptions?: PoolDepsOptions;
}

export interface AppContext {
    serverPort: number;
    readonly allowedParentOrigins: readonly string[];
    registerParentOrigin(origin: string): { origin: string; added: boolean };
    host: BranchLensHost;
    startedAt: string;
    cwd: string;
    store: ConfigStore;
    sessionStore: RepoSessionStore;
    pool: InstancePool;
    bus: EventBus;
    taskStore: TaskStore;
    agentRegistry: AgentAdapterRegistry;
    codexAdapter: AgentAdapter;
    taskRunner: TaskRunner;
    mcpToken: string;
    mcpCapturePageFn?: typeof capturePage;
    webRootDir?: string;
    emit: (type: BusEvent['type'], data: unknown) => void;
    chronicleSignal: AbortSignal;
    closeChronicleEnrichment: () => Promise<void>;
    repo: () => Promise<string>;
    activeWorkspace: () => Promise<ActiveWorkspace>;
    withWorkspaceLock: <T>(action: () => Promise<T>) => Promise<T>;
    selectRepo: (root: string, opts?: { prewarmAllBranches?: boolean }) => Promise<RepoTreeResponse>;
    setDshContext: (context: DshActiveContext) => Promise<RepoTreeResponse>;
    tree: (triggerAutoAnalyze?: boolean, forceRefresh?: boolean) => Promise<RepoTreeResponse>;
    getCachedTree: (repoPath: string) => { data: RepoTreeResponse; heads: string; ts: number } | undefined;
    runAnalysisBatch: (
        repoPath: string,
        t: RepoTreeResponse,
        targetRefs: string[],
        forceRefresh: boolean,
        gen: number
    ) => Promise<BranchAnalysis[]>;
    invalidateRepoCache: (repoPath?: string) => void;
    onRepoMutated: (repoPath: string) => Promise<void>;
    publishReportUpdate: (repoPath: string, ref?: string) => Promise<void>;
    publishChronicleUpdate: (repoPath: string) => Promise<void>;
    getRepoGeneration: () => number;
    bumpRepoGeneration: () => number;
    setCachedBranchThumbnail: (repoPath: string, ref: string, thumbnailUrl: string) => void;
}

interface ActiveWorkspace {
    repoPath: string;
    isGitRepo: boolean;
    hasGitCommits: boolean;
    dshContext?: DshActiveContext;
}

async function gitWorkspace(cwd: string): Promise<ActiveWorkspace> {
    const root = await git(cwd, 'rev-parse', '--show-toplevel').catch(error => {
        if (error.code !== 128) throw error;
    });
    if (!root) return { repoPath: cwd, isGitRepo: false, hasGitCommits: false };
    const hasGitCommits = await git(root, 'rev-parse', '--verify', 'HEAD').then(() => true, error => {
        if (error.code !== 128) throw error;
        return false;
    });
    return { repoPath: hasGitCommits ? root : cwd, isGitRepo: true, hasGitCommits };
}

export function createAppContext(options: AppContextOptions): AppContext {
    const serverPort = options?.serverPort;
    if (typeof serverPort !== 'number' || !Number.isInteger(serverPort) || serverPort < 1 || serverPort > 65535) {
        throw new Error('必须提供实际监听端口');
    }
    const extraOrigins = Array.isArray(options.extraOrigins)
        ? [process.env.BRANCH_LENS_EXTRA_ORIGINS, ...options.extraOrigins].filter(origin => origin !== undefined && origin !== '').join(',')
        : options.extraOrigins;
    const allowedParentOrigins = [...buildAllowedParentOrigins(serverPort, {
        devMode: options.devMode,
        extraOrigins
    })];
    function registerParentOrigin(origin: string) {
        const invalidOrigin = () => new HttpError(400, '参数 origin 必须为单个本机 HTTP 来源（127.0.0.1 或 localhost，端口 1–65535）');
        let parsed: string[];
        try {
            parsed = parseExtraParentOrigins(origin);
        } catch {
            throw invalidOrigin();
        }
        if (parsed.length !== 1 || parsed[0] !== origin) throw invalidOrigin();
        const added = !allowedParentOrigins.includes(origin);
        if (added) allowedParentOrigins.push(origin);
        return { origin, added };
    }
    const store = new ConfigStore();
    const sessionStore = new RepoSessionStore();
    const pool = new InstancePool(
        sessionStore,
        () => allowedParentOrigins,
        options.poolTerminateOptions,
        options.poolAllocatePortFn,
        hash => store.getRepoConfigByHash(hash),
        options.poolDepsOptions
    );
    const bus = createEventBus(event => {
        if (event.type !== 'task:update') return;
        const task = event.data as AgentTask;
        if (TERMINAL_TASK_STATUSES.has(task.status)) scheduleChronicleUpdate(task.repoHash);
    });
    const taskStore = new TaskStore();
    const agentRegistry = new AgentAdapterRegistry({
        ...options.agentAdapters, ...(options.codexAdapter && { codex: options.codexAdapter })
    });
    const codexAdapter = agentRegistry.get('codex');
    const mcpToken = options.mcpToken || generateMcpToken();
    let repoGeneration = 0;
    let treeGeneration = 0;
    const inFlightAnalysis = new Map<string, Promise<BranchAnalysis | null>>();
    type TreeCacheEntry = { data: RepoTreeResponse; ts: number; heads: string; detachedHead?: string };
    const treeCache = new Map<string, TreeCacheEntry>();
    const treeCacheMaxEntries = Math.max(0, options.treeCacheMaxEntries ?? 16);

    function setCachedTree(repoPath: string, entry: TreeCacheEntry) {
        treeCache.delete(repoPath);
        treeCache.set(repoPath, entry);
        if (treeCache.size > treeCacheMaxEntries) treeCache.delete(treeCache.keys().next().value!);
    }

    function getCachedTree(repoPath: string) {
        const cached = treeCache.get(repoPath);
        if (!cached || Date.now() - cached.ts >= 5 * 60 * 1000) return undefined;
        setCachedTree(repoPath, cached);
        return cached;
    }

    const treeInFlight = new Map<string, Promise<RepoTreeResponse>>();
    const chronicleTimers = new Map<string, NodeJS.Timeout>();
    const chronicleController = new AbortController();
    let dshWorkspace: ActiveWorkspace | undefined;
    let workspaceSwitch = Promise.resolve();

    const emit = (type: BusEvent['type'], data: unknown) => {
        bus.emit({ type, data });
    };

    // 任务事件已携带仓库哈希，与报告和 Git 变化共用同一个防抖键。
    function scheduleChronicleUpdate(hash: string) {
        if (chronicleController.signal.aborted) return;
        clearTimeout(chronicleTimers.get(hash));
        const timer = setTimeout(() => emitChronicleUpdate(hash), options.chronicleDebounceMs ?? 800);
        chronicleTimers.set(hash, timer.unref());
    }

    function emitChronicleUpdate(hash: string) {
        clearTimeout(chronicleTimers.get(hash));
        chronicleTimers.delete(hash);
        emit('chronicle:update', { repoHash: hash, updatedAt: new Date().toISOString() });
    }

    const poolEvents = [
        'instance:update',
        'instance:log',
        'session:update',
        'deps-prewarm:update'
    ] as const;
    for (const type of poolEvents) {
        pool.on(type, data => emit(type, data));
    }

    const activeWorkspace = async (): Promise<ActiveWorkspace> => {
        if (dshWorkspace) return dshWorkspace;
        const { activeRepoPath } = await store.read();
        if (dshWorkspace) return dshWorkspace;
        if (!activeRepoPath)
            throw new Error('尚未选择仓库');
        return { repoPath: activeRepoPath, isGitRepo: true, hasGitCommits: true };
    };
    const repo = async () => (await activeWorkspace()).repoPath;

    function withWorkspaceLock<T>(action: () => Promise<T>) {
        const result = workspaceSwitch.then(action);
        workspaceSwitch = result.then(() => {}, () => {});
        return result;
    }

    function stopPreviewsInBackground() {
        repoGeneration++;
        return pool.detachAndStopAllInBackground();
    }

    const runAnalysisBatch = async (
        repoPath: string,
        t: RepoTreeResponse,
        targetRefs: string[],
        forceRefresh: boolean,
        gen: number
    ): Promise<BranchAnalysis[]> => {
        const version = treeGeneration;
        const outdated = () => gen !== repoGeneration || version !== treeGeneration;
        const results: BranchAnalysis[] = [];
        const queue: string[] = [];
        const awaitedPromises: Promise<BranchAnalysis | null>[] = [];
        for (const ref of targetRefs) {
            const b = t.branches.find(x => x.ref === ref);
            if (!b) continue;
            const k = `${gen}:${version}:${t.repoHash}:${b.ref}:${b.sha}`;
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
                if (outdated()) return;
                const ref = queue[cursor++];
                const branch = t.branches.find(b => b.ref === ref);
                if (!branch) continue;
                const key = `${gen}:${version}:${t.repoHash}:${branch.ref}:${branch.sha}`;
                emit('analysis:update', {
                    ref,
                    status: 'analyzing',
                    message: `AI 正在分析 (${Math.min(done + 1, total)}/${total})：${branch.label}`
                });
                const task = (async (): Promise<BranchAnalysis | null> => {
                    try {
                        const analysis = await analyzeBranchEvolution(repoPath, branch, t.branches, t.baseBranch, store, forceRefresh);
                        done++;
                        if (outdated()) return null;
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
                        if (outdated()) return null;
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
        if (ai.autoAnalyzeNewBranches === false || ai.explainSourceMode === 'agent-only') return;
        if (!isAiConfigured(ai) && ai.provider !== 'codex-agent') return;
        const pending = t.branches
            .filter(b => !b.isBase && !b.aiAnalysis?.aiPowered && (ai.explainSourceMode === 'builtin' || !b.agentReport || b.agentReport.stale))
            .map(b => b.ref);
        if (pending.length === 0) return;
        void runAnalysisBatch(repoPath, t, pending, false, gen).catch(() => {});
    };

    const hydrateTreeMeta = async (r: string, t: RepoTreeResponse) => {
        t.instances = Object.fromEntries(pool.instances);
        const { profile, sourceMode } = await branchAnalysisSettings(store);
        const [summaries, analyses] = await Promise.all([latestSummaries(t.repoHash), loadCachedBranchAnalyses(t.repoHash, profile)]);
        await mapLimit(t.branches, 6, async b => {
            const sha = b.isWorkingTree ? await resolveRefToSha(r, b.ref) : b.sha;
            const report = await resolveBranchReport(r, b.ref, sha);
            b.agentReport = report ? {
                agentName: report.agentName, source: report.source, headSha: report.headSha, stale: !!report.stale,
                headline: report.headline, createdAt: report.createdAt
            } : null;
            const folder = snapshotFolder(b.ref, sha);
            const key = JSON.stringify([b.ref, sha]);
            const preferred = sourceMode === 'builtin' ? null : report;
            b.aiAnalysis = preferred && !preferred.stale ? reportBranchAnalysis(preferred, b)
                : analyses.get(JSON.stringify([b.ref, sha, preferred?.id])) ?? null;
            if (report && !b.aiAnalysis) {
                b.aiAnalysis = localNodeAnalysis(b, sha);
                if (preferred?.stale) Object.assign(b.aiAnalysis, { reportStale: true, reportSha: preferred.headSha });
                if (sourceMode === 'agent-only') b.aiAnalysis.fallbackReason = agentOnlyReason(preferred);
            }
            b.aiSummary = b.aiAnalysis?.summary || summaries.get(key)?.summary || null;
            try {
                await fs.access(path.join(dataHome(), 'snapshots', t.repoHash, folder, 'thumbnail.png'));
                b.thumbnailUrl = `/api/assets/snapshots/${t.repoHash}/${folder}/thumbnail.png`;
            }
            catch (e) {
                if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
                    throw e;
                b.thumbnailUrl = null;
            }
        });
    };

    const buildTreeFresh = async (r: string, triggerAutoAnalyze = true) => {
        const existing = treeInFlight.get(r);
        if (existing) {
            const data = await existing;
            data.instances = Object.fromEntries(pool.instances);
            return data;
        }
        const gen = repoGeneration, version = treeGeneration;
        const task = (async () => {
            const [c, root] = await Promise.all([
                store.read(),
                git(r, 'rev-parse', '--show-toplevel')
            ]);
            const taskBranchMap = await taskStore.getTaskBranchMap(repoHash(root));
            const t = await inspectRepo(r, c.repoConfigs[r]?.baseBranch, undefined, taskBranchMap);
            const recent = c.recentRepos.find(item => item.path === t.repoPath);
            if (recent?.name) t.repoName = recent.name;
            await hydrateTreeMeta(r, t);
            // 与 tree() 的 Git 引用快照使用相同的字段及顺序。
            const heads = branchHeadsSignature(t.branches.filter(b => !b.isWorkingTree), t.currentBranch);
            const detachedHead = t.currentBranch ? undefined : await git(r, 'rev-parse', 'HEAD');
            if (gen === repoGeneration && version === treeGeneration) {
                const cached = treeCache.get(r);
                setCachedTree(r, { data: t, ts: Date.now(), heads, detachedHead });
                if (cached && (cached.heads !== heads || cached.detachedHead !== detachedHead)) {
                    scheduleChronicleUpdate(t.repoHash);
                }
                if (triggerAutoAnalyze) void scheduleAutoAnalyze(r, t, gen);
            }
            return t;
        })().finally(() => { if (treeInFlight.get(r) === task) treeInFlight.delete(r); });
        treeInFlight.set(r, task);
        return task;
    };

    const treeWithContext = (data: RepoTreeResponse, workspace: ActiveWorkspace): RepoTreeResponse => ({
        ...data, isGitRepo: workspace.isGitRepo, hasGitCommits: workspace.hasGitCommits,
        activeDshSessionId: workspace.dshContext?.sessionId, activeDshSessionTitle: workspace.dshContext?.sessionTitle,
        dshWorkspaceTitle: workspace.dshContext?.workspaceTitle
    });

    const tree = async (triggerAutoAnalyze = true, forceRefresh = false) => {
        const workspace = await activeWorkspace();
        const r = workspace.repoPath;
        if (!workspace.hasGitCommits) return treeWithContext({
            repoPath: r, repoHash: repoHash(r), repoName: workspace.dshContext?.workspaceTitle || path.basename(r),
            baseBranch: 'main', currentBranch: '', framework: 'unknown', packageManager: 'npm', detectedDevCommand: '',
            branches: [], instances: {}
        }, workspace);
        const gen = repoGeneration;
        const cached = treeCache.get(r);
        if (!forceRefresh && cached && Date.now() - cached.ts < 5 * 60 * 1000) {
            // 外部开发者可直接推进 Git 分支。使用当前引用核对树缓存里的 SHA，再计算报告鲜度。
            const heads = await git(r, 'for-each-ref', '--format=%(refname:lstrip=2)%00%(objectname)%00%(HEAD)%00', 'refs/heads');
            if (heads.split('\n').sort().join('\n') !== cached.heads ||
                (cached.detachedHead && await git(r, 'rev-parse', 'HEAD') !== cached.detachedHead)) {
                return treeWithContext(await buildTreeFresh(r, triggerAutoAnalyze), workspace);
            }
            if (treeCache.get(r) === cached) setCachedTree(r, cached);
            await hydrateTreeMeta(r, cached.data);
            if (Date.now() - cached.ts > 60000) {
                // 超过 60s 时后台静默更新 Git 拓扑，前台 0 阻塞毫秒秒出
                void buildTreeFresh(r, triggerAutoAnalyze)
                    .then(fresh => { if (gen === repoGeneration) emit('repo:update', treeWithContext(fresh, workspace)); })
                    .catch(() => {});
            }
            else if (triggerAutoAnalyze) {
                void scheduleAutoAnalyze(r, cached.data, repoGeneration);
            }
            return treeWithContext(cached.data, workspace);
        }
        return treeWithContext(await buildTreeFresh(r, triggerAutoAnalyze), workspace);
    };

    async function publishWorkspace() {
        const current = await tree();
        emit('repo:update', current);
        return current;
    }

    const selectRepo: AppContext['selectRepo'] = (root, opts) => withWorkspaceLock(async () => {
        if (!(await gitWorkspace(root)).hasGitCommits) {
            throw new HttpError(400, '该 Git 仓库刚初始化、尚无首次提交，暂时读不到分支。请先在该目录执行 git add . && git commit -m "init" 创建第一条提交后再打开。');
        }
        await stopPreviewsInBackground();
        await store.select(root, opts);
        dshWorkspace = undefined;
        const current = await publishWorkspace();
        pool.schedulePrewarm(root, await store.getRepoConfig(root));
        return current;
    });

    const setDshContext = (input: DshActiveContext) => withWorkspaceLock(async () => {
        const selected = dshWorkspace?.repoPath ?? (await store.read()).activeRepoPath;
        const previous = dshWorkspace?.dshContext;
        const cwd = input.cwd ?? previous?.cwd ?? selected ?? await fs.realpath(options.cwd ?? process.cwd());
        const next = !input.cwd && dshWorkspace ? dshWorkspace : await gitWorkspace(cwd);
        const change = selected !== next.repoPath || (!!dshWorkspace && dshWorkspace.hasGitCommits !== next.hasGitCommits);
        if (change) {
            await stopPreviewsInBackground();
            if (next.hasGitCommits) await store.select(next.repoPath);
        } else {
            // 刷新中的旧树不可覆盖新会话元数据。
            repoGeneration++;
        }
        const sameCwd = previous?.cwd === cwd;
        const sessionChanged = input.sessionId !== undefined && input.sessionId !== previous?.sessionId;
        dshWorkspace = {
            ...next,
            dshContext: { ...sameCwd && previous, ...sessionChanged && { sessionTitle: undefined }, ...input, cwd }
        };
        const current = await publishWorkspace();
        if (change && next.hasGitCommits) pool.schedulePrewarm(next.repoPath, await store.getRepoConfig(next.repoPath));
        return current;
    });

    function invalidateRepoCache(repoPath?: string) {
        treeGeneration++;
        if (repoPath) {
            treeCache.delete(repoPath);
            treeInFlight.delete(repoPath);
        } else {
            treeCache.clear();
            treeInFlight.clear();
        }
    }

    const onRepoMutated = async (root: string) => {
        scheduleChronicleUpdate(repoHash(root));
        invalidateRepoCache(root);
        const gen = repoGeneration;
        const workspace = await activeWorkspace();
        if (!workspace.hasGitCommits || workspace.repoPath !== root) return;
        const fresh = await buildTreeFresh(root, false);
        if (gen === repoGeneration) emit('repo:update', treeWithContext(fresh, workspace));
    };

    const taskRunner = new TaskRunner({
        store,
        taskStore,
        bus,
        adapters: agentRegistry,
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
        onRepoMutated
    });
    // 服务启动时恢复遗留的 running/planning 任务为 interrupted（由 TaskRunner 单次去重，且在新任务创建前保证完成）
    void taskRunner.ensureRecovered();

    return {
        serverPort,
        allowedParentOrigins,
        registerParentOrigin,
        host: options.host ?? 'browser',
        startedAt: options.startedAt ?? new Date().toISOString(),
        cwd: options.cwd ?? process.cwd(),
        store,
        sessionStore,
        pool,
        bus,
        taskStore,
        agentRegistry, codexAdapter,
        taskRunner,
        mcpToken,
        mcpCapturePageFn: options.mcpCapturePageFn,
        webRootDir: options?.webRootDir,
        emit,
        chronicleSignal: chronicleController.signal,
        closeChronicleEnrichment: async () => {
            chronicleController.abort();
            for (const timer of chronicleTimers.values()) clearTimeout(timer);
            chronicleTimers.clear();
            await drainChronicleJobs(chronicleController.signal);
        },
        repo,
        activeWorkspace,
        withWorkspaceLock,
        selectRepo,
        setDshContext,
        tree,
        getCachedTree,
        runAnalysisBatch,
        invalidateRepoCache,
        onRepoMutated,
        publishChronicleUpdate: async root => {
            emitChronicleUpdate(repoHash(root));
        },
        publishReportUpdate: async (root, ref) => {
            scheduleChronicleUpdate(repoHash(root));
            invalidateRepoCache(root);
            const version = treeGeneration, gen = repoGeneration;
            const fresh = await tree(false, true);
            if (version !== treeGeneration || gen !== repoGeneration || fresh.repoPath !== root) return;
            const analysis = fresh.branches.find(branch => branch.ref === ref)?.aiAnalysis;
            if (analysis) emit('analysis:update', { ref, status: 'ok', analysis });
            emit('repo:update', fresh);
        },
        getRepoGeneration: () => repoGeneration,
        bumpRepoGeneration: () => ++repoGeneration,
        setCachedBranchThumbnail: (repoPath: string, ref: string, thumbnailUrl: string) => {
            const cachedNode = treeCache.get(repoPath)?.data.branches.find(b => b.ref === ref);
            if (cachedNode) cachedNode.thumbnailUrl = thumbnailUrl;
        }
    };
}
