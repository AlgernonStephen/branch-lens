import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath, readdir, access, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { createApp } from '../app.js';
import { explainSpotlightBatch } from '../ai/spotlightExplain.js';
import { deferred } from '../test/deferred.js';
import { git, repoHash } from '../git/tree.js';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import { visualReportFixture } from '../test/visualReportFixture.js';
import type { AppConfigResponse, BranchAnalysis, BranchChangeReport, DoctorResponse, ProjectChronicle, RepoTreeResponse, StoredAgentChronicle } from '../types.js';
import { API_LEVEL, APP_VERSION } from '../version.js';
import type { BusEvent } from '../events/bus.js';
import type { AcceptTaskResult, AgentStatusResponse, CompareTargetsResponse, CreateRaceResponse, DiffExplanationResult, PrDraftResult, ResponsiveMatrixResult, VisualDiffReportResponse } from '../types.js';

const EXPECTED_ROUTES: Array<{ method: string; path: string }> = [
    { method: 'ALL', path: '/*' },
    { method: 'ALL', path: '/api/*' },
    { method: 'GET', path: '/api/health' },
    { method: 'POST', path: '/api/dsh/register-origin' },
    { method: 'ALL', path: '/api/desktop/*' },
    { method: 'GET', path: '/api/desktop/info' },
    { method: 'POST', path: '/api/desktop/register-shell' },
    { method: 'POST', path: '/api/desktop/pick-folder' },
    { method: 'POST', path: '/api/desktop/open-data-dir' },
    { method: 'GET', path: '/api/desktop/update/check' },
    { method: 'GET', path: '/api/desktop/update/status' },
    { method: 'POST', path: '/api/desktop/update/install' },
    { method: 'GET', path: '/api/doctor' },
    { method: 'GET', path: '/api/config' },
    { method: 'PUT', path: '/api/config' },
    { method: 'GET', path: '/api/events' },
    { method: 'POST', path: '/api/repo/select' },
    { method: 'GET', path: '/api/repo/deps-prewarm/status' },
    { method: 'POST', path: '/api/repo/deps-cache/clear' },
    { method: 'POST', path: '/api/repo/dsh-context' },
    { method: 'GET', path: '/api/repo/tree' },
    { method: 'GET', path: '/api/repo/chronicle/traces' },
    { method: 'GET', path: '/api/trace/sessions' },
    { method: 'GET', path: '/api/repo/chronicle/trace' },
    { method: 'GET', path: '/api/repo/chronicle' },
    { method: 'GET', path: '/api/chronicle' },
    { method: 'GET', path: '/api/repo/chronicle/markdown' },
    { method: 'POST', path: '/api/repo/chronicle' },
    { method: 'DELETE', path: '/api/repo/chronicle' },
    { method: 'GET', path: '/api/repo/branch-reports' },
    { method: 'POST', path: '/api/repo/branch-reports' },
    { method: 'DELETE', path: '/api/repo/branch-reports' },
    { method: 'GET', path: '/api/repo/diff' },
    { method: 'GET', path: '/api/repo/compare-targets' },
    { method: 'POST', path: '/api/repo/diff-explain' },
    { method: 'POST', path: '/api/repo/diff-explain/stream' },
    { method: 'POST', path: '/api/repo/spotlight-explain' },
    { method: 'POST', path: '/api/repo/spotlight-explain/stream' },
    { method: 'POST', path: '/api/ai/preload' },
    { method: 'POST', path: '/api/ai/preload/status' },
    { method: 'POST', path: '/api/repo/sanitize-picked-elements' },
    { method: 'GET', path: '/api/repo/session' },
    { method: 'POST', path: '/api/repo/session' },
    { method: 'DELETE', path: '/api/repo/session' },
    { method: 'POST', path: '/api/repo/session/auto-login' },
    { method: 'GET', path: '/api/instances' },
    { method: 'POST', path: '/api/instances/start' },
    { method: 'POST', path: '/api/instances/stop' },
    { method: 'POST', path: '/api/worktrees/clean' },
    { method: 'POST', path: '/api/annotate' },
    { method: 'POST', path: '/api/annotate/matrix' },
    { method: 'POST', path: '/api/ai/test' },
    { method: 'POST', path: '/api/branches/analyze' },
    { method: 'GET', path: '/api/branches/stale' },
    { method: 'GET', path: '/api/branches/:ref/delete-plan' },
    { method: 'POST', path: '/api/branches/delete' },
    { method: 'POST', path: '/api/branches/undo-delete' },
    { method: 'GET', path: '/api/agent/status' },
    { method: 'GET', path: '/api/agent/codex-sessions' },
    { method: 'GET', path: '/api/tasks' },
    { method: 'POST', path: '/api/tasks' },
    { method: 'POST', path: '/api/tasks/race' },
    { method: 'POST', path: '/api/pr-draft' },
    { method: 'GET', path: '/api/tasks/:id' },
    { method: 'GET', path: '/api/tasks/:id/trace' },
    { method: 'POST', path: '/api/tasks/:id/approve' },
    { method: 'POST', path: '/api/tasks/:id/reject-plan' },
    { method: 'POST', path: '/api/tasks/:id/follow-up' },
    { method: 'POST', path: '/api/tasks/:id/accept' },
    { method: 'POST', path: '/api/tasks/:id/reject' },
    { method: 'POST', path: '/api/tasks/:id/cancel' },
    { method: 'POST', path: '/api/tasks/:id/cleanup' },
    { method: 'GET', path: '/api/tasks/:id/events' },
    { method: 'POST', path: '/api/report/visual-diff-html' },
    { method: 'POST', path: '/api/snapshots/batch' },
    { method: 'GET', path: '/api/assets/:kind/:hash/:folder/:filename' },
    { method: 'ALL', path: '/api/mcp/*' },
    { method: 'POST', path: '/api/mcp/branch-reports' },
    { method: 'POST', path: '/api/mcp/chronicle' },
    { method: 'GET', path: '/api/mcp/tasks' },
    { method: 'GET', path: '/api/mcp/tasks/:id' },
    { method: 'GET', path: '/api/mcp/annotations/:cacheKey' },
    { method: 'POST', path: '/api/mcp/capture-preview' },
    { method: 'POST', path: '/api/mcp/compare-visual' },
    { method: 'POST', path: '/api/mcp/tasks/:id/progress' },
    { method: 'POST', path: '/api/mcp/tasks/:id/complete' },
    { method: 'GET', path: '/*' }
];

test('路由表包含自动登录接口，兜底路由 /* 排在最后', () => {
    const { app } = createApp({ serverPort: 4950 });
    const actual = app.routes.map(route => ({ method: route.method, path: route.path }));
    assert.deepEqual(actual, EXPECTED_ROUTES);
    assert.deepEqual(actual[actual.length - 1], { method: 'GET', path: '/*' });
});

