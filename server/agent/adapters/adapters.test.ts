import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { probeProcessAlive, terminateProcessTree } from '../../core/processTree.js';
import { createEventBus } from '../../events/bus.js';
import { repoHash } from '../../git/tree.js';
import { ConfigStore } from '../../store/configStore.js';
import { deferred } from '../../test/deferred.js';
import { mockCliVersion, mockTaskCli } from '../../test/mockTaskCli.js';
import { reportFixture } from '../../test/reportFixture.js';
import type { AgentEventBrief, CreateTaskRequest, TaskPlan } from '../../types.js';
import { TaskRunner } from '../taskRunner.js';
import { TaskStore } from '../taskStore.js';
import { AntigravityAdapter } from './antigravity.js';
import { ClaudeCodeAdapter } from './claudeCode.js';
import { GeminiCliAdapter } from './geminiCli.js';
import { OpenCodeAdapter } from './opencode.js';
import { AgentAdapterRegistry } from './registry.js';
import type { AgentAdapter, AgentRunOptions } from './types.js';
import type { StreamCliOptions } from './streamCli.js';

const plan: TaskPlan = {
    summary: '调整标题', steps: [{ regionId: null, action: '修改', detail: '更新页面标题' }],
    files: [{ path: 'src/index.ts', change: 'modify' }], risks: ['需复核'], questions: [], confidence: 'high'
};
const result = {
    summary: '标题已更新', changedFiles: ['src/index.ts'], deviations: [],
    checks: [{ command: '测试', passed: true, output: null }], needsHuman: null, notes: null
};
const schema = { type: 'object', properties: { summary: { type: 'string' } } };
const toolError = '测试工具出错';
const parent = 'parent-session';
const sessionId = 'new-session';
const fallbackPrompt = '包含完整上下文的新会话提示';
const fenced = (value: unknown) => '结构化结果\n```json\n' + JSON.stringify(value, null, 2) + '\n```';
const emitAll = (events: unknown[]) => JSON.stringify(events) + '.forEach(send);';
const valueOf = (args: string[], flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;

type Tape = {
    adapter: new (options?: StreamCliOptions) => AgentAdapter;
    permission: string;
    modes: [string, string, string];
    sessionFlag: string;
    forkFlag?: string;
    args: (options: AgentRunOptions) => string[];
    init: (id: string) => object;
    text: (text: string, delta?: boolean) => object;
    tools: object[];
    finish?: (value: unknown, output: string) => object;
    fail: (text: string) => object;
};

const tapes = {
    antigravity: {
        adapter: AntigravityAdapter, permission: '--mode', modes: ['plan', '', 'accept-edits'],
        sessionFlag: '--conversation',
        args: o => ['-p', o.prompt, '--output-format', 'stream-json', '--disable-slash-commands', '--mode', 'plan',
            '--json-schema', o.schemaPath, '--model', 'test/model', '--effort', 'high', '--conversation', parent],
        init: id => ({ event: 'init', conversation_id: id }),
        text: text => ({ event: 'step_update', step_update: {
            conversation_id: sessionId, step_type: 'agent_response', state: 'ACTIVE', text_delta: text
        } }),
        tools: [
            { event: 'step_update', step_update: { step_type: 'checkpoint', state: 'DONE' } },
            { event: 'step_update', step_update: { step_type: 'checkpoint', state: 'DONE' } },
            { event: 'step_update', step_update: { step_type: 'tool', tool_name: 'run_command',
                tool_info: { parameters: { CommandLine: '测试命令' } } } },
            { event: 'step_update', step_update: { step_type: 'tool',
                tool_info: { name: 'edit_file', parameters: { TargetFile: 'src/index.ts' }, error: toolError } } }
        ],
        finish: (value, output) => ({ event: 'result', result: {
            conversation_id: sessionId, status: 'SUCCESS', response: output, structured_output: value
        } }),
        fail: text => ({ event: 'result', result: { status: 'ERROR', error: text } })
    },
    'gemini-cli': {
        adapter: GeminiCliAdapter, permission: '--approval-mode', modes: ['plan', 'default', 'auto_edit'],
        sessionFlag: '--resume',
        args: o => ['-p', o.prompt, '--output-format', 'stream-json', '--approval-mode', 'plan',
            '--model', 'test/model', '--resume', parent],
        init: id => ({ type: 'init', session_id: id }),
        text: (text, delta = true) => ({ type: 'message', role: 'assistant', content: text, delta }),
        tools: [
            { type: 'message', role: 'user', content: '用户消息' },
            { type: 'tool_use', tool_name: 'run_shell_command', parameters: { command: '测试命令' } },
            { type: 'tool_use', tool_name: 'replace', parameters: { file_path: 'src/index.ts' } },
            { type: 'tool_result', status: 'error', error: { message: toolError } },
            { type: 'tool_result', status: 'success', output: '无需显示的工具输出' },
            { type: 'error', message: '测试警告' }
        ],
        finish: (_value, response) => ({ type: 'result', status: 'success', response }),
        fail: text => ({ type: 'result', status: 'error', error: { message: text } })
    },
    opencode: {
        adapter: OpenCodeAdapter, permission: '--agent', modes: ['plan', '', 'build'],
        sessionFlag: '-s', forkFlag: '--fork',
        args: o => ['run', '--format', 'json', '--agent', 'plan', '-m', 'test/model', '--variant', 'high',
            '--title', '[枝镜] 测试标题', '-f', '图 1.png', '-f', '图 2.png', '-s', parent, '--fork', '--', o.prompt],
        init: id => ({ type: 'step_start', sessionID: id }),
        text: text => ({ type: 'text', sessionID: sessionId, part: { text } }),
        tools: [
            { type: 'tool_use', part: { tool: 'bash', state: { input: { command: '测试命令' } } } },
            { type: 'tool_use', part: { tool: 'edit', state: {
                input: { filePath: 'src/index.ts' }, status: 'error', error: toolError
            } } },
            { type: 'step_finish', part: { reason: 'stop' } }
        ],
        fail: text => ({ type: 'error', error: { data: { message: text }, name: '测试错误' } })
    },
    'claude-code': {
        adapter: ClaudeCodeAdapter, permission: '--permission-mode', modes: ['plan', 'dontAsk', 'acceptEdits'],
        sessionFlag: '--resume', forkFlag: '--fork-session',
        args: o => ['-p', o.prompt, '--output-format', 'stream-json', '--verbose', '--json-schema', JSON.stringify(schema),
            '--permission-mode', 'plan', '--model', 'test/model', '--resume', parent, '--fork-session'],
        init: id => ({ type: 'system', subtype: 'init', session_id: id }),
        text: text => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } }),
        tools: [
            { type: 'assistant', message: { content: [
                { type: 'thinking', thinking: '考虑修改路径' },
                { type: 'tool_use', name: 'Bash', input: { command: '测试命令' } },
                { type: 'tool_use', name: 'NotebookEdit', input: { notebook_path: 'src/index.ts' } }
            ] } },
            { type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: [{ text: toolError }] }] } }
        ],
        finish: (value, output) => ({ type: 'result', subtype: 'success', structured_output: value, result: output }),
        fail: text => ({ type: 'result', subtype: 'error_during_execution', errors: [text] })
    }
} satisfies Record<string, Tape>;

