import { homedir } from 'node:os';
import path from 'node:path';
import {
    conversationLines, excerpt, isoDate, MiB, scanConversationFiles, sessionLimit, turnLimit, unavailableConversation,
    type ConversationFile, type ConversationTurn, type repoConversationMatcher
} from './conversationFiles.js';

interface DshHeader {
    id: string;
    cwd: string;
    createdAt?: string | number;
    title?: string;
    parentSession?: string | { id?: string; sessionId?: string };
    inheritedEventCount?: number;
    gitBranch?: string;
    gitSha?: string;
}

interface DshEvent {
    type: string;
    timestamp?: string | number;
    ts?: string | number;
    data?: {
        source?: { kind?: string };
        message?: string | { content?: unknown; text?: string };
        text?: string;
        content?: unknown;
        timestamp?: string | number;
        phase?: string;
    };
}

const human = new Set(['user', 'human', 'interactive', 'cli', 'web', 'desktop']);
const lines = (info: ConversationFile) => conversationLines(info, {
    input: (info.file.endsWith('.zstd') ? 8 : 16) * MiB, output: 16 * MiB, line: MiB
}, info.file.endsWith('.zstd'));

function headerFrom(line: string, file: string): DshHeader | undefined {
    const record = JSON.parse(line);
    const header = record?.type === 'session' ? record : record?.data;
    if (typeof header?.cwd !== 'string') return;
    const id = typeof header.id === 'string' && header.id || /^session-(.+)$/.exec(path.basename(path.dirname(file)))?.[1];
    if (id) return { ...header, id };
}

function messageText(data: DshEvent['data']) {
    const message = data?.message;
    const text = typeof message === 'string' ? message : message?.content ?? message?.text ?? data?.text ?? data?.content;
    return Array.isArray(text) ? text.map(part => typeof part?.text === 'string' ? part.text : '').join('\n') : text;
}

async function readTurns(info: ConversationFile, header: DshHeader) {
    const turns: ConversationTurn[] = [];
    const inherited = typeof header.inheritedEventCount === 'number' ? header.inheritedEventCount : 0;
    const parentId = typeof header.parentSession === 'string' ? header.parentSession :
        header.parentSession?.id ?? header.parentSession?.sessionId;
    const parent = typeof parentId === 'string' ? parentId : undefined;
    let index = -1;
    let current: (typeof turns)[number] | undefined;
    let final = false;
    try {
        for await (const { text } of lines(info)) {
            if (!text.trim()) continue;
            if (index++ === -1) continue;
            if (parent && index <= inherited) continue;
            const event: DshEvent | null = JSON.parse(text);
            if (!event) continue;
            const timestamp = isoDate(event.timestamp ?? event.ts ?? event.data?.timestamp) ??
                isoDate(header.createdAt) ?? new Date(info.mtimeMs).toISOString();
            if (event.type === 'user/message') {
                const kind = event.data?.source?.kind;
                if (kind !== undefined && !human.has(kind)) continue;
                const userPrompt = excerpt(messageText(event.data), 400);
                if (!userPrompt) continue;
                current = {
                    id: `${header.id}:${index}`, sessionId: header.id, sessionTitle: excerpt(header.title, 120) || undefined,
                    timestamp, userPrompt, eventIndex: index,
                    gitBranch: typeof header.gitBranch === 'string' ? header.gitBranch : undefined,
                    gitSha: typeof header.gitSha === 'string' ? header.gitSha : undefined
                };
                final = false;
                if (turns.length === turnLimit) turns.shift();
                turns.push(current);
            } else if (current && event.type === 'assistant/message') {
                const isFinal = event.data?.phase === 'final_answer';
                if (final && !isFinal) continue;
                const outcome = excerpt(messageText(event.data), 500);
                if (outcome) {
                    current.outcomeSummary = outcome;
                    current.endedAt = timestamp;
                    final = isFinal;
                }
            }
        }
    } catch (error) {
        if (!unavailableConversation(error)) throw error;
        return [];
    }
    if (turns.length && parent) {
        turns[0].parentSessionId = parent;
        if (inherited > 0) turns[0].parentEventIndex = inherited;
    }
    return turns;
}

const headers = new Map<string, { size: number; mtimeMs: number; header?: DshHeader }>();

export async function discoverDshConversations(matches: Awaited<ReturnType<typeof repoConversationMatcher>>) {
    const home = path.resolve(process.env.BRANCH_LENS_DSH_HOME || path.join(homedir(), '.dsh'));
    const files = await scanConversationFiles(path.join(home, 'sessions'), /\.jsonl(?:\.zstd)?$/);
    const matchesRepo: { info: ConversationFile; header: DshHeader }[] = [];
    const seen = new Set<string>();
    const existing = new Set(files.map(info => info.file));
    for (const file of headers.keys()) if (!existing.has(file)) headers.delete(file);

    for (const info of files) {
        let cached = headers.get(info.file);
        if (!cached || cached.size !== info.size || cached.mtimeMs !== info.mtimeMs) {
            let header: DshHeader | undefined;
            try {
                for await (const { text } of lines(info)) {
                    if (!text.trim()) continue;
                    header = headerFrom(text, info.file);
                    break;
                }
            } catch (error) {
                if (!unavailableConversation(error)) throw error;
            }
            cached = { ...info, header };
            headers.set(info.file, cached);
        }
        const header = cached.header;
        if (!header || seen.has(header.id) || !await matches(header.cwd)) continue;
        seen.add(header.id);
        matchesRepo.push({ info, header });
        if (matchesRepo.length === sessionLimit) break;
    }

    return {
        signature: [home, matchesRepo.map(({ info }) => info)],
        async read() {
            const turns: ConversationTurn[] = [];
            for (const { info, header } of matchesRepo) turns.push(...await readTurns(info, header));
            return turns;
        }
    };
}
