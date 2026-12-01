import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { DepsCacheClearResponse, DepsPrewarmStatus, PreviewInstance, RepoOverrideConfig } from '../types.js';
import { git, repoHash, resolveRefToSha } from '../git/tree.js';
import {
    checkoutWorktreeUnlocked, cleanOrphanWorktrees, prepareWorktreeUnlocked, prewarmWorktreePath,
    removeWorktreeUnlocked, worktreeSlotsFile, worktreeSlotPath
} from '../git/worktree.js';
import { withRepoLock } from '../core/repoLock.js';
import { terminateProcessTree, type TerminateProcessTreeOptions } from '../core/processTree.js';
import { dataHome, writePrivateJson } from '../store/configStore.js';
import { HttpError } from '../http/errors.js';
import {
    cacheInstalledDeps, committedLockHash, copyDepsDir, copyInstalledDeps, getDepsCloner, hasInstalledDeps, installDeps,
    listOtherWorktrees, readPackageManagerLock, readReusableWorktreeDeps, type InstallDepsOptions
} from './deps.js';
import { clearRepoDepsCache, depsDirectoryExists, inspectDepsCache, listCachedDeps } from './depsCache.js';
import { createProxy, type ParentOriginsSource } from './proxy.js';
import { findFreePort, killProcessGroupOnExit, previewCommand, PreviewPortInUse, spawnPreview } from './previewProcess.js';
import type { RepoSessionStore } from './sessionStore.js';

export { findFreePort };
export const BRANCH_DELETED_START_CANCEL_MSG = '分支已被删除，预览启动已取消';

export async function validateTaskWorktreeDirectory(dir: string, expectedRepoHash?: string) {
    const [projects, realDir] = await Promise.all([
        fs.realpath(path.join(dataHome(), 'projects')), fs.realpath(dir)
    ]).catch(() => { throw new HttpError(403, '拒绝启动预览：目标工作区目录不存在或无法访问'); });
    const parts = path.relative(projects, realDir).split(path.sep);
    const [hash, kind, taskId] = parts;
    if (parts.length !== 3 || !/^[a-f0-9]{12}$/.test(hash) || kind !== 'task-worktrees'
        || !/^[a-zA-Z0-9_-]{1,64}$/.test(taskId) || !(await fs.stat(realDir)).isDirectory()) {
        throw new HttpError(403, '拒绝启动预览：目录必须位于受信任的 task-worktrees 路径内');
    }
    if (expectedRepoHash && hash !== expectedRepoHash) {
        throw new HttpError(403, '拒绝启动预览：任务工作区不属于当前仓库');
    }
    return { realDir, repoHash: hash, taskId };
}

export interface StartInstanceHooks {
    onBeforeLockAcquire?: () => void | Promise<void>;
    onInstallStart?: () => void | Promise<void>;
}

interface StartOptions {
    waitReady?: boolean;
    config?: RepoOverrideConfig;
    hooks?: StartInstanceHooks;
}

interface PreviewRun {
    instance: PreviewInstance;
    controller: AbortController;
    ready?: Promise<PreviewInstance>;
    // 仅包含获得仓库锁之后的安装和启动，持锁删除分支时可以安全等待。
    activity?: Promise<void>;
    stopping?: Promise<void>;
    process?: ReturnType<typeof spawnPreview>;
    proxy?: Awaited<ReturnType<typeof createProxy>>;
    slot?: { dest: string; entry: WorktreeSlot };
}

interface WorktreeSlot {
    ref: string;
    sha: string;
    lockhash: string;
    lastUsedAt: number;
}

interface Prewarm {
    repo: string;
    controller: AbortController;
    timer?: NodeJS.Timeout;
    activity?: Promise<void>;
    completion?: Promise<void>;
    full: boolean;
    flight?: InFlightDepInstall;
}

interface InFlightDepInstall {
    cwd: string;
    controller: AbortController;
    promise: Promise<void>;
    foregroundCount: number;
    background: boolean;
    logs: string[];
    listeners: Set<(line: string) => void>;
    drained: Promise<void>;
    release: () => void;
}

interface BranchLock {
    branch: string;
    sha: string;
    hash: string;
}

export interface PoolDepsOptions extends Pick<InstallDepsOptions, 'platform' | 'cloneDirFn' | 'cacheMaxEntries' | 'terminateGraceMs'> {
    install?: typeof installDeps;
}

export function emptyDepsPrewarmStatus(hash = '', enabled = false): DepsPrewarmStatus {
    return {
        repoHash: hash, enabled, running: false, totalLocks: 0, readyLocks: 0,
        currentBranch: null, currentPhase: 'idle', cacheEntries: 0, cacheBytes: 0
    };
}

