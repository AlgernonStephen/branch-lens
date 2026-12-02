import assert from 'node:assert/strict';
import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createApp } from '../app.js';
import { repoHash } from '../git/tree.js';
import { llmUpstream } from '../test/llmUpstream.js';
import { maskApiKey } from '../store/configStore.js';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import type { AppConfigResponse, RepoConfigUpdate, RepoOverrideConfig, RepoTreeResponse } from '../types.js';

async function fixture(t: TestContext) {
    const f = await reportFixture(t);
    const server = createApp({ serverPort: 14950 });
    await server.taskRunner.ensureRecovered();
    t.after(server.closeChronicleEnrichment);
    await server.store.select(f.repo);
    await server.store.update({ ai: { provider: 'none' } });
    const configFile = path.join(f.home, 'config.json');
    const send = (route: string, value: unknown, method = 'POST') => server.app.request(route, {
        method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value)
    });
    const put = (value: unknown) => send('/api/config', value, 'PUT');
    return { ...f, ...server, configFile, send, put };
}

async function errorMessage(response: Response, status = 400) {
    const { error } = await response.json() as { error: string };
    assert.equal(response.status, status, error);
    assert.match(error, /\p{Script=Han}/u);
    assert.doesNotMatch(error, /TypeError|Cannot read|is not a function|Command failed:|fetch failed/);
    return error;
}

test('BL-QA-01 配置类型错误在落盘前拦截，历史损坏 AI 字段仍可安全读取', async t => {
    const f = await fixture(t);
    const original = await readFile(f.configFile, 'utf8');
    for (const [input, message] of [
        [{ ai: 'abc' }, /AI 配置.*对象/],
        [{ repoConfig: [] }, /仓库配置.*对象/],
        [{ agent: null }, /Agent 配置.*对象/],
        [{ ai: { apiKey: 12345 } }, /apiKey.*字符串/],
        [{ ai: { model: null } }, /model.*字符串/],
        [{ ai: { baseUrl: [] } }, /baseUrl.*字符串/],
        [{ ai: { provider: 7 } }, /AI 服务商/],
        [{ ai: { explainSourceMode: [] } }, /解读来源/],
        [{ ai: { autoAnalyzeNewBranches: 'false' } }, /布尔/],
        [{ agent: { maxConcurrentTasks: '2' } }, /并发上限/],
        [{ agent: { timeoutMinutes: true } }, /超时时间/],
        [{ agent: { maxFollowUps: '5' } }, /追问次数/],
        [{ agent: { verify: { sideEffectRatio: '0.5' } } }, /副作用阈值/],
        [{ repoConfig: { devCommand: 7 } }, /devCommand.*字符串/],
        [{ repoConfig: { defaultRoute: {} } }, /默认路由/],
        [{ repoConfig: { maxConcurrentInstances: '4' } }, /预览并发/],
        [{ repoConfig: { copyFiles: [12] } }, /copyFiles.*数组/],
        [{ repoConfig: { copyFiles: 'README.md' } }, /copyFiles.*数组/],
        [{ repoConfig: { auth: [] } }, /免登录配置/],
        [{ repoConfig: { auth: { autoLogin: 'bad' } } }, /自动登录配置/],
        [{ repoConfig: { routeParams: { room: 5 } } }, /路由参数/],
        [{ ai: { model: '可用' }, repoConfig: { codexSessionId: [] } }, /Codex 对话 ID/]
    ] as const) {
        assert.match(await errorMessage(await f.put(input)), message);
        assert.equal(await readFile(f.configFile, 'utf8'), original);
        assert.equal((await f.app.request('/api/config')).status, 200);
    }
    assert.deepEqual([maskApiKey(12345), maskApiKey(null), maskApiKey('abc'), maskApiKey('abcdefghijkl')],
        ['', '', '****', 'abc****ijkl']);
    testEnv(t, 'OPENAI_API_KEY', undefined);
    await writeFile(f.configFile, JSON.stringify({ ...JSON.parse(original), ai: {
        provider: 'openai', apiKey: 12345, model: [], baseUrl: 123, explainSourceMode: false
    } }));
    const response = await f.app.request('/api/config');
    assert.equal(response.status, 200);
    const { ai } = await response.json() as AppConfigResponse;
    assert.equal(ai.provider, 'openai');
    assert.equal(ai.hasApiKey, false);
    assert.equal(ai.apiKeyMasked, '');
    assert.equal(typeof ai.model, 'string');
    assert.equal(typeof ai.baseUrl, 'string');
    assert.equal(ai.explainSourceMode, 'agent-first');
    assert.equal((await f.put({ ai: { apiKey: 'abc-secret-1234' } })).status, 200);
    assert.equal((await f.store.public()).ai.apiKeyMasked, 'abc****1234');
});

