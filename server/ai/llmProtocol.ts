import type { AiApiProtocol, AiConfigInput } from '../types.js';

export function resolveEndpointUrl(protocol: AiApiProtocol, rawBaseUrl: string, model: string, stream: boolean): string {
    const url = new URL(rawBaseUrl);
    const path = url.pathname.replace(/\/+$/, '');
    if (protocol === 'gemini') {
        const method = stream ? ':streamGenerateContent' : ':generateContent';
        const endpoint = /:(?:streamGenerateContent|generateContent)$/;
        if (endpoint.test(path)) url.pathname = path.replace(endpoint, method);
        else {
            const versioned = /\/v1(?:beta)?$/.test(path) ? path : path + '/v1beta';
            url.pathname = versioned + '/models/' + encodeURIComponent(model) + method;
        }
        if (stream) url.searchParams.set('alt', 'sse');
        else if (url.searchParams.has('alt', 'sse')) url.searchParams.delete('alt', 'sse');
    } else {
        const suffix = { 'openai-chat': '/chat/completions', 'openai-responses': '/responses', anthropic: '/messages' }[protocol];
        if (!path.endsWith(suffix)) url.pathname = path + suffix;
    }
    return url.href;
}

export function requestHeaders(protocol: AiApiProtocol, ai: AiConfigInput): Record<string, string> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (protocol === 'anthropic') headers['anthropic-version'] = '2023-06-01';
    let mode = ai.provider === 'custom' ? ai.authHeader ?? 'auto' : 'auto';
    if (mode === 'auto') mode = protocol === 'gemini' ? 'x-goog-api-key' : protocol === 'anthropic' ? 'x-api-key' : 'bearer';
    const key = ai.apiKey?.trim();
    if (key && mode !== 'none') {
        if (mode === 'bearer') headers.authorization = 'Bearer ' + key;
        else headers[mode] = key;
    }
    if (ai.provider === 'custom' && ai.extraHeaders) {
        return { ...headers, ...Object.fromEntries(Object.entries(ai.extraHeaders).map(([name, value]) => [name.toLowerCase(), value])) };
    }
    return headers;
}

export function requestBody(protocol: AiApiProtocol, model: string, prompt: string, images: string[], structured: boolean, stream: boolean) {
    const streaming = stream ? { stream: true } : {};
    switch (protocol) {
        case 'openai-chat': {
            const content = images.length ? [{ type: 'text', text: prompt }, ...images.map(data => ({
                type: 'image_url', image_url: { url: 'data:image/png;base64,' + data }
            }))] : prompt;
            return { model, messages: [{ role: 'user', content }], ...(structured && { response_format: { type: 'json_object' } }), ...streaming };
        }
        case 'openai-responses': {
            const input = images.length ? [{ role: 'user', content: [{ type: 'input_text', text: prompt }, ...images.map(data => ({
                type: 'input_image', image_url: 'data:image/png;base64,' + data
            }))] }] : prompt;
            return { model, input, ...(structured && { text: { format: { type: 'json_object' } } }), ...streaming };
        }
        case 'anthropic':
            return { model, max_tokens: 4096, messages: [{ role: 'user', content: [{ type: 'text', text: prompt },
                ...images.map(data => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }))] }], ...streaming };
        case 'gemini':
            return { contents: [{ parts: [{ text: prompt }, ...images.map(data => ({ inline_data: { mime_type: 'image/png', data } }))] }],
                ...(structured && { generationConfig: { responseMimeType: 'application/json' } }) };
    }
}

interface TextPart { type?: string; text?: string; thought?: boolean }
interface ApiResponse {
    choices?: { message?: { content?: string | TextPart[] }; delta?: { content?: string; reasoning_content?: string; reasoning?: string } }[];
    output_text?: string;
    output?: { type?: string; content?: TextPart[] }[];
    content?: TextPart[];
    candidates?: { content?: { parts?: TextPart[] } }[];
}

export function responseText(protocol: AiApiProtocol, data: ApiResponse): string | undefined {
    switch (protocol) {
        case 'openai-chat': {
            const content = data.choices?.[0]?.message?.content;
            return typeof content === 'string' ? content : content?.map(part => part.text).join('');
        }
        case 'openai-responses':
            return data.output_text || data.output?.filter(item => item.type === 'message')
                .flatMap(item => item.content?.filter(part => part.type === 'output_text').map(part => part.text) ?? []).join('');
        case 'anthropic':
            return data.content?.map(part => part.text).join('');
        case 'gemini':
            return data.candidates?.[0]?.content?.parts?.filter(part => part.thought !== true).map(part => part.text).join('');
    }
}

interface ApiEvent extends ApiResponse {
    type?: string;
    error?: unknown;
    delta?: string | { type?: string; thinking?: string; text?: string };
    response?: ApiResponse;
}

export function consumeEvent(protocol: AiApiProtocol, eventName: string, data: ApiEvent, hasText: boolean,
    text: (chunk: unknown) => void, reasoning: (chunk: unknown) => void) {
    const type = data.type ?? eventName;
    if (data.error || type === 'error' || type === 'response.failed') throw new Error('AI 服务中断了流式响应');
    switch (protocol) {
        case 'openai-chat': {
            const delta = data.choices?.[0]?.delta;
            reasoning(delta?.reasoning_content ?? delta?.reasoning);
            text(delta?.content);
            break;
        }
        case 'openai-responses':
            if (type === 'response.output_text.delta') text(data.delta);
            else if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') reasoning(data.delta);
            else if (type === 'response.completed' && !hasText && data.response) text(responseText(protocol, data.response));
            break;
        case 'anthropic': {
            const delta = data.delta;
            if (type !== 'content_block_delta' || typeof delta !== 'object' || !delta) break;
            if (delta.type === 'thinking_delta') reasoning(delta.thinking);
            else if (!delta.type || delta.type === 'text_delta') text(delta.text);
            break;
        }
        case 'gemini':
            for (const part of data.candidates?.[0]?.content?.parts ?? []) {
                if (part.thought === true) reasoning(part.text);
                else text(part.text);
            }
    }
}
