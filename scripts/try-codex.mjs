#!/usr/bin/env node
/**
 * 通过真实 codex app-server 验证任务。加 --keep 保留项目，可在 Codex Desktop 核对会话。
 * 用法：
 *   node --import tsx scripts/try-codex.mjs [--flow=direct|plan-first] [--keep]
 * 可选环境变量：CODEX_MODEL（默认 gpt-6.2-astra）
 */
import { serve } from '@hono/node-server';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CODEX_MODEL } from '../server/store/configStore.ts';
import { createApp } from '../server/app.ts';
import { generateMcpToken, removeRuntimeInfo, writeRuntimeInfo } from '../server/mcp/runtime.ts';

const keepTemp = process.argv.includes('--keep');
const flowArg = process.argv.find(a => a.startsWith('--flow='));
const flow = flowArg ? flowArg.slice('--flow='.length) : 'direct';
if (flow !== 'direct' && flow !== 'plan-first') {
    console.error(`不支持的 --flow 参数：${flow}（仅支持 direct 或 plan-first）`);
    process.exit(1);
}
const model = process.env.CODEX_MODEL || DEFAULT_CODEX_MODEL;

const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-try-codex-'));
const tempHome = path.join(root, 'home');
const repoDir = path.join(root, 'demo-repo');
process.env.BRANCH_LENS_HOME = tempHome;

const runGit = (...args) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' }).trim();

function printDesktopThread(task) {
    if (!task.codexSessionId) throw new Error(`任务未生成 codexSessionId（${task.error || task.status}）`);
    console.log(`codexSessionId=${task.codexSessionId}\nCodex Desktop 项目目录：${repoDir}\n会话标题：[枝镜] ${task.title}`);
}

async function pickFreePort() {
    return new Promise((resolve, reject) => {
        const s = net.createServer();
        s.once('error', reject);
        s.listen(0, '127.0.0.1', () => {
            const addr = s.address();
            const port = addr && typeof addr === 'object' ? addr.port : 0;
            s.close(() => {
                if (port > 0)
                    resolve(port);
                else
                    reject(new Error('无法分配空闲端口'));
            });
        });
    });
}

