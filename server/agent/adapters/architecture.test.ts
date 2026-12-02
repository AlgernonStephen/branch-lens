import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { PNG } from 'pngjs';
import { createApp } from '../../app.js';
import { probeProcessAlive } from '../../core/processTree.js';
import { createEventBus } from '../../events/bus.js';
import { repoHash } from '../../git/tree.js';
import { CODEX_MCP_PROMPT_ADDON } from '../../mcp/codexArgs.js';
import { ConfigStore } from '../../store/configStore.js';
import { deferred } from '../../test/deferred.js';
import { reportFixture } from '../../test/reportFixture.js';
import { TASK_AGENT_IDS, type CreateTaskRequest, type MultiAgentStatusResponse, type TaskAgentId } from '../../types.js';
import { buildTaskPrompt } from '../taskPrompts.js';
import { TaskRunner, type TaskRunnerOptions } from '../taskRunner.js';
import { TaskStore } from '../taskStore.js';
import { cancelCliProcess, detectCliBinary, resolveCliBinary, runCliProcess } from './binary.js';
import { parseAgentOutput } from './outputParser.js';
import { AgentAdapterRegistry } from './registry.js';
import { TASK_AGENT_META, type AgentAdapter, type AgentRunOptions } from './types.js';

const done = { status: 'succeeded', exitCode: 0, processExitConfirmed: true } as const;
const request: CreateTaskRequest = { kind: 'code-change', sourceRef: 'main', instruction: '更新页面标题' };
const plan = { summary: '定位标题', steps: [{ regionId: null, action: '定位', detail: '检查标题' }],
    files: [{ path: 'src/index.ts', change: 'modify' }], risks: [], questions: [], confidence: 'high' };
const fence = (value: unknown, lang = 'json') => '```' + lang + '\n' + JSON.stringify(value) + '\n```';

function adapter(id: TaskAgentId, overrides: Partial<AgentAdapter> = {}): AgentAdapter {
    return { ...TASK_AGENT_META[id], detect: async () => ({ installed: true, version: '测试版' }),
        run: async () => done, cancel: async () => false, ...overrides };
}

async function runnerFixture(t: TestContext, overrides: Partial<Record<TaskAgentId, AgentAdapter>>,
    options: Pick<TaskRunnerOptions, 'probeProcessFn'> = {}) {
    const f = await reportFixture(t);
    const store = new ConfigStore(), taskStore = new TaskStore(), bus = createEventBus();
    const runner = new TaskRunner({ store, taskStore, bus, adapters: new AgentAdapterRegistry(overrides), ...options });
    await store.select(f.repo);
    return { ...f, runner, store, taskStore, bus, hash: repoHash(f.repo) };
}

test('解析对象、纯 JSON、最后一个有无语言标签的代码块及配对花括号，保留不合约的原回答', () => {
    const result = { summary: '说明含有 } 和 " {', checks: [{ command: '检查', passed: true, output: null }] };
    for (const input of [result, JSON.stringify(result), fence(result), '示例\n' + fence({ summary: '示例' }) + '\n' + fence(result, ''),
        '先看 {"summary":"示例"}。最终结果 ' + JSON.stringify(result) + ' 完毕。']) {
        const parsed = parseAgentOutput(input, 'result');
        assert.deepEqual(parsed.rawStructured, result);
        assert.deepEqual(parsed.structured, { ...result, changedFiles: [], deviations: [], notes: null, needsHuman: null });
    }
    assert.deepEqual(parseAgentOutput(fence(plan), 'plan').planStructured, plan);
    for (const invalid of [' 原始回复\n', '{未闭合', JSON.stringify({ ...plan, confidence: 'ok' }),
        JSON.stringify({ ...plan, steps: [{ regionId: '1', action: '定位', detail: '检查' }] }), JSON.stringify({ ...plan, extra: 1 })]) {
        assert.deepEqual(parseAgentOutput(invalid, 'plan'), { rawStructured: invalid, structured: { summary: invalid } });
    }
    const invalid = { summary: '保留原文', checks: [{ passed: '是' }] };
    assert.equal(parseAgentOutput(invalid, 'result').structured?.summary, JSON.stringify(invalid));
});

