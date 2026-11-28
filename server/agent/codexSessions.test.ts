import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../app.js';
import type { CodexSessionsResponse } from '../types.js';
import { listCodexSessions } from './codexSessions.js';

const sqlite = await import('node:sqlite').catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw err;
    return undefined;
});
const sqliteOnly = { skip: !sqlite && '当前 Node.js 未提供 SQLite' };

async function fixture(t: TestContext) {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'branch-lens-discovery-')));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const codexHome = path.join(dir, 'codex');
    const repo = path.join(dir, 'work', 'repo');
    await mkdir(codexHome);
    await mkdir(repo, { recursive: true });
    return { dir, codexHome, repo };
}

function database(file: string, wal = false) {
    assert.ok(sqlite);
    const db = new sqlite.DatabaseSync(file);
    if (wal) db.exec('PRAGMA journal_mode=WAL');
    db.exec(`
        CREATE TABLE projects (id TEXT, name TEXT, position INTEGER);
        CREATE TABLE project_roots (project_id TEXT, position INTEGER, path TEXT);
        CREATE TABLE threads (id TEXT, title TEXT, cwd TEXT, updated_at INTEGER, updated_at_ms INTEGER,
            archived INTEGER, project_id TEXT, first_user_message TEXT, preview TEXT, git_branch TEXT, model TEXT, source TEXT);
    `);
    const insert = db.prepare('INSERT INTO threads VALUES(?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)');
    function thread(id: string, cwd: string, seconds: number, options: {
        ms?: number; archived?: number; project?: string; title?: string; preview?: string
    } = {}) {
        insert.run(id, options.title ?? id, cwd, seconds, options.ms ?? null, options.archived ?? 0,
            options.project ?? null, options.preview ?? '', 'main', 'test-model', 'cli');
    }
    return { db, thread };
}

function ids(result: CodexSessionsResponse) {
    assert.equal(result.available, true, result.warning);
    return result.sessions.map(row => row.id);
}

async function snapshot(dir: string) {
    return Promise.all((await readdir(dir)).sort().map(async name => {
        const file = path.join(dir, name);
        return { name, bytes: await readFile(file), mtime: (await stat(file, { bigint: true })).mtimeNs };
    }));
}

test('SQLite 数字版本、项目根、双向路径、归档过滤、更新时间与项目选择', sqliteOnly, async t => {
    const { dir, codexHome, repo } = await fixture(t);
    await writeFile(path.join(codexHome, 'state_5.sqlite'), '旧版本');
    const { db, thread } = database(path.join(codexHome, 'state_10.sqlite'));
    const other = path.join(dir, 'other');
    db.exec("INSERT INTO projects VALUES ('a','本项目',0), ('b','其他项目',1)");
    const root = db.prepare('INSERT INTO project_roots VALUES(?, ?, ?)');
    root.run('a', 1, path.join(repo, 'sub'));
    root.run('a', 0, path.dirname(repo));
    root.run('b', 0, other);
    thread('exact', repo, 1, { ms: 9001, title: ' 多行\n 标题 ' + '题'.repeat(150), preview: '摘'.repeat(200), project: 'a' });
    thread('child', path.join(repo, 'sub'), 8);
    thread('parent', path.dirname(repo), 7);
    thread('bound', other + '-sibling', 6, { project: 'a' });
    thread('other', other, 20);
    thread('archived', repo, 99, { archived: 1 });
    thread('empty', repo, 98, { title: ' ', preview: '\n' });
    db.close();

    const before = await snapshot(codexHome);
    const result = await listCodexSessions(repo, { codexHome });
    assert.deepEqual(ids(result), ['exact', 'child', 'parent', 'bound']);
    assert.deepEqual(result.matchedProjects.map(p => p.id), ['a']);
    assert.deepEqual(result.allProjects.map(p => p.matchedCurrentRepo), [true, false]);
    assert.deepEqual(result.matchedProjects[0].roots, [path.dirname(repo), path.join(repo, 'sub')]);
    const first = result.sessions[0];
    assert.equal(first.title.length, 120);
    assert.match(first.title, /^多行 标题 /);
    assert.equal(first.preview?.length, 180);
    assert.equal(first.updatedAt, new Date(9001).toISOString());
    assert.deepEqual([first.gitBranch, first.model, first.source, first.projectName], ['main', 'test-model', 'cli', '本项目']);
    assert.deepEqual(ids(await listCodexSessions(repo, { codexHome, includeAll: true })), ['exact', 'child', 'parent', 'bound', 'other']);
    assert.deepEqual(ids(await listCodexSessions(repo, { codexHome, projectId: 'b', includeAll: true })), ['other']);
    assert.deepEqual(ids(await listCodexSessions(repo, { codexHome, projectId: 'a', limit: 2 })), ['exact', 'child']);
    assert.deepEqual(await snapshot(codexHome), before);
});

