import { homedir } from 'node:os';
import path from 'node:path';
import { redactedExcerpt } from './providers/redact.js';
import { git } from '../git/tree.js';
import {
    canonicalFile, cleanUserPrompt, conversationLines, excerpt, isoDate, MiB, scanConversationFiles, sessionLimit, turnLimit, unavailableConversation,
    traceCompressedLimits, traceReadLimits, validConversationCwd,
    type ConversationFile, type ConversationTurn, type repoConversationMatcher
} from './conversationFiles.js';

export interface DshHeader {
    id: string;
    cwd: string;
    createdAt?: string | number;
    isSeeded?: boolean;
    title?: string;
    parentSession?: string | { id?: string; sessionId?: string };
    inheritedEventCount?: number;
    gitBranch?: string;
    gitSha?: string;
}

interface DshEvent {
    type: string;
    seq?: number;
    time?: string | number;
    timestamp?: string | number;
    ts?: string | number;
    data?: {
        id?: string;
        turn?: number;
        source?: { kind?: string };
        message?: string | { content?: unknown; text?: string };
        text?: string;
        content?: unknown;
        timestamp?: string | number;
        phase?: string;
    };
}

const human = new Set(['user', 'human', 'interactive', 'cli', 'web', 'desktop']);
export const isDshHuman = (kind: unknown) => kind === undefined || (typeof kind === 'string' && human.has(kind));

export function dshConversationLines(info: ConversationFile, trace = false) {
    const compressed = info.file.endsWith('.zstd');
    const limits = trace ? compressed ? traceCompressedLimits : traceReadLimits :
        { input: (compressed ? 8 : 16) * MiB, output: 16 * MiB, line: MiB };
    return conversationLines(info, limits, compressed);
}

export function dshParentId(header: DshHeader) {
    const parent = typeof header.parentSession === 'string' ? header.parentSession :
        header.parentSession?.id ?? header.parentSession?.sessionId;
    return typeof parent === 'string' ? parent : undefined;
}

export function dshHeaderFrom(value: unknown, file: string): DshHeader | undefined {
    const record = value as (Partial<DshHeader> & { type?: string; data?: Partial<DshHeader> }) | null;
    const header = record?.type === 'session' ? record : record?.data;
    if (typeof header?.cwd !== 'string') return;
    const id = typeof header.id === 'string' && header.id || /^session-(.+)$/.exec(path.basename(path.dirname(file)))?.[1];
    if (id) return { ...header, id, cwd: header.cwd };
}

export const dshEventIndex = (event: { seq?: number }, row: number) =>
    typeof event.seq === 'number' && Number.isSafeInteger(event.seq) && event.seq >= 0 ? event.seq + 1 : row;

function messageText(data: DshEvent['data'], omitReasoning = false) {
    const message = data?.message;
    const text = typeof message === 'string' ? message : message?.content ?? message?.text ?? data?.text ?? data?.content;
    return Array.isArray(text) ? text.flatMap(part => typeof part?.text === 'string' &&
        (!omitReasoning || part.type !== 'reasoning') ? [part.text] : []).join('\n') : text;
}

type DshPrompt = Pick<ConversationTurn, 'id' | 'userPrompt' | 'timestamp'> & { eventIndex: number; messageId?: string };
type DshTurn = ConversationTurn & DshPrompt;

