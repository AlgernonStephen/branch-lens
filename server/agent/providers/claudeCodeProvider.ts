import { homedir } from 'node:os';
import path from 'node:path';
import { mapLimit } from '../../git/tree.js';
import {
    array, content, decodeWorkspace, directories, fileProvider, files, headRows, localPath, lru, object, readRows,
    string, timestamp, tokens, type LocalEvent, type LocalStep, type Row
} from './localSessions.js';

const home = () => path.resolve(process.env.BRANCH_LENS_CLAUDE_HOME || process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'));
const header = lru<{ cwd?: string; id?: string; branch?: string; at?: string; conversation: boolean }>(512);
const role = (row: Row) => row.type === 'user' || row.type === 'assistant';
const isSubagent = (file: string) => path.basename(path.dirname(file)) === 'subagents';
const logId = (file: string) => path.basename(file, '.jsonl');

function steps(row: Row, message: Row): LocalStep[] {
    if (row.type === 'system') return [{ kind: 'system', text: content(message.content ?? row.content) }];
    if (!role(row) || row.isMeta) return [];
    const user = row.type === 'user';
    const body = message.content;
    const result: LocalStep[] = [];
    const text = user ? content(Array.isArray(body) ? body.filter(part => object(part).type === 'text') : body) : string(body);
    if (text) result.push({ kind: user ? 'user' : 'assistant', text });
    for (const value of array(body)) {
        const part = object(value);
        switch (part.type) {
            case 'thinking': result.push({ kind: 'thinking', text: part.thinking }); break;
            case 'text': if (!user) result.push({ kind: 'assistant', text: part.text }); break;
            case 'tool_use': result.push({ kind: 'tool_call', id: part.id, name: part.name, value: part.input }); break;
            case 'tool_result': result.push({ kind: 'tool_result', id: part.tool_use_id, value: content(part.content) ?? part.content,
                failed: part.is_error === true }); break;
        }
    }
    return result;
}

export const claudeCodeProvider = fileProvider('claude-code', {
    home,
    async paths(root, requested) {
        return (await mapLimit(await directories(path.join(root, 'projects')), 12, async project => {
            const top = await files(project, /\.jsonl$/);
            const agents = (await mapLimit(await directories(project), 12, async child =>
                requested ? [path.join(child, 'subagents', requested + '.jsonl')] : files(path.join(child, 'subagents'), /\.jsonl$/))).flat();
            return [...top, ...await files(path.join(project, 'subagents'), /\.jsonl$/), ...agents];
        })).flat();
    },
    async identify(info, matcher) {
        const meta = await header(info.file + ':' + info.version, async () => {
            const rows = await headRows(info);
            const first = rows.find(role);
            return { cwd: rows.map(row => localPath(row.cwd)).find(Boolean), id: string(first?.sessionId),
                branch: rows.map(row => string(row.gitBranch)).find(Boolean), at: timestamp(first?.timestamp), conversation: !!first };
        });
        if (!meta.conversation) return;
        const folder = path.dirname(info.file);
        const subagent = isSubagent(info.file);
        const parent = path.dirname(folder);
        const project = subagent ? (path.basename(path.dirname(parent)) === 'projects' ? parent : path.dirname(parent)) : folder;
        const encoded = path.basename(project);
        const cwd = meta.cwd ?? await decodeWorkspace(encoded);
        if (!cwd || !await matcher(cwd)) return;
        const parentId = subagent ? (project === parent ? meta.id : path.basename(parent)) : undefined;
        return { cwd, id: subagent ? logId(info.file) : meta.id ?? logId(info.file), parentId, branch: meta.branch, startedAt: meta.at };
    },
    async events(info, matcher) {
        const rows = await readRows(info);
        const first = rows.map(row => localPath(row.cwd)).find(Boolean);
        if (first && !await matcher(first)) return;
        const result: LocalEvent[] = [];
        const usageByMessage = new Map<string, LocalEvent>();
        for (const row of rows) {
            const cwd = localPath(row.cwd);
            if (cwd && !await matcher(cwd)) continue;
            const message = object(row.message);
            const parts = steps(row, message);
            if (!parts.length) continue;
            const event: LocalEvent = { at: timestamp(row.timestamp), branch: string(row.gitBranch), sha: string(row.gitSha),
                model: string(message.model), usage: tokens(message.usage), modelCall: row.type === 'assistant', steps: parts };
            const messageId = row.type === 'assistant' && string(message.id);
            if (messageId) {
                const prior = usageByMessage.get(messageId);
                if (prior) {
                    event.modelCall = false;
                    event.usage ??= prior.usage;
                    prior.usage = undefined;
                }
                usageByMessage.set(messageId, event);
            }
            result.push(event);
        }
        return result;
    }
});
