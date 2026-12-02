import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiApiProtocol, AiConfigInput } from '../types.js';
import { llmUpstream } from '../test/llmUpstream.js';
import { aiModelName, callJsonLlm, callJsonLlmStream, describeChanges, isAiConfigured, parseLlmJson, resolveEndpointUrl } from './providers.js';

const answer = '{"ok":true}';
const protocols: AiApiProtocol[] = ['openai-chat', 'openai-responses', 'anthropic', 'gemini'];
const paths = { 'openai-chat': '/chat/completions', 'openai-responses': '/responses', anthropic: '/messages',
    gemini: '/models/model%2Ffixture:generateContent' };
const textReply = {
    'openai-chat': { choices: [{ message: { content: [{ type: 'text', text: '{"ok":' }, { type: 'text', text: 'true}' }] } }] },
    'openai-responses': { output: [{ type: 'reasoning', content: [{ type: 'output_text', text: '思考' }] },
        { type: 'message', content: [{ type: 'output_text', text: '{"ok":' }, { type: 'output_text', text: 'true}' }] }] },
    anthropic: { content: [{ type: 'thinking', thinking: '思考' }, { type: 'text', text: '{"ok":' }, { text: 'true}' }] },
    gemini: { candidates: [{ content: { parts: [{ thought: true, text: '思考' }, { text: answer }] } }] }
};

