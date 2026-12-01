import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { PreviewInstance, RepoOverrideConfig } from '../types.js';
import { git, repoHash, resolveRefToSha } from '../git/tree.js';
import { prepareWorktreeUnlocked, worktreeSlotsFile, worktreeSlotPath } from '../git/worktree.js';
import { withRepoLock } from '../core/repoLock.js';
import { terminateProcessTree, type TerminateProcessTreeOptions } from '../core/processTree.js';
import { dataHome, writePrivateJson } from '../store/configStore.js';
import { HttpError } from '../http/errors.js';
import { committedLockHash, hasInstalledDeps, installDeps, readPackageManagerLock } from './deps.js';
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
}

async function isDirectory(dir: string) {
    try { return (await fs.stat(dir)).isDirectory(); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
    }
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
    private generation = 0;

    constructor(
        private readonly sessionStore?: RepoSessionStore,
        private readonly allowedParentOrigins: ParentOriginsSource = [],
        private readonly terminateOptions?: Omit<TerminateProcessTreeOptions, 'initialSignal'>,
        private readonly allocatePort = findFreePort,
        private readonly getRepoConfig?: (repoHash: string) => Promise<RepoOverrideConfig | undefined>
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
            if (!await isDirectory(dest)) {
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
        void this.cancelPrewarm(repo);
        const warm: Prewarm = { repo, controller: new AbortController() };
        this.watchExit();
        this.prewarms.add(warm);
        warm.timer = setTimeout(() => {
            warm.timer = undefined;
            warm.completion = this.prewarm(warm, config).catch(error => {
                if (error.name !== 'AbortError') console.error('预热工作树失败：', error);
            }).finally(() => {
                this.prewarms.delete(warm);
                this.unwatchExit();
            });
        }, 800).unref();
    }

    private async prewarm(warm: Prewarm, config: RepoOverrideConfig) {
        const { repo, controller: { signal } } = warm;
        const [manifest, installed] = await Promise.all([
            fs.stat(path.join(repo, 'package.json')).catch(error => {
                if (error.code !== 'ENOENT') throw error;
            }),
            isDirectory(path.join(repo, 'node_modules'))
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
                warm.activity = installDeps(repo, slot.cwd, () => {}, config.installCommand, signal);
                await warm.activity;
            }
        } finally {
            this.occupiedSlots.delete(slot.dest);
        }
    }

    async cancelPrewarm(repo?: string) {
        const active: Promise<void>[] = [];
        for (const warm of this.prewarms) {
            if (repo !== undefined && warm.repo !== repo) continue;
            warm.controller.abort();
            if (warm.timer) {
                clearTimeout(warm.timer);
                this.prewarms.delete(warm);
            }
            if (warm.activity) active.push(warm.activity);
        }
        this.unwatchExit();
        await Promise.all(active.map(activity => activity.catch(error => {
            if (error.name !== 'AbortError') console.error('停止预热工作树失败：', error);
        })));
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
            await installDeps(target.repo, cwd, line => this.log(i, line), config.installCommand, signal);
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
                await delay(50, undefined, { ref: false });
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
            this.cancelPrewarm(),
            ...[...this.instances.keys()].map(ref => this.stopUnlocked(ref)),
            ...[...this.drainingRuns].map(run => this.stopTrackedRun(run))
        ]);
    }

    detachAndStopAllInBackground() {
        this.generation++;
        void this.cancelPrewarm();
        const detached = [...this.runs.values()];
        this.runs.clear();
        this.instances.clear();
        for (const run of detached) this.drainingRuns.add(run);
        for (const run of detached) {
            void this.stopTrackedRun(run).catch(error => console.error('后台停止预览失败：', error));
        }
    }

    stopAll() { return this.stopAllUnlocked(); }
    async dispose() {
        const prewarms = [...this.prewarms].map(warm => warm.completion);
        await Promise.all([this.stopAllUnlocked(), ...prewarms]);
    }
}