async function readTurns(info: ConversationFile, header: DshHeader) {
    const prompts: DshPrompt[] = [];
    const turns: DshTurn[] = [];
    const inherited = typeof header.inheritedEventCount === 'number' ? header.inheritedEventCount : 0;
    const parent = dshParentId(header);
    let row = -1;
    let loggedTurn: number | undefined;
    let current: (typeof turns)[number] | undefined;
    let final = false;
    try {
        for await (const { text } of dshConversationLines(info)) {
            if (!text.trim()) continue;
            if (row++ === -1) {
                const current = dshHeaderFrom(JSON.parse(text), info.file);
                if (current?.id !== header.id || current.cwd !== header.cwd) return { prompts: [], turns: [] };
                continue;
            }
            const event: DshEvent | null = JSON.parse(text);
            if (!event) continue;
            const index = dshEventIndex(event, row);
            if (parent && index <= inherited) continue;
            const timestamp = isoDate(event.time ?? event.timestamp ?? event.ts ?? event.data?.timestamp) ??
                isoDate(header.createdAt) ?? new Date(info.mtimeMs).toISOString();
            if (event.type === 'turn/start') {
                const number = event.data?.turn;
                loggedTurn = typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? number : undefined;
            } else if (event.type === 'turn/end') {
                loggedTurn = undefined;
            } else if (event.type === 'user/message') {
                const kind = event.data?.source?.kind;
                if (!isDshHuman(kind)) continue;
                const userPrompt = cleanUserPrompt(messageText(event.data), Infinity);
                if (!userPrompt) continue;
                const prompt = {
                    id: `${header.id}:${index}`, timestamp, userPrompt, eventIndex: index,
                    messageId: typeof event.data?.id === 'string' ? event.data.id : undefined
                };
                // 即使可见轮次窗口已滑过开头，分叉仍需从首轮比较。
                prompts.push({ ...prompt, userPrompt: excerpt(userPrompt, 400) });
                current = {
                    ...prompt, sessionId: header.id, sessionTitle: redactedExcerpt(header.title, 120) || undefined, turnIndex: loggedTurn,
                    gitBranch: typeof header.gitBranch === 'string' ? header.gitBranch : undefined,
                    gitSha: typeof header.gitSha === 'string' ? header.gitSha : undefined
                };
                final = false;
                if (turns.length === turnLimit) turns.shift();
                turns.push(current);
            } else if (current && event.type === 'assistant/message') {
                const isFinal = event.data?.phase === 'final_answer';
                if (final && !isFinal) continue;
                const outcome = redactedExcerpt(messageText(event.data, true), 500);
                if (outcome) {
                    current.outcomeSummary = outcome;
                    current.endedAt = timestamp;
                    final = isFinal;
                }
            }
        }
    } catch (error) {
        if (!unavailableConversation(error)) throw error;
        return { prompts: [], turns: [] };
    }
    if (turns.length && parent) {
        turns[0].parentSessionId = parent;
        if (inherited > 0) turns[0].parentEventIndex = inherited;
    }
    return { prompts, turns };
}

type DshSessionTurns = Awaited<ReturnType<typeof readTurns>> & { header: DshHeader; createdAt: number };

function compareSessionAge(a: DshSessionTurns, b: DshSessionTurns) {
    return a.createdAt - b.createdAt || Number(a.header.isSeeded === true) - Number(b.header.isSeeded === true);
}

function sharedPrefix(parent: DshPrompt[], child: DshPrompt[]) {
    let count = 0;
    for (; count < Math.min(parent.length, child.length); count++) {
        const a = parent[count], b = child[count];
        const same = a.messageId && b.messageId ? a.messageId === b.messageId :
            a.userPrompt === b.userPrompt && a.timestamp === b.timestamp;
        if (!same) break;
    }
    return count;
}

function removeImplicitInheritance(sessions: DshSessionTurns[]) {
    const ordered = [...sessions].sort(compareSessionAge);
    for (const child of ordered) {
        if ('parentSession' in child.header || 'inheritedEventCount' in child.header || !child.turns.length) continue;
        let inherited = 0;
        let anchor: { sessionId: string; prompt: DshPrompt } | undefined;
        for (const parent of ordered) {
            if (compareSessionAge(parent, child) >= 0) break;
            const count = sharedPrefix(parent.prompts, child.prompts);
            if (count <= inherited || (count === child.prompts.length && child.header.isSeeded !== true)) continue;
            inherited = count;
            anchor = { sessionId: parent.header.id, prompt: parent.prompts[count - 1] };
        }
        if (!anchor) continue;
        child.turns.splice(0, Math.max(0, inherited - (child.prompts.length - child.turns.length)));
        const first = child.turns[0];
        if (first) {
            first.parentSessionId = anchor.sessionId;
            first.parentEventIndex = anchor.prompt.eventIndex;
            first.parentTurnId = anchor.prompt.id;
        }
    }
}

const headers = new Map<string, { version: string; header?: DshHeader }>();
const traceHeaders = new Map<string, { version: string; header?: DshHeader }>();
export const dshHome = () => path.resolve(process.env.BRANCH_LENS_DSH_HOME || path.join(homedir(), '.dsh'));
const dshFiles = (home: string) => scanConversationFiles(path.join(home, 'sessions'), /\.jsonl(?:\.zstd)?$/);

