import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createApp } from '../app.js';
import { getStoredAgentChronicle } from '../store/chronicleStore.js';
import { reportFixture } from '../test/reportFixture.js';
import type { BusEvent } from '../events/bus.js';
import { runChronicleSubmitCli } from './chronicleCommand.js';

test('CLI 顶层与历程命令均展示帮助', () => {
    const cli = (...args: string[]) => execFileSync(process.execPath, ['--import', 'tsx', 'server/cli.ts', ...args], { encoding: 'utf8' });
    assert.match(cli('--help'), /branch-lens chronicle submit/);
    assert.match(cli('chronicle', 'submit', '-h'), /--format md\|json/);
});

test('CLI 离线保存 Markdown、JSON 文件和标准输入，校验输入模式并允许覆盖 Agent 名', async t => {
    const f = await reportFixture(t);
    const offline = { readRuntime: async () => null };
    const submit = (args: string[], stdin?: string) => runChronicleSubmitCli(['--repo', f.repo, ...args], {
        ...offline, stdin: stdin === undefined ? undefined : Readable.from([stdin])
    });
    const markdown = path.join(f.dir, 'chronicle.md'), json = path.join(f.dir, 'chronicle.json');
    await writeFile(markdown, '# 首版\n\n## 概述\n入口已交付。\n\n## 开发\n- 实现入口');
    await writeFile(json, JSON.stringify({ agentName: '原开发组', phases: [{ title: '交付' }], overview: '接口已交付。' }));
    const md = await submit(['--file', markdown]);
    assert.deepEqual([md?.source, md?.headSha, md?.overview], ['cli', f.base, '入口已交付。']);
    const saved = await submit(['--file', json, '--agent', '接口组']);
    assert.deepEqual([saved?.agentName, saved?.phases?.[0].title], ['接口组', '交付']);
    assert.equal((await submit(['--stdin'], '# 标准输入\n\n来自管道。'))?.overview, '来自管道。');
    const stored = await submit(['--stdin', '--format', 'json'], '{"overview":"管道 JSON"}');
    assert.equal(stored?.id, (await getStoredAgentChronicle(f.repo))?.id);
    await assert.rejects(submit(['--file', json, '--stdin']), /请选择/);
    await assert.rejects(submit(['--stdin', '--format', 'invalid']), /仅支持/);
    await assert.rejects(submit(['--stdin', '--format', 'json'], '[]'), /JSON 对象/);
    assert.equal(await f.run('status', '--porcelain'), '');
});

test('CLI 通知可达服务并通过 SSE 发布同一个已落盘版本，连接失败仍保存', async t => {
    const f = await reportFixture(t);
    const { app, store, bus, taskRunner, mcpToken } = createApp({ serverPort: 4950 });
    await taskRunner.ensureRecovered();
    await store.select(f.repo);
    const events: BusEvent[] = [];
    t.after(bus.subscribe(e => events.push(e)));
    const readRuntime = async () => ({ port: 4950, token: mcpToken, pid: process.pid, startedAt: new Date().toISOString() });
    const stored = await runChronicleSubmitCli(['--repo', f.repo, '--stdin'], {
        stdin: Readable.from(['# 首版\n\n通知服务']),
        readRuntime,
        fetchFn: async (url, init) => {
            assert.equal(new URL(url).pathname, '/api/mcp/chronicle');
            assert.equal(init?.method, 'POST');
            assert.ok(init?.signal);
            const body = JSON.parse(String(init?.body));
            const disk = await getStoredAgentChronicle(f.repo);
            assert.deepEqual(body, { repoHash: disk?.repoHash, storedChronicleId: disk?.id });
            const response = await app.request(url, init);
            assert.equal(response.status, 200);
            return response;
        }
    });
    assert.equal(events[0]?.type, 'chronicle:update');
    assert.equal((events[0].data as { repoHash: string }).repoHash, stored?.repoHash);
    const retry = await runChronicleSubmitCli(['--repo', f.repo, '--stdin'], {
        stdin: Readable.from(['服务连接失败后仍保存']), readRuntime,
        fetchFn: async () => { throw new Error('连接失败'); }
    });
    assert.equal(retry?.id, (await getStoredAgentChronicle(f.repo))?.id);
});
