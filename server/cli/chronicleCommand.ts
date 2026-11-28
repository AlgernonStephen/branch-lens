import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { text as readStream } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { BranchLensMcpClient, type McpHttpClientOptions } from '../mcp/client.js';
import { saveAgentChronicle } from '../store/chronicleStore.js';

export const chronicleUsage = '用法：branch-lens chronicle submit (--file <路径> | --stdin) [--repo <路径>] [--agent <名称>] [--format md|json]';

interface ChronicleCliOptions {
    stdin?: NodeJS.ReadableStream;
    readRuntime?: McpHttpClientOptions['getRuntime'];
    fetchFn?: McpHttpClientOptions['fetchFn'];
}

export async function runChronicleSubmitCli(args: string[], options: ChronicleCliOptions = {}) {
    if (args.includes('--help') || args.includes('-h')) {
        console.log(chronicleUsage);
        return;
    }
    const string = { type: 'string' } as const;
    let values;
    try {
        ({ values } = parseArgs({ args, options: {
            file: string, stdin: { type: 'boolean' }, repo: string, agent: string, format: string
        } }));
    } catch {
        throw new Error('提交参数无效。' + chronicleUsage);
    }
    if (!!values.file === !!values.stdin) throw new Error('请选择 --file 或 --stdin 其中一种输入。' + chronicleUsage);
    const format = values.format ?? (values.file && path.extname(values.file).toLowerCase() === '.json' ? 'json' : 'md');
    if (format !== 'json' && format !== 'md') throw new Error('格式仅支持 md 或 json。' + chronicleUsage);

    const raw = values.file ? await readFile(values.file, 'utf8') : await readStream(options.stdin ?? process.stdin);
    let input: unknown = { markdown: raw };
    if (format === 'json') {
        try {
            input = JSON.parse(raw.replace(/^\uFEFF/, ''));
        } catch {
            throw new Error('历程文件必须包含合法的 JSON 对象。');
        }
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('历程文件必须包含合法的 JSON 对象。');
    }
    const stored = await saveAgentChronicle(values.repo ?? process.cwd(), {
        ...input, ...(values.agent !== undefined ? { agentName: values.agent } : {}), source: 'cli'
    });

    const client = new BranchLensMcpClient({
        getRuntime: options.readRuntime,
        fetchFn: (url, init) => (options.fetchFn ?? fetch)(url, { ...init, signal: AbortSignal.timeout(1500) })
    });
    try {
        await client.request('POST', '/api/mcp/chronicle', { repoHash: stored.repoHash, storedChronicleId: stored.id });
    } catch {
        // 允许离线提交；通知失败不影响已经落盘的版本。
    }
    console.log(`已保存项目历程（${stored.headSha.slice(0, 12)}）。`);
    return stored;
}
