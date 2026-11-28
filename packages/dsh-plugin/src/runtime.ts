import { realpath } from 'node:fs/promises';
import {
    buildBranchLensUrl, connectOrStartDetached, probeHealthyRuntime,
    type BranchLensHost, type DeepLinkOptions, type HealthResponse, type RepoTreeResponse
} from 'branch-lens/launcher';
import type { ResolvedConfig } from './config.js';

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

export function createRuntime(config: ResolvedConfig, getExtraOrigin: () => string | undefined) {
    const host: BranchLensHost = config.panelCompact ? 'harness-panel' : 'browser';
    let starting: Promise<HealthResponse> | undefined;

    async function connect(onLoad = false) {
        const { dataHome, port, autoStart, extraOrigins, defaultRepo } = config;
        const running = await probeHealthyRuntime({ dataHome });
        if (running && (!onLoad || !autoStart)) return running;
        if (!autoStart) throw new Error(offline);
        if (!starting) {
            const origin = getExtraOrigin();
            starting = connectOrStartDetached({
                dataHome, port, extraOrigins: origin ? [...new Set([...extraOrigins, origin])] : extraOrigins,
                host, repo: running ? undefined : defaultRepo
            }).then(result => result.health).finally(() => { starting = undefined; });
        }
        return starting;
    }

    async function navigate(input: PanelInput, signal?: AbortSignal): Promise<PanelResult> {
        signal?.throwIfAborted();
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

    return { connect, navigate };
}

export type Navigate = ReturnType<typeof createRuntime>['navigate'];