test('BL-QA-02 仓库配置省略时保留，显式清空时从读取和落盘同时删除', async t => {
    const f = await fixture(t);
    const initial: RepoOverrideConfig = {
        devCommand: 'npm run dev', installCommand: 'npm ci', baseBranch: 'main', copyFiles: ['.env.local'],
        auth: { mockAuthEnabled: true, autoLogin: { url: '/login', bodyJson: '{}' } }
    };
    const patch = async (repoConfig: RepoConfigUpdate) => {
        const response = await f.put({ repoConfig });
        assert.equal(response.status, 200, response.status === 200 ? undefined : await response.text());
        const config = await f.app.request('/api/config');
        const { repoConfig: publicValue } = await config.json() as AppConfigResponse;
        const { repoConfigs } = JSON.parse(await readFile(f.configFile, 'utf8'));
        assert.deepEqual(repoConfigs[f.repo], publicValue);
        return publicValue;
    };
    assert.deepEqual(await patch({ ...initial, copyFiles: [' .env.local ', ' '] }), initial);
    assert.deepEqual(await patch({ devCommand: undefined, auth: { presetCookies: { preference: 'dark' } } }),
        { ...initial, auth: { ...initial.auth, presetCookies: { preference: 'dark' } } });
    assert.deepEqual(await patch({
        devCommand: ' ', installCommand: null, baseBranch: '', copyFiles: [],
        auth: { autoLogin: { url: ' ', bodyJson: '{}' } }
    }), { auth: { mockAuthEnabled: true, presetCookies: { preference: 'dark' } } });
    await patch({ copyFiles: ['.env'], auth: { autoLogin: initial.auth!.autoLogin } });
    assert.deepEqual(await patch({ copyFiles: null, auth: { autoLogin: null } }),
        { auth: { mockAuthEnabled: true, presetCookies: { preference: 'dark' } } });
    assert.deepEqual(await patch({ auth: null }), {});
});

test('BL-QA-13 统一拒绝非法 JSON 和字段，合法的会话与空截图批次仍可提交', async t => {
    const f = await fixture(t);
    const session = '/api/repo/session', snapshots = '/api/snapshots/batch', annotate = '/api/annotate', analyze = '/api/branches/analyze';
    const aiTest = '/api/ai/test';
    for (const route of [session, snapshots, annotate, '/api/annotate/matrix', analyze, aiTest, '/api/config']) {
        for (const body of ['null', '[]', '{invalid', '"text"', '123', 'true']) {
            const response = await f.app.request(route, { method: route === '/api/config' ? 'PUT' : 'POST',
                headers: { 'content-type': 'application/json' }, body });
            assert.match(await errorMessage(response), /JSON.*对象/, route);
        }
    }
    const validSession = await f.send(session, { cookies: { theme: 'dark' }, localStorage: {}, sessionStorage: { folder: 'recent' } });
    assert.equal(validSession.status, 200);
    const sessionFile = path.join(f.home, 'sessions', repoHash(f.repo) + '.json');
    const previous = await readFile(sessionFile, 'utf8');
    for (const [route, body, pattern] of [
        [session, { cookies: 'hello' }, /cookies.*键值对象/],
        [session, { localStorage: null }, /localStorage.*键值对象/],
        [session, { sessionStorage: { language: 2 } }, /sessionStorage.*键值对象/],
        [session, { cookies: { added: 'one' }, localStorage: [] }, /localStorage.*键值对象/],
        [snapshots, { refs: 'main' }, /refs.*字符串数组/],
        [snapshots, { refs: [5] }, /refs.*字符串数组/],
        [snapshots, { refs: [], width: '1280' }, /width.*整数/],
        [annotate, { baseRef: 3, targetRef: 'main' }, /基准分支.*目标分支/],
        [annotate, { baseRef: 'main', targetRef: 'main', route: {} }, /route.*字符串/],
        [analyze, { refs: [false] }, /refs.*字符串数组/],
        [analyze, { forceRefresh: 'false' }, /forceRefresh.*布尔/],
        [aiTest, { provider: [] }, /AI 服务商/],
        [aiTest, { model: 1 }, /model.*字符串/]
    ] as const) assert.match(await errorMessage(await f.send(route, body)), pattern);
    assert.equal(await readFile(sessionFile, 'utf8'), previous);
    const emptyBatch = await f.send(snapshots, { refs: [] });
    assert.equal(emptyBatch.status, 200);
    assert.deepEqual(await emptyBatch.json(), []);
    const validAnalysis = await f.send(analyze, { refs: ['main'], forceRefresh: false });
    assert.equal(validAnalysis.status, 200);
    assert.equal((await validAnalysis.json() as { ref: string }[])[0].ref, 'main');
});

