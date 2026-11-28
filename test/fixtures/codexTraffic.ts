import { readFile } from 'node:fs/promises';

interface ThreadParams {
    cwd: string;
    model: string;
    sandbox: string;
    approvalPolicy: string;
}

type Message =
    | { method: 'initialize'; params: unknown }
    | { method: 'initialized' }
    | { method: 'thread/start'; params: ThreadParams & { ephemeral: boolean; config: { model_reasoning_effort: string } } }
    | { method: 'thread/fork'; params: ThreadParams & { threadId: string; ephemeral: boolean; config: { model_reasoning_effort: string } } }
    | { method: 'thread/name/set'; params: { threadId: string; name: string } }
    | { method: 'thread/unsubscribe'; params: { threadId: string } }
    | { method: 'thread/resume'; params: ThreadParams & { threadId: string } }
    | { method: 'turn/start'; params: {
        threadId: string; cwd: string; model: string; effort: string; approvalPolicy: string; sandboxPolicy: unknown; outputSchema: unknown;
        input: [{ type: 'text'; text: string }, ...{ type: 'localImage'; path: string }[]];
    } }
    | { method: 'turn/interrupt'; params: { threadId: string; turnId: string } }
    | { method?: undefined; error: { code: number; message: string } };

type Entry = Message & { jsonrpc: string; pid: number; cwd: string; argv: string[]; id?: number | string };

/** 默认返回任务执行流量。检查收尾顺序时用 includeCwdRestore 读取完整的原始记录。 */
export async function readCodexTraffic(file: string, { includeCwdRestore = false } = {}): Promise<Entry[]> {
    const entries: Entry[] = (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    if (includeCwdRestore) return entries;

    // 每个进程只执行一轮，首次打开会话后的只读归位与下一轮的首次续接需区分。
    const opened = new Set<number>();
    return entries.filter(entry => {
        if (entry.method === 'thread/unsubscribe') return false;
        if (entry.method !== 'thread/start' && entry.method !== 'thread/fork' && entry.method !== 'thread/resume') return true;
        const restore = entry.method === 'thread/resume' && opened.has(entry.pid)
            && entry.params.cwd === entry.cwd && entry.params.sandbox === 'read-only';
        opened.add(entry.pid);
        return !restore;
    });
}