function untilAborted<T>(pending: Promise<T>, signal: AbortSignal) {
    signal.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
        const cleanup = () => signal.removeEventListener('abort', abort);
        const abort = () => { cleanup(); reject(signal.reason); };
        signal.addEventListener('abort', abort, { once: true });
        void pending.then(resolve, reject).finally(cleanup);
    });
}

interface PreviewTarget {
    repo: string;
    ref: string;
    label: string;
    sha?: string;
    directory?: string;
    sessionHash: string;
}

export class InstancePool extends EventEmitter {
    readonly instances = new Map<string, PreviewInstance>();
    private readonly runs = new Map<string, PreviewRun>();
    private readonly drainingRuns = new Set<PreviewRun>();
    private readonly slots = new Map<string, Map<string, WorktreeSlot>>();
    private readonly occupiedSlots = new Set<string>();
    private readonly prewarms = new Set<Prewarm>();
    private readonly prewarmStatus = new Map<string, DepsPrewarmStatus>();
    private readonly inFlightDeps = new Map<string, InFlightDepInstall>();
    private readonly installingPaths = new Set<string>();
    private readonly foregroundInstallWaiters = new Set<() => void>();
    private foregroundOtherLockCount = 0;
    private generation = 0;

    constructor(
        private readonly sessionStore?: RepoSessionStore,
        private readonly allowedParentOrigins: ParentOriginsSource = [],
        private readonly terminateOptions?: Omit<TerminateProcessTreeOptions, 'initialSignal'>,
        private readonly allocatePort = findFreePort,
        private readonly getRepoConfig?: (repoHash: string) => Promise<RepoOverrideConfig | undefined>,
        private readonly deps: PoolDepsOptions = {}
    ) { super(); }

    getAllowedParentOrigins(): readonly string[] {
        return typeof this.allowedParentOrigins === 'function' ? this.allowedParentOrigins() : this.allowedParentOrigins;
    }

    private readonly onExit = () => {
        void this.cancelPrewarm();
        for (const run of [...this.runs.values(), ...this.drainingRuns]) {
            run.controller.abort();
            killProcessGroupOnExit(run.process?.pid);
        }
    };

    private watchExit() {
        if (!this.runs.size && !this.drainingRuns.size && !this.prewarms.size) process.once('exit', this.onExit);
    }

    private unwatchExit() {
        if (!this.runs.size && !this.drainingRuns.size && !this.prewarms.size) process.off('exit', this.onExit);
    }

    private forget(run: PreviewRun) {
        const { ref } = run.instance;
        if (this.runs.get(ref) === run) this.runs.delete(ref);
        this.drainingRuns.delete(run);
        if (run.slot) this.occupiedSlots.delete(run.slot.dest);
        this.unwatchExit();
    }

    private update(i: PreviewInstance, status: PreviewInstance['status'], message: string) {
        i.status = status;
        i.statusMessage = message;
        if (this.instances.get(i.ref) === i) this.emit('instance:update', { ...i });
    }

    private log(i: PreviewInstance, line: string) {
        i.logs.push(line);
        if (i.logs.length > 250) i.logs.shift();
        if (this.instances.get(i.ref) === i) this.emit('instance:log', { ref: i.ref, line });
    }

    private async repoSlots(repo: string) {
        const file = worktreeSlotsFile(repo);
        let slots = this.slots.get(file);
        if (!slots) {
            const raw = await fs.readFile(file, 'utf8').then(text => JSON.parse(text) as Record<string, WorktreeSlot>).catch(error => {
                if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
            });
            slots = new Map(Object.entries(raw ?? {}).filter(([key]) => /^slot-\d+$/.test(key)));
            this.slots.set(file, slots);
        }
        return slots;
    }

    resetWorktreeSlots(repo: string) {
        this.slots.delete(worktreeSlotsFile(repo));
    }

