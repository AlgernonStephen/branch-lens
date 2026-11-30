import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { PreviewInstance, RepoOverrideConfig } from '../types.js';
import { git, repoHash, resolveRefToSha } from '../git/tree.js';
import { prepareWorktreeUnlocked } from '../git/worktree.js';
import { withRepoLock } from '../core/repoLock.js';
import { terminateProcessTree, type TerminateProcessTreeOptions } from '../core/processTree.js';
import { dataHome } from '../store/configStore.js';
import { HttpError } from '../http/errors.js';
import { installDeps } from './deps.js';
import { createProxy, type ParentOriginsSource } from './proxy.js';
import { findFreePort, previewCommand, PreviewPortInUse, spawnPreview } from './previewProcess.js';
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
        for (const run of this.runs.values()) {
            run.controller.abort();
            if (run.process?.pid) {
                try { process.kill(-run.process.pid, 'SIGTERM'); }
                catch { /* 退出钩子只能尽力通知仍存活的进程组。 */ }
            }
        }
    };

    private forget(run: PreviewRun) {
        const { ref } = run.instance;
        if (this.runs.get(ref) === run) this.runs.delete(ref);
        if (!this.runs.size) process.off('exit', this.onExit);
    }

    private update(i: PreviewInstance, status: PreviewInstance['status'], message: string) {
        i.status = status;
        i.statusMessage = message;
        this.emit('instance:update', { ...i });
    }

    private log(i: PreviewInstance, line: string) {
        i.logs.push(line);
        if (i.logs.length > 250) i.logs.shift();
        this.emit('instance:log', { ref: i.ref, line });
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
            if (!existing.controller.signal.aborted && i.status !== 'error' && (!target.sha || i.sha === target.sha)) {
                i.lastUsedAt = Date.now();
                return opts.waitReady ? existing.ready! : i;
            }
            await this.stopUnlocked(target.ref);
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
        if (!this.runs.size) process.once('exit', this.onExit);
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
            const cwd = target.directory ?? await withRepoLock(target.repo, async () => {
                signal.throwIfAborted();
                try {
                    i.sha = await resolveRefToSha(target.repo, i.ref);
                }
                catch (error) {
                    if (i.ref === '__working__') throw error;
                    throw new Error(BRANCH_DELETED_START_CANCEL_MSG);
                }
                if (i.ref === '__working__') return target.repo;
                if (target.sha) i.sha = await resolveRefToSha(target.repo, target.sha);
                const slot = createHash('sha256').update(i.ref).digest('hex').slice(0, 16);
                return prepareWorktreeUnlocked(target.repo, slot, i.sha, config.copyFiles);
            });
            i.worktreePath = target.directory ?? await fs.realpath(cwd);
            signal.throwIfAborted();
            run.activity = this.activate(run, target, cwd, config, opts.hooks);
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

    private async activate(run: PreviewRun, target: PreviewTarget, cwd: string, config: RepoOverrideConfig, hooks?: StartInstanceHooks) {
        const i = run.instance;
        const { signal } = run.controller;
        const command = await previewCommand(cwd, config.devCommand);
        if (i.ref !== '__working__') {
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
                        onSessionUpdated: info => this.emit('session:update', info)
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
            await terminateProcessTree(run.process.pid, { graceMs: 2500, ...this.terminateOptions });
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
        if (run.stopping) return run.stopping;
        run.controller.abort();
        run.stopping = this.stopRun(run, reason);
        try {
            await run.stopping;
        }
        finally {
            run.stopping = undefined;
        }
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
        if (i.ref.startsWith('dir:') || reason === BRANCH_DELETED_START_CANCEL_MSG) this.instances.delete(i.ref);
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
        await Promise.all([...this.instances.keys()].map(ref => this.stopUnlocked(ref)));
    }

    stopAll() { return this.stopAllUnlocked(); }
    dispose() { return this.stopAllUnlocked(); }
}
