#!/usr/bin/env node
/**
 * 手动真实 Codex 验证脚本（不纳入 npm test）。
 * 用法：node --import tsx scripts/try-codex.mjs [--keep]
 * 可选环境变量：CODEX_MODEL（默认 gpt-6.1-terra）
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.ts';

const keepTemp = process.argv.includes('--keep');
const model = process.env.CODEX_MODEL || 'gpt-6.1-terra';

const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-try-codex-'));
const tempHome = path.join(root, 'home');
const repoDir = path.join(root, 'demo-repo');
process.env.BRANCH_LENS_HOME = tempHome;

const runGit = (...args) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' }).trim();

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

    const { app, store, bus, taskRunner } = createApp({ serverPort: 4950 });
    await store.select(repoDir);
    await store.update({ agent: { codexModel: model } });

    const statusRes = await app.request('/api/agent/status');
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
            console.log(`[log:${payload.event.kind}] ${payload.event.text}`);
        }
        else if (event.type === 'task:update') {
            const t = event.data;
            console.log(`[task:${t.id}] status=${t.status} branch=${t.taskBranch || '-'} session=${t.codexSessionId || '-'}`);
        }
    });

    const createRes = await app.request('/api/tasks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            kind: 'code-change',
            title: 'update greeting',
            sourceRef: 'main',
            mode: 'direct',
            instruction: '把 src/hello.ts 中的 greeting 文本改为 "你好，枝镜"，并在顶部添加一行简短中文注释。'
        })
    });
    const created = await createRes.json();
    console.log('[created]', created.id, created.status);

    await taskRunner.waitForIdle();

    const finalRes = await app.request(`/api/tasks/${created.id}`);
    const finalTask = await finalRes.json();
    console.log('\n=== 最终任务结果 ===');
    console.log(JSON.stringify(finalTask, null, 2));

    if (finalTask.taskBranch) {
        console.log('\n=== 任务分支最近提交 ===');
        console.log(runGit('log', '-n', '2', '--stat', finalTask.taskBranch));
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