    private async prepareSlot(repo: string, ref: string, sha: string, lockhash: string, config: RepoOverrideConfig,
        signal: AbortSignal, skipWarm = false) {
        const slots = await this.repoSlots(repo);
        const candidates = await Promise.all([...slots].map(async ([name, meta]) => {
            const dest = worktreeSlotPath(repo, name);
            if (this.occupiedSlots.has(dest)) return;
            if (!await depsDirectoryExists(dest)) {
                slots.delete(name);
                return;
            }
            return { name, meta, installed: await hasInstalledDeps(dest, lockhash) };
        }));
        const available = candidates.flatMap(item => item ? [item] : []);
        const dependencyMatch = available.find(item => item.installed);
        if (skipWarm && dependencyMatch) return;

        const maxSlots = Math.max(config.maxConcurrentInstances || 4, 4);
        let index = 0;
        while (slots.has(`slot-${index}`)) index++;
        const exact = available.find(({ meta }) => meta.sha === sha && meta.lockhash === lockhash);
        const oldest = available.sort((a, b) => a.meta.lastUsedAt - b.meta.lastUsedAt)[0];
        const slot = exact?.name ?? dependencyMatch?.name ?? (index < maxSlots ? undefined : oldest?.name) ?? `slot-${index}`;
        signal.throwIfAborted();
        const dest = worktreeSlotPath(repo, slot);
        this.occupiedSlots.add(dest);
        try {
            const cwd = await fs.realpath(await prepareWorktreeUnlocked(repo, slot, sha, config.copyFiles));
            const actualHash = config.copyFiles?.length ? (await readPackageManagerLock(cwd)).hash : lockhash;
            const installed = await hasInstalledDeps(cwd, actualHash);
            const entry = { ref, sha, lockhash: actualHash, lastUsedAt: Date.now() };
            const next = new Map(slots).set(slot, entry);
            await writePrivateJson(worktreeSlotsFile(repo), Object.fromEntries(next));
            slots.set(slot, entry);
            // 停止的实例可能仍显示旧路径，归属随槽位重新分配而转移。
            for (const instance of this.instances.values()) {
                if (instance.worktreePath === cwd) instance.worktreePath = null;
            }
            return { dest, cwd, installed, entry };
        } catch (error) {
            slots.delete(slot);
            this.occupiedSlots.delete(dest);
            throw error;
        }
    }

    schedulePrewarm(repo: string, config: RepoOverrideConfig = {}) {
        if (process.env.BRANCH_LENS_DISABLE_PREWARM === '1') return;
        const preceding = [...this.prewarms].filter(warm => warm.repo === repo).map(warm => warm.completion);
        const cancelled = this.cancelPrewarm(repo, config);
        const warm: Prewarm = { repo, controller: new AbortController(), full: config.prewarmAllBranches === true };
        this.watchExit();
        this.prewarms.add(warm);
        const start = () => {
            warm.timer = undefined;
            warm.completion = (async () => {
                const { signal } = warm.controller;
                await untilAborted(cancelled, signal);
                await untilAborted(Promise.all(preceding), signal);
                if (signal.aborted) return;
                await cleanOrphanWorktrees(repo, new Set([
                    ...this.occupiedSlots,
                    ...[...this.runs.values(), ...this.drainingRuns].flatMap(run =>
                        run.instance.worktreePath ? [run.instance.worktreePath] : [])
                ]));
                if (signal.aborted) return;
                if (warm.full) await this.prewarmAll(warm, config);
                else await this.prewarmHead(warm, config);
            })().catch(error => {
                if (error.name !== 'AbortError') console.error('预热工作树失败：', error);
            }).finally(() => {
                this.prewarms.delete(warm);
                this.unwatchExit();
            });
        };
        if (warm.full) start();
        else warm.timer = setTimeout(start, 800).unref();
    }

    private async prewarmHead(warm: Prewarm, config: RepoOverrideConfig) {
        const { repo, controller: { signal } } = warm;
        const [manifest, installed] = await Promise.all([
            fs.stat(path.join(repo, 'package.json')).catch(error => {
                if (error.code !== 'ENOENT') throw error;
            }),
            depsDirectoryExists(path.join(repo, 'node_modules'))
        ]);
        if (!manifest?.isFile() || !installed || signal.aborted) return;
        const [{ hash }, sha, ref] = await Promise.all([
            readPackageManagerLock(repo), git(repo, 'rev-parse', 'HEAD'), git(repo, 'branch', '--show-current')
        ]);
        if (signal.aborted || hash !== await committedLockHash(repo, sha)) return;
        const slot = await withRepoLock(repo, async () => {
            if (signal.aborted) return;
            return this.prepareSlot(repo, ref || 'HEAD', sha, hash, config, signal, true);
        });
        if (!slot) return;
        try {
            if (!signal.aborted && !slot.installed) {
                warm.activity = this.runDeps(repo, slot.cwd, () => {}, config.installCommand, { signal, branchHint: ref || 'HEAD' });
                await warm.activity;
            }
        } finally {
            this.occupiedSlots.delete(slot.dest);
        }
    }

    private setPrewarmStatus(warm: Prewarm, patch: Partial<DepsPrewarmStatus>) {
        if (warm.controller.signal.aborted) return;
        const hash = repoHash(warm.repo);
        const status = { ...(this.prewarmStatus.get(hash) ?? emptyDepsPrewarmStatus(hash, true)), ...patch };
        this.prewarmStatus.set(hash, status);
        this.emit('deps-prewarm:update', status);
    }