function assertSafeArgs(args: string[]) {
    for (const banned of ['--dangerously-skip-permissions', '--yolo', 'yolo', 'bypassPermissions']) {
        assert.ok(!args.includes(banned), args.join(' '));
    }
}

async function fixture(t: TestContext) {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'branch-lens-adapter-')));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const worktreePath = path.join(dir, 'worktree');
    await mkdir(worktreePath);
    const schemaPath = path.join(dir, 'plan.schema.json');
    await writeFile(schemaPath, JSON.stringify(schema, null, 2));
    const options: AgentRunOptions = {
        taskId: 'mock-cli-task', worktreePath, schemaPath, resultPath: path.join(dir, 'result.json'),
        sandbox: 'read-only', prompt: '-逐字传入 $HOME && echo mock', images: [], timeoutMs: 5000, cancelGraceMs: 100
    };
    return { dir, options };
}

for (const [id, tape] of Object.entries(tapes) as [keyof typeof tapes, Tape][]) {
    test(id + ' 探测可执行文件、版本及不存在的命令', async t => {
        const { dir, options } = await fixture(t);
        const cli = await mockTaskCli(dir, 'cli', '');
        assert.deepEqual(await new tape.adapter({ binary: cli.binary }).detect(), {
            installed: true, binaryPath: cli.binary, version: mockCliVersion
        });
        const missing = new tape.adapter({ binary: path.join(dir, 'missing-cli') });
        assert.deepEqual(await missing.detect(), { installed: false });
        const out = await missing.run(options);
        assert.deepEqual([out.status, out.exitCode, out.processExitConfirmed], ['failed', null, true]);
        assert.match(out.error!, /未检测到.*请先安装/);
    });

    test(id + ' 核验只读、未授权、已授权和会话参数数组', async t => {
        const { dir, options } = await fixture(t);
        const cli = await mockTaskCli(dir, 'cli', emitAll([tape.init(parent), tape.init(sessionId)]));
        const adapter = new tape.adapter({ binary: cli.binary });
        const requested: AgentRunOptions = {
            ...options, model: ' test/model ', reasoningEffort: 'high', title: ' 测试标题 ',
            images: ['图 1.png', '图 2.png'], allowWorkspaceWrite: true,
            sessionAction: tape.forkFlag ? 'fork' : 'resume', resumeSessionId: parent
        };
        const outcome = await adapter.run(requested);
        assert.equal(outcome.status, 'succeeded', outcome.error);
        assert.equal(outcome.usedSessionMode, requested.sessionAction);
        assert.equal(outcome.agentSessionId, tape.forkFlag ? sessionId : parent);
        assert.deepEqual(await cli.calls(), [{ cwd: options.worktreePath, args: tape.args(requested) }]);

        const resume = await adapter.run({ ...requested, sessionAction: 'resume' });
        assert.equal(resume.usedResume, true);
        const resumedArgs = (await cli.calls()).at(-1)!.args;
        assert.equal(valueOf(resumedArgs, tape.sessionFlag), parent);
        if (tape.forkFlag) assert.ok(!resumedArgs.includes(tape.forkFlag));

        for (const allowWorkspaceWrite of [false, undefined, true]) {
            const before = (await cli.calls()).length;
            const run = await adapter.run({ ...options, sandbox: 'workspace-write', allowWorkspaceWrite, model: '  ' });
            const calls = await cli.calls();
            if (id === 'opencode' && allowWorkspaceWrite !== true) {
                assert.deepEqual([run.status, run.exitCode, run.processExitConfirmed], ['failed', null, true]);
                assert.match(run.error!, /设置 → 编程助手.*隔离任务 worktree 内写入文件/);
                assert.equal(calls.length, before);
            } else {
                assert.equal(run.status, 'succeeded', run.error);
                assert.equal(calls.length, before + 1);
                const args = calls.at(-1)!.args;
                assert.equal(valueOf(args, tape.permission), tape.modes[allowWorkspaceWrite ? 2 : 1]);
                assert.ok(!args.includes('--model') && !args.includes('-m'));
                assert.ok(!args.includes(tape.sessionFlag));
            }
        }

        const count = (await cli.calls()).length;
        const invalid = await adapter.run({ ...options, sessionAction: 'resume', resumeSessionId: '--flag-injection' });
        assert.match(invalid.error!, /无效的.*会话 ID/);
        assert.equal((await cli.calls()).length, count);
        for (const { args } of await cli.calls()) assertSafeArgs(args);
    });

    test(id + ' 解析完整方案、校验结构并正确落盘', async t => {
        const { dir, options } = await fixture(t);
        const invalid = { ...plan, confidence: '无效' };
        const line = (value: unknown) => {
            const output = fenced(value);
            return tape.finish && id !== 'gemini-cli'
                ? tape.finish(value, '这是低优先级回复')
                : tape.text(output);
        };
        const cli = await mockTaskCli(dir, 'cli',
            'if (args.includes("invalid")) {' + emitAll([line(invalid)]) + '} else {' + emitAll([line(plan)]) + '}');
        const adapter = new tape.adapter({ binary: cli.binary });
        const good = await adapter.run(options);
        assert.equal(good.status, 'succeeded', good.error);
        assert.deepEqual(good.planStructured, plan);
        assert.deepEqual(good.rawStructured, plan);
        assert.equal(good.structured?.summary, plan.summary);
        assert.equal(await readFile(options.resultPath, 'utf8'),
            id === 'antigravity' || id === 'claude-code' ? JSON.stringify(plan) : fenced(plan));
        const bad = await adapter.run({ ...options, prompt: 'invalid' });
        assert.equal(bad.status, 'succeeded', bad.error);
        assert.equal(bad.planStructured, undefined);
        assert.match(bad.structured?.summary ?? '', /无效/);
    });

    test(id + ' 流式进展、会话、工具错误与执行结果', async t => {
        const { dir, options } = await fixture(t);
        const resultSchema = path.join(dir, 'result.schema.json');
        await writeFile(resultSchema, JSON.stringify(schema));
        const native = id === 'antigravity' || id === 'claude-code';
        const text = fenced(result);
        const first = native ? '中间回复' : text.slice(0, 33);
        const second = native ? '最后回复' : text.slice(33);
        const tail = native ? tape.finish!(result, '这是低优先级回复') : tape.finish?.(undefined, '');
        const cli = await mockTaskCli(dir, 'cli', 'console.log("启动提示"); console.log("null");' + emitAll([
            tape.init(sessionId), tape.init(sessionId), tape.text(first, false), ...tape.tools, tape.text(second),
            ...(tail ? [tail] : [])
        ]));
        const events: AgentEventBrief[] = [];
        const sessions: string[] = [];
        const out = await new tape.adapter({ binary: cli.binary }).run({
            ...options, schemaPath: resultSchema, sandbox: 'workspace-write', allowWorkspaceWrite: true,
            onEvent: (raw, event) => {
                assert.ok(JSON.parse(raw));
                events.push(event);
            },
            onSessionId: id => { sessions.push(id); }
        });
        assert.equal(out.status, 'succeeded', out.error);
        assert.equal(out.processExitConfirmed, true);
        assert.deepEqual(sessions, [sessionId]);
        assert.equal(out.agentSessionId, sessionId);
        assert.deepEqual(out.structured, result);
        assert.equal(await readFile(options.resultPath, 'utf8'), native ? JSON.stringify(result) : text);
        for (const kind of ['status', 'command', 'file_change', 'message', 'error']) {
            assert.ok(events.some(event => event.kind === kind), kind);
        }
        assert.ok(events.some(e => e.kind === 'command' && e.text.includes('测试命令')));
        assert.ok(events.some(e => e.kind === 'file_change' && e.text.includes('src/index.ts')));
        assert.ok(events.some(e => e.kind === 'error' && e.text === toolError));
        assert.deepEqual(events.filter(e => e.kind === 'message').map(e => e.text), [first, second]);
        assert.ok(events.every(e => !e.text.includes('无需显示的工具输出')));
        if (id === 'antigravity') assert.equal(events.filter(e => e.kind === 'status').length, 2);
        if (id === 'claude-code') assert.ok(events.some(e => e.kind === 'thinking' && e.text === '考虑修改路径'));
    });

    test(id + ' 续接或分叉失败时仅在无进展情况下新开会话', async t => {
        const { dir, options } = await fixture(t);
        const cli = await mockTaskCli(dir, 'cli', `
if (flag(${JSON.stringify(tape.sessionFlag)})) {
    ${emitAll([tape.init(parent)])}
    if (args.includes('已有进展')) ${emitAll([tape.text('已有进展')])}
    ${emitAll([tape.fail('历史会话不可用')])}
    process.exitCode = 3;
} else {
    ${emitAll([tape.init(sessionId), tape.text(fenced(plan))])}
}
`);
        const adapter = new tape.adapter({ binary: cli.binary });
        const attempt = { ...options, sessionAction: 'resume' as const, resumeSessionId: parent, fallbackPrompt };
        for (const sessionAction of tape.forkFlag ? ['resume', 'fork'] as const : ['resume'] as const) {
            const events: AgentEventBrief[] = [];
            const sessions: string[] = [];
            const out = await adapter.run({
                ...attempt, sessionAction, images: ['旧图.png'], fallbackImages: ['新图.png'],
                onEvent: (_raw, event) => { events.push(event); }, onSessionId: id => { sessions.push(id); }
            });
            assert.equal(out.status, 'succeeded', out.error);
            assert.deepEqual([out.usedSessionMode, out.usedResume, out.agentSessionId, out.fallbackReason],
                ['new', false, sessionId, '历史会话不可用']);
            assert.deepEqual(sessions, sessionAction === 'fork' ? [sessionId] : [parent, sessionId]);
            assert.deepEqual(out.planStructured, plan);
            assert.ok(events.some(event => event.kind === 'status' && event.text.includes('将新建会话')));
            const [first, retry] = (await cli.calls()).slice(-2).map(c => c.args);
            assert.equal(valueOf(first, tape.sessionFlag), parent);
            assert.ok(!retry.includes(tape.sessionFlag));
            assert.ok(retry.includes(fallbackPrompt));
            if (tape.forkFlag) {
                assert.equal(first.includes(tape.forkFlag), sessionAction === 'fork');
                assert.ok(!retry.includes(tape.forkFlag));
            }
            if (id === 'opencode') assert.equal(valueOf(retry, '-f'), '新图.png');
        }
        const count = (await cli.calls()).length;
        const failed = await adapter.run({ ...attempt, prompt: '已有进展' });
        assert.deepEqual([failed.status, failed.exitCode, failed.fallbackReason], ['failed', 3, undefined]);
        assert.equal(failed.error, '历史会话不可用');
        assert.equal((await cli.calls()).length, count + 1);
    });

    test(id + ' 零退出码下的协议错误仍判失败，空结果会清理旧文件', async t => {
        const { dir, options } = await fixture(t);
        const cli = await mockTaskCli(dir, 'cli',
            'if (args.includes("failed")) ' + emitAll([tape.fail('终态失败')]));
        const adapter = new tape.adapter({ binary: cli.binary });
        const failed = await adapter.run({ ...options, prompt: 'failed' });
        assert.deepEqual([failed.status, failed.exitCode, failed.processExitConfirmed, failed.error], ['failed', 0, true, '终态失败']);
        await writeFile(options.resultPath, '前一轮结果');
        const empty = await adapter.run(options);
        assert.equal(empty.status, 'succeeded', empty.error);
        assert.equal(empty.structured, undefined);
        await assert.rejects(access(options.resultPath), { code: 'ENOENT' });
    });

    test(id + ' 取消后确认父子进程已退出，权限错误时保留未确认状态', {
        skip: process.platform === 'win32', timeout: 15000
    }, async t => {
        const { dir, options } = await fixture(t);
        const started = tape.text('CHILD_PID');
        const cli = await mockTaskCli(dir, 'cli', `
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { shell: false, stdio: 'ignore' });
const keepAlive = setInterval(() => {}, 1000);
process.on('SIGTERM', () => {});
child.once('exit', () => clearInterval(keepAlive));
send(JSON.parse(${JSON.stringify(JSON.stringify(started))}.replace('CHILD_PID', String(child.pid))));
`);
        const denied = Object.assign(new Error('禁止信号'), { code: 'EPERM' });
        for (const injectFailure of [false, true]) {
            const adapter = new tape.adapter({ binary: cli.binary,
                ...(injectFailure && { terminateOptions: { killFn: () => { throw denied; } } })
            });
            const ready = deferred<number>();
            let parentPid: number | undefined;
            let cleaned = false;
            t.after(async () => {
                if (parentPid && !cleaned) await terminateProcessTree(parentPid, { graceMs: 100 });
            });
            const running = adapter.run({
                ...options, onPid: pid => { parentPid = pid; },
                onEvent: (_raw, event) => {
                    if (event.kind === 'message') ready.resolve(Number(event.text));
                }
            });
            const childPid = await Promise.race([ready.promise, running.then(out => { throw new Error('子进程未就绪：' + out.error); })]);
            assert.ok(Number.isInteger(childPid) && childPid > 0);
            assert.equal(await probeProcessAlive(childPid), 'alive');
            if (injectFailure) await assert.rejects(adapter.cancel(options.taskId), /EPERM/);
            else assert.equal(await adapter.cancel(options.taskId), true);
            const out = await running;
            assert.equal(out.agentPid, parentPid);
            assert.deepEqual([out.status, out.processExitConfirmed, out.terminationFailed],
                injectFailure ? ['failed', false, true] : ['cancelled', true, undefined]);
            if (injectFailure) {
                assert.equal(await probeProcessAlive(childPid), 'alive');
                await terminateProcessTree(parentPid, { graceMs: 100 });
            }
            cleaned = true;
            assert.equal(await probeProcessAlive(childPid), 'exited');
            assert.equal(await probeProcessAlive(parentPid), 'exited');
            assert.equal(await adapter.cancel(options.taskId), false);
        }
    });
}

