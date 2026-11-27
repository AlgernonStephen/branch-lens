import { serve } from '@hono/node-server';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { createApp } from './app.js';
import { inspectRepo } from './git/tree.js';
import { closeBrowser } from './ai/capture.js';
import { resolveDevMode } from './runner/proxy.js';
import { generateMcpToken, removeRuntimeInfo, writeRuntimeInfo } from './mcp/runtime.js';
import { runReportSubmitCli } from './cli/reportCommand.js';
import { chronicleUsage, runChronicleSubmitCli } from './cli/chronicleCommand.js';
import { startMcpStdioServer } from './mcp/stdio.js';

const args = process.argv.slice(2);

if (args[0] === 'report' && args[1] === 'submit') {
    try {
        await runReportSubmitCli(args.slice(2));
    } catch (error) {
        console.error('提交分支说明失败：' + (error instanceof Error ? error.message : String(error)));
        process.exitCode = 1;
    }
}
else if (args[0] === 'chronicle' && args[1] === 'submit') {
    try {
        await runChronicleSubmitCli(args.slice(2));
    } catch (error) {
        console.error('提交项目历程失败：' + (error instanceof Error ? error.message : String(error)));
        process.exitCode = 1;
    }
}
else if (args[0] === '--help' || args[0] === '-h') {
    console.log('用法：branch-lens [仓库路径] [--port <端口>] [--no-open]\n' +
        '用法：branch-lens report submit --help\n' + chronicleUsage + '\n用法：branch-lens mcp');
}
else if (args[0] === 'mcp') {
    await startMcpStdioServer();
}
else {
    let port = 4950, open = true, repo: string | undefined;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--port')
            port = Number(args[++i]);
        else if (args[i] === '--no-open')
            open = false;
        else if (!args[i].startsWith('-'))
            repo = args[i];
        else
            throw new Error(`未知参数：${args[i]}`);
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error('端口无效');
    while (port <= 65535) {
        const free = await new Promise<boolean>(r => {
            const s = net.createServer();
            s.once('error', () => r(false));
            s.listen(port, '127.0.0.1', () => s.close(() => r(true)));
        });
        if (free)
            break;
        port++;
    }
    if (port > 65535)
        throw new Error('没有可用端口');

    const devMode = resolveDevMode(import.meta.url, process.env);
    const mcpToken = generateMcpToken();
    const { app, store, pool, taskRunner } = createApp({ serverPort: port, devMode, mcpToken });
    await taskRunner.ensureRecovered();

    try {
        const t = await inspectRepo(path.resolve(repo || process.cwd()));
        await store.select(t.repoPath);
    }
    catch (e) {
        if (repo)
            console.error(`无法选择仓库：${e instanceof Error ? e.message : String(e)}`);
    }

    const server = serve({
        fetch: app.fetch,
        hostname: '127.0.0.1',
        port
    }, () => {
        void writeRuntimeInfo({
            port,
            pid: process.pid,
            token: mcpToken,
            startedAt: new Date().toISOString()
        }).then(() => {
            const url = `http://127.0.0.1:${port}`;
            console.log(`枝镜已启动，访问地址：${url}`);
            if (open && process.platform === 'darwin')
                spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
        }).catch((err) => {
            console.error('写入 runtime.json 失败：', err);
        });
    });

    let shuttingDown = false;
    async function shutdown(signal: NodeJS.Signals) {
        if (shuttingDown)
            return;
        shuttingDown = true;
        server.close();
        if ('closeAllConnections' in server)
            server.closeAllConnections();
        try {
            await Promise.all([
                pool.stopAll(),
                taskRunner.cancelAll(),
                closeBrowser(),
                removeRuntimeInfo(process.pid)
            ]);
        }
        catch (error) {
            console.error('关闭服务失败：', error);
            process.exitCode = 1;
        }
        if (!process.exitCode)
            process.exitCode = signal === 'SIGINT' ? 130 : 143;
    }

    process.on('SIGINT', () => {
        void shutdown('SIGINT');
    });
    process.on('SIGTERM', () => {
        void shutdown('SIGTERM');
    });
}