test('BL-QA-14 HTTP 普通与 MCP 路由校验报告 SHA 及 Markdown frontmatter', async t => {
    const f = await fixture(t);
    const reports = '/api/repo/branch-reports';
    for (const route of [reports, '/api/mcp/branch-reports']) {
        const post = (body: unknown) => f.app.request(route, {
            method: 'POST', headers: { 'content-type': 'application/json', 'x-branch-lens-token': f.mcpToken },
            body: JSON.stringify(body)
        });
        for (const field of ['headSha', 'baseSha']) {
            const invalid = 'INVALID_SHA_$$$';
            for (const payload of [{ headline: '报告', [field]: invalid }, { markdown: `---\n${field}: "${invalid}"\n---\n# 报告` }]) {
                assert.match(await errorMessage(await post({ ref: 'main', ...payload })), new RegExp(field + '.*十六进制'));
            }
        }
        const created = await post({ ref: 'main', headline: '报告', headSha: f.base.slice(0, 7), baseSha: f.base });
        assert.equal(created.status, 201);
        const { report } = await created.json() as { report: { headSha: string; baseSha: string } };
        assert.deepEqual([report.headSha, report.baseSha], [f.base.slice(0, 7), f.base]);
    }
});

test('BL-QA-15 按字节限制声明长度与分块流，拒绝的请求不写盘', async t => {
    const f = await fixture(t);
    const max = 2 * 1024 * 1024;
    const configBefore = await readFile(f.configFile, 'utf8');
    const reports = '/api/repo/branch-reports';
    for (const [route, method] of [['/api/config', 'PUT'], [reports, 'POST'], ['/api/mcp/branch-reports', 'POST']]) {
        const headers = { 'content-type': 'application/json', 'x-branch-lens-token': f.mcpToken };
        const raw = JSON.stringify({ ref: 'main', headline: '报告', ai: { model: '测'.repeat(Math.ceil((max + 400000) / 3)) } });
        const bytes = Buffer.from(raw);
        assert.ok(raw.length < max && bytes.byteLength > max);
        const declared = await f.app.request(route, { method, headers: { ...headers, 'content-length': String(bytes.byteLength) }, body: bytes });
        assert.match(await errorMessage(declared, 413), /请求体过大.*2097152 字节/);
        let cancelled = false;
        let offset = 0;
        const stream = new ReadableStream({
            pull(controller) {
                const end = Math.min(offset + 65536, bytes.byteLength);
                if (end === offset) return controller.close();
                controller.enqueue(bytes.subarray(offset, end));
                offset = end;
            },
            cancel() { cancelled = true; }
        });
        const streamed = new Request('http://localhost' + route, { method, headers, body: stream, ...{ duplex: 'half' } });
        assert.equal(streamed.headers.has('content-length'), false);
        assert.match(await errorMessage(await f.app.request(streamed), 413), /请求体过大/);
        assert.ok(cancelled, '分块流一旦超限就取消读取');
        assert.ok(offset < bytes.byteLength);
    }
    assert.equal(await readFile(f.configFile, 'utf8'), configBefore);
    await assert.rejects(access(path.join(f.home, 'branch-reports')), { code: 'ENOENT' });
    const prefix = '{"ai":{"model":"模型';
    const suffix = '"}}';
    const exact = prefix + 'x'.repeat(max - Buffer.byteLength(prefix + suffix)) + suffix;
    assert.equal(Buffer.byteLength(exact), max);
    const admitted = await f.app.request('/api/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: exact });
    assert.equal(admitted.status, 200);
    assert.equal((await f.send(reports, { ref: 'main', headline: '正常大小报告' })).status, 201);
});

test('BL-QA-16/17 更新仓库配置立即失效分支树缓存，已删除基准和坏清单回退', async t => {
    const f = await fixture(t);
    await f.run('branch', 'next-base');
    const tree = async () => {
        const response = await f.app.request('/api/repo/tree');
        assert.equal(response.status, 200);
        return response.json() as Promise<RepoTreeResponse>;
    };
    assert.equal((await tree()).baseBranch, 'main');
    assert.equal((await tree()).baseBranch, 'main');
    assert.equal((await f.put({ repoConfig: { baseBranch: 'next-base' } })).status, 200);
    assert.equal((await tree()).baseBranch, 'next-base');
    await f.run('branch', '-D', 'next-base');
    await f.write('package.json', '{ broken json');
    const fallback = await tree();
    assert.deepEqual([fallback.baseBranch, fallback.framework], ['main', 'unknown']);
});

test('BL-QA-21 配置与连通测试校验 HTTP(S) 地址并翻译网络失败', async t => {
    const f = await fixture(t);
    const original = await readFile(f.configFile, 'utf8');
    const probe = (baseUrl: string) => f.send('/api/ai/test', { provider: 'openai', apiKey: 'fixture', model: 'fixture-model', baseUrl });
    for (const baseUrl of ['javascript:alert(1)', 'ftp://example.com', 'file:///etc/passwd', 'not-a-url', 'https://', 'http:example.com']) {
        assert.match(await errorMessage(await f.put({ ai: { baseUrl } })), /API Base URL.*http/);
        assert.match(await errorMessage(await probe(baseUrl)), /API Base URL.*http/);
    }
    assert.equal(await readFile(f.configFile, 'utf8'), original);
    assert.match(await errorMessage(await probe('http://127.0.0.1:1')), /无法连接到 AI 服务地址/);
    const call = t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
        assert.equal(url, 'https://ai.example/v1/chat/completions');
        assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture');
        return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
    });
    const good = await probe(' https://ai.example/v1 ');
    assert.equal(good.status, 200);
    assert.equal(call.mock.callCount(), 1);
    assert.equal((await f.put({ ai: { baseUrl: ' https://ai.example/v1 ' } })).status, 200);
    assert.equal((await f.store.public()).ai.baseUrl, 'https://ai.example/v1');
});