test('旧任务字段归一化，日志、重放和实时事件使用相同的脱敏文本', async t => {
    const f = await reportFixture(t);
    const store = new TaskStore(), hash = repoHash(f.repo), id = 'legacy';
    await mkdir(store.taskDir(hash, id), { recursive: true });
    const file = store.taskFilePath(hash, id);
    const legacy = { id, repoHash: hash, agent: 'legacy', codexSessionId: 'old-thread', codexPid: 42 };
    await writeFile(file, JSON.stringify(legacy));
    const task = await store.require(hash, id);
    assert.deepEqual([task.agent, task.agentSessionId, task.agentPid, task.codexSessionId, task.codexPid],
        ['codex', 'old-thread', 42, 'old-thread', 42]);
    await writeFile(file, JSON.stringify({ ...legacy, agentSessionId: 'new-thread', agentPid: null }));
    const updated = await store.require(hash, id);
    assert.deepEqual([updated.codexSessionId, updated.codexPid], ['new-thread', null]);

    const alias = await store.update(hash, id, { codexSessionId: 'legacy-write', codexPid: 17 });
    assert.deepEqual([alias.agentSessionId, alias.agentPid], ['legacy-write', 17]);
    const cleared = await store.update(hash, id, { agentSessionId: undefined, agentPid: null });
    assert.deepEqual([cleared.codexSessionId, cleared.codexPid], [undefined, null]);

    const sample = 'example'.repeat(6);
    const secrets = ['sk-', 'sk-ant-', 'AIza', 'Bearer ', 'API_KEY='].map(prefix => prefix + sample);
    const text = secrets.join(' ');
    const event = await store.appendEvent(hash, id, JSON.stringify({ text }), { ts: '时间', kind: 'status', text });
    assert.equal(event.text, Array(5).fill('[REDACTED]').join(' '));
    assert.equal(event.seq, 1);
    const line = await readFile(store.eventsFilePath(hash, id), 'utf8');
    assert.ok(!line.includes(sample));
    assert.deepEqual(JSON.parse(line).brief, event);
    assert.deepEqual(await store.readEvents(hash, id), [event]);
});

test('版本探测采用可执行文件和白名单，NDJSON 子进程按顺序处理末尾无换行的输出', async t => {
    const { dir } = await reportFixture(t);
    const missing = path.join(dir, 'missing-cli');
    assert.equal(await resolveCliBinary(missing, [process.execPath]), null);
    assert.equal(await resolveCliBinary(dir), null);
    assert.equal(await resolveCliBinary('branch-lens-missing-cli', [process.execPath]), process.execPath);
    assert.deepEqual(await detectCliBinary(process.execPath), { installed: true, binaryPath: process.execPath, version: process.version });
    assert.deepEqual(await detectCliBinary(missing), { installed: false });

    const output: string[] = [];
    const options = { binary: process.execPath, cwd: dir, taskId: 'stream', label: '测试 CLI', onLine: async (line: string) => {
        await Promise.resolve(); output.push(line);
    } };
    const success = await runCliProcess({ ...options, args: ['-e', "process.stdout.write('第一行\\n末行')"] });
    assert.deepEqual(output, ['第一行', '末行']);
    assert.deepEqual([success.status, success.exitCode, success.processExitConfirmed], ['succeeded', 0, true]);
    const failed = await runCliProcess({ ...options, args: ['-e', "process.stderr.write('x'.repeat(8000));process.exitCode=3"] });
    assert.deepEqual([failed.status, failed.exitCode, failed.processExitConfirmed], ['failed', 3, true]);
    assert.equal(failed.error?.match(/x+/)?.[0].length, 4000);
    const missingRun = await runCliProcess({ ...options, binary: missing, args: [] });
    assert.equal(missingRun.status, 'failed');
    assert.equal(missingRun.processExitConfirmed, true);
});

