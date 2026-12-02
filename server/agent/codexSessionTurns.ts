import { homedir } from 'node:os';
import path from 'node:path';
import { cacheCodexIndex, codexIndexVersion, codexStatePath } from './codexSessions.js';
import { redactedExcerpt } from './providers/redact.js';
import { unavailableSqlite, withReadOnlySqlite, type ReadOnlySqliteDb } from './providers/sqliteReadOnly.js';
import {
    canonicalFile, cleanUserPrompt, containsPath, conversationFileWithin, conversationLines, isoDate, MiB,
    scanConversationFiles, sessionLimit, traceReadLimits, turnLimit, unavailableConversation,
    type ConversationFile, type ConversationTurn, type repoConversationMatcher
} from './conversationFiles.js';

interface Session {
    id: string;
    cwd: string;
    file?: string;
    title?: string;
    firstPrompt?: string;
    gitBranch?: string;
    gitSha?: string;
    createdAt?: string;
    updatedAt?: string;
    parentId?: string;
}

interface RolloutRecord {
    type: string;
    timestamp?: string;
    payload?: {
        type?: string;
        role?: string;
        message?: string;
        content?: unknown;
        phase?: string;
        id?: string;
        cwd?: string;
        title?: string;
        timestamp?: string;
        git?: { branch?: string; commit_hash?: string };
        forked_from_id?: string;
        attached_thread_parent_id?: string;
        turn_id?: string;
    };
}

const rolloutLines = (info: ConversationFile) => conversationLines(info, { input: 12 * MiB, output: 12 * MiB, line: 12 * MiB });
const systemMessage = /^(?:#\s*AGENTS\.md instructions\b|<(?:INSTRUCTIONS|environment_context|permissions\s+instructions|collaboration_mode|user_instructions|skill|turn_aborted)\b)/i;
export const isCodexInstruction = (text: string) => systemMessage.test(text.trimStart());
const leadingContext = /^(?:\s*<(INSTRUCTIONS|environment_context)\b[^>]*>[\s\S]*?<\/\1>)+/iu;
const canContainUserText = (value: string) => !isCodexInstruction(value.replace(leadingContext, '')) ||
    /<USER_REQUEST>[\s\S]*?<\/USER_REQUEST>/iu.test(value);
const userText = (value: string) => canContainUserText(value) ? cleanUserPrompt(value, Infinity) : '';
const stringValue = (value: unknown) => typeof value === 'string' && value ? value : undefined;

function taskPrompt(value: string): ConversationTurn['branchLensPrompt'] {
    if (value.includes('BranchLens 对你的修改做了视觉验收，结果如下')) return 'follow-up';
    if (value.startsWith('方案已获用户确认，请按方案执行。') ||
        (/^请(?:先)?阅读 .+/u.test(value) && /这一阶段\*\*只做分析|然后按下面这份任务要求执行/.test(value))) return 'initial';
}

function readSessionRows(db: ReadOnlySqliteDb): Session[] | undefined {
    const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name));
    if (!columns.has('id') || !columns.has('cwd')) return;
    const optional = (name: string) => columns.has(name) ? name : `NULL AS ${name}`;
    const date = (field: string) => `COALESCE(${columns.has(field + '_ms') ? field + '_ms' : 'NULL'}, ${columns.has(field) ? field + ' * 1000' : 'NULL'}) AS ${field}_ms`;
    const rows = db.prepare(`SELECT id, cwd, ${[
        'title', 'rollout_path', 'first_user_message', 'git_branch', 'git_sha', 'attached_thread_parent_id', 'forked_from_id'
    ].map(optional).join(', ')}, ${date('created_at')}, ${date('updated_at')}
        FROM threads ORDER BY updated_at_ms DESC, id`).all();
    return rows.filter(row => typeof row.id === 'string' && typeof row.cwd === 'string').map(row => ({
        id: row.id as string, cwd: row.cwd as string, file: stringValue(row.rollout_path),
        title: redactedExcerpt(row.title, 120) || undefined, firstPrompt: userText(stringValue(row.first_user_message) ?? '') || undefined,
        gitBranch: stringValue(row.git_branch), gitSha: stringValue(row.git_sha),
        createdAt: isoDate(Number(row.created_at_ms ?? NaN)), updatedAt: isoDate(Number(row.updated_at_ms ?? NaN)),
        parentId: stringValue(row.attached_thread_parent_id) ?? stringValue(row.forked_from_id)
    }));
}

const readIndex = cacheCodexIndex((db: string) => withReadOnlySqlite(db, readSessionRows));

async function indexedSessions(home: string) {
    try {
        return await readIndex(await codexStatePath(home));
    } catch (error) {
        if (unavailableConversation(error) || unavailableSqlite(error)) return undefined;
        throw error;
    }
}

