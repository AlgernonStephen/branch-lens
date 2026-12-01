import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate as immediate, setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { PNG } from 'pngjs';
import type { Browser } from 'playwright-core';
import { annotate } from '../ai/annotate.js';
import { capturePage, createCaptureBrowser } from '../ai/capture.js';
import { getChronicleExecutionTrace, listRepoTraceSessions } from '../ai/executionTrace.js';
import { TraceBuilder, traceText } from '../ai/executionTraceLog.js';
import { buildProjectChronicle } from '../ai/projectChronicle.js';
import { runResponsiveMatrix } from '../ai/responsiveMatrix.js';
import { cacheCodexIndex } from '../agent/codexSessions.js';
import { discoverCodexRollouts } from '../agent/codexSessionTurns.js';
import { repoConversationMatcher } from '../agent/conversationFiles.js';
import { TaskStore } from '../agent/taskStore.js';
import { createApp } from '../app.js';
import { terminateProcessTree } from '../core/processTree.js';
import { withRepoLock } from '../core/repoLock.js';
import { repoHash } from '../git/tree.js';
import { cleanRepoWorktreesUnlocked, waitPendingTrashCleanup, worktreeSlotPath, worktreeSlotsFile } from '../git/worktree.js';
import { InstancePool } from '../runner/pool.js';
import { spawnPreview } from '../runner/previewProcess.js';
import { chronicleCacheFile } from '../store/chronicleStore.js';
import { lookupChronicleNodeCache, updateChronicleNodeCache } from '../store/chronicleNodeCache.js';
import { deferred } from '../test/deferred.js';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import type { PreviewInstance, ProjectChronicle } from '../types.js';

async function fixture(t: TestContext) {
    const f = await reportFixture(t);
    testEnv(t, 'BRANCH_LENS_CODEX_HOME', path.join(f.dir, 'codex'));
    testEnv(t, 'BRANCH_LENS_DSH_HOME', path.join(f.dir, 'dsh'));
    testEnv(t, 'BRANCH_LENS_DISABLE_PREWARM', '1');
    return f;
}

function testApp(t: TestContext) {
    const server = createApp({ serverPort: 14950 });
    t.after(async () => {
        await server.closeChronicleEnrichment();
        await server.pool.dispose();
        await waitPendingTrashCleanup();
    });
    return server;
}

function installScript(script: string) {
    return `exec ${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`;
}