test('配置和连通测试拒绝非法协议、鉴权和自定义头，既不写盘也不访问上游', async t => {
    const f = await fixture(t);
    const upstream = await llmUpstream(t, () => Response.json({}));
    const original = await readFile(f.configFile, 'utf8');
    const invalid = [
        { apiProtocol: 'chat' }, { authHeader: 'basic' }, { extraHeaders: [] }, { extraHeaders: null },
        { extraHeaders: { 'X-Title': 123 } }, { extraHeaders: { 'X-Title': 'foo\r\nbar' } },
        { extraHeaders: { 'X-Title': 'foo\n' } }, { extraHeaders: { 'X-Title': '\0bad' } },
        ...['', 'a'.repeat(65), 'X Space', 'X:Split', 'X-Title\r\n', ' HOST ', 'Content-Length', 'Transfer-Encoding', 'Connection', 'Content-Type']
            .map(name => ({ extraHeaders: { [name]: 'fixture-sensitive-value' } })),
        { extraHeaders: Object.fromEntries(Array.from({ length: 17 }, (_, i) => ['X-' + i, 'test'])) }
    ];
    for (const patch of invalid) {
        const ai = { provider: 'custom', baseUrl: upstream.baseUrl, model: 'm', authHeader: 'none', ...patch };
        for (const response of [await f.put({ ai }), await f.send('/api/ai/test', ai)]) {
            const message = await errorMessage(response);
            assert.doesNotMatch(message, /fixture-sensitive-value/);
        }
    }
    assert.equal(upstream.requests.length, 0);
    assert.equal(await readFile(f.configFile, 'utf8'), original);
});