    async getDepsPrewarmStatus(repo: string, config?: RepoOverrideConfig): Promise<DepsPrewarmStatus> {
        const hash = repoHash(repo);
        const cache = await inspectDepsCache(repo);
        const current = this.prewarmStatus.get(hash) ?? emptyDepsPrewarmStatus(hash);
        return { ...current, enabled: config ? config.prewarmAllBranches === true : current.enabled, ...cache };
    }

    async clearDepsCache(repo: string, config?: RepoOverrideConfig): Promise<DepsCacheClearResponse> {
        await this.cancelPrewarm(repo, config);
        const counts = await clearRepoDepsCache(repo);
        const status = await this.getDepsPrewarmStatus(repo, config);
        this.prewarmStatus.set(status.repoHash, status);
        this.emit('deps-prewarm:update', status);
        return { ok: true, ...counts, status };
    }

    async cancelPrewarm(repo?: string, config?: RepoOverrideConfig) {
        const active: Promise<void>[] = [];
        const reset = new Set<string>();
        for (const warm of this.prewarms) {
            if (repo !== undefined && warm.repo !== repo) continue;
            warm.controller.abort();
            if (warm.timer) {
                clearTimeout(warm.timer);
                this.prewarms.delete(warm);
            }
            if (warm.full) {
                reset.add(warm.repo);
                // 被前台接管的工作树保留到交接完成，关闭队列可立即返回。
                if (warm.completion && !warm.flight?.foregroundCount) active.push(warm.completion);
            } else if (warm.activity) {
                active.push(warm.activity);
            }
        }
        if (repo !== undefined && (config?.prewarmAllBranches !== undefined || this.prewarmStatus.has(repoHash(repo)))) reset.add(repo);
        for (const root of reset) {
            const hash = repoHash(root);
            const current = this.prewarmStatus.get(hash);
            const enabled = config ? config.prewarmAllBranches === true : current?.enabled ?? true;
            const status = {
                ...emptyDepsPrewarmStatus(hash, enabled),
                cacheEntries: current?.cacheEntries ?? 0, cacheBytes: current?.cacheBytes ?? 0
            };
            this.prewarmStatus.set(hash, status);
            this.emit('deps-prewarm:update', status);
        }
        this.unwatchExit();
        await Promise.all(active.map(activity => activity.catch(error => {
            if (error.name !== 'AbortError') console.error('停止预热工作树失败：', error);
        })));
    }

    private async scanBranchLocks(repo: string, signal: AbortSignal) {
        const refs = await git(repo, 'for-each-ref', '--format=%(refname:short)%00%(objectname)', 'refs/heads');
        const items = new Map<string, BranchLock>();
        for (const line of refs.split('\n').filter(Boolean)) {
            signal.throwIfAborted();
            const [branch, sha] = line.split('\0');
            if (!await git(repo, 'ls-tree', '--name-only', sha, '--', 'package.json')) continue;
            const hash = await committedLockHash(repo, sha);
            if (!items.has(hash)) items.set(hash, { branch, sha, hash });
        }
        return [...items.values()];
    }

    private async readyBranchLocks(repo: string, cwd: string, items: BranchLock[], signal: AbortSignal) {
        const ready = await listCachedDeps(repo);
        const wanted = new Map(items.map(item => [item.hash, item.branch]));
        const paths = await listOtherWorktrees(repo, repo);
        const clone = getDepsCloner(repo, () => {}, this.deps);
        for (const dir of [repo, ...paths]) {
            signal.throwIfAborted();
            if (dir === cwd || this.installingPaths.has(dir)) continue;
            const lock = dir === repo
                ? await depsDirectoryExists(path.join(dir, 'node_modules')) && await readPackageManagerLock(dir)
                : await readReusableWorktreeDeps(dir);
            if (!lock || !wanted.has(lock.hash) || ready.has(lock.hash)) continue;
            ready.add(lock.hash);
            if (clone) {
                await cacheInstalledDeps(repo, path.join(dir, 'node_modules'), lock, clone, console.error, {
                    ...this.deps, signal, branchHint: wanted.get(lock.hash)
                });
            }
        }
        return ready;
    }

    private async waitForForeground(warm: Prewarm) {
        const { signal } = warm.controller;
        while (this.foregroundOtherLockCount) {
            signal.throwIfAborted();
            await new Promise<void>((resolve, reject) => {
                const cleanup = () => {
                    this.foregroundInstallWaiters.delete(wake);
                    signal.removeEventListener('abort', abort);
                };
                const wake = () => { cleanup(); resolve(); };
                const abort = () => { cleanup(); reject(signal.reason); };
                this.foregroundInstallWaiters.add(wake);
                signal.addEventListener('abort', abort, { once: true });
                this.setPrewarmStatus(warm, { currentPhase: 'paused', currentBranch: null });
            });
        }
        signal.throwIfAborted();
    }

