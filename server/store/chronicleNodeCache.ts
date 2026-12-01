import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { ChronicleNodeText } from '../ai/chronicleEnricher.js';
import { isPlainAiTitle } from '../ai/chronicleHumanizer.js';
import type { ChronicleGranularity, ChronicleNode } from '../types.js';
import { writePrivateJson } from './configStore.js';

type Entry = ChronicleNodeText & { lastUsedAt: number };
interface NodeCache {
    key?: string;
    entries: Map<string, Entry>;
    lastUsedAt: number;
    timer?: NodeJS.Timeout;
}

const caches = new Map<string, NodeCache>();
const pending = new Map<string, Promise<unknown>>();

export async function chronicleFileStatKey(file: string): Promise<string | undefined> {
    const info = await stat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR' && error.code !== 'ELOOP') throw error;
        return undefined;
    });
    return info && `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

function withFileQueue<T>(file: string, action: () => Promise<T>) {
    const next = (pending.get(file) ?? Promise.resolve()).then(action);
    const complete = next.then(() => {}, () => {});
    pending.set(file, complete);
    void complete.then(() => { if (pending.get(file) === complete) pending.delete(file); });
    return next;
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function chronicleNodeKey(node: ChronicleNode, granularity: ChronicleGranularity, profile: string, baseUrl?: string) {
    return digest(['v2', granularity, node.id, node.sha, node.mergeBaseSha, digest(node.evidence.commitShas),
        node.rawTitle ?? node.title, profile, baseUrl ?? '', ...(granularity === 'requirement' ?
            [node.requirementOrigin, node.subtitle, node.requirementMeta?.outcomeSummary] : [])]);
}

function readEntry(raw: unknown): Entry | undefined {
    if (!raw || typeof raw !== 'object') return;
    const { title, summary, improvements, lastUsedAt } = raw as Partial<Entry>;
    if (typeof title !== 'string' || typeof summary !== 'string' || !summary.trim() ||
        !Array.isArray(improvements) || !improvements.every(item => typeof item === 'string') ||
        typeof lastUsedAt !== 'number' || !Number.isFinite(lastUsedAt)) return;
    const name = title.trim();
    if (name && !isPlainAiTitle(name)) return;
    return { title: name, summary: summary.trim(), improvements: improvements.map(item => item.trim()), lastUsedAt };
}

async function loadEntries(file: string) {
    try {
        const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return new Map<string, Entry>();
        return new Map(Object.entries(raw).flatMap(([key, item]) => {
            const entry = readEntry(item);
            return /^[a-f0-9]{64}$/.test(key) && entry ? [[key, entry] as const] : [];
        }));
    } catch (error) {
        if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return new Map<string, Entry>();
        throw error;
    }
}

async function currentCache(file: string) {
    const key = await chronicleFileStatKey(file);
    const cached = caches.get(file);
    if (cached && cached.key === key) return cached;
    clearTimeout(cached?.timer);
    const entries = key ? await loadEntries(file) : new Map<string, Entry>();
    let lastUsedAt = 0;
    for (const entry of entries.values()) lastUsedAt = Math.max(lastUsedAt, entry.lastUsedAt);
    const cache: NodeCache = { key, entries, lastUsedAt };
    caches.set(file, cache);
    return cache;
}

function touch(cache: NodeCache) {
    return cache.lastUsedAt = Math.max(Date.now(), cache.lastUsedAt + 1);
}

async function save(file: string, cache: NodeCache) {
    const recent = [...cache.entries].sort((a, b) => b[1].lastUsedAt - a[1].lastUsedAt).slice(0, 600);
    await writePrivateJson(file, Object.fromEntries(recent));
    cache.entries = new Map(recent);
    cache.key = await chronicleFileStatKey(file);
}

export function lookupChronicleNodeCache(file: string, keys: string[]) {
    return withFileQueue(file, async () => {
        const cache = await currentCache(file);
        const hits = new Map(keys.flatMap(key => {
            const entry = cache.entries.get(key);
            return entry ? [[key, entry] as const] : [];
        }));
        if (hits.size) {
            const usedAt = touch(cache);
            for (const entry of hits.values()) entry.lastUsedAt = usedAt;
            clearTimeout(cache.timer);
            cache.timer = setTimeout(() => {
                cache.timer = undefined;
                void withFileQueue(file, async () => {
                    if (await currentCache(file) === cache && !cache.timer) await save(file, cache);
                }).catch(error => console.error('更新历程节点缓存使用时间失败：', error));
            }, 200).unref();
        }
        return hits;
    });
}

export function updateChronicleNodeCache(file: string, updates: ReadonlyMap<string, ChronicleNodeText>,
    removed: string[] = []) {
    if (!updates.size && !removed.length) return Promise.resolve();
    return withFileQueue(file, async () => {
        const current = await currentCache(file);
        clearTimeout(current.timer);
        current.timer = undefined;
        const cache = { ...current, entries: new Map(current.entries) };
        const usedAt = touch(cache);
        for (const key of removed) cache.entries.delete(key);
        for (const [key, text] of updates) cache.entries.set(key, { ...text, lastUsedAt: usedAt });
        await save(file, cache);
        caches.set(file, cache);
    });
}