test('Antigravity 从 step_update 捕获会话，忽略空增量并处理协议中断', async t => {
    const { dir, options } = await fixture(t);
    const tape = tapes.antigravity;
    const cli = await mockTaskCli(dir, 'cli', emitAll([tape.text(''), tape.text('分片'), tape.text('文本')]) + `
if (args.includes('cancel')) send({ event: 'result', result: { status: 'CANCELED' } });
if (args.includes('interrupt')) send({ event: 'result', result: { status: 'INTERRUPTED' } });
`);
    const messages: string[] = [];
    const adapter = new AntigravityAdapter({ binary: cli.binary });
    const out = await adapter.run({ ...options, onEvent: (_raw, event) => { messages.push(event.text); } });
    assert.equal(out.agentSessionId, sessionId);
    assert.deepEqual(messages, ['分片', '文本']);
    assert.equal(await readFile(options.resultPath, 'utf8'), '分片文本');
    for (const prompt of ['cancel', 'interrupt']) {
        const cancelled = await adapter.run({ ...options, prompt });
        assert.deepEqual([cancelled.status, cancelled.processExitConfirmed], ['cancelled', true]);
    }
});

test('Gemini 优先采用最终非增量回复，并识别 result 字段作为替代', async t => {
    const { dir, options } = await fixture(t);
    const cli = await mockTaskCli(dir, 'cli', emitAll([
        tapes['gemini-cli'].text('旧片段'), tapes['gemini-cli'].text(fenced(plan), false)
    ]) + `
if (args.includes('final')) send({ type: 'result', status: 'success', result: '最终结果' });
`);
    const adapter = new GeminiCliAdapter({ binary: cli.binary });
    assert.deepEqual((await adapter.run(options)).planStructured, plan);
    assert.equal((await adapter.run({ ...options, prompt: 'final' })).structured?.summary, '最终结果');
});

