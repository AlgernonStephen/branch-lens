import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createBranchLensMcpServer } from './server.js';

/**
 * 启动基于 stdio 的 BranchLens MCP Server（`branch-lens mcp`）。
 * 严禁向 stdout 打印任何非 MCP JSON-RPC 日志。
 */
export async function startMcpStdioServer(): Promise<void> {
    const server = createBranchLensMcpServer();
    const transport = new StdioServerTransport();

    let closing = false;
    const shutdown = async () => {
        if (closing)
            return;
        closing = true;
        try {
            await server.close();
        }
        catch {
        }
    };

    process.once('SIGINT', () => {
        void shutdown().finally(() => process.exit(0));
    });
    process.once('SIGTERM', () => {
        void shutdown().finally(() => process.exit(0));
    });

    await server.connect(transport);
}
