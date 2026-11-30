import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { parse as parseToml } from 'smol-toml';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { readCodexTraffic } from '../../test/fixtures/codexTraffic.js';
import { createApp } from '../app.js';
import { repoHash } from '../git/tree.js';
import { InstancePool, findFreePort, validateTaskWorktreeDirectory } from '../runner/pool.js';
import { createProxy } from '../runner/proxy.js';
import { CodexAdapter } from '../agent/adapters/codex.js';
import { createTaskWorktree, removeTaskWorktree } from '../agent/taskWorkspace.js';
import type { TaskRunner } from '../agent/taskRunner.js';
import type { BusEvent } from '../events/bus.js';
import type { AgentTask, AnnotationResult, BranchAnalysis, BranchChangeReport, RepoTreeResponse, StoredAgentChronicle } from '../types.js';
import {
    BRANCH_LENS_MCP_TOOL_NAMES,
    CODEX_MCP_PROMPT_ADDON,
    buildCodexMcpConfigArgs,
    resolveMcpSpawnEntry
} from './codexArgs.js';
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
import { getStoredAgentChronicle } from '../store/chronicleStore.js';
import { APP_VERSION } from '../version.js';

const TEST_TIMEOUT_MS = 30000;
const FAKE_CODEX_SCRIPT = path.resolve(process.cwd(), 'test/fixtures/fake-codex.mjs');
const FAKE_ENV_KEYS = [
    'FAKE_CODEX_VERSION',
    'FAKE_CODEX_LOG_FILE',
    'FAKE_CODEX_CONCURRENCY_LOG',
    'FAKE_CODEX_JSONL_FILE',
    'FAKE_CODEX_LINE_DELAY_MS',
    'FAKE_CODEX_WAIT_FILE',
    'FAKE_CODEX_HOLD_MS',
    'FAKE_CODEX_EDIT_FILE',
    'FAKE_CODEX_EDIT_CONTENT',
    'FAKE_CODEX_RESULT_JSON',
    'FAKE_CODEX_EXIT_CODE',
    'FAKE_CODEX_IGNORE_SIGINT',
    'FAKE_CODEX_PID_FILE',
    'FAKE_CODEX_SCRIPT_FILE'
] as const;

const activePools = new Set<InstancePool>();
const activeRunners = new Set<TaskRunner>();
const trackedPids = new Set<number>();

function isPidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        return (err as NodeJS.ErrnoException).code !== 'ESRCH';
    }
}

async function isPortOpen(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = net.connect(port, '127.0.0.1');
        socket.once('connect', () => {
            socket.destroy();
            resolve(true);
        });
        socket.once('error', () => {
            socket.destroy();
            resolve(false);
        });
        socket.setTimeout(400, () => {
            socket.destroy();
            resolve(false);
        });
    });
}

async function pathExists(p: string): Promise<boolean> {
    try {
        await access(p);
        return true;
    }
    catch {
        return false;
    }
}

