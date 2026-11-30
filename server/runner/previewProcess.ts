import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { isPlainObject } from '../core/input.js';
import { packageDependencies, readPackageManifest } from '../core/packageManifest.js';

export function findFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const socket = net.createServer();
        socket.once('error', reject);
        socket.listen(0, '127.0.0.1', () => {
            const { port } = socket.address() as AddressInfo;
            socket.close(() => resolve(port));
        });
    });
}

export async function previewCommand(cwd: string, override?: string, platform = process.platform) {
    if (override) {
        return (port: number) => ({ command: override.replaceAll('{port}', String(port)), args: [], shell: true });
    }
    const pkg = await readPackageManifest(cwd);
    const vite = !!packageDependencies(pkg).vite;
    const dev = isPlainObject(pkg?.scripts) ? pkg.scripts.dev : undefined;
    if (!vite && (typeof dev !== 'string' || !dev.trim())) {
        const reason = pkg ? '未检测到可用的前端开发脚本（scripts.dev）' : '未检测到有效的 package.json';
        throw new Error(`当前仓库${reason}。可直接使用「代码差异」查看改动，或在「设置 → 项目启动参数」中配置自定义启动命令（devCommand）。`);
    }
    const windows = platform === 'win32';
    const bin = path.join(cwd, 'node_modules', '.bin', windows ? 'vite.cmd' : 'vite');
    return (port: number) => {
        const localVite = vite && existsSync(bin);
        const args = vite ? (localVite ? [] : ['vite']) : ['run', 'dev', '--'];
        args.push('--port', String(port), '--host', '127.0.0.1');
        if (vite) args.push('--strictPort');
        if (windows) {
            // cwd 已传给 spawn，使用固定相对路径使仓库路径无需经过 cmd.exe 解析。
            const command = vite ? (localVite ? 'node_modules\\.bin\\vite.cmd' : 'npx') : 'npm';
            return { command: 'cmd.exe', args: ['/d', '/c', command, ...args], shell: false };
        }
        return { command: vite ? (localVite ? bin : 'npx') : 'npm', args, shell: false };
    };
}

export function respondsToHttp(port: number, signal: AbortSignal): Promise<boolean> {
    return new Promise(resolve => {
        let settled = false;
        const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            resolve(ok);
        };
        const req = http.get({ hostname: '127.0.0.1', port, agent: false, signal }, res => {
            res.resume();
            finish(true);
        });
        req.on('error', () => finish(false));
        req.once('close', () => finish(false));
        req.setTimeout(500, () => {
            finish(false);
            req.destroy();
        });
    });
}

export class PreviewPortInUse extends Error {}

function reportsPortConflict(line: string, port: number): boolean {
    if (!/EADDRINUSE|address already in use|port \d+ is already in use/i.test(line)) return false;
    // Vite 的 HMR 可独占另一个端口，其告警不影响 HTTP 预览。
    const ports = [...line.matchAll(/(?:\bport\s+|:)(\d+)\b/gi)];
    return ports.length === 0 || ports.some(match => Number(match[1]) === port);
}

export function spawnPreview(
    cwd: string,
    port: number,
    spec: { command: string; args: string[]; shell: boolean },
    log: (line: string) => void,
    onExit: () => void
) {
    const child = spawn(spec.command, spec.args, {
        cwd, shell: spec.shell, detached: process.platform !== 'win32',
        env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let failure: Error | undefined;
    const output = (line: string) => {
        log(line);
        if (reportsPortConflict(line, port)) {
            failure = new PreviewPortInUse(`端口 ${port} 已被占用（EADDRINUSE）`);
        }
    };
    for (const input of [child.stdout, child.stderr]) {
        createInterface({ input, crlfDelay: Infinity }).on('line', output);
    }
    child.once('error', error => {
        failure = error;
        onExit();
    });
    child.once('exit', () => {
        failure ??= new Error('预览进程已退出');
        onExit();
    });

    return {
        pid: child.pid,
        async waitReady(signal: AbortSignal) {
            const deadline = Date.now() + 45_000;
            while (Date.now() < deadline) {
                signal.throwIfAborted();
                if (failure) throw failure;
                const ready = await respondsToHttp(port, signal);
                if (failure) throw failure;
                if (ready) return;
                await delay(250, undefined, { signal });
            }
            throw new Error('预览服务启动超时');
        },
        assertRunning() {
            if (failure) throw failure;
        }
    };
}