function rolloutMeta({ type, payload, timestamp }: RolloutRecord): Session | undefined {
    if (type !== 'session_meta' || typeof payload?.id !== 'string' || typeof payload.cwd !== 'string') return;
    return {
        id: payload.id, cwd: payload.cwd, createdAt: isoDate(payload.timestamp ?? timestamp),
        title: redactedExcerpt(payload.title, 120) || undefined,
        parentId: stringValue(payload.attached_thread_parent_id) ?? stringValue(payload.forked_from_id),
        gitBranch: stringValue(payload.git?.branch), gitSha: stringValue(payload.git?.commit_hash)
    };
}

function messageContent(value: unknown, user = false) {
    if (typeof value === 'string') return value;
    return Array.isArray(value) ? value.flatMap(item =>
        typeof item?.text === 'string' && (!user || canContainUserText(item.text)) ? [item.text] : []).join('\n') : '';
}

function outcome(value: string) {
    const raw = value.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]+?)\s*\x60{3}$/i, '$1');
    if (raw.startsWith('{')) {
        try {
            const parsed = JSON.parse(raw);
            if (typeof parsed?.summary === 'string') return redactedExcerpt(parsed.summary, 500);
        } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
        }
    }
    return redactedExcerpt(value, 500);
}

async function readRollout(info: ConversationFile, session: Session, matches: Awaited<ReturnType<typeof repoConversationMatcher>>) {
    const turns: ConversationTurn[] = [];
    let current: ConversationTurn | undefined;
    let userSource: 'event_msg' | 'response_item' | undefined;
    let paired = false;
    let finalRank = 0;
    let number = 0;
    let turnId: string | undefined;
    let meta = session;
    let verified = false;
    try {
        for await (const { text, terminated } of rolloutLines(info)) {
            if (!text.trim()) continue;
            let record: RolloutRecord;
            try { record = JSON.parse(text); }
            catch (error) {
                // Codex может записывать последнюю строку, пока её читает BranchLens.
                if (!terminated && error instanceof SyntaxError) break;
                throw error;
            }
            if (!verified) {
                const header = record && rolloutMeta(record);
                if (!header || header.id !== session.id || !await matches(header.cwd)) return [];
                verified = true;
            }
            const payload = record?.payload;
            if (!payload) continue;
            const type = record.type;
            if (type === 'session_meta') {
                const header = rolloutMeta(record);
                if (header) meta = { ...meta, gitBranch: meta.gitBranch ?? header.gitBranch,
                    gitSha: meta.gitSha ?? header.gitSha, parentId: meta.parentId ?? header.parentId,
                    createdAt: meta.createdAt ?? header.createdAt, title: meta.title ?? header.title };
                continue;
            }
            if (type === 'event_msg' && payload.type === 'task_started') {
                turnId = stringValue(payload.turn_id);
                userSource = undefined;
                current = undefined;
                continue;
            }
            const message = type === 'event_msg' ? messageContent(payload.message) : messageContent(payload.content, payload.role === 'user');
            const timestamp = isoDate(record.timestamp) ?? meta.createdAt ?? new Date(info.mtimeMs).toISOString();
            if ((type === 'event_msg' && payload.type === 'user_message') ||
                (type === 'response_item' && payload.role === 'user')) {
                const branchLensPrompt = taskPrompt(message);
                const followUp = branchLensPrompt === 'follow-up' ?
                    /用户补充说明：\s*([\s\S]+?)(?=\n\s*请在当前目录继续修改：|$)/.exec(message)?.[1] : undefined;
                const prompt = userText(followUp ?? message);
                if (!prompt) continue;
                if (current && !paired && userSource !== type && (current.userPrompt === prompt || (turnId && !current.outcomeSummary))) {
                    if (type === 'event_msg') {
                        current.userPrompt = prompt;
                        current.timestamp = timestamp;
                        current.branchLensPrompt = branchLensPrompt;
                    }
                    paired = true;
                    continue;
                }
                current = {
                    id: `${meta.id}:${++number}`, sessionId: meta.id, sessionTitle: meta.title,
                    timestamp, userPrompt: prompt, gitBranch: meta.gitBranch, gitSha: meta.gitSha, branchLensPrompt
                };
                userSource = type;
                paired = false;
                finalRank = 0;
                if (turns.length === turnLimit) turns.shift();
                turns.push(current);
            } else if (current && ((type === 'event_msg' && payload.type === 'agent_message') ||
                (type === 'response_item' && payload.role === 'assistant'))) {
                if (payload.phase && payload.phase !== 'final_answer') continue;
                const rank = payload.phase === 'final_answer' ? 2 : 1;
                const summary = rank >= finalRank && outcome(message);
                if (summary) {
                    finalRank = rank;
                    current.outcomeSummary = summary;
                    current.endedAt = timestamp;
                }
            }
        }
    } catch (error) {
        if (!unavailableConversation(error)) throw error;
        return [];
    }
    if (turns.length && meta.parentId) turns[0].parentSessionId = meta.parentId;
    return turns;
}

type HeaderCache = Map<string, { version: string; session?: Session }>;
const fallbackHeaders: HeaderCache = new Map();