test('没有新 ID 的分叉在已有进展时失败，且不会发布父会话 ID 或重试', async t => {
    const { dir, options } = await fixture(t);
    const cli = await mockTaskCli(dir, 'cli', emitAll([tapes['claude-code'].init(parent), tapes['claude-code'].text('已运行')]));
    const sessions: string[] = [];
    const out = await new ClaudeCodeAdapter({ binary: cli.binary }).run({
        ...options, sessionAction: 'fork', resumeSessionId: parent, fallbackPrompt,
        onSessionId: id => { sessions.push(id); }
    });
    assert.equal(out.status, 'failed');
    assert.match(out.error!, /分叉未返回新的子会话 ID/);
    assert.deepEqual(sessions, []);
    assert.equal((await cli.calls()).length, 1);
});

test('Claude schema 无效时报告失败且不启动 CLI', async t => {
    const { dir, options } = await fixture(t);
    const cli = await mockTaskCli(dir, 'cli', '');
    await writeFile(options.schemaPath, '{');
    const out = await new ClaudeCodeAdapter({ binary: cli.binary }).run(options);
    assert.deepEqual([out.status, out.exitCode, out.processExitConfirmed], ['failed', null, true]);
    assert.match(out.error!, /准备 Claude Code 任务参数失败/);
    assert.deepEqual(await cli.calls(), []);
});

