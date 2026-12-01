import { serve, type ServerType } from '@hono/node-server';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { closeBrowser } from './ai/capture.js';
import { createApp } from './app.js';
import { git } from './git/tree.js';
import { buildHealthResponse } from './http/routes/health.js';
import { generateMcpToken, isProcessAlive, readLiveRuntimeInfo, removeRuntimeInfo, runtimeFilePath, writeRuntimeInfo } from './mcp/runtime.js';
import { parseExtraParentOrigins, resolveDevMode } from './runner/proxy.js';
import { dataHome } from './store/configStore.js';
import { BRANCH_LENS_HOSTS, type BranchLensHost, type HealthResponse, type RepoTreeResponse } from './types.js';
import { API_LEVEL, APP_VERSION } from './version.js';

export { APP_VERSION, API_LEVEL } from './version.js';
export { buildDoctorReport } from './core/doctor.js';
export { parseExtraParentOrigins } from './runner/proxy.js';
export type { BranchLensHost, DoctorResponse, HealthResponse, RepoTreeResponse } from './types.js';
export { runtimeFilePath } from './mcp/runtime.js';

export interface StartOptions {
    port?: number;
    repo?: string;
    host?: BranchLensHost;
    open?: boolean;
    webRootDir?: string;
    extraOrigins?: string[];
    cwd?: string;
    /** 独立启动时使用的数据目录。 */
    dataHome?: string;
    /** 独立启动时使用的 Node CLI 入口。 */
    cliPath?: string;
}

type InProcessStartOptions = Omit<StartOptions, 'dataHome' | 'cliPath'>;

export interface LaunchResult {
    url: string;
    port: number;
    reused: boolean;
    health: HealthResponse;
    stop?: () => Promise<void>;
}

export class IncompatibleRuntimeError extends Error {
    constructor(public readonly runningHealth: HealthResponse) {
        super(`运行中的枝镜版本与当前版本不兼容（PID ${runningHealth.pid}，端口 ${runningHealth.port}）。请关闭该实例后重开，或将两端升级到兼容版本。`);
        this.name = 'IncompatibleRuntimeError';
    }
}

export class RuntimeBusyError extends Error {
    constructor(public readonly pid: number, public readonly port: number) {
        super('枝镜服务当前正忙，暂未响应健康检查，请稍后重试。');
        this.name = 'RuntimeBusyError';
    }
}

const hostname = '127.0.0.1';
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;
const serviceUrl = (port: number) => `http://${hostname}:${port}`;

const deepLinkValues = {
    host: BRANCH_LENS_HOSTS,
    mode: ['tree', 'compare', 'annotate', 'chronicle'],
    surface: ['visual', 'code', 'matrix'],
    codeDiffMode: ['plain', 'code']
} as const;

export type DeepLinkOptions = {
    [K in keyof typeof deepLinkValues]?: (typeof deepLinkValues)[K][number];
} & { base?: string; target?: string; route?: string };