test('回环 API 写操作拒绝跨站和非 JSON 请求，兼容同源、白名单和 CLI', async t => {
    const { repo } = await reportFixture(t);
    const { app, store, taskRunner } = createApp({ serverPort: 14950, extraOrigins: 'http://localhost:14951' });
    await taskRunner.ensureRecovered();
    const select = '/api/repo/select';
    const body = JSON.stringify({ repoPath: repo });
    for (const [method, path] of [
        ['POST', select], ['POST', '/api/repo/dsh-context'], ['POST', '/api/repo/branch-reports'], ['POST', '/api/branches/delete'],
        ['POST', '/api/repo/diff-explain/stream'], ['POST', '/api/repo/spotlight-explain/stream'],
        ['POST', '/api/ai/preload'], ['POST', '/api/ai/preload/status'], ['POST', '/api/report/visual-diff-html'],
        ['POST', '/api/tasks'], ['PUT', '/api/config'], ['PATCH', '/api/tasks'], ['DELETE', '/api/repo/chronicle']
    ]) {
        const res = await app.request(path, {
            method, headers: { origin: 'https://evil.example', 'content-type': 'text/plain' }, body: '{}'
        });
        assert.equal(res.status, 403, `${method} ${path}`);
        assert.deepEqual(await res.json(), { error: '拒绝跨站来源的写操作请求' });
    }
    assert.equal((await store.read()).activeRepoPath, null);

    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'application/jsonp', '']) {
        const res = await app.request(select, { method: 'POST', headers: { 'content-type': contentType }, body });
        assert.equal(res.status, 415);
        assert.deepEqual(await res.json(), { error: '写操作请求必须使用 application/json 格式' });
    }
    const missingType = await app.request(select, { method: 'POST', body: Buffer.from(body) });
    assert.equal(missingType.status, 415);
    for (const origin of ['http://127.0.0.1:14952', 'http://localhost:14952', 'https://localhost:14950', 'null', '']) {
        assert.equal((await app.request(select, {
            method: 'POST', headers: { origin, 'content-type': 'application/json' }, body
        })).status, 403);
    }
    for (const site of ['cross-site', 'same-site']) {
        assert.equal((await app.request(select, {
            method: 'POST', headers: { 'sec-fetch-site': site, 'content-type': 'application/json' }, body
        })).status, 403);
    }
    for (const headers of [
        {}, { origin: 'http://127.0.0.1:14950', 'sec-fetch-site': 'same-origin' },
        { origin: 'http://localhost:14950', 'sec-fetch-site': 'same-origin' },
        { origin: 'http://localhost:14951', 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' }
    ]) {
        const res = await app.request(select, {
            method: 'POST', headers: { ...headers, 'content-type': 'Application/JSON; charset=utf-8' } as HeadersInit, body
        });
        assert.equal(res.status, 200, await res.text());
    }
    const clean = '/api/worktrees/clean';
    assert.equal((await app.request(clean, { method: 'POST' })).status, 200);
    assert.equal((await app.request(clean, {
        method: 'POST', headers: { 'content-length': '0', 'content-type': 'text/plain' }
    })).status, 200);
    assert.equal((await app.request(clean, {
        method: 'POST', headers: { origin: 'http://127.0.0.1:14950', 'content-length': '0', 'content-type': 'text/plain' }
    })).status, 415);
    const autoLogin = await app.request('/api/repo/session/auto-login', {
        method: 'POST', body: new Uint8Array()
    });
    assert.deepEqual([autoLogin.status, await autoLogin.json()], [400, { error: '请先配置测试账号的自动登录接口' }]);
});

test('视觉差异 HTML 路由校验参数与跨站请求，导出并保存无图报告', async t => {
    const { repo, home } = await visualReportFixture(t, 'server/report-route-fixture.ts');
    const { app, store, taskRunner, pool } = createApp({ serverPort: 14950 });
    await taskRunner.ensureRecovered();
    await store.select(repo);
    const body = { baseRef: 'HEAD', targetRef: '__working__' };
    const post = (overrides: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
        app.request('/api/report/visual-diff-html', {
            method: 'POST', headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify({ ...body, ...overrides })
        });

    assert.equal((await post({}, { origin: 'https://evil.example' })).status, 403);
    for (const invalid of [
        { baseRef: '' }, { targetRef: '--bad-option' }, { unknown: 'x' }, { saveArtifact: 'true' },
        { route: '//other.example' }, { viewport: { width: 1280.5, height: 800 } },
        { domViewport: { width: 800, height: 600, scrollHeight: -1 } }, { annotationCacheKey: '../bad' },
        { spots: [{ spotId: 0, kind: 'added', label: '新增' }] },
        { spots: [{ spotId: 1, kind: 'added', label: '新增', elementB: { tag: 'button', text: '入口', idx: 1 } }] },
        { spots: [{ spotId: 1, kind: 'added', label: '新增', elementB: { tag: 'button', text: '入口', w: -20 } }] }
    ]) {
        const res = await post(invalid);
        assert.equal(res.status, 400, JSON.stringify(invalid));
        assert.match((await res.json() as { error: string }).error, /无效|未定义/);
    }
    assert.equal((await post({ annotationCacheKey: '0'.repeat(16) })).status, 404);
    const res = await post({ saveArtifact: true });
    assert.equal(res.status, 200);
    const report = await res.json() as VisualDiffReportResponse;
    assert.match(report.html, /^<!doctype html>/);
    assert.match(report.html, /未附带页面截图/);
    assert.match(report.html, /server\/report-route-fixture.ts/);
    assert.equal(report.meta.changedFilesCount, 1);
    assert.equal(report.meta.hasScreenshots, false);
    assert.equal(pool.instances.size, 0);
    assert.equal(report.savedPath, path.join(home, 'projects', repoHash(repo), 'visual-reports', report.filename));
    assert.equal(await readFile(report.savedPath!, 'utf8'), report.html);
    assert.equal(report.byteLength, Buffer.byteLength(report.html));
});

test('选择非 Git 路径返回中文错误并保留当前项目', async t => {
    const { dir, repo } = await reportFixture(t);
    const { app, store, taskRunner } = createApp({ serverPort: 14950 });
    await taskRunner.ensureRecovered();
    await store.select(repo);
    for (const repoPath of [dir, path.join(dir, '不存在')]) {
        const res = await app.request('/api/repo/select', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ repoPath })
        });
        assert.deepEqual([res.status, await res.json()], [400, { error: '指定路径不是有效的 Git 仓库' }]);
    }
    assert.equal((await store.read()).activeRepoPath, repo);
});

test('Doctor 和仓库选择随首次 Git 提交从提示转为可用', async t => {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'branch-lens-empty-repo-')));
    t.after(() => rm(dir, { recursive: true, force: true }));
    testEnv(t, 'BRANCH_LENS_HOME', path.join(dir, 'home'));
    const repo = path.join(dir, 'repo');
    await mkdir(repo);
    await git(repo, 'init', '-qb', 'main');
    const { app, taskRunner } = createApp({ serverPort: 14950, cwd: repo });
    await taskRunner.ensureRecovered();
    const doctor = async () => {
        const response = await app.request('/api/doctor');
        assert.equal(response.status, 200);
        return await response.json() as DoctorResponse;
    };
    const select = () => app.request('/api/repo/select', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ repoPath: repo })
    });

    const empty = await doctor();
    assert.equal(empty.cwdIsGitRepo, true);
    assert.equal(empty.cwdHasGitCommits, false);
    assert.equal(empty.checks.find(check => check.id === 'repo')?.status, 'warn');
    const rejected = await select();
    assert.equal(rejected.status, 400);
    const { error } = await rejected.json() as { error: string };
    assert.match(error, /刚初始化.*首次提交.*读不到分支.*git add \. && git commit -m "init"/);
    assert.doesNotMatch(error, /请通过 DSH 工作区打开/);

    await writeFile(path.join(repo, 'README.md'), '# 测试仓库\n');
    await git(repo, 'add', '.');
    await git(repo, '-c', 'user.name=冒烟测试', '-c', 'user.email=smoke@example.com', 'commit', '-qm', 'init', '--no-gpg-sign');
    const initialized = await doctor();
    assert.equal(initialized.cwdHasGitCommits, true);
    assert.equal(initialized.checks.find(check => check.id === 'repo')?.status, 'ok');
    const selected = await select();
    assert.equal(selected.status, 200);
    const tree = await selected.json() as RepoTreeResponse;
    assert.equal(tree.repoPath, repo);
    assert.equal(tree.currentBranch, 'main');
});

test('配置接口完整遮蔽不超过八个字符的 API Key', async t => {
    await reportFixture(t);
    testEnv(t, 'OPENAI_API_KEY', '');
    const { app, store, taskRunner } = createApp({ serverPort: 14950 });
    await taskRunner.ensureRecovered();
    for (const [apiKey, masked] of [
        ['', ''], ['a', '****'], ['abcde', '****'], ['abcdefgh', '****'], ['abcdefghi', 'abc****fghi']
    ]) {
        await store.update({ ai: { provider: 'openai', apiKey } });
        const config = await (await app.request('/api/config')).json() as AppConfigResponse;
        assert.equal(config.ai.hasApiKey, !!apiKey);
        assert.equal(config.ai.apiKeyMasked, masked);
    }
});

test('HTML 与 SPA 回退响应只允许明确配置的本机来源嵌入', async t => {
    const { dir } = await reportFixture(t);
    testEnv(t, 'BRANCH_LENS_EXTRA_ORIGINS', '');
    const webRootDir = path.join(dir, 'web');
    await mkdir(webRootDir);
    await writeFile(path.join(webRootDir, 'index.html'), '<!doctype html>');
    await writeFile(path.join(webRootDir, 'app.js'), 'export {};');

    const options = { serverPort: 4950, webRootDir };
    const header = 'content-security-policy';
    const defaultPolicy = "frame-ancestors 'self' http://127.0.0.1:4950 http://localhost:4950";
    const { app, taskRunner } = createApp(options);
    await taskRunner.ensureRecovered();
    assert.equal((await app.request('/')).headers.get(header), defaultPolicy);
    assert.equal((await app.request('/app.js')).headers.get(header), null);

    const extra = createApp({
        ...options, devMode: true, extraOrigins: ['http://127.0.0.1:3080', 'http://127.0.0.1:3080']
    });
    await extra.taskRunner.ensureRecovered();
    const policy = defaultPolicy + ' http://127.0.0.1:5179 http://localhost:5179 http://127.0.0.1:3080';
    assert.equal((await extra.app.request('/index.html')).headers.get(header), policy);
    assert.equal((await extra.app.request('/panel')).headers.get(header), policy);
    for (const origin of ['https://example.com', 'http://localhost:3080; *', 'http://127.0.0.1:65536']) {
        assert.throws(() => createApp({ ...options, extraOrigins: [origin] }), /BRANCH_LENS_EXTRA_ORIGINS.*非法/);
    }
});

