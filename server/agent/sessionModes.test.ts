import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readCodexTraffic } from '../../test/fixtures/codexTraffic.js';
import { createApp } from '../app.js';
import { repoHash } from '../git/tree.js';
import type { AgentTask, CreateRaceResponse } from '../types.js';

const TEST_TIMEOUT_MS = 30000;
const FAKE_CODEX_SCRIPT = path.resolve(process.cwd(), 'test/fixtures/fake-codex.mjs');
const FAKE_ENV_KEYS = [
    'FAKE_CODEX_FORK_FAIL',
    'FAKE_CODEX_LOG_FILE',
    'FAKE_CODEX_EDIT_FILE',
    'FAKE_CODEX_EDIT_CONTENT',
    'FAKE_CODEX_SCRIPT_FILE'
] as const;

function gitSync(cwd: string, args: string[]): string {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

async function setup(t: TestContext) {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'branch-lens-modes-')));
    const previousHome = process.env.BRANCH_LENS_HOME;
    const previousPath = process.env.PATH || '';
    const savedEnv = Object.fromEntries(FAKE_ENV_KEYS.map(k => [k, process.env[k]]));
    for (const k of FAKE_ENV_KEYS) delete process.env[k];

    process.env.BRANCH_LENS_HOME = path.join(root, 'home');
    const fakeBinDir = path.join(root, 'bin');
    await mkdir(fakeBinDir, { recursive: true });
    const fakeCodexBin = path.join(fakeBinDir, 'codex');
    await writeFile(fakeCodexBin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_CODEX_SCRIPT)} "$@"\n`);
    await chmod(fakeCodexBin, 0o755);
    process.env.PATH = `${fakeBinDir}${path.delimiter}${previousPath}`;

    const repoDir = path.join(root, 'repo');
    await mkdir(path.join(repoDir, 'src'), { recursive: true });
    gitSync(repoDir, ['init', '-b', 'main']);
    gitSync(repoDir, ['config', 'user.email', 'agent@example.com']);
    gitSync(repoDir, ['config', 'user.name', 'Agent Test']);
    await writeFile(path.join(repoDir, 'package.json'), JSON.stringify({
        name: 'demo-app', scripts: { dev: 'vite', typecheck: 'tsc --noEmit' }
    }, null, 2));
    await writeFile(path.join(repoDir, 'src', 'App.tsx'), 'export const App = () => <h1>原标题</h1>;\n');
    gitSync(repoDir, ['add', 'package.json', 'src/App.tsx']);
    gitSync(repoDir, ['commit', '-m', '初始提交']);

    const realRepo = await realpath(repoDir);
    const hash = repoHash(realRepo);
    const fx = { root, repoDir: realRepo, hash };
    const ctx = createApp({ serverPort: 4950 });
    await ctx.store.select(realRepo);

    t.after(async () => {
        try { await ctx.taskRunner.cancelAll(); }
        finally {
            process.env.PATH = previousPath;
            if (previousHome === undefined) delete process.env.BRANCH_LENS_HOME;
            else process.env.BRANCH_LENS_HOME = previousHome;
            for (const k of FAKE_ENV_KEYS) {
                if (savedEnv[k] === undefined) delete process.env[k];
                else process.env[k] = savedEnv[k];
            }
            await rm(root, { recursive: true, force: true });
        }
    });
    return { fx, ...ctx };
}

for (const sessionMode of ['fork', 'resume'] as const) {
    for (const mode of ['direct', 'plan-first'] as const) {
        test(`历史会话 ${sessionMode} / ${mode}：检查 app-server 首次调用、方案重做、执行和追问的线程归属`, { timeout: TEST_TIMEOUT_MS }, async t => {
            const { fx, taskRunner, taskStore } = await setup(t);
            const base = 'history-thread';
            const callLog = path.join(fx.root, 'calls.jsonl');
            const script = path.join(fx.root, 'steps.json');
            const plan = { resultJson: { summary: '调整标题', steps: [], files: [], risks: [], questions: [], confidence: 'high' } };
            const edit = (text: string) => ({ editFile: 'src/App.tsx', editContent: text, resultJson: { summary: text } });
            await writeFile(script, JSON.stringify([
                ...(mode === 'plan-first' ? [plan, plan] : []), edit('初版修改'), edit('追问修改')
            ]));
            process.env.FAKE_CODEX_LOG_FILE = callLog;
            process.env.FAKE_CODEX_SCRIPT_FILE = script;

            const task = await taskRunner.createTask(fx.repoDir, {
                kind: 'code-change', sourceRef: 'main', instruction: '调整标题',
                sessionMode, baseSessionId: base, baseSessionTitle: '原会话', mode
            });
            const reload = async () => {
                await taskRunner.waitForIdle();
                const saved = await taskStore.get(fx.hash, task.id);
                assert.ok(saved);
                assert.equal(saved.usedSessionMode, sessionMode, saved.error || undefined);
                assert.equal(saved.baseSessionId, base);
                assert.equal(saved.baseSessionTitle, '原会话');
                return saved;
            };

            const first = await reload();
            const own = first.codexSessionId;
            assert.ok(own);
            if (sessionMode === 'fork') assert.notEqual(own, base);
            else assert.equal(own, base);

            if (mode === 'plan-first') {
                assert.equal(first.status, 'awaiting');
                await taskRunner.rejectPlan(fx.repoDir, fx.hash, task.id, { feedback: '只改标题' });
                const revised = await reload();
                assert.equal(revised.status, 'awaiting');
                assert.equal(revised.codexSessionId, own);
                await taskRunner.approvePlan(fx.repoDir, fx.hash, task.id, {});
            }

            const executed = await reload();
            assert.equal(executed.status, 'done', executed.error || undefined);
            assert.match(executed.taskBranch, /^bl\/task-/);
            await taskRunner.followUpTask(fx.repoDir, fx.hash, task.id, { message: '再调整一次' });
            const final = await reload();
            assert.equal(final.status, 'done', final.error || undefined);
            assert.equal(final.codexSessionId, own);

            assert.ok(executed.worktreePath);
            const worktree = await realpath(executed.worktreePath);
            const traffic = await readCodexTraffic(callLog);
            const threads = traffic.filter(m => m.method === 'thread/start' || m.method === 'thread/fork' || m.method === 'thread/resume');
            const turns = traffic.filter(m => m.method === 'turn/start');
            const names = traffic.filter(m => m.method === 'thread/name/set');
            assert.equal(threads.length, mode === 'plan-first' ? 4 : 2);
            assert.equal(turns.length, threads.length);
            assert.equal(names.length, sessionMode === 'fork' ? 1 : 0);
            if (names.length === 1) assert.equal(names[0].params.threadId, own);

            for (const [i, open] of threads.entries()) {
                assert.equal(open.method, i === 0 ? (sessionMode === 'fork' ? 'thread/fork' : 'thread/resume') : 'thread/resume');
                assert.equal(open.params.threadId, i === 0 ? base : own);
                if (open.method === 'thread/fork') assert.equal(open.params.cwd, fx.repoDir);
                assert.equal(turns[i].params.threadId, own);
                assert.equal(await realpath(turns[i].params.cwd), worktree);
                assert.notEqual(turns[i].params.cwd, fx.repoDir);
                assert.deepEqual((turns[i].params.sandboxPolicy as { type: string }).type,
                    mode === 'plan-first' && i < 2 ? 'readOnly' : 'workspaceWrite');
            }

            // 全量流量确认每轮结束均卸载并按 main repo cwd 归位，Codex Desktop 可见
            const full = await readCodexTraffic(callLog, { includeCwdRestore: true });
            const restores = full.filter(m => m.method === 'thread/resume' && m.params.cwd === fx.repoDir && m.params.sandbox === 'read-only');
            assert.equal(restores.length, threads.length);
        });
    }
}

test('分叉前置失败后回退新会话、记录原因，后续追问只续接新 ID', { timeout: TEST_TIMEOUT_MS }, async t => {
    const { fx, taskRunner, taskStore } = await setup(t);
    const callLog = path.join(fx.root, 'calls.jsonl');
    process.env.FAKE_CODEX_LOG_FILE = callLog;
    process.env.FAKE_CODEX_FORK_FAIL = '1';
    process.env.FAKE_CODEX_EDIT_FILE = 'src/App.tsx';
    process.env.FAKE_CODEX_EDIT_CONTENT = '新会话修改';

    const task = await taskRunner.createTask(fx.repoDir, {
        kind: 'code-change', sourceRef: 'main', instruction: '修改标题',
        sessionMode: 'fork', baseSessionId: 'parent'
    });
    await taskRunner.waitForIdle();
    const fresh = await taskStore.get(fx.hash, task.id);
    assert.equal(fresh?.status, 'done', fresh?.error || undefined);
    assert.equal(fresh.usedSessionMode, 'new');
    assert.ok(fresh.codexSessionId && fresh.codexSessionId !== 'parent');
    const events = await taskStore.readEvents(fx.hash, task.id);
    assert.ok(events.some(e => e.kind === 'status' && e.text.includes('cannot fork')));

    process.env.FAKE_CODEX_EDIT_CONTENT = '新会话追问';
    await taskRunner.followUpTask(fx.repoDir, fx.hash, task.id, { message: '继续修改' });
    await taskRunner.waitForIdle();
    const final = await taskStore.get(fx.hash, task.id);
    assert.equal(final?.usedSessionMode, 'new');
    assert.equal(final?.codexSessionId, fresh.codexSessionId);

    const threads = (await readCodexTraffic(callLog))
        .filter((m): m is Extract<Awaited<ReturnType<typeof readCodexTraffic>>[number], { method: 'thread/start' | 'thread/fork' | 'thread/resume' }> =>
            m.method === 'thread/start' || m.method === 'thread/fork' || m.method === 'thread/resume');
    assert.deepEqual(threads.map(m => m.method), ['thread/fork', 'thread/start', 'thread/resume']);
    assert.equal(threads[2].method, 'thread/resume');
    if (threads[2].method === 'thread/resume') {
        assert.equal(threads[2].params.threadId, fresh.codexSessionId);
    }
});

test('分叉已执行命令时不重试，返回父 ID 或空 ID 时不进入可批准状态', { timeout: TEST_TIMEOUT_MS }, async t => {
    const { fx, taskRunner, taskStore } = await setup(t);
    const script = path.join(fx.root, 'steps.json');
    const log = path.join(fx.root, 'calls.jsonl');
    process.env.FAKE_CODEX_LOG_FILE = log;
    process.env.FAKE_CODEX_SCRIPT_FILE = script;
    await writeFile(script, JSON.stringify([
        { forkThreadId: 'parent', resultJson: { summary: '不应采用父ID', steps: [], files: [], risks: [], questions: [], confidence: 'high' } },
        { forkThreadId: '', resultJson: { summary: '不应采用空ID', steps: [], files: [], risks: [], questions: [], confidence: 'high' } },
        {
            forkThreadId: 'child-3',
            jsonl: [{ method: 'item/started', params: { item: { id: 'cmd_1', type: 'commandExecution', command: '检查代码' } } }],
            stderr: 'failed to fork',
            exitCode: 2
        }
    ]));

    for (let i = 0; i < 3; i++) {
        const task = await taskRunner.createTask(fx.repoDir, {
            kind: 'code-change', sourceRef: 'main', mode: 'plan-first', instruction: '检查标题',
            sessionMode: 'fork', baseSessionId: 'parent'
        });
        await taskRunner.waitForIdle();
        const failed = await taskStore.get(fx.hash, task.id);
        assert.equal(failed?.status, 'failed');
        assert.notEqual(failed.codexSessionId, 'parent');
        if (i < 2) assert.equal(failed.codexSessionId, undefined);
        assert.match(failed.error || '', i < 2 ? /子会话 ID/ : /failed to fork/);
    }
    const traffic = await readCodexTraffic(log);
    assert.equal(traffic.filter(m => m.method === 'initialize').length, 3);
});

test('配置、任务请求的会话校验、解绑、仓库默认值、单次覆盖及赛马 resume 安全分叉隔离', { timeout: TEST_TIMEOUT_MS }, async t => {
    const { fx, app, store, taskRunner } = await setup(t);
    const request = (url: string, method: string, body: unknown) => app.request(url, {
        method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    const config = (repoConfig: object) => request('/api/config', 'PUT', { repoConfig });
    const create = (binding: object) => request('/api/tasks', 'POST', {
        kind: 'review', sourceRef: 'main', instruction: '审查标题', ...binding
    });

    for (const invalid of [
        { codexSessionMode: null }, { codexSessionMode: 'copy' }, { codexProjectId: 'a b' },
        { codexProjectId: 23 }, { codexSessionId: '-p' }, { codexSessionId: 'a'.repeat(129) },
        { codexSessionId: 'ab\u0085cd' }, { codexSessionTitle: [] }
    ]) assert.equal((await config(invalid)).status, 400);

    for (const invalid of [
        { sessionMode: 'bad' }, { sessionMode: 'fork' }, { sessionMode: 'resume', baseSessionId: ' ' },
        ...['-p', 'a\nb', 'a'.repeat(129), 42].map(baseSessionId => ({ sessionMode: 'fork', baseSessionId }))
    ]) assert.equal((await create(invalid)).status, 400);

    const longTitle = '题'.repeat(160);
    const saved = await config({
        codexProjectId: 'project', codexSessionMode: 'fork', codexSessionId: 'parent',
        codexSessionTitle: '  ' + longTitle + '多余  ', devCommand: 'npm run dev'
    });
    assert.equal(saved.status, 200);
    assert.equal((await store.read()).repoConfigs[fx.repoDir].codexSessionTitle, longTitle);

    for (const [binding, expectedMode, expectedId, expectedTitle] of [
        [{}, 'fork', 'parent', longTitle],
        [{ sessionMode: 'resume', baseSessionId: ' other ' }, 'resume', 'other', undefined],
        [{ sessionMode: 'resume', baseSessionTitle: '自选标题' }, 'resume', 'parent', '自选标题'],
        [{ sessionMode: 'new', baseSessionId: 'parent', baseSessionTitle: '忽略' }, 'new', undefined, undefined]
    ] as const) {
        const res = await create(binding);
        assert.equal(res.status, 201);
        const task = await res.json() as AgentTask;
        assert.deepEqual([task.sessionMode, task.baseSessionId, task.baseSessionTitle], [expectedMode, expectedId, expectedTitle]);
        await taskRunner.waitForIdle();
        const persisted = await (await app.request('/api/tasks/' + task.id)).json() as AgentTask;
        assert.equal(persisted.usedSessionMode, expectedMode);
        assert.equal(persisted.status, 'done', persisted.error || undefined);
    }

    // M4-1 多方案赛马：即使用户选择 resume，也必须安全转为各候选独立 fork，避免并发写乱同一原会话
    const raceLog = path.join(fx.root, 'race-calls.jsonl');
    process.env.FAKE_CODEX_LOG_FILE = raceLog;
    process.env.FAKE_CODEX_EDIT_FILE = 'src/App.tsx';
    process.env.FAKE_CODEX_EDIT_CONTENT = '赛马改动';
    const raceRes = await request('/api/tasks/race', 'POST', {
        kind: 'code-change',
        sourceRef: 'main',
        instruction: '并行优化标题',
        sessionMode: 'resume',
        baseSessionId: 'parent',
        baseSessionTitle: '原会话',
        count: 2
    });
    assert.equal(raceRes.status, 201);
    const raceData = await raceRes.json() as CreateRaceResponse;
    assert.equal(raceData.tasks.length, 2);
    await taskRunner.waitForIdle();
    const settledRace = await Promise.all(
        raceData.tasks.map(async item => (await app.request('/api/tasks/' + item.id)).json() as Promise<AgentTask>)
    );
    for (const item of settledRace) {
        assert.equal(item.status, 'done', item.error || undefined);
        assert.equal(item.sessionMode, 'fork');
        assert.equal(item.usedSessionMode, 'fork');
        assert.equal(item.baseSessionId, 'parent');
        assert.ok(item.codexSessionId && item.codexSessionId !== 'parent');
    }
    assert.notEqual(settledRace[0].codexSessionId, settledRace[1].codexSessionId);
    const raceThreads = (await readCodexTraffic(raceLog))
        .filter(m => m.method === 'thread/start' || m.method === 'thread/fork' || m.method === 'thread/resume');
    assert.deepEqual(raceThreads.map(m => m.method), ['thread/fork', 'thread/fork']);

    assert.equal((await config({ codexProjectId: '', codexSessionMode: '', codexSessionId: '', codexSessionTitle: '' })).status, 200);
    assert.deepEqual((await store.read()).repoConfigs[fx.repoDir], { devCommand: 'npm run dev' });
    const unbound = await (await create({})).json() as AgentTask;
    assert.equal(unbound.sessionMode, 'new');
    await taskRunner.waitForIdle();
});
