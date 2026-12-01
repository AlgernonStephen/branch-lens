import { existsSync } from 'node:fs';
import { SHARE_ENV, Worker } from 'node:worker_threads';
import type { CpuReply, CpuRequest, CpuResult } from './cpuWorker.js';

export const MAX_WORKERS = 2;
const IDLE_TIMEOUT_MS = 180_000;

function findWorker() {
    return [new URL('./cpuWorker.js', import.meta.url), new URL('./cpuWorker.ts', import.meta.url)].find(url => existsSync(url));
}

export function asBuffer(bytes: Uint8Array): Buffer {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

interface Job {
    request: CpuRequest;
    resolve: (result: unknown) => void;
    reject: (error: unknown) => void;
    fallback: () => void;
}

interface Slot {
    worker: Worker;
    ready: boolean;
    job?: Job;
    timer?: NodeJS.Timeout;
    terminating?: Promise<number>;
}

export class CpuPool {
    private readonly slots = new Set<Slot>();
    private readonly queue: Job[] = [];
    private readonly idleTimeoutMs: number;
    private workerUrl: URL | undefined;
    private warned = false;
    private disposed = false;

    constructor({ idleTimeoutMs = IDLE_TIMEOUT_MS, workerUrl = findWorker() }: {
        idleTimeoutMs?: number;
        workerUrl?: URL | null;
    } = {}) {
        this.idleTimeoutMs = idleTimeoutMs;
        this.workerUrl = workerUrl && existsSync(workerUrl) ? workerUrl : undefined;
    }

    run<R extends CpuRequest, T>(
        request: R, fallback: () => T | Promise<T>
    ): Promise<CpuResult<R['kind']> | T> {
        return new Promise((resolve, reject) => {
            if (this.disposed) {
                reject(new Error('CPU 工作线程池已关闭'));
                return;
            }
            this.queue.push({
                request, resolve: result => resolve(result as CpuResult<R['kind']>), reject,
                fallback: () => { void Promise.resolve().then(fallback).then(resolve, reject); }
            });
            this.drain();
        });
    }

    private drain() {
        if (!this.queue.length || this.disposed) return;
        if (!this.workerUrl) {
            if (!this.warned) this.useMainThread();
            for (const job of this.queue.splice(0)) job.fallback();
            return;
        }
        while (this.queue.length) {
            let slot = [...this.slots].find(item => !item.job && !item.terminating);
            if (!slot) {
                if (this.slots.size >= MAX_WORKERS) return;
                try {
                    slot = this.startWorker(this.workerUrl);
                } catch (error) {
                    this.useMainThread(error);
                    this.drain();
                    return;
                }
            }
            clearTimeout(slot.timer);
            slot.worker.ref();
            slot.job = this.queue.shift()!;
            try {
                slot.worker.postMessage(slot.job.request);
            } catch (error) {
                slot.job.reject(error);
                this.setIdle(slot);
            }
        }
    }

    private startWorker(url: URL): Slot {
        // Node 22 的源码 Worker 可能先被原生 TS 加载，跳过 tsx 的 .js 到 .ts 解析。
        const entry = url.pathname.endsWith('.ts') ? new URL('data:text/javascript,' + encodeURIComponent(
            `import { register } from ${JSON.stringify(import.meta.resolve('tsx/esm/api'))};
            register();
            await import(${JSON.stringify(url.href)});`
        )) : url;
        const execArgv = process.execArgv.filter((arg, index, args) =>
            arg !== '--input-type' && !arg.startsWith('--input-type=') && args[index - 1] !== '--input-type');
        const worker = new Worker(entry, { env: SHARE_ENV, execArgv });
        const slot: Slot = { worker, ready: false };
        this.slots.add(slot);
        worker.on('message', (message: CpuReply) => {
            if ('ready' in message) {
                slot.ready = true;
                return;
            }
            const job = slot.job;
            if (!job) return;
            if ('error' in message) job.reject(message.error);
            else job.resolve(message.result);
            this.setIdle(slot);
            this.drain();
        });
        worker.on('error', error => {
            this.failWorker(slot, error);
            void this.terminate(slot);
        });
        worker.on('exit', code => {
            this.slots.delete(slot);
            clearTimeout(slot.timer);
            if (slot.job) this.failWorker(slot, new Error(`CPU 工作线程意外退出（退出码 ${code}）`));
            this.drain();
        });
        return slot;
    }

    private failWorker(slot: Slot, error: Error) {
        if (!slot.ready && !this.disposed) {
            this.useMainThread(error);
            slot.job?.fallback();
        } else {
            slot.job?.reject(error);
        }
        slot.job = undefined;
    }

    private useMainThread(error?: unknown) {
        this.workerUrl = undefined;
        if (this.warned) return;
        this.warned = true;
        console.warn('CPU 工作线程不可用，改用主线程执行。', error instanceof Error ? error.message : error ?? '');
    }

    private setIdle(slot: Slot) {
        slot.job = undefined;
        slot.worker.unref();
        slot.timer = setTimeout(() => { void this.terminate(slot); }, this.idleTimeoutMs).unref();
    }

    private terminate(slot: Slot) {
        clearTimeout(slot.timer);
        return slot.terminating ??= slot.worker.terminate();
    }

    stats() {
        const live = [...this.slots].filter(slot => !slot.terminating);
        const active = live.filter(slot => slot.job).length;
        return { active, idle: live.length - active, queued: this.queue.length, workerMode: this.workerUrl !== undefined };
    }

    async dispose() {
        this.disposed = true;
        const error = new Error('CPU 工作线程池已关闭');
        for (const job of this.queue.splice(0)) job.reject(error);
        await Promise.all([...this.slots].map(slot => {
            slot.job?.reject(error);
            slot.job = undefined;
            return this.terminate(slot);
        }));
    }
}

let sharedPool: CpuPool | undefined;
export const getCpuPool = () => sharedPool ??= new CpuPool();
export const getCpuPoolStats = () => getCpuPool().stats();
export async function disposeCpuPool() {
    const pool = sharedPool;
    sharedPool = undefined;
    await pool?.dispose();
}