test('DSH 来源登记仅接受单个本机 HTTP 来源，并立即更新写保护与 HTML 嵌入策略', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-dsh-origin-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    testEnv(t, 'BRANCH_LENS_HOME', path.join(root, 'home'));
    await writeFile(path.join(root, 'index.html'), '<!doctype html>');
    const { app, pool, taskRunner } = createApp({ serverPort: 4950, webRootDir: root, extraOrigins: '' });
    await taskRunner.ensureRecovered();
    const origin = 'http://127.0.0.1:57560';
    const alias = 'http://localhost:57560';
    const csp = 'content-security-policy';
    const initialPolicy = (await app.request('/')).headers.get(csp);
    assert.equal(initialPolicy, "frame-ancestors 'self' http://127.0.0.1:4950 http://localhost:4950");
    const endpoint = '/api/dsh/register-origin';
    const register = (value: unknown, headers?: Record<string, string>) => app.request(endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ origin: value })
    });
    const write = (origin: string, site = 'same-site') => app.request('/api/config', {
        method: 'PUT', headers: { 'content-type': 'application/json', origin, 'sec-fetch-site': site }, body: '{}'
    });

    assert.equal((await write(origin)).status, 403);
    for (const invalid of [undefined, null, 4950, [origin], '', ` ${origin}`, `${origin}\n`, `${origin}/`, `${origin}?a=1`,
        `${origin}#a`, `${origin},${alias}`, `,${origin}`, `${origin},`, 'http://example.com:57560',
        'https://127.0.0.1:57560', 'http://[::1]:57560', 'http://localhost', 'http://localhost:0',
        'http://localhost:65536', 'http://localhost:057560']) {
        assert.equal((await register(invalid)).status, 400, JSON.stringify(invalid));
    }
    assert.equal((await register(origin, { origin: 'http://example.com:57560' })).status, 403);
    assert.equal((await register(origin, { origin })).status, 403);
    assert.equal((await register(origin, { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await register(origin, {
        origin: 'http://localhost:4950', 'sec-fetch-site': 'cross-site'
    })).status, 403);
    assert.equal((await register(origin, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await app.request(endpoint, { method: 'POST' })).status, 415);
    assert.equal((await app.request('/')).headers.get(csp), initialPolicy);

    for (const value of [origin, alias]) {
        for (const added of [true, false]) {
            const response = await register(value);
            assert.equal(response.status, 200);
            assert.deepEqual(await response.json(), { ok: true, origin: value, added });
        }
    }
    assert.deepEqual(pool.getAllowedParentOrigins().slice(-2), [origin, alias]);
    assert.equal((await write(origin)).status, 200);
    assert.equal((await write(alias, 'cross-site')).status, 200);
    assert.equal((await app.request('/')).headers.get(csp), `${initialPolicy} ${origin} ${alias}`);
    assert.equal((await register('http://localhost:80')).status, 200);
    assert.equal((await write('http://localhost')).status, 200);
});

test('项目历程 HTTP 支持提交、缓存刷新、删除及事件广播', async t => {
    const f = await reportFixture(t);
    const { app, store, bus, taskRunner } = createApp({ serverPort: 4950 });
    await taskRunner.ensureRecovered();
    await store.select(f.repo);
    await store.update({ ai: { provider: 'none' } });
    const events: BusEvent[] = [];
    t.after(bus.subscribe(event => events.push(event)));
    const route = '/api/repo/chronicle';
    const get = async (refresh = false) => {
        const response = await app.request(route + (refresh ? '?refresh=1' : ''));
        assert.equal(response.status, 200);
        return response.json() as Promise<ProjectChronicle>;
    };
    const post = (payload: string) => app.request(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload });
    assert.equal((await post('[]')).status, 400);
    assert.equal((await post('{}')).status, 400);
    const before = await get();
    assert.equal(before.primaryOrigin, 'git-static');
    const inserted = await post(JSON.stringify({ overview: '通过 HTTP 上报', entries: [{ sha: f.base, summary: '首版交付' }] }));
    assert.equal(inserted.status, 201);
    const { chronicle } = await inserted.json() as { chronicle: StoredAgentChronicle };
    assert.deepEqual([chronicle.source, chronicle.headSha], ['http', f.base]);
    const after = await get();
    assert.deepEqual([after.cached, after.primaryOrigin, after.overview], [false, 'agent-chronicle', '通过 HTTP 上报']);
    assert.notEqual(after.fingerprint, before.fingerprint);
    assert.equal((await get()).cached, true);
    assert.equal((await get(true)).cached, false);
    const removed = await app.request(route, { method: 'DELETE' });
    assert.deepEqual(await removed.json(), { ok: true, deleted: true });
    assert.equal((await get()).primaryOrigin, 'git-static');
    assert.deepEqual(events.map(e => e.type), ['chronicle:update', 'chronicle:update']);
    assert.ok(events.every(e => (e.data as { repoHash: string }).repoHash === chronicle.repoHash));
});

