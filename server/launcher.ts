import { serve, type ServerType } from '@hono/node-server';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { closeBrowser } from './ai/capture.js';
import { createApp } from './app.js';
import { inspectRepo } from './git/tree.js';
import { buildHealthResponse } from './http/routes/health.js';
import { generateMcpToken, isProcessAlive, readLiveRuntimeInfo, removeRuntimeInfo, runtimeFilePath, writeRuntimeInfo } from './mcp/runtime.js';
import { resolveDevMode } from './runner/proxy.js';
import type { BranchLensHost, HealthResponse, RepoTreeResponse } from './types.js';
import { API_LEVEL, APP_VERSION } from './version.js';

export { APP_VERSION, API_LEVEL } from './version.js';
export { buildDoctorReport } from './core/doctor.js';
export type { BranchLensHost, DoctorResponse, HealthResponse } from './types.js';

export interface StartOptions {
    port?: number;
    repo?: string;
    host?: BranchLensHost;
    open?: boolean;
    webRootDir?: string;
    extraOrigins?: string[];
    cwd?: string;
}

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

const hostname = '127.0.0.1';
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;
const serviceUrl = (port: number) => `http://${hostname}:${port}`;

function hostUrl(port: number, host?: BranchLensHost) {
    return serviceUrl(port) + (host === 'desktop' || host === 'harness-panel' ? `/?host=${host}` : '');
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

export async function probeHealthyRuntime(): Promise<HealthResponse | null> {
    const info = await readLiveRuntimeInfo({ cleanupStale: true });
    if (!info) return null;
    let health: HealthResponse | undefined;
    try {
        const response = await fetch(`${serviceUrl(info.port)}/api/health`, {
            signal: AbortSignal.timeout(1500), redirect: 'error'
        });
        if (response.ok) health = await response.json() as HealthResponse;
    }
    catch (error) {
        if (!(error instanceof TypeError || error instanceof SyntaxError || (error instanceof DOMException
            && (error.name === 'TimeoutError' || error.name === 'AbortError')))) throw error;
        // 连接失败、探活超时或无效 JSON 都按陈旧记录处理。
    }
    // 0.1.0 的健康接口只有 ok、version 和 activeRepoPath，升级时应先关闭该实例。
    if (health?.ok === true && health.pid === undefined && health.version === '0.1.0'
        && info.version === undefined && (health.activeRepoPath === null || typeof health.activeRepoPath === 'string')) {
        throw new IncompatibleRuntimeError({
            ...health, name: 'branch-lens', pid: info.pid, port: info.port,
            startedAt: info.startedAt, dataHome: path.dirname(runtimeFilePath()), apiLevel: 0
        });
    }
    if (health?.ok !== true || health.pid !== info.pid) {
        await removeRuntimeInfo(info.pid);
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
    let tree: Awaited<ReturnType<typeof inspectRepo>>;
    try {
        tree = await inspectRepo(path.resolve(cwd, repo ?? '.'));
    }
    catch (error) {
        const message = (error as Error).message;
        if (repo !== undefined) throw new Error(`无法选择仓库：${message}`, { cause: error });
        if (Number(errorCode(error)) === 128 || errorCode(error) === 'ENOENT' || message === '仓库没有本地分支或提交') return;
        throw error;
    }
    await store.select(tree.repoPath);
}

async function launch(opts: StartOptions): Promise<LaunchResult> {
    const cwd = path.resolve(opts.cwd ?? process.cwd());
    const host = opts.host ?? 'browser';
    const firstPort = opts.port ?? 4950;
    if (!Number.isInteger(firstPort) || firstPort < 1 || firstPort > 65535) throw new Error('端口须为 1 至 65535 的整数。');

    for (let port = firstPort; port <= 65535; port++) {
        if (!await portAvailable(port)) continue;
        const startedAt = new Date().toISOString();
        const mcpToken = generateMcpToken();
        const { app, store, pool, taskRunner } = createApp({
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
            const results = await Promise.allSettled([closeServer(server), pool.stopAll(), taskRunner.cancelAll(), closeBrowser()]);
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

export function startBranchLensServer(opts: StartOptions = {}): Promise<LaunchResult> {
    return withStartupLock(async () => {
        const running = await probeHealthyRuntime();
        if (running) throw new Error(`枝镜已在端口 ${running.port} 运行。请调用 connectOrStart 连接该实例。`);
        return launch(opts);
    });
}

export function connectOrStart(opts: StartOptions = {}): Promise<LaunchResult> {
    return withStartupLock(async () => {
        const running = await probeHealthyRuntime();
        if (!running) return launch(opts);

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
    });
}