test('发现主仓库的会话可在关联 worktree 中使用', sqliteOnly, async t => {
    const { dir, codexHome, repo } = await fixture(t);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
    git('init', '-b', 'main');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', '初始提交');
    const worktree = path.join(dir, 'linked');
    git('worktree', 'add', '--detach', worktree);
    const { db, thread } = database(path.join(codexHome, 'state.sqlite'));
    db.exec("INSERT INTO projects VALUES ('main','主仓库',0)");
    db.prepare('INSERT INTO project_roots VALUES(?, 0, ?)').run('main', repo);
    thread('main-session', repo, 100);
    db.close();
    const result = await listCodexSessions(worktree, { codexHome });
    assert.deepEqual(ids(result), ['main-session']);
    assert.equal(result.matchedProjects[0].id, 'main');
    assert.equal(result.repoPath, worktree);
});

test('WAL 中未 checkpoint 的新会话可见，读取前后源文件与边车保持一致', sqliteOnly, async t => {
    const { codexHome, repo } = await fixture(t);
    const { db, thread } = database(path.join(codexHome, 'state_5.sqlite'), true);
    try {
        thread('live', repo, 1);
        const before = await snapshot(codexHome);
        assert.ok(before.some(f => f.name.endsWith('-wal')));
        assert.deepEqual(ids(await listCodexSessions(repo, { codexHome })), ['live']);
        assert.deepEqual(await snapshot(codexHome), before);
    } finally { db.close(); }
    const closed = await snapshot(codexHome);
    assert.equal(closed.length, 1);
    assert.deepEqual(ids(await listCodexSessions(repo, { codexHome })), ['live']);
    assert.deepEqual(await snapshot(codexHome), closed);
});

test('非临时仓库的全部会话隐藏临时目录测试噪音，数量默认 40、最多 100', sqliteOnly, async t => {
    const { codexHome, repo } = await fixture(t);
    const { db, thread } = database(path.join(codexHome, 'state.sqlite'));
    const nonTemp = path.join(path.parse(repo).root, 'branch-lens-example-project');
    for (let i = 0; i < 102; i++) thread('thread-' + i, nonTemp, i);
    thread('temp', repo, 200);
    db.close();
    assert.equal((await listCodexSessions(nonTemp, { codexHome })).sessions.length, 40);
    const result = await listCodexSessions(nonTemp, { codexHome, includeAll: true, limit: 500 });
    assert.equal(result.sessions.length, 100);
    assert.equal(result.sessions[0].id, 'thread-101');
    assert.ok(!result.sessions.some(s => s.id === 'temp'));
    assert.deepEqual(ids(await listCodexSessions(repo, { codexHome, includeAll: true, limit: 1 })), ['temp']);
});

