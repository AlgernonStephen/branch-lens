import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCodexMcpConfigArgs, resolveMcpSpawnEntry } from './codexArgs.js';

test('生产模式优先使用打包资源目录的 CLI', () => {
    const cliPath = '/Applications/BranchLens.app/Contents/Resources/cli.js';
    const entry = resolveMcpSpawnEntry(new URL('../../dist/cli.js', import.meta.url).href,
        { BRANCH_LENS_CLI_PATH: cliPath });
    assert.deepEqual(entry, { command: process.execPath, args: [cliPath, 'mcp'] });
});

test('MCP 子进程以本机 Node 运行并保留数据目录', () => {
    const args = buildCodexMcpConfigArgs({ command: process.execPath, args: ['cli.js', 'mcp'], homeDir: '/tmp/枝镜' });
    assert.ok(args.includes(`mcp_servers.branch-lens.command=${JSON.stringify(process.execPath)}`));
    assert.ok(args.includes('mcp_servers.branch-lens.env={BRANCH_LENS_HOME="/tmp/枝镜"}'));
});
