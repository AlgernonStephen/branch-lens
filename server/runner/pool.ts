import { EventEmitter } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import type { PreviewInstance, RepoOverrideConfig } from '../types.js';
import { repoHash, resolveRefToSha } from '../git/tree.js';
import { prepareWorktree } from '../git/worktree.js';
import { installDeps } from './deps.js';
import { createProxy, normalizeLocalOrigin } from './proxy.js';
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
    private reserved = new Set<number>();
    private sessionStore?: RepoSessionStore;
    private parentOrigin = 'http://127.0.0.1:4950';
    private allowedParentOrigins = new Set<string>(['http://127.0.0.1:4950', 'http://localhost:4950']);
    constructor(sessionStore?: RepoSessionStore) {
        super();
        this.sessionStore = sessionStore;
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
    configureServerPort(port: number, extraOrigins: string[] = []) {
        const primary = normalizeLocalOrigin(`http://127.0.0.1:${port}`);
        const localhost = normalizeLocalOrigin(`http://localhost:${port}`);
        const nextAllowed = new Set<string>();
        if (primary)
            nextAllowed.add(primary);
        if (localhost)
            nextAllowed.add(localhost);
        for (const extra of extraOrigins) {
            const normalized = normalizeLocalOrigin(extra);
            if (normalized)
                nextAllowed.add(normalized);
        }
        if (nextAllowed.size > 0) {
            this.allowedParentOrigins = nextAllowed;
            if (primary)
                this.parentOrigin = primary;
        }
    }
    selectParentOrigin(origin: string | null | undefined) {
        const normalized = normalizeLocalOrigin(origin);
        if (normalized && this.allowedParentOrigins.has(normalized)) {
            this.parentOrigin = normalized;
        }
    }
    getParentOrigin(): string {
        return this.parentOrigin;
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
        const sha = opts.sha ? await resolveRefToSha(repo, opts.sha) : await resolveRefToSha(repo, ref);
        const i: PreviewInstance = {
            id: randomUUID(),
            ref,
            sha,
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
        const task = this.launch(repo, i, opts.config || {}).finally(() => this.pending.delete(ref));
        this.pending.set(ref, task);
        return opts.waitReady ? task : i;
    }
    private async launch(repo: string, i: PreviewInstance, config: RepoOverrideConfig) {
        const stopped = () => i.status === 'stopped';
        try {
            const active = [...this.instances.values()].filter(x => x !== i && !['stopped', 'error'].includes(x.status)).sort((a, b) => a.lastUsedAt - b.lastUsedAt);
            while (active.length >= (config.maxConcurrentInstances || 4))
                await this.stop(active.shift()!.ref);
            const cwd = i.ref === '__working__' ? repo : await prepareWorktree(repo, createHash('sha256').update(i.ref).digest('hex').slice(0, 16), i.sha, config.copyFiles);
            i.worktreePath = cwd;
            if (stopped())
                return i;
            if (i.ref !== '__working__') {
                this.update(i, 'installing', '正在准备依赖');
                await installDeps(repo, cwd, s => this.log(i, s), config.installCommand);
            }
            if (stopped())
                return i;
            const upstream = await findFreePort(this.reserved);
            if (stopped()) {
                this.reserved.delete(upstream);
                return i;
            }
            i.upstreamPort = upstream;
            const proxy = await createProxy(
                upstream,
                0,
                this.sessionStore ? { repoHash: repoHash(repo), sessionStore: this.sessionStore } : undefined,
                () => this.parentOrigin
            );
            if (stopped()) {
                await proxy.close();
                this.reserved.delete(upstream);
                return i;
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
                return i;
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
        }
        catch (e) {
            if (stopped())
                return i;
            i.error = e instanceof Error ? e.message : String(e);
            this.update(i, 'error', `启动失败：${i.error}`);
        }
        return i;
    }
    async stop(ref: string) {
        const i = this.instances.get(ref);
        if (!i)
            return;
        this.update(i, 'stopped', '预览已停止');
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
    async stopAll() {
        await Promise.all([...this.instances.keys()].map(r => this.stop(r)));
    }
}
