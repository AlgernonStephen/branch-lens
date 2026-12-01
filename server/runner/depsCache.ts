import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createRepoLock } from '../core/repoLock.js';
import { repoHash } from '../git/tree.js';
import { dataHome, writePrivateJson } from '../store/configStore.js';

export type DependencyLock = { hash: string; manager: 'npm' | 'pnpm' | 'yarn' | 'bun' };
export type CloneDepsDir = (src: string, dest: string, signal?: AbortSignal) => Promise<void>;

interface CacheEntry extends DependencyLock {
    createdAt: number;
    lastUsedAt: number;
    bytes: number;
    branchHint?: string;
}

const withCacheLock = createRepoLock(root => root);
const validLockKey = (key: string) => /^(?:[a-f0-9]{64}|no-lockfile)$/.test(key);
export const depsCachePath = (repo: string) => path.join(dataHome(), 'projects', repoHash(repo), 'deps-cache');

export async function depsDirectoryExists(dir: string) {
    try { return (await fs.stat(dir)).isDirectory(); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
    }
}

async function readEntries(root: string) {
    let raw: Record<string, CacheEntry>;
    try { raw = JSON.parse(await fs.readFile(path.join(root, 'index.json'), 'utf8')); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return new Map<string, CacheEntry>();
        throw error;
    }
    const entries = await Promise.all(Object.entries(raw ?? {}).map(async ([key, entry]) => {
        if (!validLockKey(key) || entry?.hash !== key || !Number.isFinite(entry.bytes) || entry.bytes < 0) return;
        const folder = path.join(root, key);
        // 缓存目录必须由快照写入，不能借助索引跟随外部符号链接。
        const isDirectory = (dir: string) => fs.lstat(dir).then(stat => stat.isDirectory(), error => {
            if (error.code === 'ENOENT') return false;
            throw error;
        });
        if (await isDirectory(folder) && await isDirectory(path.join(folder, 'node_modules'))) return [key, entry] as const;
    }));
    return new Map(entries.flatMap(entry => entry ? [entry] : []));
}

function summarize(entries: Map<string, CacheEntry>) {
    return { cacheEntries: entries.size, cacheBytes: [...entries.values()].reduce((sum, entry) => sum + entry.bytes, 0) };
}

export async function inspectDepsCache(repo: string) {
    return summarize(await readEntries(depsCachePath(repo)));
}

export async function listCachedDeps(repo: string) {
    return new Set((await readEntries(depsCachePath(repo))).keys());
}

function mostRecent(entries: Map<string, CacheEntry>) {
    return [...entries.values()].reverse().sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

function touch(entries: Map<string, CacheEntry>, entry: CacheEntry) {
    entries.delete(entry.hash);
    entries.set(entry.hash, { ...entry, lastUsedAt: Date.now() });
}

// 读取快照期间持有独立的缓存锁，防止 LRU 或手动清理移除正在使用的目录。
export function useCachedDeps(repo: string, hash: string | undefined, use: (source: string) => Promise<void>) {
    const root = depsCachePath(repo);
    return withCacheLock(root, async () => {
        const entries = await readEntries(root);
        const entry = hash === undefined ? mostRecent(entries)[0] : entries.get(hash);
        if (!entry) return false;
        await use(path.join(root, entry.hash, 'node_modules'));
        touch(entries, entry);
        await writePrivateJson(path.join(root, 'index.json'), Object.fromEntries(entries));
        return true;
    });
}

async function directoryBytes(dir: string, signal?: AbortSignal): Promise<number> {
    let bytes = 0;
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        signal?.throwIfAborted();
        const file = path.join(dir, entry.name);
        bytes += entry.isDirectory() ? await directoryBytes(file, signal) : (await fs.lstat(file)).size;
    }
    return bytes;
}

export function saveDepsSnapshot(repo: string, lock: DependencyLock, source: string, clone: CloneDepsDir,
    opts: { signal?: AbortSignal; maxEntries?: number; branchHint?: string } = {}) {
    if (!validLockKey(lock.hash)) throw new Error('无效的依赖快照键');
    const root = depsCachePath(repo);
    const { signal, branchHint, maxEntries = 4 } = opts;
    return withCacheLock(root, async () => {
        signal?.throwIfAborted();
        const entries = await readEntries(root);
        const current = entries.get(lock.hash);
        const dest = path.join(root, lock.hash);
        const temp = path.join(root, `${lock.hash}.${randomUUID()}.tmp`);
        let published = false;
        let evicted: CacheEntry[];
        try {
            if (current) {
                touch(entries, current);
            } else {
                await fs.mkdir(temp, { recursive: true, mode: 0o700 });
                const modules = path.join(temp, 'node_modules');
                await clone(source, modules, signal);
                const bytes = await directoryBytes(modules, signal);
                signal?.throwIfAborted();
                // 崩溃或外部删除元数据后可能留下未被索引的目录。
                await fs.rm(dest, { recursive: true, force: true });
                await fs.rename(temp, dest);
                published = true;
                const now = Date.now();
                entries.set(lock.hash, { ...lock, createdAt: now, lastUsedAt: now, bytes, branchHint });
            }
            evicted = mostRecent(entries).filter(entry => entry.hash !== lock.hash).slice(Math.max(1, maxEntries) - 1);
            for (const entry of evicted) entries.delete(entry.hash);
            await writePrivateJson(path.join(root, 'index.json'), Object.fromEntries(entries), signal);
        } catch (error) {
            if (published) await fs.rm(dest, { recursive: true, force: true });
            throw error;
        } finally {
            await fs.rm(temp, { recursive: true, force: true });
        }
        for (const entry of evicted) await fs.rm(path.join(root, entry.hash), { recursive: true, force: true });
    });
}

export function clearRepoDepsCache(repo: string) {
    const root = depsCachePath(repo);
    return withCacheLock(root, async () => {
        const { cacheEntries, cacheBytes } = summarize(await readEntries(root));
        await fs.rm(root, { recursive: true, force: true });
        return { removedEntries: cacheEntries, freedBytes: cacheBytes };
    });
}