export async function dshConversationSignature() {
    const home = dshHome();
    return [home, await dshFiles(home)];
}

export async function discoverDshConversations(matches: Awaited<ReturnType<typeof repoConversationMatcher>>,
    { activeSessionId, sessionId, trace = false }: { activeSessionId?: string; sessionId?: string; trace?: boolean } = {}) {
    const home = dshHome();
    const files = await dshFiles(home);
    const matchesRepo: { info: ConversationFile; header: DshHeader }[] = [];
    const candidates: typeof matchesRepo = [];
    const seen = new Set<string>();
    const cache = trace ? traceHeaders : headers;
    const existing = new Set(files.map(info => info.file));
    for (const file of cache.keys()) if (!existing.has(file)) cache.delete(file);

    for (const info of files) {
        let cached = cache.get(info.file);
        if (cached?.version !== info.version) {
            let header: DshHeader | undefined;
            try {
                for await (const { text } of dshConversationLines(info, trace)) {
                    if (!text.trim()) continue;
                    header = dshHeaderFrom(JSON.parse(text), info.file);
                    break;
                }
            } catch (error) {
                if (!unavailableConversation(error)) throw error;
            }
            cached = { ...info, header };
            cache.set(info.file, cached);
        }
        const header = cached.header;
        if (!header) continue;
        if (activeSessionId) candidates.push({ info, header });
        if (!seen.has(header.id) && (matchesRepo.length < sessionLimit || header.id === sessionId) && await matches(header.cwd)) {
            seen.add(header.id);
            matchesRepo.push({ info, header });
        }
        if (!activeSessionId && matchesRepo.length >= sessionLimit && (!sessionId || seen.has(sessionId))) break;
    }

    if (activeSessionId) {
        const family = new Map<string, Set<string>>();
        for (const { header } of candidates) {
            const parent = dshParentId(header);
            if (!parent) continue;
            if (!family.has(parent)) family.set(parent, new Set());
            if (!family.has(header.id)) family.set(header.id, new Set());
            family.get(parent)!.add(header.id);
            family.get(header.id)!.add(parent);
        }
        const related = new Set([activeSessionId]);
        for (const id of related) for (const relative of family.get(id) ?? []) related.add(relative);
        const relatives = candidates.filter(({ header }) => related.has(header.id));
        // 活动 ID 必须有当前工作区内的家族锚点，不能借参数打开另一个工作区的会话。
        for (const { header } of relatives) {
            if (!await matches(header.cwd)) continue;
            const selected = new Map<string, (typeof matchesRepo)[number]>();
            for (const item of relatives) {
                if (selected.size >= sessionLimit && item.header.id !== activeSessionId && item.header.id !== sessionId) continue;
                if (!selected.has(item.header.id) && await workspaceRelative(item.header.cwd, matches)) selected.set(item.header.id, item);
            }
            for (const item of matchesRepo) if (!selected.has(item.header.id)) selected.set(item.header.id, item);
            const latest = [...selected.values()].sort((a, b) => b.info.mtimeMs - a.info.mtimeMs || a.info.file.localeCompare(b.info.file));
            matchesRepo.splice(0, matchesRepo.length, ...latest.filter(({ header }, index) =>
                index < sessionLimit || header.id === activeSessionId || header.id === sessionId));
            break;
        }
    }

    return {
        sessions: matchesRepo,
        signature: [home, matchesRepo.map(({ info }) => info)],
        async read() {
            const sessions: DshSessionTurns[] = [];
            for (const { info, header } of matchesRepo) {
                const createdAt = isoDate(header.createdAt);
                sessions.push({
                    header, createdAt: createdAt ? Date.parse(createdAt) : header.isSeeded === true ? Infinity : -Infinity,
                    ...await readTurns(info, header)
                });
            }
            removeImplicitInheritance(sessions);
            return sessions.flatMap(session => session.turns);
        }
    };
}

async function workspaceRelative(cwd: string, matches: Awaited<ReturnType<typeof repoConversationMatcher>>) {
    if (await matches(cwd)) return true;
    if (!validConversationCwd(cwd)) return false;
    const root = await canonicalFile(cwd);
    if (!root) return true;
    return git(root, 'rev-parse', '--show-toplevel').then(() => false, error => {
        if (error.code === 128 || error.code === 'ENOTDIR') return true;
        throw error;
    });
}