test('温槽匹配 SHA、依赖与 LRU，四槽复用且外删后可以重建', async t => {
    const f = await fixture(t);
    await f.write('package.json', '{}');
    await f.write('.gitignore', 'node_modules/\n');
    const shas: string[] = [];
    for (let index = 0; index < 5; index++) {
        await f.write('package-lock.json', JSON.stringify({ index }));
        shas.push(await f.commit(`依赖版本 ${index}`));
        await f.run('branch', `version-${index}`);
    }
    await f.write('extra.ts', 'export {}');
    const sixth = await f.commit('同锁文件的新提交');
    await f.run('branch', 'same-lock', sixth);
    const pool = new InstancePool(undefined, [], undefined, async () => { throw new Error('测试结束启动'); });
    t.after(() => pool.dispose());
    const options = { waitReady: true, config: {
        devCommand: 'node dev.mjs', installCommand: installScript("require('node:fs').mkdirSync('node_modules',{recursive:true})")
    } };
    let installs = 0;
    const start = (ref: string) => pool.start(f.repo, ref, { ...options, hooks: { onInstallStart: () => { installs++; } } });
    for (let index = 0; index < 4; index++) {
        assert.equal((await start(`version-${index}`)).worktreePath, worktreeSlotPath(f.repo, `slot-${index}`));
    }
    const trace = path.join(f.dir, 'git-trace');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    assert.equal((await start('version-0')).worktreePath, worktreeSlotPath(f.repo, 'slot-0'));
    assert.doesNotMatch(await fs.readFile(trace, 'utf8'), /"argv":\[[^\n]*(?:"checkout"|"clean")/);
    assert.equal(installs, 4);
    assert.equal((await start('version-4')).worktreePath, worktreeSlotPath(f.repo, 'slot-1'));
    assert.equal((await start('same-lock')).worktreePath, worktreeSlotPath(f.repo, 'slot-1'));
    assert.equal(installs, 5);
    assert.equal(await f.run('-C', worktreeSlotPath(f.repo, 'slot-1'), 'rev-parse', 'HEAD'), sixth);
    const persisted = JSON.parse(await fs.readFile(worktreeSlotsFile(f.repo), 'utf8'));
    assert.equal(persisted['slot-0'].sha, shas[0]);
    assert.equal(persisted['slot-1'].ref, 'same-lock');
    await pool.dispose();
    const restored = new InstancePool(undefined, [], undefined, async () => { throw new Error('测试结束启动'); });
    t.after(() => restored.dispose());
    assert.equal((await restored.start(f.repo, 'same-lock', options)).worktreePath, worktreeSlotPath(f.repo, 'slot-1'));
    await fs.rm(worktreeSlotPath(f.repo, 'slot-1'), { recursive: true, force: true });
    assert.equal((await restored.start(f.repo, 'same-lock', options)).worktreePath, worktreeSlotPath(f.repo, 'slot-1'));
    assert.equal((await f.run('worktree', 'list', '--porcelain')).split('\n')
        .filter(line => line === `worktree ${worktreeSlotPath(f.repo, 'slot-1')}`).length, 1);
    assert.deepEqual((await fs.readdir(path.dirname(worktreeSlotPath(f.repo, 'slot-0')))).sort(),
        ['slot-0', 'slot-1', 'slot-2', 'slot-3']);
});

test('预热开关与取消可控，安装时不持仓库锁且取消后安装进程已退出', async t => {
    const f = await fixture(t);
    await f.write('package.json', '{}');
    await f.commit('可预热项目');
    await fs.mkdir(path.join(f.repo, 'node_modules'));
    const pool = new InstancePool();
    t.after(() => pool.dispose());
    t.mock.timers.enable({ apis: ['setTimeout'] });
    pool.schedulePrewarm(f.repo);
    t.mock.timers.tick(900);
    assert.equal(await fs.stat(worktreeSlotsFile(f.repo)).then(() => true, () => false), false);

    delete process.env.BRANCH_LENS_DISABLE_PREWARM;
    const pidFile = path.join(f.dir, '安装进程');
    try {
        pool.schedulePrewarm(f.repo, { installCommand: installScript(
            `const fs = require('node:fs'); require('node:net').createServer().listen(0, '127.0.0.1', () => fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)));`
        ) });
        t.mock.timers.tick(800);
        t.mock.timers.reset();
        let pid = 0;
        const deadline = Date.now() + 5000;
        while (!pid && Date.now() < deadline) {
            pid = Number(await fs.readFile(pidFile, 'utf8').catch(() => ''));
            if (!pid) await delay(10, undefined, { ref: false });
        }
        assert.ok(pid, '预热必须启动安装进程');
        await withRepoLock(f.repo, async () => { process.kill(pid, 0); });
        await pool.cancelPrewarm(f.repo);
        assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
        await pool.dispose();
    } finally {
        await pool.dispose();
    }
});

test('清理路由同盘移走工作树并一次 prune，后台等待递归删除和历史垃圾', async t => {
    const f = await fixture(t);
    const { app, store, pool } = testApp(t);
    await store.select(f.repo);
    for (const ref of ['a', 'b', 'c', 'd']) {
        await f.write(ref + '.txt', ref);
        await f.commit('新增 ' + ref);
        await f.run('branch', ref);
        await pool.start(f.repo, ref, { waitReady: true });
    }
    // 没有启动命令的仓库也留下可以复用的四个目录。
    const trash = path.join(path.dirname(worktreeSlotsFile(f.repo)), '.trash');
    await fs.mkdir(path.join(trash, '历史残留'), { recursive: true });
    const trace = path.join(f.dir, 'git-trace');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    const release = deferred();
    const rm = fs.rm;
    t.mock.method(fs, 'rm', async (file: Parameters<typeof fs.rm>[0], options: Parameters<typeof fs.rm>[1]) => {
        if (typeof file === 'string' && file.startsWith(trash + path.sep)) await release.promise;
        return rm(file, options);
    });
    try {
        const result = await app.request('/api/worktrees/clean', { method: 'POST' });
        assert.equal(result.status, 200);
        assert.deepEqual(await result.json(), { cleaned: 4 });
        assert.deepEqual(await fs.readdir(path.dirname(worktreeSlotPath(f.repo, 'slot-0'))), []);
        assert.equal((await fs.readdir(trash)).filter(name => /^slot-\d-/.test(name)).length, 4);
        assert.ok((await fs.readdir(trash)).includes('历史残留'));
        const lines = (await fs.readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
        assert.equal(lines.filter(row => row.event === 'start' && row.argv.includes('prune')).length, 1);
        assert.doesNotMatch(await f.run('worktree', 'list', '--porcelain'), /slot-[0-3]/);
    } finally {
        release.resolve();
        await waitPendingTrashCleanup();
    }
    assert.deepEqual(await fs.readdir(trash), []);
});

test('工作树 rename 遇权限问题时向上抛出并保留源目录', async t => {
    const f = await fixture(t);
    const slot = worktreeSlotPath(f.repo, 'slot-0');
    await fs.mkdir(slot, { recursive: true });
    const rename = fs.rename;
    for (const code of ['EACCES', 'EPERM']) {
        const mock = t.mock.method(fs, 'rename', async (source: Parameters<typeof fs.rename>[0], target: Parameters<typeof fs.rename>[1]) => {
            if (source === slot) throw Object.assign(new Error('无权移动工作树'), { code });
            return rename(source, target);
        });
        await assert.rejects(withRepoLock(f.repo, () => cleanRepoWorktreesUnlocked(f.repo)), { code });
        assert.equal((await fs.stat(slot)).isDirectory(), true);
        mock.mock.restore();
    }
});

test('就绪行与提前退出均唤醒未走完的探活退避', { timeout: 10_000 }, async t => {
    const f = await fixture(t);
    for (const exits of [false, true]) {
        let canRespond = false, probes = 0;
        const get = t.mock.method(http, 'get', (_opts: object, cb: (response: { resume(): void }) => void) => {
            probes++;
            const request = Object.assign(new EventEmitter(), { setTimeout() {} });
            queueMicrotask(() => {
                if (canRespond) cb({ resume() {} });
                else request.emit('close');
            });
            return request;
        });
        const name = exits ? 'exit' : 'ready';
        const script = `const fs = require('node:fs'); const name = ${JSON.stringify(name)};
            const emit = () => { if (!fs.existsSync(name)) return; ${exits ? 'process.exit(7)' :
                "console.log('\\x1b[32mLocal:   http://localhost:12345\\x1b[0m')"}; };
            fs.watch('.', (_event, file) => { if (file === name) emit(); }); emit();`;
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const proc = spawnPreview(f.repo, 12345, { command: process.execPath, args: ['-e', script], shell: false },
            () => { canRespond = true; }, () => {});
        try {
            const pending = proc.waitReady(new AbortController().signal);
            const outcome = exits ? assert.rejects(pending, /预览进程已退出/) : pending;
            await immediate();
            assert.equal(probes, 1);
            for (const [index, interval] of [50, 100, 200].entries()) {
                t.mock.timers.tick(interval - 1);
                assert.equal(probes, index + 1);
                t.mock.timers.tick(1);
                await immediate();
                assert.equal(probes, index + 2);
            }
            await f.write(name, '');
            await outcome;
            assert.equal(probes, exits ? 4 : 5);
        } finally {
            t.mock.timers.reset();
            get.mock.restore();
            await terminateProcessTree(proc.pid);
        }
    }
});

test('切仓立即清空实例，关闭服务等待已分离的启动任务且无旧实例事件', async t => {
    const f = await fixture(t);
    const { app, store, pool, bus } = testApp(t);
    await store.select(f.repo);
    const next = path.join(f.dir, 'next');
    await f.run('clone', '-q', '--', f.repo, next);
    const started = deferred(), release = deferred();
    const old = pool.start(f.repo, 'main', { waitReady: true,
        config: { devCommand: 'node dev.mjs' }, hooks: { onInstallStart() {
            started.resolve();
            return release.promise;
        } } });
    await started.promise;
    const events: string[] = [];
    const unsubscribe = bus.subscribe(event => { if (event.type === 'instance:update') events.push(event.type); });
    try {
        const response = await app.request('/api/repo/select', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repoPath: next })
        });
        assert.equal(response.status, 200, await response.clone().text());
        assert.deepEqual(await (await app.request('/api/instances')).json(), {});
        let disposed = false;
        const closing = pool.dispose().then(() => { disposed = true; });
        await immediate();
        assert.equal(disposed, false);
        release.resolve();
        await Promise.all([closing, old]);
        assert.deepEqual(events, []);
    } finally {
        unsubscribe();
        release.resolve();
        await old;
    }
});