export function buildBranchLensUrl(baseUrl: string, options: DeepLinkOptions = {}): string {
    if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}(?:\/?[?#]|\/?$)/.test(baseUrl)) {
        throw new Error('枝镜面板地址必须是 127.0.0.1 的 HTTP 服务地址');
    }
    const url = new URL(baseUrl);
    url.search = '';
    url.hash = '';
    for (const key of Object.keys(deepLinkValues) as Array<keyof typeof deepLinkValues>) {
        const value = options[key];
        if (value === undefined) continue;
        if (!(deepLinkValues[key] as readonly string[]).includes(value)) throw new Error(`无效的面板参数 ${key}`);
        url.searchParams.set(key, value);
    }
    for (const key of ['base', 'target'] as const) {
        const value = options[key];
        if (value === undefined) continue;
        if (typeof value !== 'string' || !value || value.startsWith('-') || /[\x00-\x20\x7f\\~^:?*\[]|\.\.|@\{/.test(value)) {
            throw new Error(`无效的分支参数 ${key}`);
        }
        url.searchParams.set(key, value);
    }
    if (options.route !== undefined) {
        if (!/^\/(?!\/|%2f|%5c)/i.test(options.route) || /[\\\x00-\x1f\x7f]/.test(options.route)) {
            throw new Error('面板路由必须是以单个 / 开头的站内路径');
        }
        url.searchParams.set('route', options.route);
    }
    return url.toString();
}

export function resolveBranchLensCliPath(): string {
    return fileURLToPath(new URL('./cli.js', import.meta.url));
}

function hostUrl(port: number, host?: BranchLensHost) {
    return serviceUrl(port) + (host === 'desktop' || host === 'harness-panel' || host === 'harness-page' ? `/?host=${host}` : '');
}

export function openBrowserUrl(url: string): void {
    const target = new URL(url);
    if (target.protocol !== 'http:' || target.hostname !== hostname || /["%&|<>^!\r\n]/.test(url)) {
        throw new Error('无法打开浏览器：枝镜访问地址无效');
    }
    const [command, args]: [string, string[]] = process.platform === 'darwin' ? ['open', [url]]
        : process.platform === 'win32' ? ['cmd.exe', ['/d', '/v:off', '/c', 'start', '""', `"${url}"`]]
            : ['xdg-open', [url]];
    const child = spawn(command, args, {
        detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: process.platform === 'win32'
    });
    child.once('error', error => console.error(`无法打开浏览器，请手动访问 ${url}。 ${error.message}`));
    child.unref();
}

async function removeEmptyLock(dir: string) {
    try {
        await fs.rmdir(dir);
    }
    catch (error) {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(errorCode(error) ?? '')) throw error;
    }
}

// 原子安装已带所有者标记的非空目录。回收者只能移除旧标记与空目录，无法误删新持有者。
async function withStartupLock<T>(action: () => Promise<T>): Promise<T> {
    const lock = runtimeFilePath() + '.lock';
    const owner = `${process.pid}-${randomUUID()}`;
    const candidate = `${lock}.${owner}`;
    await fs.mkdir(path.dirname(lock), { recursive: true, mode: 0o700 });
    await fs.mkdir(candidate, { mode: 0o700 });
    try {
        await fs.mkdir(path.join(candidate, owner));
        const deadline = Date.now() + 30000;
        for (;;) {
            try {
                await fs.rename(candidate, lock);
                break;
            }
            catch (error) {
                const code = errorCode(error);
                if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && !(process.platform === 'win32' && code === 'EPERM')) throw error;
                try {
                    const [holder] = await fs.readdir(lock);
                    if (!holder || !isProcessAlive(Number(holder.split('-', 1)[0]))) {
                        if (holder) await removeEmptyLock(path.join(lock, holder));
                        await removeEmptyLock(lock);
                    }
                }
                catch (error) {
                    if (errorCode(error) !== 'ENOENT') throw error;
                }
                if (Date.now() >= deadline) throw new Error('等待其他枝镜实例启动或关闭超时，请稍后重试。');
                await delay(50);
            }
        }
        try {
            return await action();
        }
        finally {
            await fs.rmdir(path.join(lock, owner));
            await removeEmptyLock(lock);
        }
    }
    finally {
        await fs.rm(candidate, { recursive: true, force: true });
    }
}

export async function probeHealthyRuntime(opts: { dataHome?: string; timeoutMs?: number } = {}): Promise<HealthResponse | null> {
    const info = await readLiveRuntimeInfo({ cleanupStale: true, dataHome: opts.dataHome });
    if (!info) return null;
    let health: HealthResponse | undefined;
    try {
        const response = await fetch(`${serviceUrl(info.port)}/api/health`, {
            signal: AbortSignal.timeout(opts.timeoutMs ?? 4000), redirect: 'error'
        });
        if (response.ok) health = await response.json() as HealthResponse;
    }
    catch (error) {
        const timedOut = error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError');
        if (timedOut && isProcessAlive(info.pid)) throw new RuntimeBusyError(info.pid, info.port);
        if (!(timedOut || error instanceof TypeError || error instanceof SyntaxError)) throw error;
    }
    // 0.1.0 的健康接口只有 ok、version 和 activeRepoPath，升级时应先关闭该实例。
    if (health?.ok === true && health.pid === undefined && health.version === '0.1.0'
        && info.version === undefined && (health.activeRepoPath === null || typeof health.activeRepoPath === 'string')) {
        throw new IncompatibleRuntimeError({
            ...health, name: 'branch-lens', pid: info.pid, port: info.port,
            startedAt: info.startedAt, dataHome: path.dirname(runtimeFilePath(opts.dataHome)), apiLevel: 0
        });
    }
    if (health?.ok !== true || health.name !== 'branch-lens' || health.pid !== info.pid || !isProcessAlive(info.pid)) {
        await removeRuntimeInfo(info.pid, opts.dataHome);
        return null;
    }
    if (health.apiLevel !== API_LEVEL) {
        throw new IncompatibleRuntimeError({ ...health, port: info.port });
    }
    return { ...health, port: info.port };
}

function portAvailable(port: number): Promise<boolean> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', error => {
            if (errorCode(error) === 'EADDRINUSE') resolve(false);
            else reject(error);
        });
        server.listen(port, hostname, () => server.close(error => error ? reject(error) : resolve(true)));
    });
}