afterEach(async () => {
    for (const pool of [...activePools]) {
        await pool.stopAll().catch(() => {});
        activePools.delete(pool);
    }
    for (const runner of [...activeRunners]) {
        await runner.cancelAll().catch(() => {});
        activeRunners.delete(runner);
    }
    for (const pid of [...trackedPids]) {
        if (pid > 0 && isPidAlive(pid)) {
            try {
                process.kill(-pid, 'SIGKILL');
            }
            catch {
                try {
                    process.kill(pid, 'SIGKILL');
                }
                catch {
                }
            }
        }
        trackedPids.delete(pid);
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

async function setupMcpFixture(opts: { withFakeCodex?: boolean } = {}) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-mcp-'));
    const previousHome = process.env.BRANCH_LENS_HOME;
    const previousPath = process.env.PATH || '';
    const savedFakeEnv: Record<string, string | undefined> = {};
    for (const k of FAKE_ENV_KEYS) {
        savedFakeEnv[k] = process.env[k];
        delete process.env[k];
    }
    const tempHome = path.join(root, 'home');
    process.env.BRANCH_LENS_HOME = tempHome;

    if (opts.withFakeCodex) {
        const fakeBinDir = path.join(root, 'bin');
        await mkdir(fakeBinDir, { recursive: true });
        const fakeCodexBin = path.join(fakeBinDir, 'codex');
        await writeFile(
            fakeCodexBin,
            `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_CODEX_SCRIPT)} "$@"\n`
        );
        await chmod(fakeCodexBin, 0o755);
        process.env.PATH = `${fakeBinDir}${path.delimiter}${previousPath}`;
    }

    const repoDir = path.join(root, 'repo');
    await mkdir(path.join(repoDir, 'src'), { recursive: true });
    gitSync(repoDir, ['init', '-b', 'main']);
    gitSync(repoDir, ['config', 'user.email', 'mcp@example.com']);
    gitSync(repoDir, ['config', 'user.name', 'MCP Test']);

    // 极简本地预览脚本：无需安装外部依赖即可快速启动 127.0.0.1 HTTP 预览服务，并暴露 /__pid 便于精确校验进程退出
    await writeFile(
        path.join(repoDir, 'preview-server.mjs'),
        `import http from 'node:http';
import { readFileSync } from 'node:fs';
const port = Number(process.env.PORT || 4410);
const server = http.createServer((req, res) => {
  if (req.url === '/__pid') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' });
    res.end(String(process.pid));
    return;
  }
  const txt = readFileSync(new URL('./src/App.tsx', import.meta.url), 'utf8');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
  res.end('<html><body>' + txt + '</body></html>');
});
server.on('error', (err) => {
  console.error(err.code || err.message);
  process.exit(1);
});
server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => {
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  server.close(() => process.exit(0));
});
`
    );
    await writeFile(
        path.join(repoDir, 'package.json'),
        JSON.stringify({ name: 'mcp-demo', scripts: { dev: 'node preview-server.mjs', typecheck: 'node -e "process.exit(0)"' } }, null, 2)
    );
    await writeFile(path.join(repoDir, 'src', 'App.tsx'), 'export const App = () => <h1>基础版</h1>;\n');
    gitSync(repoDir, ['add', '.']);
    gitSync(repoDir, ['commit', '-m', '初始提交']);

    const realRepo = await realpath(repoDir);
    const hash = repoHash(realRepo);

    const cleanup = async () => {
        process.env.PATH = previousPath;
        if (previousHome === undefined) {
            delete process.env.BRANCH_LENS_HOME;
        }
        else {
            process.env.BRANCH_LENS_HOME = previousHome;
        }
        for (const k of FAKE_ENV_KEYS) {
            if (savedFakeEnv[k] === undefined) {
                delete process.env[k];
            }
            else {
                process.env[k] = savedFakeEnv[k];
            }
        }
        await rm(root, { recursive: true, force: true });
    };

    return { root, tempHome, repoDir: realRepo, hash, cleanup };
}


test('MCP submit_project_chronicle 校验正文、令牌与仓库，转发确认与已落盘通知', async t => {
    const fx = await setupMcpFixture();
    t.after(fx.cleanup);
    const port = 4950;
    const { app, store, bus, mcpToken, taskRunner } = createApp({ serverPort: port });
    await taskRunner.ensureRecovered();
    await store.select(fx.repoDir);
    const route = '/api/mcp/chronicle';
    const events: BusEvent[] = [];
    t.after(bus.subscribe(event => events.push(event)));
    const headers = { 'x-branch-lens-token': mcpToken };
    const post = (payload: unknown, requestHeaders: Record<string, string> = headers) =>
        app.request(route, { method: 'POST', headers: requestHeaders, body: JSON.stringify(payload) });
    assert.equal((await post({ overview: '会被拦截' }, {})).status, 401);
    assert.equal((await post({ overview: '会被拦截' }, { ...headers, origin: 'http://localhost' })).status, 403);
    assert.equal((await post({ markdown: ' ' })).status, 400);

    const requests: string[] = [];
    const { client, close } = await connectInMemoryMcp({
        fetchFn: (url, init) => {
            requests.push(new URL(url).pathname);
            return Promise.resolve(app.request(url, init));
        },
        getRuntime: async () => ({ port, token: mcpToken, pid: process.pid, startedAt: '测试' })
    });
    t.after(close);
    const name = 'submit_project_chronicle';
    const empty = await client.callTool({ name, arguments: {} });
    assert.equal(empty.isError, true);
    assert.match((empty.content as { text: string }[])[0].text, /请提供非空的历程/);
    assert.equal((await client.callTool({ name, arguments: { phases: [{}] } })).isError, true);
    assert.deepEqual(requests, []);

    const result = await client.callTool({ name, arguments: {
        agentName: '交付助手', markdown: '## 概述\n完成首版。\n\n## 交付阶段\n- main：更新入口'
    } });
    assert.ok(!result.isError);
    assert.deepEqual(requests, [route]);
    const confirmation = JSON.parse((result.content as { text: string }[])[0].text);
    const stored = await getStoredAgentChronicle(fx.repoDir);
    assert.deepEqual(confirmation, {
        id: stored?.id, headSha: gitSync(fx.repoDir, ['rev-parse', 'HEAD']), phasesCount: 1, entriesCount: 1, source: 'mcp'
    });
    assert.ok(stored);
    assert.equal((await post({ repoHash: '另一个仓库', storedChronicleId: stored.id })).status, 409);
    assert.equal((await post({ repoHash: stored.repoHash, storedChronicleId: '旧版本' })).status, 409);
    const notified = await post({ repoHash: stored.repoHash, storedChronicleId: stored.id });
    assert.equal(notified.status, 200);
    const body = await notified.json() as { chronicle: StoredAgentChronicle };
    assert.equal(body.chronicle.id, stored.id);
    assert.deepEqual(events.map(event => event.type), ['chronicle:update', 'chronicle:update']);
    assert.equal((events[0].data as { repoHash: string }).repoHash, stored.repoHash);
    assert.equal(gitSync(fx.repoDir, ['status', '--porcelain']), '');
});

test('MCP submit_branch_report 经内存传输校验令牌和 Origin，持久化并广播解读和分支树', async t => {
    const fx = await setupMcpFixture();
    t.after(fx.cleanup);
    const token = generateMcpToken(), port = 4950;
    const { app, store, bus, taskRunner } = createApp({ serverPort: port, mcpToken: token });
    await taskRunner.ensureRecovered();
    await store.select(fx.repoDir);
    await store.update({ ai: { provider: 'none' } });
    const events: BusEvent[] = [];
    t.after(bus.subscribe(event => events.push(event)));
    const input = { ref: 'main', agentName: '交付助手', markdown: '# 搜索入口更新\n\n## 验收\n- 复核关键词\n' };
    const post = (headers: Record<string, string>) => app.request('/api/mcp/branch-reports', {
        method: 'POST', headers, body: JSON.stringify(input)
    });
    assert.equal((await post({})).status, 401);
    assert.equal((await post({ 'x-branch-lens-token': 'wrong' })).status, 401);
    assert.equal((await post({ 'x-branch-lens-token': token, origin: 'http://localhost' })).status, 403);
    assert.equal(events.length, 0);
    const { client, close } = await connectInMemoryMcp({
        fetchFn: makeAppFetch(app), getRuntime: async () => ({ port, token, pid: process.pid, startedAt: '测试' })
    });
    t.after(close);
    assert.equal((await client.callTool({ name: 'submit_branch_report', arguments: { ...input, ref: '../main' } })).isError, true);
    for (const field of ['headSha', 'baseSha']) {
        const invalid = 'INVALID_SHA_$$$';
        for (const args of [{ ...input, [field]: invalid }, { ...input, markdown: `---\n${field}: ${invalid}\n---\n${input.markdown}` }]) {
            const failed = await client.callTool({ name: 'submit_branch_report', arguments: args });
            assert.equal(failed.isError, true);
            assert.match((failed.content as { text: string }[])[0].text, new RegExp(field + '.*十六进制'));
        }
    }
    assert.equal(events.length, 0);
    const result = await client.callTool({ name: 'submit_branch_report', arguments: input });
    assert.ok(!result.isError);
    const { report } = JSON.parse((result.content as { text: string }[])[0].text) as { report: BranchChangeReport };
    assert.deepEqual([report.source, report.agentName, report.headSha], ['mcp', input.agentName, gitSync(fx.repoDir, ['rev-parse', 'HEAD'])]);
    assert.deepEqual(report.attentionPoints, ['复核关键词']);
    const reportEvents = events.filter(e => e.type !== 'chronicle:update');
    assert.deepEqual(reportEvents.map(e => e.type), ['analysis:update', 'repo:update']);
    const { ref, status, analysis } = reportEvents[0].data as { ref: string; status: string; analysis: BranchAnalysis };
    assert.deepEqual([ref, status], [input.ref, 'ok']);
    assert.deepEqual([analysis.sourceKind, analysis.reportMarkdown, analysis.reportStale], ['external-agent', input.markdown, false]);
    assert.equal((reportEvents[1].data as RepoTreeResponse).branches.find(b => b.ref === input.ref)?.agentReport?.agentName, input.agentName);
    assert.equal(gitSync(fx.repoDir, ['status', '--porcelain']), '');
});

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

test('MCP 握手默认使用应用版本并保留显式版本覆盖', async t => {
    const defaults = await connectInMemoryMcp({});
    t.after(defaults.close);
    const overridden = await connectInMemoryMcp({ version: '1.2.3' });
    t.after(overridden.close);
    assert.equal(defaults.client.getServerVersion()?.version, APP_VERSION);
    assert.equal(overridden.client.getServerVersion()?.version, '1.2.3');
});

test('MCP runtime.json 权限 0600、PID 存活校验、优雅退出清理与常量时间 token 校验', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupMcpFixture();
    try {
        // 1. 常量时间 token 校验（相同/不同长度/空值）
        const token = generateMcpToken();
        assert.equal(token.length, 64);
        assert.equal(verifyMcpToken(token, token), true);
        const flippedLastChar = token.endsWith('0') ? '1' : '0';
        assert.equal(verifyMcpToken(token, `${token.slice(0, 63)}${flippedLastChar}`), false);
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
                'report_progress',
                'submit_branch_report',
                'submit_project_chronicle'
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
        const emptyOrigin = await app.request('/api/mcp/tasks', {
            headers: { 'x-branch-lens-token': validToken, origin: '' }
        });
        assert.equal(emptyOrigin.status, 403);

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

            // 7. complete_task 作用于 running 任务 → 仅记录 completionIntent 与 seq=2 事件，不立即提交，保持 running 状态
            const doneRes = await client.callTool({
                name: 'complete_task',
                arguments: {
                    taskId: 'run01',
                    summary: '已更新首页标题组件',
                    needsHuman: '请确认是否保留原字体字重'
                }
            });
            assert.ok(!doneRes.isError, JSON.stringify(doneRes.content));
            const intentTask = JSON.parse(
                (doneRes.content as Array<{ text?: string }>)[0].text!
            ) as AgentTask;
            assert.equal(intentTask.status, 'running', 'complete_task 绝不应在进程运行期提前迁移状态或提交');
            assert.equal(intentTask.completionIntent?.summary, '已更新首页标题组件');
            assert.equal(intentTask.completionIntent?.needsHuman, '请确认是否保留原字体字重');
            assert.ok(intentTask.completionIntent?.reportedAt);
            assert.equal(intentTask.taskBranch, '');
            assert.equal(await pathExists(wt.worktreePath), true);
            const branchesNow = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
            assert.deepEqual(branchesNow, ['main'], '调用 complete_task 时绝不应提前创建任务分支');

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

test('CodexAdapter 自动注入 MCP（含 runtime.json 监听门禁、9 工具逐项放行、TOML 转义往返、prompt 提示语与 enableMcp=false）', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupMcpFixture({ withFakeCodex: true });
    try {
        // 1. 单元测试 resolveMcpSpawnEntry：覆盖开发模式（tsx）与生产模式（dist/cli.js）
        const devEntry = resolveMcpSpawnEntry(
            `file://${path.resolve(process.cwd(), 'server/mcp/codexArgs.ts')}`,
            {}
        );
        assert.equal(devEntry.command, process.execPath);
        assert.equal(devEntry.args[0], '--import');
        assert.ok(devEntry.args[2]?.endsWith(path.join('server', 'cli.ts')));
        assert.equal(devEntry.args[3], 'mcp');

        const prodCliPath = path.resolve(process.cwd(), 'dist/cli.js');
        const prodEntry = resolveMcpSpawnEntry(`file://${prodCliPath}`, {});
        assert.equal(prodEntry.command, process.execPath);
        assert.deepEqual(prodEntry.args, [prodCliPath, 'mcp']);

        // 2. TOML 转义往返测试（smol-toml）：command / args / BRANCH_LENS_HOME 包含双引号与反斜杠时须精确还原，工具白名单不变
        const trickyCommand = 'C:\\Program Files\\Node "dev"\\node.exe';
        const trickyArgs = ['--import', 'C:\\tools\\tsx "quoted"\\index.mjs', 'C:\\repo\\branch "lens"\\server\\cli.ts', 'mcp'];
        const trickyHome = 'C:\\Users\\Alice "A"\\AppData\\.branch-lens\\home';
        const generatedArgs = buildCodexMcpConfigArgs({
            command: trickyCommand,
            args: trickyArgs,
            homeDir: trickyHome
        });
        const tomlLines: string[] = [];
        for (let i = 0; i < generatedArgs.length; i += 2) {
            assert.equal(generatedArgs[i], '-c');
            tomlLines.push(generatedArgs[i + 1]);
        }
        const parsedToml = parseToml(tomlLines.join('\n')) as {
            approval_policy?: unknown;
            default_tools_approval_mode?: unknown;
            mcp_servers: {
                'branch-lens': {
                    command: string;
                    args: string[];
                    env: { BRANCH_LENS_HOME: string };
                    tools: Record<string, { approval_mode: string }>;
                };
            };
        };
        assert.equal(parsedToml.approval_policy, undefined);
        assert.equal(parsedToml.default_tools_approval_mode, undefined);
        assert.equal(parsedToml.mcp_servers['branch-lens'].command, trickyCommand);
        assert.deepEqual(parsedToml.mcp_servers['branch-lens'].args, trickyArgs);
        assert.equal(parsedToml.mcp_servers['branch-lens'].env.BRANCH_LENS_HOME, trickyHome);
        assert.deepEqual(
            Object.keys(parsedToml.mcp_servers['branch-lens'].tools).sort(),
            [...BRANCH_LENS_MCP_TOOL_NAMES].sort()
        );
        for (const toolName of BRANCH_LENS_MCP_TOOL_NAMES) {
            assert.equal(parsedToml.mcp_servers['branch-lens'].tools[toolName]?.approval_mode, 'approve');
        }

        // 3. 通过 fake-codex 记录 6 次调用：
        //    [0] plan（runtime.json 存活且 pid===process.pid）
        //    [1] execute resume（同上）
        //    [2] follow-up resume（同上）
        //    [3] direct（agent.enableMcp=false）
        //    [4] direct（无 runtime.json，即使 enableMcp=true 也跳过注入并写 status 日志）
        //    [5] direct（runtime.json 存在但 pid !== process.pid，即使 enableMcp=true 也跳过注入并写 status 日志）
        const logFile = path.join(fx.root, 'codex-mcp-calls.jsonl');
        const scriptFile = path.join(fx.root, 'codex-steps.json');
        await writeFile(scriptFile, JSON.stringify([
            {
                threadId: 'thr_mcp_001',
                resultJson: {
                    summary: '方案：修改首页标题',
                    steps: [{ action: '修改标题', detail: '更新 App.tsx' }],
                    files: [{ path: 'src/App.tsx', change: 'modify' }],
                    risks: [],
                    questions: [],
                    confidence: 'high'
                }
            },
            {
                editFile: 'src/App.tsx',
                editContent: 'export const App = () => <h1>第一轮修改</h1>;\n',
                resultJson: { summary: '已完成第一轮修改', changedFiles: ['src/App.tsx'], deviations: [], checks: [], needsHuman: null, notes: null }
            },
            {
                editFile: 'src/App.tsx',
                editContent: 'export const App = () => <h1>追问后修改</h1>;\n',
                resultJson: { summary: '已完成追问修改', changedFiles: ['src/App.tsx'], deviations: [], checks: [], needsHuman: null, notes: null }
            },
            {
                editFile: 'src/App.tsx',
                editContent: 'export const App = () => <h1>关闭 MCP 后修改</h1>;\n',
                resultJson: { summary: '关闭 MCP 模式执行完成', changedFiles: ['src/App.tsx'], deviations: [], checks: [], needsHuman: null, notes: null }
            },
            {
                editFile: 'src/App.tsx',
                editContent: 'export const App = () => <h1>无 runtime.json 修改</h1>;\n',
                resultJson: { summary: '无 runtime.json 执行完成', changedFiles: ['src/App.tsx'], deviations: [], checks: [], needsHuman: null, notes: null }
            },
            {
                editFile: 'src/App.tsx',
                editContent: 'export const App = () => <h1>PID 不匹配修改</h1>;\n',
                resultJson: { summary: 'PID 不匹配执行完成', changedFiles: ['src/App.tsx'], deviations: [], checks: [], needsHuman: null, notes: null }
            }
        ]));
        process.env.FAKE_CODEX_LOG_FILE = logFile;
        process.env.FAKE_CODEX_SCRIPT_FILE = scriptFile;

        const token = generateMcpToken();
        await writeRuntimeInfo({
            port: 4950,
            pid: process.pid,
            token,
            startedAt: new Date().toISOString()
        });

        const { app, store, pool, taskStore, taskRunner } = createApp({
            serverPort: 4950,
            mcpToken: token,
            taskVerifyCheckOtherRoutes: false
        });
        activePools.add(pool);
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        // 确认默认 agent.enableMcp 为 true
        const defaultCfg = await (await app.request('/api/config')).json() as { agent?: { enableMcp?: boolean } };
        assert.equal(defaultCfg.agent?.enableMcp, true);

        // 发起 plan-first 任务 → approve → follow-up（覆盖 thread/start 与 thread/resume）
        const created = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'MCP Argv Test',
                instruction: '更新首页标题',
                sourceRef: 'main',
                mode: 'plan-first'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();

        const approveRes = await app.request(`/api/tasks/${created.id}/approve`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({})
        });
        assert.equal(approveRes.status, 200);
        await taskRunner.waitForIdle();

        const followRes = await app.request(`/api/tasks/${created.id}/follow-up`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ message: '请再微调标题', attachVerification: false })
        });
        assert.equal(followRes.status, 200);
        await taskRunner.waitForIdle();

        // 关闭 agent.enableMcp 后再跑一个任务，验证不再注入任何 MCP 参数与提示词
        const disableRes = await app.request('/api/config', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ agent: { enableMcp: false } })
        });
        assert.equal(disableRes.status, 200);
        const disabledCfg = await disableRes.json() as { agent?: { enableMcp?: boolean } };
        assert.equal(disabledCfg.agent?.enableMcp, false);

        const directRes = await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'MCP Disabled Test',
                instruction: '关闭 MCP 后更新首页标题',
                sourceRef: 'main',
                mode: 'direct'
            })
        });
        assert.equal(directRes.status, 201);
        await taskRunner.waitForIdle();

        // 重新开启 agent.enableMcp=true，测试门禁场景 1：无 runtime.json → 跳过注入且记录「MCP 未启用：主服务未监听」
        const reEnableRes = await app.request('/api/config', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ agent: { enableMcp: true } })
        });
        assert.equal(reEnableRes.status, 200);
        await removeRuntimeInfo(process.pid);

        const noRuntimeTask = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'No Runtime JSON',
                instruction: '无 runtime.json 时执行任务',
                sourceRef: 'main',
                mode: 'direct'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();
        const noRuntimeEvents = await taskStore.readEvents(fx.hash, noRuntimeTask.id);
        assert.ok(
            noRuntimeEvents.some(e => e.kind === 'status' && e.text === 'MCP 未启用：主服务未监听'),
            '无 runtime.json 时应写入 status 日志「MCP 未启用：主服务未监听」'
        );

        // 测试门禁场景 2：runtime.json 存在且指向另一个存活 PID（process.ppid !== process.pid）→ 同样跳过注入并记录 status 日志
        const otherPid = process.ppid > 0 && process.ppid !== process.pid ? process.ppid : process.pid + 99999;
        await writeRuntimeInfo({
            port: 4950,
            pid: otherPid,
            token,
            startedAt: new Date().toISOString()
        });
        const wrongPidTask = await (await app.request('/api/tasks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                kind: 'code-change',
                title: 'Wrong Runtime PID',
                instruction: 'runtime PID 不匹配时执行任务',
                sourceRef: 'main',
                mode: 'direct'
            })
        })).json() as AgentTask;
        await taskRunner.waitForIdle();
        const wrongPidEvents = await taskStore.readEvents(fx.hash, wrongPidTask.id);
        assert.ok(
            wrongPidEvents.some(e => e.kind === 'status' && e.text === 'MCP 未启用：主服务未监听'),
            'runtime.json PID 不匹配时应写入 status 日志「MCP 未启用：主服务未监听」'
        );

        const traffic = await readCodexTraffic(logFile);
        const threads = traffic.filter(m => m.method === 'thread/start' || m.method === 'thread/resume');
        assert.deepEqual(threads.map(m => m.method), ['thread/start', 'thread/resume', 'thread/resume', 'thread/start', 'thread/start', 'thread/start']);
        assert.ok(threads.every(m => m.params.approvalPolicy === 'never'));
        const calls = traffic.filter(m => m.method === 'turn/start');
        assert.equal(calls.length, 6);
        const expectedTools = [...BRANCH_LENS_MCP_TOOL_NAMES].sort();
        assert.equal(expectedTools.length, 9);
        for (const call of calls.slice(0, 3)) {
            const overrides = call.argv.filter((_, i) => call.argv[i - 1] === '-c');
            assert.deepEqual(call.argv, ['app-server', ...overrides.flatMap(kv => ['-c', kv]), '--stdio']);
            assert.ok(
                overrides.includes(`mcp_servers.branch-lens.command=${JSON.stringify(process.execPath)}`),
                `缺少 command 注入：${JSON.stringify(overrides)}`
            );
            const argsOverride = overrides.find(c => c.startsWith('mcp_servers.branch-lens.args='));
            assert.ok(argsOverride, '缺少 args 注入');
            const parsedArgs = JSON.parse(argsOverride!.slice('mcp_servers.branch-lens.args='.length)) as string[];
            assert.equal(parsedArgs[parsedArgs.length - 1], 'mcp');

            assert.ok(
                overrides.includes(`mcp_servers.branch-lens.env={BRANCH_LENS_HOME=${JSON.stringify(fx.tempHome)}}`),
                `缺少 BRANCH_LENS_HOME 环境变量注入：${JSON.stringify(overrides)}`
            );

            // 严格断言只放行 BranchLens 自身的 9 个工具，绝不修改 approval_policy / default_tools_approval_mode / dangerously
            const approvedTools = overrides
                .map(c => c.match(/^mcp_servers\.branch-lens\.tools\.([^.]+)\.approval_mode="approve"$/)?.[1])
                .filter((x): x is string => Boolean(x))
                .sort();
            assert.deepEqual(approvedTools, expectedTools, '必须且只能逐个放行 BranchLens 自身的 9 个 MCP 工具');
            assert.ok(!call.argv.some(a => /approval_policy|default_tools_approval_mode|--dangerously/i.test(a)));
        }
        assert.ok(calls[1].params.input[0].text.includes(CODEX_MCP_PROMPT_ADDON), 'execute 提示词在 enableMcp=true 时应包含 MCP 自查说明');
        assert.ok(calls[2].params.input[0].text.includes(CODEX_MCP_PROMPT_ADDON), 'followup 提示词在 enableMcp=true 时应包含 MCP 自查说明');

        // enableMcp=false、无 runtime.json、PID 不匹配三种场景均不得注入任何 mcp_servers 参数或提示词
        for (const [label, call] of [
            ['enableMcp=false', calls[3]],
            ['无 runtime.json', calls[4]],
            ['runtime PID 不匹配', calls[5]]
        ] as const) {
            assert.deepEqual(call.argv, ['app-server', '--stdio'], label);
            assert.ok(!call.params.input[0].text.includes(CODEX_MCP_PROMPT_ADDON), `${label} 时提示词不应包含 MCP 自查说明`);
        }
        // 也验证 CodexAdapter 自身不重复判定 runtime.json：即使存在有效 runtime.json，只要上层门禁传入 enableMcp=false 或省略，argv 绝不含 mcp_servers
        await writeRuntimeInfo({
            port: 4950,
            pid: process.pid,
            token,
            startedAt: new Date().toISOString()
        });
        const directAdapterLog = path.join(fx.root, 'direct-adapter.jsonl');
        process.env.FAKE_CODEX_LOG_FILE = directAdapterLog;
        delete process.env.FAKE_CODEX_SCRIPT_FILE;
        const adapter = new CodexAdapter('codex');
        const wtCheck = await createTaskWorktree(fx.repoDir, 'gate01', 'main');
        try {
            const schemaPath = path.resolve(process.cwd(), 'server/agent/prompts/result.schema.json');
            const resultPath = path.join(fx.root, 'gate-res.json');
            const outFalse = await adapter.run({
                taskId: 'gate01',
                worktreePath: wtCheck.worktreePath,
                sandbox: 'read-only',
                model: 'gpt-6.1-terra',
                prompt: '纯检查提示词',
                images: [],
                schemaPath,
                resultPath,
                enableMcp: false
            });
            assert.equal(outFalse.status, 'succeeded');
            const directCall = await readCodexTraffic(directAdapterLog);
            assert.deepEqual(directCall[0].argv, ['app-server', '--stdio']);
            assert.equal(directCall.find(m => m.method === 'thread/start')?.params.cwd, wtCheck.worktreePath);
            assert.equal(directCall.find(m => m.method === 'thread/name/set')?.params.name, '[枝镜] gate01');
            assert.equal(directCall.find(m => m.method === 'turn/start')?.params.input[0].text, '纯检查提示词');
        }
        finally {
            await removeTaskWorktree(fx.repoDir, wtCheck.worktreePath).catch(() => {});
        }
    }
    finally {
        await fx.cleanup();
    }
});