test('历程复用热树与轻量指纹，裁剪节点和 Markdown 导出保留完整缓存', async t => {
    const f = await fixture(t);
    const { app, store, taskStore } = testApp(t);
    await store.select(f.repo);
    await store.update({ ai: { provider: 'none', autoAnalyzeNewBranches: false } });
    await app.request('/api/repo/tree');
    const trace = path.join(f.dir, 'git-trace');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    const route = '/api/repo/chronicle?granularity=requirement';
    const load = async (query = '') => {
        const response = await app.request(route + query);
        assert.equal(response.status, 200, await response.clone().text());
        return await response.json() as ProjectChronicle;
    };
    const first = await load();
    assert.doesNotMatch(await fs.readFile(trace, 'utf8'), /%\(subject\)/, '首次生成也应复用已有树拓扑');
    const hit = await buildProjectChronicle(f.repo, store, taskStore, false, 'requirement', {
        getTree: async () => assert.fail('历程热读不应读取树')
    });
    assert.equal(hit.cached, true);
    assert.equal(hit.fingerprint, first.fingerprint);

    const cache = chronicleCacheFile(f.repo, 'requirement');
    const long = '😀'.repeat(1250);
    const markdown = '# 完整内容\n' + '项目证据'.repeat(3300);
    const node = first.nodes[0];
    node.requirementOrigin = long;
    node.requirementMeta = { ...node.requirementMeta!, userPrompt: long, outcomeSummary: node.summary };
    node.evidence.reportMarkdown = '报告'.repeat(1300);
    await fs.writeFile(cache, JSON.stringify({ ...first, fullMarkdown: markdown }));
    const compact = await load('&omitMarkdown=1');
    assert.equal(compact.fullMarkdown, '');
    assert.equal(compact.nodes[0].requirementOrigin, '😀'.repeat(1200) + '…');
    assert.equal(compact.nodes[0].requirementMeta?.userPrompt, '');
    assert.equal(compact.nodes[0].requirementMeta?.outcomeSummary, undefined);
    assert.equal(compact.nodes[0].evidence.reportMarkdown, '报告'.repeat(1000) + '…');
    assert.ok(Buffer.byteLength(JSON.stringify(compact)) < Buffer.byteLength(JSON.stringify({ ...first, fullMarkdown: markdown })) / 4);
    const full = await load();
    assert.deepEqual(full.nodes[0], node);
    assert.equal(full.fullMarkdown, markdown);
    const exported = await app.request('/api/repo/chronicle/markdown?granularity=requirement');
    assert.deepEqual(await exported.json(), { markdown });
    const invalid = await app.request('/api/repo/chronicle/markdown?granularity=other');
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: '历程粒度必须为 branch、requirement 或 commit' });
    await fs.rm(cache);
    assert.notEqual((await load()).fullMarkdown, markdown);
});