test('启动参数和事件回调错误不会被当作会话续接失败重试', async t => {
    const { dir, options } = await fixture(t);
    const tape = tapes['gemini-cli'];
    const cli = await mockTaskCli(dir, 'gemini', emitAll([tape.init(parent)]) + 'process.exitCode = 3;');
    const adapter = new GeminiCliAdapter({ binary: cli.binary });
    const resume = { ...options, sessionAction: 'resume' as const, resumeSessionId: parent, fallbackPrompt };
    const rejected = await adapter.run({ ...resume, prompt: '含空字符\0的提示词' });
    assert.deepEqual([rejected.status, rejected.exitCode, rejected.processExitConfirmed], ['failed', null, true]);
    assert.match(rejected.error!, /启动 Gemini CLI 失败/);
    assert.deepEqual(await cli.calls(), []);
    const failed = await adapter.run({ ...resume, onEvent: () => { throw new Error('日志存储失败'); } });
    assert.deepEqual([failed.status, failed.processExitConfirmed, failed.fallbackReason], ['failed', true, undefined]);
    assert.match(failed.error!, /日志存储失败/);
    assert.equal((await cli.calls()).length, 1);
});

const request: CreateTaskRequest = { kind: 'code-change', sourceRef: 'main', instruction: '更新页面标题' };

