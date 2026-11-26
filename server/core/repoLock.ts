import fs from 'node:fs';
import path from 'node:path';

export type RepoKeyResolver = (repoPath: string) => string | Promise<string>;

export function normalizeRepoKeySync(repoPath: string): string {
    const resolved = path.resolve(repoPath);
    try {
        return fs.realpathSync(resolved);
    }
    catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'ENOTDIR')
            throw error;
        const suffix: string[] = [];
        let current = resolved;
        while (true) {
            const parent = path.dirname(current);
            if (parent === current)
                return resolved;
            suffix.unshift(path.basename(current));
            current = parent;
            try {
                const realParent = fs.realpathSync(current);
                return path.join(realParent, ...suffix);
            }
            catch (inner) {
                const innerCode = (inner as NodeJS.ErrnoException).code;
                if (innerCode !== 'ENOENT' && innerCode !== 'ENOTDIR')
                    throw inner;
            }
        }
    }
}

export function createRepoLock(resolveKey: RepoKeyResolver = normalizeRepoKeySync) {
    const repoLocks = new Map<string, Promise<void>>();
    let enqueueChain: Promise<void> = Promise.resolve();
    let pendingAsyncEnqueues = 0;

    function acquireAndRun<T>(key: string, fn: () => Promise<T>): Promise<T> {
        const previous = repoLocks.get(key) ?? Promise.resolve();
        let release!: () => void;
        const current = new Promise<void>((resolve) => {
            release = resolve;
        });
        const tail = previous.then(() => current);
        repoLocks.set(key, tail);

        return (async () => {
            await previous;
            try {
                return await fn();
            }
            finally {
                release();
                if (repoLocks.get(key) === tail) {
                    repoLocks.delete(key);
                }
            }
        })();
    }

    return function withLock<T>(repoPath: string, fn: () => Promise<T>): Promise<T> {
        let keyOrPromise: string | Promise<string>;
        try {
            keyOrPromise = resolveKey(repoPath);
        }
        catch (error) {
            return Promise.reject(error);
        }

        // 快路径：同步解析出 key 且无前置异步入队时，调用当下即同步占住队列位置（严格 FIFO）
        if (typeof keyOrPromise === 'string' && pendingAsyncEnqueues === 0) {
            return acquireAndRun(keyOrPromise, fn);
        }

        // 异步路径：先按调用顺序占住全局入队序位，再按该序位将任务依次挂入对应仓库锁队列
        pendingAsyncEnqueues++;
        const prevEnqueue = enqueueChain;
        let releaseEnqueue!: () => void;
        enqueueChain = new Promise<void>((resolve) => {
            releaseEnqueue = resolve;
        });

        // 防止 keyOrPromise 在等待 prevEnqueue 期间提前 reject 触发未处理拒绝告警
        const keyResultPromise = Promise.resolve(keyOrPromise).then(
            value => ({ ok: true as const, value }),
            error => ({ ok: false as const, error })
        );

        return (async () => {
            await prevEnqueue;
            let runPromise: Promise<T>;
            try {
                const resolved = await keyResultPromise;
                if (!resolved.ok) {
                    throw resolved.error;
                }
                runPromise = acquireAndRun(resolved.value, fn);
            }
            finally {
                pendingAsyncEnqueues--;
                releaseEnqueue();
            }
            return await runPromise;
        })();
    };
}

export const withRepoLock = createRepoLock();