test('CLI 自然退出、取消和超时都回收进程组，终止失败返回未确认', { skip: process.platform === 'win32', timeout: 15000 }, async t => {
    const { dir } = await reportFixture(t);
    const opts = { binary: process.execPath, cwd: dir, taskId: 'process', label: '测试 CLI', cancelGraceMs: 50 };
    const childCode = "const {spawn}=require('node:child_process');const p=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{shell:false,stdio:['ignore','inherit','inherit']});console.log(p.pid);p.unref()";
    let grandchild = 0;
    const natural = await runCliProcess({ ...opts, args: ['-e', childCode], onLine: line => { grandchild = Number(line); } });
    assert.equal(natural.processExitConfirmed, true);
    assert.equal(natural.status, 'succeeded');
    assert.ok(grandchild > 0);
    assert.equal(await probeProcessAlive(grandchild), 'exited');

    const ready = deferred();
    const args = ['-e', "console.log('就绪');setInterval(()=>{},1000)"];
    const run = runCliProcess({ ...opts, args, onLine: () => ready.resolve() });
    await ready.promise;
    assert.equal(await cancelCliProcess(opts.taskId), true);
    const cancelled = await run;
    assert.deepEqual([cancelled.status, cancelled.processExitConfirmed], ['cancelled', true]);
    assert.equal(await cancelCliProcess(opts.taskId), false);
    const timeout = await runCliProcess({ ...opts, args, timeoutMs: 50, onLine: () => {} });
    assert.match(timeout.error!, /超时/);
    assert.equal(timeout.processExitConfirmed, true);

    const denied = await runCliProcess({ ...opts, args: ['-e', ''], onLine: () => {}, terminateOptions: {
        killFn: () => { throw Object.assign(new Error('无权限'), { code: 'EPERM' }); }
    } });
    assert.deepEqual([denied.status, denied.terminationFailed, denied.processExitConfirmed], ['failed', true, false]);
});

test('跨 Agent 赛马并行生成隔离分支，候选继承默认 Agent 和自身模型，父会话只用于所属 Agent', { timeout: 15000 }, async t => {
    const both = deferred();
    const calls = new Map<TaskAgentId, AgentRunOptions>();
    const proposal = (id: TaskAgentId) => adapter(id, { run: async options => {
        calls.set(id, options);
        if (calls.size === 2) both.resolve();
        await both.promise;
        await writeFile(path.join(options.worktreePath, 'proposal.txt'), id);
        return { ...done, usedSessionMode: options.sessionAction, agentSessionId: id + '-thread' };
    } });
    const f = await runnerFixture(t, { codex: proposal('codex'), opencode: proposal('opencode') });
    await f.store.update({ repoConfig: { codexSessionId: 'codex-parent', codexSessionMode: 'resume' },
        agent: { defaultAgent: 'opencode', agents: { opencode: { model: 'opencode/big-pickle', allowWorkspaceWrite: true } } } });
    const race = await f.runner.createRace(f.repo, { ...request, attempts: [{ agent: 'codex' }, {}] });
    await f.runner.waitForIdle();
    const [a, b] = await Promise.all(race.tasks.map(draft => f.taskStore.require(f.hash, draft.id)));
    assert.deepEqual([a.status, b.status, a.agent, b.agent], ['done', 'done', 'codex', 'opencode']);
    assert.deepEqual([a.sessionMode, a.baseSessionId, b.sessionMode, b.baseSessionId], ['fork', 'codex-parent', 'new', undefined]);
    assert.deepEqual([a.agentSessionId, a.codexSessionId, b.agentSessionId, b.codexSessionId], ['codex-thread', 'codex-thread', 'opencode-thread', undefined]);
    assert.deepEqual([calls.get('opencode')?.model, calls.get('opencode')?.allowWorkspaceWrite], ['opencode/big-pickle', true]);
    assert.notEqual(a.worktreePath, b.worktreePath);
    for (const task of [a, b]) assert.equal(await f.run('show', task.taskBranch + ':proposal.txt'), task.agent);
    assert.equal(await f.run('status', '--porcelain'), '');
});