test('分支说明 HTTP 增删查、配置迁移、树节点鲜度和本机 Codex 连通检查', async t => {
    const f = await reportFixture(t);
    testEnv(t, 'BRANCH_LENS_CODEX_BIN', path.resolve('test/fixtures/fake-codex.mjs'));
    const { app, store, taskRunner, bus } = createApp({ serverPort: 4950 });
    await taskRunner.ensureRecovered();
    await store.select(f.repo);
    const events: BusEvent[] = [];
    t.after(bus.subscribe(e => events.push(e)));
    const put = (body: unknown) => app.request('/api/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const route = '/api/repo/branch-reports';
    const post = (body: unknown) => app.request(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const treeNode = async () => ((await (await app.request('/api/repo/tree')).json()) as RepoTreeResponse).branches.find(b => b.ref === 'main')!;
    const analyze = async () => ((await (await app.request('/api/branches/analyze', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refs: ['main'] })
    })).json()) as BranchAnalysis[])[0];
    const byRef = async () => await (await app.request(route + '?ref=main')).json() as BranchChangeReport | null;
    const config = await store.read();
    delete config.ai.explainSourceMode;
    await store.save(config);
    assert.equal((await store.public()).ai.explainSourceMode, 'agent-first');
    const update = await put({ ai: { provider: 'codex-agent', explainSourceMode: 'agent-only', autoAnalyzeNewBranches: true },
        agent: { codexModel: 'test-local' } });
    assert.equal(update.status, 200);
    const { ai } = await update.json() as AppConfigResponse;
    assert.deepEqual([ai.explainSourceMode, ai.provider, ai.hasApiKey], ['agent-only', 'codex-agent', false]);
    assert.equal((await put({ ai: { explainSourceMode: 'unknown' } })).status, 400);
    assert.equal((await put({ ai: { model: '--invalid' } })).status, 400);
    const connection = await app.request('/api/ai/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(connection.status, 200);
    const probe = await connection.json() as { ok: boolean; provider: string; model: string; latencyMs: number };
    assert.deepEqual([probe.ok, probe.provider, probe.model], [true, 'codex-agent', 'test-local']);
    assert.ok(probe.latencyMs >= 0);
    process.env.BRANCH_LENS_CODEX_BIN = path.join(f.dir, 'missing');
    const unavailable = await app.request('/api/ai/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(unavailable.status, 400);
    assert.match((await unavailable.json() as { error: string }).error, /未检测到本地 Codex CLI，请先安装并登录 Codex/);

    assert.equal(await byRef(), null);
    const missing = await app.request(route + '?ref=missing');
    assert.equal(missing.status, 200);
    assert.equal(await missing.json(), null);
    assert.equal((await post({ ref: '../main', headline: '错误' })).status, 400);
    assert.equal((await post({ ref: 'main' })).status, 400);
    assert.equal((await post({ ref: 'main', headline: '错误', plainChanges: [{}] })).status, 400);
    assert.equal((await post({ ref: 'main', headline: '错误', source: 'other' })).status, 400);
    assert.equal((await app.request(route + '?ref=')).status, 400);
    const created = await post({ ref: 'main', agentName: '接口团队', headline: '报告已就绪', overview: '可查询变更说明。' });
    assert.equal(created.status, 201);
    const { report } = await created.json() as { report: BranchChangeReport };
    assert.deepEqual([report.source, report.headSha, report.overview], ['cli', f.base, '可查询变更说明。']);
    const fresh = await byRef();
    assert.equal(fresh?.stale, false);
    assert.deepEqual((await (await app.request(route)).json() as { reports: BranchChangeReport[] }).reports, [fresh]);
    const node = await treeNode();
    assert.equal(node.agentReport?.headline, report.headline);
    assert.equal(node.aiAnalysis?.sourceKind, 'external-agent');
    assert.equal((await analyze()).sourceKind, 'external-agent');
    assert.ok(events.some(e => e.type === 'analysis:update') && events.some(e => e.type === 'repo:update'));

    await put({ ai: { provider: 'none', explainSourceMode: 'builtin' } });
    const builtin = await treeNode();
    assert.equal(builtin.agentReport?.stale, false);
    assert.notEqual(builtin.aiAnalysis?.sourceKind, 'external-agent');
    assert.equal((await analyze()).sourceKind, 'static');
    await put({ ai: { provider: 'codex-agent', explainSourceMode: 'agent-only' } });
    await f.write('src/index.ts', 'export const count = 2;\n');
    const next = await f.commit('未更新说明');
    assert.deepEqual([(await byRef())?.headSha, (await byRef())?.currentHeadSha], [f.base, next]);
    assert.equal((await treeNode()).agentReport?.stale, true);
    const stale = await analyze();
    assert.deepEqual([stale.sourceKind, stale.reportStale, stale.reportSha], ['static', true, f.base]);
    assert.equal((await treeNode()).aiAnalysis?.reportStale, true);
    events.length = 0;
    const deleted = await app.request(route + '?ref=main', { method: 'DELETE' });
    assert.equal(deleted.status, 200);
    const reportEvents = events.filter(e => e.type !== 'chronicle:update');
    assert.deepEqual(reportEvents.map(e => e.type), ['repo:update']);
    const updatedTree = reportEvents[0].data as RepoTreeResponse;
    assert.equal(updatedTree.repoPath, f.repo);
    assert.equal(updatedTree.branches.find(branch => branch.ref === 'main')?.agentReport, null);
    assert.equal(await byRef(), null);
    assert.equal((await treeNode()).agentReport, null);
    assert.equal((await treeNode()).aiAnalysis?.reportSha, undefined);
});


test('自动分析可无密钥启动本地 Codex，仅调度尚无新鲜报告的分支', { timeout: 10_000 }, async t => {
    const f = await reportFixture(t);
    await f.run('branch', 'feature/covered');
    await f.run('branch', 'feature/new');
    testEnv(t, 'BRANCH_LENS_CODEX_BIN', path.resolve('test/fixtures/fake-codex.mjs'));
    testEnv(t, 'FAKE_CODEX_RESULT_JSON', JSON.stringify({ summary: '内置分支解读', highlights: [], tags: [] }));
    const { app, store, taskRunner, bus } = createApp({ serverPort: 4950 });
    await taskRunner.ensureRecovered();
    await store.select(f.repo);
    await store.update({ ai: { provider: 'codex-agent', explainSourceMode: 'agent-first' } });
    for (const ref of ['feature/covered', '__working__']) {
        const res = await app.request('/api/repo/branch-reports', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref, headline: '开发说明' }) });
        assert.equal(res.status, 201);
    }
    const started: string[] = [];
    const completed = new Promise<BranchAnalysis>((resolve, reject) => {
        t.after(bus.subscribe(event => {
            if (event.type !== 'analysis:update') return;
            const { ref, status, analysis, error } = event.data as { ref: string; status: string; analysis: BranchAnalysis; error?: string };
            if (status === 'analyzing') started.push(ref);
            if (status === 'ok' && ref === 'feature/new') resolve(analysis);
            if (status === 'error') reject(new Error(error));
        }));
    });
    await app.request('/api/repo/tree');
    assert.equal((await completed).sourceKind, 'builtin-agent');
    assert.deepEqual(started, ['feature/new']);
});

test('报告存储失败时保留任务的完成状态与实际提交', async t => {
    const f = await reportFixture(t);
    const { app, store, taskRunner } = createApp({
        serverPort: 4950,
        codexAdapter: {
            id: 'codex', detect: async () => ({ installed: true }), cancel: async () => false,
            run: async options => {
                await writeFile(path.join(options.worktreePath, 'result.txt'), '任务已交付');
                return { status: 'succeeded', exitCode: 0, processExitConfirmed: true, structured: { summary: '交付成功' } };
            }
        }
    });
    await taskRunner.ensureRecovered();
    await store.select(f.repo);
    await writeFile(path.join(f.home, 'branch-reports'), '此处无法创建目录');
    const errors = t.mock.method(console, 'error', () => {});
    const res = await app.request('/api/tasks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        kind: 'code-change', sourceRef: 'main', title: '交付文本', instruction: '添加结果文件', mode: 'direct'
    }) });
    const { id } = await res.json() as { id: string };
    await taskRunner.waitForIdle();
    const task = await (await app.request('/api/tasks/' + id)).json() as { status: string; taskBranch: string; taskBranchSha: string; resultSummary: string };
    assert.equal(task.status, 'done');
    assert.equal(task.resultSummary, '交付成功');
    assert.equal(await f.run('rev-parse', task.taskBranch), task.taskBranchSha);
    assert.equal(await f.run('show', task.taskBranch + ':result.txt'), '任务已交付');
    assert.ok(errors.mock.calls.some(call => String(call.arguments[0]).includes('分支说明保存失败')));
});

