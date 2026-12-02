import { homedir } from 'node:os';
import path from 'node:path';
import { mapLimit } from '../../git/tree.js';
import {
    available, content, directories, discoverFiles, fileInfos, files, fileVersions, json, localPath, localProvider, lru, object,
    readJson, sessionId, string, timestamp, tokens, type FileAdapter, type LocalEvent, type Row
} from './localSessions.js';
import { toolSteps } from './messageEvents.js';
import {
    boundedPayload, boundedRows, byUpdated, databaseFiles, databaseSession, databaseVersions, grouped, projection, tableColumns
} from './sqliteSessions.js';
import { withReadOnlySqlite, type ReadOnlySqliteDb } from './sqliteReadOnly.js';
import { conversationFileWithin, traceReadLimits } from '../conversationFiles.js';

const home = () => path.resolve(process.env.BRANCH_LENS_OPENCODE_HOME ||
    path.join(process.env.XDG_DATA_HOME || path.join(homedir(), '.local', 'share'), 'opencode'));
const dbs = async () => {
    const root = home();
    return databaseFiles(root, await files(root, /^opencode(?:-.*)?\.db$/));
};
const index = lru<Row[]>(24);

function readIndex(db: ReadOnlySqliteDb) {
    const sessions = tableColumns(db, 'session');
    const messages = tableColumns(db, 'message'), parts = tableColumns(db, 'part');
    const essential = ['id', 'session_id', 'time_created', 'data'];
    if (!sessions.has('id') || !essential.every(name => messages.has(name) && parts.has(name)) || !parts.has('message_id')) return [];
    const selected = projection(sessions, ['id', 'project_id', 'parent_id', 'directory', 'path', 'title', 'model', 'time_created', 'time_updated']);
    const projects = tableColumns(db, 'project');
    const worktrees = new Map(projects.has('id') && projects.has('worktree') ?
        boundedRows(db, 'SELECT id, worktree FROM project').map(row => [row.id, row.worktree]) : []);
    return boundedRows(db, `SELECT ${selected} FROM session WHERE EXISTS (SELECT 1 FROM message WHERE message.session_id = session.id)
        ORDER BY ${sessions.has('time_updated') ? 'time_updated DESC, ' : ''}id`)
        .map(row => ({ ...row, worktree: worktrees.get(row.project_id) }));
}

function openCodeEvent(message: Row, parts: Row[]): LocalEvent {
    const event: LocalEvent = {
        at: timestamp(message.time_created ?? object(message.time).created),
        model: string(message.modelID ?? message.model) ?? string(object(message.model).modelID),
        usage: tokens(message.tokens), modelCall: message.role === 'assistant', steps: []
    };
    const text = parts.filter(part => part.type === 'text').map(part => content(part.text)).filter(Boolean).join('\n');
    if (message.role === 'user' && text) event.steps.push({ kind: 'user', text });
    for (const part of parts) {
        switch (part.type) {
            case 'text':
                if (message.role === 'assistant') event.steps.push({ kind: 'assistant', text: part.text });
                break;
            case 'reasoning': event.steps.push({ kind: 'thinking', text: part.text }); break;
            case 'tool':
            case 'tool-invocation': {
                const invocation = object(part.toolInvocation);
                event.steps.push(...toolSteps({ ...part, ...invocation, id: invocation.toolCallId ?? part.callID ?? part.id }));
                break;
            }
        }
    }
    return event;
}

function readMessages(db: ReadOnlySqliteDb, id: string) {
    const messages = boundedRows(db, `SELECT id, time_created, data FROM message WHERE session_id = ? AND ${boundedPayload('data')}
        ORDER BY time_created, id`, [id]);
    const parts = grouped(boundedRows(db, `SELECT message_id, data FROM part WHERE session_id = ? AND ${boundedPayload('data')}
        ORDER BY time_created, id`, [id]), row => row.message_id);
    return messages.map(row => openCodeEvent({ ...object(json(row.data)), time_created: row.time_created },
        (parts.get(row.id) ?? []).map(part => object(json(part.data)))));
}

