import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApp } from '../app.js';
import { repoHash } from '../git/tree.js';
import { InstancePool, validateTaskWorktreeDirectory } from '../runner/pool.js';
import { createTaskWorktree } from '../agent/taskWorkspace.js';
import type { TaskRunner } from '../agent/taskRunner.js';
import type { AgentTask, AnnotationResult } from '../types.js';
import {
    MCP_SERVER_NOT_RUNNING_ERROR,
    generateMcpToken,
    readLiveRuntimeInfo,
    removeRuntimeInfo,
    runtimeFilePath,
    verifyMcpToken,
    writeRuntimeInfo
} from './runtime.js';
import { MCP_TOOL_DESCRIPTIONS, createBranchLensMcpServer } from './server.js';

const TEST_TIMEOUT_MS = 30000;
const activePools = new Set<InstancePool>();
const activeRunners = new Set<TaskRunner>();

afterEach(async () => {
    for (const pool of [...activePools]) {
        await pool.stopAll().catch(() => {});
        activePools.delete(pool);
    }
    for (const runner of [...activeRunners]) {
        await runner.cancelAll().catch(() => {});
        activeRunners.delete(runner);
    }
});

function gitSync(cwd: string, args: string[]): string {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function makeSolidPng(width: number, height: number, rgba: [number, number, number, number]): Buffer {
    const png = new PNG({ width, height });
    for (let i = 0; i < width * height; i++) {
        png.data[i * 4] = rgba[0];
        png.data[i * 4 + 1] = rgba[1];
        png.data[i * 4 + 2] = rgba[2];
        png.data[i * 4 + 3] = rgba[3];
    }
    return PNG.sync.write(png);
}

async function setupMcpFixture() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-mcp-'));
    const previousHome = process.env.BRANCH_LENS_HOME;
    const tempHome = path.join(root, 'home');
    process.env.BRANCH_LENS_HOME = tempHome;

    const repoDir = path.join(root, 'repo');
    await mkdir(path.join(repoDir, 'src'), { recursive: true });
    gitSync(repoDir, ['init', '-b', 'main']);
    gitSync(repoDir, ['config', 'user.email', 'mcp@example.com']);
    gitSync(repoDir, ['config', 'user.name', 'MCP Test']);

    // 极简本地预览脚本：无需安装外部依赖即可快速启动 127.0.0.1 HTTP 预览服务
    await writeFile(
        path.join(repoDir, 'preview-server.mjs'),
        `import http from 'node:http';
import { readFileSync } from 'node:fs';
const port = Number(process.env.PORT || 4410);
const server = http.createServer((_req, res) => {
  const txt = readFileSync(new URL('./src/App.tsx', import.meta.url), 'utf8');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<html><body>' + txt + '</body></html>');
});
server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
`
    );
    await writeFile(
        path.join(repoDir, 'package.json'),
        JSON.stringify({ name: 'mcp-demo', scripts: { dev: 'node preview-server.mjs' } }, null, 2)
    );
    await writeFile(path.join(repoDir, 'src', 'App.tsx'), 'export const App = () => <h1>基础版</h1>;\n');
    gitSync(repoDir, ['add', '.']);
    gitSync(repoDir, ['commit', '-m', '初始提交']);

    const realRepo = await realpath(repoDir);
    const hash = repoHash(realRepo);

    const cleanup = async () => {
        if (previousHome === undefined) {
            delete process.env.BRANCH_LENS_HOME;
        }
        else {
            process.env.BRANCH_LENS_HOME = previousHome;
        }
        await rm(root, { recursive: true, force: true });
    };

    return { root, tempHome, repoDir: realRepo, hash, cleanup };
}

function makeAppFetch(app: { request: (input: string, init?: RequestInit) => Response | Promise<Response> }) {
    return async (url: string, init?: RequestInit): Promise<Response> => {
        const parsed = new URL(url);
        const pathWithQuery = `${parsed.pathname}${parsed.search}`;
        return app.request(pathWithQuery, init);
    };
}

