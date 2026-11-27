import { EventEmitter } from 'node:events';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import type { PreviewInstance, RepoOverrideConfig } from '../types.js';
import { git, repoHash, resolveRefToSha } from '../git/tree.js';
import { prepareWorktreeUnlocked } from '../git/worktree.js';
import { withRepoLock } from '../core/repoLock.js';
import { terminateProcessTree, type TerminateProcessTreeOptions } from '../core/processTree.js';
import { dataHome } from '../store/configStore.js';
import { HttpError } from '../http/errors.js';
import { installDeps } from './deps.js';
import { createProxy } from './proxy.js';
import type { RepoSessionStore } from './sessionStore.js';

const execFileAsync = promisify(execFile);

export const BRANCH_DELETED_START_CANCEL_MSG = '分支已被删除，预览启动已取消';
const MAX_PORT_RETRIES = 5;
const ADDR_IN_USE_PATTERN = /EADDRINUSE|address already in use|port\s+\d+\s+is already in use/i;

/**
 * 精确判断子进程单行输出是否表示本次分配的 `upstreamPort` 发生端口占用冲突：
 * - 若该行明确提及一个或多个端口号（如 Vite HMR 报错 `Port 24678 is already in use` 或 `127.0.0.1:24678`），
 *   仅当其中包含 `upstreamPort` 时才视为冲突，避免独立 HMR 端口报错误杀已正常监听的预览实例；
 * - 若该行未显式包含任何端口号（如纯 `Error: listen EADDRINUSE`），则按冲突处理。
 */
export function isUpstreamAddrInUseLine(line: string, upstreamPort: number): boolean {
    if (!ADDR_IN_USE_PATTERN.test(line)) {
        return false;
    }
    const mentionedPorts = new Set<number>();
    for (const m of line.matchAll(/(?:\bport\s+|:)(\d{2,5})\b/gi)) {
        const p = Number(m[1]);
        if (Number.isInteger(p) && p >= 1 && p <= 65535) {
            mentionedPorts.add(p);
        }
    }
    if (mentionedPorts.size > 0) {
        return mentionedPorts.has(upstreamPort);
    }
    return true;
}

/**
 * 在 Unix/macOS 环境下辅助核验监听 `port` 的进程是否归属于 `expectedPgid` 进程组：
 * - 返回 `true`：确认为当前子进程组监听该端口；
 * - 返回 `false`：确认监听进程属于外部其他进程组（端口被外部服务抢占，绝不发布假 ready）；
 * - 返回 `null`：平台不支持或命令不可用/无结果（自动放行交由稳定窗口判断）。
 */
async function checkPortOwnedByProcessGroup(port: number, expectedPgid: number): Promise<boolean | null> {
    if (process.platform === 'win32') {
        return null;
    }
    let lsofStdout = '';
    try {
        const res = await execFileAsync('lsof', ['-Pan', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], {
            timeout: 1000
        });
        lsofStdout = res.stdout || '';
    }
    catch {
        return null;
    }

    const pids: number[] = [];
    for (const m of lsofStdout.matchAll(/^p(\d+)$/gm)) {
        const pid = Number(m[1]);
        if (Number.isInteger(pid) && pid > 0) {
            pids.push(pid);
        }
    }
    if (pids.length === 0) {
        return null;
    }

    let resolvedAnyPgid = false;
    for (const pid of pids) {
        if (pid === expectedPgid) {
            return true;
        }
        try {
            const psRes = await execFileAsync('ps', ['-o', 'pgid=', '-p', String(pid)], { timeout: 1000 });
            const pgid = Number.parseInt((psRes.stdout || '').trim(), 10);
            if (Number.isInteger(pgid) && pgid > 0) {
                resolvedAnyPgid = true;
                if (pgid === expectedPgid) {
                    return true;
                }
            }
        }
        catch {
        }
    }
    return resolvedAnyPgid ? false : null;
}

function probePortBindable(port: number): Promise<boolean> {
    return new Promise<boolean>(resolve => {
        const server = net.createServer();
        server.once('error', () => resolve(false));
        server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
    });
}

export interface ValidatedTaskWorktreeDir {
    realDir: string;
    repoHash: string;
    taskId: string;
}

/**
 * 严格校验 `startFromDirectory` 目标目录：
 * - 通过 `fs.realpath` 消除软链接与 `..` 路径穿越；
 * - 仅允许位于 `<HOME>/projects/<repoHash>/task-worktrees/<taskId>`（精确三层结构）；
 * - 若传入 `expectedRepoHash`，额外校验必须归属于当前仓库。
 */
