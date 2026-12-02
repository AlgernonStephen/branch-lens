import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { testEnv } from '../test/reportFixture.js';
import { TASK_AGENT_IDS, type AgentConfig } from '../types.js';
import { ConfigStore, validateAgentModelName } from './configStore.js';

test('旧配置只读归一化，各 Agent 默认权限、局部更新与两种 Codex 写法一致', async t => {
    const home = await mkdtemp(path.join(tmpdir(), 'branch-lens-config-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    testEnv(t, 'BRANCH_LENS_HOME', home);
    const store = new ConfigStore();
    const file = path.join(home, 'config.json');
    const legacy = JSON.stringify({ agent: { codexModel: 'old-model', codexReasoningEffort: 'medium' } });
    await writeFile(file, legacy);
    const old = await store.effectiveAgent();
    assert.equal(await readFile(file, 'utf8'), legacy);
    assert.equal(old.defaultAgent, 'codex');
    assert.equal(old.agents?.codex?.model, 'old-model');
    assert.equal(old.agents?.codex?.reasoningEffort, 'medium');
    for (const id of TASK_AGENT_IDS.slice(1)) assert.equal(old.agents?.[id]?.allowWorkspaceWrite, false);

    await store.update({ agent: { defaultAgent: 'opencode', agents: {
        opencode: { model: 'opencode/big-pickle', allowWorkspaceWrite: true },
        'gemini-cli': { model: 'gemini-2.5-pro' }, codex: { model: 'gpt-6.2-astra', reasoningEffort: 'high' }
    } } });
    let cfg = await new ConfigStore().effectiveAgent();
    assert.deepEqual([cfg.defaultAgent, cfg.codexModel, cfg.codexReasoningEffort], ['opencode', 'gpt-6.2-astra', 'high']);
    await store.update({ agent: { codexModel: 'new-model', codexReasoningEffort: 'max', agents: { opencode: { model: '' } } } });
    cfg = await new ConfigStore().effectiveAgent();
    assert.deepEqual([cfg.agents?.codex?.model, cfg.agents?.codex?.reasoningEffort], ['new-model', 'max']);
    assert.deepEqual(cfg.agents?.opencode, { model: '', allowWorkspaceWrite: true });
    assert.equal(cfg.agents?.['gemini-cli']?.model, 'gemini-2.5-pro');
    await store.update({ agent: { agents: { codex: { model: '' } } } });
    assert.equal((await new ConfigStore().effectiveAgent()).codexModel, 'new-model');

    const persisted = await readFile(file, 'utf8');
    for (const patch of [{ defaultAgent: 'local' }, { agents: [] }, { agents: { unknown: {} } },
        { agents: { opencode: null } }, { agents: { opencode: { reasoningEffort: 'all' } } },
        { agents: { opencode: { allowWorkspaceWrite: 'false' } } }, { agents: { opencode: { model: '--version' } } }]) {
        await assert.rejects(store.update({ agent: patch as Partial<AgentConfig> }));
    }
    assert.equal(await readFile(file, 'utf8'), persisted);
    for (const value of ['two words', 'model\u0085name', '-flag', ' name', 'name\n']) {
        assert.throws(() => validateAgentModelName(value), /模型名称/);
    }
});

test('默认 DeepSeek 和旧服务商各自使用对应的环境密钥、模型和地址，旧盘只读不迁移', async t => {
    const home = await mkdtemp(path.join(tmpdir(), 'branch-lens-ai-config-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    testEnv(t, 'BRANCH_LENS_HOME', home);
    const store = new ConfigStore();
    const file = path.join(home, 'config.json');
    const vendors = [
        ['deepseek', 'DEEPSEEK_API_KEY', 'https://api.deepseek.com/v1', 'deepseek-flash'],
        ['openai', 'OPENAI_API_KEY', 'https://api.openai.com/v1', 'gpt-4o-mini'],
        ['gemini', 'GEMINI_API_KEY', 'https://generativelanguage.googleapis.com', 'gemini-2.5-flash'],
        ['anthropic', 'ANTHROPIC_API_KEY', 'https://api.anthropic.com/v1', 'claude-3-5-sonnet-latest']
    ] as const;
    for (const [provider, env] of vendors) testEnv(t, env, 'test-' + provider);
    testEnv(t, 'GOOGLE_API_KEY', 'test-google');
    assert.deepEqual((await store.read()).ai, {
        provider: 'deepseek', baseUrl: vendors[0][2], model: 'deepseek-flash', explainSourceMode: 'agent-first',
        autoAnalyzeNewBranches: true, autoPreloadAi: true
    });
    for (const [provider, , baseUrl, model] of vendors) {
        const old = JSON.stringify({ ai: { provider } });
        await writeFile(file, old);
        const ai = await new ConfigStore().effectiveAi();
        assert.deepEqual([ai.provider, ai.apiKey, ai.baseUrl, ai.model], [provider, 'test-' + provider, baseUrl, model]);
        assert.equal(await readFile(file, 'utf8'), old);
    }
    delete process.env.GEMINI_API_KEY;
    const legacy = JSON.stringify({ ai: { provider: 'gemini', baseUrl: 'https://fixture.invalid/v1', model: 'saved-model', autoPreloadAi: false } });
    await writeFile(file, legacy);
    const ai = await store.effectiveAi();
    assert.deepEqual([ai.apiKey, ai.baseUrl, ai.model, ai.autoPreloadAi], ['test-google', 'https://fixture.invalid/v1', 'saved-model', false]);
    assert.equal(await readFile(file, 'utf8'), legacy);

    for (const provider of ['custom', 'codex-agent', 'none'] as const) {
        const publicAi = (await store.update({ ai: { provider } })).ai;
        assert.equal(publicAi.requiresApiKey, provider === 'custom');
        assert.equal(publicAi.hasApiKey, false);
        assert.equal((await store.effectiveAi()).apiKey, undefined);
    }
});

test('请求头累计不超过 16 项，磁盘中的非法凭据配置通过中文错误报告', async t => {
    const home = await mkdtemp(path.join(tmpdir(), 'branch-lens-ai-headers-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    testEnv(t, 'BRANCH_LENS_HOME', home);
    const store = new ConfigStore(), file = path.join(home, 'config.json');
    const headers = Object.fromEntries(Array.from({ length: 16 }, (_, i) => ['X-Test-' + i, 'ok']));
    await store.update({ ai: { provider: 'custom', extraHeaders: headers } });
    const saved = await readFile(file, 'utf8');
    await assert.rejects(store.update({ ai: { extraHeaders: { 'X-One-More': 'test' } } }), /16/);
    assert.equal(await readFile(file, 'utf8'), saved);
    await store.update({ ai: { extraHeaders: { 'x-test-1': '', 'X-New': 'test' } } });
    const updated = (await new ConfigStore().effectiveAi()).extraHeaders!;
    assert.equal(Object.keys(updated).length, 16);
    assert.equal(updated['X-Test-1'], undefined);

    for (const patch of [{ apiProtocol: 'invalid' }, { authHeader: true }, { extraHeaders: { 'x-token': 'secret\r\nbad' } }]) {
        await writeFile(file, JSON.stringify({ ai: { provider: 'custom', ...patch } }));
        await assert.rejects(new ConfigStore().effectiveAi(), error => error instanceof Error && !error.message.includes('secret'));
    }
    await writeFile(file, '{"ai":{"provider":"custom","apiKey":privateFixture}}');
    await assert.rejects(new ConfigStore().effectiveAi(), { message: '配置文件不是有效的 JSON' });
});