async function connectInMemoryMcp(options: Parameters<typeof createBranchLensMcpServer>[0]) {
    const server = createBranchLensMcpServer(options);
    const client = new Client({ name: 'branch-lens-test-client', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
        server.connect(serverTransport),
        client.connect(clientTransport)
    ]);
    const close = async () => {
        await Promise.all([client.close().catch(() => {}), server.close().catch(() => {})]);
    };
    return { server, client, close };
}

test('MCP runtime.json 权限 0600、PID 存活校验、优雅退出清理与常量时间 token 校验', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupMcpFixture();
    try {
        // 1. 常量时间 token 校验（相同/不同长度/空值）
        const token = generateMcpToken();
        assert.equal(token.length, 64);
        assert.equal(verifyMcpToken(token, token), true);
        assert.equal(verifyMcpToken(token, `${token.slice(0, 63)}0`), false);
        assert.equal(verifyMcpToken(token, 'short'), false);
        assert.equal(verifyMcpToken(token, ''), false);
        assert.equal(verifyMcpToken(token, undefined), false);

        // 2. runtime.json 写入权限必须为 0600，当前 PID 存活可读
        const writtenPath = await writeRuntimeInfo({
            port: 4950,
            pid: process.pid,
            token,
            startedAt: new Date().toISOString()
        });
        assert.equal(writtenPath, runtimeFilePath());
        const fileStat = await stat(writtenPath);
        assert.equal(fileStat.mode & 0o777, 0o600, 'runtime.json 权限必须严格为 0600');

        const live = await readLiveRuntimeInfo();
        assert.ok(live);
        assert.equal(live!.port, 4950);
        assert.equal(live!.pid, process.pid);
        assert.equal(live!.token, token);

        // 3. PID 已退出时 readLiveRuntimeInfo 返回 null
        const dead = await readLiveRuntimeInfo({ checkPid: () => false });
        assert.equal(dead, null);

        // 4. removeRuntimeInfo 带不匹配 expectedPid 不误删，匹配 expectedPid 正常删除
        await removeRuntimeInfo(process.pid + 1);
        await access(writtenPath);
        await removeRuntimeInfo(process.pid);
        const afterRemove = await readLiveRuntimeInfo();
        assert.equal(afterRemove, null);
    }
    finally {
        await fx.cleanup();
    }
});

