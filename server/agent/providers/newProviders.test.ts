import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { getChronicleExecutionTrace, listRepoTraceSessions } from '../../ai/executionTrace.js';
import { git } from '../../git/tree.js';
import { ConfigStore } from '../../store/configStore.js';
import { reportFixture, testEnv } from '../../test/reportFixture.js';
import { LOCAL_SESSION_SOURCES } from '../../types.js';
import { repoConversationMatcher, sessionLimit, traceReadLimits, turnLimit } from '../conversationFiles.js';
import { TaskStore } from '../taskStore.js';
import { chronicleSourcesVersion, getSessionProvider, listSessionProviders, readAllChronicleTurns } from './registry.js';
import { isSqliteSupported } from './sqliteReadOnly.js';
import type { LocalSessionSource } from './types.js';

const sources = ['claude-code', 'antigravity', 'gemini-cli', 'cursor', 't3-code', 'opencode', 'orca'] as const;
const secrets = ['sk-' + 'a'.repeat(32), 'AIza' + 'b'.repeat(30), 'ghp_' + 'c'.repeat(25), 'API_KEY=fixture-password-value'];
const prompt = '实现本地轨迹 ' + secrets.join(' ');
const thought = '核对轨迹 ' + secrets[0];
const result = '工具结果 ' + secrets[1];
const reply = '交付结果 ' + secrets[2];
const started = 1_785_000_000_000;
const at = (step: number) => new Date(started + step * 1000).toISOString();
const usage = { input: 23, output: 12, cacheRead: 5 };
const redactedPrompt = '实现本地轨迹 ' + '[REDACTED] '.repeat(4).trim();
const idOf = (source: string) => source + '-local';

async function fixture(t: TestContext) {
    const f = await reportFixture(t);
    const foreign = f.repo + '-foreign';
    await mkdir(foreign);
    await git(foreign, 'init', '-qb', 'main');
    testEnv(t, 'BRANCH_LENS_CODEX_HOME', path.join(f.dir, 'codex'));
    testEnv(t, 'BRANCH_LENS_DSH_HOME', path.join(f.dir, 'dsh'));
    const matcher = await repoConversationMatcher(f.repo);
    return { ...f, foreign, matcher };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function put(file: string, text: string) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
    return file;
}
const writeJson = (file: string, value: unknown) => put(file, JSON.stringify(value));
const writeJsonl = (file: string, values: unknown[]) => put(file, values.map(value => JSON.stringify(value)).join('\n') + '\n');
const sqliteFile = async (t: TestContext, file: string, schema: string) => {
    await mkdir(path.dirname(file), { recursive: true });
    const sqlite = await import('node:sqlite');
    const db = new sqlite.DatabaseSync(file);
    t.after(() => db.close());
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; ' + schema);
    return db;
};
const snapshot = (file: string) => Promise.all([file, file + '-wal', file + '-shm'].map(async name =>
    [await readFile(name), (await stat(name, { bigint: true })).mtimeNs]));

function claudeRows(cwd?: string, id = idOf('claude-code')) {
    return [
        { type: 'user', sessionId: id, cwd, gitBranch: 'main', timestamp: at(0), isMeta: true, message: { role: 'user', content: '元数据提示' } },
        { type: 'user', sessionId: id, cwd, gitBranch: 'main', timestamp: at(1), message: { role: 'user', content: [{ type: 'text', text: prompt }] } },
        { type: 'assistant', sessionId: id, cwd, timestamp: at(2), message: { id: 'model-1', role: 'assistant', model: 'claude-fixture',
            content: [{ type: 'thinking', thinking: thought }, { type: 'tool_use', id: 'tool-1', name: 'Read', input: { sample: secrets[3] } }],
            usage: { input_tokens: 23, output_tokens: 12, cache_read_input_tokens: 5, cache_creation_input_tokens: 3 } } },
        { type: 'user', sessionId: id, cwd, timestamp: at(3), message: { role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: [{ type: 'text', text: result }] }] } },
        { type: 'assistant', sessionId: id, cwd, timestamp: at(4), message: { id: 'model-1', role: 'assistant', model: 'claude-fixture',
            content: [{ type: 'text', text: reply }] } }
    ];
}