function closeServer(server: ServerType): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        if ('closeAllConnections' in server) server.closeAllConnections();
    });
}

async function selectInitialRepo(store: ReturnType<typeof createApp>['store'], cwd: string, repo?: string) {
    let root: string;
    try {
        root = await git(path.resolve(cwd, repo ?? '.'), 'rev-parse', '--show-toplevel');
    }
    catch (error) {
        const message = (error as Error).message;
        if (repo !== undefined) throw new Error(`无法选择仓库：${message}`, { cause: error });
        if (Number(errorCode(error)) === 128 || errorCode(error) === 'ENOENT') return;
        throw error;
    }
    const head = await git(root, 'rev-parse', '--verify', '--quiet', 'HEAD').catch(error => {
        if (error.code === 1) return '';
        throw error;
    });
    if (!head) {
        if (repo !== undefined) throw new Error('无法选择仓库：仓库没有本地分支或提交');
        return;
    }
    await store.select(root);
}

function startPort(port = 4950): number {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口须为 1 至 65535 的整数。');
    return port;
}

async function launch(opts: InProcessStartOptions): Promise<LaunchResult> {
    const cwd = path.resolve(opts.cwd ?? process.cwd());
    const host = opts.host ?? 'browser';
    const firstPort = startPort(opts.port);

    for (let port = firstPort; port <= 65535; port++) {
        if (!await portAvailable(port)) continue;
        const startedAt = new Date().toISOString();
        const mcpToken = generateMcpToken();
        const { app, store, pool, taskRunner, closeChronicleEnrichment } = createApp({
            serverPort: port, devMode: resolveDevMode(import.meta.url, process.env), mcpToken, host, startedAt, cwd,
            extraOrigins: opts.extraOrigins, webRootDir: opts.webRootDir
        });
        await taskRunner.ensureRecovered();
        await selectInitialRepo(store, cwd, opts.repo);
        const health = await buildHealthResponse({ store, serverPort: port, startedAt, host });

        let server: ServerType;
        try {
            server = await new Promise<ServerType>((resolve, reject) => {
                const listening = serve({ fetch: app.fetch, hostname, port }, () => {
                    listening.off('error', reject);
                    resolve(listening);
                });
                listening.once('error', reject);
            });
        }
        catch (error) {
            if (errorCode(error) === 'EADDRINUSE') continue;
            throw error;
        }
        try {
            await writeRuntimeInfo({ port, pid: process.pid, token: mcpToken, startedAt, version: APP_VERSION, host, apiLevel: API_LEVEL });
        }
        catch (error) {
            await closeServer(server);
            throw error;
        }

        let stopping: Promise<void> | undefined;
        const stop = () => stopping ??= withStartupLock(async () => {
            const results = await Promise.allSettled([
                closeServer(server), pool.stopAll(), taskRunner.cancelAll(), closeBrowser(), closeChronicleEnrichment()
            ]);
            await removeRuntimeInfo(process.pid);
            const failed = results.find(result => result.status === 'rejected');
            if (failed) throw failed.reason;
        });

        const url = hostUrl(port, host);
        if (opts.open === true) openBrowserUrl(url);
        return { url, port, reused: false, health, stop };
    }
    throw new Error('没有可用的本机端口。');
}

