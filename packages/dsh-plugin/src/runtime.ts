import { realpath, stat } from 'node:fs/promises';
import {
    buildBranchLensUrl, connectOrStartDetached, probeHealthyRuntime, runtimeFilePath,
    type BranchLensHost, type DeepLinkOptions, type HealthResponse, type RepoTreeResponse
} from 'branch-lens/launcher';
import { parseLocalDshOrigin, type ResolvedConfig } from './config.js';

export const panelActions = {
    open: { label: '打开 BranchLens 面板', options: { mode: 'tree' } },
    compare: { label: '对比当前分支', options: { mode: 'compare', surface: 'visual' } },
    backend_diff: { label: '查看后端差异', options: { mode: 'compare', surface: 'code', codeDiffMode: 'plain' } },
    chronicle: { label: '查看开发历程', options: { mode: 'chronicle' } }
} as const satisfies Record<string, { label: string; options: DeepLinkOptions }>;

export interface PanelInput {
    action: keyof typeof panelActions;
    base?: string;
    target?: string;
    route?: string;
    repo?: string;
}

export interface PanelResult { url: string; text: string }

const offline = 'BranchLens 服务未运行。请先启动枝镜，或启用插件的 autoStart。';
const serviceUrl = (health: HealthResponse) => `http://127.0.0.1:${health.port}`;

async function request<T>(origin: string, endpoint: string, opts: RequestInit = {}): Promise<T> {
    const timeout = AbortSignal.timeout(15000);
    const response = await fetch(origin + endpoint, {
        ...opts, redirect: 'error', signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
    });
    if (!response.ok) {
        const { error } = await response.json() as { error?: string };
        throw new Error(error || `BranchLens 请求失败（HTTP ${response.status}）`);
    }
    return response.json() as Promise<T>;
}

function currentTarget(tree: RepoTreeResponse): string {
    const dirty = tree.branches.find(branch => branch.isWorkingTree && branch.dirtyFilesCount);
    const current = tree.branches.find(branch => !branch.isBase && !branch.isWorkingTree && branch.isCurrent);
    return dirty?.ref ?? current?.ref ?? '__working__';
}

function localOrigins(...candidates: (string | undefined)[]): string[] {
    return [...new Set(candidates.map(parseLocalDshOrigin).filter(origin => origin !== undefined))];
}

interface OriginRegistrations {
    supported?: boolean;
    pending?: Promise<void>;
    origins: Map<string, Promise<void>>;
}