async function runnerFixture(t: TestContext, adapters: (dir: string) => Promise<AgentAdapterRegistry>) {
    const f = await reportFixture(t);
    const store = new ConfigStore();
    const taskStore = new TaskStore();
    const runner = new TaskRunner({
        store, taskStore, bus: createEventBus(), adapters: await adapters(f.dir), maxConcurrent: 2, timeoutMs: 15000
    });
    await store.select(f.repo);
    await store.update({ agent: { enableMcp: false, agents: {
        opencode: { allowWorkspaceWrite: true }, 'claude-code': { allowWorkspaceWrite: true }
    } } });
    return { ...f, runner, taskStore, hash: repoHash(f.repo) };
}

test('TaskRunner 并行启动 OpenCode 与 Claude，提交到各自的隔离分支', { timeout: 25000 }, async t => {
    const mocks = new Map<string, Awaited<ReturnType<typeof mockTaskCli>>>();
    const f = await runnerFixture(t, async dir => {
        for (const id of ['opencode', 'claude-code'] as const) {
            const tape: Tape = tapes[id];
            const peer = id === 'opencode' ? 'claude-code' : 'opencode';
            mocks.set(id, await mockTaskCli(dir, id, `
fs.writeFileSync(${JSON.stringify(path.join(dir, id + '.ready'))}, 'ready');
const interval = setInterval(() => {
    if (!fs.existsSync(${JSON.stringify(path.join(dir, peer + '.ready'))})) return;
    clearInterval(interval);
    fs.writeFileSync('proposal.txt', ${JSON.stringify(id)});
    ${emitAll([tape.init(id + '-session'), tape.text(fenced(result))])}
}, 10);
`));
        }
        return new AgentAdapterRegistry({
            opencode: new OpenCodeAdapter({ binary: mocks.get('opencode')!.binary }),
            'claude-code': new ClaudeCodeAdapter({ binary: mocks.get('claude-code')!.binary })
        });
    });
    const { tasks } = await f.runner.createRace(f.repo, { ...request, attempts: [{ agent: 'opencode' }, { agent: 'claude-code' }] });
    await f.runner.waitForIdle();
    const completed = await Promise.all(tasks.map(task => f.taskStore.require(f.hash, task.id)));
    for (const task of completed) {
        assert.equal(task.status, 'done', task.error ?? '');
        assert.equal(task.agentSessionId, task.agent + '-session');
        assert.match(task.taskBranch, /^bl\/task-/);
        assert.equal(await f.run('show', task.taskBranch + ':proposal.txt'), task.agent);
        assert.equal(await f.run('rev-parse', task.taskBranch + '^'), f.base);
        const [call] = await mocks.get(task.agent)!.calls();
        assert.equal(call.cwd, task.worktreePath);
        assert.equal(valueOf(call.args, task.agent === 'opencode' ? '--agent' : '--permission-mode'),
            task.agent === 'opencode' ? 'build' : 'acceptEdits');
    }
    assert.notEqual(completed[0].worktreePath, completed[1].worktreePath);
    assert.notEqual(completed[0].taskBranchSha, completed[1].taskBranchSha);
    assert.equal(await f.run('status', '--porcelain'), '');
});