test('运行中调用 complete_task 仅写入 completionIntent、保持 running 且不动 worktree；进程退出后才进入 committing 并合并轮次结果与 completionIntent', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupMcpFixture({ withFakeCodex: true });
    try {
        const token = generateMcpToken();
        const now = new Date().toISOString();
        await writeRuntimeInfo({ port: 4950, pid: process.pid, token, startedAt: now });

        const { app, store, pool, taskStore, taskRunner, bus } = createApp({
            serverPort: 4950,
            mcpToken: token,
            taskVerifyCheckOtherRoutes: false
        });
        activePools.add(pool);
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        // 事件驱动屏障：等待 fake-codex 输出 thread/started（在阻塞于 FAKE_CODEX_WAIT_FILE 之前立即发出）
        const waitForFakeCodexStarted = (taskId: string) => new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                unsub();
                reject(new Error(`等待任务 ${taskId} 的 fake-codex 启动超时`));
            }, 15000);
            const unsub = bus.subscribe((ev) => {
                const payload = ev.data as { taskId?: string; event?: { text?: string } } | undefined;
                if (ev.type === 'task:log' && payload?.taskId === taskId && payload?.event?.text?.includes('Codex 会话已启动')) {
                    clearTimeout(timer);
                    unsub();
                    resolve();
                }
            });
        });

        const { client, close } = await connectInMemoryMcp({
            fetchFn: makeAppFetch(app)
        });

        try {
            // 场景 A：同时有 MCP completionIntent 和 Codex 轮次结构化结果 → 以本轮输出为准，completionIntent 作为补充
            const gateA = path.join(fx.root, 'gate-a.flag');
            const pidFileA = path.join(fx.root, 'codex-a.pid');
            process.env.FAKE_CODEX_WAIT_FILE = gateA;
            process.env.FAKE_CODEX_PID_FILE = pidFileA;
            process.env.FAKE_CODEX_EDIT_FILE = 'src/App.tsx';
            process.env.FAKE_CODEX_EDIT_CONTENT = 'export const App = () => <h1>场景 A 已提交</h1>;\n';
            process.env.FAKE_CODEX_RESULT_JSON = JSON.stringify({
                summary: '来自本轮消息的总结',
                changedFiles: ['src/App.tsx'],
                deviations: [],
                checks: [],
                needsHuman: null,
                notes: '类型检查全部通过'
            });

            const taskA = await (await app.request('/api/tasks', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    kind: 'code-change',
                    title: 'Deferred Complete A',
                    instruction: '修改 App.tsx 并调用 complete_task',
                    sourceRef: 'main',
                    mode: 'direct'
                })
            })).json() as AgentTask;

            await waitForFakeCodexStarted(taskA.id);
            const runningTaskA = await taskStore.get(fx.hash, taskA.id);
            const pidA = Number((await readFile(pidFileA, 'utf8')).trim());
            assert.ok(runningTaskA?.worktreePath && pidA > 0, 'fake-codex 应在运行中阻塞等待');
            trackedPids.add(pidA);
            assert.equal(isPidAlive(pidA), true);

            // 在 fake-codex 仍在运行期间调用 MCP complete_task
            const midResA = await client.callTool({
                name: 'complete_task',
                arguments: {
                    taskId: taskA.id,
                    summary: '来自 MCP 的补充说明',
                    needsHuman: '请确认移动端边距'
                }
            });
            assert.ok(!midResA.isError, JSON.stringify(midResA.content));
            const midTaskA = JSON.parse((midResA.content as Array<{ text?: string }>)[0].text!) as AgentTask;
            assert.equal(midTaskA.status, 'running', '进程未退出前任务必须保持 running');
            assert.equal(midTaskA.completionIntent?.summary, '来自 MCP 的补充说明');
            assert.equal(midTaskA.completionIntent?.needsHuman, '请确认移动端边距');

            // 断言 worktree 未被动过、也未创建任务分支
            assert.equal(await pathExists(runningTaskA!.worktreePath!), true);
            const appContentBeforeExit = await readFile(path.join(runningTaskA!.worktreePath!, 'src', 'App.tsx'), 'utf8');
            assert.match(appContentBeforeExit, /基础版/);
            assert.deepEqual(
                gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n'),
                ['main']
            );

            // 放行 fake-codex 写出改动与最终消息并正常退出，等待执行流程走完 committing → verifying → done
            await writeFile(gateA, 'go');
            await taskRunner.waitForIdle();

            const finalA = await taskStore.get(fx.hash, taskA.id);
            assert.ok(finalA);
            assert.equal(finalA!.status, 'done');
            assert.equal(finalA!.resultSummary, '来自本轮消息的总结', '同时存在轮次输出与 completionIntent 时必须以本轮输出为准');
            assert.match(finalA!.notes || '', /类型检查全部通过/);
            assert.match(finalA!.notes || '', /来自 MCP 的补充说明/, 'completionIntent 应作为补充合入 notes');
            assert.equal(finalA!.needsHuman, '请确认移动端边距', 'completionIntent.needsHuman 应补全轮次结果缺失的字段');
            const statusesA = (finalA!.timeline || []).map(t => t.status);
            const idxRunning = statusesA.indexOf('running');
            const idxCommitting = statusesA.indexOf('committing');
            const idxVerifying = statusesA.indexOf('verifying');
            const idxDone = statusesA.indexOf('done');
            assert.ok(idxRunning >= 0 && idxCommitting > idxRunning && idxVerifying > idxCommitting && idxDone > idxVerifying);
            assert.ok(finalA!.taskBranch.startsWith(`bl/task-${taskA.id}-`));
            const committedContent = gitSync(fx.repoDir, ['show', `${finalA!.taskBranch}:src/App.tsx`]);
            assert.match(committedContent, /场景 A 已提交/);

            // 场景 B：Codex 未输出结构化结果，仅调用了 MCP complete_task → 使用 completionIntent 填充总结与 needsHuman
            const gateB = path.join(fx.root, 'gate-b.flag');
            const pidFileB = path.join(fx.root, 'codex-b.pid');
            process.env.FAKE_CODEX_WAIT_FILE = gateB;
            process.env.FAKE_CODEX_PID_FILE = pidFileB;
            process.env.FAKE_CODEX_EDIT_FILE = 'src/App.tsx';
            process.env.FAKE_CODEX_EDIT_CONTENT = 'export const App = () => <h1>场景 B 已提交</h1>;\n';
            delete process.env.FAKE_CODEX_RESULT_JSON;

            const taskB = await (await app.request('/api/tasks', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    kind: 'code-change',
                    title: 'Deferred Complete B',
                    instruction: '仅通过 complete_task 提交总结',
                    sourceRef: 'main',
                    mode: 'direct'
                })
            })).json() as AgentTask;

            await waitForFakeCodexStarted(taskB.id);
            const pidB = Number((await readFile(pidFileB, 'utf8')).trim());
            assert.ok(pidB > 0);
            trackedPids.add(pidB);

            const midResB = await client.callTool({
                name: 'complete_task',
                arguments: {
                    taskId: taskB.id,
                    summary: '仅来自 MCP 的完成总结',
                    needsHuman: '请确认按钮尺寸'
                }
            });
            assert.ok(!midResB.isError);
            assert.equal((await taskStore.get(fx.hash, taskB.id))?.status, 'running');

            await writeFile(gateB, 'go');
            await taskRunner.waitForIdle();

            const finalB = await taskStore.get(fx.hash, taskB.id);
            assert.equal(finalB?.status, 'done');
            assert.equal(finalB?.resultSummary, '仅来自 MCP 的完成总结');
            assert.equal(finalB?.needsHuman, '请确认按钮尺寸');
        }
        finally {
            await close();
        }
    }
    finally {
        await fx.cleanup();
    }
});