function sse(events: Array<[string, object]>) {
    return new Response(events.map(([event, data]) => `event: ${event}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } });
}

function streamReply(protocol: AiApiProtocol) {
    switch (protocol) {
        case 'openai-chat':
            return sse([['message', { choices: [{ delta: { reasoning_content: '思考' } }] }],
                ['message', { choices: [{ delta: { content: answer } }] }]]);
        case 'openai-responses':
            return sse([['response.reasoning_summary_text.delta', { delta: '思考' }],
                ['response.output_text.delta', { delta: answer }],
                ['response.completed', { response: { output_text: answer } }]]);
        case 'anthropic':
            return sse([['content_block_delta', { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '思考' } }],
                ['content_block_delta', { type: 'content_block_delta', delta: { text: answer } }]]);
        case 'gemini': return sse([['message', textReply.gemini]]);
    }
}

const protocolAuth = { 'openai-chat': 'authorization', 'openai-responses': 'authorization', anthropic: 'x-api-key', gemini: 'x-goog-api-key' };
const prompt = '请返回 JSON';
const screenshot = Buffer.from('截图样本');

for (const protocol of protocols) {
    test(`自定义 ${protocol} 以基础地址发送截图，以完整地址读取 SSE 正文和思考`, async t => {
        const upstream = await llmUpstream(t, ({ body, url }) =>
            body.stream || url.includes(':streamGenerateContent') ? streamReply(protocol) : Response.json(textReply[protocol]));
        const ai: AiConfigInput = { provider: 'custom', apiProtocol: protocol, baseUrl: upstream.baseUrl + '/v1/',
            apiKey: 'test-key', model: 'model/fixture', extraHeaders: { 'X-Title': 'test' } };
        const fullPath = '/v1' + paths[protocol];
        assert.deepEqual(await callJsonLlm(ai, prompt, [screenshot]), { ok: true });
        const deltas: string[] = [], reasoning: string[] = [];
        assert.deepEqual(await callJsonLlmStream({ ...ai, baseUrl: upstream.baseUrl + fullPath + '?tenant=test' }, prompt, {
            onDelta: chunk => deltas.push(chunk), onReasoning: chunk => reasoning.push(chunk)
        }), { ok: true });
        assert.deepEqual([deltas, reasoning], [[answer], ['思考']]);
        assert.equal(upstream.requests.length, 2);
        const [plain, streamed] = upstream.requests;
        assert.equal(plain.url, fullPath);
        const sseUrl = protocol === 'gemini' ? fullPath.replace(':generateContent', ':streamGenerateContent') + '?tenant=test&alt=sse' : fullPath + '?tenant=test';
        assert.equal(streamed.url, sseUrl);
        for (const req of upstream.requests) {
            assert.equal(req.headers[protocolAuth[protocol]], protocol.startsWith('openai') ? 'Bearer test-key' : 'test-key');
            assert.equal(req.headers['x-title'], 'test');
            assert.equal(req.headers['content-type'], 'application/json');
            if (protocol !== 'gemini') assert.equal(req.body.model, ai.model);
        }
        assert.equal(plain.body.stream, undefined);
        assert.equal(streamed.body.stream, protocol === 'gemini' ? undefined : true);
        const data = screenshot.toString('base64');
        switch (protocol) {
            case 'openai-chat':
                assert.deepEqual(plain.body.response_format, { type: 'json_object' });
                assert.deepEqual(plain.body.messages[0].content, [{ type: 'text', text: prompt },
                    { type: 'image_url', image_url: { url: 'data:image/png;base64,' + data } }]);
                assert.equal(streamed.body.messages[0].content, prompt);
                break;
            case 'openai-responses':
                assert.deepEqual(plain.body.text, { format: { type: 'json_object' } });
                assert.deepEqual(plain.body.input, [{ role: 'user', content: [{ type: 'input_text', text: prompt },
                    { type: 'input_image', image_url: 'data:image/png;base64,' + data }] }]);
                assert.equal(streamed.body.input, prompt);
                break;
            case 'anthropic':
                assert.equal(plain.body.max_tokens, 4096);
                assert.equal(plain.headers['anthropic-version'], '2023-06-01');
                assert.deepEqual(plain.body.messages[0].content, [{ type: 'text', text: prompt },
                    { type: 'image', source: { type: 'base64', media_type: 'image/png', data } }]);
                break;
            case 'gemini':
                assert.deepEqual(plain.body.generationConfig, { responseMimeType: 'application/json' });
                assert.deepEqual(plain.body.contents, [{ parts: [{ text: prompt }, { inline_data: { mime_type: 'image/png', data } }] }]);
        }
    });
}

test('DeepSeek 专属接口使用默认模型、可替换模型、Bearer 及 reasoning_content', async t => {
    const upstream = await llmUpstream(t, ({ body }) => body.stream ? streamReply('openai-chat') : Response.json(textReply['openai-chat']));
    const ai: AiConfigInput = { provider: 'deepseek', baseUrl: upstream.baseUrl + '/v1', apiKey: 'fixture-key',
        apiProtocol: 'gemini', authHeader: 'none', extraHeaders: { 'X-Custom': 'custom-only' } };
    assert.deepEqual(await callJsonLlm(ai, prompt), { ok: true });
    const reasoning: [string, number][] = [];
    assert.deepEqual(await callJsonLlmStream({ ...ai, model: 'deepseek-v4-pro' }, prompt, {
        onReasoning: (text, total) => reasoning.push([text, total])
    }), { ok: true });
    assert.deepEqual(reasoning, [['思考', 2]]);
    assert.deepEqual(upstream.requests.map(req => req.body.model), ['deepseek-flash', 'deepseek-v4-pro']);
    assert.ok(upstream.requests.every(req => req.url === '/v1/chat/completions' && req.headers.authorization === 'Bearer fixture-key' && !req.headers['x-custom']));
    assert.equal(aiModelName({ ...ai, model: 'self-hosted-model' }), 'self-hosted-model');
});

test('Azure 完整路径、版本和重复查询参数保留，显式鉴权及版本请求头覆盖协议默认值', async t => {
    const upstream = await llmUpstream(t, ({ url }) => Response.json(url.includes('/messages') ? textReply.anthropic : textReply['openai-chat']));
    const path = '/openai/deployments/fixture/chat/completions/?api-version=2024-10-21&tag=a&tag=b';
    const ai: AiConfigInput = { provider: 'custom', apiKey: 'azure-fixture', authHeader: 'api-key', model: 'deployment', baseUrl: upstream.baseUrl + path };
    await callJsonLlm(ai, prompt);
    const [req] = upstream.requests;
    assert.equal(req.url, path);
    assert.equal(req.headers['api-key'], 'azure-fixture');
    assert.equal(req.headers.authorization, undefined);
    for (const mode of ['bearer', 'x-api-key', 'x-goog-api-key'] as const) {
        await callJsonLlm({ ...ai, baseUrl: upstream.baseUrl, apiProtocol: 'anthropic', authHeader: mode,
            extraHeaders: { 'Anthropic-Version': 'test-version' } }, prompt);
        const headers = upstream.requests.at(-1)!.headers;
        assert.equal(headers['anthropic-version'], 'test-version');
        assert.equal(headers[mode === 'bearer' ? 'authorization' : mode], mode === 'bearer' ? 'Bearer azure-fixture' : 'azure-fixture');
        if (mode !== 'x-api-key') assert.equal(headers['x-api-key'], undefined);
    }
});

test('Gemini 根地址补 v1beta，已有版本、模型地址和查询参数沿用', () => {
    const base = 'https://fixture.invalid';
    const path = '/v1beta/models/m%2Fn:generateContent';
    assert.equal(resolveEndpointUrl('gemini', base + '?t=one', 'm/n', false), base + path + '?t=one');
    assert.equal(resolveEndpointUrl('gemini', base + '/v1beta/', 'm/n', false), base + path);
    assert.equal(resolveEndpointUrl('gemini', base + path, 'ignored', false), base + path);
    assert.equal(resolveEndpointUrl('gemini', base + '/v1/models/keep:streamGenerateContent?tag=a&alt=sse&tag=b', 'ignored', false),
        base + '/v1/models/keep:generateContent?tag=a&tag=b');
});

test('Responses 非流式 output_text 和仅在 response.completed 中给出的最终正文', async t => {
    const upstream = await llmUpstream(t, ({ body }) => {
        if (!body.stream) return Response.json({ output_text: answer });
        const response = body.input === '快捷正文' ? { output_text: answer } : textReply['openai-responses'];
        return sse([['response.reasoning_text.delta', { delta: '思考' }], ['response.completed', { response }]]);
    });
    const ai: AiConfigInput = { provider: 'custom', apiProtocol: 'openai-responses', authHeader: 'none', baseUrl: upstream.baseUrl, model: 'm' };
    assert.deepEqual(await callJsonLlm(ai, prompt), { ok: true });
    for (const input of ['快捷正文', '输出块']) {
        const deltas: string[] = [], reasoning: string[] = [];
        assert.deepEqual(await callJsonLlmStream(ai, input, { onDelta: chunk => deltas.push(chunk), onReasoning: chunk => reasoning.push(chunk) }), { ok: true });
        assert.deepEqual([deltas, reasoning], [[answer], ['思考']]);
    }
});

for (const protocol of ['openai-chat', 'openai-responses', 'gemini'] as const) {
    test(`${protocol} 遇到 400 或 422 时仅去掉结构化格式并保留截图`, async t => {
        const formatField = { 'openai-chat': 'response_format', 'openai-responses': 'text', gemini: 'generationConfig' }[protocol];
        for (const status of [400, 422]) {
            const upstream = await llmUpstream(t, ({ body }) => body[formatField] ? new Response(null, { status }) : Response.json(textReply[protocol]));
            const ai: AiConfigInput = { provider: 'custom', apiProtocol: protocol, authHeader: 'none', model: 'm', baseUrl: upstream.baseUrl };
            assert.deepEqual(await callJsonLlm(ai, prompt, [screenshot]), { ok: true });
            assert.equal(upstream.requests.length, 2);
            const { [formatField]: format, ...rest } = upstream.requests[0].body;
            assert.ok(format);
            assert.deepEqual(upstream.requests[1].body, rest);
        }
    });
}

test('纯文本模型拒绝截图后，视觉批注和普通请求均携带差异和降级说明重试', async t => {
    const note = '注：当前模型不支持图片输入，请仅结合下方代码差异与区域文字信息完成分析。';
    for (const status of [400, 422]) {
        const result = { summary: '差异', highlights: [], regions: [] };
        const upstream = await llmUpstream(t, ({ body }) => body.messages[0].content.some((p: { type: string }) => p.type === 'image')
            ? new Response(null, { status }) : Response.json({ content: [{ type: 'text', text: JSON.stringify(result) }] }));
        const ai: AiConfigInput = { provider: 'custom', apiProtocol: 'anthropic', authHeader: 'none', baseUrl: upstream.baseUrl, model: 'text-only' };
        assert.deepEqual(await describeChanges(ai, screenshot, screenshot, [], [], 'DIFF'), result);
        assert.deepEqual(await callJsonLlm(ai, 'DIFF', [screenshot]), result);
        assert.equal(upstream.requests.length, 4);
        for (const i of [0, 2]) {
            const original = upstream.requests[i].body.messages[0].content;
            assert.equal(original.length, i === 0 ? 3 : 2);
            assert.match(original[0].text, /DIFF/);
            assert.deepEqual(upstream.requests[i + 1].body.messages[0].content, [{ type: 'text', text: note + '\n' + original[0].text }]);
        }
    }
});

for (const protocol of protocols) {
    test(`${protocol} 处理流式拒绝 400、415、422、501，改用非流式接口`, async t => {
        for (const status of [400, 415, 422, 501]) {
            const upstream = await llmUpstream(t, ({ body, url }) => body.stream || url.includes('alt=sse')
                ? new Response(null, { status }) : Response.json(textReply[protocol]));
            const base = upstream.baseUrl + (protocol === 'gemini' ? '/v1/models/m:streamGenerateContent?tenant=test&alt=sse' : '?tenant=test');
            const ai: AiConfigInput = { provider: 'custom', apiProtocol: protocol, authHeader: 'none', baseUrl: base, model: 'm' };
            const deltas: string[] = [];
            assert.deepEqual(await callJsonLlmStream(ai, prompt, { onDelta: chunk => deltas.push(chunk) }), { ok: true });
            assert.deepEqual(deltas, [answer]);
            assert.ok(upstream.requests.length <= 3);
            const last = upstream.requests.at(-1)!;
            assert.equal(last.body.stream, undefined);
            assert.equal(last.url, (protocol === 'gemini' ? '/v1/models/m:generateContent' : paths[protocol]) + '?tenant=test');
        }
    });
}

test('重试只关闭每项能力一次，非兼容性错误和损坏响应均不回显凭据', async t => {
    const secret = 'fixture-private-value';
    const upstream = await llmUpstream(t, () => Response.json({ error: { message: secret } }, { status: 400 }));
    const ai: AiConfigInput = { provider: 'custom', baseUrl: upstream.baseUrl, model: 'm', apiKey: secret, extraHeaders: { Cookie: secret } };
    await assert.rejects(callJsonLlmStream(ai, prompt, { images: [screenshot] }), { message: 'AI 服务请求失败（400）' });
    assert.deepEqual(upstream.requests.map(({ body }) => [!!body.response_format, Array.isArray(body.messages[0].content), !!body.stream]),
        [[true, true, true], [false, true, true], [false, true, false], [false, false, false]]);
    const denied = await llmUpstream(t, () => new Response(secret, { status: 401 }));
    await assert.rejects(callJsonLlm({ ...ai, baseUrl: denied.baseUrl }, prompt), { message: 'AI 服务请求失败（401）' });
    assert.equal(denied.requests.length, 1);
    const broken = await llmUpstream(t, () => new Response(secret));
    await assert.rejects(callJsonLlm({ ...ai, baseUrl: broken.baseUrl }, prompt), { message: '无法读取 AI 服务响应，请检查服务地址或网络连接' });
});

test('免密和必填设置区分就绪条件，缺少自定义地址或模型时提示具体字段', async () => {
    const ai: AiConfigInput = { provider: 'custom', authHeader: 'none', apiKey: '', baseUrl: 'http://127.0.0.1', model: 'm' };
    assert.equal(isAiConfigured(ai), true);
    assert.equal(isAiConfigured({ ...ai, authHeader: 'auto' }), false);
    assert.equal(isAiConfigured({ ...ai, baseUrl: '  ' }), false);
    assert.equal(isAiConfigured({ provider: 'deepseek', apiKey: '  ' }), false);
    for (const provider of ['none', 'codex-agent'] as const) assert.equal(isAiConfigured({ provider, apiKey: 'fixture' }), false);
    await assert.rejects(callJsonLlm({ ...ai, baseUrl: '' }, prompt), { message: '请填写自定义 API Base URL' });
    await assert.rejects(callJsonLlm({ ...ai, model: ' ' }, prompt), { message: '请填写自定义模型名称' });
});

test('JSON 解析支持多段思考、围栏和前后说明，并跳过字符串内的引号、转义及大括号', () => {
    const object = { title: '字面 }{、引号 "、反斜杠 \\ 和 \\"', nested: { list: [1, 2] } };
    const text = JSON.stringify(object);
    for (const raw of [text, '<THINK>{错误}</THINK>\n<think>\n想法\n</think>```json\n' + text + '\n```',
        '说明 {草稿}\n```JSON\n' + text + '\n```\n以上是结果']) assert.deepEqual(parseLlmJson(raw), object);
    assert.deepEqual(parseLlmJson('[1,2]'), [1, 2]);
    for (const raw of ['缺少 JSON', '{"a":', '{x}']) assert.throws(() => parseLlmJson(raw), { message: 'AI 返回内容不是有效的 JSON' });
});