    private async prewarmAll(warm: Prewarm, config: RepoOverrideConfig) {
        const { repo, controller: { signal } } = warm;
        const cwd = prewarmWorktreePath(repo);
        let prepared = false;
        this.setPrewarmStatus(warm, { enabled: true, running: true, currentPhase: 'scanning' });
        try {
            const items = await this.scanBranchLocks(repo, signal);
            const ready = await this.readyBranchLocks(repo, cwd, items, signal);
            const pending = items.filter(item => !ready.has(item.hash));
            let readyLocks = items.length - pending.length;
            this.setPrewarmStatus(warm, {
                ...await inspectDepsCache(repo), totalLocks: items.length, readyLocks, running: pending.length > 0
            });
            for (const item of pending) {
                await this.waitForForeground(warm);
                if ((await listCachedDeps(repo)).has(item.hash)) {
                    this.setPrewarmStatus(warm, { ...await inspectDepsCache(repo), readyLocks: ++readyLocks });
                    continue;
                }
                const key = this.depsKey(repo, item.hash);
                let flight = this.getDepsFlight(key);
                let ownsFlight = false;
                if (!flight) {
                    await withRepoLock(repo, async () => {
                        signal.throwIfAborted();
                        prepared = true;
                        await checkoutWorktreeUnlocked(repo, cwd, item.sha);
                    });
                    await this.waitForForeground(warm);
                    flight = this.getDepsFlight(key);
                    if (!flight) {
                        ownsFlight = true;
                        this.setPrewarmStatus(warm, { currentBranch: item.branch, currentPhase: 'installing' });
                        signal.throwIfAborted();
                        const options = {
                            lowPriority: true, branchHint: item.branch, cloneDirFn: this.depsClonerForPrewarm(),
                            onPhase: (phase: 'cloning' | 'seeding' | 'installing') => this.setPrewarmStatus(warm, {
                                currentPhase: phase === 'seeding' ? 'installing' : phase
                            })
                        };
                        flight = this.startDepsFlight(key, cwd, async (log, flightSignal) => {
                            await this.runDeps(repo, cwd, log, config.installCommand, { ...options, signal: flightSignal });
                            if (config.installCommand && await depsDirectoryExists(path.join(cwd, 'node_modules'))) {
                                const clone = getDepsCloner(cwd, log, options) ?? copyDepsDir;
                                await cacheInstalledDeps(repo, path.join(cwd, 'node_modules'), await readPackageManagerLock(cwd),
                                    clone, log, { ...this.deps, ...options, signal: flightSignal });
                            }
                        });
                    }
                }
                warm.flight = flight;
                try {
                    await this.joinDepsFlight(flight, signal, false);
                    readyLocks++;
                    this.setPrewarmStatus(warm, { ...await inspectDepsCache(repo), readyLocks });
                } catch (error) {
                    signal.throwIfAborted();
                    console.error(`预热分支 ${item.branch} 的依赖失败：`, error);
                } finally {
                    if (ownsFlight) await flight.drained;
                    warm.flight = undefined;
                }
            }
        } finally {
            if (prepared) {
                await withRepoLock(repo, () => removeWorktreeUnlocked(repo, cwd)).catch(error =>
                    console.error('清理预热工作树失败：', error));
            }
            if (!signal.aborted) {
                this.setPrewarmStatus(warm, { running: false, currentBranch: null, currentPhase: 'done' });
            }
        }
    }

    private depsKey(repo: string, hash: string) { return `${repoHash(repo)}:${hash}`; }

    private depsClonerForPrewarm() {
        return this.deps.cloneDirFn ?? ((this.deps.platform ?? process.platform) === 'darwin' ? undefined : copyDepsDir);
    }

    private async runDeps(repo: string, cwd: string, log: (s: string) => void, command: string | undefined, opts: InstallDepsOptions) {
        this.installingPaths.add(cwd);
        try {
            const { install = installDeps, ...defaults } = this.deps;
            await install(repo, cwd, log, command, {
                ...defaults, ...opts, cloneDirFn: opts.cloneDirFn ?? defaults.cloneDirFn, excludedWorktreePaths: this.installingPaths
            });
        } finally {
            this.installingPaths.delete(cwd);
        }
    }

    private getDepsFlight(key: string) {
        const flight = this.inFlightDeps.get(key);
        return flight?.controller.signal.aborted ? undefined : flight;
    }