const legacyRoot = (root: string) => path.join(root, 'storage');
const legacy: FileAdapter = {
    home,
    async paths(root, requested) {
        const groups = await directories(path.join(legacyRoot(root), 'session'));
        return (await mapLimit(groups, 12, dir => requested ? Promise.resolve([path.join(dir, requested + '.json')]) : files(dir, /\.json$/))).flat();
    },
    async relatedVersion(root, id) {
        const messages = await files(path.join(legacyRoot(root), 'message', id), /\.json$/);
        const parts = await mapLimit(messages, 12, file => files(path.join(legacyRoot(root), 'part', path.basename(file, '.json')), /\.json$/));
        return fileVersions(await fileInfos([...messages, ...parts.flat()]));
    },
    async identify(info, matcher, root) {
        const row = object(await readJson(info));
        const id = string(row.id) ?? path.basename(info.file, '.json');
        const projectId = row.projectID ?? row.project_id;
        const dependency = sessionId(projectId) ? await conversationFileWithin(root, path.join(legacyRoot(root), 'project', projectId + '.json')) : undefined;
        const project = dependency && object(await readJson(dependency));
        const cwd = localPath(row.directory) ?? localPath(row.path) ?? localPath(project?.worktree);
        if (!cwd || !await matcher(cwd)) return;
        return { id, cwd, title: string(row.title), parentId: string(row.parentID ?? row.parent_id), branch: string(row.branch),
            startedAt: timestamp(object(row.time).created), dependency };
    },
    async events(info, _matcher, root) {
        const row = object(await readJson(info));
        const id = string(row.id) ?? path.basename(info.file, '.json');
        if (!sessionId(id)) return;
        const messages = [];
        let remaining = traceReadLimits.output;
        const read = async (file: string) => available(async () => {
            const entry = await conversationFileWithin(root, file);
            if (!entry || entry.size > remaining) return;
            remaining -= entry.size;
            return object(await readJson(entry));
        });
        for (const file of (await files(path.join(legacyRoot(root), 'message', id), /\.json$/)).sort().reverse()) {
            const data = await read(file);
            if (!data || (data.sessionID && data.sessionID !== id)) continue;
            const messageId = string(data.id) ?? path.basename(file, '.json');
            if (!sessionId(messageId) || messageId !== path.basename(file, '.json')) continue;
            const parts = [];
            for (const part of (await files(path.join(legacyRoot(root), 'part', messageId), /\.json$/)).sort()) {
                const found = await read(part);
                if (found) parts.push(found);
            }
            messages.push(openCodeEvent(data, parts));
        }
        return messages.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
    }
};

export const opencodeProvider = localProvider('opencode', () => [home()], async (matcher, requested) => {
    const sessions = [];
    for (const info of await dbs()) {
        const rows = await index(info.file + ':' + info.version, async () => await withReadOnlySqlite(info.file, readIndex) ?? []);
        for (const row of rows) {
            const id = row.id;
            if (!sessionId(id) || (requested && id !== requested)) continue;
            const cwd = localPath(row.directory) ?? localPath(row.path) ?? localPath(row.worktree);
            if (!cwd || !await matcher(cwd)) continue;
            sessions.push(databaseSession(info, {
                id, cwd, parentId: string(row.parent_id), title: string(row.title), startedAt: timestamp(row.time_created),
                updatedAt: timestamp(row.time_updated)
            }, db => readMessages(db, id)));
        }
    }
    return sessions.length ? sessions.sort(byUpdated) : discoverFiles(legacy, matcher, requested);
}, async () => {
    const homeDir = home();
    const root = legacyRoot(homeDir);
    const versions = databaseVersions(await dbs());
    // 旧版消息和内容分块在独立目录更新，历程版本也包含这些文件。
    const legacyVersions = [];
    for (const kind of ['session', 'message', 'part', 'project']) {
        const groups = kind === 'project' ? [path.join(root, kind)] : await directories(path.join(root, kind));
        legacyVersions.push(...(await mapLimit(groups, 12, dir => files(dir, /\.json$/))).flat());
    }
    return [versions, fileVersions(await fileInfos(legacyVersions))];
});
