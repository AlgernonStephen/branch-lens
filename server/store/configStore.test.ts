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
