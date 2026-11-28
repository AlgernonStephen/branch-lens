import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDevMode } from '../runner/proxy.js';
import { dataHome } from '../store/configStore.js';

/**
 * BranchLens 自身提供的 9 个 MCP 工具白名单：
 * 仅对这 9 个工具逐个设置 `approval_mode="approve"`，绝不放宽全局 `approval_policy` 或其他 MCP Server。
 */
export const BRANCH_LENS_MCP_TOOL_NAMES = [
    'list_tasks',
    'get_task',
    'get_annotation',
    'capture_preview',
    'compare_visual',
    'report_progress',
    'complete_task',
    'submit_branch_report',
    'submit_project_chronicle'
] as const;

export const CODEX_MCP_PROMPT_ADDON = '你可以使用 branch-lens 提供的 capture_preview / compare_visual 工具自查视觉效果，完成后调用 complete_task。';

export interface ResolvedMcpSpawnEntry {
    command: string;
    args: string[];
}

/**
 * 解析 `branch-lens mcp` 的启动命令与参数（同时支持生产构建 `dist/cli.js` 与开发模式 `tsx` 运行 `server/cli.ts`）：
 * 复用 `resolveDevMode` 判断当前运行形态。
 */
export function resolveMcpSpawnEntry(
    entryMetaUrl: string = import.meta.url,
    env: Record<string, string | undefined> = process.env
): ResolvedMcpSpawnEntry {
    const devMode = resolveDevMode(entryMetaUrl, env);
    const currentFile = fileURLToPath(entryMetaUrl);
    const currentDir = path.dirname(currentFile);

    if (devMode) {
        // 开发模式（如 tsx 直接运行 server/*.ts）：向上查找仓库根下的 server/cli.ts，并用绝对路径加载本地 tsx
        let probeDir = currentDir;
        let devCliTs: string | null = null;
        for (let depth = 0; depth < 5; depth++) {
            const candidate = path.join(probeDir, 'server', 'cli.ts');
            if (existsSync(candidate)) {
                devCliTs = candidate;
                break;
            }
            const parent = path.dirname(probeDir);
            if (parent === probeDir)
                break;
            probeDir = parent;
        }
        if (devCliTs) {
            const req = createRequire(entryMetaUrl);
            let tsxEntry: string;
            try {
                tsxEntry = req.resolve('tsx');
            }
            catch {
                tsxEntry = 'tsx';
            }
            return {
                command: process.execPath,
                args: ['--import', tsxEntry, devCliTs, 'mcp']
            };
        }
    }

    // 生产模式：已打包至 dist/cli.js（兼容单文件 bundle、同目录 chunk 及向上查找 dist/cli.js）
    const explicitCli = env.BRANCH_LENS_CLI_PATH;
    if (explicitCli) return { command: process.execPath, args: [explicitCli, 'mcp'] };
    let distCli: string | null = null;
    if (path.basename(currentFile) === 'cli.js') {
        distCli = currentFile;
    }
    else if (existsSync(path.join(currentDir, 'cli.js'))) {
        distCli = path.join(currentDir, 'cli.js');
    }
    else {
        let probeDir = currentDir;
        for (let depth = 0; depth < 5; depth++) {
            const candidate = path.join(probeDir, 'dist', 'cli.js');
            if (existsSync(candidate)) {
                distCli = candidate;
                break;
            }
            const parent = path.dirname(probeDir);
            if (parent === probeDir)
                break;
            probeDir = parent;
        }
    }
    const resolvedDistCli = distCli ?? path.resolve(currentDir, '..', '..', 'dist', 'cli.js');
    return {
        command: process.execPath,
        args: [resolvedDistCli, 'mcp']
    };
}

export interface BuildCodexMcpConfigArgsOptions {
    homeDir?: string;
    command?: string;
    args?: string[];
    entryMetaUrl?: string;
    env?: Record<string, string | undefined>;
}

/**
 * 构造传递给 `codex app-server` 的 `-c` 参数列表：
 * - 注入 `mcp_servers.branch-lens.{command,args,env}`；
 * - 严格按工具逐个放行 BranchLens 自身的 9 个工具（`approval_mode="approve"`）；
 * - 绝不修改全局 `approval_policy`、绝不使用 `default_tools_approval_mode`、绝不传 `--dangerously-*`。
 */
export function buildCodexMcpConfigArgs(options: BuildCodexMcpConfigArgsOptions = {}): string[] {
    const entry = options.command && options.args
        ? { command: options.command, args: options.args }
        : resolveMcpSpawnEntry(options.entryMetaUrl, options.env);
    const homeDir = options.homeDir ?? dataHome();
    const argsLiteral = `[${entry.args.map(a => JSON.stringify(a)).join(',')}]`;
    const env = options.env ?? process.env;
    const runAsNode = process.versions.electron || env.ELECTRON_RUN_AS_NODE !== undefined
        ? ',ELECTRON_RUN_AS_NODE="1"' : '';

    const out: string[] = [
        '-c', `mcp_servers.branch-lens.command=${JSON.stringify(entry.command)}`,
        '-c', `mcp_servers.branch-lens.args=${argsLiteral}`,
        '-c', `mcp_servers.branch-lens.env={BRANCH_LENS_HOME=${JSON.stringify(homeDir)}${runAsNode}}`
    ];
    for (const toolName of BRANCH_LENS_MCP_TOOL_NAMES) {
        out.push('-c', `mcp_servers.branch-lens.tools.${toolName}.approval_mode="approve"`);
    }
    return out;
}