test('自定义请求头在公开配置脱敏，同服务商保存和测试可恢复掩码并删除空项', async t => {
    const f = await fixture(t);
    const upstream = await llmUpstream(t, () => Response.json({ choices: [{ message: { content: '{"ok":true}' } }] }));
    const headers = {
        'X-Auth': 'private-auth-value', 'X-Relay': 'Bearer fixture-upstream', 'X-Project': 'sk-fixture-upstream',
        'X-Label': 'AIza-fixture-upstream', Cookie: 'fixture-session-value', 'X-Title': 'fixture app',
        'HTTP-Referer': 'https://fixture.invalid', Accept: '*/*'
    };
    const key = 'A B-fixture-XYZ';
    const create = await f.put({ ai: { provider: 'custom', apiKey: key, model: 'test-model', baseUrl: upstream.baseUrl, extraHeaders: headers } });
    assert.equal(create.status, 200);
    const readPublic = async () => (await (await f.app.request('/api/config')).json() as AppConfigResponse).ai;
    const ai = await readPublic();
    assert.deepEqual([ai.apiProtocol, ai.authHeader, ai.requiresApiKey, ai.hasApiKey], ['openai-chat', 'auto', true, true]);
    const masked = { ...headers };
    for (const name of ['X-Auth', 'X-Relay', 'X-Project', 'X-Label', 'Cookie'] as const) masked[name] = maskApiKey(headers[name]);
    assert.deepEqual(ai.extraHeaders, masked);
    assert.equal(ai.apiKeyMasked, maskApiKey(key));
    const publicText = JSON.stringify(await create.json());
    for (const secret of [key, headers['X-Auth'], headers['X-Relay'], headers['X-Project'], headers['X-Label'], headers.Cookie]) {
        assert.ok(!publicText.includes(secret));
    }
    const update = await f.put({ ai: { apiKey: ai.apiKeyMasked, extraHeaders: { 'x-auth': '****', 'x-relay': masked['X-Relay'], cookie: '' } } });
    assert.equal(update.status, 200);
    const { Cookie: _removed, ...kept } = headers;
    const { Cookie: _maskedCookie, ...publicHeaders } = masked;
    assert.deepEqual((await readPublic()).extraHeaders, publicHeaders);
    const diskAi = (await f.store.read()).ai;
    assert.deepEqual([diskAi.apiKey, diskAi.extraHeaders], [key, kept]);

    const saved = await readFile(f.configFile, 'utf8');
    const probe = await f.send('/api/ai/test', { apiKey: ai.apiKeyMasked, extraHeaders: { ...publicHeaders, 'X-Title': '' } });
    assert.equal(probe.status, 200, await probe.text());
    const [req] = upstream.requests;
    assert.equal(req.headers.authorization, 'Bearer ' + key);
    for (const [name, value] of Object.entries(kept)) {
        assert.equal(req.headers[name.toLowerCase()], name === 'X-Title' ? undefined : value);
    }
    assert.equal(req.headers.cookie, undefined);
    assert.equal(await readFile(f.configFile, 'utf8'), saved);
    assert.equal(maskApiKey('Bearer xyz'), '****');
});