test('采纳、拒绝、重试清理统一先停止任务预览并释放端口；注入终止失败时保留 worktree 并记录 cleanupError', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupMcpFixture();
    let failTerminate = false;
    try {
        const { app, store, pool, taskStore, taskRunner } = createApp({
            serverPort: 4950,
            poolTerminateOptions: {
                killFn: (pid, signal) => {
                    if (failTerminate) {
                        const err = new Error('Operation not permitted (injected)') as NodeJS.ErrnoException;
                        err.code = 'EPERM';
                        throw err;
                    }
                    process.kill(pid, signal);
                }
            }
        });
        activePools.add(pool);
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);
        await store.update({
            repoConfig: { devCommand: 'node preview-server.mjs' }
        });

        // 创建非当前检出的源分支 feat/source（主仓库停留在 main，确保 squash 采纳不被“当前检出分支”规则拦下）
        gitSync(fx.repoDir, ['checkout', '-b', 'feat/source']);
        gitSync(fx.repoDir, ['checkout', 'main']);

        const seedDoneTaskWithPreview = async (id: string, title: string, content: string) => {
            const wt = await createTaskWorktree(fx.repoDir, id, 'feat/source');
            await writeFile(path.join(wt.worktreePath, 'src', 'App.tsx'), content);
            const branchName = `bl/task-${id}-demo`;
            gitSync(wt.worktreePath, ['add', 'src/App.tsx']);
            gitSync(wt.worktreePath, ['commit', '-m', `bl: ${title}`]);
            const commitSha = gitSync(wt.worktreePath, ['rev-parse', 'HEAD']);
            gitSync(fx.repoDir, ['branch', '-f', branchName, commitSha]);

            const now = new Date().toISOString();
            await taskStore.create({
                id,
                repoHash: fx.hash,
                kind: 'code-change',
                title,
                instruction: title,
                sourceRef: 'feat/source',
                taskBranch: branchName,
                taskBranchSha: commitSha,
                worktreePath: wt.worktreePath,
                context: { route: '/' },
                mode: 'direct',
                agent: 'codex',
                status: 'done',
                processExitConfirmed: true,
                createdAt: now,
                updatedAt: now
            });

            const inst = await pool.startFromDirectory(wt.worktreePath, `预览 #${id}`, {
                repo: fx.repoDir,
                waitReady: true,
                config: { devCommand: 'node preview-server.mjs' }
            });
            assert.equal(inst.status, 'ready', inst.error || undefined);
            assert.ok(inst.upstreamPort && inst.proxyPort);

            const pidResp = await fetch(`http://127.0.0.1:${inst.upstreamPort}/__pid`, {
                headers: { connection: 'close' }
            });
            const previewPid = Number((await pidResp.text()).trim());
            assert.ok(Number.isInteger(previewPid) && previewPid > 0);
            trackedPids.add(previewPid);
            assert.equal(isPidAlive(previewPid), true);
            assert.equal(await isPortOpen(inst.upstreamPort), true);
            assert.equal(await isPortOpen(inst.proxyPort), true);

            return {
                id,
                branchName,
                worktreePath: wt.worktreePath,
                dirKey: `dir:${fx.hash}:${id}`,
                previewPid,
                upstreamPort: inst.upstreamPort,
                proxyPort: inst.proxyPort
            };
        };

        // 1. 采纳（accept）路径：停止预览进程、释放上游和代理端口、删除 worktree
        const tAccept = await seedDoneTaskWithPreview('acc01', '采纳清理预览', 'export const App = () => <h1>采纳版</h1>;\n');
        const acceptRes = await app.request(`/api/tasks/${tAccept.id}/accept`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ strategy: 'squash' })
        });
        assert.equal(acceptRes.status, 200);
        const acceptBody = await acceptRes.json() as { task: AgentTask };
        assert.equal(acceptBody.task.status, 'accepted');
        assert.equal(acceptBody.task.worktreePath, null);
        assert.equal(acceptBody.task.cleanupError, null);
        assert.equal(isPidAlive(tAccept.previewPid), false, '采纳后任务预览进程必须已终止');
        assert.equal(await isPortOpen(tAccept.upstreamPort), false, '采纳后预览上游端口必须已释放');
        assert.equal(await isPortOpen(tAccept.proxyPort), false, '采纳后预览代理端口必须已释放');
        assert.equal(await pathExists(tAccept.worktreePath), false);
        assert.equal(pool.instances.has(tAccept.dirKey), false);

        // 2. 拒绝（reject）路径：停止预览进程、释放端口、删除 worktree 与任务分支
        const tReject = await seedDoneTaskWithPreview('rej01', '拒绝清理预览', 'export const App = () => <h1>拒绝版</h1>;\n');
        const rejectRes = await app.request(`/api/tasks/${tReject.id}/reject`, { method: 'POST' });
        assert.equal(rejectRes.status, 200);
        const rejectedTask = await rejectRes.json() as AgentTask;
        assert.equal(rejectedTask.status, 'rejected');
        assert.equal(rejectedTask.worktreePath, null);
        assert.equal(rejectedTask.cleanupError, null);
        assert.equal(isPidAlive(tReject.previewPid), false, '拒绝后任务预览进程必须已终止');
        assert.equal(await isPortOpen(tReject.upstreamPort), false, '拒绝后预览上游端口必须已释放');
        assert.equal(await isPortOpen(tReject.proxyPort), false, '拒绝后预览代理端口必须已释放');
        assert.equal(await pathExists(tReject.worktreePath), false);
        assert.equal(pool.instances.has(tReject.dirKey), false);

        // 3. 注入终止失败（EPERM）：
        //    3a. 采纳时停止预览失败 → 严禁删除 worktree，保留工作区并写入 cleanupError
        const tFailAccept = await seedDoneTaskWithPreview('cln01', '采纳终止失败后重试清理', 'export const App = () => <h1>重试清理版</h1>;\n');
        //    3b. 拒绝时停止预览失败 → 回退 done、严禁删除 worktree 和任务分支，记录 cleanupError
        const tFailReject = await seedDoneTaskWithPreview('cln02', '拒绝终止失败保护', 'export const App = () => <h1>拒绝保护版</h1>;\n');

        failTerminate = true;
        const failAcceptRes = await app.request(`/api/tasks/${tFailAccept.id}/accept`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ strategy: 'squash' })
        });
        assert.equal(failAcceptRes.status, 200);
        const failAcceptBody = await failAcceptRes.json() as { task: AgentTask; warnings?: string[] };
        assert.equal(failAcceptBody.task.status, 'accepted');
        assert.equal(failAcceptBody.task.worktreePath, tFailAccept.worktreePath, '停止预览失败时必须保留 worktreePath');
        assert.match(failAcceptBody.task.cleanupError || '', /停止任务预览进程失败/);
        assert.equal(await pathExists(tFailAccept.worktreePath), true, '停止预览失败时 worktree 目录必须保留在磁盘上');
        assert.equal(isPidAlive(tFailAccept.previewPid), true);

        const failRejectRes = await app.request(`/api/tasks/${tFailReject.id}/reject`, { method: 'POST' });
        assert.equal(failRejectRes.status, 500);
        const afterFailReject = await taskStore.get(fx.hash, tFailReject.id);
        assert.equal(afterFailReject?.status, 'done');
        assert.equal(afterFailReject?.worktreePath, tFailReject.worktreePath);
        assert.match(afterFailReject?.cleanupError || '', /停止任务预览进程失败/);
        assert.equal(await pathExists(tFailReject.worktreePath), true, '拒绝时停止预览失败必须保留 worktree');
        const branchesAfterFailReject = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.ok(branchesAfterFailReject.includes(tFailReject.branchName), '拒绝时 worktree 清理失败绝不能删除任务分支');

        // 4. 恢复终止能力后，通过重试清理（POST /api/tasks/:id/cleanup）停止正在运行的预览、释放端口并删除 worktree
        failTerminate = false;
        const retryCleanupRes = await app.request(`/api/tasks/${tFailAccept.id}/cleanup`, { method: 'POST' });
        assert.equal(retryCleanupRes.status, 200);
        const cleanedTask = await retryCleanupRes.json() as AgentTask;
        assert.equal(cleanedTask.worktreePath, null);
        assert.equal(cleanedTask.cleanupError, null);
        assert.equal(isPidAlive(tFailAccept.previewPid), false, '重试清理后任务预览进程必须已终止');
        assert.equal(await isPortOpen(tFailAccept.upstreamPort), false, '重试清理后预览上游端口必须已释放');
        assert.equal(await isPortOpen(tFailAccept.proxyPort), false, '重试清理后预览代理端口必须已释放');
        assert.equal(await pathExists(tFailAccept.worktreePath), false);
        assert.equal(pool.instances.has(tFailAccept.dirKey), false);

        // 也清理 tFailReject 防止残留进程
        const retryRejectRes = await app.request(`/api/tasks/${tFailReject.id}/reject`, { method: 'POST' });
        assert.equal(retryRejectRes.status, 200);
        assert.equal(isPidAlive(tFailReject.previewPid), false);
        assert.equal(await pathExists(tFailReject.worktreePath), false);
    }
    finally {
        failTerminate = false;
        await fx.cleanup();
    }
});