test('能力不足时以截图路径和 JSON 契约完成方案、执行和追问，新会话取得完整上下文', async t => {
    const calls: AgentRunOptions[] = [];
    const gemini = adapter('gemini-cli', {
        capabilities: { ...TASK_AGENT_META['gemini-cli'].capabilities, resumeSession: false },
        run: async opts => {
            calls.push(opts);
            const planning = opts.sandbox === 'read-only';
            if (!planning) await writeFile(path.join(opts.worktreePath, 'answer.txt'), String(calls.length));
            await opts.onSessionId?.('thread-' + calls.length);
            return { ...done, ...parseAgentOutput(fence(planning ? plan : { summary: '完成第 ' + calls.length + ' 轮' }), planning ? 'plan' : 'result') };
        }
    });
    const f = await runnerFixture(t, { 'gemini-cli': gemini });
    await f.store.update({ agent: { defaultAgent: 'gemini-cli', agents: { 'gemini-cli': { model: 'gemini-2.5-pro', reasoningEffort: 'max' } } },
        repoConfig: { codexSessionMode: 'fork', codexSessionId: 'codex-only' } });
    const key = '0123456789abcdef', cache = path.join(f.home, 'cache', f.hash, key);
    await mkdir(cache, { recursive: true });
    await writeFile(path.join(cache, 'result.json'), JSON.stringify({ regions: [] }));
    await writeFile(path.join(cache, 'annotated.png'), PNG.sync.write(new PNG({ width: 1, height: 1 })));
    const draft = await f.runner.createTask(f.repo, { ...request, mode: 'plan-first', annotationCacheKey: key });
    await f.runner.waitForIdle();
    const planned = await f.taskStore.require(f.hash, draft.id);
    assert.equal(planned.status, 'awaiting', planned.error ?? '');
    assert.deepEqual(planned.planStructured, plan);
    const shot = planned.context.screenshots![0];
    assert.ok(shot.endsWith('before.png'));
    assert.match(calls[0].prompt, /steps.*files.*risks.*questions.*confidence/);
    await f.runner.approvePlan(f.repo, f.hash, draft.id, { editedPlan: '按批准方案调整标题大小' });
    await f.runner.waitForIdle();
    assert.ok(calls[1].prompt.includes('按批准方案调整标题大小'));
    await f.runner.followUpTask(f.repo, f.hash, draft.id, { message: '再调整一次' });
    await f.runner.waitForIdle();
    assert.ok(calls[2].prompt.includes(request.instruction));
    assert.ok(calls[2].prompt.includes('再调整一次'));
    for (const call of calls.slice(1)) {
        assert.equal(call.prompt, call.fallbackPrompt);
        assert.match(call.prompt, /changedFiles.*deviations.*checks.*needsHuman.*notes/);
    }
    for (const call of calls) {
        assert.deepEqual([call.sessionAction, call.resumeSessionId, call.enableMcp, call.reasoningEffort, call.allowWorkspaceWrite],
            ['new', undefined, false, undefined, false]);
        assert.equal(call.model, 'gemini-2.5-pro');
        assert.deepEqual(call.images, []);
        assert.ok(call.prompt.includes(shot));
        assert.match(call.prompt, /context\.md 的 DOM 和红框/);
        assert.ok(!call.prompt.includes(CODEX_MCP_PROMPT_ADDON));
    }
    const completed = await f.taskStore.require(f.hash, draft.id);
    assert.deepEqual([completed.status, completed.agentSessionId, completed.codexSessionId, completed.resultSummary],
        ['done', 'thread-3', undefined, '完成第 3 轮']);
    const input = { task: completed, stage: 'direct' as const, contextMdPath: 'context.md', screenshots: [shot],
        baseBranch: 'main', typecheckCommand: 'npm run typecheck', enableMcp: true };
    const native = await buildTaskPrompt({ ...input, agentLabel: 'Codex CLI', capabilities: TASK_AGENT_META.codex.capabilities });
    assert.deepEqual(native.images, [shot]);
    assert.ok(native.prompt.includes(CODEX_MCP_PROMPT_ADDON));
    const limited = await buildTaskPrompt({ ...input, agentLabel: gemini.label, capabilities: gemini.capabilities });
    assert.ok(!limited.prompt.includes(CODEX_MCP_PROMPT_ADDON));
});