export async function validateTaskWorktreeDirectory(
    dir: string,
    expectedRepoHash?: string
): Promise<ValidatedTaskWorktreeDir> {
    if (typeof dir !== 'string' || !dir.trim()) {
        throw new HttpError(403, '拒绝启动预览：目录路径无效');
    }

    const projectsRoot = path.join(dataHome(), 'projects');
    let realProjectsRoot: string;
    try {
        realProjectsRoot = await fs.realpath(projectsRoot);
    }
    catch {
        throw new HttpError(403, '拒绝启动预览：目录必须位于受信任的 task-worktrees 路径内');
    }

    let realDir: string;
    try {
        realDir = await fs.realpath(dir);
    }
    catch {
        throw new HttpError(403, '拒绝启动预览：目标工作区目录不存在或无法访问');
    }

    let stat;
    try {
        stat = await fs.stat(realDir);
    }
    catch {
        throw new HttpError(403, '拒绝启动预览：目标工作区目录不可访问');
    }
    if (!stat.isDirectory()) {
        throw new HttpError(403, '拒绝启动预览：目标路径不是有效目录');
    }

    const rel = path.relative(realProjectsRoot, realDir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new HttpError(403, '拒绝启动预览：目录必须位于受信任的 task-worktrees 路径内');
    }

    const parts = rel.split(path.sep);
    if (
        parts.length !== 3
        || !/^[a-f0-9]{12}$/.test(parts[0])
        || parts[1] !== 'task-worktrees'
        || !/^[a-zA-Z0-9_-]{1,64}$/.test(parts[2])
    ) {
        throw new HttpError(403, '拒绝启动预览：目录必须位于受信任的 task-worktrees 路径内');
    }

    if (expectedRepoHash && parts[0] !== expectedRepoHash) {
        throw new HttpError(403, '拒绝启动预览：任务工作区不属于当前仓库');
    }

    return {
        realDir,
        repoHash: parts[0],
        taskId: parts[2]
    };
}

export interface StartInstanceHooks {
    onBeforeLockAcquire?: () => void | Promise<void>;
    onInstallStart?: () => void | Promise<void>;
}

export async function findFreePort(reserved: Set<number>) {
    // 优先向内核申请临时空闲端口，避免并发进程同时扫描固定起始端口（4410）造成跨进程端口竞争
    for (let attempt = 0; attempt < 32; attempt++) {
        const port = await new Promise<number | null>(resolve => {
            const server = net.createServer();
            server.once('error', () => resolve(null));
            server.listen(0, '127.0.0.1', () => {
                const addr = server.address();
                const picked = addr && typeof addr === 'object' ? addr.port : null;
                server.close(() => resolve(picked));
            });
        });
        if (port && !reserved.has(port)) {
            reserved.add(port);
            return port;
        }
    }
    for (let n = 4410; n <= 65535; n++) {
        if (reserved.has(n))
            continue;
        reserved.add(n);
        const available = await new Promise<boolean>(resolve => {
            const server = net.createServer();
            server.once('error', () => resolve(false));
            server.listen(n, '127.0.0.1', () => server.close(() => resolve(true)));
        });
        if (available)
            return n;
        reserved.delete(n);
    }
    throw new Error('没有可用端口');
}

