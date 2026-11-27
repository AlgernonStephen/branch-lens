import { readFile } from 'node:fs/promises';
import { text as readStream } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { git, resolveRefToSha } from '../git/tree.js';
import { BranchLensMcpClient, type McpHttpClientOptions } from '../mcp/client.js';
import { saveBranchReport, validateReportRef } from '../store/branchReportStore.js';

const usage = '用法：branch-lens report submit (--file <说明.md> | --stdin) [--repo <路径>] [--ref <分支>] [--base <基准>] [--agent <名称>] [--headline <标题>]';

interface ReportCliOptions {
    stdin?: NodeJS.ReadableStream;
    readRuntime?: McpHttpClientOptions['getRuntime'];
    fetchFn?: McpHttpClientOptions['fetchFn'];
}

export async function runReportSubmitCli(args: string[], options: ReportCliOptions = {}) {
    if (args.includes('--help') || args.includes('-h')) {
        console.log(usage);
        return;
    }
    const string = { type: 'string' } as const;
    let values;
    try {
        ({ values } = parseArgs({ args, options: { ref: string, base: string, agent: string, repo: string, headline: string,
            file: string, stdin: { type: 'boolean' } } }));
    } catch {
        throw new Error('提交参数无效。' + usage);
    }
    if (!!values.file === !!values.stdin) throw new Error('请选择 --file 或 --stdin 其中一种输入。' + usage);
    const root = await git(values.repo ?? process.cwd(), 'rev-parse', '--show-toplevel');
    const ref = values.ref ?? await git(root, 'branch', '--show-current');
    if (!ref) throw new Error('当前未检出分支，请通过 --ref 指定目标分支。');
    const markdown = values.file ? await readFile(values.file, 'utf8') : await readStream(options.stdin ?? process.stdin);
    const report = await saveBranchReport(root, {
        ref, source: 'cli', markdown,
        ...(values.base !== undefined ? { baseRef: values.base, baseSha: await resolveRefToSha(root, validateReportRef(values.base)) } : {}),
        ...(values.agent ? { agentName: values.agent } : {}), ...(values.headline ? { headline: values.headline } : {})
    });
    // CLI 和服务共享私有数据目录。只通知已落盘的版本，保留 cli 来源并避免写入另一活动仓库。
    const client = new BranchLensMcpClient({ getRuntime: options.readRuntime,
        fetchFn: (url, init) => (options.fetchFn ?? fetch)(url, { ...init, signal: AbortSignal.timeout(1500) }) });
    try {
        await client.request('POST', '/api/mcp/branch-reports', { ref, repoHash: report.repoHash, storedReportId: report.id });
    } catch {
        // 主服务离线、已切换仓库或通知超时均不影响本次本地提交。
    }
    console.log(`已保存分支 ${ref} 的说明（${report.headSha.slice(0, 12)}）。`);
    return report;
}
