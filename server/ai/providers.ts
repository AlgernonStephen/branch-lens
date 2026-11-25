import type { AiConfigInput, AnnotatedRegion, ChangedFileStat } from '../types.js';
export async function describeChanges(ai: AiConfigInput, base: Buffer, annotated: Buffer, regions: AnnotatedRegion[], files: ChangedFileStat[], patch: string) {
    if (!ai.apiKey || ai.provider === 'none')
        throw new Error('未配置 AI 密钥');
    const prompt = `请分析两张网页截图，第二张红框编号对应改动区域。结合信息，用简体中文严格返回 JSON：{"summary":"...","highlights":["..."],"regions":[{"id":1,"category":"综合改动","title":"...","description":"...","beforeDesc":"...","afterDesc":"...","relatedFiles":[]}]}。区域：${JSON.stringify(regions)}。文件：${JSON.stringify(files)}。差异：${patch.slice(0, 12000)}`;
    const images = [base, annotated].map(b => b.toString('base64'));
    let url: string, headers: Record<string, string> = { 'content-type': 'application/json' }, body: unknown;
    if (ai.provider === 'gemini') {
        const baseUrl = (ai.baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
        const versioned = /\/v1(?:beta)?$/.test(baseUrl) ? baseUrl : `${baseUrl}/v1beta`;
        url = `${versioned}/models/${encodeURIComponent(ai.model || 'gemini-2.5-flash')}:generateContent?key=${encodeURIComponent(ai.apiKey)}`;
        body = { contents: [{ parts: [{ text: prompt }, ...images.map(data => ({ inline_data: { mime_type: 'image/png', data } }))] }], generationConfig: { responseMimeType: 'application/json' } };
    }
    else if (ai.provider === 'anthropic') {
        url = `${(ai.baseUrl || 'https://api.anthropic.com/v1').replace(/\/$/, '')}/messages`;
        headers['x-api-key'] = ai.apiKey;
        headers['anthropic-version'] = '2023-06-01';
        body = {
            model: ai.model || 'claude-3-5-sonnet-latest',
            max_tokens: 4096,
            messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, ...images.map(data => ({ type: 'image', source: {
                                type: 'base64',
                                media_type: 'image/png',
                                data
                            } }))] }]
        };
    }
    else {
        url = `${(ai.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`;
        headers.authorization = `Bearer ${ai.apiKey}`;
        body = {
            model: ai.model || 'gpt-4o-mini',
            response_format: { type: 'json_object' },
            messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, ...images.map(data => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${data}` } }))] }]
        };
    }
    let response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90000)
    });
    if (ai.provider === 'openai' && response.status === 400) {
        const { response_format: _ignored, ...retryBody } = body as Record<string, unknown>;
        await response.body?.cancel();
        response = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(retryBody),
            signal: AbortSignal.timeout(90000)
        });
    }
    if (!response.ok)
        throw new Error(`AI 服务请求失败（${response.status}）`);
    const data: any = await response.json();
    const text = ai.provider === 'gemini' ? data.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') : ai.provider === 'anthropic' ? data.content?.map((p: any) => p.text || '').join('') : data.choices?.[0]?.message?.content;
    if (typeof text !== 'string')
        throw new Error('AI 返回内容无效');
    return JSON.parse(text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '')) as {
        summary: string;
        highlights: string[];
        regions: Partial<AnnotatedRegion>[];
    };
}