export class InstancePool extends EventEmitter {
    instances = new Map<string, PreviewInstance>();
    private children = new Map<string, ChildProcess>();
    private childExits = new Map<string, Promise<void>>();
    /**
     * 预览进程组映射（ref → { pgid, worktreePath }）：
     * 主进程退出时若同组子孙进程尚未退出（`kill(-pgid, 0)` 未返回 ESRCH），仍保留该 pgid，
     * 直到确认整组彻底退出（ESRCH）后才移除。
     */
    private pendingGroups = new Map<string, { pgid: number; worktreePath: string | null }>();
    private installControllers = new Map<string, AbortController>();
    private installTasks = new Map<string, Promise<void>>();
    private proxies = new Map<string, Awaited<ReturnType<typeof createProxy>>>();
    private pending = new Map<string, Promise<PreviewInstance>>();
    private abortedIds = new Set<string>();
    private cancelReasons = new Map<string, string>();
    private reserved = new Set<number>();
    private reservedBy = new Map<number, string>();
    private sessionStore?: RepoSessionStore;
    private readonly allowedParentOrigins: readonly string[];
    private readonly terminateOptions?: Omit<TerminateProcessTreeOptions, 'initialSignal'>;
    private readonly allocatePortFn: (reserved: Set<number>) => Promise<number>;
    private readonly exitCleanup: () => void;
    private exitListenerAttached = false;
    constructor(
        sessionStore?: RepoSessionStore,
        allowedParentOrigins: readonly string[] = [],
        terminateOptions?: Omit<TerminateProcessTreeOptions, 'initialSignal'>,
        allocatePortFn: (reserved: Set<number>) => Promise<number> = findFreePort
    ) {
        super();
        this.sessionStore = sessionStore;
        this.allowedParentOrigins = Object.freeze([...allowedParentOrigins]);
        this.terminateOptions = terminateOptions;
        this.allocatePortFn = allocatePortFn;
        this.exitCleanup = () => {
            this.exitListenerAttached = false;
            for (const ac of this.installControllers.values())
                ac.abort();
            const pgids = new Set<number>();
            for (const p of this.children.values())
                if (p.pid)
                    pgids.add(p.pid);
            for (const g of this.pendingGroups.values())
                pgids.add(g.pgid);
            for (const pgid of pgids)
                try {
                    process.kill(-pgid, 'SIGTERM');
                }
                catch {
                }
            for (const p of this.proxies.values())
                void p.close();
        };
    }
    private attachExitListener() {
        if (!this.exitListenerAttached) {
            this.exitListenerAttached = true;
            process.once('exit', this.exitCleanup);
        }
    }
    private detachExitListener() {
        if (this.exitListenerAttached) {
            this.exitListenerAttached = false;
            process.off('exit', this.exitCleanup);
        }
    }
    /**
     * 仅在没有任何活跃启动/依赖安装/子进程/残留进程组/代理时才卸载退出监听器，
     * 避免停止实例 A 时因实例 B 仍处于 preparing/installing 而丢失退出清理保障。
     */
    private detachExitHandlerIfIdle() {
        if (
            this.pending.size === 0
            && this.installTasks.size === 0
            && this.installControllers.size === 0
            && this.children.size === 0
            && this.pendingGroups.size === 0
            && this.proxies.size === 0
        ) {
            this.detachExitListener();
        }
    }
    get hasExitListener(): boolean {
        return this.exitListenerAttached;
    }
    get reservedCount(): number {
        return this.reserved.size;
    }
    get proxyCount(): number {
        return this.proxies.size;
    }
    private releasePort(port: number | null | undefined, ownerId?: string) {
        if (!port)
            return;
        if (ownerId && this.reservedBy.get(port) !== ownerId)
            return;
        this.reservedBy.delete(port);
        this.reserved.delete(port);
    }
    /**
     * 原子预留上游端口：基于共享 `this.reserved` 在无 await 的临界区内检查并登记归属 `ownerId`，
     * 避免并发启动的两个实例基于旧快照分配到同一端口或互相释放对方的预留。
     */
    private async reservePortAtomically(ownerId: string, busyPorts: ReadonlySet<number>): Promise<number> {
        for (let spin = 0; spin < 32; spin++) {
            const exclude = new Set<number>([...this.reserved, ...busyPorts]);
            const candidate = await this.allocatePortFn(exclude);
            if (!Number.isInteger(candidate) || candidate < 1 || candidate > 65535) {
                continue;
            }
            if (this.reserved.has(candidate)) {
                continue;
            }
            this.reserved.add(candidate);
            this.reservedBy.set(candidate, ownerId);
            return candidate;
        }
        throw new Error('并发端口预留冲突过多，未能获取空闲端口');
    }
    getAllowedParentOrigins(): readonly string[] {
        return this.allowedParentOrigins;
    }
    hasPendingGroup(ref: string): boolean {
        return this.pendingGroups.has(ref);
    }
    getPendingGroupPgid(ref: string): number | null {
        return this.pendingGroups.get(ref)?.pgid ?? null;
    }
    private isProcessGroupGone(pgid: number): boolean {
        if (process.platform === 'win32' && !this.terminateOptions?.killFn) {
            return false;
        }
        const killFn = this.terminateOptions?.killFn ?? ((p: number, sig: NodeJS.Signals | 0) => process.kill(p, sig));
        try {
            killFn(-pgid, 0);
            return false;
        }
        catch (err) {
            return (err as NodeJS.ErrnoException).code === 'ESRCH';
        }
    }
    private update(i: PreviewInstance, status: PreviewInstance['status'], message: string) {
        i.status = status;
        i.statusMessage = message;
        this.emit('instance:update', { ...i });
    }
    private log(i: PreviewInstance, s: string) {
        for (const line of s.split(/\r?\n/).filter(Boolean)) {
            i.logs.push(line);
            if (i.logs.length > 250)
                i.logs.shift();
            this.emit('instance:log', { ref: i.ref, line });
        }
    }
    async start(repo: string, ref: string, opts: {
        sha?: string;
        label?: string;
        waitReady?: boolean;
        config?: RepoOverrideConfig;
        hooks?: StartInstanceHooks;
    } = {}) {
        const existing = this.instances.get(ref);
        if (existing && !['error', 'stopped'].includes(existing.status) && (!opts.sha || existing.sha === opts.sha)) {
            existing.lastUsedAt = Date.now();
            if (opts.waitReady && this.pending.has(ref))
                return this.pending.get(ref)!;
            return existing;
        }
        if (existing || this.pendingGroups.has(ref))
            await this.stop(ref);
        this.attachExitListener();
        const i: PreviewInstance = {
            id: randomUUID(),
            ref,
            sha: opts.sha || '',
            label: opts.label || ref,
            status: 'preparing',
            statusMessage: '正在准备预览',
            upstreamPort: null,
            proxyPort: null,
            previewUrl: null,
            worktreePath: null,
            startedAt: Date.now(),
            lastUsedAt: Date.now(),
            logs: []
        };
        this.instances.set(ref, i);
        const task = this.launch(repo, i, opts.config || {}, opts.sha, opts.hooks).finally(() => {
            this.pending.delete(ref);
            this.abortedIds.delete(i.id);
            this.cancelReasons.delete(i.id);
            this.detachExitHandlerIfIdle();
        });
        this.pending.set(ref, task);
        return opts.waitReady ? task : i;
    }

