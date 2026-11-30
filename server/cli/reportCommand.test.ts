import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createApp } from '../app.js';
import type { BusEvent } from '../events/bus.js';
import type { BranchAnalysis, RepoTreeResponse } from '../types.js';
import { getStoredBranchReport } from '../store/branchReportStore.js';
import { reportFixture } from '../test/reportFixture.js';
import { runReportSubmitCli } from './reportCommand.js';

test('BL-QA-14 report submit 拒绝 frontmatter 非法 SHA 并退出 1', async t => {
    const f = await reportFixture(t);
    const args = ['--import', 'tsx', 'server/cli.ts', 'report', 'submit', '--repo', f.repo, '--stdin'];
    for (const field of ['headSha', 'baseSha']) {
        const failed = spawnSync(process.execPath, args, {
            input: `---\n${field}: not-a-valid-sha!!!\n---\n# 不应保存\n`, encoding: 'utf8', timeout: 10_000
        });
        assert.ifError(failed.error);
        assert.equal(failed.status, 1);
        assert.match(failed.stderr, new RegExp('提交分支说明失败.*' + field + '.*十六进制'));
        assert.equal(await getStoredBranchReport(f.repo, 'main'), null);
    }
    execFileSync(process.execPath, args, {
        input: `---\nheadSha: ${f.base.slice(0, 7)}\nbaseSha: ${f.base}\n---\n# 已验证\n`, encoding: 'utf8', timeout: 10_000
    });
    const report = await getStoredBranchReport(f.repo, 'main');
    assert.deepEqual([report?.headSha, report?.baseSha], [f.base.slice(0, 7), f.base]);
});

test('report submit 从仓库子目录和文件离线提交，stdin 可默认当前分支', async t => {
    const f = await reportFixture(t);
    await f.run('branch', 'feat/report');
    const file = path.join(f.dir, '说明.md'), markdown = '# 文件标题\n\n## 风险\n- 回归搜索\n';
    await writeFile(file, markdown);
    const fetchFn = t.mock.fn(async () => { throw new Error('离线时不应发出请求'); });
    const opts = { readRuntime: async () => null, fetchFn };
    const first = await runReportSubmitCli(['--repo', path.join(f.repo, 'src'), '--ref', 'feat/report', '--base', 'main',
        '--agent', '开发助手', '--headline', '交接说明', '--file', file], opts);
    assert.equal(first?.markdown, markdown);
    assert.deepEqual([first?.source, first?.headSha, first?.baseSha, first?.agentName, first?.headline],
        ['cli', f.base, f.base, '开发助手', '交接说明']);
    assert.deepEqual(await getStoredBranchReport(f.repo, 'feat/report'), first);
    const second = await runReportSubmitCli(['--repo', f.repo, '--stdin'], { ...opts, stdin: Readable.from(['# 流式', '输入\n']) });
    assert.deepEqual([second?.ref, second?.headline, second?.agentName], ['main', '流式输入', 'External Agent']);
    assert.equal(fetchFn.mock.callCount(), 0);
    const output = execFileSync(process.execPath, ['--import', 'tsx', 'server/cli.ts', 'report', 'submit', '--repo', f.repo, '--stdin'],
        { input: '# 从命令行提交\n', encoding: 'utf8', timeout: 10_000 });
    assert.match(output, /已保存分支 main/);
    assert.equal((await getStoredBranchReport(f.repo, 'main'))?.headline, '从命令行提交');
    assert.equal(await f.run('status', '--porcelain'), '');
    for (const args of [[], ['--file', file, '--stdin']]) await assert.rejects(runReportSubmitCli(args, opts), /--file.*--stdin/);
});

test('report submit 以令牌和短超时通知实时服务，保留 CLI 写入和来源，服务异常仍成功', async t => {
    const f = await reportFixture(t);
    const runtime = { port: 4981, pid: process.pid, token: 'fixture-token', startedAt: new Date().toISOString() };
    const { app, bus, store, taskRunner } = createApp({ serverPort: runtime.port, mcpToken: runtime.token });
    await taskRunner.ensureRecovered();
    await store.select(f.repo);
    await store.update({ ai: { provider: 'none' } });
    const events: BusEvent[] = [];
    t.after(bus.subscribe(event => events.push(event)));
    const fetchFn = t.mock.fn(async (url: string, init?: RequestInit) => {
        assert.equal(url, 'http://127.0.0.1:4981/api/mcp/branch-reports');
        assert.equal(new Headers(init?.headers).get('x-branch-lens-token'), runtime.token);
        assert.equal(init?.method, 'POST');
        assert.ok(init.signal instanceof AbortSignal);
        return app.request(url, init);
    });
    const submit = (fetchImpl = fetchFn as (url: string, init?: RequestInit) => Promise<Response>) =>
        runReportSubmitCli(['--repo', f.repo, '--stdin'], { stdin: Readable.from(['# 联动提交\n']), readRuntime: async () => runtime, fetchFn: fetchImpl });
    const report = await submit();
    assert.equal(fetchFn.mock.callCount(), 1);
    const reportEvents = events.filter(e => e.type !== 'chronicle:update');
    assert.deepEqual(reportEvents.map(e => e.type), ['analysis:update', 'repo:update']);
    const { ref, status, analysis } = reportEvents[0].data as { ref: string; status: string; analysis: BranchAnalysis };
    assert.deepEqual([ref, status, analysis.reportMarkdown], ['main', 'ok', '# 联动提交\n']);
    const tree = reportEvents[1].data as RepoTreeResponse;
    assert.equal(tree.repoPath, f.repo);
    assert.equal(tree.branches.find(branch => branch.ref === ref)?.agentReport?.headSha, report?.headSha);
    assert.deepEqual(await getStoredBranchReport(f.repo, 'main'), report);
    const mismatch = await app.request('/api/mcp/branch-reports', { method: 'POST', headers: { 'x-branch-lens-token': runtime.token },
        body: JSON.stringify({ repoHash: '另一个仓库', storedReportId: report!.id, ref: 'main' }) });
    assert.equal(mismatch.status, 409);
    const offline = await submit(async () => { throw new Error('服务已退出'); });
    assert.deepEqual(await getStoredBranchReport(f.repo, 'main'), offline);
});