    private startDepsFlight(key: string, cwd: string, run: (log: (s: string) => void, signal: AbortSignal) => Promise<void>) {
        const controller = new AbortController();
        let resolve!: () => void;
        const drained = new Promise<void>(done => { resolve = done; });
        const flight: InFlightDepInstall = {
            cwd, controller, drained, foregroundCount: 0, background: false, logs: [], listeners: new Set(),
            release: () => {
                if (this.inFlightDeps.get(key) === flight) this.inFlightDeps.delete(key);
                resolve();
            },
            promise: Promise.resolve().then(() => run(line => {
                flight.logs.push(line);
                if (flight.logs.length > 250) flight.logs.shift();
                for (const listener of flight.listeners) listener(line);
            }, controller.signal))
        };
        this.inFlightDeps.set(key, flight);
        return flight;
    }

    private async joinDepsFlight(flight: InFlightDepInstall, signal: AbortSignal, foreground: boolean,
        log?: (s: string) => void, use?: () => Promise<void>) {
        if (foreground) flight.foregroundCount++;
        else flight.background = true;
        if (log) {
            flight.logs.forEach(log);
            flight.listeners.add(log);
        }
        try {
            await untilAborted(flight.promise, signal);
            signal.throwIfAborted();
            await use?.();
        } finally {
            if (log) flight.listeners.delete(log);
            if (foreground) flight.foregroundCount--;
            else flight.background = false;
            if (!flight.foregroundCount && !flight.background) {
                flight.controller.abort();
                await flight.promise.catch(() => {});
                flight.release();
            }
        }
    }

    private async installForeground(run: PreviewRun, repo: string, cwd: string, config: RepoOverrideConfig) {
        const { instance: i, controller: { signal } } = run;
        const log = (line: string) => this.log(i, line);
        const onPhase: InstallDepsOptions['onPhase'] = (_, message) => this.update(i, 'installing', message);
        if (!config.installCommand && !await fs.stat(path.join(cwd, 'package.json')).then(stat => stat.isFile(), error => {
            if (error.code === 'ENOENT') return false;
            throw error;
        })) return;
        const { hash } = await readPackageManagerLock(cwd);
        signal.throwIfAborted();
        const key = this.depsKey(repo, hash);
        const opts = {
            cloneDirFn: config.prewarmAllBranches === true ? this.depsClonerForPrewarm() : this.deps.cloneDirFn,
            onPhase, branchHint: i.ref
        };
        const current = config.installCommand ? undefined : this.getDepsFlight(key);
        if (current) {
            this.update(i, 'installing', '正在接管后台依赖预热…');
            return this.joinDepsFlight(current, signal, true, log, () =>
                copyInstalledDeps(current.cwd, cwd, hash, log, { ...this.deps, ...opts, signal }));
        }
        this.foregroundOtherLockCount++;
        try {
            if (config.installCommand) {
                await this.runDeps(repo, cwd, log, config.installCommand, { ...opts, signal });
            } else {
                const flight = this.startDepsFlight(key, cwd, (flightLog, flightSignal) =>
                    this.runDeps(repo, cwd, flightLog, undefined, { ...opts, signal: flightSignal }));
                try { await this.joinDepsFlight(flight, signal, true, log); }
                finally { await flight.drained; }
            }
        } finally {
            if (--this.foregroundOtherLockCount === 0) {
                for (const wake of this.foregroundInstallWaiters) wake();
            }
        }
    }

    start(repo: string, ref: string, opts: StartOptions & { sha?: string; label?: string } = {}) {
        return this.startTarget({ repo, ref, sha: opts.sha, label: opts.label || ref, sessionHash: repoHash(repo) }, opts);
    }

    async startFromDirectory(dir: string, label: string, opts: StartOptions & { repo?: string } = {}) {
        const repo = opts.repo ? await git(opts.repo, 'rev-parse', '--show-toplevel') : undefined;
        // 在仓库锁内校验并登记实例；安装、探活和 waitReady 均在锁外完成。
        const { started } = await withRepoLock(repo ?? dir, async () => {
            const target = await validateTaskWorktreeDirectory(dir, repo ? repoHash(repo) : undefined);
            return { started: this.startTarget({
                repo: repo ?? target.realDir,
                directory: target.realDir,
                ref: `dir:${target.repoHash}:${target.taskId}`,
                sha: `dir-${target.taskId}`,
                label: label || `任务工作区 #${target.taskId}`,
                sessionHash: target.repoHash
            }, opts) };
        });
        return started;
    }

