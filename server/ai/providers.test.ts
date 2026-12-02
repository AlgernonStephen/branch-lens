import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deferred } from '../test/deferred.js';
import { callJsonLlm, callJsonLlmStream, describeChanges } from './providers.js';
test('Gemini 视觉解读自动补充版本路径，并通过请求头传递密钥', async t => {
    const apiKey = 'fixture-gemini-key';
    const fetch = t.mock.method(globalThis, 'fetch', async (_url: string, _init: RequestInit) =>
        Response.json({ candidates: [{ content: { parts: [{ text: '{"summary":"完成","regions":[]}' }] } }] })
    );
    await describeChanges({
        provider: 'gemini', apiKey, model: 'model/fixture',
        baseUrl: 'https://generativelanguage.googleapis.com/'
    }, Buffer.alloc(0), Buffer.alloc(0), [], [], '');
    const [url, init] = fetch.mock.calls[0].arguments;
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/model%2Ffixture:generateContent');
    assert.equal(new Headers(init?.headers).get('x-goog-api-key'), apiKey);
});

test('Gemini 非流式 JSON 请求通过请求头传递密钥', async t => {
    const apiKey = 'fixture-gemini-key';
    const fetch = t.mock.method(globalThis, 'fetch', async (_url: string, _init: RequestInit) =>
        Response.json({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] })
    );
    assert.deepEqual(await callJsonLlm({ provider: 'gemini', apiKey, model: 'model/fixture' }, '请返回 JSON'), { ok: true });
    const [url, init] = fetch.mock.calls[0].arguments;
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/model%2Ffixture:generateContent');
    assert.equal(new Headers(init?.headers).get('x-goog-api-key'), apiKey);
});
test('OpenAI 兼容服务返回 400 时移除响应格式并重试', async () => {
    const original = globalThis.fetch;
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = async (_input, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return bodies.length === 1 ? new Response('不支持', { status: 400 }) : Response.json({ choices: [{ message: { content: '{"summary":"完成","regions":[]}' } }] });
    };
    try {
        const result = await describeChanges({ provider: 'openai', apiKey: 'test' }, Buffer.alloc(0), Buffer.alloc(0), [], [], '');
        assert.ok(bodies[0].response_format);
        assert.equal(bodies[1].response_format, undefined);
        assert.equal(result.summary, '完成');
    }
    finally {
        globalThis.fetch = original;
    }
});

for (const provider of ['openai', 'gemini', 'anthropic'] as const) {
    test(`${provider} 增量解析 SSE，支持中文跨字节块和 Markdown JSON 围栏`, { timeout: 5000 }, async t => {
        const first = deferred();
        let source!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({ start: controller => { source = controller; } });
        const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(body, {
            headers: { 'content-type': 'text/event-stream; charset=utf-8' }
        }));
        const encoder = new TextEncoder();
        const frame = (text: string) => {
            const data = provider === 'gemini' ? { candidates: [{ content: { parts: [{ text }, { text: '' }] } }] }
                : provider === 'anthropic' ? { type: 'content_block_delta', delta: { text } }
                : { choices: [{ delta: { content: text } }] };
            return encoder.encode('data: ' + JSON.stringify(data) + '\r\n\r\n');
        };
        const deltas: string[] = [];
        const apiKey = 'test';
        const result = callJsonLlmStream({ provider, apiKey, model: 'model/fixture' }, '请返回 JSON', {
            onDelta: chunk => { deltas.push(chunk); first.resolve(); }
        });
        const beginning = '```json\n{"message":"开始';
        const bytes = frame(beginning);
        const split = bytes.findIndex(byte => byte >= 128) + 1;
        source.enqueue(bytes.slice(0, split));
        source.enqueue(bytes.slice(split));
        await first.promise;
        assert.deepEqual(deltas, [beginning]);
        const [url, init] = fetch.mock.calls[0].arguments as unknown as [string, RequestInit];
        if (provider === 'gemini') {
            assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/model%2Ffixture:streamGenerateContent?alt=sse');
            assert.equal(new Headers(init.headers).get('x-goog-api-key'), apiKey);
        }
        else {
            assert.equal(JSON.parse(String(init.body)).stream, true);
            assert.ok(url.endsWith(provider === 'openai' ? '/chat/completions' : '/messages'));
        }
        const ending = '和完成"}\n```';
        source.enqueue(frame(ending));
        source.enqueue(encoder.encode('data: [DONE]\n\n'));
        assert.deepEqual(await result, { message: '开始和完成' });
        assert.deepEqual(deltas, [beginning, ending]);
    });
}

