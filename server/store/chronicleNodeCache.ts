import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { chronicleNodeTextSchema, type ChronicleNodeText } from '../ai/chronicleEnricher.js';
import type { ChronicleGranularity, ChronicleNode } from '../types.js';
import { writePrivateJson } from './configStore.js';

const entrySchema = chronicleNodeTextSchema.extend({ lastUsedAt: z.number() });
type Entry = z.infer<typeof entrySchema>;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function chronicleNodeKey(node: ChronicleNode, granularity: ChronicleGranularity, profile: string, baseUrl?: string) {
    return digest(['v2', granularity, node.id, node.sha, node.mergeBaseSha, digest(node.evidence.commitShas),
        node.rawTitle ?? node.title, profile, baseUrl ?? '', ...(granularity === 'requirement' ?
            [node.requirementOrigin, node.subtitle, node.requirementMeta?.outcomeSummary] : [])]);
}

async function readEntries(file: string): Promise<Map<string, Entry>> {
    try {
        const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return new Map();
        return new Map(Object.entries(raw).flatMap(([key, item]) => {
            const parsed = entrySchema.safeParse(item);
            return /^[a-f0-9]{64}$/.test(key) && parsed.success ? [[key, parsed.data]] : [];
        }));
    } catch (error) {
        if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
        throw error;
    }
}

export async function lookupChronicleNodeCache(file: string, keys: string[]) {
    const entries = await readEntries(file);
    const hits = new Map(keys.flatMap(key => {
        const entry = entries.get(key);
        return entry ? [[key, entry] as const] : [];
    }));
    if (hits.size) await writeEntries(file, entries, hits, []);
    return hits;
}

// The caller holds the repo's chronicle cache lock across each disk read/modify/write.
export async function updateChronicleNodeCache(file: string, updates: ReadonlyMap<string, ChronicleNodeText>,
    removed: string[] = []) {
    if (!updates.size && !removed.length) return;
    await writeEntries(file, await readEntries(file), updates, removed);
}

async function writeEntries(file: string, entries: Map<string, Entry>, updates: ReadonlyMap<string, ChronicleNodeText>, removed: string[]) {
    let lastUsedAt = Date.now();
    for (const entry of entries.values()) lastUsedAt = Math.max(lastUsedAt, entry.lastUsedAt + 1);
    for (const key of removed) entries.delete(key);
    for (const [key, text] of updates) entries.set(key, { ...text, lastUsedAt });
    const recent = [...entries].sort((a, b) => b[1].lastUsedAt - a[1].lastUsedAt).slice(0, 600);
    await writePrivateJson(file, Object.fromEntries(recent));
}