test('后端路由冒烟测试：在临时仓库与临时 BRANCH_LENS_HOME 下覆盖全部 GET 与安全写接口', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-smoke-'));
    const previousHome = process.env.BRANCH_LENS_HOME;
    const tempHome = path.join(root, 'home');
    process.env.BRANCH_LENS_HOME = tempHome;

    const repoDir = path.join(root, 'demo-repo');
    await mkdir(path.join(repoDir, 'src'), { recursive: true });
    const runGit = (...args: string[]) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' }).trim();

    try {
        runGit('init', '-b', 'main');
        runGit('config', 'user.email', 'smoke@example.com');
        runGit('config', 'user.name', '冒烟测试');
        await writeFile(path.join(repoDir, 'package.json'), JSON.stringify({
            name: 'demo-repo',
            scripts: { dev: 'vite' },
            devDependencies: { vite: '^6.0.0' }
        }, null, 2));
        await writeFile(path.join(repoDir, 'src', 'App.tsx'), 'export function App() { return <div>首页</div>; }\n');
        runGit('add', '.');
        runGit('commit', '-m', '初始化页面');

        runGit('checkout', '-b', 'feature/hero');
        await writeFile(path.join(repoDir, 'src', 'App.tsx'), 'const Hero = () => <div>新版首页</div>; export function App() { return <Route path="/hero/:id" Component={Hero}/>; }\n');
        runGit('add', '.');
        runGit('commit', '-m', '更新首页标题');

        runGit('checkout', 'main');

        const { app, bus, taskRunner } = createApp({
            serverPort: 4950,
            host: 'harness-panel',
            startedAt: '2026-11-28T00:00:00.000Z',
            cwd: repoDir,
            codexAdapter: {
                id: 'codex',
                detect: async () => ({ installed: true }),
                run: async ({ taskId, worktreePath }) => {
                    await writeFile(path.join(worktreePath, 'proposal.txt'), taskId);
                    return { status: 'succeeded', exitCode: 0, processExitConfirmed: true };
                },
                cancel: async () => false
            }
        });
        const events: BusEvent[] = [];
        const unsubscribe = bus.subscribe(event => events.push(event));

        try {
            // 1. 未选仓库时的健康检查、配置与错误提示
            const health0 = await app.request('/api/health');
            assert.equal(health0.status, 200);
            assert.deepEqual(await health0.json(), {
                ok: true,
                name: 'branch-lens',
                version: APP_VERSION,
                pid: process.pid,
                port: 4950,
                startedAt: '2026-11-28T00:00:00.000Z',
                dataHome: process.env.BRANCH_LENS_HOME,
                activeRepoPath: null,
                apiLevel: API_LEVEL,
                host: 'harness-panel'
            });

            const doctor = await app.request('/api/doctor');
            assert.equal(doctor.status, 200);
            const report = await doctor.json() as DoctorResponse;
            assert.equal(report.platform, process.platform);
            assert.equal(report.version, APP_VERSION);
            assert.equal(report.cwd, repoDir);
            assert.equal(report.cwdIsGitRepo, true);
            assert.equal(report.cwdRepoPath, await realpath(repoDir));
            assert.equal(report.activeRepoPath, null);
            assert.deepEqual(report.checks.map(check => check.id), ['node', 'git', 'packageManager', 'chrome', 'codex', 'ai', 'repo']);
            assert.ok(report.checks.every(check => ['ok', 'warn', 'missing'].includes(check.status) && check.detail));

            const config0 = await app.request('/api/config');
            assert.equal(config0.status, 200);
            const config0Data = await config0.json() as AppConfigResponse;
            assert.equal(config0Data.activeRepoPath, null);
            assert.equal(config0Data.host, 'harness-panel');
            assert.equal(config0Data.version, APP_VERSION);
            assert.equal(config0Data.dataHome, process.env.BRANCH_LENS_HOME);
            assert.equal(config0Data.port, 4950);
            assert.ok(Array.isArray(config0Data.recentRepos));
            assert.equal(typeof config0Data.ai.provider, 'string');

            const treeNoRepo = await app.request('/api/repo/tree');
            assert.equal(treeNoRepo.status, 400);
            assert.match((await treeNoRepo.json() as { error: string }).error, /尚未选择仓库/);

            const badSelect = await app.request('/api/repo/select', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ repoPath: '' })
            });
            assert.equal(badSelect.status, 400);
            assert.match((await badSelect.json() as { error: string }).error, /请输入仓库路径/);

            // 2. 选择临时仓库并验证 repo:update 事件
            const selectRes = await app.request('/api/repo/select', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ repoPath: repoDir })
            });
            assert.equal(selectRes.status, 200);
            const selectedTree = await selectRes.json() as {
                repoPath: string;
                repoHash: string;
                baseBranch: string;
                branches: Array<{ ref: string; sha: string }>;
            };
            const realRepo = await realpath(repoDir);
            assert.equal(selectedTree.repoPath, realRepo);
            assert.equal(selectedTree.baseBranch, 'main');
            assert.ok(selectedTree.branches.some(b => b.ref === 'main'));
            assert.ok(selectedTree.branches.some(b => b.ref === 'feature/hero'));
            assert.ok(events.some(e => e.type === 'repo:update'));

            const health1 = await app.request('/api/health');
            assert.equal(health1.status, 200);
            assert.equal((await health1.json() as { activeRepoPath: string }).activeRepoPath, realRepo);

            // 3. PUT /api/config
            const putConfig = await app.request('/api/config', {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    ai: { provider: 'none', autoAnalyzeNewBranches: false },
                    agent: { codexReasoningEffort: 'xhigh' },
                    repoConfig: { defaultRoute: '/', routeParams: { id: 'smoke' }, auth: { mockAuthEnabled: true } }
                })
            });
            assert.equal(putConfig.status, 200);
            const updatedConfig = await putConfig.json() as {
                ai: { provider: string };
                repoConfig: { defaultRoute?: string };
            };
            assert.equal(updatedConfig.ai.provider, 'none');
            assert.equal(updatedConfig.repoConfig.defaultRoute, '/');
            for (const repoConfig of [{ routeParams: ['id'] }, { routeParams: { id: 42 } },
                { auth: { mockUserJson: '{' } }, { auth: { mockAuthEnabled: 'true' } }]) {
                const invalid = await app.request('/api/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ repoConfig }) });
                assert.equal(invalid.status, 400);
            }

            // 4. GET /api/repo/tree（缓存与强制刷新）
            const treeRes = await app.request('/api/repo/tree?refresh=1');
            assert.equal(treeRes.status, 200);
            const treeData = await treeRes.json() as { branches: Array<{ ref: string }> };
            assert.ok(treeData.branches.length >= 2);

            // 5. GET /api/repo/diff
            const diffRes = await app.request('/api/repo/diff?base=main&target=feature/hero');
            assert.equal(diffRes.status, 200);
            const diffData = await diffRes.json() as {
                baseRef: string;
                targetRef: string;
                files: Array<{ path: string }>;
                patch: string;
            };
            assert.equal(diffData.baseRef, 'main');
            assert.equal(diffData.targetRef, 'feature/hero');
            assert.ok(diffData.files.some(f => f.path === 'src/App.tsx'));
            assert.match(diffData.patch, /新版首页/);

            // 6. GET /api/repo/compare-targets
            const targetsRes = await app.request('/api/repo/compare-targets?base=main&target=feature/hero');
            assert.equal(targetsRes.status, 200);
            const targetsData = await targetsRes.json() as CompareTargetsResponse;
            assert.equal(targetsData.baseRef, 'main');
            assert.equal(targetsData.targetRef, 'feature/hero');
            assert.equal(targetsData.recommendedRoute, '/hero/smoke');
            assert.equal(targetsData.allRoutes?.[0].route, '/hero/:id');
            assert.equal(targetsData.targets[0].dependencyDepth, 0);
            assert.equal(targetsData.mockAuthEnabled, true);
            assert.equal(targetsData.hasSavedSession, false);
            assert.deepEqual(targetsData.changeSummary, {
                totalFiles: 1, frontendFiles: 1, visualFrontendFiles: 1, backendFiles: 0, configOrTestFiles: 0, mode: 'visual'
            });

            const workingSummary = async () => {
                const res = await app.request('/api/repo/compare-targets?base=main&target=__working__');
                assert.equal(res.status, 200);
                return (await res.json() as CompareTargetsResponse).changeSummary;
            };
            assert.equal((await workingSummary())?.totalFiles, 0);
            await mkdir(path.join(repoDir, 'server'));
            await writeFile(path.join(repoDir, 'server/users.ts'), 'export function users() { return []; }\n');
            assert.deepEqual(await workingSummary(), {
                totalFiles: 1, frontendFiles: 0, visualFrontendFiles: 0, backendFiles: 1, configOrTestFiles: 0, mode: 'code'
            });
            await writeFile(path.join(repoDir, 'src/ui.ts'), 'export const label = "用户";\n');
            await writeFile(path.join(repoDir, 'src/ui.test.ts'), 'export {};\n');
            await writeFile(path.join(repoDir, 'README.md'), '使用说明\n');
            assert.deepEqual(await workingSummary(), {
                totalFiles: 4, frontendFiles: 1, visualFrontendFiles: 1, backendFiles: 1, configOrTestFiles: 2, mode: 'mixed'
            });
            const sameTip = await app.request('/api/repo/compare-targets?base=feature/hero&target=feature/hero');
            assert.deepEqual((await sameTip.json() as CompareTargetsResponse).changeSummary, targetsData.changeSummary);

            const explain = (body: unknown) => app.request('/api/repo/diff-explain', {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
            });
            const explained = await explain({ baseRef: 'main', targetRef: '__working__', forceRefresh: false });
            assert.equal(explained.status, 200);
            const explanation = await explained.json() as DiffExplanationResult;
            assert.equal(explanation.aiPowered, false);
            assert.equal(explanation.files.length, 4);
            assert.ok(explanation.plainSummary);
            assert.ok(explanation.plainSummary.headline.trim() && explanation.plainSummary.highlights.length > 0);
            assert.match(explanation.files.find(f => f.path === 'server/users.ts')!.afterLogic, /users/);
            const committed = await explain({ baseRef: 'main', targetRef: 'feature/hero' });
            assert.equal(committed.status, 200);
            const commitDiff = await committed.json() as DiffExplanationResult;
            assert.equal(commitDiff.targetSha, runGit('rev-parse', 'feature/hero'));
            assert.deepEqual(commitDiff.files.map(f => f.path), ['src/App.tsx']);
            for (const [body, message] of [
                [[], /JSON 对象/], [{ baseRef: '', targetRef: 'main' }, /非空字符串/],
                [{ baseRef: 'main', targetRef: 2 }, /非空字符串/], [{ baseRef: 'main~1', targetRef: '__working__' }, /无效的 Git 引用/],
                [{ baseRef: 'main', targetRef: '--help' }, /无效的 Git 引用/], [{ baseRef: 'main', targetRef: 'missing' }, /引用不存在/],
                [{ baseRef: 'main', targetRef: '__working__', forceRefresh: 'false' }, /必须为布尔值/]
            ] as const) {
                const invalid = await explain(body);
                assert.equal(invalid.status, 400);
                assert.match((await invalid.json() as { error: string }).error, message);
            }

            // 7. GET / POST / DELETE /api/repo/session
            const session0 = await app.request('/api/repo/session');
            assert.equal(session0.status, 200);
            assert.equal((await session0.json() as { hasSession: boolean }).hasSession, false);

            const sessionPost = await app.request('/api/repo/session', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    localStorage: { token: 'demo-token' },
                    sessionStorage: { tab: 'home' }
                })
            });
            assert.equal(sessionPost.status, 200);
            const sessionSaved = await sessionPost.json() as {
                hasSession: boolean;
                session: { localStorage: Record<string, string> };
            };
            assert.equal(sessionSaved.hasSession, true);
            assert.equal(sessionSaved.session.localStorage.token, 'demo-token');

            const sessionDelete = await app.request('/api/repo/session', { method: 'DELETE' });
            assert.equal(sessionDelete.status, 200);
            assert.deepEqual(await sessionDelete.json(), { hasSession: false });

            // 8. GET /api/instances、POST /api/instances/start（校验）、POST /api/instances/stop、POST /api/worktrees/clean
            const instancesRes = await app.request('/api/instances');
            assert.equal(instancesRes.status, 200);
            assert.deepEqual(await instancesRes.json(), {});

            const badStart = await app.request('/api/instances/start', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({})
            });
            assert.equal(badStart.status, 400);
            assert.match((await badStart.json() as { error: string }).error, /请输入分支/);

            const badStop = await app.request('/api/instances/stop', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ all: 'false' })
            });
            assert.equal(badStop.status, 400);

            const stopRes = await app.request('/api/instances/stop', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ all: true })
            });
            assert.equal(stopRes.status, 200);
            assert.deepEqual(await stopRes.json(), { stopped: [] });

            const cleanRes = await app.request('/api/worktrees/clean', { method: 'POST' });
            assert.equal(cleanRes.status, 200);
            assert.deepEqual(await cleanRes.json(), { cleaned: 0 });

            const post = (url: string, body: unknown) => app.request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
            for (const [body, message] of [
                [[], /JSON 对象/], [{}, /baseRef/], [{ baseRef: 'main', targetRef: '__working__', routes: ['bad'] }, /路由/]
            ] as const) {
                const invalid = await post('/api/annotate/matrix', body);
                assert.equal(invalid.status, 400);
                assert.match((await invalid.json() as { error: string }).error, message);
            }

            const eventStart = events.length;
            const viewport = { id: 'mobile', label: '手机', width: 375, height: 812 };
            const matrix = await post('/api/annotate/matrix', { baseRef: 'main', targetRef: 'missing', viewports: [viewport] });
            assert.equal(matrix.status, 200);
            const { cells } = await matrix.json() as ResponsiveMatrixResult;
            assert.equal(cells.length, 1);
            assert.equal(cells[0].status, 'error');
            assert.match(cells[0].error!, /引用不存在/);
            assert.deepEqual(events.slice(eventStart).filter(e => e.type === 'ai:progress').map(e => e.data),
                [{ message: '响应式矩阵 1/1：/ · 手机' }]);

            // 9. POST /api/ai/test（未配置密钥时返回中文报错）
            const aiTestRes = await app.request('/api/ai/test', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ provider: 'none' })
            });
            assert.equal(aiTestRes.status, 400);
            assert.match((await aiTestRes.json() as { error: string }).error, /未配置 AI 密钥/);

            // 10. POST /api/branches/analyze（provider=none 走本地回退分析，不发外网请求）
            const analyzeRes = await app.request('/api/branches/analyze', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ refs: ['feature/hero'] })
            });
            assert.equal(analyzeRes.status, 200);
            const analyses = await analyzeRes.json() as Array<{ ref: string; summary: string; aiPowered: boolean }>;
            assert.equal(analyses.length, 1);
            assert.equal(analyses[0].ref, 'feature/hero');
            assert.equal(analyses[0].aiPowered, false);
            assert.ok(analyses[0].summary.length > 0);
            assert.ok(events.some(e => e.type === 'analysis:update'));

            // 11. GET /api/assets/:kind/:hash/:folder/:filename（有效与非法路径）
            const hash = createHash('sha1').update(realRepo).digest('hex').slice(0, 12);
            const assetDir = path.join(tempHome, 'snapshots', hash, 'smoke_folder');
            await mkdir(assetDir, { recursive: true });
            await writeFile(path.join(assetDir, 'thumbnail.png'), Buffer.from('fake-png'));

            const assetOk = await app.request(`/api/assets/snapshots/${hash}/smoke_folder/thumbnail.png`);
            assert.equal(assetOk.status, 200);
            assert.equal(assetOk.headers.get('content-type'), 'image/png');

            const assetInvalid = await app.request(`/api/assets/other/${hash}/smoke_folder/thumbnail.png`);
            assert.equal(assetInvalid.status, 404);

            // 12. 未知 /api/* 路径应由兜底路由返回 404
            const apiNotFound = await app.request('/api/unknown-route');
            assert.equal(apiNotFound.status, 404);

            // 13. GET /api/events 冒烟并验证断开清理
            const sseRes = await app.request('/api/events');
            assert.equal(sseRes.status, 200);
            assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
            const reader = sseRes.body!.getReader();
            const firstChunk = await reader.read();
            assert.equal(firstChunk.done, false);
            await reader.cancel();

            const agentStatus = await app.request('/api/agent/status');
            assert.equal(agentStatus.status, 200);
            assert.equal((await agentStatus.json() as AgentStatusResponse).codex.reasoningEffort, 'xhigh');

            const raceBody = { kind: 'code-change', sourceRef: 'feature/hero', instruction: '调整首页', count: 2 };
            const badRace = await post('/api/tasks/race', { ...raceBody, count: 1 });
            assert.equal(badRace.status, 400);
            assert.match((await badRace.json() as { error: string }).error, /赛马候选数量/);

            const race = await post('/api/tasks/race', raceBody);
            assert.equal(race.status, 201);
            const { raceId, tasks } = await race.json() as CreateRaceResponse;
            assert.match(raceId, /^[a-f0-9]{8}$/);
            assert.deepEqual(tasks.map(task => [task.raceId, task.raceIndex, task.raceLabel]), [
                [raceId, 0, '方案 A'], [raceId, 1, '方案 B']
            ]);
            const acceptUrl = `/api/tasks/${tasks[0].id}/accept`;
            const badAccept = await post(acceptUrl, { rejectOtherAttempts: 'false' });
            assert.equal(badAccept.status, 400);
            assert.match((await badAccept.json() as { error: string }).error, /rejectOtherAttempts.*布尔/);
            await taskRunner.waitForIdle();
            const accepted = await post(acceptUrl, { rejectOtherAttempts: true });
            assert.equal(accepted.status, 200);
            const result = await accepted.json() as AcceptTaskResult;
            assert.equal(result.task.status, 'accepted');
            assert.deepEqual(result.rejectedSiblingIds, [tasks[1].id]);

            assert.equal(result.deletedBranch, tasks[0].taskBranch);
            assert.equal(runGit('branch', '--list', tasks[0].taskBranch), '');
            const draftResponse = await post('/api/pr-draft', { taskId: tasks[0].id });
            assert.equal(draftResponse.status, 200);
            const draft = await draftResponse.json() as PrDraftResult;
            assert.equal(draft.taskId, tasks[0].id);
            assert.equal(draft.targetRef, tasks[0].taskBranch);
            assert.deepEqual(draft.changedFiles, result.task.changedFiles);
            assert.match(draft.verificationSummary!, /已跳过视觉验收/);
            assert.ok(draft.markdown.includes('- [ ] 视觉验收通过'));
            for (const content of [`# ${result.task.title}`, '## 变更摘要', '## 视觉验收与对比', '## 改动文件清单（1 个文件）', 'proposal.txt', '## 自检清单']) {
                assert.ok(draft.markdown.includes(content), content);
            }
            assert.equal((await post('/api/pr-draft', {})).status, 400);
            assert.equal((await app.request('/api/pr-draft', { method: 'POST' })).status, 400);
        }
        finally {
            await taskRunner.waitForIdle();
            unsubscribe();
        }
        assert.equal(bus.subscriberCount, 0);
    }
    finally {
        if (previousHome === undefined)
            delete process.env.BRANCH_LENS_HOME;
        else
            process.env.BRANCH_LENS_HOME = previousHome;
        await rm(root, { recursive: true, force: true });
    }
});

