import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TraceBuilder } from '../../ai/executionTraceLog.js';
import { mapLimit } from '../../git/tree.js';
import type { TraceTokenUsage } from '../../types.js';
import {
    canonicalFile, cleanUserPrompt, conversationFile, conversationFileWithin, conversationLines, isoDate, sessionLimit, traceReadLimits,
    turnLimit, unavailableConversation, validConversationCwd, type ConversationFile
} from '../conversationFiles.js';
import { detectDirectory } from './fileSessions.js';
import { SESSION_PROVIDER_METADATA } from './metadata.js';
import { redactText, redactedExcerpt, sanitizeSummary, sanitizeTrace, sanitizeTurn, traceText } from './redact.js';
import { unavailableSqlite } from './sqliteReadOnly.js';
import type { ConversationTurn, LocalSessionSource, ProviderTraceHandle, RepoConversationMatcher, SessionProvider } from './types.js';

export type Row = Record<string, unknown>;
export const object = (value: unknown): Row =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const string = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined;
export const sessionId = (value: unknown): value is string => typeof value === 'string' &&
    /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(value) && redactText(value) === value;

export function json(value: unknown): unknown {
    if (typeof value !== 'string' && !(value instanceof Uint8Array)) return value;
    try { return JSON.parse(typeof value === 'string' ? value : Buffer.from(value).toString('utf8')); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
}

export function content(value: unknown): string | undefined {
    if (!Array.isArray(value)) return string(value) ?? string(object(value).text);
    return value.flatMap(part => {
        const block = object(part);
        return string(part) ?? string(block.text ?? block.content) ?? [];
    }).join('\n') || undefined;
}

export function timestamp(value: unknown) {
    if (typeof value === 'string' && /^\d{10,13}$/.test(value)) value = Number(value);
    return isoDate(typeof value === 'number' && value >= 1e9 && value < 1e11 ? value * 1000 :
        typeof value === 'string' || typeof value === 'number' ? value : undefined);
}

export function tokens(value: unknown): TraceTokenUsage | undefined {
    const row = object(json(value)), cache = object(row.cache);
    const values = {
        inputTokens: row.inputTokens ?? row.input_tokens ?? row.input ?? row.promptTokens ?? row.promptTokenCount,
        outputTokens: row.outputTokens ?? row.output_tokens ?? row.output ?? row.completionTokens ?? row.candidatesTokenCount,
        cacheReadTokens: row.cacheReadTokens ?? row.cache_read_input_tokens ?? row.cache_read_tokens ?? row.cacheRead ?? row.cached ?? row.cachedContentTokenCount ?? cache.read,
        cacheWriteTokens: row.cacheWriteTokens ?? row.cache_creation_input_tokens ?? row.cache_write_tokens ?? row.cacheWrite ?? cache.write,
        reasoningTokens: row.reasoningTokens ?? row.reasoning_tokens ?? row.reasoning ?? row.thoughtsTokenCount ?? row.thoughts,
        totalTokens: row.totalTokens ?? row.total_tokens ?? row.total ?? row.totalTokenCount
    };
    const valid = Object.entries(values).filter(([, n]) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0);
    if (valid.length) return Object.fromEntries(valid);
}

export type LocalStep =
    | { kind: 'user' | 'assistant' | 'thinking' | 'system' | 'error'; text: unknown }
    | { kind: 'tool_call' | 'tool_result'; id?: unknown; name?: unknown; value?: unknown; failed?: boolean };

export interface LocalEvent {
    at?: string;
    branch?: string;
    sha?: string;
    model?: string;
    usage?: TraceTokenUsage;
    modelCall?: boolean;
    steps: LocalStep[];
}

export interface LocalSession {
    id: string;
    cwd: string;
    version: string;
    title?: string;
    branch?: string;
    parentId?: string;
    startedAt?: string;
    updatedAt?: string;
    current(): Promise<boolean>;
    read(): Promise<LocalEvent[] | undefined>;
}

export async function available<T>(read: () => Promise<T>): Promise<T | undefined> {
    try { return await read(); }
    catch (error) {
        if (!unavailableConversation(error) && !unavailableSqlite(error)) throw error;
    }
}

export async function entries(dir: string) {
    return await available(async () => (await lstat(dir)).isDirectory() ? await readdir(dir, { withFileTypes: true }) : []) ?? [];
}

export async function directories(dir: string) {
    return (await entries(dir)).filter(entry => entry.isDirectory()).map(entry => path.join(dir, entry.name));
}

export async function files(dir: string, pattern: RegExp) {
    return (await entries(dir)).filter(entry => entry.isFile() && pattern.test(entry.name)).map(entry => path.join(dir, entry.name));
}

export async function fileInfos(paths: string[]) {
    return (await mapLimit(paths, 16, file => available(() => conversationFile(file))))
        .filter(info => info !== undefined)
        .sort((a, b) => b.mtimeMs - a.mtimeMs || a.file.localeCompare(b.file));
}

export function fileVersions(infos: ConversationFile[]) {
    return infos.map(info => [info.file, info.version]);
}

export async function detectHomes(homes: string[]) {
    for (const home of homes) {
        const detection = await detectDirectory(home);
        if (detection.detected) return detection;
    }
    return { detected: false, detectedPath: null };
}

export function lru<T>(capacity: number) {
    const cache = new Map<string, Promise<T>>();
    return (key: string, load: () => Promise<T>) => {
        const hit = cache.get(key);
        cache.delete(key);
        const result = hit ?? load();
        cache.set(key, result);
        if (cache.size > capacity) cache.delete(cache.keys().next().value!);
        if (!hit) void result.catch(() => { if (cache.get(key) === result) cache.delete(key); });
        return result;
    };
}

export async function readHead(info: ConversationFile, size = 160 * 1024) {
    const buffer = Buffer.alloc(Math.min(info.size, size));
    const handle = await open(info.file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
        let total = 0;
        while (total < buffer.length) {
            const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
            if (!bytesRead) break;
            total += bytesRead;
        }
        return buffer.toString('utf8', 0, info.size > size ? buffer.lastIndexOf(10, total - 1) + 1 : total);
    } finally { await handle.close(); }
}

export async function headRows(info: ConversationFile) {
    return (await readHead(info)).split('\n', 80).map(line => object(json(line)));
}

export async function readRows(info: ConversationFile) {
    const rows: Row[] = [];
    for await (const line of conversationLines(info, traceReadLimits)) {
        if (!line.text.trim()) continue;
        try { rows.push(object(JSON.parse(line.text))); }
        catch (error) { if (line.terminated || !(error instanceof SyntaxError)) throw error; }
    }
    return rows;
}

export async function readJson(info: ConversationFile) {
    if (info.size > traceReadLimits.input) return;
    const lines: string[] = [];
    for await (const { text } of conversationLines(info, traceReadLimits)) lines.push(text);
    return json(lines.join('\n'));
}

export function localPath(value: unknown) {
    if (typeof value === 'string' && value.startsWith('file://')) {
        try { value = fileURLToPath(value); }
        catch (error) { if (!(error instanceof TypeError)) throw error; else return; }
    }
    if (validConversationCwd(value)) return path.normalize(value);
}

export async function matchingPath(matcher: RepoConversationMatcher, values: Iterable<unknown>, file: boolean | 'auto' = false) {
    for (const value of new Set(values)) {
        const candidate = localPath(value);
        if (!candidate) continue;
        // Git 需要目录作为执行位置，先把确认为文件的候选还原为所在目录。
        if (await matcher(candidate)) return candidate;
        if (file) {
            const stat = await available(() => lstat(candidate));
            if (!stat?.isFile() && (file !== true || stat)) continue;
            const parent = path.dirname(candidate);
            if (await matcher(parent)) return parent;
        }
    }
}

// 编码没有保留分隔符和路径中的连字符。仅还原唯一存在的路径，再交给仓库 matcher。
export async function decodeWorkspace(encoded: string) {
    const starts = process.platform === 'win32' && /^[a-z][-:]/i.test(encoded) ?
        [path.parse(encoded[0] + ':\\').root, encoded.slice(2).replace(/^-/, '')] : [path.sep, encoded.replace(/^-/, '')];
    const [root, suffix] = starts;
    const decoded: string[] = [];
    async function walk(dir: string, remaining: string) {
        for (const entry of await entries(dir)) {
            if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
            const child = path.join(dir, entry.name);
            const forms = new Set([entry.name, entry.name.replace(/[^a-z0-9]/gi, '-')]);
            for (const form of forms) {
                if (remaining !== form && !remaining.startsWith(form + '-')) continue;
                const target = entry.isSymbolicLink() ? await available(() => canonicalFile(child)) : child;
                if (!target || (entry.isSymbolicLink() && !(await available(() => lstat(target)))?.isDirectory())) continue;
                if (remaining === form) {
                    if (!decoded.includes(target)) decoded.push(target);
                } else await walk(target, remaining.slice(form.length + 1));
                if (decoded.length > 1) return;
            }
        }
    }
    if (suffix) await walk(root, suffix);
    if (decoded.length === 1) return decoded[0];
}

interface FileIdentity {
    id: string;
    cwd: string;
    title?: string;
    parentId?: string;
    branch?: string;
    startedAt?: string;
    dependency?: ConversationFile;
}

export interface FileAdapter {
    home(): string;
    detect?(root: string): string;
    paths(home: string, requested?: string): Promise<string[]>;
    identify(info: ConversationFile, matcher: RepoConversationMatcher, home: string): Promise<FileIdentity | undefined>;
    events(info: ConversationFile, matcher: RepoConversationMatcher, home: string): Promise<LocalEvent[] | undefined>;
    dependencies?(home: string): Promise<string[]>;
    relatedVersion?(home: string, id: string): Promise<unknown>;
}

export async function discoverFiles(adapter: FileAdapter, matcher: RepoConversationMatcher, requested?: string) {
    const home = adapter.home();
    const sessions: LocalSession[] = [];
    const selected = new Set<string>();
    for (const candidate of await fileInfos(await adapter.paths(home, requested))) {
        if (candidate.size > traceReadLimits.input) continue;
        const info = await available(() => conversationFileWithin(home, candidate.file));
        if (!info || info.version !== candidate.version) continue;
        const identity = await available(() => adapter.identify(info, matcher, home));
        if (!identity || !sessionId(identity.id) || (requested && identity.id !== requested) || selected.has(identity.id)) continue;
        const { dependency, ...session } = identity;
        const related = async () => JSON.stringify(await adapter.relatedVersion?.(home, identity.id));
        const version = await available(related);
        selected.add(identity.id);
        sessions.push({
            ...session, version: JSON.stringify([info.file, info.version, dependency?.version, identity.cwd, version]),
            updatedAt: isoDate(info.mtimeMs),
            async current() {
                return (await conversationFileWithin(home, info.file))?.version === info.version &&
                    (!dependency || (await conversationFileWithin(home, dependency.file))?.version === dependency.version) &&
                    await related() === version;
            },
            read: () => adapter.events(info, matcher, home)
        });
        if (selected.size === sessionLimit) break;
        if (requested) break;
    }
    return sessions;
}

export function fileProvider(id: LocalSessionSource, adapter: FileAdapter) {
    return localProvider(id, () => [adapter.home()], (matcher, requested) => discoverFiles(adapter, matcher, requested), async () => {
        const home = adapter.home();
        return fileVersions(await fileInfos([...await adapter.paths(home), ...await adapter.dependencies?.(home) ?? []]));
    }, () => {
        const root = adapter.home();
        return [adapter.detect?.(root) ?? root];
    });
}

function project(source: LocalSessionSource, session: LocalSession, events: LocalEvent[], detail = false) {
    const branch = session.branch ?? events.find(event => event.branch)?.branch;
    const builder = new TraceBuilder({
        source, sessionId: session.id, title: session.title ?? '', gitBranch: branch
    }, session.startedAt, detail);
    const turns: ConversationTurn[] = [];
    let turn: ConversationTurn | undefined;
    let index = 0;
    for (const event of events) {
        const at = event.at;
        builder.observe(at);
        builder.model = traceText(event.model, 160) ?? builder.model;
        if (event.modelCall ?? !!event.usage) builder.modelCall();
        const lastReply = event.steps.map(step => step.kind).lastIndexOf('assistant');
        for (const [i, step] of event.steps.entries()) {
            switch (step.kind) {
                case 'user': {
                    const prompt = cleanUserPrompt(step.text, Infinity);
                    if (!prompt || (source === 'antigravity' && /^\/compact(?:\s|$)/i.test(prompt))) continue;
                    builder.begin(++index, at);
                    builder.add('user', '用户输入', at, { previewText: prompt });
                    turn = {
                        id: session.id + ':' + index, sessionId: session.id, parentSessionId: session.parentId, turnIndex: index,
                        timestamp: at ?? session.startedAt ?? session.updatedAt ?? new Date(0).toISOString(),
                        userPrompt: prompt, gitBranch: event.branch ?? branch, gitSha: event.sha
                    };
                    turns.push(turn);
                    if (turns.length > turnLimit) turns.shift();
                    break;
                }
                case 'assistant':
                    builder.add('assistant', '模型回复', at, { previewText: string(step.text), model: builder.model,
                        tokens: i === lastReply ? event.usage : undefined });
                    if (turn && string(step.text)) turn.outcomeSummary = redactedExcerpt(step.text, 280);
                    break;
                case 'thinking':
                    builder.add('thinking', '模型思考', at, { thinkingText: string(step.text), model: builder.model });
                    break;
                case 'tool_call': builder.toolCall(step.id, step.name, step.value, at); break;
                case 'tool_result': builder.toolResult(step.id, step.value, at, step.failed); break;
                case 'system':
                case 'error':
                    builder.add('system', step.kind === 'error' ? '执行错误' : '系统消息', at, {
                        previewText: string(step.text), status: step.kind === 'error' ? 'error' : 'ok'
                    });
                    break;
            }
            if (turn && at && at >= turn.timestamp) turn.endedAt = at;
        }
        if (event.usage && lastReply < 0) builder.add('assistant', '模型用量', at, { model: builder.model, tokens: event.usage });
    }
    if (!index) return;
    const meta = sanitizeSummary(builder.metadata(session.updatedAt));
    return {
        turns: turns.map(item => sanitizeTurn({ ...item, sessionTitle: meta.title })),
        meta, trace: detail ? sanitizeTrace(builder.build()) : undefined
    };
}

export function localProvider(id: LocalSessionSource, homes: () => string[],
    discover: (matcher: RepoConversationMatcher, requested?: string) => Promise<LocalSession[]>,
    version: () => Promise<unknown>, detectionHomes = homes): SessionProvider {
    const select = async (matcher: RepoConversationMatcher, requested?: string) => {
        if (requested !== undefined && !sessionId(requested)) return [];
        const sessions = await available(() => discover(matcher, requested)) ?? [];
        const selected = new Map<string, LocalSession>();
        for (const session of sessions) {
            if (sessionId(session.id) && (!requested || requested === session.id) && !selected.has(session.id)) {
                selected.set(session.id, session);
            }
        }
        return [...selected.values()].slice(0, sessionLimit);
    };
    const read = (session: LocalSession, matcher: RepoConversationMatcher, detail: boolean) => available(async () => {
        if (!await session.current() || !await matcher(session.cwd)) return;
        const events = await session.read();
        if (events && await session.current()) return project(id, session, events, detail);
    });
    return {
        id, ...SESSION_PROVIDER_METADATA[id],
        cacheKey: () => JSON.stringify(homes()),
        async detectLocalHome() {
            const detection = await detectHomes(detectionHomes());
            return { ...detection, detectedPath: detection.detectedPath === null ? null : redactText(detection.detectedPath) };
        },
        chronicleVersion: async () => JSON.stringify(await available(version) ?? []),
        async readChronicleTurns(matcher) {
            const turns: ConversationTurn[] = [];
            for (const session of await select(matcher)) turns.push(...(await read(session, matcher, false))?.turns ?? []);
            return turns;
        },
        async discoverTraceSessions(matcher, options) {
            return (await select(matcher, options?.sessionId)).map(session => {
                const handle: ProviderTraceHandle = {
                    source: id, sessionId: session.id, version: session.version, cwd: redactText(session.cwd),
                    readTrace: detail => read(session, matcher, detail),
                    async refresh(next) {
                        if (await available(session.current) && await next(session.cwd)) return handle;
                    }
                };
                return handle;
            });
        }
    };
}