test('显式不支持的会话模式返回 400，赛马安全新建，非 Codex 的方案写入被硬拦截', async t => {
    const calls: AgentRunOptions[] = [];
    const f = await runnerFixture(t, { antigravity: adapter('antigravity', { run: async opts => {
        calls.push(opts);
        if (opts.sandbox === 'read-only') await writeFile(path.join(opts.worktreePath, 'violation.txt'), '写入');
        return done;
    } }), codex: adapter('codex') });
    await f.store.update({ agent: { defaultAgent: 'antigravity', agents: { antigravity: { allowWorkspaceWrite: true } } } });
    await assert.rejects(f.runner.createTask(f.repo, { ...request, sessionMode: 'fork', baseSessionId: 'parent' }), { status: 400 });
    const invalid = 'invalid' as TaskAgentId;
    await assert.rejects(f.runner.createRace(f.repo, { ...request, attempts: [{}, { agent: invalid }] }), { status: 400 });
    await assert.rejects(f.runner.createTask(f.repo, { ...request, agent: invalid }), { status: 400 });
    assert.deepEqual(await f.taskStore.list(f.hash), []);
    const { tasks } = await f.runner.createRace(f.repo, { ...request, agent: 'codex', sessionMode: 'fork',
        baseSessionId: 'explicit-codex-parent', attempts: [{}, { agent: 'antigravity' }] });
    await f.runner.waitForIdle();
    assert.deepEqual(tasks.map(task => [task.agent, task.sessionMode, task.baseSessionId]),
        [['codex', 'fork', 'explicit-codex-parent'], ['antigravity', 'new', undefined]]);
    const draft = await f.runner.createTask(f.repo, { ...request, mode: 'plan-first' });
    await f.runner.waitForIdle();
    const failed = await f.taskStore.require(f.hash, draft.id);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error!, /违反只读约束.*Antigravity CLI.*violation.txt/);
    assert.equal(failed.worktreePath, null);
    assert.equal(calls.at(-1)?.allowWorkspaceWrite, false);
    assert.equal(await f.run('status', '--porcelain'), '');
});

test('取消路由到任务所属 Agent，退出未确认时保留工作区，探测使用通用 PID', async t => {
    const running = deferred(), stop = deferred(), cancelled: string[] = [];
    let probe: 'alive' | 'exited' = 'alive';
    const f = await runnerFixture(t, {
        opencode: adapter('opencode', { run: async opts => {
            await opts.onPid?.(4096);
            running.resolve();
            await stop.promise;
            return { status: 'cancelled', exitCode: null, processExitConfirmed: false };
        }, cancel: async id => { cancelled.push(id); stop.resolve(); return true; } })
    }, { probeProcessFn: async pid => { assert.equal(pid, 4096); return probe; } });
    const task = await f.runner.createTask(f.repo, { ...request, agent: 'opencode' });
    await running.promise;
    let broadcast: unknown;
    const unsubscribe = f.bus.subscribe(event => { if (event.type === 'task:log') broadcast = event.data; });
    const progress = await f.runner.reportMcpProgress(f.hash, task.id, 'Bearer ' + 'example'.repeat(6));
    unsubscribe();
    assert.equal(progress.event.text, '[REDACTED]');
    assert.deepEqual(broadcast, progress);
    const result = await f.runner.cancelTask(f.hash, task.id, f.repo);
    assert.deepEqual(cancelled, [task.id]);
    assert.deepEqual([result.agentPid, result.codexPid, result.processExitConfirmed], [4096, undefined, false]);
    for (const force of [false, true]) await assert.rejects(f.runner.cleanupTask(f.repo, f.hash, task.id, { force }), { status: 409 });
    assert.ok((await stat(result.worktreePath!)).isDirectory());
    probe = 'exited';
    const clean = await f.runner.cleanupTask(f.repo, f.hash, task.id);
    assert.deepEqual([clean.processExitConfirmed, clean.worktreePath], [true, null]);
});