async function cachedHeader(info: ConversationFile, cache: HeaderCache, trace: boolean) {
    const cached = cache.get(info.file);
    if (cached?.version === info.version) return cached.session;
    let session: Session | undefined;
    try {
        for await (const { text } of trace ? conversationLines(info, traceReadLimits) : rolloutLines(info)) {
            if (!text.trim() && !trace) continue;
            session = rolloutMeta(JSON.parse(text) ?? {});
            break;
        }
    } catch (error) {
        if (!unavailableConversation(error)) throw error;
    }
    cache.set(info.file, { version: info.version, session });
    if (cache.size > 1024) cache.delete(cache.keys().next().value!);
    return session;
}

async function fallbackSessions(home: string, matches: Awaited<ReturnType<typeof repoConversationMatcher>>,
    trace?: { sessionId?: string }) {
    const result: { session: Session; info: ConversationFile }[] = [];
    const seen = new Set<string>();
    const cache = trace ? traceHeaders : fallbackHeaders;
    const files = await scanConversationFiles(path.join(home, 'sessions'), /\.jsonl$/);
    for (const info of files) {
        const session = await cachedHeader(info, cache, !!trace);
        if (session && !seen.has(session.id) && (result.length < sessionLimit || session.id === trace?.sessionId) &&
            await matches(session.cwd)) {
            seen.add(session.id);
            result.push({ session, info });
        }
        if (result.length >= sessionLimit && (!trace?.sessionId || seen.has(trace.sessionId))) break;
    }
    return result;
}

const traceHeaders: HeaderCache = new Map();
export const codexHome = () => path.resolve(process.env.BRANCH_LENS_CODEX_HOME || process.env.CODEX_HOME || path.join(homedir(), '.codex'));

async function indexedRollout(home: string, file: string) {
    if (file.includes('\0') || !file.endsWith('.jsonl')) return;
    const info = await conversationFileWithin(home, file);
    const root = info && await canonicalFile(home);
    if (info && root && ['sessions', 'archived_sessions'].some(dir => containsPath(path.join(root, dir), info.file))) return info;
}

export async function codexConversationSignature() {
    const home = codexHome();
    const [index, files] = await Promise.all([
        codexStatePath(home).then(codexIndexVersion).catch(error => {
            if (!unavailableConversation(error)) throw error;
        }),
        scanConversationFiles(path.join(home, 'sessions'), /\.jsonl$/)
    ]);
    return [home, index, files];
}

export async function discoverCodexRollouts(matches: Awaited<ReturnType<typeof repoConversationMatcher>>, sessionId?: string) {
    const home = codexHome();
    const rows = await indexedSessions(home);
    if (!rows || (sessionId && !rows.some(row => row.id === sessionId))) {
        return fallbackSessions(home, matches, { sessionId });
    }
    const result: { session: Session; info: ConversationFile }[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
        if (!row.file || seen.has(row.id) ||
            (result.length >= sessionLimit && row.id !== sessionId) || !await matches(row.cwd)) continue;
        const info = await indexedRollout(home, row.file);
        if (!info) continue;
        // 会话 ID 与工作区归属均以实际日志头为准。
        const session = await cachedHeader(info, traceHeaders, true);
        if (!session || session.id !== row.id || !await matches(session.cwd)) continue;
        seen.add(session.id);
        result.push({ info, session });
    }
    if (sessionId && !seen.has(sessionId)) return fallbackSessions(home, matches, { sessionId });
    return result;
}

export async function discoverCodexConversations(matches: Awaited<ReturnType<typeof repoConversationMatcher>>) {
    const home = codexHome();
    const rows = await indexedSessions(home);
    const selected: { session: Session; info?: ConversationFile }[] = [];
    if (rows) {
        let files: Map<string, ConversationFile> | undefined;
        for (const session of rows) {
            if (!await matches(session.cwd)) continue;
            if (!session.file && !files) {
                files = new Map((await scanConversationFiles(path.join(home, 'sessions'), /\.jsonl$/)).flatMap(info => {
                    const id = /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/i.exec(info.file)?.[1];
                    return id ? [[id, info] as const] : [];
                }));
            }
            const info = session.file ? await indexedRollout(home, session.file) : files?.get(session.id);
            selected.push({ session, info });
            if (selected.length === sessionLimit) break;
        }
    } else selected.push(...await fallbackSessions(home, matches));

    return {
        signature: [home, selected.map(({ session, info }) => [session.id, session.title, session.updatedAt, session.createdAt,
            session.parentId, session.gitBranch, session.gitSha, session.firstPrompt, info])],
        async read() {
            const turns: ConversationTurn[] = [];
            for (const { session, info } of selected) {
                if (info) {
                    turns.push(...await readRollout(info, session, matches));
                } else if (session.firstPrompt) {
                    const timestamp = session.createdAt ?? session.updatedAt;
                    if (timestamp) turns.push({
                        id: `${session.id}:1`, sessionId: session.id, sessionTitle: session.title, parentSessionId: session.parentId,
                        timestamp, userPrompt: session.firstPrompt, gitBranch: session.gitBranch, gitSha: session.gitSha
                    });
                }
            }
            return turns;
        }
    };
}