    private async startTarget(target: PreviewTarget, opts: StartOptions): Promise<PreviewInstance> {
        const existing = this.runs.get(target.ref);
        if (existing) {
            const i = existing.instance;
            const shaMatches = target.ref === '__working__' || !target.sha || i.sha === target.sha;
            if (!existing.controller.signal.aborted && i.status !== 'error' && shaMatches) {
                i.lastUsedAt = Date.now();
                if (existing.slot) existing.slot.entry.lastUsedAt = i.lastUsedAt;
                return opts.waitReady ? existing.ready! : i;
            }
            const generation = this.generation;
            await this.stopUnlocked(target.ref);
            if (generation !== this.generation) return i;
            return this.startTarget(target, opts);
        }

        const now = Date.now();
        const instance: PreviewInstance = {
            id: randomUUID(), ref: target.ref, sha: target.sha ?? '', label: target.label,
            status: 'preparing', statusMessage: target.directory ? '正在准备任务工作区预览' : '正在准备预览',
            upstreamPort: null, proxyPort: null, previewUrl: null,
            worktreePath: target.directory ?? null, startedAt: now, lastUsedAt: now, logs: []
        };
        const run: PreviewRun = { instance, controller: new AbortController() };
        this.watchExit();
        this.runs.set(target.ref, run);
        this.instances.set(target.ref, instance);
        run.ready = this.launch(run, target, opts);
        return opts.waitReady ? run.ready : instance;
    }

    private async launch(run: PreviewRun, target: PreviewTarget, opts: StartOptions) {
        const i = run.instance;
        const { signal } = run.controller;
        const config = opts.config ?? {};
        try {
            const active = [...this.runs.values()].filter(other => other !== run && !other.controller.signal.aborted)
                .sort((a, b) => a.instance.lastUsedAt - b.instance.lastUsedAt);
            const limit = Math.max(1, config.maxConcurrentInstances || 4);
            while (active.length >= limit) await this.stop(active.shift()!.instance.ref);

            await opts.hooks?.onBeforeLockAcquire?.();
            let cwd = target.directory;
            if (!cwd && i.ref === '__working__') {
                signal.throwIfAborted();
                i.sha = await resolveRefToSha(target.repo, i.ref);
                cwd = target.repo;
            }
            let installed = false;
            cwd ??= await withRepoLock(target.repo, async () => {
                signal.throwIfAborted();
                try {
                    i.sha = await resolveRefToSha(target.repo, i.ref);
                }
                catch (error) {
                    throw new Error(BRANCH_DELETED_START_CANCEL_MSG);
                }
                if (target.sha && target.sha !== i.sha) i.sha = await resolveRefToSha(target.repo, target.sha);
                const lockhash = await committedLockHash(target.repo, i.sha);
                const slot = (await this.prepareSlot(target.repo, i.ref, i.sha, lockhash, config, signal))!;
                if (signal.aborted) {
                    this.occupiedSlots.delete(slot.dest);
                    signal.throwIfAborted();
                }
                run.slot = slot;
                i.worktreePath = slot.cwd;
                installed = slot.installed;
                return slot.cwd;
            });
            signal.throwIfAborted();
            i.worktreePath ??= cwd;
            run.activity = this.activate(run, target, cwd, config, installed, opts.hooks);
            await run.activity;
        }
        catch (error) {
            if (!signal.aborted) {
                i.error = error instanceof Error ? error.message : String(error);
                this.update(i, 'error', `启动失败：${i.error}`);
                if (i.error === BRANCH_DELETED_START_CANCEL_MSG) this.instances.delete(i.ref);
                if (!run.process && !run.proxy) this.forget(run);
            }
        }
        finally {
            run.activity = undefined;
        }
        return i;
    }