test('MCP InMemoryTransport 集成：工具列表与 B7 文案、get_task 返回图片 content、get_annotation、主服务未启动报错', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupMcpFixture();
    try {
        const token = generateMcpToken();
        const { app, store, taskStore, pool, taskRunner } = createApp({
            serverPort: 4950,
            mcpToken: token
        });
        activePools.add(pool);
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        // 写入一个带上下文文件与 PNG 截图的任务
        const now = new Date().toISOString();
        const taskDir = taskStore.taskDir(fx.hash, 'mcp01');
        await mkdir(taskDir, { recursive: true });
        const beforePng = makeSolidPng(32, 32, [20, 120, 240, 255]);
        const regionPng = makeSolidPng(16, 16, [240, 60, 60, 255]);
        const beforePath = path.join(taskDir, 'before.png');
        const regionPath = path.join(taskDir, 'region-1.png');
        await writeFile(beforePath, beforePng);
        await writeFile(regionPath, regionPng);
        await writeFile(path.join(taskDir, 'context.md'), '# BranchLens 任务 #mcp01：调整主按钮\n\n请加宽按钮并优化对比度。\n');

        const createdTask: AgentTask = {
            id: 'mcp01',
            repoHash: fx.hash,
            kind: 'visual-fix',
            title: '调整主按钮',
            instruction: '请加宽按钮并优化对比度',
            sourceRef: 'main',
            taskBranch: '',
            worktreePath: null,
            context: {
                route: '/',
                viewport: { width: 1280, height: 800 },
                screenshots: [beforePath, regionPath]
            },
            mode: 'plan-first',
            agent: 'codex',
            status: 'awaiting',
            createdAt: now,
            updatedAt: now
        };
        await taskStore.create(createdTask);

        // 写入一条批注缓存供 get_annotation 验证
        const cacheKey = 'abcdef0123456789';
        const cacheDir = path.join(fx.tempHome, 'cache', fx.hash, cacheKey);
        await mkdir(cacheDir, { recursive: true });
        const sampleAnn: AnnotationResult = {
            cacheKey,
            cached: false,
            aiPowered: true,
            baseRef: 'main',
            baseSha: '1111111',
            targetRef: 'feat/hero',
            targetSha: '2222222',
            route: '/',
            viewport: { width: 1280, height: 800 },
            imageSize: { width: 1280, height: 800 },
            baseImageUrl: `/api/assets/cache/${fx.hash}/${cacheKey}/base.png`,
            targetImageUrl: `/api/assets/cache/${fx.hash}/${cacheKey}/target.png`,
            diffImageUrl: `/api/assets/cache/${fx.hash}/${cacheKey}/diff.png`,
            annotatedImageUrl: `/api/assets/cache/${fx.hash}/${cacheKey}/annotated.png`,
            totalDiffRatio: 0.03,
            summary: '顶部导航按钮宽度变化',
            highlights: ['按钮宽度增加'],
            regions: [],
            changedFiles: [],
            createdAt: now
        };
        await writeFile(path.join(cacheDir, 'result.json'), JSON.stringify(sampleAnn, null, 2));

        // 1. 主服务未启动（无 runtime.json）：工具应返回中文错误「请先启动 BranchLens」
        const { client: offlineClient, close: closeOffline } = await connectInMemoryMcp({
            fetchFn: makeAppFetch(app)
        });
        try {
            const listed = await offlineClient.listTools();
            const names = listed.tools.map(t => t.name).sort();
            assert.deepEqual(names, [
                'capture_preview',
                'compare_visual',
                'complete_task',
                'get_annotation',
                'get_task',
                'list_tasks',
                'report_progress'
            ]);
            // 验证工具描述严格对齐 B7 文案
            for (const tool of listed.tools) {
                assert.equal(
                    tool.description,
                    MCP_TOOL_DESCRIPTIONS[tool.name as keyof typeof MCP_TOOL_DESCRIPTIONS],
                    `工具 ${tool.name} 的 description 必须与 B7 保持完全一致`
                );
            }

            const offlineRes = await offlineClient.callTool({ name: 'list_tasks', arguments: {} });
            assert.equal(offlineRes.isError, true);
            const offlineText = (offlineRes.content as Array<{ type: string; text?: string }>)[0]?.text || '';
            assert.match(offlineText, new RegExp(MCP_SERVER_NOT_RUNNING_ERROR));
        }
        finally {
            await closeOffline();
        }

        // 2. 写入有效的 runtime.json → list_tasks / get_task（含图片）/ get_annotation 全部工作
        await writeRuntimeInfo({
            port: 4950,
            pid: process.pid,
            token,
            startedAt: now
        });

        const { client, close } = await connectInMemoryMcp({
            fetchFn: makeAppFetch(app)
        });
        try {
            const listRes = await client.callTool({ name: 'list_tasks', arguments: { status: 'awaiting' } });
            assert.ok(!listRes.isError);
            const listedTasks = JSON.parse(
                (listRes.content as Array<{ type: string; text?: string }>)[0].text!
            ) as AgentTask[];
            assert.equal(listedTasks.length, 1);
            assert.equal(listedTasks[0].id, 'mcp01');

            const getRes = await client.callTool({ name: 'get_task', arguments: { taskId: 'mcp01' } });
            assert.ok(!getRes.isError);
            const parts = getRes.content as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
            const textPart = parts.find(p => p.type === 'text');
            const imageParts = parts.filter(p => p.type === 'image');
            assert.ok(textPart?.text?.includes('请加宽按钮并优化对比度'));
            assert.equal(imageParts.length, 2, 'get_task 必须以 MCP image content 返回任务截图');
            assert.equal(imageParts[0].mimeType, 'image/png');
            const returnedBuffers = imageParts.map(p => Buffer.from(p.data!, 'base64').toString('hex'));
            assert.ok(returnedBuffers.includes(beforePng.toString('hex')));
            assert.ok(returnedBuffers.includes(regionPng.toString('hex')));

            const annRes = await client.callTool({ name: 'get_annotation', arguments: { cacheKey } });
            assert.ok(!annRes.isError);
            const annJson = JSON.parse(
                (annRes.content as Array<{ type: string; text?: string }>)[0].text!
            ) as AnnotationResult;
            assert.equal(annJson.cacheKey, cacheKey);
            assert.equal(annJson.summary, '顶部导航按钮宽度变化');
        }
        finally {
            await close();
        }
    }
    finally {
        await fx.cleanup();
    }
});