test('测试和切换 provider 时不继承旧密钥、地址、模型、协议或自定义头', async t => {
    const f = await fixture(t);
    const old = await llmUpstream(t, () => Response.json({}));
    const next = await llmUpstream(t, () => Response.json({ choices: [{ message: { content: '{"ok":true}' } }] }));
    testEnv(t, 'DEEPSEEK_API_KEY', undefined);
    const key = 'fixture-private-key';
    const extraHeaders = { 'X-Token': 'fixture-private-header', 'X-Relay': 'Bearer another-fixture' };
    await f.put({ ai: { provider: 'custom', authHeader: 'api-key', apiProtocol: 'gemini', apiKey: key, baseUrl: old.baseUrl,
        model: 'old-model', extraHeaders } });
    for (const patch of [{}, { apiKey: maskApiKey(key) }]) {
        assert.match(await errorMessage(await f.send('/api/ai/test', { provider: 'deepseek', baseUrl: next.baseUrl, ...patch })), /未配置 AI 密钥/);
    }
    assert.equal(next.requests.length, 0);
    const probe = await f.send('/api/ai/test', { provider: 'deepseek', apiKey: 'fresh-key', baseUrl: next.baseUrl });
    assert.equal(probe.status, 200);
    const [req] = next.requests;
    assert.equal(req.url, '/chat/completions');
    assert.equal(req.body.model, 'deepseek-flash');
    assert.equal(req.headers.authorization, 'Bearer fresh-key');
    for (const name of ['api-key', 'x-token', 'x-relay', 'x-goog-api-key']) assert.equal(req.headers[name], undefined);
    assert.equal(old.requests.length, 0);
    const switchProvider = await f.put({ ai: { provider: 'deepseek', apiKey: maskApiKey(key), extraHeaders } });
    assert.equal(switchProvider.status, 200);
    const { ai } = await switchProvider.json() as AppConfigResponse;
    assert.deepEqual([ai.provider, ai.baseUrl, ai.model, ai.hasApiKey, ai.apiProtocol, ai.authHeader, ai.extraHeaders],
        ['deepseek', 'https://api.deepseek.com/v1', 'deepseek-flash', false, undefined, undefined, undefined]);
    const disk = await readFile(f.configFile, 'utf8');
    for (const value of [key, old.baseUrl, 'old-model', ...Object.values(extraHeaders)]) assert.ok(!disk.includes(value));
    await f.put({ ai: { provider: 'custom', extraHeaders: { 'X-Token': '****', 'X-Relay': maskApiKey(extraHeaders['X-Relay']) } } });
    assert.deepEqual((await f.store.effectiveAi()).extraHeaders, {});
});

test('Ollama 免密服务连通测试成功，Doctor 和预加载状态随配置立即更新', async t => {
    const f = await fixture(t);
    const upstream = await llmUpstream(t, () => Response.json({ choices: [{ message: { content: '{"ok":true}' } }] }));
    const ai = { provider: 'custom', baseUrl: upstream.baseUrl + '/v1', model: 'local-model', authHeader: 'none', apiKey: '' };
    const response = await f.put({ ai });
    assert.equal(response.status, 200);
    const config = await response.json() as AppConfigResponse;
    assert.deepEqual([config.ai.requiresApiKey, config.ai.hasApiKey], [false, false]);
    const probe = await f.send('/api/ai/test', {});
    assert.equal(probe.status, 200);
    const { ok, model, provider } = await probe.json() as { ok: boolean; model: string; provider: string };
    assert.deepEqual([ok, model, provider], [true, 'local-model', 'custom']);
    const [req] = upstream.requests;
    assert.equal(req.url, '/v1/chat/completions');
    for (const name of ['authorization', 'x-api-key', 'api-key', 'x-goog-api-key']) assert.equal(req.headers[name], undefined);
    const status = async () => {
        const doctor = await (await f.app.request('/api/doctor')).json() as { checks: { id: string; status: string }[] };
        const preload = await f.send('/api/ai/preload/status', { baseRef: 'main', targetRef: 'main', route: '/', spots: [] });
        assert.equal(preload.status, 200);
        const { aiConfigured, spotlightAiConfigured } = await preload.json() as { aiConfigured: boolean; spotlightAiConfigured: boolean };
        return [doctor.checks.find(item => item.id === 'ai')?.status, aiConfigured, spotlightAiConfigured];
    };
    assert.deepEqual(await status(), ['ok', true, true]);
    await f.put({ ai: { authHeader: 'bearer' } });
    assert.deepEqual(await status(), ['warn', false, false]);
    await f.put({ ai: { authHeader: 'none', baseUrl: '' } });
    assert.deepEqual(await status(), ['warn', false, false]);
});