test('静态资源兜底路由：支持 SPA 入口、静态资源 Content-Type、未知 /api/* 404 及默认构建目录解析', async () => {
    // 1. 注入临时静态目录（不依赖 dist/ 是否存在）
    const tempWeb = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-static-'));
    try {
        await mkdir(path.join(tempWeb, 'assets'), { recursive: true });
        await writeFile(path.join(tempWeb, 'index.html'), '<!doctype html><html><body>枝镜测试页</body></html>');
        await writeFile(path.join(tempWeb, 'assets', 'main.js'), 'console.log("ok");');
        await writeFile(path.join(tempWeb, 'assets', 'app.css'), 'body { color: #111; }');

        const { app } = createApp({ serverPort: 4950, webRootDir: tempWeb });

        const rootRes = await app.request('/');
        assert.equal(rootRes.status, 200);
        assert.match(rootRes.headers.get('content-type') || '', /^text\/html/);
        assert.match(await rootRes.text(), /枝镜测试页/);

        const jsRes = await app.request('/assets/main.js');
        assert.equal(jsRes.status, 200);
        assert.equal(jsRes.headers.get('content-type'), 'text/javascript');
        assert.equal(await jsRes.text(), 'console.log("ok");');

        const cssRes = await app.request('/assets/app.css');
        assert.equal(cssRes.status, 200);
        assert.equal(cssRes.headers.get('content-type'), 'text/css');
        assert.equal(await cssRes.text(), 'body { color: #111; }');

        // SPA 前端路由回退到 index.html
        const spaRes = await app.request('/compare/view');
        assert.equal(spaRes.status, 200);
        assert.match(spaRes.headers.get('content-type') || '', /^text\/html/);

        // 未知 /api/* 必须继续返回 404
        const apiMissing = await app.request('/api/does-not-exist');
        assert.equal(apiMissing.status, 404);
    }
    finally {
        await rm(tempWeb, { recursive: true, force: true });
    }

    // 2. 若当前仓库存在构建产物 dist/web，同时验证默认 webRoot() 相对路径解析
    const distWebDir = path.resolve(process.cwd(), 'dist', 'web');
    const hasDistWeb = await access(path.join(distWebDir, 'index.html')).then(() => true, () => false);
    if (hasDistWeb) {
        const { app } = createApp({ serverPort: 4950 });
        const rootRes = await app.request('/');
        assert.equal(rootRes.status, 200);
        assert.match(rootRes.headers.get('content-type') || '', /^text\/html/);

        const assetsDir = path.join(distWebDir, 'assets');
        const assetFiles = await readdir(assetsDir).catch(() => [] as string[]);
        const jsFile = assetFiles.find(name => name.endsWith('.js'));
        const cssFile = assetFiles.find(name => name.endsWith('.css'));
        if (jsFile) {
            const res = await app.request(`/assets/${jsFile}`);
            assert.equal(res.status, 200);
            assert.equal(res.headers.get('content-type'), 'text/javascript');
        }
        if (cssFile) {
            const res = await app.request(`/assets/${cssFile}`);
            assert.equal(res.status, 200);
            assert.equal(res.headers.get('content-type'), 'text/css');
        }

        const apiMissing = await app.request('/api/unknown-after-dist');
        assert.equal(apiMissing.status, 404);
    }
});