test('MCP 安全边界：token 错误返回 401、带 Origin 头请求返回 403、普通 /api/* 不受影响', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupMcpFixture();
    try {
        const validToken = generateMcpToken();
        const { app, store, pool, taskRunner } = createApp({
            serverPort: 4950,
            mcpToken: validToken
        });
        activePools.add(pool);
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        // 1. 普通浏览器接口无需 token 正常返回 200
        const healthRes = await app.request('/api/health');
        assert.equal(healthRes.status, 200);
        const normalTasksRes = await app.request('/api/tasks');
        assert.equal(normalTasksRes.status, 200);

        // 2. /api/mcp/* 缺少 token → 401
        const noTokenRes = await app.request('/api/mcp/tasks');
        assert.equal(noTokenRes.status, 401);

        // 3. /api/mcp/* 错误 token（包括长度不一致）→ 401
        const wrongTokenRes = await app.request('/api/mcp/tasks', {
            headers: { 'x-branch-lens-token': 'invalid-short-token' }
        });
        assert.equal(wrongTokenRes.status, 401);

        // 4. 通过 MCP Client 携带错误 token 调用工具 → isError=true 且报鉴权失败
        await writeRuntimeInfo({
            port: 4950,
            pid: process.pid,
            token: '0'.repeat(64),
            startedAt: new Date().toISOString()
        });
        const { client: badClient, close: closeBad } = await connectInMemoryMcp({
            fetchFn: makeAppFetch(app)
        });
        try {
            const badRes = await badClient.callTool({ name: 'list_tasks', arguments: {} });
            assert.equal(badRes.isError, true);
            const msg = (badRes.content as Array<{ type: string; text?: string }>)[0]?.text || '';
            assert.match(msg, /鉴权失败/);
        }
        finally {
            await closeBad();
        }

        // 5. 即使携带正确 token，只要带 Origin 头（浏览器跨域/同源来源）一律返回 403
        const originEvil = await app.request('/api/mcp/tasks', {
            headers: {
                'x-branch-lens-token': validToken,
                origin: 'https://evil.example.com'
            }
        });
        assert.equal(originEvil.status, 403);
        assert.match((await originEvil.json() as { error: string }).error, /Origin/);

        const originLocal = await app.request('/api/mcp/tasks', {
            headers: {
                'x-branch-lens-token': validToken,
                origin: 'http://127.0.0.1:4950'
            }
        });
        assert.equal(originLocal.status, 403);

        // 6. 正确 token 且无 Origin 头 → 200
        const okRes = await app.request('/api/mcp/tasks', {
            headers: { 'x-branch-lens-token': validToken }
        });
        assert.equal(okRes.status, 200);
    }
    finally {
        await fx.cleanup();
    }
});

