import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createApp } from '../../app.js';
import { buildProjectChronicle } from '../../ai/projectChronicle.js';
import { TraceBuilder, traceText } from '../../ai/executionTraceLog.js';
import { ConfigStore } from '../../store/configStore.js';
import { reportFixture, testEnv } from '../../test/reportFixture.js';
import { LOCAL_SESSION_SOURCES, type AppConfigResponse, type ExecutionTraceResponse, type TraceSessionsResponse } from '../../types.js';
import { repoConversationMatcher } from '../conversationFiles.js';
import { discoverDshConversations } from '../dshSessions.js';
import { sanitizeTurn } from './redact.js';
import {
    detectAllSessionSources, discoverAllTraceSessions, getEnabledSessionProviders, getSessionProvider, listSessionProviders,
    normalizeSessionSources, readAllChronicleTurns, registerSessionProvider, SESSION_PROVIDER_METADATA
} from './registry.js';
import { isSqliteSupported, withReadOnlySqlite, type ReadOnlySqliteDb } from './sqliteReadOnly.js';
import type { ConversationTurn, LocalSessionSource, SessionProvider } from './types.js';

async function fixture(t: TestContext) {
    const f = await reportFixture(t);
    const codex = path.join(f.dir, 'codex');
    testEnv(t, 'BRANCH_LENS_CODEX_HOME', codex);
    testEnv(t, 'BRANCH_LENS_DSH_HOME', path.join(f.dir, 'dsh'));
    const server = createApp({ serverPort: 14950 });
    await server.taskRunner.ensureRecovered();
    t.after(server.closeChronicleEnrichment);
    await server.store.select(f.repo);
    await server.store.update({ ai: { provider: 'none' } });
    const put = (body: unknown) => server.app.request('/api/config', {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    return { ...f, ...server, codex, put };
}

test('九项开关默认开启，配置增量合并、并发更新与非法输入均在 HTTP 边界验证', async t => {
    const f = await fixture(t);
    assert.deepEqual(Object.keys(normalizeSessionSources()), [...LOCAL_SESSION_SOURCES]);
    assert.ok(Object.values(normalizeSessionSources()).every(Boolean));
    assert.deepEqual(listSessionProviders().map(p => p.id), [...LOCAL_SESSION_SOURCES]);
    const get = async () => (await (await f.app.request('/api/config')).json()) as AppConfigResponse;
    const initial = await get();
    assert.deepEqual(initial.sessionSources, normalizeSessionSources());
    assert.deepEqual(initial.sessionSourceStatuses.map(s => s.id), [...LOCAL_SESSION_SOURCES]);
    assert.ok(initial.sessionSourceStatuses.every(s => s.enabled && !s.detected && s.detectedPath === null && s.description));
    await assert.rejects(stat(f.codex), { code: 'ENOENT' });
    await mkdir(f.codex);
    assert.equal((await f.put({ sessionSources: { codex: false, orca: false } })).status, 200);
    const changed = await get();
    const status = changed.sessionSourceStatuses[0];
    assert.deepEqual([status.storageKind, status.enabled, status.detected, status.detectedPath], ['mixed', false, true, f.codex]);
    assert.equal(changed.sessionSourceStatuses.find(s => s.id === 'orca')?.detected, false);
    const writes = await Promise.all([
        f.put({ sessionSources: { dsh: false } }), f.put({ sessionSources: { cursor: false, orca: true } })
    ]);
    assert.deepEqual(writes.map(r => r.status), [200, 200]);
    const expected = { codex: false, dsh: false, cursor: false, orca: true };
    const before = await readFile(path.join(f.home, 'config.json'), 'utf8');
    assert.deepEqual((await new ConfigStore().read()).sessionSources, expected);
    assert.deepEqual((await get()).sessionSources, normalizeSessionSources(expected));
    for (const bad of [null, [], { unknown: true }, { constructor: false }, { dsh: 'false' }, { cursor: null, orca: false }]) {
        const response = await f.put({ sessionSources: bad });
        assert.equal(response.status, 400);
        assert.match(await response.text(), /会话来源/);
    }
    assert.equal(await readFile(path.join(f.home, 'config.json'), 'utf8'), before);
});

test('SQLite 只读查询、关闭连接、锁和外部坏库降级，保留 SQL 与调用方错误', async t => {
    const dir = await mkdtemp(path.join(tmpdir(), 'branch-lens-provider-db-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'sessions.sqlite');
    const query = (db: ReadOnlySqliteDb) => db.prepare('SELECT name FROM sessions').get()?.name;
    assert.equal(await withReadOnlySqlite(file, query), undefined);
    assert.deepEqual(await readdir(dir), []);
    if (!await isSqliteSupported()) return;
    await writeFile(file, '损坏的索引');
    assert.equal(await withReadOnlySqlite(file, query), undefined);
    await rm(file);
    const { DatabaseSync } = await import('node:sqlite');
    const writer = new DatabaseSync(file);
    try {
        writer.exec("CREATE TABLE sessions(name TEXT); INSERT INTO sessions VALUES ('第一轮')");
        let connection: ReadOnlySqliteDb | undefined;
        assert.equal(await withReadOnlySqlite(file, db => { connection = db; return query(db); }), '第一轮');
        assert.throws(() => connection!.prepare('SELECT 1'), /closed|open/i);
        await assert.rejects(withReadOnlySqlite(file, db => db.prepare("INSERT INTO sessions VALUES ('修改')").get()), /readonly/i);
        assert.equal(await withReadOnlySqlite(file, db => db.prepare('SELECT * FROM missing').all()), undefined);
        await assert.rejects(withReadOnlySqlite(file, db => db.prepare('SELEC typo').all()), /syntax/i);
        await assert.rejects(withReadOnlySqlite(file, () => { throw new TypeError('调用错误'); }), TypeError);
        writer.exec('BEGIN EXCLUSIVE');
        assert.equal(await withReadOnlySqlite(file, query), undefined);
        writer.exec('ROLLBACK');
        writer.exec("PRAGMA journal_mode=WAL; INSERT INTO sessions VALUES ('WAL 中的新轮次')");
        const snapshot = () => Promise.all([file, file + '-wal', file + '-shm'].map(async f =>
            [await readFile(f), (await stat(f, { bigint: true })).mtimeNs]));
        const before = await snapshot();
        assert.equal(await withReadOnlySqlite(file, db => db.prepare('SELECT count(*) AS n FROM sessions').get()?.n), 2);
        assert.deepEqual(await snapshot(), before);
    } finally { writer.close(); }
    assert.equal(await withReadOnlySqlite(file, query), '第一轮');
    assert.deepEqual(await readdir(dir), ['sessions.sqlite']);
});

const samples = [
    'sk-' + 'a'.repeat(32), 'sk-ant-' + 'A_0-'.repeat(8), 'AIza' + 'g'.repeat(30),
    'ghp_' + 'b'.repeat(25), 'gho_' + 'c'.repeat(25), 'npm_' + 'n'.repeat(25),
    'github_pat_' + 'd'.repeat(25), 'xoxb-' + '9a-'.repeat(8),
    'Bearer ' + 'X'.repeat(24), 'API_KEY=example-fixture-123', 'SECRET=example-fixture-123',
    'TOKEN=example-fixture-123', 'PASSWORD=example-fixture-123', '"encrypted_content":"example-fixture-123"'
];
const turn: ConversationTurn = { id: 'shared:1', sessionId: 'shared', timestamp: '2026-12-01T00:00:00Z', userPrompt: '测试轮次' };

test('全部凭证规则在提问、结论、标题和轨迹中一致，长原话完整保留', () => {
    for (const sample of samples) {
        const prompt = '保留原话 '.repeat(5000) + sample + ' 完毕';
        const clean = sanitizeTurn({ ...turn, userPrompt: prompt, outcomeSummary: sample, sessionTitle: sample });
        assert.equal(clean.userPrompt, prompt.replace(sample, '[REDACTED]'));
        assert.equal(clean.outcomeSummary, '[REDACTED]');
        assert.equal(clean.sessionTitle, traceText(sample));
    }
});

function stub(id: LocalSessionSource, overrides: Partial<SessionProvider>): SessionProvider {
    return {
        id, ...SESSION_PROVIDER_METADATA[id], cacheKey: () => id,
        detectLocalHome: async () => ({ detected: false, detectedPath: null }),
        readChronicleTurns: async () => [], discoverTraceSessions: async () => [], ...overrides
    };
}

test('注册顺序、缓存签名和短期探测复用，来源 I/O 故障隔离且程序错误上抛', async t => {
    let root = 'a';
    const detect = t.mock.fn(async () => ({ detected: true, detectedPath: root }));
    const healthy = stub('cursor', {
        cacheKey: () => root, detectLocalHome: detect, readChronicleTurns: async () => [turn],
        discoverTraceSessions: async () => [{ source: 'cursor', sessionId: 'shared', version: 'v1', readTrace: async () => undefined }]
    });
    const fail = async () => { throw Object.assign(new Error('存储不可读'), { code: 'EIO' }); };
    t.after(registerSessionProvider(healthy));
    t.after(registerSessionProvider(stub('claude-code', { readChronicleTurns: fail, discoverTraceSessions: fail, detectLocalHome: fail })));
    const switches = { codex: false, dsh: false, antigravity: false, 'gemini-cli': false, 't3-code': false, opencode: false, orca: false };
    assert.deepEqual(getEnabledSessionProviders(switches).map(p => p.id), ['claude-code', 'cursor']);
    assert.equal(getSessionProvider('cursor'), healthy);
    assert.deepEqual(await readAllChronicleTurns(async () => true, switches), [
        { source: 'claude-code', turns: [] }, { source: 'cursor', turns: [turn] }
    ]);
    assert.deepEqual((await discoverAllTraceSessions(async () => true, switches)).map(h => h.source), ['cursor']);
    await Promise.all([detectAllSessionSources(switches), detectAllSessionSources(switches)]);
    assert.equal(detect.mock.callCount(), 1);
    root = 'b';
    const status = await detectAllSessionSources(switches);
    assert.equal(status.find(s => s.id === 'cursor')?.detectedPath, 'b');
    assert.equal(detect.mock.callCount(), 2);
    await detectAllSessionSources({ ...switches, cursor: false });
    assert.equal(detect.mock.callCount(), 3);
    const undo = registerSessionProvider(stub('orca', { readChronicleTurns: async () => { throw new TypeError('内部错误'); } }));
    try { await assert.rejects(readAllChronicleTurns(async () => true, { ...switches, orca: true }), TypeError); }
    finally { undo(); }
});

test('新注册来源按仓库参与提交关联、同 ID 详情与缓存，并响应开关、版本和数据根变化', async t => {
    const f = await fixture(t);
    await mkdir(path.join(f.codex, 'sessions'), { recursive: true });
    await writeFile(path.join(f.codex, 'sessions', 'shared.jsonl'), [
        { type: 'session_meta', payload: { id: 'shared', cwd: f.repo } },
        { type: 'event_msg', timestamp: turn.timestamp, payload: { type: 'user_message', message: 'Codex 提问' } }
    ].map(row => JSON.stringify(row)).join('\n'));
    const secret = samples[2];
    let root = '工具数据目录一', version = '1', prompt = 'REQ-051 新来源 ' + secret;
    const started = new Date(Date.now() - 10_000).toISOString();
    await f.write('src/session.ts', 'export const session = true;');
    const sha = await f.commit('feat: REQ-051 新对话来源');
    const read = t.mock.fn(async (detail: boolean) => {
        assert.equal(detail, true, '发现阶段已有摘要');
        const builder = new TraceBuilder({ source: 'cursor', sessionId: 'shared', title: '本地对话' });
        builder.add('user', '提问', started);
        const trace = builder.build();
        trace.steps[0].previewText = prompt;
        return { meta: { id: 'shared', source: 'cursor' as const, title: secret, turnCount: 1 }, trace };
    });
    const provider = stub('cursor', {
        cacheKey: () => root,
        readChronicleTurns: async matches => await matches(f.repo) ? [
            { ...turn, timestamp: started, userPrompt: prompt, gitSha: f.base, gitBranch: 'main', sessionTitle: secret }
        ] : [],
        discoverTraceSessions: async matches => await matches(f.repo) ? [{
            source: 'cursor', sessionId: 'shared', version, cwd: f.repo, readTrace: read,
            summary: { source: 'cursor', id: 'shared', title: secret, turnCount: 1 }
        }] : []
    });
    t.after(registerSessionProvider(provider));
    const get = async <T>(url: string) => {
        const response = await f.app.request(url);
        assert.equal(response.status, 200, await response.clone().text());
        return await response.json() as T;
    };
    const sessions = async () => (await get<TraceSessionsResponse>('/api/trace/sessions')).sessions;
    const chronicle = () => buildProjectChronicle(f.repo, f.store, f.taskStore, false, 'requirement');
    const trace = (source: string) => get<ExecutionTraceResponse>('/api/repo/chronicle/trace?nodeId=' + source + ':shared:1');
    await f.put({ ai: { provider: 'openai', apiKey: 'test-local-only' } });
    const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('本地对话不得发送到远端 AI'));
    const first = await chronicle();
    assert.equal(first.aiPowered, false);
    assert.equal(network.mock.callCount(), 0);
    const node = first.nodes.find(n => n.origin.conversationSource === 'cursor');
    assert.equal(node?.requirementOrigin, 'REQ-051 新来源 [REDACTED]');
    assert.deepEqual(node?.evidence.commitShas, [sha]);
    assert.ok(!JSON.stringify(first).includes(secret));
    assert.ok(first.nodes.some(n => n.origin.conversationSource === 'codex'));
    assert.equal((await sessions()).find(s => s.source === 'cursor')?.title, '[REDACTED]');
    assert.equal(read.mock.callCount(), 0);
    assert.equal((await trace('cursor')).trace?.steps[0].previewText, node?.requirementOrigin);
    assert.equal((await trace('codex')).trace?.steps[0].previewText, 'Codex 提问');
    assert.equal((await trace('cursor')).focusTurnIndex, 1);
    assert.equal(read.mock.callCount(), 1);
    version = '2';
    prompt = '第二轮 ' + secret;
    assert.equal((await trace('cursor')).trace?.steps[0].previewText, '第二轮 [REDACTED]');
    root = '工具数据目录二';
    prompt = '切换目录 ' + secret;
    assert.equal((await trace('cursor')).trace?.steps[0].previewText, '切换目录 [REDACTED]');
    assert.ok((await chronicle()).nodes.some(n => n.requirementOrigin === '切换目录 [REDACTED]'));
    await f.put({ sessionSources: { codex: false } });
    assert.deepEqual((await sessions()).map(s => s.source), ['cursor']);
    assert.ok(!(await chronicle()).nodes.some(n => n.origin.conversationSource === 'codex'));
    const off = await f.app.request('/api/repo/chronicle/trace?source=codex&sessionId=shared');
    assert.equal(off.status, 404);
    assert.match(await off.text(), /已关闭/);
    const foreign = await readAllChronicleTurns(await repoConversationMatcher(f.home, true));
    assert.ok(foreign.every(g => g.turns.length === 0));
    await f.put({ sessionSources: { codex: true } });
    assert.equal((await trace('codex')).trace?.source, 'codex');
});

test('索引路径、滚动日志头和 DSH 延迟读取始终限定本仓库', async t => {
    const f = await fixture(t);
    const matches = await repoConversationMatcher(f.repo);
    const dshHome = process.env.BRANCH_LENS_DSH_HOME!;
    const log = path.join(dshHome, 'sessions', 'session.jsonl');
    await mkdir(path.dirname(log), { recursive: true });
    const dshRows = (cwd: string) => [
        { type: 'session', id: 'dsh-log', cwd },
        { type: 'user/message', data: { text: 'DSH 消息' } }
    ].map(row => JSON.stringify(row)).join('\n');
    await writeFile(log, dshRows(f.repo));
    const selection = await discoverDshConversations(matches);
    await writeFile(log, dshRows(f.dir));
    assert.deepEqual(await selection.read(), []);
    if (!await isSqliteSupported()) return;
    const { DatabaseSync } = await import('node:sqlite');
    await mkdir(path.join(f.codex, 'sessions'), { recursive: true });
    const db = new DatabaseSync(path.join(f.codex, 'state.sqlite'));
    try {
        db.exec('CREATE TABLE threads(id TEXT, cwd TEXT, rollout_path TEXT)');
        for (const [id, relative, cwd] of [
            ['foreign', 'sessions/foreign.jsonl', f.dir], ['wrong-header', 'sessions/mismatch.jsonl', f.repo],
            ['outside', 'outside.jsonl', f.repo]
        ]) {
            await writeFile(path.join(f.codex, relative), [
                { type: 'session_meta', payload: { id: id === 'wrong-header' ? 'different' : id, cwd } },
                { type: 'event_msg', payload: { type: 'user_message', message: '仅外部记录可见' } }
            ].map(row => JSON.stringify(row)).join('\n'));
            db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run(id, f.repo, relative);
        }
        await symlink(path.join(f.codex, 'outside.jsonl'), path.join(f.codex, 'sessions', 'link.jsonl'));
        db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run('outside', f.repo, 'sessions/link.jsonl');
        const [codex] = await readAllChronicleTurns(matches, { dsh: false });
        assert.deepEqual(codex.turns, []);
        assert.deepEqual(await discoverAllTraceSessions(matches, { dsh: false }), []);
    } finally { db.close(); }
});