test('预览启动命令退出后，拒绝任务会在删除工作区前终止同组子孙进程', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupMcpFixture();
    const savedEnv = {
        GRANDCHILD_PID_FILE: process.env.GRANDCHILD_PID_FILE,
        GRANDCHILD_SIGTERM_FILE: process.env.GRANDCHILD_SIGTERM_FILE,
        GRANDCHILD_SCRIPT: process.env.GRANDCHILD_SCRIPT
    };
    try {
        const grandchildPidFile = path.join(fx.root, 'grandchild.pid');
        const sigtermSeenFile = path.join(fx.root, 'grandchild.sigterm');
        const grandchildScript = path.join(fx.root, 'grandchild.mjs');
        await writeFile(
            grandchildScript,
            `import { writeFileSync } from 'node:fs';
const pidFile = process.env.GRANDCHILD_PID_FILE;
const sigtermFile = process.env.GRANDCHILD_SIGTERM_FILE;
process.on('SIGTERM', () => {
  writeFileSync(sigtermFile, 'ignored\\n');
});
writeFileSync(pidFile, String(process.pid));
setInterval(() => {}, 60000);
`
        );
        const orphanLauncherScript = path.join(fx.repoDir, 'orphan-preview.mjs');
        await writeFile(
            orphanLauncherScript,
            `import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
const grandchildPidFile = process.env.GRANDCHILD_PID_FILE;
const grandchildScript = process.env.GRANDCHILD_SCRIPT;
// 留在主进程的 detached 进程组内，主进程随即退出以模拟子孙进程逃逸主进程生命周期的场景
const child = spawn(process.execPath, [grandchildScript], {
  detached: false,
  stdio: 'ignore',
  env: process.env
});
child.unref();
const deadline = Date.now() + 5000;
while (!existsSync(grandchildPidFile) && Date.now() < deadline) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}
process.exit(0);
`
        );
        gitSync(fx.repoDir, ['add', 'orphan-preview.mjs']);
        gitSync(fx.repoDir, ['commit', '-m', 'add orphan preview launcher']);

        process.env.GRANDCHILD_PID_FILE = grandchildPidFile;
        process.env.GRANDCHILD_SIGTERM_FILE = sigtermSeenFile;
        process.env.GRANDCHILD_SCRIPT = grandchildScript;

        let grandchildPid = 0;
        let removeCalled = false;
        let grandchildAliveAtRemoveTime: boolean | null = null;
        let sigtermSeenAtRemoveTime = false;

        const { app, store, pool, taskStore, taskRunner } = createApp({
            serverPort: 4950,
            poolTerminateOptions: { graceMs: 300 },
            // 启动器只创建子孙进程就退出，这个用例无需分配真实监听端口。
            poolAllocatePortFn: async () => 48100,
            taskRemoveWorktreeFn: async (repo, wtPath) => {
                removeCalled = true;
                grandchildAliveAtRemoveTime = grandchildPid > 0 ? isPidAlive(grandchildPid) : null;
                sigtermSeenAtRemoveTime = await pathExists(sigtermSeenFile);
                await removeTaskWorktree(repo, wtPath);
            }
        });
        activePools.add(pool);
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const id = 'pgid01';
        const wt = await createTaskWorktree(fx.repoDir, id, 'main');
        await writeFile(path.join(wt.worktreePath, 'src', 'App.tsx'), 'export const App = () => <h1>PGID 测试</h1>;\n');
        const branchName = `bl/task-${id}-pgid`;
        gitSync(wt.worktreePath, ['add', 'src/App.tsx']);
        gitSync(wt.worktreePath, ['commit', '-m', 'bl: pgid test']);
        const commitSha = gitSync(wt.worktreePath, ['rev-parse', 'HEAD']);
        gitSync(fx.repoDir, ['branch', '-f', branchName, commitSha]);

        const now = new Date().toISOString();
        await taskStore.create({
            id,
            repoHash: fx.hash,
            kind: 'code-change',
            title: 'PGID 孤儿孙进程清理测试',
            instruction: '验证进程组清理',
            sourceRef: 'main',
            taskBranch: branchName,
            taskBranchSha: commitSha,
            worktreePath: wt.worktreePath,
            context: { route: '/' },
            mode: 'direct',
            agent: 'codex',
            status: 'done',
            processExitConfirmed: true,
            createdAt: now,
            updatedAt: now
        });

        // 启动器退出时，忽略 SIGTERM 的孙进程仍属于预览进程组。
        const inst = await pool.startFromDirectory(wt.worktreePath, '孤儿孙进程预览', {
            repo: fx.repoDir,
            waitReady: true,
            config: { devCommand: 'node orphan-preview.mjs' }
        });
        assert.equal(inst.status, 'error', '主进程立即退出后实例状态应为 error');

        grandchildPid = Number((await readFile(grandchildPidFile, 'utf8')).trim());
        assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
        trackedPids.add(grandchildPid);

        // 删除工作区前必须已经收回整个进程组。
        const rejectRes = await app.request(`/api/tasks/${id}/reject`, { method: 'POST' });
        assert.equal(rejectRes.status, 200);
        const rejected = await rejectRes.json() as AgentTask;
        assert.equal(rejected.status, 'rejected');
        assert.equal(rejected.worktreePath, null);
        assert.equal(rejected.cleanupError, null);
        assert.equal(removeCalled, true, '确认整组退出后应调用 removeWorktreeFn 删除 worktree');
        assert.equal(grandchildAliveAtRemoveTime, false, '进入 removeWorktreeFn 前孙进程必须已被 SIGKILL 并确认退出');
        assert.equal(sigtermSeenAtRemoveTime, true, '孙进程应先收到并忽略了 SIGTERM，再被升级为 SIGKILL');
        assert.equal(isPidAlive(grandchildPid), false);
        assert.equal(await pathExists(wt.worktreePath), false);
    }
    finally {
        for (const [k, v] of Object.entries(savedEnv)) {
            if (v === undefined)
                delete process.env[k];
            else
                process.env[k] = v;
        }
        await fx.cleanup();
    }
});