    /**
     * 以任务工作区目录作为预览实例来源（供 MCP `capture_preview` / `compare_visual` 预览未提交改动）：
     * - 严格使用 `validateTaskWorktreeDirectory` 做 `realpath` 边界校验，防止路径穿越；
     * - 接入 `withRepoLock` 串行校验目录与 `terminateProcessTree` 进程树终止逻辑。
     */
    async startFromDirectory(
        dir: string,
        label: string,
        opts: {
            repo?: string;
            waitReady?: boolean;
            config?: RepoOverrideConfig;
            hooks?: StartInstanceHooks;
        } = {}
    ): Promise<PreviewInstance> {
        let expectedHash: string | undefined;
        let lockRepoPath: string | undefined;
        if (opts.repo) {
            lockRepoPath = await git(opts.repo, 'rev-parse', '--show-toplevel');
            expectedHash = repoHash(lockRepoPath);
        }
        const validated = await validateTaskWorktreeDirectory(dir, expectedHash);
        const key = `dir:${validated.repoHash}:${validated.taskId}`;

        const existing = this.instances.get(key);
        if (existing && !['error', 'stopped'].includes(existing.status) && existing.worktreePath === validated.realDir) {
            existing.lastUsedAt = Date.now();
            if (opts.waitReady && this.pending.has(key))
                return this.pending.get(key)!;
            return existing;
        }
        if (existing || this.pendingGroups.has(key))
            await this.stop(key);
        this.attachExitListener();

        const i: PreviewInstance = {
            id: randomUUID(),
            ref: key,
            sha: `dir-${validated.taskId}`,
            label: label || `任务工作区 #${validated.taskId}`,
            status: 'preparing',
            statusMessage: '正在准备任务工作区预览',
            upstreamPort: null,
            proxyPort: null,
            previewUrl: null,
            worktreePath: validated.realDir,
            startedAt: Date.now(),
            lastUsedAt: Date.now(),
            logs: []
        };
        this.instances.set(key, i);

        const repoForLaunch = lockRepoPath || validated.realDir;
        const task = this.launchDirectory(repoForLaunch, dir, validated, i, opts.config || {}, opts.hooks).finally(() => {
            this.pending.delete(key);
            this.abortedIds.delete(i.id);
            this.cancelReasons.delete(i.id);
            this.detachExitHandlerIfIdle();
        });
        this.pending.set(key, task);
        return opts.waitReady ? task : i;
    }

    private async launchDirectory(
        repo: string,
        rawDir: string,
        validated: ValidatedTaskWorktreeDir,
        i: PreviewInstance,
        config: RepoOverrideConfig,
        hooks?: StartInstanceHooks
    ): Promise<PreviewInstance> {
        const isAborted = () => i.status === 'stopped' || this.abortedIds.has(i.id);
        const finishIfAborted = () => {
            const reason = this.cancelReasons.get(i.id);
            if (reason) {
                i.error = reason;
                if (i.status !== 'error' || i.statusMessage !== reason) {
                    this.update(i, 'error', reason);
                }
                if (this.instances.get(i.ref) === i) {
                    this.instances.delete(i.ref);
                }
            }
            return i;
        };
        try {
            const active = [...this.instances.values()]
                .filter(x => x !== i && !['stopped', 'error'].includes(x.status))
                .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
            while (active.length >= (config.maxConcurrentInstances || 4))
                await this.stop(active.shift()!.ref);

            await hooks?.onBeforeLockAcquire?.();
            if (isAborted())
                return finishIfAborted();

            // 在仓库互斥锁内再次 realpath 校验，确保与工作区清理串行互斥
            const cwd = await withRepoLock(repo, async () => {
                if (isAborted())
                    return null;
                const rechecked = await validateTaskWorktreeDirectory(rawDir, validated.repoHash);
                return rechecked.realDir;
            });

            if (!cwd || isAborted())
                return finishIfAborted();
            i.worktreePath = cwd;

            this.update(i, 'installing', '正在准备依赖');
            const ac = new AbortController();
            this.installControllers.set(i.ref, ac);
            if (isAborted()) {
                ac.abort();
                if (this.installControllers.get(i.ref) === ac)
                    this.installControllers.delete(i.ref);
                return finishIfAborted();
            }
            const installPromise = (async () => {
                await hooks?.onInstallStart?.();
                if (ac.signal.aborted || isAborted())
                    return;
                await installDeps(repo, cwd, s => this.log(i, s), config.installCommand, ac.signal);
            })();
            const settledInstall = installPromise.catch((err) => {
                if (err instanceof Error && err.name === 'AbortError')
                    return;
                throw err;
            });
            settledInstall.then(() => {}, () => {});
            this.installTasks.set(i.ref, settledInstall);
            try {
                await installPromise;
            }
            finally {
                if (this.installControllers.get(i.ref) === ac)
                    this.installControllers.delete(i.ref);
                if (this.installTasks.get(i.ref) === settledInstall)
                    this.installTasks.delete(i.ref);
            }

            if (isAborted())
                return finishIfAborted();

            await this.bootServerProcess(repo, cwd, i, config, isAborted, validated.repoHash);
            if (isAborted())
                return finishIfAborted();
        }
        catch (e) {
            if (isAborted())
                return finishIfAborted();
            i.error = e instanceof Error ? e.message : String(e);
            this.update(i, 'error', `启动失败：${i.error}`);
        }
        return i;
    }