test('REQ-042 配置读写、预加载跳过和取消、严格校验及只读状态', async t => {
    const { repo } = await reportFixture(t);
    testEnv(t, 'OPENAI_API_KEY', undefined);
    const { app, store } = createApp({ serverPort: 4950 });
    const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('当前操作不应访问供应商'));
    const write = (path: string, body: unknown, method = 'POST') =>
        app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const update = (ai: unknown) => write('/api/config', { ai }, 'PUT');
    const config = async () => (await (await app.request('/api/config')).json() as AppConfigResponse).ai;
    const { ai } = await store.read();
    assert.equal(ai.autoPreloadAi, true);
    assert.equal((await config()).autoPreloadAi, true);
    const invalid = await update({ autoPreloadAi: 'false' });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: '后台静默预加载开关必须为布尔值' });
    assert.equal((await update({ provider: 'openai', autoPreloadAi: false })).status, 200);
    assert.equal((await config()).autoPreloadAi, false);
    assert.equal((await store.read()).ai.autoPreloadAi, false);

    const refs = { baseRef: 'main', targetRef: 'main' };
    const spot = { spotId: 1, kind: 'style', label: '按钮' };
    const preload = (body: unknown) => write('/api/ai/preload', body);
    for (const body of [{ kind: 'diff-explain', ...refs }, { kind: 'spotlight-batch', ...refs, spots: [spot] }]) {
        assert.deepEqual(await (await preload(body)).json(), { ok: true, status: 'skipped', reason: 'disabled' });
    }

    await store.select(repo);
    assert.equal((await update({ autoPreloadAi: true })).status, 200);
    assert.equal((await config()).autoPreloadAi, true);
    for (const body of [{ kind: 'diff-explain', ...refs }, { kind: 'spotlight-batch', ...refs, spots: [spot] }]) {
        assert.deepEqual(await (await preload(body)).json(), { ok: true, status: 'skipped', reason: 'ai-not-configured' });
    }
    assert.deepEqual(await (await preload({ kind: 'cancel', scopeKey: 'fixture' })).json(), { ok: true, status: 'cancelled', cancelled: 0 });
    for (const body of [
        { kind: 'diff-explain', ...refs, forceRefresh: true }, { kind: 'cancel', scopeKey: '' }, { kind: 'cancel', includeForeground: 'true' },
        { kind: 'spotlight-batch', ...refs, spots: [spot, spot] }, { kind: 'spotlight-batch', ...refs, spots: [{ ...spot, sideClicked: 'a' }] },
        { kind: 'spotlight-batch', ...refs, spots: [spot], priority: 'urgent' },
        { kind: 'diff-explain', baseRef: 'main' }, { kind: 'diff-explain', ...refs, baseRef: '-x' }
    ]) assert.equal((await preload(body)).status, 400);

    const status = await write('/api/ai/preload/status', { ...refs, spots: [spot] });
    assert.equal(status.status, 200);
    assert.deepEqual(await status.json(), {
        diffExplain: 'idle', spotlight: {
            total: 1, cached: 0, inFlight: false, totalCount: 1, readyCount: 0, phase: 'idle', readySpotIds: [], aiConfigured: false
        },
        aiConfigured: false, spotlightAiConfigured: false, autoPreloadAi: true
    });
    assert.equal((await write('/api/ai/preload/status', { ...refs, extra: true })).status, 400);
    assert.equal(fetch.mock.callCount(), 0);
});

