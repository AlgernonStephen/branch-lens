import { homedir } from 'node:os';
import path from 'node:path';
import {
    conversationFileWithin, traceReadLimits, type ConversationFile
} from '../conversationFiles.js';
import { mapLimit } from '../../git/tree.js';
import {
    array, available, directories, files, fileVersions, headRows, localProvider, lru, object, readJson, readRows, sessionId,
    type LocalSession, type Row
} from './localSessions.js';
import { byUpdated, databaseFiles, databaseSession, databaseVersions } from './sqliteSessions.js';
import { relationalCwd, relationalEvents, relationalId, relationalIdentity, relationalIndex, rowEvents, type SessionTables } from './relationalSessions.js';
import { withReadOnlySqlite } from './sqliteReadOnly.js';
import type { RepoConversationMatcher } from './types.js';

const homes = () => {
    const explicit = process.env.BRANCH_LENS_ORCA_HOME || process.env.ORCA_HOME;
    if (explicit) return [path.resolve(explicit)];
    return [path.join(homedir(), '.orca'), ...(process.platform === 'darwin' ? [path.join(homedir(), 'Library', 'Application Support', 'Orca')] : [])];
};

const tables: SessionTables = {
    projects: ['worktrees', 'workspaces', 'projects', 'repositories'],
    sessions: ['sessions', 'conversations', 'threads', 'session_index'],
    turns: ['turns', 'session_turns'],
    messages: ['messages', 'session_messages', 'events']
};
const indexNames = /^(?:sessions|worktrees|workspaces|conversations|session[-_]index|worktree[-_]index|index)\.jsonl?$/i;
const safeFilename = /^(?!.*(?:oauth|credential|cookie|account|secret|token|keychain|auth[-_.]|^config[-_.]|^settings[-_.]|\.env))/i;
const dbIndex = lru<ReturnType<typeof relationalIndex>>(24);
const fileIndex = lru<Scope>(256);

async function storePaths(root: string) {
    const areas = [root, ...['data', 'storage', 'sessions', 'conversations', 'worktrees', 'indexes'].map(name => path.join(root, name))];
    const children = (await mapLimit(areas.slice(3, 6), 8, directories)).flat();
    return { db: (await mapLimit(areas, 8, dir => files(dir, /\.(?:db|sqlite|sqlite3)$/i))).flat()
        .filter(file => safeFilename.test(path.basename(file))),
    json: (await mapLimit([...areas, ...children], 8, dir => files(dir,
        areas.slice(0, 3).includes(dir) ? indexNames : /\.jsonl?$/i))).flat()
        .filter(file => safeFilename.test(path.basename(file))) };
}

interface Scope {
    worktrees: { id: string; cwd: string }[];
    sessions: { id: string; cwd?: string; worktree?: unknown; fields: ReturnType<typeof relationalIdentity>; messages: boolean }[];
}

function fileRows(value: unknown): Row[] {
    const row = object(value);
    const rows = Array.isArray(value) ? value.map(object) : [row, ...array(row.sessions ?? row.conversations ?? row.threads).map(object),
        ...array(row.worktrees ?? row.workspaces ?? row.projects).map(entry => ({ type: 'worktree', ...object(entry) }))];
    return rows;
}

function identify(rows: Row[], info: ConversationFile): Scope {
    const worktreeFile = /^(?:worktree|workspace)/i.test(path.basename(info.file)) || path.basename(path.dirname(info.file)) === 'worktrees';
    const sessions = new Map<string, Scope['sessions'][number]>();
    const worktrees: Scope['worktrees'] = [];
    const fallback = path.basename(info.file, path.extname(info.file));
    for (const row of rows) {
        const cwd = relationalCwd(row);
        if (row.type === 'worktree' || row.type === 'workspace' || worktreeFile) {
            const id = row.id ?? row.worktreeId ?? row.worktree_id ?? row.workspaceId ?? row.workspace_id ?? fallback;
            if (sessionId(id) && cwd) worktrees.push({ id, cwd });
            continue;
        }
        const hasEvents = Array.isArray(row.messages ?? row.events ?? row.turns) || !!rowEvents(row).length;
        const id = row.sessionId ?? row.session_id ?? row.threadId ?? row.thread_id ??
            (!row.role && (!row.type || ['session', 'thread', 'session_meta'].includes(String(row.type))) ? relationalId(row) : undefined) ?? fallback;
        if (!sessionId(id)) continue;
        const existing = sessions.get(id);
        if (!cwd && !hasEvents && !row.worktreeId && !row.worktree_id && !row.workspaceId && !row.workspace_id) continue;
        sessions.set(id, {
            id, cwd: existing?.cwd ?? cwd, worktree: existing?.worktree ?? row.worktreeId ?? row.worktree_id ?? row.workspaceId ?? row.workspace_id,
            fields: existing ? { ...relationalIdentity(row), ...existing.fields } : relationalIdentity(row),
            messages: hasEvents || !!existing?.messages
        });
    }
    return { worktrees, sessions: [...sessions.values()] };
}

