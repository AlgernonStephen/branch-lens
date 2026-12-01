import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { API_LEVEL, APP_VERSION, connectOrStartDetached, probeHealthyRuntime, resolveBranchLensCliPath } from 'branch-lens/launcher';
import * as plugin from 'branch-lens-dsh';

test('配置默认值、端口、工具加载模式和嵌入来源', () => {
    const defaults = plugin.resolveConfig(plugin.Config({}));
    assert.equal(defaults.port, 4950);
    assert.equal(defaults.autoStart, true);
    assert.equal(defaults.panelCompact, true);
    assert.equal(defaults.mcpToolLoading, 'eager');
    assert.deepEqual(defaults.extraOrigins, ['http://127.0.0.1:3080', 'http://localhost:3080']);
    assert.deepEqual(defaults.trustedHosts, []);
    for (const port of [0, -1, 4950.5, 65536, '4950']) {
        assert.throws(() => plugin.Config({ port }), /port/);
    }
    assert.throws(() => plugin.Config({ mcpToolLoading: 'lazy' }), /mcpToolLoading/);
    const custom = plugin.resolveConfig(plugin.Config({
        dataHome: 'state',
        dshUiOrigin: 'http://127.0.0.1:4080',
        extraOrigins: ['http://localhost:3080', 'http://localhost:4080'],
        trustedHosts: ['example.local:8443']
    }));
    assert.equal(custom.dataHome, path.resolve('state'));
    assert.deepEqual(custom.extraOrigins, ['http://127.0.0.1:4080', 'http://localhost:3080', 'http://localhost:4080']);
    assert.deepEqual(custom.trustedHosts, ['example.local:8443']);
    for (const origin of ['https://localhost:3080', 'http://evil.example:3080', 'http://localhost:3080/*',
        'http://localhost:3080; *', 'http://localhost:03080', 'http://localhost:3080,http://127.0.0.1:3080', '']) {
        assert.throws(() => plugin.resolveConfig(plugin.Config({ extraOrigins: [origin] })), /来源|ORIGINS/);
    }
});

test('命令参数语法和面板链接阻止多余参数或外部地址', () => {
    const input = plugin.parseCommandInput(' main..feature/中文 /设置?a=1&mode=tree ');
    assert.deepEqual(input, { base: 'main', target: 'feature/中文', route: '/设置?a=1&mode=tree' });
    assert.deepEqual(plugin.parseCommandInput(' / '), { route: '/' });
    assert.throws(() => plugin.parseCommandInput('main..feature extra'), /请输入/);
    const link = new URL(plugin.buildBranchLensUrl('http://127.0.0.1:4950/?debug=secret', {
        host: 'browser', mode: 'compare', surface: 'visual', ...input
    }));
    assert.equal(link.searchParams.get('route'), input.route);
    assert.equal(link.searchParams.get('mode'), 'compare');
    assert.equal(link.searchParams.has('debug'), false);
    for (const route of ['//evil.example', 'http://evil.example/', '/\\evil.example', '/%2fevil.example']) {
        assert.throws(() => plugin.buildBranchLensUrl(link.href, { route }), /站内路径/);
    }
    assert.throws(() => plugin.buildBranchLensUrl('http://127.0.0.1:4950@evil.example'), /面板地址/);
});

function mockRegistries(ctx, serviceNames = ['mcpManager', 'commands', 'tools']) {
    const active = { mcpManager: new Map(), commands: new Map(), tools: new Map() };
    const removed = [];
    for (const name of serviceNames) {
        ctx.provide(name, {
            register(key, options) {
                const id = name === 'mcpManager' ? key : key.name;
                assert.equal(active[name].has(id), false);
                active[name].set(id, options ?? key);
                return () => {
                    assert.equal(active[name].delete(id), true);
                    removed.push(id);
                };
            }
        });
    }
    return { ...active, removed };
}

function mockWebServer(ctx) {
    const routes = new Map();
    ctx.provide('webServer', {
        port: 45891,
        getOrigin: () => 'http://127.0.0.1:45891',
        register(route) {
            const key = `${route.kind}:${route.path}`;
            routes.set(key, route);
            return () => routes.delete(key);
        }
    });
    return routes;
}

async function waitFor(predicate, message) {
    const deadline = Date.now() + 5000;
    while (!await predicate()) {
        assert.ok(Date.now() < deadline, message);
        await delay(25);
    }
}

const invoke = (command, rawInput = '') => command.handler({ rawInput, signal: new AbortController().signal });