test('节点缓存热读不立即改盘，外部改写和删除取消旧防抖快照', async t => {
    const f = await fixture(t);
    const file = path.join(f.home, 'nodes.json');
    const key = 'a'.repeat(64);
    const original = { title: '更新项目界面', summary: '旧内容', improvements: [] };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await updateChronicleNodeCache(file, new Map([[key, original]]));
    const initial = await fs.readFile(file, 'utf8');
    assert.equal((await lookupChronicleNodeCache(file, [key])).get(key)?.summary, '旧内容');
    assert.equal(await fs.readFile(file, 'utf8'), initial);
    const external = JSON.stringify({ [key]: { ...original, summary: '外部版本', lastUsedAt: 1 } });
    await fs.writeFile(file, external);
    assert.equal((await lookupChronicleNodeCache(file, [key])).get(key)?.summary, '外部版本');
    assert.equal(await fs.readFile(file, 'utf8'), external);
    await fs.rm(file);
    assert.equal((await lookupChronicleNodeCache(file, [key])).size, 0);
    t.mock.timers.tick(250);
    await assert.rejects(fs.readFile(file), { code: 'ENOENT' });
    await updateChronicleNodeCache(file, new Map([[key, { ...original, summary: '立即持久化' }]]));
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8'))[key].summary, '立即持久化');
});