test('索引缺失、损坏或被锁时读取 rollout 首条用户消息', async t => {
    const { codexHome, repo } = await fixture(t);
    const day = path.join(codexHome, 'sessions', '2026', '11', '27');
    await mkdir(day, { recursive: true });
    const meta = { type: 'session_meta', payload: { id: 'history', cwd: repo, git: { branch: 'feature' }, timestamp: '2026-11-27T03:00:00Z' } };
    const file = path.join(day, 'rollout-history.jsonl');
    await writeFile(file, [
        meta, { type: 'turn_context', payload: {} },
        { type: 'response_item', payload: { role: 'user', content: [{ type: 'input_text', text: ' 继续\n 开发 ' }] } },
        { type: 'event_msg', payload: { type: 'user_message', message: '后续消息' } }
    ].map(v => JSON.stringify(v)).join('\n'));
    await writeFile(path.join(day, 'rollout-unfinished.jsonl'), '{');
    const before = await snapshot(day);
    const verify = async () => {
        const result = await listCodexSessions(repo, { codexHome });
        assert.deepEqual(ids(result), ['history']);
        assert.equal(result.sessions[0].title, '继续 开发');
        assert.equal(result.sessions[0].gitBranch, 'feature');
        assert.equal(result.sessions[0].updatedAt, '2026-11-27T03:00:00.000Z');
        assert.ok(result.warning);
    };
    await verify();
    const dbPath = path.join(codexHome, 'state_5.sqlite');
    await writeFile(dbPath, '损坏的索引');
    await verify();
    if (sqlite) {
        await rm(dbPath);
        const { db } = database(dbPath);
        try {
            db.exec('BEGIN EXCLUSIVE');
            await verify();
        } finally { db.close(); }
    }
    assert.deepEqual(await snapshot(day), before);
});

test('默认 Codex 目录缺失时返回不可用且不创建目录', async t => {
    const { dir, repo } = await fixture(t);
    const original = { CODEX_HOME: process.env.CODEX_HOME, HOME: process.env.HOME };
    t.after(() => {
        for (const [key, value] of Object.entries(original)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    delete process.env.CODEX_HOME;
    process.env.HOME = dir;
    const result = await listCodexSessions(repo);
    assert.equal(result.codexHome, path.join(dir, '.codex'));
    assert.equal(result.available, false);
    assert.deepEqual(result.sessions, []);
    assert.ok(!(await readdir(dir)).includes('.codex'));
});

test('发现路由返回当前仓库项目、支持 all 与 projectId 并拒绝非法项目 ID', sqliteOnly, async t => {
    const { dir, repo, codexHome } = await fixture(t);
    const oldHome = process.env.BRANCH_LENS_HOME;
    const oldCodex = process.env.CODEX_HOME;
    process.env.BRANCH_LENS_HOME = path.join(dir, 'branch-lens');
    process.env.CODEX_HOME = codexHome;
    t.after(() => {
        if (oldHome === undefined) delete process.env.BRANCH_LENS_HOME; else process.env.BRANCH_LENS_HOME = oldHome;
        if (oldCodex === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldCodex;
    });
    execFileSync('git', ['-C', repo, 'init', '-b', 'main']);
    const { db, thread } = database(path.join(codexHome, 'state_5.sqlite'));
    db.exec("INSERT INTO projects VALUES ('a','本项目',0)");
    db.prepare('INSERT INTO project_roots VALUES(?, 0, ?)').run('a', repo);
    thread('one', repo, 1);
    thread('two', path.join(dir, 'elsewhere'), 2);
    db.close();
    const { app, store } = createApp({ serverPort: 4950 });
    await store.select(repo);
    for (const [query, expected] of [['', ['one']], ['?all=true', ['one', 'two']], ['?all=1', ['one', 'two']], ['?all=1&projectId=a', ['one']]] as const) {
        const res = await app.request('/api/agent/codex-sessions' + query);
        assert.equal(res.status, 200);
        const result = await res.json() as CodexSessionsResponse;
        assert.deepEqual(ids(result), expected);
        assert.equal(result.codexHome, codexHome);
        assert.equal(result.repoPath, repo);
        assert.deepEqual(result.matchedProjects, result.allProjects);
    }
    assert.equal((await app.request('/api/agent/codex-sessions?projectId=bad%20id')).status, 400);
});