test('TaskRunner 拦截非 Codex 方案阶段写入，回收全部改动和隔离工作区', { timeout: 25000 }, async t => {
    let mock!: Awaited<ReturnType<typeof mockTaskCli>>;
    const f = await runnerFixture(t, async dir => {
        mock = await mockTaskCli(dir, 'gemini', 'fs.writeFileSync("src/index.ts","违规修改"); fs.writeFileSync("new.txt","违规新增");'
            + emitAll([tapes['gemini-cli'].init(sessionId), tapes['gemini-cli'].text(fenced(plan))]));
        return new AgentAdapterRegistry({ 'gemini-cli': new GeminiCliAdapter({ binary: mock.binary }) });
    });
    const draft = await f.runner.createTask(f.repo, { ...request, agent: 'gemini-cli', mode: 'plan-first' });
    await f.runner.waitForIdle();
    const task = await f.taskStore.require(f.hash, draft.id);
    assert.equal(task.status, 'failed');
    assert.match(task.error!, /方案阶段违反只读约束.*Gemini CLI.*src\/index.ts/);
    assert.match(task.error!, /new.txt/);
    assert.equal(task.worktreePath, null);
    const [call] = await mock.calls();
    assert.equal(valueOf(call.args, '--approval-mode'), 'plan');
    await assert.rejects(access(call.cwd), { code: 'ENOENT' });
    assert.equal(await f.run('for-each-ref', 'refs/heads/bl'), '');
    assert.equal(await f.run('rev-parse', 'HEAD'), f.base);
    assert.equal(await f.run('status', '--porcelain'), '');
});

