import {
    array, json, localPath, object, sessionId, string, timestamp, type LocalEvent, type Row
} from './localSessions.js';
import { messageEvent, messageRow } from './messageEvents.js';
import { boundedRows, column, grouped, projection, sqlName, tableColumns, tableSet } from './sqliteSessions.js';
import type { ReadOnlySqliteDb } from './sqliteReadOnly.js';

export interface SessionTables {
    projects: string[];
    sessions: string[];
    turns: string[];
    messages: string[];
}

const idNames = ['id', 'thread_id', 'threadId', 'session_id', 'sessionId'];
const projectNames = ['worktree_id', 'worktreeId', 'workspace_id', 'workspaceId', 'project_id', 'projectId'];
const pathNames = ['worktree_path', 'worktreePath', 'cwd', 'workspace_path', 'workspacePath', 'project_path', 'projectPath',
    'working_directory', 'workingDirectory', 'root_path', 'rootPath', 'directory', 'folder', 'path'];
const timeNames = ['created_at', 'createdAt', 'started_at', 'startedAt', 'timestamp', 'time_created', 'updated_at', 'updatedAt', 'time_updated'];
const linkNames = ['provider_session_id', 'providerSessionId', 'provider_thread_id', 'providerThreadId', 'external_session_id',
    'externalSessionId', 'provider', 'provider_name', 'providerName'];
const baseFields = [...idNames, ...projectNames, ...pathNames, ...timeNames, ...linkNames,
    'title', 'name', 'label', 'git_branch', 'gitBranch', 'branch', 'parent_id', 'parentId', 'metadata'];
const eventFields = [...idNames, ...timeNames, 'message_id', 'messageId', 'turn_id', 'turnId', 'sequence', 'position',
    'role', 'type', 'kind', 'text', 'content', 'message', 'data', 'payload', 'model', 'usage', 'tokens', 'thoughts', 'thinking', 'reasoning',
    'tool_calls', 'toolCalls', 'tool_call_id', 'toolCallId', 'name', 'args', 'output', 'result', 'status',
    'user_input', 'user_prompt', 'userPrompt', 'prompt', 'input', 'request',
    'assistant_output', 'assistant_response', 'assistantResponse', 'response', 'reply', 'outcome'];

function table(db: ReadOnlySqliteDb, existing: Set<string>, names: string[]) {
    const name = names.find(value => existing.has(value));
    if (name) return { name, columns: tableColumns(db, name) };
}

const first = (row: Row, keys: string[]) => keys.map(key => row[key]).find(value => value !== null && value !== undefined);
export const relationalCwd = (row: Row) => pathNames.map(key => localPath(row[key])).find(Boolean);
export const relationalId = (row: Row) => string(first(row, idNames));
const ownProject = (row: Row) => first(row, projectNames);
const ordered = (columns: Set<string>, names: string[]) => {
    const ordering = names.filter(name => columns.has(name)).map(sqlName);
    return ordering.length ? ' ORDER BY ' + ordering.join(', ') : '';
};

export function relationalIdentity(row: Row) {
    const metadata = object(json(row.metadata));
    const id = relationalId(row);
    const candidate = first(row, linkNames.slice(0, 6)) ?? metadata.providerSessionId ?? metadata.providerThreadId;
    const provider = string(row.provider ?? row.provider_name ?? row.providerName ?? metadata.provider);
    const linked = sessionId(candidate) && candidate !== id ? candidate : undefined;
    const title = string(row.title ?? row.name ?? row.label);
    return {
        title: linked ? [title, `${provider ?? '底层会话'} ${linked}`].filter(Boolean).join(' · ') : title,
        parentId: string(row.parent_id ?? row.parentId),
        branch: string(row.git_branch ?? row.gitBranch ?? row.branch),
        startedAt: timestamp(first(row, timeNames.slice(0, 6))),
        updatedAt: timestamp(first(row, timeNames.slice(6)))
    };
}