test('REQ-044 关闭自动预热时可主动启动前台批量，仅显式指定作用域才取消', { timeout: 10000 }, async t => {
    const { repo } = await reportFixture(t);
    const { app, store } = createApp({ serverPort: 4950 });
    await store.select(repo);
    await store.update({ ai: { provider: 'openai', apiKey: 'fixture-key', autoPreloadAi: false } });
    const post = (route: string, body: unknown) =>
        app.request(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const preload = (body: unknown) => post('/api/ai/preload', body);
    const started = deferred<AbortSignal>(), aborted = deferred();
    const fetch = t.mock.method(globalThis, 'fetch', async (_url: string, { signal }: RequestInit) => {
        started.resolve(signal!);
        return new Promise<Response>((_resolve, reject) => {
            signal!.addEventListener('abort', () => {
                aborted.resolve();
                reject(signal!.reason);
            }, { once: true });
        });
    });
    const scope = { baseRef: 'main', targetRef: 'main', spots: [{ spotId: 3, kind: 'style', label: '按钮' }] };
    assert.deepEqual(await (await preload({
        ...scope, kind: 'spotlight-batch', priority: 'foreground', scopeKey: 'foreground-test'
    })).json(), { ok: true, status: 'started', scopeKey: 'foreground-test', totalCount: 1, cachedCount: 0 });
    const signal = await started.promise;
    const status = async () => (await post('/api/ai/preload/status', scope)).json();
    const running = await status();
    assert.equal(running.autoPreloadAi, false);
    assert.deepEqual(running.spotlight, {
        total: 1, cached: 0, inFlight: true, totalCount: 1, readyCount: 0, phase: 'preparing', readySpotIds: [], aiConfigured: true
    });
    for (const body of [{ scopeKey: 'foreground-test' }, { includeForeground: true }, { scopeKey: 'other', includeForeground: true }]) {
        assert.equal((await (await preload({ kind: 'cancel', ...body })).json()).cancelled, 0);
    }
    assert.equal(signal.aborted, false);
    assert.equal((await (await preload({ kind: 'cancel', scopeKey: 'foreground-test', includeForeground: true })).json()).cancelled, 1);
    await aborted.promise;
    assert.equal((await status()).spotlight.phase, 'idle');
    assert.equal(fetch.mock.callCount(), 1);
});

function openAiSse(value: unknown) {
    const data = JSON.stringify({ choices: [{ delta: { content: JSON.stringify(value) } }] });
    return new Response('data: ' + data + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
}

async function readAiSse(response: Response) {
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream\b/);
    return (await response.text()).trim().split('\n\n').map(frame => {
        const [event, data] = frame.split('\n');
        assert.match(event, /^event: (status|delta|done|error)$/);
        assert.match(data, /^data: /);
        return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
    });
}

test('REQ-042 预加载立即返回并共用差异 SSE，批量红框写给单点 SSE', { timeout: 10000 }, async t => {
    const f = await reportFixture(t);
    await f.run('switch', '-qc', 'target');
    await f.write('src/index.ts', 'export const count = 2;\n');
    await f.commit('更新计数');
    const { app, store } = createApp({ serverPort: 4950 });
    await store.select(f.repo);
    await store.update({ ai: { provider: 'openai', apiKey: 'fixture-key', explainSourceMode: 'builtin' } });
    const diffPath = '/api/repo/diff-explain/stream', spotPath = '/api/repo/spotlight-explain/stream';
    const post = (path: string, body: unknown, signal?: AbortSignal) =>
        app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    const refs = { baseRef: 'main', targetRef: 'target' };
    const spot = { spotId: 2, kind: 'changed', label: '计数' };
    const preloadDiff = { kind: 'diff-explain', ...refs, scopeKey: 'diff-fixture' };
    const preloadSpot = { kind: 'spotlight-batch', ...refs, spots: [spot], scopeKey: 'spot-fixture' };
    const status = async () => (await post('/api/ai/preload/status', { ...refs, spots: [spot] })).json();
    const explanation = { overview: '更新计数。', contractChanges: [], risks: [], files: [] };
    const spotAnswer = { title: '计数显示', summary: '更新页面上的计数。', beforeSummary: '原版显示 1。',
        afterSummary: '新版显示 2。', differences: ['计数增加。'], impact: '用户看到新的数值。' };
    const started = deferred(), sendDiff = deferred<Response>();
    const fetch = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        assert.equal(body.stream, true);
        if (body.messages[0].content.includes('逐一解释')) return openAiSse({ items: [{ spotId: spot.spotId, ...spotAnswer }] });
        if (body.messages[0].content.includes('这一处红框')) return openAiSse(spotAnswer);
        started.resolve();
        return sendDiff.promise;
    });

    assert.deepEqual(await (await post('/api/ai/preload', preloadDiff)).json(), { ok: true, status: 'started', scopeKey: 'diff-fixture' });
    await started.promise;
    assert.deepEqual(await (await post('/api/ai/preload', preloadDiff)).json(), { ok: true, status: 'in-flight', scopeKey: 'diff-fixture' });
    assert.equal((await status()).diffExplain, 'in-flight');
    const draft = await (await post('/api/pr-draft', refs)).json() as PrDraftResult;
    assert.deepEqual([draft.aiExplainStatus, draft.aiPending], ['in-flight', true]);
    assert.match(draft.markdown, /src\/index\.ts/);

    const response = await post(diffPath, refs);
    assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream\b/);
    const reader = response.body!.getReader();
    const first = await reader.read();
    assert.match(new TextDecoder().decode(first.value), /^event: status\ndata: {"message":/);
    reader.releaseLock();
    sendDiff.resolve(openAiSse(explanation));
    // 首帧已读，为剩余事件创建新的流供 Response 消费。
    const remaining = response.body!.pipeThrough(new TransformStream());
    const events = await readAiSse(new Response(remaining, { status: response.status, headers: response.headers }));
    assert.deepEqual(events.map(frame => frame.event), ['status', 'delta', 'done']);
    assert.deepEqual(events[1].data, { text: JSON.stringify(explanation) });
    assert.equal(events[2].data.cached, false);
    assert.equal(events[2].data.result.overview, explanation.overview);
    const cachedDiff = await readAiSse(await post(diffPath, refs));
    assert.deepEqual(cachedDiff.map(({ event, data }) => [event, data.cached]), [['done', true]]);
    assert.equal(fetch.mock.callCount(), 1);

    const spotRequest = { ...refs, ...spot, sideClicked: 'b' };
    assert.deepEqual(await (await post('/api/ai/preload', preloadSpot)).json(), {
        ok: true, status: 'started', scopeKey: 'spot-fixture', totalCount: 1, cachedCount: 0
    });
    await explainSpotlightBatch(f.repo, { ...refs, route: '/', spots: [{ ...spot, kind: 'changed' }] }, store);
    const batchSpot = await readAiSse(await post(spotPath, spotRequest));
    assert.equal(batchSpot.at(-1)?.data.result.summary, spotAnswer.summary);
    assert.equal(fetch.mock.callCount(), 2);
    assert.deepEqual(await (await post('/api/ai/preload', preloadSpot)).json(), {
        ok: true, status: 'cached', totalCount: 1, cachedCount: 1
    });
    const cachedSpot = await readAiSse(await post(spotPath, spotRequest));
    assert.deepEqual(cachedSpot.map(({ event, data }) => [event, data.cached]), [['done', true]]);
    const refreshed = await readAiSse(await post(spotPath, { ...spotRequest, refresh: true }));
    assert.deepEqual(refreshed.map(frame => frame.event), ['status', 'status', 'delta', 'done']);
    assert.deepEqual(refreshed[2].data, { text: JSON.stringify(spotAnswer) });
    assert.deepEqual(await status(), {
        diffExplain: 'cached', spotlight: {
            total: 1, cached: 1, inFlight: false, totalCount: 1, readyCount: 1, phase: 'done', readySpotIds: [2], aiConfigured: true
        },
        aiConfigured: true, spotlightAiConfigured: true, autoPreloadAi: true
    });
    assert.equal(fetch.mock.callCount(), 3);
    assert.equal((await post(diffPath, { ...refs, forceRefresh: 'true' })).status, 400);
    assert.equal((await post(spotPath, { ...spotRequest, extra: true })).status, 400);
    assert.deepEqual((await readAiSse(await post(diffPath, { ...refs, targetRef: 'unknown' }))).map(frame => frame.event), ['error']);
});

test('REQ-042 断开 SSE 订阅停止纯前台请求，取消端点按作用域终止预加载', { timeout: 10000 }, async t => {
    const f = await reportFixture(t);
    await f.write('src/index.ts', 'export const count = 2;\n');
    const { app, store } = createApp({ serverPort: 4950 });
    await store.select(f.repo);
    await store.update({ ai: { provider: 'openai', apiKey: 'fixture-key', explainSourceMode: 'builtin' } });
    const aborts = [deferred(), deferred()], starts = [deferred(), deferred()];
    let call = 0;
    const fetch = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        const index = call++;
        const stopped = aborts[index];
        const signal = init.signal!;
        const done = new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => {
            stopped.resolve();
            reject(signal.reason);
        }, { once: true }));
        starts[index].resolve();
        return done;
    });
    const post = (path: string, body: unknown) =>
        app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const refs = { baseRef: 'main', targetRef: '__working__' };
    const response = await post('/api/repo/diff-explain/stream', refs);
    await starts[0].promise;
    await response.body!.cancel();
    await aborts[0].promise;

    const preload = (body: unknown) => post('/api/ai/preload', body);
    const batch = { kind: 'spotlight-batch', ...refs, spots: [{ spotId: 1, kind: 'style', label: '颜色' }], scopeKey: 'fixture' };
    assert.equal((await (await preload(batch)).json()).status, 'started');
    await starts[1].promise;
    assert.equal((await (await preload({ kind: 'cancel', scopeKey: 'other' })).json()).cancelled, 0);
    assert.deepEqual(await (await preload({ kind: 'cancel', scopeKey: 'fixture' })).json(), { ok: true, status: 'cancelled', cancelled: 1 });
    await aborts[1].promise;
    const peek = await (await post('/api/ai/preload/status', { ...refs, spots: batch.spots })).json();
    assert.deepEqual([peek.diffExplain, peek.spotlight], ['idle', {
        total: 1, cached: 0, inFlight: false, totalCount: 1, readyCount: 0, phase: 'idle', readySpotIds: [], aiConfigured: true
    }]);
    assert.equal(fetch.mock.callCount(), 2);
});