test('端口分配 EADDRINUSE 竞争防护：proxy 与预览实例在目标端口被先占时自动换用空闲端口重试（最多 5 次）', { timeout: TEST_TIMEOUT_MS }, async () => {
    const fx = await setupMcpFixture();
    // 接收探活数据但不返回 HTTP 响应，让超时销毁连接后服务端能读到 FIN。
    const blocker = net.createServer(socket => socket.resume());
    await new Promise<void>((resolve, reject) => {
        blocker.once('error', reject);
        blocker.listen(0, '127.0.0.1', () => resolve());
    });
    const busyPort = (blocker.address() as net.AddressInfo).port;
    let proxy: Awaited<ReturnType<typeof createProxy>> | null = null;
    try {
        // 1. createProxy 传入已被占用的 busyPort → 自动重试换用其他空闲端口成功监听
        proxy = await createProxy(busyPort, busyPort, undefined, [], { maxRetries: 5 });
        assert.notEqual(proxy.port, busyPort, 'createProxy 遇到 EADDRINUSE 时必须自动换用其他空闲端口');
        assert.ok(proxy.port > 0);
        await proxy.close();
        proxy = null;

        // 2. InstancePool 端口分配器首次返回已被 blocker 占住的端口 → 自动探测到冲突并换用其他端口启动就绪
        let allocCalls = 0;
        const { store, pool, taskRunner } = createApp({
            serverPort: 4950,
            poolAllocatePortFn: async () => {
                allocCalls++;
                if (allocCalls === 1) {
                    return busyPort;
                }
                return findFreePort();
            }
        });
        activePools.add(pool);
        activeRunners.add(taskRunner);
        await store.select(fx.repoDir);

        const wt1 = await createTaskWorktree(fx.repoDir, 'port01', 'main');
        const inst1 = await pool.startFromDirectory(wt1.worktreePath, '端口竞态测试 1', {
            repo: fx.repoDir,
            waitReady: true,
            config: { devCommand: 'node preview-server.mjs' }
        });
        assert.equal(inst1.status, 'ready', inst1.error || undefined);
        assert.ok(allocCalls >= 2, '遇到端口占用时应至少重试分配一次');
        assert.notEqual(inst1.upstreamPort, busyPort, '预览实例必须避开被占端口并换用空闲端口');
        const resp1 = await fetch(inst1.previewUrl!, { headers: { connection: 'close' } });
        assert.equal(resp1.status, 200);
        await pool.stopByWorktreePath(wt1.worktreePath);
        await removeTaskWorktree(fx.repoDir, wt1.worktreePath);

        // 3. TOCTOU 场景：探测通过后子进程实际 listen 时报告 EADDRINUSE → 自动换用新端口重试直至就绪
        const flakyFlag = path.join(fx.root, 'flaky-once.flag');
        const flakyServer = path.join(fx.repoDir, 'flaky-preview.mjs');
        await writeFile(
            flakyServer,
            `import http from 'node:http';
import { existsSync, writeFileSync } from 'node:fs';
const flag = ${JSON.stringify(flakyFlag)};
const port = Number(process.env.PORT);
if (!existsSync(flag)) {
  writeFileSync(flag, String(port));
  console.error('Error: listen EADDRINUSE: address already in use 127.0.0.1:' + port);
  process.exit(1);
}
const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
  res.end('<html><body>recovered on ' + port + '</body></html>');
});
server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => {
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  server.close(() => process.exit(0));
});
`
        );
        gitSync(fx.repoDir, ['add', 'flaky-preview.mjs']);
        gitSync(fx.repoDir, ['commit', '-m', 'add flaky EADDRINUSE preview']);

        const wt2 = await createTaskWorktree(fx.repoDir, 'port02', 'main');
        const inst2 = await pool.startFromDirectory(wt2.worktreePath, 'TOCTOU EADDRINUSE 重试', {
            repo: fx.repoDir,
            waitReady: true,
            config: { devCommand: 'node flaky-preview.mjs' }
        });
        assert.equal(inst2.status, 'ready', inst2.error || undefined);
        const failedFirstPort = Number((await readFile(flakyFlag, 'utf8')).trim());
        assert.notEqual(inst2.upstreamPort, failedFirstPort, '子进程报告 EADDRINUSE 后应换用新端口启动');
        const body2 = await (await fetch(inst2.previewUrl!, { headers: { connection: 'close' } })).text();
        assert.match(body2, new RegExp(`recovered on ${inst2.upstreamPort}`));
        await pool.stopByWorktreePath(wt2.worktreePath);
        await removeTaskWorktree(fx.repoDir, wt2.worktreePath);
    }
    finally {
        if (proxy) await proxy.close().catch(() => {});
        await new Promise<void>(r => blocker.close(() => r()));
        await fx.cleanup();
    }
});