test('pool.startFromDirectory 路径穿越防护（含软链接逃逸）与 MCP capture_preview / compare_visual / report_progress / complete_task 全链路', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupMcpFixture();
    try {
        const token = generateMcpToken();
        const basePng = makeSolidPng(80, 80, [240, 240, 240, 255]);
        const targetPng = makeSolidPng(80, 80, [240, 240, 240, 255]);
        // 在 targetPng 中央画 20×20 高对比色块，使 compare_visual 检出真实视觉差异区域
        const parsedTarget = PNG.sync.read(targetPng);
        for (let y = 20; y < 40; y++) {
            for (let x = 20; x < 40; x++) {
                const idx = (y * 80 + x) * 4;
                parsedTarget.data[idx] = 20;
                parsedTarget.data[idx + 1] = 100;
                parsedTarget.data[idx + 2] = 230;
                parsedTarget.data[idx + 3] = 255;
            }
        }
        const targetPngWithChange = PNG.sync.write(parsedTarget);

        const capturedUrls: string[] = [];
        const { app, store, pool, taskStore, taskRunner, bus } = createApp({
            serverPort: 4950,
            mcpToken: token,
            mcpCapturePageFn: async (url) => {
                capturedUrls.push(url);
                // 第一个预览返回基础图，任务工作区预览返回含改动图
                const isFirst = capturedUrls.length % 2 === 1;
                return {
                    png: isFirst ? basePng : targetPngWithChange,
                    dom: []
                };
            }
        });
        activePools.add(pool);
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);
        await store.update({
            repoConfig: { devCommand: 'node preview-server.mjs' }
        });

        // 准备真实的任务 worktree：<HOME>/projects/<hash>/task-worktrees/run01
        const wt = await createTaskWorktree(fx.repoDir, 'run01', 'main');
        await writeFile(path.join(wt.worktreePath, 'src', 'App.tsx'), 'export const App = () => <h1>未提交实时预览</h1>;\n');

        // 1. startFromDirectory 路径穿越与越权测试（必须全部拒绝）
        const outsideDir = path.join(fx.root, 'outside');
        await mkdir(outsideDir, { recursive: true });
        const symlinkPath = path.join(fx.tempHome, 'projects', fx.hash, 'task-worktrees', 'evil-link');
        await symlink(outsideDir, symlinkPath);
        const nestedSubdir = path.join(wt.worktreePath, 'src');
        const otherHashDir = path.join(fx.tempHome, 'projects', 'deadbeef0000', 'task-worktrees', 'other1');
        await mkdir(otherHashDir, { recursive: true });

        await assert.rejects(
            () => pool.startFromDirectory(path.join(wt.worktreePath, '..', '..', '..', '..'), 'escape'),
            /受信任的 task-worktrees/
        );
        await assert.rejects(
            () => pool.startFromDirectory(outsideDir, 'outside'),
            /受信任的 task-worktrees/
        );
        await assert.rejects(
            () => pool.startFromDirectory(symlinkPath, 'symlink-escape'),
            /受信任的 task-worktrees/
        );
        await assert.rejects(
            () => pool.startFromDirectory(nestedSubdir, 'nested'),
            /受信任的 task-worktrees/
        );
        await assert.rejects(
            () => validateTaskWorktreeDirectory(otherHashDir, fx.hash),
            /不属于当前仓库/
        );

        // 2. 创建一条 awaiting 任务和一条 running 任务
        const now = new Date().toISOString();
        await taskStore.create({
            id: 'wait01',
            repoHash: fx.hash,
            kind: 'code-change',
            title: '待确认任务',
            instruction: '待确认',
            sourceRef: 'main',
            taskBranch: '',
            worktreePath: null,
            context: {},
            mode: 'plan-first',
            agent: 'codex',
            status: 'awaiting',
            createdAt: now,
            updatedAt: now
        });
        await taskStore.create({
            id: 'run01',
            repoHash: fx.hash,
            kind: 'code-change',
            title: '运行中 MCP 任务',
            instruction: '修改首页标题',
            sourceRef: 'main',
            taskBranch: '',
            worktreePath: wt.worktreePath,
            context: { route: '/' },
            mode: 'direct',
            agent: 'codex',
            status: 'running',
            createdAt: now,
            updatedAt: now
        });

        await writeRuntimeInfo({
            port: 4950,
            pid: process.pid,
            token,
            startedAt: now
        });

        const busEvents: Array<{ type: string; data: unknown }> = [];
        const unsubscribe = bus.subscribe(ev => busEvents.push(ev));

        const { client, close } = await connectInMemoryMcp({
            fetchFn: makeAppFetch(app)
        });
        try {
            // 3. capture_preview(taskId='run01') 通过 pool.startFromDirectory 启动真实未提交 worktree 预览并返回截图
            const capRes = await client.callTool({
                name: 'capture_preview',
                arguments: { taskId: 'run01', route: '/' }
            });
            assert.ok(!capRes.isError, JSON.stringify(capRes.content));
            const capParts = capRes.content as Array<{ type: string; data?: string; mimeType?: string }>;
            const capImg = capParts.find(p => p.type === 'image');
            assert.ok(capImg && capImg.mimeType === 'image/png' && capImg.data);
            assert.ok(pool.instances.has(`dir:${fx.hash}:run01`), 'pool 应为任务 worktree 启动预览实例');

            // 4. compare_visual(baseRef='main', taskId='run01') 返回差异区域列表与差异图
            capturedUrls.length = 0;
            const cmpRes = await client.callTool({
                name: 'compare_visual',
                arguments: { baseRef: 'main', taskId: 'run01', route: '/' }
            });
            assert.ok(!cmpRes.isError, JSON.stringify(cmpRes.content));
            const cmpParts = cmpRes.content as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
            const cmpMeta = JSON.parse(cmpParts.find(p => p.type === 'text')!.text!) as {
                totalDiffRatio: number;
                regions: unknown[];
            };
            assert.ok(cmpMeta.totalDiffRatio > 0);
            assert.ok(cmpMeta.regions.length >= 1);
            assert.equal(cmpParts.filter(p => p.type === 'image').length, 2);

            // 5. report_progress / complete_task 拒绝非 running 状态任务
            const badProg = await client.callTool({
                name: 'report_progress',
                arguments: { taskId: 'wait01', text: '不合法汇报' }
            });
            assert.equal(badProg.isError, true);
            assert.match((badProg.content as Array<{ text?: string }>)[0].text || '', /running/);

            const badComplete = await client.callTool({
                name: 'complete_task',
                arguments: { taskId: 'wait01', summary: '不合法完成' }
            });
            assert.equal(badComplete.isError, true);
            assert.match((badComplete.content as Array<{ text?: string }>)[0].text || '', /running/);

            // 6. report_progress 作用于 running 任务 → 分配单调 seq 并广播 task:log
            const progRes = await client.callTool({
                name: 'report_progress',
                arguments: { taskId: 'run01', text: '已调整首页标题文案，准备验证' }
            });
            assert.ok(!progRes.isError);
            const progData = JSON.parse(
                (progRes.content as Array<{ text?: string }>)[0].text!
            ) as { ok: boolean; event: { seq: number; text: string } };
            assert.equal(progData.ok, true);
            assert.equal(progData.event.seq, 1);
            assert.ok(busEvents.some(e => e.type === 'task:log'));

            // 7. complete_task 作用于 running 任务 → 写入 seq=2 事件、走状态迁移表并提交任务分支
            const doneRes = await client.callTool({
                name: 'complete_task',
                arguments: {
                    taskId: 'run01',
                    summary: '已更新首页标题组件',
                    needsHuman: '请确认是否保留原字体字重'
                }
            });
            assert.ok(!doneRes.isError, JSON.stringify(doneRes.content));
            const doneTask = JSON.parse(
                (doneRes.content as Array<{ text?: string }>)[0].text!
            ) as AgentTask;
            assert.equal(doneTask.status, 'done');
            assert.equal(doneTask.resultSummary, '已更新首页标题组件');
            assert.equal(doneTask.needsHuman, '请确认是否保留原字体字重');
            assert.ok(doneTask.taskBranch.startsWith('bl/task-run01-'));
            const statuses = (doneTask.timeline || []).map(t => t.status);
            assert.ok(statuses.includes('committing') && statuses.includes('verifying') && statuses.includes('done'));

            const events = await taskStore.readEvents(fx.hash, 'run01');
            assert.deepEqual(events.map(e => e.seq), [1, 2]);
        }
        finally {
            unsubscribe();
            await close();
        }
    }
    finally {
        await fx.cleanup();
    }
});