test('无提交 DSH 工作区同样可导出完整历程 Markdown', async t => {
    const f = await fixture(t);
    const { app, store } = testApp(t);
    await store.update({ ai: { provider: 'none' } });
    const workspace = path.join(f.dir, 'workspace');
    await fs.mkdir(workspace);
    const source = path.join(process.env.BRANCH_LENS_DSH_HOME!, 'sessions', 'session.jsonl');
    await fs.mkdir(path.dirname(source), { recursive: true });
    const prompt = '整理无提交工作区的原始需求';
    await fs.writeFile(source, [
        { type: 'session', id: 'workspace', cwd: workspace, createdAt: 1 },
        { type: 'user/message', time: 2, data: { message: prompt } }
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    const selected = await app.request('/api/repo/dsh-context', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cwd: workspace, sessionId: 'workspace' }) });
    assert.equal(selected.status, 200, await selected.clone().text());
    const exportUrl = '/api/repo/chronicle/markdown?granularity=requirement';
    const response = await app.request(exportUrl);
    assert.equal(response.status, 200);
    assert.match((await response.json() as { markdown: string }).markdown, new RegExp(prompt));
});

test('不同 matcher 共用规范化 cwd 缓存，临时非仓库初始化后立即识别', async t => {
    const f = await fixture(t);
    const nested = path.join(f.repo, 'nested');
    await fs.mkdir(nested);
    const unrelated = path.join(f.dir, 'outside');
    await fs.mkdir(unrelated);
    const trace = path.join(f.dir, 'git-trace');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    assert.equal(await (await repoConversationMatcher(f.repo))(nested), true);
    await fs.writeFile(trace, '');
    assert.equal(await (await repoConversationMatcher(f.repo))(nested + path.sep), true);
    assert.doesNotMatch(await fs.readFile(trace, 'utf8'), /--git-common-dir/);
    assert.equal(await (await repoConversationMatcher(unrelated))(f.repo), false);
    await f.run('-C', unrelated, 'init', '-q');
    const outsideNested = path.join(unrelated, 'nested');
    await fs.mkdir(outsideNested);
    await f.run('-C', outsideNested, 'init', '-q');
    assert.equal(await (await repoConversationMatcher(unrelated))(outsideNested), false);
});

function codexRows(id: string, cwd: string, prompt: string) {
    return [
        { type: 'session_meta', payload: { id, cwd } },
        { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] } }
    ].map(row => JSON.stringify(row)).join('\n') + '\n';
}

test('Codex 索引缓存追踪 DB 和 WAL 版本，空仓只检查索引且指定 ID 回退验证日志', async t => {
    const f = await fixture(t);
    const dbPath = path.join(f.dir, 'test.sqlite');
    await fs.writeFile(dbPath, '索引版本一');
    const load = t.mock.fn(async () => ({ rows: [] }));
    const read = cacheCodexIndex(load);
    const first = await read(dbPath);
    assert.equal(await read(dbPath), first);
    assert.equal(load.mock.callCount(), 1);
    await fs.writeFile(dbPath + '-wal', '尚未 checkpoint');
    assert.notEqual(await read(dbPath), first);
    await fs.writeFile(dbPath, '索引版本二');
    await read(dbPath);
    assert.equal(load.mock.callCount(), 3);

    const home = process.env.BRANCH_LENS_CODEX_HOME!;
    await fs.mkdir(path.join(home, 'sessions'), { recursive: true });
    await fs.writeFile(path.join(home, 'sessions', 'not-indexed.jsonl'), codexRows('not-indexed', f.repo, '检查新的会话'));
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(path.join(home, 'state_1.sqlite'));
    try {
        db.exec('CREATE TABLE threads (id TEXT, cwd TEXT, rollout_path TEXT)');
        db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run('outside', f.dir, 'sessions/not-indexed.jsonl');
        const matches = await repoConversationMatcher(f.repo);
        assert.deepEqual(await discoverCodexRollouts(matches), []);
        assert.deepEqual(await discoverCodexRollouts(matches), []);
        assert.equal((await discoverCodexRollouts(matches, 'not-indexed'))[0]?.session.id, 'not-indexed');
    } finally {
        db.close();
    }
});