async function readFileRows(info: ConversationFile, head: boolean) {
    return info.file.endsWith('.jsonl') ? (head ? headRows(info) : readRows(info)) : fileRows(await readJson(info));
}

async function safeJsonFiles(root: string, paths: string[]) {
    return (await mapLimit(paths, 16, file => available(() => conversationFileWithin(root, file))))
        .filter((info): info is ConversationFile => !!info && info.size <= traceReadLimits.input)
        .sort((a, b) => b.mtimeMs - a.mtimeMs || a.file.localeCompare(b.file));
}

async function jsonSessions(root: string, paths: string[], matcher: RepoConversationMatcher, requested?: string) {
    const infos = await safeJsonFiles(root, paths);
    const worktrees = new Map<string, { cwd: string; info: ConversationFile }>();
    const all = new Map<string, { entry: Scope['sessions'][number]; info: ConversationFile }[]>();
    const sessions: LocalSession[] = [];
    for (const info of infos) {
        const index = await available(() => fileIndex(info.file + ':' + info.version, async () => identify(await readFileRows(info, true), info)));
        if (!index) continue;
        for (const { id, cwd } of index.worktrees) if (!worktrees.has(id)) worktrees.set(id, { cwd, info });
        for (const entry of index.sessions) {
            if (requested && requested !== entry.id) continue;
            const hits = all.get(entry.id) ?? [];
            hits.push({ entry, info });
            all.set(entry.id, hits);
        }
    }
    for (const [id, candidates] of all) {
        for (const { entry, info } of candidates) {
            if (!entry.messages) continue;
            const related = candidates.find(item => item.entry.cwd || item.entry.worktree);
            const worktree = entry.worktree ?? related?.entry.worktree;
            const found = sessionId(worktree) ? worktrees.get(worktree) : undefined;
            const cwd = entry.cwd ?? found?.cwd ?? related?.entry.cwd;
            if (!cwd || !await matcher(cwd)) continue;
            const dependencies = [info, related?.info, found?.info].filter(file => file !== undefined);
            sessions.push({
                id, cwd, ...entry.fields, title: entry.fields.title ?? related?.entry.fields.title,
                branch: entry.fields.branch ?? related?.entry.fields.branch,
                updatedAt: entry.fields.updatedAt ?? new Date(info.mtimeMs).toISOString(),
                version: JSON.stringify(fileVersions(dependencies)),
                async current() {
                    for (const file of dependencies) {
                        if ((await conversationFileWithin(root, file.file))?.version !== file.version) return false;
                    }
                    return true;
                },
                async read() {
                    const rows = await readFileRows(info, false);
                    const related = identify(rows, info).sessions.find(item => item.id === id);
                    if (related?.cwd && !await matcher(related.cwd)) return;
                    return rows.flatMap(row => {
                        const rowId = row.sessionId ?? row.session_id ?? row.threadId ?? row.thread_id;
                        const messages = row.messages ?? row.events ?? row.turns;
                        if (Array.isArray(messages)) return (rowId ?? relationalId(row) ?? id) === id ? messages.map(object) : [];
                        if (rowId && rowId !== id) return [];
                        return [row];
                    }).flatMap(rowEvents);
                }
            });
            break;
        }
    }
    return sessions.sort(byUpdated);
}

export const orcaProvider = localProvider('orca', homes, async (matcher, requested) => {
    const results: LocalSession[] = [];
    for (const root of homes()) {
        const paths = await storePaths(root);
        for (const info of await databaseFiles(root, paths.db)) {
            const rows = await dbIndex(info.file + ':' + info.version, async () => await withReadOnlySqlite(info.file, db => relationalIndex(db, tables)) ?? []);
            for (const row of rows) {
                if ((!requested || row.id === requested) && await matcher(row.cwd)) {
                    results.push(databaseSession(info, row, db => relationalEvents(db, tables, row.id)));
                }
            }
        }
        results.push(...await jsonSessions(root, paths.json, matcher, requested));
    }
    return results.sort(byUpdated);
}, async () => mapLimit(homes(), 2, async root => {
    const paths = await storePaths(root);
    return [databaseVersions(await databaseFiles(root, paths.db)), fileVersions(await safeJsonFiles(root, paths.json))];
}));