test('MCP 注册显式传入 Electron Node 模式，普通 Node 下只传入数据目录', async t => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'bl-dsh-mcp-env-'));
    const electron = Object.getOwnPropertyDescriptor(process.versions, 'electron');
    const runAsNode = process.env.ELECTRON_RUN_AS_NODE;
    t.after(async () => {
        if (electron) Object.defineProperty(process.versions, 'electron', electron);
        else delete process.versions.electron;
        if (runAsNode === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
        else process.env.ELECTRON_RUN_AS_NODE = runAsNode;
        await rm(home, { recursive: true, force: true });
    });

    async function assertRegistration(env) {
        const ctx = new Context();
        const { mcpManager } = mockRegistries(ctx, ['mcpManager']);
        try {
            await ctx.plugin(plugin, { autoStart: false, dataHome: home });
            await waitFor(() => mcpManager.has('branch-lens'), 'MCP 未注册');
            assert.deepEqual(mcpManager.get('branch-lens'), {
                transport: 'stdio', command: process.execPath, args: [resolveBranchLensCliPath(), 'mcp'],
                env: { BRANCH_LENS_HOME: home, ...env }, toolLoading: 'eager'
            });
        } finally {
            await ctx.fiber.dispose();
        }
    }

    delete process.versions.electron;
    delete process.env.ELECTRON_RUN_AS_NODE;
    await assertRegistration({});

    Object.defineProperty(process.versions, 'electron', { value: '1.0.0', configurable: true });
    await assertRegistration({ ELECTRON_RUN_AS_NODE: '1' });

    delete process.versions.electron;
    process.env.ELECTRON_RUN_AS_NODE = '0';
    await assertRegistration({ ELECTRON_RUN_AS_NODE: '1' });
});

test('真实 Cordis 在关闭自动启动或缺少 MCP 服务时保留命令并提示离线', async () => {
    const ctx = new Context();
    const home = await mkdtemp(path.join(os.tmpdir(), 'bl-dsh-offline-'));
    const registries = mockRegistries(ctx, ['commands']);
    let webRoutes;
    try {
        await ctx.plugin(plugin, { autoStart: false, dataHome: home });
        await waitFor(() => registries.commands.size === 4, '快捷命令未注册');
        const result = await invoke(registries.commands.get('bl-open'));
        assert.equal(result.kind, 'error');
        assert.match(result.text, /服务未运行.*autoStart/);
        assert.equal(await probeHealthyRuntime({ dataHome: home }), null);
        webRoutes = mockWebServer(ctx);
        await waitFor(() => webRoutes.size === 3, '同源路由未注册');
    } finally {
        await ctx.fiber.dispose();
        await rm(home, { recursive: true, force: true });
    }
    assert.equal(registries.commands.size, 0);
    assert.equal(webRoutes.size, 0);
});

test('真实 Cordis 复用已运行服务时使用浏览器模式并按动作读取当前树', async t => {
    const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'bl-dsh-reuse-')));
    const ctx = new Context();
    const registries = mockRegistries(ctx);
    mockWebServer(ctx);
    const port = 4950;
    const pid = process.pid;
    const startedAt = new Date().toISOString();
    const origin = `http://127.0.0.1:${port}`;
    const common = { port, pid, startedAt, name: 'branch-lens' };
    const branches = [
        { ref: '__working__', isWorkingTree: true, isCurrent: true, dirtyFilesCount: 0 },
        { ref: 'main', isBase: true },
        { ref: 'feature/new', isCurrent: true }
    ];
    const registeredOrigins = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(new URL(url).origin, origin);
        if (url === origin + '/api/health') {
            return Response.json({ ...common, ok: true, apiLevel: API_LEVEL, activeRepoPath: home });
        }
        if (url === origin + '/api/dsh/register-origin') {
            registeredOrigins.push(JSON.parse(options.body).origin);
            return Response.json({ ok: true, added: true });
        }
        assert.equal(url, origin + '/api/repo/tree?refresh=1');
        return Response.json({ repoPath: home, baseBranch: 'main', currentBranch: 'feature/new', branches });
    });
    try {
        await writeFile(path.join(home, 'runtime.json'), JSON.stringify({ ...common, token: 'test-token' }));
        await ctx.plugin(plugin, { dataHome: home, defaultRepo: home, panelCompact: false });
        await waitFor(() => registries.commands.size === 4 && registries.tools.size === 1, '面板动作未注册');
        assert.deepEqual(registeredOrigins, ['http://127.0.0.1:45891']);
        const tool = registries.tools.get('branch_lens_panel');
        const exec = { signal: new AbortController().signal };
        const { url } = await tool.execute({ action: 'compare', route: '/docs?a=1&surface=code' }, exec);
        assert.deepEqual(Object.fromEntries(new URL(url).searchParams), {
            host: 'browser', mode: 'compare', surface: 'visual',
            base: 'main', target: 'feature/new', route: '/docs?a=1&surface=code'
        });
        branches[0].dirtyFilesCount = 1;
        const diff = await invoke(registries.commands.get('bl-diff'));
        assert.equal(diff.kind, 'success', diff.text);
        assert.match(diff.text, /[?&]target=__working__/);
        assert.match(diff.text, /[?&]codeDiffMode=plain/);
        const invalid = await invoke(registries.commands.get('bl-compare'), 'main..missing');
        assert.equal(invalid.kind, 'error');
        assert.match(invalid.text, /没有分支/);
        assert.deepEqual(registeredOrigins, ['http://127.0.0.1:45891']);
    } finally {
        await ctx.fiber.dispose();
        await rm(home, { recursive: true, force: true });
    }
    assert.equal(registries.removed.length, 6);
});

