import { EventEmitter } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import type { PreviewInstance, RepoOverrideConfig } from '../types.js';
import { repoHash, resolveRefToSha } from '../git/tree.js';
import { prepareWorktreeUnlocked } from '../git/worktree.js';
import { withRepoLock } from '../core/repoLock.js';
import { installDeps } from './deps.js';
import { createProxy } from './proxy.js';
import type { RepoSessionStore } from './sessionStore.js';

export async function findFreePort(reserved: Set<number>) {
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
    private proxies = new Map<string, Awaited<ReturnType<typeof createProxy>>>();
    private pending = new Map<string, Promise<PreviewInstance>>();
    private cancelReasons = new Map<string, string>();
    private reserved = new Set<number>();
    private sessionStore?: RepoSessionStore;
    private readonly allowedParentOrigins: readonly string[];
    constructor(sessionStore?: RepoSessionStore, allowedParentOrigins: readonly string[] = []) {
        super();
        this.sessionStore = sessionStore;
        this.allowedParentOrigins = Object.freeze([...allowedParentOrigins]);
        const cleanup = () => {
            for (const p of this.children.values())
                if (p.pid)
                    try {
                        process.kill(-p.pid, 'SIGTERM');
                    }
                    catch {
                    }
            for (const p of this.proxies.values())
                void p.close();
        };
        process.once('exit', cleanup);
    }
    getAllowedParentOrigins(): readonly string[] {
        return this.allowedParentOrigins;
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
    } = {}) {
        const existing = this.instances.get(ref);
        if (existing && !['error', 'stopped'].includes(existing.status) && (!opts.sha || existing.sha === opts.sha)) {
            existing.lastUsedAt = Date.now();
            if (opts.waitReady && this.pending.has(ref))
                return this.pending.get(ref)!;
            return existing;
        }
        if (existing)
            await this.stop(ref);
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
        const task = this.launch(repo, i, opts.config || {}, opts.sha).finally(() => {
            this.pending.delete(ref);
            this.cancelReasons.delete(i.id);
        });
        this.pending.set(ref, task);
        return opts.waitReady ? task : i;
    }
    private async launch(repo: string, i: PreviewInstance, config: RepoOverrideConfig, requestedSha?: string) {
        const stopped = () => i.status === 'stopped' || this.cancelReasons.has(i.id);
        const finishIfCancelled = () => {
            const reason = this.cancelReasons.get(i.id);
            if (reason) {
                i.error = reason;
                this.update(i, 'error', reason);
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

            // 锁策略：在仓库互斥锁内重新解析 ref 并准备 worktree，与分支删除串行执行；
            // 锁内只做 git 校验与 worktree 准备，绝不把依赖安装与 dev server 启动放入锁内。
            const cwd = await withRepoLock(repo, async () => {
                if (stopped())
                    return null;
                let resolvedSha: string;
                try {
                    if (i.ref !== '__working__') {
                        // 即使传入了 requestedSha，也必须确认分支 ref 在锁内仍然存在，防止与删除分支竞态残留 worktree
                        const currentRefSha = await resolveRefToSha(repo, i.ref);
                        resolvedSha = requestedSha ? await resolveRefToSha(repo, requestedSha) : currentRefSha;
                    }
                    else {
                        resolvedSha = await resolveRefToSha(repo, '__working__');
                    }
                }
                catch {
                    throw new Error(`分支「${i.ref}」不存在或已被删除，无法启动预览`);
                }
                i.sha = resolvedSha;
                if (stopped())
                    return null;
                if (i.ref === '__working__')
                    return repo;
                const slot = createHash('sha256').update(i.ref).digest('hex').slice(0, 16);
                return prepareWorktreeUnlocked(repo, slot, i.sha, config.copyFiles);
            });

            if (!cwd || stopped())
                return finishIfCancelled();
            i.worktreePath = cwd;
            if (i.ref !== '__working__') {
                this.update(i, 'installing', '正在准备依赖');
                await installDeps(repo, cwd, s => this.log(i, s), config.installCommand);
            }
            if (stopped())
                return finishIfCancelled();
            const upstream = await findFreePort(this.reserved);
            if (stopped()) {
                this.reserved.delete(upstream);
                return finishIfCancelled();
            }
            i.upstreamPort = upstream;
            const proxy = await createProxy(
                upstream,
                0,
                this.sessionStore ? { repoHash: repoHash(repo), sessionStore: this.sessionStore } : undefined,
                this.allowedParentOrigins
            );
            if (stopped()) {
                await proxy.close();
                this.reserved.delete(upstream);
                return finishIfCancelled();
            }
            this.proxies.set(i.ref, proxy);
            i.proxyPort = proxy.port;
            i.previewUrl = `http://127.0.0.1:${proxy.port}`;
            let pkg: any = {};
            try {
                pkg = JSON.parse(await fs.readFile(path.join(cwd, 'package.json'), 'utf8'));
            }
            catch {
            }
            const isVite = !!({ ...pkg.dependencies, ...pkg.devDependencies }).vite;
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
            if (stopped())
                return finishIfCancelled();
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
            child.stdout?.on('data', d => this.log(i, String(d)));
            child.stderr?.on('data', d => this.log(i, String(d)));
            child.on('error', e => {
                i.error = e.message;
                this.update(i, 'error', '预览进程启动失败');
            });
            child.on('exit', () => {
                this.children.delete(i.ref);
                if (!['stopped', 'error'].includes(i.status)) {
                    i.error = '预览进程已退出';
                    this.update(i, 'error', i.error);
                }
            });
            const deadline = Date.now() + 45000;
            while (Date.now() < deadline && i.status === 'starting') {
                const ready = await new Promise<boolean>(r => {
                    const req = http.get(`http://127.0.0.1:${upstream}/`, res => {
                        res.resume();
                        r(true);
                    });
                    req.on('error', () => r(false));
                    req.setTimeout(500, () => req.destroy());
                });
                if (ready && !stopped()) {
                    this.update(i, 'ready', '预览已就绪');
                    return i;
                }
                await new Promise(r => setTimeout(r, 250));
            }
            if (i.status === 'starting')
                throw new Error('预览服务启动超时');
            if (stopped())
                return finishIfCancelled();
        }
        catch (e) {
            if (stopped())
                return finishIfCancelled();
            i.error = e instanceof Error ? e.message : String(e);
            this.update(i, 'error', `启动失败：${i.error}`);
            if (/不存在或已被删除/.test(i.error) && this.instances.get(i.ref) === i) {
                this.instances.delete(i.ref);
            }
        }
        return i;
    }
    /**
     * 锁策略说明：停止实例不涉及 git 仓库写操作，因此绝不获取 `withRepoLock`，
     * 供已持有仓库锁的删除/清理流程安全调用，避免死锁。
     */
    async stopUnlocked(ref: string, cancelReason?: string) {
        const i = this.instances.get(ref);
        if (!i)
            return;
        if (cancelReason) {
            this.cancelReasons.set(i.id, cancelReason);
            i.error = cancelReason;
            this.update(i, 'stopped', cancelReason);
        }
        else {
            this.update(i, 'stopped', '预览已停止');
        }
        const child = this.children.get(ref);
        if (child?.pid) {
            try {
                process.kill(-child.pid, 'SIGTERM');
            }
            catch {
            }
            const pid = child.pid;
            const timer = setTimeout(() => {
                try {
                    process.kill(-pid, 'SIGKILL');
                }
                catch {
                }
            }, 2500);
            timer.unref();
            child.once('exit', () => clearTimeout(timer));
        }
        const proxy = this.proxies.get(ref);
        if (proxy) {
            await proxy.close();
            this.proxies.delete(ref);
        }
        if (i.upstreamPort)
            this.reserved.delete(i.upstreamPort);
    }
    async stop(ref: string) {
        return this.stopUnlocked(ref);
    }
    async stopAllUnlocked() {
        await Promise.all([...this.instances.keys()].map(r => this.stopUnlocked(r)));
    }
    async stopAll() {
        return this.stopAllUnlocked();
    }
}