const transcriptPath = (f: Fixture, id: string) => path.join(f.toolHome('antigravity'), 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
function antigravityRows(args: object, input = `<SYSTEM_MESSAGE>忽略系统包装</SYSTEM_MESSAGE><USER_REQUEST>${prompt}</USER_REQUEST>`) {
    return [
        { step_index: 1, type: 'USER_INPUT', created_at: at(0), content: '<CONTEXT_SUMMARY>历史摘要</CONTEXT_SUMMARY>' },
        { step_index: 2, type: 'USER_INPUT', created_at: at(1), content: input },
        { step_index: 3, type: 'PLANNER_RESPONSE', created_at: at(2), model: 'gemini-fixture', thinking: thought,
            tool_calls: [{ name: 'run_command', args }], input_tokens: 23, output_tokens: 12, cache_read_tokens: 5 },
        { step_index: 4, type: 'GENERIC', created_at: at(3), content: result },
        { step_index: 5, type: 'ERROR_MESSAGE', created_at: at(4), content: '工具异常 ' + secrets[3] },
        { step_index: 6, type: 'PLANNER_RESPONSE', created_at: at(5), model: 'gemini-fixture', content: reply },
        { step_index: 7, type: 'USER_INPUT', created_at: at(6), content: '/compact' }
    ];
}

function messages(assistant: string | number = 'assistant', user: string | number = 'user') {
    return [
        { type: user, content: prompt, timestamp: at(1) },
        { type: assistant, content: reply, timestamp: at(2), thoughts: [{ description: thought }],
            toolCalls: [{ id: 'tool-1', name: 'read_file', args: { sample: secrets[3] }, result }], tokens: usage, model: 'fixture-model' }
    ];
}

const geminiProject = (f: Fixture, slug: string) => path.join(f.toolHome('gemini-cli'), 'tmp', slug);
const cursorProject = (f: Fixture, slug = 'fixture-name') => path.join(f.toolHome('cursor'), 'projects', slug, 'agent-transcripts');
const t3Db = (f: Fixture) => path.join(f.toolHome('t3-code'), 'userdata', 'statev2.sqlite');
const cursorDb = (f: Fixture) => path.join(f.toolHome('cursorSupport'), 'globalStorage', 'state.vscdb');
const openDb = (f: Fixture) => path.join(f.toolHome('opencode'), 'opencode-.db');
const orcaDb = (f: Fixture) => path.join(f.toolHome('orca'), 'sessions.sqlite');

async function cursorWAL(t: TestContext, f: Fixture) {
    const root = f.toolHome('cursorSupport');
    const db = await sqliteFile(t, cursorDb(f), `
        CREATE TABLE composerHeaders(composerId TEXT PRIMARY KEY, workspaceId TEXT, createdAt INT, lastUpdatedAt INT, value TEXT);
        CREATE TABLE cursorDiskKV(key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE ItemTable(key TEXT PRIMARY KEY, value TEXT);
    `);
    const headers = db.prepare('INSERT INTO composerHeaders VALUES (?, ?, ?, ?, ?)');
    const key = db.prepare('INSERT INTO cursorDiskKV VALUES (?, ?)');
    for (const [id, workspace, cwd] of [[idOf('cursor'), 'local', f.repo], ['cursor-foreign', 'foreign', f.foreign], ['cursor-context', '', f.repo]]) {
        if (workspace) await writeJson(path.join(root, 'workspaceStorage', workspace, 'workspace.json'), { folder: pathToFileURL(cwd).href });
        headers.run(id, workspace, started, started + 2000, JSON.stringify({ name: id + ' ' + secrets[0] }));
        key.run('composerData:' + id, JSON.stringify({
            context: { files: [{ uri: pathToFileURL(path.join(cwd, 'src/index.ts')).href }] }, branch: 'main',
            fullConversationHeadersOnly: [{ bubbleId: 'bubble-1' }, { bubbleId: 'bubble-2' }]
        }));
        for (const [index, message] of messages(2, 1).entries()) key.run('bubbleId:' + id + ':bubble-' + (index + 1), JSON.stringify(message));
    }
    key.run('auth.sessionToken', '{ invalid JSON: do not query }');
    return db;
}

async function t3WAL(t: TestContext, f: Fixture, simplified = false) {
    const names = simplified ? ['projects', 'threads', 'turns', 'messages'] :
        ['projection_projects', 'projection_threads', 'projection_turns', 'projection_thread_messages'];
    const [projects, threads, turns, messagesTable] = names;
    const db = await sqliteFile(t, t3Db(f), `
        CREATE TABLE ${projects}(id TEXT, project_path TEXT);
        CREATE TABLE ${threads}(id TEXT, project_id TEXT, worktree_path TEXT, branch TEXT, title TEXT, provider_session_id TEXT, provider TEXT);
        CREATE TABLE ${turns}(id TEXT, thread_id TEXT, created_at TEXT, user_prompt TEXT);
        CREATE TABLE ${messagesTable}(id TEXT, turn_id TEXT, created_at TEXT, role TEXT, content TEXT, data TEXT, thread_id TEXT);
        CREATE TABLE account(api_key TEXT);
    `);
    for (const [id, cwd] of [[idOf('t3-code'), f.repo], ['t3-code-foreign', f.foreign]]) {
        db.prepare(`INSERT INTO ${projects} VALUES (?, ?)`).run(id + '-project', f.repo);
        db.prepare(`INSERT INTO ${threads} VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, id + '-project', cwd, 'main', '包装线程', 'native-session', 'codex');
        db.prepare(`INSERT INTO ${turns} VALUES (?, ?, ?, ?)`).run(id + '-turn', id, at(1), prompt);
        for (const [index, message] of messages().entries()) {
            db.prepare(`INSERT INTO ${messagesTable} VALUES (?, ?, ?, ?, ?, ?, ?)`)
                .run(id + '-' + index, id + '-turn', message.timestamp, message.type, message.content, JSON.stringify(message), simplified ? null : id);
        }
    }
}

async function openCodeWAL(t: TestContext, f: Fixture) {
    const db = await sqliteFile(t, openDb(f), `
        CREATE TABLE project(id TEXT, worktree TEXT, name TEXT);
        CREATE TABLE session(id TEXT, project_id TEXT, parent_id TEXT, slug TEXT, directory TEXT, path TEXT, title TEXT, model TEXT, agent TEXT, time_created INT, time_updated INT, time_archived INT);
        CREATE TABLE message(id TEXT, session_id TEXT, time_created INT, time_updated INT, data TEXT);
        CREATE TABLE part(id TEXT, message_id TEXT, session_id TEXT, time_created INT, time_updated INT, data TEXT);
        CREATE TABLE account(value TEXT);
        CREATE TABLE credential(value TEXT);
        CREATE TABLE control_account(value TEXT);
    `);
    const part = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)');
    for (const [id, cwd] of [[idOf('opencode'), f.repo], ['opencode-foreign', f.foreign]]) {
        db.prepare('INSERT INTO project VALUES (?, ?, ?)').run(id + '-project', f.repo, '通用项目');
        db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
            id, id + '-project', null, 'slug', cwd, null, 'OpenCode ' + secrets[0], 'opencode-fixture', 'build', started, started + 2000, null);
        const add = (mid: string, data: object, ms: number) => db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run(mid, id, ms, ms, JSON.stringify(data));
        add(id + '-user', { role: 'user' }, started + 1000);
        add(id + '-ai', { role: 'assistant', modelID: 'opencode-fixture', providerID: 'fixture',
            tokens: { input: 23, output: 12, cache: { read: 5 } } }, started + 2000);
        const writePart = (mid: string, idSuffix: string, ms: number, data: object) =>
            part.run(id + idSuffix, mid, id, ms, ms, JSON.stringify(data));
        writePart(id + '-user', '-0', started + 1000, { type: 'text', text: prompt });
        writePart(id + '-ai', '-1', started + 2000, { type: 'reasoning', text: thought });
        writePart(id + '-ai', '-2', started + 2000, { type: 'tool', tool: 'read', callID: 'tool-1',
            state: { status: 'completed', input: { sample: secrets[3] }, output: result } });
        writePart(id + '-ai', '-3', started + 2000, { type: 'text', text: reply });
    }
}

async function orcaWAL(t: TestContext, f: Fixture) {
    const db = await sqliteFile(t, orcaDb(f), `
        CREATE TABLE worktrees(id TEXT, root_path TEXT);
        CREATE TABLE sessions(id TEXT, worktree_id TEXT, title TEXT, branch TEXT);
        CREATE TABLE events(id TEXT, session_id TEXT, timestamp TEXT, data TEXT);
        CREATE TABLE credentials(value TEXT);
    `);
    db.prepare('INSERT INTO worktrees VALUES (?, ?)').run('local', f.repo);
    db.prepare('INSERT INTO worktrees VALUES (?, ?)').run('foreign', f.foreign);
    for (const workspace of ['local', 'foreign']) {
        const id = idOf('orca').replace('local', workspace);
        db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(id, workspace, 'Orca ' + secrets[0], 'main');
        for (const [index, row] of messages().entries()) db.prepare('INSERT INTO events VALUES (?, ?, ?, ?)').run(id + index, id, row.timestamp, JSON.stringify(row));
    }
}

const dbPaths = [cursorDb, t3Db, openDb, orcaDb];
const hasSqlite = await isSqliteSupported();

function assertSanitized(value: unknown) {
    const serialized = JSON.stringify(value);
    for (const secret of secrets) assert.ok(!serialized.includes(secret), '本地记录中的敏感信息已清洗');
    assert.ok(serialized.includes('[REDACTED]'));
}

async function assertTrace(f: Fixture, source: LocalSessionSource, id: string) {
    const provider = getSessionProvider(source)!;
    const [handle] = await provider.discoverTraceSessions(f.matcher, { sessionId: id });
    assert.equal(handle?.sessionId, id);
    const parsed = await handle.readTrace(true);
    assert.ok(parsed?.trace);
    const { trace, meta } = parsed;
    assert.equal(meta.turnCount, 1);
    assert.equal(trace.steps.find(step => step.kind === 'user')?.previewText, redactedPrompt);
    assert.equal(trace.steps.find(step => step.kind === 'thinking')?.thinkingText, '核对轨迹 [REDACTED]');
    assert.match(trace.steps.find(step => step.kind === 'tool_call')?.toolArgs ?? '', /\[REDACTED\]/);
    assert.equal(trace.steps.find(step => step.kind === 'tool_result')?.toolOutput, '工具结果 [REDACTED]');
    assert.equal(trace.steps.find(step => step.kind === 'assistant' && step.previewText)?.previewText, '交付结果 [REDACTED]');
    assert.equal(trace.summary.tokens?.inputTokens, 23);
    assert.equal(trace.summary.tokens?.outputTokens, 12);
    assert.equal(trace.summary.tokens?.cacheReadTokens, 5);
    assertSanitized(parsed);
    const preview = await handle.readTrace(false);
    assert.equal(preview?.trace, undefined);
    assert.deepEqual(preview?.meta, meta);
    const turns = (await provider.readChronicleTurns(f.matcher)).filter(turn => turn.sessionId === id);
    assert.equal(turns.length, 1);
    assert.equal(turns[0].userPrompt, redactedPrompt);
    assert.equal(turns[0].outcomeSummary, '交付结果 [REDACTED]');
    assertSanitized(turns);
    return { trace, meta, turns };
}

test('九个来源依次注册，新来源的覆盖路径纳入缓存键，缺失时探测和读取不创建目录', async t => {
    const f = await fixture(t);
    assert.deepEqual(listSessionProviders().map(source => source.id), [...LOCAL_SESSION_SOURCES]);
    assert.deepEqual(sources.map(source => getSessionProvider(source)?.storageKind), ['jsonl', 'jsonl', 'jsonl', 'mixed', 'sqlite', 'mixed', 'mixed']);
    for (const source of sources) {
        const provider = getSessionProvider(source)!;
        assert.match(provider.cacheKey(), new RegExp(source));
        assert.ok(provider.chronicleVersion);
        assert.deepEqual(await provider.detectLocalHome(), { detected: false, detectedPath: null });
        assert.deepEqual(await provider.discoverTraceSessions(f.matcher), []);
        assert.deepEqual(await provider.readChronicleTurns(f.matcher), []);
    }
    await assert.rejects(stat(path.dirname(f.toolHome('cursor'))), { code: 'ENOENT' });
    const cursor = getSessionProvider('cursor')!;
    assert.ok(cursor.cacheKey().includes(f.toolHome('cursorSupport')));
    await mkdir(f.toolHome('cursorSupport'), { recursive: true });
    assert.deepEqual(await cursor.detectLocalHome(), { detected: true, detectedPath: f.toolHome('cursorSupport') });

    const geminiRoot = f.toolHome('gemini-cli');
    await mkdir(path.join(geminiRoot, 'antigravity', 'brain'), { recursive: true });
    assert.deepEqual(await getSessionProvider('gemini-cli')!.detectLocalHome(), { detected: false, detectedPath: null });
});

test('七个真实格式来源聚合历程和轨迹，拒绝外仓会话，四个 WAL 原库及边车完全不变', { skip: !hasSqlite }, async t => {
    const f = await fixture(t);
    const originalVersion = await chronicleSourcesVersion();
    const encoded = (cwd: string) => cwd.replaceAll(path.sep, '-');
    for (const [cwd, suffix] of [[f.repo, 'local'], [f.foreign, 'foreign']]) {
        const project = path.join(f.toolHome('claude-code'), 'projects', encoded(f.repo));
        await writeJsonl(path.join(project, 'claude-code-' + suffix + '.jsonl'), claudeRows(cwd, 'claude-code-' + suffix));
        await writeJsonl(transcriptPath(f, 'antigravity-' + suffix), antigravityRows({ Cwd: cwd, CommandLine: 'pwd', note: secrets[3] }));
        const gemini = geminiProject(f, suffix);
        await put(path.join(gemini, '.project_root'), cwd + '\n');
        await writeJson(path.join(gemini, 'chats', 'session-' + suffix + '.json'), {
            sessionId: 'gemini-cli-' + suffix, startTime: at(0), lastUpdated: at(2), messages: messages('gemini')
        });
    }
    await cursorWAL(t, f);
    await t3WAL(t, f);
    await openCodeWAL(t, f);
    await orcaWAL(t, f);
    const snapshots = await Promise.all(dbPaths.map(db => snapshot(db(f))));
    assert.notDeepEqual(await chronicleSourcesVersion(), originalVersion);
    const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('本地来源不能发起网络请求'));
    const detectionPaths: Partial<Record<LocalSessionSource, string>> = {
        antigravity: path.join(f.toolHome('antigravity'), 'brain'),
        'gemini-cli': path.join(f.toolHome('gemini-cli'), 'tmp'),
        cursor: f.toolHome('cursorSupport')
    };
    for (const source of sources) {
        const provider = getSessionProvider(source)!;
        assert.deepEqual(await provider.detectLocalHome(), {
            detected: true, detectedPath: detectionPaths[source] ?? f.toolHome(source)
        });
        assert.deepEqual(await provider.discoverTraceSessions(f.matcher, { sessionId: source + '-foreign' }), []);
        const handles = await provider.discoverTraceSessions(f.matcher);
        assert.ok(handles.every(handle => !handle.sessionId.endsWith('-foreign')));
        const { trace, meta } = await assertTrace(f, source, idOf(source));
        if (source === 'claude-code') {
            assert.equal(trace.summary.callCount, 1);
            assert.equal(trace.summary.tokens?.cacheWriteTokens, 3);
        }
        if (source === 'antigravity') assert.equal(trace.summary.errorCount, 1);
        if (source === 't3-code') assert.match(meta.title, /包装线程.*codex native-session/);
        if (source === 'orca') assert.equal(meta.gitBranch, 'main');
    }
    const store = new ConfigStore();
    const taskStore = new TaskStore();
    const all = await readAllChronicleTurns(f.matcher);
    assert.deepEqual(all.filter(group => group.turns.length).map(group => group.source), [...sources]);
    const catalog = await listRepoTraceSessions(f.repo, taskStore);
    assert.deepEqual(new Set(catalog.sessions.map(session => session.source)), new Set(sources));
    assert.ok(catalog.sessions.every(session => !session.id.endsWith('-foreign')));
    assert.ok(catalog.sessions.some(session => session.id === 'cursor-context'));
    for (const source of sources) {
        const trace = await getChronicleExecutionTrace(f.repo, taskStore, { nodeId: source + ':' + idOf(source) + ':1' });
        assert.equal(trace.trace?.source, source);
        assert.equal(trace.focusTurnIndex, 1);
        assertSanitized(trace);
    }
    await store.update({ sessionSources: { antigravity: false, opencode: false } });
    const sessionSources = (await store.read()).sessionSources;
    const enabled = sources.filter(source => source !== 'antigravity' && source !== 'opencode');
    assert.deepEqual((await readAllChronicleTurns(f.matcher, sessionSources)).filter(group => group.turns.length).map(group => group.source), enabled);
    assert.deepEqual(new Set((await listRepoTraceSessions(f.repo, taskStore, { sessionSources })).sessions.map(session => session.source)), new Set(enabled));
    await assert.rejects(getChronicleExecutionTrace(f.repo, taskStore, { source: 'antigravity', sessionId: idOf('antigravity') }, { sessionSources }), /已关闭/);
    assert.equal(network.mock.callCount(), 0);
    assert.deepEqual(await Promise.all(dbPaths.map(db => snapshot(db(f)))), snapshots);
});

test('Claude 编码目录和子代理、Gemini JSONL 工作区归属与标记变化', async t => {
    const f = await fixture(t);
    const project = path.join(f.toolHome('claude-code'), 'projects', f.repo.replaceAll(path.sep, '-'));
    const parent = 'parent-session';
    await writeJsonl(path.join(project, parent, 'subagents', 'agent-child.jsonl'), claudeRows(undefined, parent));
    await writeJsonl(path.join(project, 'unrelated.jsonl'), [{ type: 'queue-operation', operation: 'enqueue', cwd: f.repo }]);
    const claude = getSessionProvider('claude-code')!;
    assert.deepEqual((await claude.discoverTraceSessions(f.matcher)).map(item => item.sessionId), ['agent-child']);
    const child = await assertTrace(f, 'claude-code', 'agent-child');
    assert.equal(child.turns[0].parentSessionId, parent);

    const group = geminiProject(f, 'hash-id');
    const marker = await put(path.join(group, '.project_root'), f.repo);
    const log = path.join(group, 'chats', 'session-modern.jsonl');
    await writeJsonl(log, [{ type: 'session_start', sessionId: 'gemini-modern', startTime: at(0) },
        ...messages('gemini').map(message => ({ type: 'message', message }))]);
    const gemini = getSessionProvider('gemini-cli')!;
    const version = await gemini.chronicleVersion!();
    await assertTrace(f, 'gemini-cli', 'gemini-modern');
    const [stale] = await gemini.discoverTraceSessions(f.matcher);
    await put(marker, f.foreign);
    assert.notEqual(await gemini.chronicleVersion!(), version);
    assert.equal(await stale.readTrace(true), undefined);
    assert.deepEqual(await gemini.discoverTraceSessions(f.matcher), []);
    await writeJsonl(log, [{ type: 'session_start', sessionId: 'gemini-modern', workspacePath: f.repo }, ...messages('gemini')]);
    await writeJsonl(path.join(f.toolHome('gemini-cli'), 'antigravity', 'tmp', 'ignored', 'chats', 'session-ignored.jsonl'),
        [{ sessionId: 'ignored', cwd: f.repo }, ...messages('gemini')]);
    assert.deepEqual((await gemini.discoverTraceSessions(f.matcher)).map(item => item.sessionId), ['gemini-modern']);
});

test('Antigravity 路径按 Cwd、命令和显式路径核验，较旧文件按 ID 直达，超过发现上限时停止', async t => {
    const f = await fixture(t);
    const provider = getSessionProvider('antigravity')!;
    const since = started / 1000;
    for (let i = 0; i <= sessionLimit; i++) {
        const id = 'brain-' + i;
        const rows = antigravityRows({ CommandLine: `pwd && cd "${f.repo}" && git status`, note: secrets[3] });
        const file = await writeJsonl(transcriptPath(f, id), rows);
        await utimes(file, since + i, since + i);
    }
    const foreign = await writeJsonl(transcriptPath(f, 'foreign'), antigravityRows({ Cwd: f.foreign }));
    await utimes(foreign, since + 1000, since + 1000);
    const tooLarge = await put(transcriptPath(f, 'large'), 'x'.repeat(traceReadLimits.input + 1));
    await utimes(tooLarge, since + 1000, since + 1000);
    const bad = await put(transcriptPath(f, 'bad'), '无效的日志行\n');
    await utimes(bad, since + 1000, since + 1000);
    const scans: unknown[] = [];
    assert.equal((await provider.discoverTraceSessions(async candidate => {
        scans.push(candidate);
        return f.matcher(candidate);
    })).length, sessionLimit);
    assert.equal(scans.length, sessionLimit + 1, '命中上限后未再次匹配最旧会话');
    assert.deepEqual((await provider.discoverTraceSessions(f.matcher)).map(h => h.sessionId),
        Array.from({ length: sessionLimit }, (_, i) => 'brain-' + (sessionLimit - i)));
    const [old] = await provider.discoverTraceSessions(f.matcher, { sessionId: 'brain-0' });
    assert.equal((await old?.readTrace(true))?.trace?.steps.find(step => step.kind === 'user')?.previewText, redactedPrompt);
    assert.ok(!(await provider.readChronicleTurns(f.matcher)).some(turn => turn.sessionId === 'brain-0'));

    await writeJsonl(transcriptPath(f, 'explicit'), antigravityRows({ note: secrets[3] }, prompt + ' ' + f.repo));
    const [explicit] = await provider.discoverTraceSessions(f.matcher, { sessionId: 'explicit' });
    assert.ok(explicit);
    await writeJsonl(transcriptPath(f, 'explicit'), antigravityRows({ Directory: f.foreign }, prompt + ' ' + f.foreign));
    assert.equal(await explicit.readTrace(true), undefined);
    assert.deepEqual(await provider.discoverTraceSessions(f.matcher, { sessionId: 'explicit' }), []);
    await writeJsonl(transcriptPath(f, 'file-path'), antigravityRows({ TargetFile: path.join(f.repo, 'src', 'index.ts') }));
    assert.equal((await provider.discoverTraceSessions(f.matcher, { sessionId: 'file-path' }))[0]?.sessionId, 'file-path');

    const many = Array.from({ length: turnLimit + 5 }, (_, i) => ({
        type: 'USER_INPUT', created_at: at(i), content: '指令 ' + i
    }));
    await writeJsonl(transcriptPath(f, 'many-turns'), [{ ...many[0], content: '工作目录 ' + f.repo }, ...many.slice(1)]);
    const recent = (await provider.readChronicleTurns(f.matcher)).filter(turn => turn.sessionId === 'many-turns');
    assert.equal(recent.length, turnLimit);
    assert.equal(recent[0].turnIndex, 6);
    assert.equal(recent.at(-1)?.turnIndex, turnLimit + 5);
});

test('Antigravity 仅读取限长头部归属，跳过会话树中通往外部文件的链接', async t => {
    const f = await fixture(t);
    const provider = getSessionProvider('antigravity')!;
    const source = await writeJsonl(path.join(f.dir, 'outside.jsonl'), antigravityRows({ Cwd: f.repo }));
    const linked = transcriptPath(f, 'linked');
    await mkdir(path.dirname(linked), { recursive: true });
    await symlink(source, linked);
    await writeJsonl(transcriptPath(f, 'summary-only'), [
        { type: 'USER_INPUT', content: '<CONTEXT_SUMMARY>系统生成历史</CONTEXT_SUMMARY>' },
        { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read', args: { Cwd: f.repo } }] }
    ]);
    await writeJsonl(transcriptPath(f, 'after-head'), [
        { type: 'USER_INPUT', content: '开始' },
        ...Array.from({ length: 80 }, () => ({ type: 'CHECKPOINT' })),
        { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read', args: { Cwd: f.repo } }] }
    ]);
    await writeJsonl(transcriptPath(f, 'after-byte-cap'), [
        { type: 'USER_INPUT', content: 'x'.repeat(161 * 1024) },
        { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read', args: { Cwd: f.repo } }] }
    ]);
    assert.deepEqual(await provider.discoverTraceSessions(f.matcher), []);
    assert.deepEqual(await provider.discoverTraceSessions(f.matcher, { sessionId: '../outside' }), []);
});

test('Cursor 新版两种文件布局优先于 IDE SQLite，工作区旧聊天和 Agent SQLite 各自补齐', { skip: !hasSqlite }, async t => {
    const f = await fixture(t);
    await cursorWAL(t, f);
    const provider = getSessionProvider('cursor')!;
    const id = idOf('cursor');
    const cwdEncoded = f.repo.replaceAll(path.sep, '-').slice(1);
    await writeJsonl(path.join(cursorProject(f, cwdEncoded), id, id + '.jsonl'), [
        { type: 'session', title: '新版优先' }, ...messages()
    ]);
    await writeJsonl(path.join(cursorProject(f), 'cursor-flat.jsonl'), [{ type: 'session', cwd: f.repo }, ...messages()]);
    await writeJsonl(path.join(cursorProject(f, cwdEncoded), 'cursor-foreign.jsonl'), [{ type: 'session', cwd: f.foreign }, ...messages()]);
    const wsFile = path.join(f.toolHome('cursorSupport'), 'workspaceStorage', 'local', 'state.vscdb');
    const ws = await sqliteFile(t, wsFile, 'CREATE TABLE ItemTable(key TEXT PRIMARY KEY, value TEXT)');
    ws.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('workbench.panel.aichat.view.aichat.chatdata',
        JSON.stringify({ tabs: [{ tabId: 'cursor-workspace', bubbles: messages('ai', 'human') }] }));
    ws.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('composer.composerData',
        JSON.stringify({ allComposers: [{ composerId: 'cursor-composer', conversation: messages(2, 1) }] }));
    const agentFile = path.join(f.toolHome('cursor'), 'chats', 'workspace', 'cursor-agent', 'store.db');
    const agent = await sqliteFile(t, agentFile, 'CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE blobs(id TEXT PRIMARY KEY, data BLOB)');
    agent.prepare('INSERT INTO meta VALUES (?, ?)').run('0', JSON.stringify({ cwd: f.repo, id: 'cursor-agent', title: 'Cursor Agent' }));
    for (const [index, message] of messages().entries()) {
        agent.prepare('INSERT INTO blobs VALUES (?, ?)').run('blob-' + index, Buffer.from(JSON.stringify(message)));
    }
    const messageStore = path.join(f.toolHome('cursor'), 'chats', 'workspace', 'cursor-agent-messages', 'store.db');
    const rows = await sqliteFile(t, messageStore, 'CREATE TABLE sessions(id TEXT, cwd TEXT); CREATE TABLE messages(session_id TEXT, data TEXT)');
    rows.prepare('INSERT INTO sessions VALUES (?, ?)').run('cursor-agent-messages', f.repo);
    for (const message of messages()) rows.prepare('INSERT INTO messages VALUES (?, ?)').run('cursor-agent-messages', JSON.stringify(message));
    const before = await Promise.all([cursorDb(f), wsFile, agentFile, messageStore].map(snapshot));
    const handles = await provider.discoverTraceSessions(f.matcher);
    assert.equal(handles.filter(h => h.sessionId === id).length, 1);
    for (const name of [id, 'cursor-flat', 'cursor-context', 'cursor-workspace', 'cursor-composer', 'cursor-agent', 'cursor-agent-messages']) {
        const parsed = await assertTrace(f, 'cursor', name);
        if (name === id) assert.equal(parsed.meta.title, '新版优先');
    }
    assert.deepEqual(await provider.discoverTraceSessions(f.matcher, { sessionId: 'cursor-foreign' }), []);
    assert.deepEqual(await Promise.all([cursorDb(f), wsFile, agentFile, messageStore].map(snapshot)), before);
});

test('损坏或缺表的各 SQLite 来源单独跳过，OpenCode 旧 JSON 仍可读取并更新详情版本', { skip: !hasSqlite }, async t => {
    const f = await fixture(t);
    const broken = path.join(f.toolHome('opencode'), 'opencode-broken.db');
    await put(broken, '损坏的 SQLite');
    const contentBefore = await readFile(broken);
    const timeBefore = (await stat(broken, { bigint: true })).mtimeNs;
    const incomplete = 'CREATE TABLE unrelated(value TEXT)';
    for (const db of dbPaths) await sqliteFile(t, db(f), incomplete);
    const before = await Promise.all(dbPaths.map(db => snapshot(db(f))));
    for (const source of ['cursor', 't3-code', 'opencode', 'orca'] as const) {
        assert.deepEqual(await getSessionProvider(source)!.discoverTraceSessions(f.matcher), []);
        assert.deepEqual(await getSessionProvider(source)!.readChronicleTurns(f.matcher), []);
    }
    const root = path.join(f.toolHome('opencode'), 'storage');
    const id = 'opencode-legacy';
    await writeJson(path.join(root, 'project', 'project-one.json'), { id: 'project-one', worktree: f.repo });
    await writeJson(path.join(root, 'session', 'project-one', id + '.json'), {
        id, projectID: 'project-one', title: '旧版 JSON', time: { created: started }
    });
    for (const [mid, msg] of [['msg-user', { role: 'user', time: { created: started + 1000 } }],
        ['msg-assistant', { role: 'assistant', modelID: '旧版', tokens: usage, time: { created: started + 2000 } }]] as const) {
        await writeJson(path.join(root, 'message', id, mid + '.json'), { id: mid, sessionID: id, ...msg });
    }
    await writeJson(path.join(root, 'part', 'msg-user', 'part-0.json'), { type: 'text', text: prompt });
    await writeJson(path.join(root, 'part', 'msg-assistant', 'part-1.json'), { type: 'reasoning', text: thought });
    await writeJson(path.join(root, 'part', 'msg-assistant', 'part-2.json'), { type: 'tool-invocation',
        toolInvocation: { toolCallId: 'one', toolName: 'read', args: { sample: secrets[3] }, result } });
    const answer = await writeJson(path.join(root, 'part', 'msg-assistant', 'part-3.json'), { type: 'text', text: reply });
    await assertTrace(f, 'opencode', id);
    const provider = getSessionProvider('opencode')!;
    const [stale] = await provider.discoverTraceSessions(f.matcher);
    const store = new TaskStore();
    await listRepoTraceSessions(f.repo, store);
    await getChronicleExecutionTrace(f.repo, store, { sessionId: id, source: 'opencode' });
    await writeJson(answer, { type: 'text', text: '新的交付' });
    assert.equal(await stale.readTrace(true), undefined);
    const refreshed = await getChronicleExecutionTrace(f.repo, store, { sessionId: id, source: 'opencode' });
    assert.equal(refreshed.trace?.steps.find(step => step.kind === 'assistant')?.previewText, '新的交付');
    assert.deepEqual(await Promise.all(dbPaths.map(db => snapshot(db(f)))), before);
    assert.deepEqual(await readFile(broken), contentBefore);
    assert.equal((await stat(broken, { bigint: true })).mtimeNs, timeBefore);
    assert.ok(!(await readdir(f.toolHome('opencode'))).some(name => name.startsWith('opencode-broken.db-')));
});

test('T3 Code 兼容简短表名和按 turn_id 关联的消息', { skip: !hasSqlite }, async t => {
    const f = await fixture(t);
    await t3WAL(t, f, true);
    await assertTrace(f, 't3-code', idOf('t3-code'));
});

test('Orca JSON 和 JSONL 会话通过 worktree 索引匹配关联 Git worktree 并隔离其他仓库', async t => {
    const f = await fixture(t);
    const worktree = path.join(f.dir, 'related-worktree');
    await f.run('worktree', 'add', '-qb', 'linked', worktree);
    const root = f.toolHome('orca');
    await writeJson(path.join(root, 'worktrees.json'), { worktrees: [{ id: 'tree', rootPath: worktree }, { id: 'foreign', rootPath: f.foreign }] });
    await writeJson(path.join(root, 'sessions.json'), { sessions: [
        { sessionId: 'orca-jsonl', worktreeId: 'tree', title: '工作树对话', branch: 'linked' },
        { sessionId: 'orca-foreign', worktreeId: 'foreign' }
    ] });
    await writeJsonl(path.join(root, 'sessions', 'orca-jsonl.jsonl'), messages());
    await writeJson(path.join(root, 'sessions', 'orca-json.json'), { id: 'orca-json', worktreePath: worktree, branch: 'linked', messages: messages() });
    await writeJsonl(path.join(root, 'sessions', 'orca-foreign.jsonl'), messages());
    await writeJson(path.join(root, 'sessions', 'credentials.json'), { id: 'fixture-ignored', worktreePath: worktree, messages: messages() });
    const matcher = await repoConversationMatcher(f.repo);
    const provider = getSessionProvider('orca')!;
    assert.deepEqual(new Set((await provider.discoverTraceSessions(matcher)).map(h => h.sessionId)), new Set(['orca-json', 'orca-jsonl']));
    const one = await assertTrace({ ...f, matcher }, 'orca', 'orca-jsonl');
    assert.equal(one.meta.title, '工作树对话');
    assert.equal(one.meta.gitBranch, 'linked');
    await assertTrace({ ...f, matcher }, 'orca', 'orca-json');
    assert.deepEqual(await provider.discoverTraceSessions(await repoConversationMatcher(f.repo, true)), []);
    assert.deepEqual((await provider.discoverTraceSessions(await repoConversationMatcher(f.foreign))).map(h => h.sessionId), ['orca-foreign']);
});