export function relationalIndex(db: ReadOnlySqliteDb, tables: SessionTables) {
    const found = tableSet(db, [...tables.projects, ...tables.sessions, ...tables.turns, ...tables.messages]);
    const sessions = table(db, found, tables.sessions);
    if (!sessions || !idNames.some(name => sessions.columns.has(name))) return [];
    const projects = new Map<unknown, string | undefined>();
    for (const name of tables.projects.filter(name => found.has(name))) {
        const columns = tableColumns(db, name);
        const select = projection(columns, [...idNames, ...projectNames, ...pathNames]);
        if (!select) continue;
        for (const row of boundedRows(db, `SELECT ${select} FROM ${sqlName(name)}`)) {
            const id = row.id ?? ownProject(row);
            if (id !== undefined && !projects.has(id)) projects.set(id, relationalCwd(row));
        }
    }
    return boundedRows(db, `SELECT ${projection(sessions.columns, baseFields)} FROM ${sqlName(sessions.name)}`)
        .flatMap(row => {
            const id = relationalId(row), cwd = relationalCwd(row) ?? projects.get(ownProject(row));
            return id && cwd ? [{ id, cwd, ...relationalIdentity(row) }] : [];
        });
}

function tableRows(db: ReadOnlySqliteDb, store: NonNullable<ReturnType<typeof table>>, key: string, ids: string[]) {
    const columns = projection(store.columns, eventFields);
    if (!columns || !ids.length) return [];
    const order = ordered(store.columns, ['sequence', 'position', ...timeNames, 'id', 'message_id', 'messageId']);
    const rows: Row[] = [];
    for (let offset = 0; offset < ids.length; offset += 128) {
        const group = ids.slice(offset, offset + 128);
        rows.push(...boundedRows(db, `SELECT ${columns} FROM ${sqlName(store.name)} WHERE
            ${sqlName(key)} IN (${group.map(() => '?').join(',')})${order}`, group));
    }
    return rows;
}

export function rowEvents(row: Row) {
    const body = messageRow({ ...row, message: json(row.message) ?? row.message, data: json(row.data), payload: json(row.payload),
        content: typeof row.content === 'string' && Array.isArray(json(row.content)) ? json(row.content) : row.content,
        toolCalls: json(row.toolCalls ?? row.tool_calls), thoughts: json(row.thoughts) ?? array(row.thoughts) });
    const parsed = messageEvent(body);
    if (parsed) return [parsed];
    const at = timestamp(first(body, timeNames));
    const prompt = first(body, ['user_input', 'user_prompt', 'userPrompt', 'prompt', 'input', 'request']);
    const reply = first(body, ['assistant_output', 'assistant_response', 'assistantResponse', 'response', 'reply', 'outcome']);
    const user = messageEvent({ type: 'user', content: json(prompt) ?? prompt }, at);
    const assistant = messageEvent({ ...body, role: 'assistant', content: json(reply) ?? reply }, at);
    return [user, assistant].filter(event => event !== undefined);
}

export function relationalEvents(db: ReadOnlySqliteDb, tables: SessionTables, id: string): LocalEvent[] {
    const found = tableSet(db, [...tables.turns, ...tables.messages]);
    const turns = table(db, found, tables.turns), messages = table(db, found, tables.messages);
    const link = (columns: Set<string>) => column(columns, 'thread_id', 'threadId', 'session_id', 'sessionId');
    const turnLink = turns && link(turns.columns);
    const turnRows = turns && turnLink ? tableRows(db, turns, turnLink, [id]) : [];
    const messageLink = messages && link(messages.columns);
    if (messages && messageLink) {
        const result = tableRows(db, messages, messageLink, [id]).flatMap(rowEvents);
        if (result.some(event => event.steps.some(step => step.kind === 'user'))) return result;
    }
    const byTurn = messages && column(messages.columns, 'turn_id', 'turnId');
    if (!messages || !byTurn) return turnRows.flatMap(rowEvents);
    const turnId = (row: Row) => string(row.id ?? row.turn_id ?? row.turnId);
    const ids = turnRows.map(turnId).filter(id => id !== undefined);
    const rows = grouped(tableRows(db, messages, byTurn, ids), row => row[byTurn]);
    return turnRows.flatMap(row => {
        const events = (rows.get(turnId(row)) ?? []).flatMap(rowEvents);
        return events.some(event => event.steps.some(step => step.kind === 'user')) ? events : [...rowEvents(row), ...events];
    });
}