test('OpenAI 兼容流仅按时间或新增字数报告思考进度，正文独立解析', { timeout: 5000 }, async t => {
    const first = deferred(), second = deferred();
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: controller => { source = controller; } });
    t.mock.method(globalThis, 'fetch', async () => new Response(body, {
        headers: { 'content-type': 'text/event-stream' }
    }));
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const encoder = new TextEncoder();
    const send = (delta: object) => source.enqueue(encoder.encode('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n'));
    const reasoning: [string, number][] = [], deltas: string[] = [];
    const result = callJsonLlmStream({ provider: 'openai', apiKey: 'test', model: 'deepseek-reasoner' }, 'JSON', {
        onReasoning(chunk, total) {
            reasoning.push([chunk, total]);
            if (reasoning.length === 1) first.resolve();
            if (reasoning.length === 2) second.resolve();
        },
        onDelta: text => deltas.push(text)
    });
    send({ reasoning_content: '先想', reasoning: '忽略兼容别名' });
    await first.promise;
    assert.deepEqual(reasoning, [['先想', 2]]);
    assert.deepEqual(deltas, []);
    send({ reasoning_content: '略'.repeat(119) });
    send({ reasoning_content: null, reasoning: '续', content: '{"ok":' });
    await second.promise;
    assert.deepEqual(reasoning, [['先想', 2], ['续', 122]]);
    now += 350;
    send({ reasoning: '完', content: 'true}' });
    source.enqueue(encoder.encode('data: [DONE]\n\n'));
    assert.deepEqual(await result, { ok: true });
    assert.deepEqual(reasoning, [['先想', 2], ['续', 122], ['完', 123]]);
    assert.deepEqual(deltas, ['{"ok":', 'true}']);
});

for (const [provider, frames] of [
    ['anthropic', [
        { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '思考', text: '丢弃' } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: '{"ok":true}' } }
    ]],
    ['gemini', [{ candidates: [{ content: { parts: [
        { thought: true, text: '思考' }, { text: '{"ok":' }, { thought: false, text: 'true}' }
    ] } }] }]]
] as const) {
    test(`${provider} 分开推送思考与正文`, async t => {
        t.mock.method(globalThis, 'fetch', async () => new Response(
            frames.map(data => 'data: ' + JSON.stringify(data) + '\n\n').join(''),
            { headers: { 'content-type': 'text/event-stream' } }
        ));
        const reasoning: [string, number][] = [], deltas: string[] = [];
        assert.deepEqual(await callJsonLlmStream({ provider, apiKey: 'test' }, 'JSON', {
            onReasoning: (chunk, total) => reasoning.push([chunk, total]),
            onDelta: text => deltas.push(text)
        }), { ok: true });
        assert.deepEqual(reasoning, [['思考', 2]]);
        assert.deepEqual(deltas, provider === 'gemini' ? ['{"ok":', 'true}'] : ['{"ok":true}']);
    });
}

test('OpenAI 流式 400 重试去掉 response_format，兼容非 SSE 的 JSON 响应', async t => {
    const bodies: Record<string, unknown>[] = [];
    t.mock.method(globalThis, 'fetch', async (_input: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return bodies.length === 1 ? new Response(null, { status: 400 })
            : Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
    });
    const deltas: string[] = [];
    assert.deepEqual(await callJsonLlmStream({ provider: 'openai', apiKey: 'test' }, 'JSON', {
        onDelta: chunk => deltas.push(chunk)
    }), { ok: true });
    assert.deepEqual(bodies.map(body => [body.stream, body.response_format]), [[true, { type: 'json_object' }], [true, undefined]]);
    assert.deepEqual(deltas, ['{"ok":true}']);
});

test('流式读取等待下一块时，中止立即关闭响应体并抛出 AbortError', { timeout: 5000 }, async t => {
    const first = deferred(), cancelled = deferred();
    const controller = new AbortController();
    const body = new ReadableStream<Uint8Array>({
        start(source) { source.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"{"}}]}\n\n')); },
        cancel() { cancelled.resolve(); }
    });
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
    const result = callJsonLlmStream({ provider: 'openai', apiKey: 'test' }, 'JSON', {
        signal: controller.signal, onDelta: () => first.resolve()
    });
    const failed = assert.rejects(result, { name: 'AbortError' });
    await first.promise;
    controller.abort('测试主动中止');
    const [, init] = fetch.mock.calls[0].arguments as unknown as [string, RequestInit];
    assert.equal(init.signal?.aborted, true);
    await Promise.all([failed, cancelled.promise]);
});