    private async bootServerProcess(
        repo: string,
        cwd: string,
        i: PreviewInstance,
        config: RepoOverrideConfig,
        isAborted: () => boolean,
        sessionRepoHash?: string
    ): Promise<void> {
        let pkg: any = {};
        try {
            pkg = JSON.parse(await fs.readFile(path.join(cwd, 'package.json'), 'utf8'));
        }
        catch {
        }
        const isVite = !!({ ...pkg.dependencies, ...pkg.devDependencies }).vite;
        const busyPorts = new Set<number>();

        for (let attempt = 0; attempt < MAX_PORT_RETRIES; attempt++) {
            if (isAborted())
                return;

            const upstream = await this.reservePortAtomically(i.id, busyPorts);
            if (isAborted()) {
                this.releasePort(upstream, i.id);
                return;
            }

            // 在启动前做一次绑定校验；若端口在分配到真正监听之间被外部进程抢占（EADDRINUSE），释放并换端口重试
            if (!(await probePortBindable(upstream))) {
                this.releasePort(upstream, i.id);
                i.upstreamPort = null;
                i.proxyPort = null;
                i.previewUrl = null;
                busyPorts.add(upstream);
                if (attempt + 1 < MAX_PORT_RETRIES) {
                    this.log(i, `端口 ${upstream} 已被占用，正在重新分配端口重试（第 ${attempt + 1}/${MAX_PORT_RETRIES} 次）`);
                    continue;
                }
                throw new Error(`端口 ${upstream} 已被占用（EADDRINUSE），重试 ${MAX_PORT_RETRIES} 次后仍无法启动预览`);
            }

            let proxy: Awaited<ReturnType<typeof createProxy>> | null = null;
            const cleanupAttemptResources = async () => {
                if (proxy) {
                    if (this.proxies.get(i.ref) === proxy) {
                        this.proxies.delete(i.ref);
                    }
                    await proxy.close().catch(() => {});
                    proxy = null;
                }
                this.releasePort(upstream, i.id);
                i.upstreamPort = null;
                i.proxyPort = null;
                i.previewUrl = null;
            };

            try {
                i.upstreamPort = upstream;
                proxy = await createProxy(
                    upstream,
                    0,
                    this.sessionStore ? { repoHash: sessionRepoHash || repoHash(repo), sessionStore: this.sessionStore } : undefined,
                    this.allowedParentOrigins,
                    { maxRetries: MAX_PORT_RETRIES }
                );
                if (isAborted()) {
                    await cleanupAttemptResources();
                    return;
                }
                this.proxies.set(i.ref, proxy);
                i.proxyPort = proxy.port;
                i.previewUrl = `http://127.0.0.1:${proxy.port}`;

                let command: string, args: string[];
                let shell = false;
                if (config.devCommand) {
                    command = config.devCommand.replaceAll('{port}', String(upstream));
                    args = [];
                    shell = true;
                }
                else if (isVite) {
                    const bin = path.join(cwd, 'node_modules/.bin/vite');
                    try {
                        await fs.access(bin);
                        command = bin;
                        args = [];
                    }
                    catch {
                        command = 'npx';
                        args = ['vite'];
                    }
                    args.push('--port', String(upstream), '--host', '127.0.0.1', '--strictPort');
                }
                else {
                    command = 'npm';
                    args = ['run', 'dev', '--', '--port', String(upstream), '--host', '127.0.0.1'];
                }
                if (isAborted()) {
                    await cleanupAttemptResources();
                    return;
                }
                this.update(i, 'starting', '正在启动预览服务');
                const child = spawn(command, args, {
                    cwd,
                    env: {
                        ...process.env,
                        PORT: String(upstream),
                        HOST: '127.0.0.1'
                    },
                    detached: true,
                    shell,
                    stdio: ['ignore', 'pipe', 'pipe']
                });
                this.children.set(i.ref, child);
                if (child.pid && child.pid > 0) {
                    this.pendingGroups.set(i.ref, { pgid: child.pid, worktreePath: cwd });
                }

                let sawAddrInUse = false;
                let hasNonConflictOutput = false;
                let exitedDuringStart = false;
                let exitSettled = false;
                let spawnError: Error | null = null;
                let inStartupWindow = true;
                const exitDone = new Promise<void>((resolve) => {
                    const markSettled = () => {
                        exitSettled = true;
                        resolve();
                    };
                    child.once('close', markSettled);
                    child.once('error', markSettled);
                });
                this.childExits.set(i.ref, exitDone);
                const onOutput = (d: unknown) => {
                    const text = String(d);
                    for (const line of text.split(/\r?\n/)) {
                        if (!line.trim()) continue;
                        if (isUpstreamAddrInUseLine(line, upstream)) {
                            sawAddrInUse = true;
                        }
                        else if (!ADDR_IN_USE_PATTERN.test(line)) {
                            hasNonConflictOutput = true;
                        }
                    }
                    this.log(i, text);
                };
                child.stdout?.on('data', onOutput);
                child.stderr?.on('data', onOutput);
                child.on('error', e => {
                    spawnError = e;
                    exitedDuringStart = true;
                    if (!inStartupWindow && !isAborted()) {
                        i.error = e.message;
                        this.update(i, 'error', '预览进程启动失败');
                    }
                });
                child.on('exit', () => {
                    if (this.children.get(i.ref) === child)
                        this.children.delete(i.ref);
                    if (this.childExits.get(i.ref) === exitDone)
                        this.childExits.delete(i.ref);
                    // 仅当整个进程组返回 ESRCH 时才移除 pendingGroups，否则保留 pgid 供清理残留子孙进程
                    if (child.pid && this.pendingGroups.get(i.ref)?.pgid === child.pid && this.isProcessGroupGone(child.pid)) {
                        this.pendingGroups.delete(i.ref);
                    }
                    if (inStartupWindow) {
                        exitedDuringStart = true;
                        return;
                    }
                    if (!isAborted() && !['stopped', 'error'].includes(i.status)) {
                        i.error = '预览进程已退出';
                        this.update(i, 'error', i.error);
                    }
                });

                const deadline = Date.now() + 45000;
                while (Date.now() < deadline && i.status === 'starting' && !exitedDuringStart && !sawAddrInUse && !isAborted()) {
                    const ready = await new Promise<boolean>(r => {
                        const req = http.get(
                            `http://127.0.0.1:${upstream}/`,
                            { agent: false, headers: { connection: 'close' } },
                            res => {
                                res.resume();
                                r(true);
                            }
                        );
                        req.on('error', () => r(false));
                        req.setTimeout(500, () => req.destroy());
                    });
                    if (ready && !exitedDuringStart && !sawAddrInUse && child.exitCode === null && !isAborted()) {
                        // 先在 Unix/macOS 上辅助核验监听端口的进程是否归属当前子进程组；若确认为外部进程抢占则绝不误报 ready
                        const owned = child.pid ? await checkPortOwnedByProcessGroup(upstream, child.pid) : null;
                        if (owned !== false) {
                            // 结合首条非冲突日志与稳定窗口复核无冲突存活后再置 ready
                            const stabilizeMs = owned === true && hasNonConflictOutput
                                ? 80
                                : (hasNonConflictOutput ? 150 : 300);
                            let stabTimer: ReturnType<typeof setTimeout> | undefined;
                            await Promise.race([
                                exitDone,
                                new Promise<void>(r => {
                                    stabTimer = setTimeout(r, stabilizeMs);
                                })
                            ]);
                            if (stabTimer) clearTimeout(stabTimer);
                            if (!exitedDuringStart && !sawAddrInUse && child.exitCode === null && !isAborted()) {
                                const ownedAfter = owned === null && child.pid
                                    ? await checkPortOwnedByProcessGroup(upstream, child.pid)
                                    : owned;
                                if (ownedAfter !== false) {
                                    inStartupWindow = false;
                                    this.update(i, 'ready', '预览已就绪');
                                    return;
                                }
                            }
                            if (exitedDuringStart || sawAddrInUse || child.exitCode !== null) {
                                break;
                            }
                        }
                    }
                    if (exitedDuringStart || sawAddrInUse || isAborted())
                        break;
                    let pollTimer: ReturnType<typeof setTimeout> | undefined;
                    await Promise.race([
                        exitDone,
                        new Promise<void>(r => {
                            pollTimer = setTimeout(r, 200);
                        })
                    ]);
                    if (pollTimer) clearTimeout(pollTimer);
                }

                // 退出启动循环但未就绪（abort / 进程退出 / 报 EADDRINUSE / 超时）：
                // 若管道已迅速关闭且并非 EADDRINUSE / 超时 / 取消，保留 pendingGroups 供上层 stop/reject 清理孤儿进程组；
                // 凡需终止进程组（仍在运行、命中 EADDRINUSE、或子孙进程持有 stdio 管道未关闭）时，
                // 必须先执行 terminateProcessTree 再等 exitDone，且绝不吞终止错误（失败时保留旧 pgid、归零资源并停止重试）。
                inStartupWindow = false;
                if (!sawAddrInUse && child.exitCode !== null && !isAborted() && !exitSettled) {
                    let flushTimer: ReturnType<typeof setTimeout> | undefined;
                    await Promise.race([
                        exitDone,
                        new Promise<void>(r => {
                            flushTimer = setTimeout(r, 60);
                        })
                    ]);
                    if (flushTimer) clearTimeout(flushTimer);
                }

                const needsTerminateGroup = Boolean(
                    child.pid
                    && (
                        child.exitCode === null
                        || sawAddrInUse
                        || isAborted()
                        || !exitSettled
                    )
                    && (child.exitCode === null || this.pendingGroups.get(i.ref)?.pgid === child.pid)
                );

                if (needsTerminateGroup && child.pid) {
                    try {
                        await terminateProcessTree(child.pid, {
                            graceMs: 1000,
                            ...this.terminateOptions,
                            initialSignal: 'SIGTERM'
                        });
                    }
                    catch (termErr) {
                        // 终止失败：严禁覆盖 pendingGroups 中的旧 pgid，立即关闭代理并归零资源后抛出终止重试
                        await cleanupAttemptResources();
                        throw termErr;
                    }
                    if (this.pendingGroups.get(i.ref)?.pgid === child.pid && this.isProcessGroupGone(child.pid)) {
                        this.pendingGroups.delete(i.ref);
                    }
                }
                await exitDone;

                await cleanupAttemptResources();

                if (isAborted())
                    return;

                if (sawAddrInUse && attempt + 1 < MAX_PORT_RETRIES) {
                    busyPorts.add(upstream);
                    this.log(i, `预览进程报告端口 ${upstream} 被占用（EADDRINUSE），正在换用新端口重试（第 ${attempt + 1}/${MAX_PORT_RETRIES} 次）`);
                    continue;
                }

                if (sawAddrInUse) {
                    throw new Error(`端口 ${upstream} 已被占用（EADDRINUSE），重试 ${MAX_PORT_RETRIES} 次后仍启动失败`);
                }
                if (spawnError) {
                    throw spawnError;
                }
                if (exitedDuringStart) {
                    throw new Error('预览进程已退出');
                }
                if (i.status === 'starting') {
                    throw new Error('预览服务启动超时');
                }
                return;
            }
            catch (err) {
                await cleanupAttemptResources();
                throw err;
            }
        }
    }