async function main() {
    await mkdir(path.join(repoDir, 'src'), { recursive: true });
    runGit('init', '-b', 'main');
    runGit('config', 'user.email', 'try-codex@example.com');
    runGit('config', 'user.name', 'BranchLens Smoke');
    await writeFile(path.join(repoDir, 'package.json'), JSON.stringify({
        name: 'try-codex-demo',
        private: true,
        scripts: { typecheck: 'node -e "console.log(\'typecheck ok\')"' }
    }, null, 2));
    await writeFile(path.join(repoDir, 'src', 'hello.ts'), 'export const greeting = "Hello";\n');
    runGit('add', '.');
    runGit('commit', '-m', 'init');

    // plan-first 链路最后需要采纳（squash 移动源分支指针），因此准备独立非检出源分支 feat/demo，主仓库保持在 main
    const sourceRef = flow === 'plan-first' ? 'feat/demo' : 'main';
    if (flow === 'plan-first') {
        runGit('branch', sourceRef, 'main');
    }

    // 真实监听随机空闲端口并写入 runtime.json，使 Codex 的 BranchLens MCP 工具可端到端联通主服务（遇到 EADDRINUSE 最多重试 5 次）
    const mcpToken = generateMcpToken();
    let port = 0;
    let server = null;
    let appCtx = null;
    for (let attempt = 0; attempt < 5; attempt++) {
        port = await pickFreePort();
        appCtx = createApp({
            serverPort: port,
            devMode: true,
            mcpToken
        });
        try {
            server = await new Promise((resolve, reject) => {
                const srv = serve({
                    fetch: appCtx.app.fetch,
                    hostname: '127.0.0.1',
                    port
                }, () => resolve(srv));
                srv.once('error', reject);
            });
            break;
        }
        catch (err) {
            await appCtx.pool.dispose().catch(() => {});
            if (err && err.code === 'EADDRINUSE' && attempt < 4) {
                continue;
            }
            throw err;
        }
    }
    const { store, bus, pool, taskRunner } = appCtx;
    await store.select(repoDir);
    await store.update({ agent: { codexModel: model } });

    await writeRuntimeInfo({
        port,
        pid: process.pid,
        token: mcpToken,
        startedAt: new Date().toISOString()
    });
    const baseUrl = `http://127.0.0.1:${port}`;
    console.log(`[server] 主服务已监听 ${baseUrl}（PID=${process.pid}，BRANCH_LENS_HOME=${tempHome}）`);

    const apiFetch = (apiPath, init) => fetch(`${baseUrl}${apiPath}`, init);

    let cleaned = false;
    const cleanupServer = async () => {
        if (cleaned)
            return;
        cleaned = true;
        await taskRunner.cancelAll().catch(() => {});
        await pool.stopAll().catch(() => {});
        await removeRuntimeInfo(process.pid).catch(() => {});
        await new Promise((resolve) => {
            server.close(() => resolve());
            if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') {
                server.closeAllConnections();
            }
        });
    };

    const onSignal = (sig) => {
        void cleanupServer().finally(() => {
            process.exit(sig === 'SIGINT' ? 130 : 143);
        });
    };
    process.once('SIGINT', () => onSignal('SIGINT'));
    process.once('SIGTERM', () => onSignal('SIGTERM'));

    try {
        const statusRes = await apiFetch('/api/agent/status');
        const status = await statusRes.json();
        console.log('[status]', JSON.stringify(status));
        if (!status.codex?.installed) {
            console.error('未检测到本机 codex 命令，终止验证。');
            process.exitCode = 1;
            return;
        }

        bus.subscribe((event) => {
            if (event.type === 'task:log') {
                const payload = event.data;
                console.log(`[log:${payload.event.seq ?? '-'} ${payload.event.kind}] ${payload.event.text}`);
            }
            else if (event.type === 'task:update') {
                const t = event.data;
                console.log(`[task:${t.id} v${t.version ?? 0}] status=${t.status} branch=${t.taskBranch || '-'} session=${t.codexSessionId || '-'}`);
            }
        });

        if (flow === 'direct') {
            const createRes = await apiFetch('/api/tasks', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    kind: 'code-change',
                    title: '更新问候语',
                    sourceRef,
                    mode: 'direct',
                    instruction: '把 src/hello.ts 中的 greeting 文本改为 "你好，枝镜"，并在顶部添加一行简短中文注释。'
                })
            });
            if (createRes.status !== 201) throw new Error(`创建任务失败：${await createRes.text()}`);
            const created = await createRes.json();
            console.log('[created]', created.id, created.status);
            await taskRunner.waitForIdle();

            const finalTask = await (await apiFetch(`/api/tasks/${created.id}`)).json();
            console.log('\n=== 最终任务结果 ===');
            console.log(JSON.stringify(finalTask, null, 2));
            printDesktopThread(finalTask);
            if (finalTask.status !== 'done') throw new Error(`任务执行失败：${finalTask.error || finalTask.status}`);
            if (finalTask.taskBranch) {
                console.log('\n=== 任务分支最近提交 ===');
                console.log(runGit('log', '-n', '2', '--stat', finalTask.taskBranch));
            }
            return;
        }

        // =========================================================================
        // --flow=plan-first：完整链路「方案 → 确认 → 执行（resume）→ 验收 → 采纳（squash）」
        // =========================================================================
        console.log(`\n=== [1/4] 创建 plan-first 任务（源分支：${sourceRef}） ===`);
        const createRes = await apiFetch('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: '先出方案再更新问候语',
                sourceRef,
                mode: 'plan-first',
                instruction: '把 src/hello.ts 中的 greeting 文本改为 "你好，枝镜（先出方案版）"，并在顶部添加一行简短中文注释。'
            })
        });
        if (createRes.status !== 201) {
            console.error('创建任务失败：', createRes.status, await createRes.text());
            process.exitCode = 1;
            return;
        }
        const created = await createRes.json();
        await taskRunner.waitForIdle();

        const plannedTask = await (await apiFetch(`/api/tasks/${created.id}`)).json();
        console.log('\n=== [2/4] 方案阶段完成 ===');
        printDesktopThread(plannedTask);
        console.log(plannedTask.plan || '(无方案文本)');
        if (plannedTask.status !== 'awaiting') {
            console.error('方案阶段未进入 awaiting：', plannedTask.error);
            process.exitCode = 1;
            return;
        }

        console.log('\n=== [3/4] 确认方案并通过 thread/resume 在任务工作区执行 ===');
        const approveRes = await apiFetch(`/api/tasks/${created.id}/approve`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({})
        });
        if (approveRes.status !== 200) {
            console.error('确认执行失败：', approveRes.status, await approveRes.text());
            process.exitCode = 1;
            return;
        }
        await taskRunner.waitForIdle();

        const executedTask = await (await apiFetch(`/api/tasks/${created.id}`)).json();
        printDesktopThread(executedTask);
        console.log(executedTask.codexSessionId === plannedTask.codexSessionId ? '已续接方案会话' : '已退回新会话');
        console.log('\n=== 执行与自动验收结果 ===');
        console.log(JSON.stringify({
            status: executedTask.status,
            taskBranch: executedTask.taskBranch,
            resultSummary: executedTask.resultSummary,
            completionIntent: executedTask.completionIntent,
            needsHuman: executedTask.needsHuman,
            verification: executedTask.verification,
            error: executedTask.error
        }, null, 2));
        if (executedTask.status !== 'done' || !executedTask.taskBranch) {
            console.error('执行阶段未成功生成任务分支：', executedTask.error);
            process.exitCode = 1;
            return;
        }

        console.log(`\n=== [4/4] 采纳任务（squash 合入 ${sourceRef} 并清理任务分支） ===`);
        const acceptRes = await apiFetch(`/api/tasks/${created.id}/accept`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ strategy: 'squash' })
        });
        if (acceptRes.status !== 200) {
            console.error('采纳任务失败：', acceptRes.status, await acceptRes.text());
            process.exitCode = 1;
            return;
        }
        const acceptResult = await acceptRes.json();
        console.log('\n=== 采纳结果 ===');
        console.log(JSON.stringify(acceptResult, null, 2));
        console.log(`\n=== 源分支 ${sourceRef} 最近提交 ===`);
        console.log(runGit('log', '-n', '2', '--stat', sourceRef));
        console.log(`\n=== 当前分支列表 ===`);
        console.log(runGit('branch', '--list'));
    }
    finally {
        await cleanupServer();
    }
}

try {
    await main();
}
finally {
    if (keepTemp) {
        console.log(`\n临时目录已保留：${root}`);
    }
    else {
        await rm(root, { recursive: true, force: true });
    }
}