test('TaskRunner 确认方案后续接，追问回退取得新 ID 并推进同一任务分支', { timeout: 25000 }, async t => {
    const tape = tapes['claude-code'];
    let mock!: Awaited<ReturnType<typeof mockTaskCli>>;
    const f = await runnerFixture(t, async dir => {
        mock = await mockTaskCli(dir, 'claude', `
const parent = flag('--resume');
const prompt = flag('-p');
const followUp = prompt.includes('跟进修改');
if (prompt.includes('新会话也不可用')) {
    if (parent) send({ type: 'system', subtype: 'init', session_id: parent });
    ${emitAll([tape.fail('无法启动会话')])}
} else if (flag('--permission-mode') === 'plan') {
    ${emitAll([tape.init('plan-session'), tape.finish(plan, '')])}
} else if (followUp && parent === 'plan-session') {
    ${emitAll([tape.fail('先前会话已失效')])}
} else {
    fs.appendFileSync('changes.txt', followUp ? '跟进修改\\n' : '确认方案\\n');
    send({ type: 'system', subtype: 'init', session_id: parent || 'follow-up-session' });
    ${emitAll([tape.finish(result, '')])}
}
`);
        return new AgentAdapterRegistry({ 'claude-code': new ClaudeCodeAdapter({ binary: mock.binary }) });
    });
    const draft = await f.runner.createTask(f.repo, { ...request, agent: 'claude-code', mode: 'plan-first' });
    await f.runner.waitForIdle();
    const planned = await f.taskStore.require(f.hash, draft.id);
    assert.equal(planned.status, 'awaiting', planned.error ?? '');
    assert.deepEqual(planned.planStructured, plan);

    await f.runner.approvePlan(f.repo, f.hash, draft.id);
    await f.runner.waitForIdle();
    const executed = await f.taskStore.require(f.hash, draft.id);
    assert.equal(executed.status, 'done', executed.error ?? '');
    assert.equal(executed.agentSessionId, 'plan-session');
    assert.equal(await f.run('show', executed.taskBranch + ':changes.txt'), '确认方案');

    await f.runner.followUpTask(f.repo, f.hash, draft.id, { message: '跟进修改一', attachVerification: false });
    await f.runner.waitForIdle();
    const fresh = await f.taskStore.require(f.hash, draft.id);
    assert.equal(fresh.status, 'done', fresh.error ?? '');
    assert.equal(fresh.agentSessionId, 'follow-up-session');
    assert.equal(fresh.usedSessionMode, 'new');
    assert.equal(fresh.taskBranch, executed.taskBranch);
    assert.equal(await f.run('rev-parse', fresh.taskBranchSha! + '^'), executed.taskBranchSha);

    await f.runner.followUpTask(f.repo, f.hash, draft.id, { message: '跟进修改二', attachVerification: false });
    await f.runner.waitForIdle();
    const resumed = await f.taskStore.require(f.hash, draft.id);
    assert.equal(resumed.status, 'done', resumed.error ?? '');
    assert.equal(resumed.agentSessionId, 'follow-up-session');
    assert.equal(await f.run('rev-parse', resumed.taskBranchSha! + '^'), fresh.taskBranchSha);
    assert.equal(await f.run('show', resumed.taskBranch + ':changes.txt'), '确认方案\n跟进修改\n跟进修改');

    const calls = await mock.calls();
    assert.deepEqual(calls.map(call => valueOf(call.args, '--resume')),
        [undefined, 'plan-session', 'plan-session', undefined, 'follow-up-session']);
    assert.ok(valueOf(calls[3].args, '-p')?.includes(request.instruction));

    await f.runner.followUpTask(f.repo, f.hash, draft.id, { message: '新会话也不可用', attachVerification: false });
    await f.runner.waitForIdle();
    const failed = await f.taskStore.require(f.hash, draft.id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.agentSessionId, undefined);
    assert.equal(failed.taskBranchSha, resumed.taskBranchSha);
    assert.equal(await f.run('status', '--porcelain'), '');
});
