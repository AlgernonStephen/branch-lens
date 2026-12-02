import { homedir } from 'node:os';
import path from 'node:path';
import { cleanUserPrompt } from '../conversationFiles.js';
import {
    array, content, directories, fileProvider, headRows, json, localPath, lru, matchingPath, object, readRows, string,
    timestamp, tokens, type LocalEvent, type Row
} from './localSessions.js';

const home = () => path.resolve(process.env.BRANCH_LENS_ANTIGRAVITY_HOME || path.join(homedir(), '.gemini', 'antigravity'));
const brain = (root: string) => path.join(root, 'brain');
const transcript = (dir: string) => path.join(dir, '.system_generated', 'logs', 'transcript.jsonl');
const header = lru<{ directories: string[]; files: string[]; mentions: string[]; at?: string; conversation: boolean }>(512);

function conversationHeader(rows: Row[]) {
    const dirs = new Set<string>(), files = new Set<string>(), mentions = new Set<string>();
    let first: Row | undefined;
    const add = (set: Set<string>, value: unknown) => {
        const candidate = localPath(value);
        if (candidate) set.add(candidate);
    };
    for (const row of rows) {
        for (const value of array(row.tool_calls)) {
            const args = object(json(object(value).args));
            for (const key of ['Path', 'Cwd', 'Directory']) add(dirs, args[key]);
            add(files, args.TargetFile);
            const command = string(args.CommandLine) ?? '';
            for (const match of command.matchAll(/(?:^|[;&|\n]\s*)\s*cd\s+(?:--\s+)?(?:"([^"]+)"|'([^']+)'|((?:\\ |[^\s;&|])+))/g)) {
                add(dirs, (match[1] ?? match[2] ?? match[3]).replace(/\\ /g, ' '));
            }
        }
        if (row.type !== 'USER_INPUT') continue;
        const raw = content(row.content) ?? '';
        const prompt = cleanUserPrompt(raw);
        if (!prompt || /^\/compact(?:\s|$)/i.test(prompt)) continue;
        first ??= row;
        const input = (/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(raw)?.[1] ?? raw)
            .replace(/<(CONTEXT_SUMMARY|SYSTEM_MESSAGE)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
        // 斜杠必须出现在显式路径边界，避免把 URL 或相对路径的后半段当作仓库。
        for (const match of input.matchAll(/(?:^|[\s"'\x60(\[=：，])(?:(?:file:\/\/)?\/[\w.~/@%+\-\p{L}]+(?:\/[\w.~/@%+\-\p{L}]+)*|[A-Za-z]:[\\/][^\s"'\x60<>，。；)\]]+)/gu)) {
            add(mentions, match[0].replace(/^[\s"'\x60(\[=：，]+/, '').replace(/\.$/, ''));
        }
        for (const match of input.matchAll(/(["'\x60])((?:\/|[A-Za-z]:[\\/])[^\r\n]+?)\1/g)) add(mentions, match[2]);
    }
    return { directories: [...dirs], files: [...files], mentions: [...mentions], at: timestamp(first?.created_at), conversation: !!first };
}

export const antigravityProvider = fileProvider('antigravity', {
    home,
    detect: brain,
    async paths(root, requested) {
        const dir = brain(root);
        return requested ? [transcript(path.join(dir, requested))] : (await directories(dir)).map(transcript);
    },
    async identify(info, matcher) {
        const meta = await header(info.file + ':' + info.version, async () => conversationHeader(await headRows(info)));
        if (!meta.conversation) return;
        const cwd = await matchingPath(matcher, meta.directories, 'auto') ?? await matchingPath(matcher, meta.files, true) ??
            await matchingPath(matcher, meta.mentions, 'auto');
        if (cwd) return { id: path.basename(path.resolve(path.dirname(info.file), '../..')), cwd, startedAt: meta.at };
    },
    async events(info) {
        const pending: string[] = [];
        return (await readRows(info)).flatMap((row, index): LocalEvent[] => {
            const at = timestamp(row.created_at);
            const text = content(row.content);
            switch (row.type) {
                case 'USER_INPUT':
                    pending.length = 0;
                    return [{ at, steps: [{ kind: 'user', text }] }];
                case 'PLANNER_RESPONSE': {
                    const event: LocalEvent = { at, model: string(row.model), usage: tokens(row), modelCall: true, steps: [] };
                    if (string(row.thinking)) event.steps.push({ kind: 'thinking', text: row.thinking });
                    if (text) event.steps.push({ kind: 'assistant', text });
                    for (const [callIndex, value] of array(row.tool_calls).entries()) {
                        const call = object(value);
                        const id = string(call.id) ?? `${row.step_index ?? index}-${callIndex + 1}`;
                        pending.push(id);
                        event.steps.push({ kind: 'tool_call', id, name: call.name, value: json(call.args) ?? call.args });
                    }
                    return [event];
                }
                case 'GENERIC': return [{ at, steps: [{ kind: 'tool_result', id: string(row.tool_call_id) ?? pending.shift(), value: text,
                    failed: row.status === 'ERROR' }] }];
                case 'ERROR_MESSAGE': return [{ at, steps: [{ kind: 'error', text }] }];
                case 'SYSTEM_MESSAGE': return [{ at, steps: [{ kind: 'system', text }] }];
                default: return [];
            }
        });
    }
});
