import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeChanges } from './providers.js';
test('Gemini 自动补充版本路径', async () => {
    const original = globalThis.fetch;
    let url = '';
    globalThis.fetch = async (input) => {
        url = String(input);
        return Response.json({ candidates: [{ content: { parts: [{ text: '{"summary":"完成","regions":[]}' }] } }] });
    };
    try {
        await describeChanges({
            provider: 'gemini',
            apiKey: 'test',
            baseUrl: 'https://generativelanguage.googleapis.com/'
        }, Buffer.alloc(0), Buffer.alloc(0), [], [], '');
        assert.match(url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\//);
    }
    finally {
        globalThis.fetch = original;
    }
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