export function startBranchLensServer(opts: InProcessStartOptions = {}): Promise<LaunchResult> {
    return withStartupLock(async () => {
        const running = await probeHealthyRuntime();
        if (running) throw new Error(`枝镜已在端口 ${running.port} 运行。请调用 connectOrStart 连接该实例。`);
        return launch(opts);
    });
}

async function connectToRuntime(running: HealthResponse, opts: InProcessStartOptions): Promise<LaunchResult> {
    const port = running.port;
    let health = running;
    if (opts.repo !== undefined) {
        const repoPath = path.resolve(opts.cwd ?? process.cwd(), opts.repo);
        const response = await fetch(`${serviceUrl(port)}/api/repo/select`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ repoPath }), redirect: 'error', signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) {
            const { error } = await response.json() as { error?: string };
            throw new Error(`无法选择仓库：${error || `HTTP ${response.status}`}`);
        }
        const selected = await response.json() as RepoTreeResponse;
        health = { ...running, activeRepoPath: selected.repoPath };
    }
    const url = hostUrl(port, opts.host);
    if (opts.open === true) openBrowserUrl(url);
    return { url, port, reused: true, health };
}

export function connectOrStart(opts: InProcessStartOptions = {}): Promise<LaunchResult> {
    return withStartupLock(async () => {
        const running = await probeHealthyRuntime();
        return running ? connectToRuntime(running, opts) : launch(opts);
    });
}

/** DSH 重启时由独立进程保留预览及任务，调用方只持有连接结果。 */
export async function connectOrStartDetached(opts: StartOptions = {}): Promise<Omit<LaunchResult, 'stop'>> {
    const cwd = path.resolve(opts.cwd ?? process.cwd());
    const home = path.resolve(opts.dataHome ?? dataHome());
    const origins = parseExtraParentOrigins([process.env.BRANCH_LENS_EXTRA_ORIGINS, ...(opts.extraOrigins ?? [])]
        .filter(Boolean).join(','));
    const running = await probeHealthyRuntime({ dataHome: home });
    if (running) return connectToRuntime(running, opts);

    const host = opts.host ?? 'browser';
    const port = startPort(opts.port);
    const args = [path.resolve(opts.cliPath ?? resolveBranchLensCliPath()), '--port', String(port), '--no-open', `--host=${host}`];
    if (opts.repo !== undefined) args.push('--repo', path.resolve(cwd, opts.repo));
    // 子进程的 CLI 与浏览器入口共用启动锁。父进程只探活，避免阻塞子进程抢锁。
    const child = spawn(process.execPath, args, {
        cwd, detached: true, stdio: 'ignore', windowsHide: true,
        env: {
            ...process.env,
            BRANCH_LENS_HOME: home,
            BRANCH_LENS_EXTRA_ORIGINS: [...new Set(origins)].join(','),
            ...(process.versions.electron || process.env.ELECTRON_RUN_AS_NODE !== undefined
                ? { ELECTRON_RUN_AS_NODE: '1' } : {})
        }
    });
    const failed = new AbortController();
    const onError = (error: Error) => failed.abort(new Error(`无法启动枝镜守护进程：${error.message}`, { cause: error }));
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        if (code !== 0) failed.abort(new Error(`枝镜守护进程在就绪前退出（${signal ?? `退出码 ${code}`}，入口 ${args[0]}）。`));
    };
    child.once('error', onError);
    child.once('exit', onExit);
    child.unref();

    try {
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
            failed.signal.throwIfAborted();
            const exited = child.exitCode === 0;
            const health = await probeHealthyRuntime({ dataHome: home });
            failed.signal.throwIfAborted();
            // 并发启动时，等复用实例的 CLI 完成可选切仓并退出后再返回。
            if (health && (health.pid === child.pid || child.exitCode === 0)) {
                const url = hostUrl(health.port, host);
                if (opts.open === true) openBrowserUrl(url);
                return { url, port: health.port, reused: health.pid !== child.pid, health };
            }
            if (exited) throw new Error('枝镜守护进程在就绪前退出，未发现可连接的实例。');
            await delay(50, undefined, { signal: failed.signal });
        }
        throw new Error('等待枝镜守护进程就绪超时，请检查数据目录与本机端口。');
    }
    catch (error) {
        failed.signal.throwIfAborted();
        throw error;
    }
    finally {
        child.off('exit', onExit);
        child.off('error', onError);
    }
}
