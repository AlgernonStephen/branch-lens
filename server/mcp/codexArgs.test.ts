import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCodexMcpConfigArgs, resolveMcpSpawnEntry } from './codexArgs.js';

test('生产模式优先使用打包资源目录的 CLI', () => {
    const cliPath = '/Applications/BranchLens.app/Contents/Resources/cli.js';
    const entry = resolveMcpSpawnEntry(new URL('../../dist/cli.js', import.meta.url).href,
        { BRANCH_LENS_CLI_PATH: cliPath });
    assert.deepEqual(entry, { command: process.execPath, args: [cliPath, 'mcp'] });
});

test('MCP 子进程在 Electron 内置 Node 中运行并保留数据目录', t => {
    const envArg = (env: NodeJS.ProcessEnv) =>
        buildCodexMcpConfigArgs({ command: process.execPath, args: ['cli.js', 'mcp'], homeDir: '/tmp/枝镜', env })
            .find(arg => arg.startsWith('mcp_servers.branch-lens.env='));

    assert.equal(envArg({}), 'mcp_servers.branch-lens.env={BRANCH_LENS_HOME="/tmp/枝镜"}');
    assert.equal(envArg({ ELECTRON_RUN_AS_NODE: '0' }),
        'mcp_servers.branch-lens.env={BRANCH_LENS_HOME="/tmp/枝镜",ELECTRON_RUN_AS_NODE="1"}');
    const electron = Object.getOwnPropertyDescriptor(process.versions, 'electron');
    Object.defineProperty(process.versions, 'electron', { configurable: true, value: '45.5.0' });
    t.after(() => {
        if (electron) Object.defineProperty(process.versions, 'electron', electron);
        else Reflect.deleteProperty(process.versions, 'electron');
    });
    assert.equal(envArg({}),
        'mcp_servers.branch-lens.env={BRANCH_LENS_HOME="/tmp/枝镜",ELECTRON_RUN_AS_NODE="1"}');
});