async function freePort() {
    const server = net.createServer();
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(error => error ? reject(error) : resolve(port));
        });
    });
}

async function initRepo(root) {
    const repo = path.join(root, 'repo');
    await mkdir(repo);
    const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    git('init', '-qb', 'main');
    git('-c', 'user.name=BranchLens Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', '初始化');
    git('checkout', '-qb', 'feature/dsh');
    git('-c', 'user.name=BranchLens Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', '新增功能');
    return { repo, git };
}

function checkCommand(result, params, origin) {
    assert.equal(result.kind, 'success', result.text);
    const match = /^\[[^\]]+\]\((http:\/\/[^)]+)\)$/.exec(result.text);
    assert.ok(match, result.text);
    const url = new URL(match[1]);
    assert.equal(url.origin, origin);
    assert.equal(url.searchParams.get('host'), 'harness-panel');
    for (const [key, value] of Object.entries(params)) assert.equal(url.searchParams.get(key), value, key);
}

test('真实 Cordis、独立枝镜、MCP stdio、面板命令与插件卸载联动', async t => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'bl-dsh-integration-')));
    const dataHome = path.join(root, 'state');
    const runtimeFile = path.join(dataHome, 'runtime.json');
    const ctx = new Context();
    const registries = mockRegistries(ctx);
    let client;
    try {
        const port = await freePort().catch(error => {
            if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
            t.skip('沙箱禁止监听本机端口');
        });
        if (port === undefined) return;
        const webRoutes = mockWebServer(ctx);
        const { repo, git } = await initRepo(root);
        await ctx.plugin(plugin, {
            port, dataHome, defaultRepo: repo, extraOrigins: ['http://localhost:4080'], mcpToolLoading: 'on-demand'
        });
        await waitFor(() => registries.mcpManager.size === 1 && registries.commands.size === 4 && registries.tools.size === 1,
            'Cordis 注册未完成');
        const health = await probeHealthyRuntime({ dataHome });
        assert.ok(health);
        assert.equal(health.activeRepoPath, repo);
        assert.notEqual(health.pid, process.pid);
        const origin = `http://127.0.0.1:${health.port}`;
        const get = endpoint => fetch(origin + endpoint, { signal: AbortSignal.timeout(5000) });
        const setAi = await fetch(origin + '/api/config', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ai: { provider: 'none' } })
        });
        assert.equal(setAi.status, 200);
        const index = await get('/?host=harness-panel');
        assert.equal(index.status, 200);
        assert.match(await index.text(), /<!doctype html/i);
        const ancestors = index.headers.get('content-security-policy');
        for (const allowed of ["'self'", 'http://127.0.0.1:3080', 'http://localhost:3080', 'http://localhost:4080',
            'http://127.0.0.1:45891']) {
            assert.ok(ancestors?.split(' ').includes(allowed), allowed);
        }
        assert.deepEqual([...webRoutes.keys()], ['exact:/branch-lens', 'exact:/branch-lens/', 'prefix:/branch-lens']);
        assert.equal((await get('/api/mcp/tasks')).status, 401);

        const registration = registries.mcpManager.get('branch-lens');
        assert.deepEqual(registration, {
            transport: 'stdio', command: process.execPath, args: [resolveBranchLensCliPath(), 'mcp'],
            env: { BRANCH_LENS_HOME: dataHome }, toolLoading: 'on-demand'
        });
        client = new Client({ name: 'branch-lens-dsh-test', version: APP_VERSION });
        await client.connect(new StdioClientTransport({
            command: registration.command, args: registration.args, env: registration.env, cwd: repo
        }));
        const { tools } = await client.listTools();
        assert.deepEqual(tools.map(tool => tool.name).sort(), [
            'capture_preview', 'compare_visual', 'complete_task', 'get_annotation', 'get_task', 'list_tasks',
            'report_progress', 'submit_branch_report', 'submit_project_chronicle'
        ]);
        const tasks = await client.callTool({ name: 'list_tasks', arguments: {} });
        assert.ok(!tasks.isError, JSON.stringify(tasks));
        assert.deepEqual(JSON.parse(tasks.content[0].text), []);
        const submitted = await client.callTool({
            name: 'submit_project_chronicle',
            arguments: { agentName: '枝镜测试', markdown: '## 概述\n完成首版。\n\n## 交付阶段\n- main：更新入口' }
        });
        assert.ok(!submitted.isError, JSON.stringify(submitted));
        const chronicle = JSON.parse(submitted.content[0].text);
        assert.ok(chronicle.id);
        assert.equal(chronicle.headSha, git('rev-parse', 'HEAD'));
        assert.equal(chronicle.source, 'mcp');

        const { commands, tools: panelTools } = registries;
        const refs = { base: 'main', target: 'feature/dsh' };
        checkCommand(await invoke(commands.get('bl-open')), { mode: 'tree', ...refs }, origin);
        checkCommand(await invoke(commands.get('bl-compare')), { mode: 'compare', surface: 'visual', ...refs }, origin);
        checkCommand(await invoke(commands.get('bl-diff'), 'main..feature/dsh /api-view?a=1&mode=tree'), {
            mode: 'compare', surface: 'code', codeDiffMode: 'plain', route: '/api-view?a=1&mode=tree', ...refs
        }, origin);
        checkCommand(await invoke(commands.get('bl-chronicle')), { mode: 'chronicle' }, origin);
        assert.equal((await invoke(commands.get('bl-compare'), 'main..missing')).kind, 'error');
        const tool = panelTools.get('branch_lens_panel');
        const exec = { signal: new AbortController().signal };
        const args = { action: 'backend_diff', repo, route: '/docs' };
        const result = await tool.execute(args, exec);
        assert.equal(tool.output.render(args, result)[0].text, result.text);
        assert.equal(new URL(result.url).searchParams.get('target'), 'feature/dsh');
        assert.equal(new URL(result.url).searchParams.get('route'), '/docs');
        await assert.rejects(tool.execute({ action: 'compare', route: '//evil.example' }, exec), /站内路径/);
        assert.throws(() => tool.execute({ action: 'compare', url: 'http://evil.example' }, exec), /无效的面板参数/);
        await writeFile(path.join(repo, 'working.txt'), '未提交变动');
        checkCommand(await invoke(commands.get('bl-compare')), { target: '__working__' }, origin);

        const browser = await connectOrStartDetached({ dataHome, host: 'browser' });
        assert.equal(browser.reused, true);
        assert.equal(browser.health.pid, health.pid);
        assert.equal(browser.port, health.port);
        assert.ok(!('stop' in browser));

        await ctx.fiber.dispose();
        assert.equal(webRoutes.size, 0);
        for (const name of ['mcpManager', 'commands', 'tools']) assert.equal(registries[name].size, 0);
        assert.deepEqual(registries.removed.sort(), [
            'bl-chronicle', 'bl-compare', 'bl-diff', 'bl-open', 'branch-lens', 'branch_lens_panel'
        ]);
        process.kill(health.pid, 0);
        assert.equal((await (await get('/api/health')).json()).pid, health.pid);
    } finally {
        const cleanup = await Promise.allSettled([client?.close(), ctx.fiber.dispose()]);
        try {
            const runtime = await readFile(runtimeFile, 'utf8').then(JSON.parse).catch(error => {
                if (error.code !== 'ENOENT') throw error;
            });
            if (runtime) {
                process.kill(runtime.pid, 'SIGTERM');
                await waitFor(() => stat(runtimeFile).then(() => false, error => {
                    if (error.code !== 'ENOENT') throw error;
                    return true;
                }), '临时守护进程未完成关闭');
            }
        } finally {
            await rm(root, { recursive: true, force: true });
        }
        const failed = cleanup.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
    }
});
