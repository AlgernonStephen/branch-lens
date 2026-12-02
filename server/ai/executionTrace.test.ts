import assert from 'node:assert/strict';
import { mkdir, readFile, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { constants, zstdCompressSync } from 'node:zlib';
import { conversationFile, conversationLines, MiB, repoConversationMatcher } from '../agent/conversationFiles.js';
import { discoverDshConversations } from '../agent/dshSessions.js';
import { taskWorktreePath } from '../agent/taskWorkspace.js';
import { createApp } from '../app.js';
import { git, repoHash } from '../git/tree.js';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import type { AgentTask, CodexSessionsResponse, ExecutionTraceResponse, ProjectChronicle, RepoTreeResponse, TraceSessionsResponse } from '../types.js';

const clock = (ms: number) => Date.parse('2026-02-01T00:00:00Z') + ms;
const at = (ms: number) => new Date(clock(ms)).toISOString();
const jsonl = (rows: unknown[]) => rows.map(row => JSON.stringify(row) + '\n').join('');
const traceUrl = '/api/repo/chronicle/trace';
const listUrl = '/api/repo/chronicle/traces';

async function fixture(t: TestContext) {
    const f = await reportFixture(t);
    const dsh = path.join(f.dir, 'dsh');
    const codex = path.join(f.dir, 'codex');
    testEnv(t, 'BRANCH_LENS_DSH_HOME', dsh);
    testEnv(t, 'BRANCH_LENS_CODEX_HOME', codex);
    const server = createApp({ serverPort: 4950 });
    t.after(() => server.closeChronicleEnrichment());
    await server.taskRunner.ensureRecovered();
    await server.store.select(f.repo);
    await server.store.update({ ai: { provider: 'none' } });
    async function read<T>(url: string) {
        const response = await server.app.request(url);
        assert.equal(response.status, 200, response.status === 200 ? undefined : await response.text());
        return await response.json() as T;
    }
    const post = (url: string, body: unknown) => server.app.request(url, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    return { ...f, ...server, dsh, codex, read, post };
}

async function fileAt(home: string, name: string, content: string | Buffer) {
    const file = path.join(home, 'sessions', name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
    return file;
}

const header = (id: string, cwd: string, extra = {}) => ({ type: 'session', version: 4, id, cwd, createdAt: clock(0), ...extra });
const dshEvent = (type: string, time: number, data: object) => ({ type, time: clock(time), data });
const chunk = (type: string, time: number, data = {}) => ({ type: 'chunk', time: clock(time), chunk: { type, ...data } });
const dshUsage = { inputTokens: 15, outputTokens: 12, cacheReadTokens: 4, cacheWriteTokens: 0, totalTokens: 27 };
function dshTurn(turn: number, start: number, prompt = `第 ${turn} 轮需求`) {
    const key = { turn, step: 1 };
    const callId = `call-${turn}`;
    return [
        dshEvent('turn/start', start, { turn }),
        dshEvent('step/start', start + 10, key),
        dshEvent('system/message', start + 15, { message: { content: [{ type: 'text', text: '系统设置' }] } }),
        dshEvent('user/message', start + 20, { content: prompt, source: { kind: 'user' } }),
        dshEvent('request/header', start + 30, { header: { config: { model: '请求模型' } } }),
        dshEvent('assistant/message', start + 1240, {
            ...key,
            message: { content: [{ type: 'reasoning', text: '检查功能' }, { type: 'text', text: '开始查阅' }] },
            [turn % 2 ? 'events' : 'stream']: [
                chunk('block-start', start + 230),
                { type: 'reasoning-chunks', time0: clock(start + 235), dt: [0, 5] },
                chunk('usage', start + 1220, { usage: dshUsage }),
                chunk('finish', start + 1230, { replayState: { response: { model: '真实模型' } } })
            ]
        }),
        dshEvent('tool/call', start + 1250, { ...key, callId, name: '查找文件', arguments: { path: 'src/index.ts' } }),
        dshEvent('tool/result', start + 1275, {
            ...key, message: { toolCallId: callId, content: [{ type: 'text', text: '输出\n[exit code: 0]' }] }
        }),
        dshEvent('step/end', start + 1280, key),
        dshEvent('turn/end', start + 1300, { turn, reason: 'end' })
    ];
}
const compressed = (rows: unknown[]) => Buffer.concat(rows.map(row => zstdCompressSync(jsonl([row]))));

function codexEvent(type: string, ms: number, payload: object) { return { type, timestamp: at(ms), payload }; }
const codexMeta = (id: string, cwd: string) => codexEvent('session_meta', 0, { id, cwd, title: 'Codex 轨迹', git: { branch: 'main' } });
const message = (role: string, ms: number, text: string) =>
    codexEvent('response_item', ms, { type: 'message', role, content: [{ type: 'output_text', text }] });

function makeTask(repo: string, fields: Partial<AgentTask> = {}): AgentTask {
    return {
        id: 'task-001', repoHash: repoHash(repo), kind: 'code-change', title: '任务标题', instruction: '添加功能',
        sourceRef: 'main', taskBranch: 'bl/task-001', worktreePath: null,
        context: { route: '/', viewport: { width: 800, height: 600 } }, mode: 'plan-first', agent: 'codex',
        status: 'done', createdAt: at(50), updatedAt: at(500), ...fields
    };
}

test('共享行读取器读取串联、校验和、跳帧和断行，严格执行字节边界', async t => {
    const f = await fixture(t);
    const checksum = { params: { [constants.ZSTD_c_checksumFlag]: 1 } };
    const utf8 = Buffer.from('甲\n乙\n丙');
    const skippable = Buffer.from([0x50, 0x2a, 0x4d, 0x18, 4, 0, 0, 0, 0x28, 0xb5, 0x2f, 0xfd]);
    const file = await fileAt(f.dsh, 'boundaries.jsonl.zstd', Buffer.concat([
        zstdCompressSync(utf8.subarray(0, 2), checksum), skippable,
        zstdCompressSync(utf8.subarray(2, 7)), zstdCompressSync(utf8.subarray(7), checksum)
    ]));
    const info = (await conversationFile(file))!;
    async function read(input = info.size, output = utf8.length, line = 3) {
        const result = [];
        for await (const item of conversationLines(info, { input, output, line }, true)) result.push(item);
        return result;
    }
    assert.deepEqual(await read(), [
        { text: '甲', terminated: true }, { text: '乙', terminated: true }, { text: '丙', terminated: false }
    ]);
    await assert.rejects(read(info.size - 1));
    await assert.rejects(read(info.size, utf8.length - 1));
    await assert.rejects(read(info.size, utf8.length, 2));
});

test('DSH v4 多帧保留全部轮次和三轨步骤，实际时间与用量支持 TTFT 和 TPS', async t => {
    const f = await fixture(t);
    const rows = [header('dsh-1', f.repo, { title: '两轮对话' }), ...dshTurn(1, 1000), ...dshTurn(2, 3000)];
    const disk = compressed(rows);
    const file = await fileAt(f.dsh, 'session-dsh-1/session.v4.jsonl.zstd', disk);
    const lines = [];
    for await (const { text } of conversationLines((await conversationFile(file))!, { input: MiB, output: MiB, line: MiB }, true)) {
        lines.push(JSON.parse(text));
    }
    assert.deepEqual(lines, rows);
    const discovered = await discoverDshConversations(await repoConversationMatcher(f.repo));
    const turns = await discovered.read();
    assert.deepEqual(turns.map(turn => turn.timestamp), [at(1020), at(3020)]);
    const list = await f.read<TraceSessionsResponse>(listUrl);
    assert.deepEqual(list.sessions.map(session => [session.id, session.turnCount, session.model]), [['dsh-1', 2, '真实模型']]);
    const { trace } = await f.read<ExecutionTraceResponse>(traceUrl);
    assert.ok(trace);
    assert.equal(trace.source, 'dsh');
    assert.deepEqual(new Set(trace.steps.map(step => step.lane)), new Set(['input', 'model', 'tool']));
    assert.equal(trace.steps.find(step => step.kind === 'thinking')?.thinkingText, '检查功能');
    assert.equal(trace.steps.find(step => step.kind === 'tool_result')?.durationMs, 25);
    assert.equal(trace.steps.find(step => step.kind === 'tool_result')?.exitCode, 0);
    const model = trace.steps.filter(step => step.kind === 'assistant');
    assert.deepEqual(model.map(step => [step.turnIndex, step.tokens, step.startedAt, step.durationMs, step.ttftMs, step.generationMs, step.tps]), [
        [1, dshUsage, at(1030), 1200, 200, 1000, 12],
        [2, dshUsage, at(3030), 1200, 200, 1000, 12]
    ]);
    assert.deepEqual([trace.summary.callCount, trace.summary.toolCallCount, trace.summary.avgTtftMs, trace.summary.avgTps], [2, 2, 200, 12]);
    assert.equal(trace.summary.tokens?.totalTokens, 54);
    const focus = await f.read<ExecutionTraceResponse>(`${traceUrl}?nodeId=dsh:dsh-1:${turns[1].eventIndex}`);
    assert.equal(focus.focusTurnIndex, 2);
    assert.deepEqual(await readFile(file), disk);
});

test('DSH v4 瀑布只使用最早到最后一个真实步骤的时间', async t => {
    const f = await fixture(t);
    const start = 25 * 60 * 60 * 1000;
    await fileAt(f.dsh, 'idle-session/session.v4.jsonl.zstd', compressed([
        header('idle-session', f.repo),
        ...['permission/preset', 'sandbox/mode', 'approval/policy', 'session/end-seed', 'model/selection']
            .map((type, index) => dshEvent(type, index + 1, {})),
        dshEvent('turn/start', start - 10, { turn: 1 }),
        dshEvent('request/header', start, {}),
        dshEvent('user/message', start + 10, { content: '实际输入', source: { kind: 'user' } }),
        dshEvent('tool/call', start + 1000, { callId: 'lookup', name: '查找文件' }),
        dshEvent('tool/result', start + 2000, { callId: 'lookup', content: '查找完成' }),
        dshEvent('assistant/message', start + 47500, { content: '实际回复' }),
        dshEvent('turn/end', start + 48000, { turn: 1, reason: 'end' }),
        dshEvent('model/selection', start + 60000, { model: '后续选择' })
    ]));
    const { trace } = await f.read<ExecutionTraceResponse>(`${traceUrl}?source=dsh&sessionId=idle-session`);
    assert.ok(trace);
    assert.deepEqual([trace.startedAt, trace.endedAt, trace.summary.totalDurationMs], [at(start), at(start + 47500), 47500]);
    assert.deepEqual(trace.steps.map(step => [step.lane, step.offsetMs]),
        [['input', 10], ['tool', 1000], ['tool', 1000], ['model', 0]]);
});

test('Codex 投影消息、工具与真实用量，脱敏所有文本且不输出加密思考', async t => {
    const f = await fixture(t);
    const key = 'sk-' + 'a'.repeat(22);
    const github = 'ghp_' + 'b'.repeat(26);
    const oauth = 'gho_' + 'c'.repeat(26);
    const npm = 'npm_' + 'd'.repeat(26);
    const bearer = 'example.bearer.token-123456';
    const password = 'two secret words';
    const encrypted = 'ciphertext-that-must-never-appear';
    const long = '甲'.repeat(40_000);
    const last = { input_tokens: 10, cached_input_tokens: 4, cache_write_input_tokens: 2, output_tokens: 6, reasoning_output_tokens: 3, total_tokens: 16 };
    const rows = [
        codexMeta('codex-1', f.repo),
        codexEvent('turn_context', 10, { model: '已记录模型' }),
        message('developer', 15, `OPENAI_API_KEY="${key}"`),
        codexEvent('event_msg', 20, { type: 'task_started', turn_id: 'turn-1' }),
        message('user', 30, `请检查令牌 ${github}`),
        codexEvent('event_msg', 30, { type: 'user_message', message: `请检查令牌 ${github}` }),
        codexEvent('response_item', 40, { type: 'reasoning', summary: [], encrypted_content: encrypted }),
        codexEvent('response_item', 41, { type: 'reasoning', summary: [{ type: 'summary_text', text: `已读 ${oauth}` }], encrypted_content: encrypted }),
        codexEvent('response_item', 50, {
            type: 'custom_tool_call', call_id: 'exec-id', name: 'exec',
            input: { Authorization: 'Bearer ' + bearer, PASSWORD: password, registry: npm, encrypted_content: encrypted, long }
        }),
        codexEvent('response_item', 51, {
            type: 'function_call', call_id: 'small-args', name: '读取设置',
            arguments: { TOKEN: key, encrypted_content: encrypted }
        }),
        codexEvent('response_item', 70, {
            type: 'custom_tool_call_output', call_id: 'exec-id', output: `[exit code: 7] TOKEN=${key} ${long}`
        }),
        message('assistant', 75, `处理中 ${long}`),
        codexEvent('event_msg', 80, { type: 'token_count', info: { last_token_usage: last, total_token_usage: last } }),
        codexEvent('event_msg', 81, { type: 'token_count', info: { last_token_usage: last, total_token_usage: last } }),
        codexEvent('event_msg', 90, { type: 'task_complete', turn_id: 'turn-1' })
    ];
    const disk = jsonl(rows) + '{"type":';
    const file = await fileAt(f.codex, '1.jsonl', disk);
    const { trace, focusTurnIndex } = await f.read<ExecutionTraceResponse>(`${traceUrl}?source=codex&sessionId=codex-1&turnIndex=1`);
    assert.ok(trace);
    assert.equal(focusTurnIndex, 1);
    assert.equal(trace.model, '已记录模型');
    assert.deepEqual([trace.startedAt, trace.endedAt, trace.summary.totalDurationMs], [at(15), at(75), 60]);
    assert.equal(trace.steps.filter(step => step.kind === 'user').length, 1);
    assert.equal(trace.steps.find(step => step.kind === 'thinking')?.thinkingText, '加密思考内容');
    const output = trace.steps.find(step => step.kind === 'tool_result')!;
    assert.deepEqual([output.toolName, output.exitCode, output.durationMs, output.status], ['exec', 7, 20, 'error']);
    assert.equal(output.toolOutput?.length, 16_000);
    assert.equal(trace.steps.find(step => step.kind === 'tool_call')?.toolArgs?.length, 16_000);
    const raw = trace.steps.find(step => step.toolCallId === 'small-args')?.rawPayload;
    assert.ok(raw && JSON.parse(raw).arguments.includes('[REDACTED]'));
    assert.equal(trace.steps.find(step => step.kind === 'assistant')?.previewText?.length, 16_000);
    assert.deepEqual(trace.summary.tokens, { inputTokens: 10, cacheReadTokens: 4, cacheWriteTokens: 2, outputTokens: 6, reasoningTokens: 3, totalTokens: 16 });
    assert.equal(trace.summary.callCount, 1);
    assert.equal(trace.summary.errorCount, 1);
    assert.equal(trace.summary.avgTtftMs, undefined);
    assert.equal(trace.summary.avgTps, undefined);
    const exposed = JSON.stringify(trace);
    for (const secret of [key, github, oauth, npm, bearer, password, encrypted, 'encrypted_content']) assert.ok(!exposed.includes(secret), secret);
    assert.ok(exposed.includes('[REDACTED]'));
    assert.equal(await readFile(file, 'utf8'), disk);

    await fileAt(f.codex, 'timed.jsonl', jsonl([
        codexMeta('codex-timed', f.repo),
        codexEvent('event_msg', 100, { type: 'task_started', turn_id: 'timed' }),
        message('assistant', 500, '已完成'),
        codexEvent('event_msg', 540, { type: 'task_complete', duration_ms: 439, time_to_first_token_ms: 120 })
    ]));
    const timed = (await f.read<ExecutionTraceResponse>(`${traceUrl}?sessionId=codex-timed`)).trace!;
    assert.deepEqual(timed.steps.map(step => [step.durationMs, step.ttftMs]), [[undefined, undefined], [439, 120]]);
    assert.deepEqual([timed.summary.avgTtftMs, timed.summary.tokens], [120, undefined]);
});

test('任务轨迹覆盖真实事件与后续追问，优先读取任务清理前的 Codex 日志', async t => {
    const f = await fixture(t);
    const task = await f.taskStore.create(makeTask(f.repo, {
        codexSessionId: 'codex-task', plan: '已记录方案', resultSummary: '交付结束',
        timeline: [{ ts: at(100), status: 'awaiting' }, { ts: at(500), status: 'done' }],
        followUps: [{ prompt: '补充要求', createdAt: at(300), outcomeSummary: '已补充' }]
    }));
    await f.taskStore.appendEvent(task.repoHash, task.id, '{}', { ts: at(120), kind: 'thinking', text: '检查任务范围' });
    await f.taskStore.appendEvent(task.repoHash, task.id, '{}', { ts: at(320), kind: 'command', text: '查询日志' });
    const route = `/api/tasks/${task.id}/trace`;
    const first = (await f.read<ExecutionTraceResponse>(route)).trace!;
    assert.equal(first.source, 'branch-lens-task');
    assert.equal(first.summary.tokens, undefined);
    assert.equal(first.summary.avgTtftMs, undefined);
    assert.equal(first.summary.turnCount, 2);
    assert.ok(first.steps.every(step => step.tokens === undefined && step.durationMs === undefined));
    assert.deepEqual(first.steps.map(step => [step.turnIndex, step.kind]), [
        [1, 'user'], [1, 'assistant'], [1, 'thinking'], [2, 'user'], [2, 'tool_call'], [2, 'assistant']
    ]);
    const node = await f.read<ExecutionTraceResponse>(`${traceUrl}?source=branch-lens-task&sessionId=${task.id}&nodeId=task:${task.id}:2`);
    assert.equal(node.focusTurnIndex, 2);
    assert.equal(node.trace?.taskId, task.id);

    // 已清理的工作区没有 Git common-dir，但路径仍能通过该任务的固定工作区坐标验证。
    const worktree = taskWorktreePath(f.repo, task.id);
    await fileAt(f.codex, 'task.jsonl', jsonl([
        codexMeta('codex-task', worktree), message('user', 100, '任务的真实 Codex 输入'), message('assistant', 140, 'Codex 结果')
    ]));
    const second = (await f.read<ExecutionTraceResponse>(route)).trace!;
    assert.deepEqual([second.source, second.sessionId, second.taskId], ['codex', 'codex-task', task.id]);
    assert.equal(second.steps[0].previewText, '任务的真实 Codex 输入');
    await f.store.update({ sessionSources: { codex: false } });
    const disabled = await f.read<ExecutionTraceResponse>(route);
    assert.equal(disabled.trace?.source, 'branch-lens-task');
    assert.ok(!JSON.stringify(disabled).includes('任务的真实 Codex 输入'));
    assert.equal((await f.app.request('/api/tasks/unknown/trace')).status, 404);
    assert.equal((await f.app.request('/api/tasks/in%20valid/trace')).status, 400);
});

test('跨仓、符号链接与非法参数受隔离，空目录和 Git 节点有明确回退', async t => {
    const f = await fixture(t);
    const other = path.join(f.dir, 'other');
    await mkdir(other);
    await git(other, 'init', '-qb', 'main');
    await fileAt(f.dsh, 'other.jsonl', jsonl([header('other-dsh', other), ...dshTurn(1, 1000)]));
    const foreign = await fileAt(f.codex, 'other.jsonl', jsonl([codexMeta('other-codex', other), message('user', 100, '其他仓库')]));
    const fake = path.join(f.dir, 'fake.jsonl');
    await writeFile(fake, jsonl([codexMeta('symlinked', f.repo), message('user', 100, '不能通过符号链接读取')]));
    await symlink(fake, path.join(path.dirname(foreign), 'linked.jsonl'));
    const empty = await f.read<ExecutionTraceResponse>(traceUrl);
    assert.deepEqual(empty, { repoPath: f.repo, trace: null, sessions: [] });
    for (const id of ['other-dsh', 'other-codex', 'symlinked']) {
        assert.equal((await f.read<ExecutionTraceResponse>(`${traceUrl}?sessionId=${id}`)).trace, null);
    }
    for (const query of ['source=fake', 'source=', 'turnIndex=0', 'turnIndex=-1', 'turnIndex=0.5', 'turnIndex=2e3', 'turnIndex=9007199254740992',
        'sessionId=..%2Fother', 'sessionId=%2Ftmp%2Fother', 'taskId=..%2Fother']) {
        assert.equal((await f.app.request(`${traceUrl}?${query}`)).status, 400, query);
    }
    for (const locator of [`git:${f.base}`, `trunk:${f.base}`, `commit:${f.base}`, 'branch:main']) {
        const result = await f.read<ExecutionTraceResponse>(`${traceUrl}?source=git&nodeId=${locator}`);
        assert.equal(result.trace?.source, 'git');
        assert.equal(result.trace?.emptyReason, '该节点暂无本地 Orca / OpenCode / T3 Code / Cursor / Gemini CLI / Antigravity / Claude Code / DSH / Codex 执行轨迹记录，下方展示 Git 提交时间线。');
        assert.deepEqual(result.trace?.steps.map(step => [step.kind, step.title]), [['commit', '初始版本']]);
        assert.equal(result.trace?.summary.totalDurationMs, undefined);
    }
});

test('最新 24 条可发现较早会话的精确 ID，大日志只保留最新 600 步且拒绝超限文件', async t => {
    const f = await fixture(t);
    const old = await fileAt(f.codex, 'old.jsonl', jsonl([
        codexMeta('earliest', f.repo), message('user', 10, '历史需求')
    ]));
    await utimes(old, clock(10) / 1000, clock(10) / 1000);
    for (let n = 1; n <= 24; n++) {
        const file = await fileAt(f.codex, `session-${n}.jsonl`, jsonl([
            codexMeta(`recent-${n}`, f.repo), message('user', 100 + n, `较新需求 ${n}`),
            ...(n === 24 ? Array.from({ length: 620 }, (_, i) => message('assistant', 1000 + i, `回复 ${i}`)) : [])
        ]));
        await utimes(file, clock(200 + n) / 1000, clock(200 + n) / 1000);
    }
    const oversized = await fileAt(f.codex, 'oversized.jsonl', jsonl([codexMeta('oversized', f.repo)]));
    await truncate(oversized, 24 * MiB + 1);
    const list = await f.read<TraceSessionsResponse>(listUrl);
    assert.equal(list.sessions.length, 24);
    assert.equal(list.sessions[0].id, 'recent-24');
    assert.ok(list.sessions.every(item => item.id !== 'earliest' && item.id !== 'oversized'));
    const olderTrace = await f.read<ExecutionTraceResponse>(`${traceUrl}?source=codex&sessionId=earliest`);
    assert.equal(olderTrace.trace?.steps[0].previewText, '历史需求');
    assert.equal(olderTrace.sessions.length, 24);
    const { trace } = await f.read<ExecutionTraceResponse>(traceUrl);
    assert.ok(trace?.truncated);
    assert.equal((await f.read<ExecutionTraceResponse>(`${traceUrl}?source=git`)).trace?.sessionId, 'recent-24');
    assert.equal(trace.steps.length, 600);
    assert.equal(trace.steps[0].previewText, '回复 20');
    assert.equal(trace.steps.at(-1)?.previewText, '回复 619');
});

test('DSH 工作区无 Git 或无提交时保持上下文、主链和真实分叉，可以返回 Git 仓库', async t => {
    const f = await fixture(t);
    const workspace = path.join(f.dir, 'default-workspace');
    const relocated = path.join(f.dir, 'conversation-fork');
    await Promise.all([mkdir(workspace), mkdir(relocated)]);
    const main = Array.from({ length: 4 }, (_, i) => dshTurn(i + 1, 1000 + i * 2000));
    await fileAt(f.dsh, 'main/session.v4.jsonl.zstd', compressed([header('parent', workspace), ...main.flat()]));
    const childEvents = [...dshTurn(2, 9000, '分叉需求一'), ...dshTurn(3, 11_000, '分叉需求二')];
    await fileAt(f.dsh, 'fork/session.v4.jsonl.zstd', compressed([
        header('child', relocated, { parentSession: { id: 'parent' }, inheritedEventCount: main[0].length }),
        ...childEvents.map((row, index) => ({ ...row, seq: index + main[0].length }))
    ]));
    await fileAt(f.dsh, 'foreign-fork/session.v4.jsonl.zstd', compressed([
        header('foreign-fork', f.repo, { parentSession: 'parent' }), ...dshTurn(1, 7000)
    ]));
    await fileAt(f.dsh, 'unrelated/session.v4.jsonl.zstd', compressed([header('unrelated', f.repo), ...dshTurn(1, 5000)]));
    await fileAt(f.codex, 'here.jsonl', jsonl([codexMeta('workspace-codex', workspace), message('user', 100, '本目录 Codex')]));
    await fileAt(f.codex, 'there.jsonl', jsonl([codexMeta('git-codex', f.repo), message('user', 100, '旧仓库 Codex')]));

    const events: RepoTreeResponse[] = [];
    const unsubscribe = f.bus.subscribe(event => {
        if (event.type === 'repo:update') events.push(event.data as RepoTreeResponse);
    });
    t.after(unsubscribe);
    const posted = await f.post('/api/repo/dsh-context', {
        cwd: workspace, workspaceId: 'default', workspaceTitle: '默认工作区', sessionId: 'parent', sessionTitle: '主会话'
    });
    assert.equal(posted.status, 200);
    const payload = await posted.json() as { ok: boolean; isGitRepo: boolean; hasGitCommits: boolean; tree: RepoTreeResponse };
    assert.deepEqual([payload.ok, payload.isGitRepo, payload.hasGitCommits], [true, false, false]);
    const tree = await f.read<RepoTreeResponse>('/api/repo/tree');
    assert.deepEqual(tree, payload.tree);
    assert.deepEqual([tree.repoPath, tree.activeDshSessionId, tree.dshWorkspaceTitle, tree.baseBranch, tree.currentBranch, tree.branches, tree.instances],
        [workspace, 'parent', '默认工作区', 'main', '', [], {}]);
    assert.deepEqual(events.at(-1), tree);
    for (const granularity of ['requirement', 'commit', 'branch']) {
        const chronicle = await f.read<ProjectChronicle>(`/api/repo/chronicle?granularity=${granularity}`);
        assert.equal(chronicle.granularity, 'requirement');
        const trunk = chronicle.nodes.filter(node => node.status === 'trunk');
        const fork = chronicle.nodes.filter(node => node.status !== 'trunk');
        assert.equal(trunk.length, 4);
        assert.equal(fork.length, 2);
        assert.deepEqual(fork.map(node => node.requirementMeta?.turnIndex), [2, 3]);
        assert.ok(chronicle.edges.some(edge => edge.kind === 'fork' && edge.fromId === trunk[0].id && edge.toId === fork[0].id));
        const response = await f.read<ExecutionTraceResponse>(`${traceUrl}?nodeId=${fork[0].id}`);
        assert.equal(response.focusTurnIndex, 2);
        assert.equal(response.trace?.summary.turnCount, 2);
        assert.equal(response.trace?.summary.avgTtftMs, 200);
        assert.equal(response.trace?.summary.tokens?.totalTokens, 54);
        assert.deepEqual(new Set(response.trace?.steps.map(step => step.lane)), new Set(['input', 'model', 'tool']));
    }
    assert.deepEqual((await f.read<TraceSessionsResponse>(listUrl)).sessions.map(session => session.id), ['child', 'parent', 'workspace-codex']);
    assert.equal((await f.read<ExecutionTraceResponse>(`${traceUrl}?sessionId=unrelated`)).trace, null);
    assert.equal((await f.read<ExecutionTraceResponse>(`${traceUrl}?sessionId=foreign-fork`)).trace, null);
    assert.deepEqual(await f.read('/api/tasks'), []);
    assert.deepEqual(await f.read('/api/repo/branch-reports'), { reports: [] });
    assert.deepEqual((await f.read<CodexSessionsResponse>('/api/agent/codex-sessions?all=1')).sessions.map(row => row.id), ['workspace-codex']);

    const update = await f.post('/api/repo/dsh-context', { sessionId: 'child', sessionTitle: '分叉会话' });
    assert.equal(update.status, 200);
    assert.equal(events.at(-1)?.activeDshSessionTitle, '分叉会话');
    assert.equal(events.at(-1)?.repoPath, workspace);

    for (const invalid of [null, [], { cwd: '' }, { cwd: '.' }, { cwd: workspace + '\0' },
        { cwd: path.join(f.dir, 'missing') }, { cwd: path.join(f.repo, 'src/index.ts') }, { sessionId: 2 }]) {
        assert.equal((await f.post('/api/repo/dsh-context', invalid)).status, 400);
    }
    const unborn = path.join(f.dir, 'empty-repo');
    await mkdir(unborn);
    await git(unborn, 'init', '-qb', 'main');
    const unbornRes = await f.post('/api/repo/dsh-context', { cwd: unborn });
    assert.equal(unbornRes.status, 200);
    assert.deepEqual([events.at(-1)?.isGitRepo, events.at(-1)?.hasGitCommits, events.at(-1)?.repoPath], [true, false, unborn]);
    assert.equal((await f.read<ProjectChronicle>('/api/repo/chronicle')).nodes.length, 0);
    assert.deepEqual((await f.read<TraceSessionsResponse>(listUrl)).sessions, []);

    const gitUpdate = await f.post('/api/repo/dsh-context', { cwd: path.join(f.repo, 'src'), sessionId: 'git-session', sessionTitle: 'Git 会话' });
    assert.equal(gitUpdate.status, 200);
    assert.deepEqual([events.at(-1)?.repoPath, events.at(-1)?.hasGitCommits, events.at(-1)?.activeDshSessionId], [f.repo, true, 'git-session']);
    assert.equal((await f.post('/api/repo/dsh-context', { cwd: workspace, sessionId: 'parent' })).status, 200);
    const restored = await f.post('/api/repo/select', { repoPath: f.repo });
    assert.equal(restored.status, 200);
    const restoredTree = await f.read<RepoTreeResponse>('/api/repo/tree');
    assert.deepEqual([restoredTree.repoPath, restoredTree.hasGitCommits, restoredTree.activeDshSessionId], [f.repo, true, undefined]);
    assert.ok(restoredTree.branches.length > 0);
    assert.equal((await f.read<ProjectChronicle>('/api/repo/chronicle?granularity=commit')).granularity, 'commit');
});