    private async activate(run: PreviewRun, target: PreviewTarget, cwd: string, config: RepoOverrideConfig,
        installed: boolean, hooks?: StartInstanceHooks) {
        const i = run.instance;
        const { signal } = run.controller;
        const command = await previewCommand(cwd, config.devCommand);
        if (i.ref !== '__working__' && !installed) {
            this.update(i, 'installing', '正在准备依赖');
            await hooks?.onInstallStart?.();
            await this.installForeground(run, target.repo, cwd, config);
        }

        const maxAttempts = 5;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            signal.throwIfAborted();
            const port = await this.allocatePort();
            signal.throwIfAborted();
            try {
                if ([...this.runs.values()].some(other => other.instance.upstreamPort === port)) {
                    throw new PreviewPortInUse(`端口 ${port} 已被占用（EADDRINUSE）`);
                }
                i.upstreamPort = port;
                this.update(i, 'starting', '正在启动预览服务');
                const proc = spawnPreview(cwd, port, command(port), line => this.log(i, line), () => {
                    if (i.status === 'ready' && !signal.aborted && run.process === proc) {
                        void this.stopUnlocked(i.ref, '预览进程已退出').catch(error => console.error('清理预览进程失败：', error));
                    }
                });
                run.process = proc;
                await proc.waitReady(signal);
                run.proxy = await createProxy(port, 0,
                    this.sessionStore ? {
                        repoHash: target.sessionHash, sessionStore: this.sessionStore,
                        getRepoConfig: () => this.getRepoConfig ? this.getRepoConfig(target.sessionHash) : Promise.resolve(config),
                        onSessionUpdated: info => {
                            if (this.runs.get(i.ref) === run) this.emit('session:update', info);
                        }
                    } : undefined,
                    () => this.getAllowedParentOrigins());
                signal.throwIfAborted();
                proc.assertRunning();
                i.proxyPort = run.proxy.port;
                i.previewUrl = `http://127.0.0.1:${i.proxyPort}`;
                this.update(i, 'ready', '预览已就绪');
                return;
            }
            catch (error) {
                if (signal.aborted) { signal.throwIfAborted(); }
                await this.release(run);
                if (!(error instanceof PreviewPortInUse) || attempt === maxAttempts) throw error;
                this.log(i, `${error.message}，正在换用新端口重试`);
            }
        }
    }

    private async release(run: PreviewRun) {
        const i = run.instance;
        await run.proxy?.close();
        run.proxy = undefined;
        i.previewUrl = i.proxyPort = i.upstreamPort = null;
        if (run.process) {
            // 即便启动命令已经退出，组内也可能还有 dev server 子进程。
            const options = { graceMs: 2500, ...this.terminateOptions };
            try {
                await terminateProcessTree(run.process.pid, options);
            } catch (error) {
                const code = ((error as Error).cause as NodeJS.ErrnoException | undefined)?.code;
                if (process.platform !== 'darwin' || options.killFn || code !== 'EPERM') throw error;
                // 端口冲突会立即唤醒探活，macOS 上此时进程组可能正在退出。
                await delay(50);
                await terminateProcessTree(run.process.pid, options);
            }
            run.process = undefined;
        }
    }

    async stopUnlocked(ref: string, reason?: string): Promise<void> {
        const run = this.runs.get(ref);
        if (!run) {
            const i = this.instances.get(ref);
            if (i && i.status !== 'stopped') this.update(i, 'stopped', '预览已停止');
            if (ref.startsWith('dir:')) this.instances.delete(ref);
            return;
        }
        return this.stopTrackedRun(run, reason);
    }

    private stopTrackedRun(run: PreviewRun, reason?: string) {
        if (run.stopping) return run.stopping;
        run.controller.abort();
        run.stopping = this.stopRun(run, reason).finally(() => {
            run.stopping = undefined;
        });
        return run.stopping;
    }

    private async stopRun(run: PreviewRun, reason?: string) {
        const i = run.instance;
        if (reason) {
            i.error = reason;
            this.update(i, 'error', reason);
        }
        try {
            // 正在等待仓库锁的 launch 会在拿到锁后看到 abort，无需在锁内反等它。
            try {
                await run.activity;
            }
            catch (error) {
                if (!(error instanceof Error && error.name === 'AbortError')) throw error;
            }
            finally {
                await this.release(run);
            }
        }
        catch (error) {
            i.error = error instanceof Error ? error.message : String(error);
            this.update(i, 'error', `停止预览失败：${i.error}`);
            throw error;
        }
        if (!reason) this.update(i, 'stopped', '预览已停止');
        if (this.instances.get(i.ref) === i && (i.ref.startsWith('dir:') || reason === BRANCH_DELETED_START_CANCEL_MSG)) {
            this.instances.delete(i.ref);
        }
        this.forget(run);
    }

    async stopByWorktreePath(worktreePath: string) {
        const resolved = await fs.realpath(worktreePath).catch(() => path.resolve(worktreePath));
        for (const run of this.runs.values()) {
            if (run.instance.worktreePath === resolved) await this.stopUnlocked(run.instance.ref);
        }
    }

    stop(ref: string) { return this.stopUnlocked(ref); }

    async stopAllUnlocked() {
        await Promise.all([
            ...[...this.instances.keys()].map(ref => this.stopUnlocked(ref)),
            ...[...this.drainingRuns].map(run => this.stopTrackedRun(run))
        ]);
    }

    detachAndStopAllInBackground() {
        this.generation++;
        const fullPrewarms = [...this.prewarms].filter(warm => warm.full).map(warm => warm.completion);
        const flights = [...this.inFlightDeps.values()].map(flight => flight.drained);
        const detached = [...this.runs.values()];
        this.runs.clear();
        this.instances.clear();
        for (const run of detached) this.drainingRuns.add(run);
        for (const run of detached) {
            void this.stopTrackedRun(run).catch(error => console.error('后台停止预览失败：', error));
        }
        return Promise.all([this.cancelPrewarm(), ...fullPrewarms, ...flights]);
    }

    async stopAll() {
        const prewarms = [...this.prewarms].map(warm => warm.completion);
        await Promise.all([this.cancelPrewarm(), this.stopAllUnlocked(), ...prewarms]);
    }

    dispose() { return this.stopAll(); }
}