test('已知轨迹详情直达并复用解析结果，文件重写或软链替换时重验', async t => {
    const f = await fixture(t);
    const tasks = new TaskStore();
    const list = t.mock.method(tasks, 'list');
    const dir = path.join(process.env.BRANCH_LENS_CODEX_HOME!, 'sessions');
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, 'rollout.jsonl');
    await fs.writeFile(file, codexRows('known', f.repo, '首条消息'));
    assert.equal((await listRepoTraceSessions(f.repo, tasks)).sessions[0]?.id, 'known');
    const query = { source: 'codex', sessionId: 'known' };
    const first = await getChronicleExecutionTrace(f.repo, tasks, query);
    assert.ok(first.trace);
    assert.equal((await getChronicleExecutionTrace(f.repo, tasks, query)).trace, first.trace);
    assert.equal(list.mock.callCount(), 1);
    await fs.writeFile(file, codexRows('known', f.repo, '文件改写以后的消息'));
    const updated = await getChronicleExecutionTrace(f.repo, tasks, query);
    assert.equal(updated.trace?.steps[0].previewText, '文件改写以后的消息');
    assert.notEqual(updated.trace, first.trace);
    assert.equal(list.mock.callCount(), 1);
    const outside = path.join(f.dir, 'external.jsonl');
    await fs.rename(file, outside);
    await fs.symlink(outside, file);
    assert.equal((await getChronicleExecutionTrace(f.repo, tasks, query)).trace, null);
});

