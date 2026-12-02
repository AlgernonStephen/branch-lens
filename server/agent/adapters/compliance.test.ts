import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../app.js';
import { repoHash } from '../../git/tree.js';
import { mockTaskCli } from '../../test/mockTaskCli.js';
import { reportFixture } from '../../test/reportFixture.js';
import { AntigravityAdapter } from './antigravity.js';
import { ClaudeCodeAdapter } from './claudeCode.js';
import { CodexAdapter } from './codex.js';
import { GeminiCliAdapter } from './geminiCli.js';
import { OpenCodeAdapter } from './opencode.js';
import { AgentAdapterRegistry } from './registry.js';

const banned = [
    ['禁止启用 shell', /(?:\bshell|["']shell["'])\s*:\s*true\b/],
    ['禁止访问凭证文件', /oauth_creds|credentials\.json|auth\.json|keychain|security\s+find-generic-password|\bcookies?\b/i],
    ['禁止全量放行权限', /--dangerously-skip-permissions|bypassPermissions|--yolo|["'`]yolo["'`]/i],
    ['禁止直接请求本地客户端服务', /https?:\/\/(?:127\.0\.0\.1|localhost)|\bfetch\s*\(|\bnet\s*\.\s*connect\b/i]
] as const;

test('适配器源码递归通过合规门禁', async () => {
    const dir = fileURLToPath(new URL('.', import.meta.url));
    const files = (await readdir(dir, { recursive: true })).filter(file => file.endsWith('.ts') && !file.endsWith('.test.ts'));
    assert.ok(files.length >= 5);
    const violations: string[] = [];
    await Promise.all(files.map(async file => {
        const source = await readFile(path.join(dir, file), 'utf8');
        for (const [rule, pattern] of banned) {
            const match = source.match(pattern);
            if (match) violations.push(`${file}:${source.slice(0, match.index).split('\n').length} ${rule}（${match[0]}）`);
        }
    }));
    assert.deepEqual(violations.sort(), []);
});

test('五个官方 CLI 适配器默认注册，Claude 声明计费合规信息', () => {
    const registry = new AgentAdapterRegistry();
    const adapters = [
        ['codex', CodexAdapter], ['antigravity', AntigravityAdapter], ['gemini-cli', GeminiCliAdapter],
        ['opencode', OpenCodeAdapter], ['claude-code', ClaudeCodeAdapter]
    ] as const;
    assert.deepEqual(registry.list().map(adapter => adapter.id), adapters.map(([id]) => id));
    for (const [id, Adapter] of adapters) assert.ok(registry.get(id) instanceof Adapter);
    assert.match(registry.get('claude-code').capabilities.complianceNotice ?? '', /\bANTHROPIC_API_KEY\b/);
    const override = new OpenCodeAdapter({ binary: 'mock-opencode' });
    assert.equal(new AgentAdapterRegistry({ opencode: override }).get('opencode'), override);
});

test('四种 Mock CLI 的事件经 TaskRunner 落盘和实际 SSE 路由脱敏', { timeout: 20000 }, async t => {
    const f = await reportFixture(t);
    const synthetic = 'fixturevalue'.repeat(3);
    const sample = ['sk-', 'sk-ant-', 'AIza', 'Bearer '].map(prefix => prefix + synthetic);
    const texts = sample.map(secret => '测试脱敏 ' + secret);
    const tapes = [
        ['antigravity', AntigravityAdapter, { event: 'step_update', step_update: {
            step_type: 'tool', tool_name: 'read_file', tool_info: { error: texts[0] }
        } }],
        ['gemini-cli', GeminiCliAdapter, { type: 'tool_result', status: 'error', error: { message: texts[1] } }],
        ['opencode', OpenCodeAdapter, { type: 'tool_use', part: { tool: 'read', state: { status: 'error', error: texts[2] } } }],
        ['claude-code', ClaudeCodeAdapter, { type: 'user', message: {
            content: [{ type: 'tool_result', is_error: true, content: texts[3] }]
        } }]
    ] as const;
    const registrations = await Promise.all(tapes.map(async ([id, Adapter, event]) => {
        const mock = await mockTaskCli(f.dir, id, `send(${JSON.stringify(event)});`);
        return [id, new Adapter({ binary: mock.binary })] as const;
    }));
    const { app, bus, store, taskRunner, taskStore, closeChronicleEnrichment } = createApp({
        cwd: f.repo, serverPort: 49183, taskTimeoutMs: 5000, agentAdapters: Object.fromEntries(registrations)
    });
    t.after(closeChronicleEnrichment);
    await store.select(f.repo);
    const sse = await app.request('/api/events', { signal: AbortSignal.timeout(15000) });
    assert.match(sse.headers.get('content-type') ?? '', /text\/event-stream/);
    assert.equal(bus.subscriberCount, 1);
    const reader = sse.body!.getReader();
    const decode = new TextDecoder();
    const readLogs = async () => {
        let wire = '';
        while (true) {
            const { done, value } = await reader.read();
            if (done) return wire;
            wire += decode.decode(value, { stream: true });
            if ((wire.match(/测试脱敏 /g) ?? []).length >= sample.length) return wire;
        }
    };

    try {
        const [wire, tasks] = await Promise.all([readLogs(), (async () => {
            const tasks = [];
            for (const [agent] of tapes) {
                tasks.push(await taskRunner.createTask(f.repo, { agent, kind: 'review', sourceRef: 'main', instruction: '检查事件脱敏' }));
            }
            await taskRunner.waitForIdle();
            return tasks;
        })()]);
        const hash = repoHash(f.repo);
        assert.equal((wire.match(/测试脱敏 \[REDACTED\]/g) ?? []).length, sample.length);
        const logs = wire.split('\n\n').filter(frame => /^event: task:log$/m.test(frame) && frame.includes('测试脱敏'));
        assert.equal(logs.length, sample.length);
        assert.ok(!wire.includes(synthetic));
        for (const { id } of tasks) {
            assert.equal((await taskStore.require(hash, id)).status, 'done');
            const disk = await readFile(taskStore.eventsFilePath(hash, id), 'utf8');
            const records = disk.trim().split('\n').map(line => JSON.parse(line));
            const record = records.find(row => row.brief.kind === 'error');
            assert.ok(record);
            assert.equal(record.brief.text, '测试脱敏 [REDACTED]');
            assert.match(record.raw, /测试脱敏 \[REDACTED\]/);
            assert.ok(!disk.includes(synthetic));
            const frame = logs.find(log => log.includes(id));
            assert.ok(frame);
            assert.deepEqual(JSON.parse(frame.split('\n').find(line => line.startsWith('data: '))!.slice(6)),
                { taskId: id, event: record.brief });
        }
    } finally {
        await reader.cancel();
    }
});