test('关停时每个活跃适配器只取消自己的任务', { timeout: 10000 }, async t => {
    const active = new Map<TaskAgentId, string>(), both = deferred(), cancelled = new Map<TaskAgentId, string>();
    const blocked = (id: TaskAgentId) => {
        const stop = deferred();
        return adapter(id, { run: async opts => {
            active.set(id, opts.taskId);
            if (active.size === 2) both.resolve();
            await stop.promise;
            return { ...done, status: 'cancelled' };
        }, cancel: async taskId => { cancelled.set(id, taskId); stop.resolve(); return true; } });
    };
    const f = await runnerFixture(t, { codex: blocked('codex'), opencode: blocked('opencode') });
    await f.runner.createRace(f.repo, { ...request, attempts: [{}, { agent: 'opencode' }] });
    await both.promise;
    await f.runner.cancelAll();
    assert.deepEqual(cancelled, active);
    assert.ok((await f.taskStore.list(f.hash)).every(task => task.status === 'cancelled'));
});

test('两个 HTTP 接口返回五项状态，一次自检只探测每个适配器一次并响应配置变化', async t => {
    const f = await reportFixture(t);
    const calls: TaskAgentId[] = [];
    const agentAdapters = Object.fromEntries(TASK_AGENT_IDS.map(id => [id, adapter(id, { detect: async () => {
        calls.push(id);
        return id === 'opencode' ? { installed: true, version: '1.2.3' } : { installed: false };
    } })]));
    const { app, store, closeChronicleEnrichment } = createApp({ cwd: f.repo, serverPort: 49183, agentAdapters,
        codexAdapter: { id: 'codex', detect: async () => { calls.push('codex'); return { installed: true, version: '旧注入' }; },
            run: async () => done, cancel: async () => false } });
    t.after(closeChronicleEnrichment);
    await store.update({ agent: { defaultAgent: 'opencode', codexModel: 'test-model', codexReasoningEffort: 'medium' } });
    for (const url of ['/api/agent/status', '/api/doctor']) {
        calls.length = 0;
        const res = await app.request(url);
        assert.equal(res.status, 200);
        const status = await res.json() as MultiAgentStatusResponse & { checks?: Array<{ id: string; status: string }> };
        assert.deepEqual(calls.sort(), [...TASK_AGENT_IDS].sort());
        assert.deepEqual(Object.keys(status.agents), [...TASK_AGENT_IDS]);
        assert.equal(status.defaultAgent, 'opencode');
        assert.deepEqual(status.codex, { installed: true, version: '旧注入', model: 'test-model', reasoningEffort: 'medium' });
        assert.deepEqual(TASK_AGENT_IDS.filter(id => status.agents[id].installed), ['codex', 'opencode']);
        assert.equal(status.agents.opencode.allowWorkspaceWrite, false);
        assert.match(status.agents['claude-code'].capabilities.complianceNotice!, /ANTHROPIC_API_KEY/);
        if (url.endsWith('doctor')) assert.equal(status.checks?.find(check => check.id === 'codex')?.status, 'ok');
    }
    await store.update({ agent: { defaultAgent: 'antigravity' } });
    assert.equal((await (await app.request('/api/doctor')).json() as MultiAgentStatusResponse).defaultAgent, 'antigravity');
});