test('轨迹保留最后 600 步且延迟序列化被淘汰的大字段，截断边界脱敏', async t => {
    await fixture(t);
    const cipher = '内部内容'.repeat(5000);
    const clipped = traceText('甲'.repeat(15990) + ' encrypted_content="' + cipher + '"');
    assert.equal(clipped?.length, 16000);
    assert.doesNotMatch(clipped!, /encrypted_content|内部内容|"/);
    const builder = new TraceBuilder({ source: 'codex', sessionId: 'ring', title: '' });
    builder.add('user', '用户输入', undefined, { previewText: '保留首条标题' });
    let serialized = 0;
    builder.toolCall('old', '工具', { toJSON() { serialized++; return '被淘汰的调用'; } });
    for (let index = 0; index < 600; index++) {
        const step = builder.add('assistant', '响应', undefined, { previewText: '结果' })!;
        if (index === 599) step.tokens = { inputTokens: 4 };
    }
    const trace = builder.build();
    assert.equal(serialized, 0);
    assert.equal(trace.title, '保留首条标题');
    assert.equal(trace.truncated, true);
    assert.equal(trace.steps.length, 600);
    assert.equal(trace.steps[0].id, '3');
    assert.equal(trace.steps[599].stepIndex, 602);
    assert.deepEqual(trace.summary.tokens, { inputTokens: 4 });
});

test('双端启动和截图均并行，矩阵执行保序', async t => {
    const f = await fixture(t);
    const { pool, store } = testApp(t);
    await store.select(f.repo);
    await f.run('branch', 'base');
    await f.write('view.ts', 'export {}');
    await f.commit('更新页面');
    const startGate = deferred();
    let started = 0;
    t.mock.method(pool, 'start', async (_repo: string, ref: string) => {
        if (++started === 2) startGate.resolve();
        await startGate.promise;
        return { ref, status: 'ready', previewUrl: 'http://127.0.0.1:' + (ref === 'base' ? 17001 : 17002) } as PreviewInstance;
    });
    const captureGate = deferred();
    const png = PNG.sync.write(new PNG({ width: 8, height: 8 }));
    const capture = t.mock.fn(async () => {
        if (capture.mock.callCount() === 1) captureGate.resolve();
        await captureGate.promise;
        return { png, dom: [] };
    });
    const input = { baseRef: 'base', targetRef: 'main', skipAi: true };
    const annotation = await annotate(f.repo, pool, store, input, () => {}, undefined, capture);
    assert.equal(started, 2);
    assert.equal(capture.mock.callCount(), 2);
    assert.deepEqual(annotation.changedFiles.map(file => file.path), ['view.ts']);
    const third = deferred();
    let active = 0, peak = 0, calls = 0;
    const matrix = await runResponsiveMatrix(f.repo, pool, store, { ...input, routes: ['/slow', '/fast'] },
        () => {}, undefined, async (_root, _pool, _store, options) => {
            const call = ++calls;
            peak = Math.max(peak, ++active);
            if (call === 1) await third.promise;
            else if (call === 3) third.resolve();
            await immediate();
            active--;
            return { ...annotation, summary: String(call), route: options.route! };
        });
    assert.equal(peak, 3);
    assert.deepEqual(matrix.cells.map(cell => [cell.route, cell.viewport.id]), [
        ['/slow', 'mobile'], ['/slow', 'tablet'], ['/slow', 'desktop'],
        ['/fast', 'mobile'], ['/fast', 'tablet'], ['/fast', 'desktop']
    ]);
    assert.deepEqual(matrix.cells.map(cell => cell.status === 'ok' && cell.annotation?.summary), ['1', '2', '3', '4', '5', '6']);
});

test('同源同会话复用截图 context，各页面设视口，空闲后回收浏览器', async t => {
    await fixture(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const events = new EventEmitter();
    let contexts = 0, pageCloses = 0, contextCloses = 0, browserCloses = 0;
    const viewports: number[] = [];
    const browser = {
        once: events.once.bind(events), isConnected: () => true,
        async close() { browserCloses++; events.emit('disconnected'); },
        async newContext() {
            contexts++;
            return {
                async close() { contextCloses++; }, async addCookies() {},
                async newPage() {
                    return {
                        async setViewportSize(viewport: { width: number }) { viewports.push(viewport.width); },
                        async close() { pageCloses++; }, async goto() {},
                        async waitForLoadState(state: string, opts: { timeout: number }) {
                            assert.deepEqual([state, opts.timeout], ['networkidle', 2500]);
                        },
                        async waitForTimeout(ms: number) { assert.equal(ms, 120); },
                        async evaluate() { return []; }, async screenshot() { return Buffer.alloc(0); }
                    };
                }
            };
        }
    } as unknown as Browser;
    const browsers = createCaptureBrowser(async () => browser, { reuseContexts: true, idleTimeoutMs: 1_000 });
    const origin = 'http://127.0.0.1:17501';
    const auth = { cookies: { mode: 'light' }, localStorage: {}, sessionStorage: {}, updatedAt: '' };
    try {
        await Promise.all([capturePage(origin, '/', { width: 360, height: 800 }, auth, browsers),
            capturePage(origin, '/second', { width: 800, height: 600 }, auth, browsers)]);
        assert.equal(contexts, 1);
        assert.deepEqual(viewports.sort((a, b) => a - b), [360, 800]);
        assert.equal(pageCloses, 2);
        assert.equal(contextCloses, 0);
        t.mock.timers.tick(999);
        assert.equal(browserCloses, 0);
        t.mock.timers.tick(1);
        await immediate();
        assert.equal(browserCloses, 1);
        assert.equal(contextCloses, 1);
    } finally {
        await browsers.close();
    }
});

test('大 JSON gzip 解压一致，SSE 首个心跳和 PNG 均跳过压缩', async t => {
    const f = await fixture(t);
    const { app, store } = testApp(t);
    await store.select(f.repo);
    await store.update({ ai: { provider: 'none' } });
    const route = '/api/repo/chronicle';
    const initial = await (await app.request(route)).json() as ProjectChronicle;
    await fs.writeFile(chronicleCacheFile(f.repo), JSON.stringify({
        ...initial, fullMarkdown: '可压缩的数据'.repeat(2500)
    }));
    const expected = await (await app.request(route)).json();
    const headers = { 'Accept-Encoding': 'gzip' };
    const json = await app.request(route, { headers });
    assert.equal(json.headers.get('content-encoding'), 'gzip');
    assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(await json.arrayBuffer())).toString()), expected);

    const controller = new AbortController();
    const events = await app.request('/api/events', { headers, signal: controller.signal });
    assert.equal(events.headers.get('content-encoding'), null);
    const stream = events.body!.getReader();
    try {
        assert.equal(Buffer.from((await stream.read()).value!).toString(), ': 心跳\n\n');
    } finally {
        controller.abort();
        await stream.cancel();
    }

    const key = repoHash(f.repo);
    const file = path.join(f.home, 'cache', key, 'fixture', 'diff.png');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, Buffer.alloc(4096));
    const asset = '/api/assets/cache/' + key + '/fixture/diff.png';
    const original = await app.request(asset);
    const png = await app.request(asset, { headers });
    assert.equal(png.headers.get('content-encoding'), null);
    assert.ok(original.headers.get('etag'));
    assert.equal(png.headers.get('etag'), original.headers.get('etag'));
    assert.deepEqual(Buffer.from(await png.arrayBuffer()), Buffer.alloc(4096));
});