    /** 停止绑定到指定工作区路径的全部预览实例与残留进程组（供工作区清理前调用，不获取仓库锁） */
    async stopByWorktreePath(worktreePath: string): Promise<void> {
        const resolved = await fs.realpath(worktreePath).catch(() => path.resolve(worktreePath));
        const targets = new Set<string>();
        for (const [ref, inst] of this.instances.entries()) {
            if (!inst.worktreePath)
                continue;
            const instPath = await fs.realpath(inst.worktreePath).catch(() => path.resolve(inst.worktreePath!));
            if (instPath === resolved) {
                targets.add(ref);
            }
        }
        for (const [ref, group] of this.pendingGroups.entries()) {
            if (!group.worktreePath)
                continue;
            const groupPath = await fs.realpath(group.worktreePath).catch(() => path.resolve(group.worktreePath!));
            if (groupPath === resolved) {
                targets.add(ref);
            }
        }
        for (const ref of targets) {
            await this.stopUnlocked(ref);
        }
    }
    private async launch(
        repo: string,
        i: PreviewInstance,
        config: RepoOverrideConfig,
        requestedSha?: string,
        hooks?: StartInstanceHooks
    ) {
        const isAborted = () => i.status === 'stopped' || this.abortedIds.has(i.id);
        const finishIfAborted = () => {
            const reason = this.cancelReasons.get(i.id);
            if (reason) {
                i.error = reason;
                if (i.status !== 'error' || i.statusMessage !== reason) {
                    this.update(i, 'error', reason);
                }
                if (this.instances.get(i.ref) === i) {
                    this.instances.delete(i.ref);
                }
            }
            return i;
        };
        try {
            const active = [...this.instances.values()].filter(x => x !== i && !['stopped', 'error'].includes(x.status)).sort((a, b) => a.lastUsedAt - b.lastUsedAt);
            while (active.length >= (config.maxConcurrentInstances || 4))
                await this.stop(active.shift()!.ref);

            await hooks?.onBeforeLockAcquire?.();
            if (isAborted())
                return finishIfAborted();

            // 锁策略：在仓库互斥锁内重新解析 ref 并准备 worktree，与分支删除串行执行；
            // 依赖安装与 dev server 启动不占仓库锁，通过 AbortController 与 stopUnlocked 安全联动取消。
            const cwd = await withRepoLock(repo, async () => {
                if (isAborted())
                    return null;
                let resolvedSha: string;
                try {
                    if (i.ref !== '__working__') {
                        const currentRefSha = await resolveRefToSha(repo, i.ref);
                        resolvedSha = requestedSha ? await resolveRefToSha(repo, requestedSha) : currentRefSha;
                    }
                    else {
                        resolvedSha = await resolveRefToSha(repo, '__working__');
                    }
                }
                catch {
                    throw new Error(BRANCH_DELETED_START_CANCEL_MSG);
                }
                i.sha = resolvedSha;
                if (isAborted())
                    return null;
                if (i.ref === '__working__')
                    return repo;
                const slot = createHash('sha256').update(i.ref).digest('hex').slice(0, 16);
                return prepareWorktreeUnlocked(repo, slot, i.sha, config.copyFiles);
            });

            if (!cwd || isAborted())
                return finishIfAborted();
            i.worktreePath = cwd;

            if (i.ref !== '__working__') {
                this.update(i, 'installing', '正在准备依赖');
                const ac = new AbortController();
                this.installControllers.set(i.ref, ac);
                if (isAborted()) {
                    ac.abort();
                    if (this.installControllers.get(i.ref) === ac)
                        this.installControllers.delete(i.ref);
                    return finishIfAborted();
                }
                const installPromise = (async () => {
                    await hooks?.onInstallStart?.();
                    if (ac.signal.aborted || isAborted())
                        return;
                    await installDeps(repo, cwd, s => this.log(i, s), config.installCommand, ac.signal);
                })();
                const settledInstall = installPromise.catch((err) => {
                    if (err instanceof Error && err.name === 'AbortError')
                        return;
                    throw err;
                });
                // 防止自然失败且未调用 stopUnlocked 时出现未处理 rejection，但保留拒绝状态供 stopUnlocked 传播终止错误
                settledInstall.then(() => {}, () => {});
                this.installTasks.set(i.ref, settledInstall);
                try {
                    await installPromise;
                }
                finally {
                    if (this.installControllers.get(i.ref) === ac)
                        this.installControllers.delete(i.ref);
                    if (this.installTasks.get(i.ref) === settledInstall)
                        this.installTasks.delete(i.ref);
                }
            }

            if (isAborted())
                return finishIfAborted();
            await this.bootServerProcess(repo, cwd, i, config, isAborted);
            if (isAborted())
                return finishIfAborted();
        }
        catch (e) {
            if (isAborted())
                return finishIfAborted();
            i.error = e instanceof Error ? e.message : String(e);
            this.update(i, 'error', i.error === BRANCH_DELETED_START_CANCEL_MSG ? i.error : `启动失败：${i.error}`);
            if (i.error === BRANCH_DELETED_START_CANCEL_MSG && this.instances.get(i.ref) === i) {
                this.instances.delete(i.ref);
            }
        }
        return i;
    }
    /**
     * 锁策略说明：停止实例绝不获取 `withRepoLock`，供已持有仓库锁的删除/清理流程安全调用，避免死锁。
     * 若存在正在运行的依赖安装或预览子进程，会立即中止并等待子进程退出后再返回，确保后续 worktree 清理安全。
     */
    async stopUnlocked(ref: string, cancelReason?: string) {
        const i = this.instances.get(ref);
        if (i) {
            this.abortedIds.add(i.id);
            if (cancelReason) {
                this.cancelReasons.set(i.id, cancelReason);
                i.error = cancelReason;
                this.update(i, 'error', cancelReason);
            }
        }

        // 1. 若有进行中的依赖安装，立即 abort 并等待安装子进程彻底退出
        const installAc = this.installControllers.get(ref);
        const installTask = this.installTasks.get(ref);
        if (installAc) {
            installAc.abort();
        }
        if (installTask) {
            await installTask;
        }

        // 2. 若有运行中的预览子进程或已退出主进程但仍存活的子孙进程组，可靠终止整个进程树并确认整组退出（ESRCH）；
        //    终止失败时保留 pendingGroups 并直接抛出，阻止上层删除 worktree。
        const child = this.children.get(ref);
        const childExit = this.childExits.get(ref);
        const pendingGroup = this.pendingGroups.get(ref);
        const targetPid = child?.pid ?? pendingGroup?.pgid;
        if (targetPid) {
            try {
                await terminateProcessTree(targetPid, {
                    graceMs: 2500,
                    ...this.terminateOptions,
                    initialSignal: 'SIGTERM'
                });
            }
            catch (err) {
                if (i && !cancelReason) {
                    this.abortedIds.delete(i.id);
                    const detail = err instanceof Error ? err.message : String(err);
                    i.error = detail;
                    this.update(i, 'error', `停止预览进程失败：${detail}`);
                }
                throw err;
            }
            if (this.pendingGroups.get(ref)?.pgid === targetPid) {
                this.pendingGroups.delete(ref);
            }
        }
        if (childExit) {
            await childExit;
        }

        const proxy = this.proxies.get(ref);
        if (proxy) {
            await proxy.close();
            this.proxies.delete(ref);
        }
        if (i) {
            this.releasePort(i.upstreamPort, i.id);
            i.upstreamPort = null;
            i.proxyPort = null;
            i.previewUrl = null;
        }
        if (i && !cancelReason) {
            this.update(i, 'stopped', '预览已停止');
        }
        if (i && ref.startsWith('dir:')) {
            this.instances.delete(ref);
        }
        this.detachExitHandlerIfIdle();
    }
    async stop(ref: string) {
        return this.stopUnlocked(ref);
    }
    async stopAllUnlocked() {
        const allRefs = new Set<string>([...this.instances.keys(), ...this.pendingGroups.keys()]);
        await Promise.all([...allRefs].map(r => this.stopUnlocked(r)));
        this.detachExitHandlerIfIdle();
    }
    async stopAll() {
        return this.stopAllUnlocked();
    }
    async dispose() {
        await this.stopAllUnlocked();
        this.detachExitListener();
    }
}