export function createRuntime(config: ResolvedConfig, getExtraOrigin: () => string | undefined) {
    const host: BranchLensHost = config.panelCompact ? 'harness-panel' : 'browser';
    let starting: Promise<HealthResponse> | undefined;
    let cached: { health: HealthResponse; expiresAt: number; statKey: string } | undefined;
    let probing: { statKey: string; result: Promise<HealthResponse | null> } | undefined;
    const registrations = new Map<number, OriginRegistrations>();

    function invalidate() {
        cached = undefined;
        probing = undefined;
    }

    async function probe() {
        const file = runtimeFilePath(config.dataHome);
        const info = await stat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
        });
        const statKey = `${file}\0${info ? `${info.ino}:${info.size}:${info.mtimeNs}` : ''}`;
        if (cached?.statKey === statKey && cached.expiresAt > Date.now()) return cached.health;
        if (probing?.statKey === statKey) return probing.result;

        cached = undefined;
        const result = probeHealthyRuntime({ dataHome: config.dataHome }).then(health => {
            if (health && info && probing?.result === result) cached = { health, expiresAt: Date.now() + 10_000, statKey };
            return health;
        }).finally(() => { if (probing?.result === result) probing = undefined; });
        probing = { statKey, result };
        return result;
    }

    function ensureOriginRegistered(health: HealthResponse, origin: string) {
        let state = registrations.get(health.pid);
        if (!state) {
            state = { origins: new Map() };
            registrations.set(health.pid, state);
        }
        if (state.supported === false) return;
        const existing = state.origins.get(origin);
        if (existing) return existing;

        const registration = registerOrigin(state, health, origin);
        state.origins.set(origin, registration);
        // 接口能力未知时依次探测，旧版服务只需收到一次请求。
        if (state.supported === undefined) state.pending = registration;
        return registration;
    }

    async function registerOrigin(state: OriginRegistrations, health: HealthResponse, origin: string) {
        await state.pending;
        if (state.supported === false) return;
        let response: Response | undefined;
        try {
            response = await fetch(serviceUrl(health) + '/api/dsh/register-origin', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ origin }), redirect: 'error', signal: AbortSignal.timeout(3000)
            });
        } catch {
            // 连接和代理继续运行，下次连接再报备。
        }
        if (response?.status === 404) {
            state.supported = false;
            state.pending = undefined;
            state.origins.clear();
        } else if (response?.ok) {
            state.supported ??= true;
            state.pending = undefined;
        } else {
            state.origins.delete(origin);
        }
        void response?.body?.cancel().catch(() => {});
    }

    async function registerOrigins(health: HealthResponse, requestOrigins: string[]) {
        await Promise.all(localOrigins(getExtraOrigin(), ...requestOrigins)
            .map(origin => ensureOriginRegistered(health, origin)));
        return health;
    }

    async function connectIfRunning(...requestOrigins: string[]) {
        const health = await probe();
        return health && registerOrigins(health, requestOrigins);
    }

    async function connect(onLoad = false, ...requestOrigins: string[]) {
        const { dataHome, port, autoStart, extraOrigins, defaultRepo } = config;
        const running = await probe();
        let health = running;
        if (!health || (onLoad && autoStart)) {
            if (!autoStart) throw new Error(offline);
            if (!starting) {
                const origin = getExtraOrigin();
                starting = connectOrStartDetached({
                    dataHome, port, extraOrigins: [...extraOrigins, ...localOrigins(origin, ...requestOrigins)],
                    host, repo: running ? undefined : defaultRepo
                }).then(result => result.health).finally(() => { starting = undefined; });
            }
            health = await starting;
        }
        return registerOrigins(health, requestOrigins);
    }

    async function navigate(input: PanelInput, signal?: AbortSignal): Promise<PanelResult> {
        signal?.throwIfAborted();
        // 面板操作需要读取守护进程当前所选仓库，避免删除或切换仓库后使用旧上下文。
        invalidate();
        const health = await connect();
        signal?.throwIfAborted();
        const origin = serviceUrl(health);
        const desiredRepo = input.repo ?? config.defaultRepo;
        let activeRepoPath = health.activeRepoPath;
        if (desiredRepo !== undefined) {
            const repoPath = await realpath(desiredRepo);
            if (repoPath !== activeRepoPath) {
                const selected = await request<RepoTreeResponse>(origin, '/api/repo/select', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ repoPath }), signal
                });
                activeRepoPath = selected.repoPath;
                invalidate();
            }
        }
        let { base, target } = input;
        if (activeRepoPath) {
            const tree = await request<RepoTreeResponse>(origin, '/api/repo/tree?refresh=1', { signal });
            if (tree.repoPath !== activeRepoPath) throw new Error('当前仓库已切换，请重新执行面板操作。');
            for (const ref of [base, target]) {
                if (ref !== undefined && !tree.branches.some(branch => branch.ref === ref)) {
                    throw new Error(`当前仓库中没有分支 ${ref}`);
                }
            }
            base ??= tree.baseBranch;
            target ??= currentTarget(tree);
        } else if (input.action !== 'open' || base !== undefined || target !== undefined) {
            throw new Error('请先在 BranchLens 选择仓库，或配置 defaultRepo。');
        }
        const action = panelActions[input.action];
        const url = buildBranchLensUrl(origin, { host, ...action.options, base, target, route: input.route });
        return { url, text: `[${action.label}](${url})` };
    }

    return { connect, navigate, invalidate, connectIfRunning };
}

export type Navigate = ReturnType<typeof createRuntime>['navigate'];
