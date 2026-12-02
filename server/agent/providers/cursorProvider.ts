import { homedir } from 'node:os';
import path from 'node:path';
import { mapLimit } from '../../git/tree.js';
import { conversationFileWithin, sessionLimit, traceReadLimits } from '../conversationFiles.js';
import {
    array, available, decodeWorkspace, directories, discoverFiles, files, headRows, json, localPath, localProvider, lru,
    matchingPath, object, readJson, readRows, sessionId, string, timestamp, type FileAdapter, type LocalEvent, type LocalSession, type Row
} from './localSessions.js';
import { messageEvent, messageRow, toolSteps } from './messageEvents.js';
import { relationalEvents, relationalIndex, type SessionTables } from './relationalSessions.js';
import {
    boundedPayload, boundedRows, byUpdated, databaseFiles, databaseSession, databaseVersions, projection, singlePayload, tableColumns
} from './sqliteSessions.js';
import { withReadOnlySqlite, type ReadOnlySqliteDb } from './sqliteReadOnly.js';
import type { RepoConversationMatcher } from './types.js';

const home = () => path.resolve(process.env.BRANCH_LENS_CURSOR_HOME || path.join(homedir(), '.cursor'));
const support = () => path.resolve(process.env.BRANCH_LENS_CURSOR_APP_SUPPORT || path.join(
    process.platform === 'darwin' ? path.join(homedir(), 'Library', 'Application Support') :
        process.platform === 'win32' ? process.env.APPDATA || path.join(homedir(), 'AppData', 'Roaming') :
            process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config'), 'Cursor', 'User'));
const transcriptMeta = lru<{ id?: string; cwd?: string; startedAt?: string; title?: string; branch?: string }>(256);

const transcriptContext = (rows: Row[]) => rows.map(messageRow).map(row => localPath(row.cwd ?? row.workspacePath)).find(Boolean);
const transcripts: FileAdapter = {
    home,
    async paths(root, requested) {
        return (await mapLimit(await directories(path.join(root, 'projects')), 12, async project => {
            const dir = path.join(project, 'agent-transcripts');
            const nested = requested ? [path.join(dir, requested)] : await directories(dir);
            return [...await files(dir, /\.jsonl$/), ...nested.map(child => path.join(child, path.basename(child) + '.jsonl'))];
        })).flat();
    },
    async identify(info, matcher) {
        const meta = await transcriptMeta(info.file + ':' + info.version, async () => {
            const rows = (await headRows(info)).map(messageRow);
            return { id: rows.map(row => string(row.sessionId)).find(Boolean),
                cwd: transcriptContext(rows), startedAt: timestamp(rows[0]?.createdAt ?? rows[0]?.timestamp),
                title: rows.map(row => string(row.title)).find(Boolean), branch: rows.map(row => string(row.gitBranch ?? row.branch)).find(Boolean) };
        });
        const folder = path.dirname(info.file);
        const transcriptsDir = path.basename(folder) === 'agent-transcripts' ? folder : path.dirname(folder);
        const cwd = meta.cwd ?? await decodeWorkspace(path.basename(path.dirname(transcriptsDir)));
        if (cwd && await matcher(cwd)) return { ...meta, cwd, id: meta.id ?? path.basename(info.file, '.jsonl') };
    },
    async events(info, matcher) {
        const rows = (await readRows(info)).map(messageRow);
        const cwd = transcriptContext(rows);
        if (cwd && !await matcher(cwd)) return;
        const events = [];
        for (const row of rows) {
            const candidate = localPath(row.cwd ?? row.workspacePath);
            if (candidate && !await matcher(candidate)) continue;
            const event = cursorEvent(row);
            if (event) events.push(event);
        }
        return events;
    }
};

function cursorEvent(row: Row) {
    const tool = object(json(row.toolFormerData));
    const role = row.role ?? row.type;
    const model = object(row.modelInfo ?? row.modelConfig);
    const event = messageEvent({
        ...row, type: role === 'agent' ? 'assistant' : role, role: role === 'agent' ? 'assistant' : role,
        model: string(row.model) ?? string(model.modelName ?? model.modelId),
        thinking: row.thinking ?? object(row.thinkingData).text,
        content: row.content ?? row.text ?? object(row.message).content,
        tokens: row.tokens ?? row.usage ?? row.usageData
    });
    if (tool.name || tool.tool) {
        const result = event ?? { at: timestamp(row.createdAt ?? row.timestamp), steps: [] };
        result.steps.push(...toolSteps({ ...tool, id: tool.toolCallId ?? row.bubbleId }));
        return result;
    }
    return event;
}

async function workspaces(root: string) {
    const all = await directories(path.join(root, 'workspaceStorage'));
    return (await mapLimit(all, 12, async dir => {
        const marker = await available(() => conversationFileWithin(root, path.join(dir, 'workspace.json')));
        if (!marker || marker.size > 16 * 1024) return;
        const cwd = await workspaceMeta(marker.file + ':' + marker.version, async () => localPath(object(await available(() => readJson(marker))).folder));
        if (cwd) return { id: path.basename(dir), dir, cwd, marker, version: marker.version,
            current: async () => (await conversationFileWithin(root, marker.file))?.version === marker.version };
    })).filter(workspace => workspace !== undefined);
}

const workspaceMeta = lru<string | undefined>(128);
const keyTable = 'cursorDiskKV';
const globalFile = (root: string) => path.join(root, 'globalStorage', 'state.vscdb');
const workspaceKey = 'composer.composerData';
const legacyChatKey = 'workbench.panel.aichat.view.aichat.chatdata';
const composerKey = (id: string) => 'composerData:' + id;
const bubblePrefix = (id: string) => 'bubbleId:' + id + ':';

function readKey(db: ReadOnlySqliteDb, table: 'ItemTable' | 'meta' | 'cursorDiskKV', key: string) {
    return json(db.prepare(`SELECT value FROM ${table} WHERE key = ? AND ${singlePayload('value')}`).get(key)?.value);
}

function conversationRows(data: Row) {
    const conversation = data.conversation ?? data.messages ?? data.bubbles;
    return array(conversation).map(object);
}

function contextPaths(row: Row, depth = 0): unknown[] {
    if (depth > 7) return [];
    return Object.entries(row).flatMap(([key, value]) => {
        if (/^(?:token|credential|account|cookie|oauth|secret|api.?key)/i.test(key)) return [];
        const values = [key, value, object(value).fsPath, object(value).path].filter(value => localPath(value));
        if (Array.isArray(value)) {
            for (const item of value) values.push(...(localPath(item) ? [item] : contextPaths(object(item), depth + 1)));
        } else if (typeof value === 'object') values.push(...contextPaths(object(value), depth + 1));
        return values;
    });
}

function composerInfo(data: Row) {
    return {
        title: string(data.name ?? data.title),
        branch: string(data.gitBranch ?? data.branch),
        startedAt: timestamp(data.createdAt), updatedAt: timestamp(data.lastUpdatedAt ?? data.updatedAt)
    };
}

function globalHeaderRows(db: ReadOnlySqliteDb, requested?: string) {
    const columns = tableColumns(db, 'composerHeaders');
    const kv = tableColumns(db, keyTable);
    const validKv = kv.has('key') && kv.has('value');
    const headers = new Map<string, Row>();
    if (columns.has('composerId')) {
        const selected = projection(columns, ['composerId', 'workspaceId', 'createdAt', 'lastUpdatedAt', 'value']);
        for (const row of boundedRows(db, `SELECT ${selected} FROM composerHeaders` +
            (requested ? ' WHERE composerId = ?' : '') + (columns.has('lastUpdatedAt') ? ' ORDER BY lastUpdatedAt DESC' : ''),
            requested ? [requested] : [])) {
            if (sessionId(row.composerId)) headers.set(row.composerId, { ...object(json(row.value)), ...row });
        }
    }
    if (validKv) {
        const prefix = requested ? 'key = ?' : "key GLOB 'composerData:*'";
        for (const { key } of boundedRows(db, `SELECT key FROM cursorDiskKV WHERE ${prefix} ORDER BY key`,
            requested ? [composerKey(requested)] : [])) {
            const id = string(key)?.slice('composerData:'.length);
            if (sessionId(id) && !headers.has(id)) headers.set(id, {});
        }
    }
    return { headers, validKv };
}

function composerEvents(db: ReadOnlySqliteDb, id: string, data: Row) {
    const direct = conversationRows(data);
    if (direct.length) return direct.flatMap(row => cursorEvent(row) ?? []);
    const prefix = bubblePrefix(id);
    const keys = array(data.fullConversationHeadersOnly).map(value => object(value).bubbleId ?? object(value).id).filter(sessionId);
    if (keys.length) {
        const result = [];
        let budget = traceReadLimits.output;
        const query = db.prepare(`SELECT value FROM cursorDiskKV WHERE key = ? AND ${boundedPayload('value')}`);
        for (const key of keys) {
            const value = query.get(prefix + key)?.value;
            budget -= typeof value === 'string' ? Buffer.byteLength(value) : value instanceof Uint8Array ? value.byteLength : 0;
            if (budget < 0) break;
            const event = cursorEvent(object(json(value)));
            if (event) result.push(event);
        }
        return result;
    }
    return boundedRows(db, `SELECT value FROM cursorDiskKV WHERE key GLOB ? AND ${boundedPayload('value')} ORDER BY key`, [prefix + '*'])
        .map(row => object(json(row.value)))
        .sort((a, b) => (timestamp(a.createdAt ?? a.timestamp) ?? '').localeCompare(timestamp(b.createdAt ?? b.timestamp) ?? ''))
        .flatMap(row => cursorEvent(row) ?? []);
}

function workspaceComposers(db: ReadOnlySqliteDb) {
    const rows = new Map<string, Row>();
    const columns = tableColumns(db, 'ItemTable');
    if (!columns.has('key') || !columns.has('value')) return rows;
    for (const key of [workspaceKey, legacyChatKey] as const) {
        const value = readKey(db, 'ItemTable', key);
        const data = object(value);
        const entries = Array.isArray(value) ? value : data.allComposers ?? data.composers ?? data.tabs ?? data.sessions;
        for (const entry of [data, ...array(entries).map(object)]) {
            const id = entry.composerId ?? entry.sessionId ?? entry.tabId ?? entry.id;
            if (!sessionId(id)) continue;
            // 旧工作区可能同时保存头部索引和完整对话，优先保留带消息的条目。
            if (!rows.has(id) || conversationRows(entry).length) rows.set(id, entry);
        }
    }
    return rows;
}

const agentTables: SessionTables = { projects: [], sessions: ['sessions', 'session', 'conversations'], turns: [], messages: ['messages', 'message'] };
const agentPaths = async (root: string) => (await mapLimit(await directories(path.join(root, 'chats')), 12, async dir =>
    (await directories(dir)).map(session => path.join(session, 'store.db')))).flat();

function agentMeta(db: ReadOnlySqliteDb) {
    const columns = tableColumns(db, 'meta');
    if (columns.has('key') && columns.has('value')) {
        for (const key of ['0', 'meta', 'session', 'conversation', 'metadata']) {
            const data = object(readKey(db, 'meta', key));
            if (Object.keys(data).length) return { ...object(data.workspace), ...data };
        }
        const result: Row = {};
        for (const key of ['id', 'sessionId', 'cwd', 'workspacePath', 'title', 'createdAt', 'updatedAt', 'rootBlobId']) {
            const value = db.prepare(`SELECT value FROM meta WHERE key = ? AND ${boundedPayload('value')}`).get(key)?.value;
            if (value !== undefined) result[key] = json(value) ?? value;
        }
        return result;
    }
    return {};
}

function agentEvents(db: ReadOnlySqliteDb, id: string) {
    const meta = agentMeta(db);
    const direct = conversationRows(meta);
    if (direct.length) return direct.flatMap(row => cursorEvent(row) ?? []);
    const events = relationalEvents(db, agentTables, id);
    if (events.length) return events;
    const messages = tableColumns(db, 'messages');
    if (messages.size && !['session_id', 'sessionId', 'thread_id', 'threadId'].some(name => messages.has(name))) {
        const fields = projection(messages, ['role', 'type', 'data', 'content', 'text', 'thinking', 'tokens', 'timestamp', 'created_at']);
        if (fields) return boundedRows(db, `SELECT ${fields} FROM messages ORDER BY rowid`)
            .flatMap(row => cursorEvent(messageRow({ ...row, data: json(row.data) })) ?? []);
    }
    const blobs = tableColumns(db, 'blobs');
    const payload = blobs.has('data') ? 'data' : blobs.has('value') ? 'value' : undefined;
    if (!payload) return [];
    return boundedRows(db, `SELECT ${payload} FROM blobs WHERE ${boundedPayload(payload)} ORDER BY rowid`)
        .flatMap(row => {
            const data = json(row[payload]);
            const nested = conversationRows(object(data));
            return (nested.length ? nested : Array.isArray(data) ? data.map(object) : [object(data)])
                .flatMap(row => cursorEvent(messageRow(row)) ?? []);
        }).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
}

async function ideSessions(matcher: RepoConversationMatcher, requested?: string) {
    const root = support();
    const work = await workspaces(root);
    const byId = new Map(work.map(item => [item.id, item]));
    const sessions: LocalSession[] = [];
    for (const info of await databaseFiles(root, [globalFile(root)])) {
        const global = await withReadOnlySqlite(info.file, async db => {
            const { headers, validKv } = globalHeaderRows(db, requested);
            const found: LocalSession[] = [];
            for (const [id, header] of headers) {
                const workId = string(header.workspaceId) ?? string(object(header.workspaceIdentifier).id);
                const workspace = workId && byId.get(workId);
                if (workspace && !await matcher(workspace.cwd)) continue;
                const data = validKv ? object(readKey(db, keyTable, composerKey(id))) : {};
                if (!validKv && !conversationRows(header).length) continue;
                const direct = localPath(data.cwd ?? data.workspacePath ?? header.cwd ?? header.workspacePath);
                if (direct && !await matcher(direct)) continue;
                const cwd = direct ?? (workspace ? workspace.cwd : undefined) ?? await matchingPath(matcher, [
                    ...contextPaths(object(data.context)), ...contextPaths(object(data.originalFileStates)),
                    ...contextPaths({ files: data.addedFiles })
                ], 'auto');
                if (!cwd) continue;
                const missingMarker = !workspace && sessionId(workId) ? path.join(root, 'workspaceStorage', workId, 'workspace.json') : undefined;
                const markerVersion = missingMarker && (await conversationFileWithin(root, missingMarker))?.version;
                const workspaceDependency = workspace || (missingMarker ? {
                    version: JSON.stringify([missingMarker, markerVersion]),
                    current: async () => (await conversationFileWithin(root, missingMarker))?.version === markerVersion
                } : undefined);
                found.push(databaseSession(info, { id, cwd, ...composerInfo({ ...header, ...data }) }, db => {
                    const current = validKv ? object(readKey(db, keyTable, composerKey(id))) : {};
                    return validKv ? composerEvents(db, id, { ...header, ...current }) : conversationRows(header).flatMap(row => cursorEvent(row) ?? []);
                }, workspaceDependency));
            }
            return found;
        });
        if (global) sessions.push(...global);
    }
    for (const workspace of work) {
        if (!await matcher(workspace.cwd)) continue;
        for (const info of await databaseFiles(root, [path.join(workspace.dir, 'state.vscdb')])) {
            const rows = await withReadOnlySqlite(info.file, workspaceComposers);
            for (const [id, row] of rows ?? []) {
                if ((requested && requested !== id) || !conversationRows(row).length) continue;
                sessions.push(databaseSession(info, { id, cwd: workspace.cwd, ...composerInfo(row) },
                    db => conversationRows(workspaceComposers(db).get(id) ?? {}).flatMap(row => cursorEvent(row) ?? []), workspace));
            }
        }
    }
    return sessions.sort(byUpdated);
}

export const cursorProvider = localProvider('cursor', () => [home(), support()], async (matcher, requested) => {
    const sessions = await discoverFiles(transcripts, matcher, requested);
    const complete = () => requested ? sessions.length > 0 : new Set(sessions.map(session => session.id)).size >= sessionLimit;
    if (complete()) return sessions;
    sessions.push(...await ideSessions(matcher, requested));
    if (complete()) return sessions;
    const root = home();
    for (const info of await databaseFiles(root, await agentPaths(root))) {
        const rows = await withReadOnlySqlite(info.file, db => {
            const indexed = relationalIndex(db, agentTables);
            if (indexed.length) return indexed;
            const meta = agentMeta(db);
            const cwd = localPath(meta.cwd ?? meta.workspacePath ?? meta.workingDirectory ?? meta.projectPath);
            const id = string(meta.sessionId ?? meta.id) ?? path.basename(path.dirname(info.file));
            return cwd ? [{ id, cwd, ...composerInfo(meta) }] : [];
        });
        for (const row of rows ?? []) {
            if ((!requested || requested === row.id) && await matcher(row.cwd)) {
                sessions.push(databaseSession(info, row, db => agentEvents(db, row.id)));
                if (complete()) return sessions;
            }
        }
    }
    return sessions;
}, async () => {
    const root = support();
    const work = await workspaces(root);
    const projectRoot = home();
    const files = await transcripts.paths(projectRoot);
    const transcriptsVersion = await mapLimit(files, 16, async file => {
        const info = await available(() => conversationFileWithin(projectRoot, file));
        if (info) return [info.file, info.version];
    });
    return [
        transcriptsVersion.filter(Boolean).sort(), work.map(item => [item.marker.file, item.version]).sort(),
        databaseVersions(await databaseFiles(root, [globalFile(root), ...work.map(item => path.join(item.dir, 'state.vscdb'))])),
        databaseVersions(await databaseFiles(projectRoot, await agentPaths(projectRoot)))
    ];
});
