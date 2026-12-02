import { z } from 'zod';
import { DEFAULT_CODEX_MODEL, validateCodexModelName } from '../store/configStore.js';
import type { AiConfigInput, AnnotatedRegion, ChangedFileStat } from '../types.js';
import { aiAbortError } from './aiStreamFlight.js';
export async function describeChanges(ai: AiConfigInput, base: Buffer, annotated: Buffer, regions: AnnotatedRegion[], files: ChangedFileStat[], patch: string) {
    if (ai.provider === 'codex-agent') throw new Error('本机 Codex 使用只读代码解读引擎');
    if (!ai.apiKey || ai.provider === 'none')
        throw new Error('未配置 AI 密钥');
    const prompt = `请分析两张网页截图，第二张红框编号对应改动区域。结合信息，用简体中文严格返回 JSON：{"summary":"...","highlights":["..."],"regions":[{"id":1,"category":"综合改动","title":"...","description":"...","beforeDesc":"...","afterDesc":"...","relatedFiles":[]}]}。区域：${JSON.stringify(regions)}。文件：${JSON.stringify(files)}。差异：${patch.slice(0, 12000)}`;
    const images = [base, annotated].map(b => b.toString('base64'));
    let url: string, headers: Record<string, string> = { 'content-type': 'application/json' }, body: unknown;
    if (ai.provider === 'gemini') {
        const baseUrl = (ai.baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
        const versioned = /\/v1(?:beta)?$/.test(baseUrl) ? baseUrl : `${baseUrl}/v1beta`;
        headers['x-goog-api-key'] = ai.apiKey;
        url = `${versioned}/models/${encodeURIComponent(aiModelName(ai))}:generateContent`;
        body = { contents: [{ parts: [{ text: prompt }, ...images.map(data => ({ inline_data: { mime_type: 'image/png', data } }))] }], generationConfig: { responseMimeType: 'application/json' } };
    }
    else if (ai.provider === 'anthropic') {
        url = `${(ai.baseUrl || 'https://api.anthropic.com/v1').replace(/\/$/, '')}/messages`;
        headers['x-api-key'] = ai.apiKey;
        headers['anthropic-version'] = '2023-06-01';
        body = {
            model: aiModelName(ai),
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
            model: aiModelName(ai),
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

export function callJsonLlm(ai: AiConfigInput, prompt: string, images: Buffer[] = [], timeoutMs = 60000,
    signal?: AbortSignal): Promise<unknown> {
    return requestJsonLlm(ai, prompt, { images, timeoutMs, signal }, false);
}

interface JsonLlmStreamOptions {
    images?: Buffer[];
    timeoutMs?: number;
    signal?: AbortSignal;
    onDelta?: (text: string) => void;
    onReasoning?: (chunk: string, totalChars: number) => void;
}

export function callJsonLlmStream(ai: AiConfigInput, prompt: string, options: JsonLlmStreamOptions = {}): Promise<unknown> {
    return requestJsonLlm(ai, prompt, options, true);
}

async function requestJsonLlm(ai: AiConfigInput, prompt: string,
    { images = [], timeoutMs = 60000, signal, onDelta, onReasoning }: JsonLlmStreamOptions, stream: boolean
): Promise<unknown> {
    const checkAbort = () => {
        if (signal?.aborted) throw aiAbortError();
    };
    checkAbort();
    if (ai.provider === 'codex-agent') throw new Error('本机 Codex 使用只读代码解读引擎');
    if (!ai.apiKey || ai.provider === 'none')
        throw new Error('未配置 AI 密钥');
    const encodedImages = images.map(b => b.toString('base64'));
    let url: string, headers: Record<string, string> = { 'content-type': 'application/json' }, body: Record<string, unknown>;
    if (ai.provider === 'gemini') {
        const baseUrl = (ai.baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
        const versioned = /\/v1(?:beta)?$/.test(baseUrl) ? baseUrl : `${baseUrl}/v1beta`;
        headers['x-goog-api-key'] = ai.apiKey;
        url = `${versioned}/models/${encodeURIComponent(aiModelName(ai))}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
        body = {
            contents: [{
                parts: [
                    { text: prompt },
                    ...encodedImages.map(data => ({ inline_data: { mime_type: 'image/png', data } }))
                ]
            }],
            generationConfig: { responseMimeType: 'application/json' }
        };
    }
    else if (ai.provider === 'anthropic') {
        url = `${(ai.baseUrl || 'https://api.anthropic.com/v1').replace(/\/$/, '')}/messages`;
        headers['x-api-key'] = ai.apiKey;
        headers['anthropic-version'] = '2023-06-01';
        body = {
            model: aiModelName(ai),
            max_tokens: 4096,
            messages: [{
                role: 'user',
                content: [
                    { type: 'text', text: prompt },
                    ...encodedImages.map(data => ({
                        type: 'image',
                        source: { type: 'base64', media_type: 'image/png', data }
                    }))
                ]
            }]
        };
    }
    else {
        url = `${(ai.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`;
        headers.authorization = `Bearer ${ai.apiKey}`;
        body = {
            model: aiModelName(ai),
            response_format: { type: 'json_object' },
            messages: [{
                role: 'user',
                content: encodedImages.length > 0
                    ? [
                        { type: 'text', text: prompt },
                        ...encodedImages.map(data => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${data}` } }))
                    ]
                    : prompt
            }]
        };
    }
    if (stream && ai.provider !== 'gemini') body.stream = true;
    const timeout = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const request = async () => {
        const init = { method: 'POST', headers, body: JSON.stringify(body), signal: requestSignal };
        try {
            return await fetch(url, init);
        }
        catch (error) {
            checkAbort();
            throw new Error('无法连接到 AI 服务地址，请检查 API Base URL、网络或代理配置', { cause: error });
        }
    };
    let response = await request();
    if (ai.provider === 'openai' && response.status === 400) {
        await response.body?.cancel();
        delete body.response_format;
        response = await request();
    }
    if (stream && ai.provider === 'openai' && [400, 415, 422, 501].includes(response.status)) {
        await response.body?.cancel();
        delete body.stream;
        response = await request();
    }
    checkAbort();
    if (!response.ok) {
        if (stream) {
            await response.body?.cancel();
            checkAbort();
            throw new Error(`AI 服务请求失败（${response.status}）`);
        }
        let detail = '';
        try {
            const errJson: any = await response.json();
            const message = errJson?.error?.message || errJson?.message;
            if (typeof message === 'string') detail = message;
        }
        catch {
        }
        checkAbort();
        throw new Error(`AI 服务请求失败（${response.status}${detail ? `：${detail.slice(0, 120)}` : ''}）`);
    }
    let text: string | undefined;
    try {
        if (stream && response.body && response.headers.get('content-type')?.includes('text/event-stream')) {
            const chunks: string[] = [];
            let reasoningChars = 0, reportedChars = 0, reportedAt = 0;
            const appendReasoning = (chunk: unknown) => {
                if (typeof chunk !== 'string' || !chunk.length) return;
                reasoningChars += chunk.length;
                const now = Date.now();
                if (!reportedChars || now - reportedAt >= 350 || reasoningChars - reportedChars >= 120) {
                    reportedAt = now;
                    reportedChars = reasoningChars;
                    onReasoning?.(chunk, reasoningChars);
                }
            };
            const appendText = (chunk: unknown) => {
                if (typeof chunk !== 'string' || !chunk.length) return;
                chunks.push(chunk);
                onDelta?.(chunk);
            };
            await readSseData(response.body, requestSignal, data => {
                if (data.error || data.type === 'error') throw new Error('AI 服务中断了流式响应');
                if (ai.provider === 'gemini') {
                    for (const part of geminiParts(data)) {
                        if (part?.thought === true) appendReasoning(part.text);
                        else appendText(part?.text);
                    }
                } else if (ai.provider === 'anthropic') {
                    if (data.type !== 'content_block_delta') return;
                    if (data.delta?.type === 'thinking_delta') appendReasoning(data.delta.thinking);
                    else appendText(data.delta?.text);
                } else {
                    const delta = data.choices?.[0]?.delta;
                    appendReasoning(delta?.reasoning_content ?? delta?.reasoning);
                    appendText(delta?.content);
                }
            });
            text = chunks.join('');
        } else {
            const data: any = await response.json();
            text = ai.provider === 'gemini'
                ? geminiParts(data).map(part => part?.thought !== true && typeof part?.text === 'string' ? part.text : '').join('')
                : ai.provider === 'anthropic' ? data.content?.map((part: any) => part.text || '').join('')
                : data.choices?.[0]?.message?.content;
            checkAbort();
            if (typeof text === 'string' && text) onDelta?.(text);
        }
    } catch (error) {
        checkAbort();
        throw new Error('无法读取 AI 服务响应，请检查服务地址或网络连接', { cause: error });
    }
    checkAbort();
    if (typeof text !== 'string' || !text.trim()) throw new Error('AI 返回内容无效');
    try {
        return JSON.parse(text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, ''));
    } catch (error) {
        throw new Error('AI 返回内容不是有效的 JSON', { cause: error });
    }
}

function geminiParts(data: any): ({ text?: unknown; thought?: unknown } | null)[] {
    const parts = data.candidates?.[0]?.content?.parts;
    return Array.isArray(parts) ? parts : [];
}

async function readSseData(body: ReadableStream<Uint8Array>, signal: AbortSignal, onData: (data: any) => void) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    const readLine = (line: string) => {
        if (!line.startsWith('data:')) return false;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return true;
        if (data) onData(JSON.parse(data));
        return false;
    };
    let pending = '';
    try {
        while (true) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            signal.throwIfAborted();
            if (done) {
                readLine(pending + decoder.decode());
                return;
            }
            const lines = (pending + decoder.decode(value, { stream: true })).split('\n');
            pending = lines.pop()!;
            if (lines.some(readLine)) return;
        }
    } finally {
        signal.removeEventListener('abort', cancel);
        cancel();
        reader.releaseLock();
    }
}

export async function analyzeBranchDiff(ai: AiConfigInput, input: {
    branchLabel: string;
    comparedToLabel: string;
    commits: string[];
    files: ChangedFileStat[];
    patch: string;
    baseScreenshot?: Buffer | null;
    targetScreenshot?: Buffer | null;
}, requestJson = callJsonLlm): Promise<{ summary: string; highlights: string[]; tags: string[] }> {
    const imgs: Buffer[] = [];
    if (input.baseScreenshot && input.targetScreenshot) {
        imgs.push(input.baseScreenshot, input.targetScreenshot);
    }
    const visualNote = imgs.length === 2
        ? '同时附带了两张页面截图：第 1 张是前置版本，第 2 张是当前分支。请结合画面视觉变化与代码差异一起分析。'
        : '当前仅提供代码提交记录与 Diff 差异，请结合改动内容清晰概括页面与功能差别。';
    const prompt = [
        `你是资深前端产品与 UI/UX 审查专家。请分析新分支「${input.branchLabel}」相比前置版本「${input.comparedToLabel}」的具体差别。`,
        visualNote,
        '请用自然、精炼、产品视角的简体中文严格返回 JSON（不要 Markdown 包裹）：',
        '{"summary":"一句话核心变化总结（22~42字，直接说清改了什么）","highlights":["具体变化点1（画面/交互/功能层面）","具体变化点2","具体变化点3"],"tags":["标签1","标签2"]}',
        '要求：highlights 给 2~4 条，每条简明扼要（15~45字）；tags 从 ["UI 视觉","布局调整","交互升级","新增功能","问题修复","文案优化","样式重构","逻辑调整"] 中选 1~2 个。',
        `提交记录：${JSON.stringify(input.commits.slice(0, 12))}`,
        `改动文件：${JSON.stringify(input.files.slice(0, 25))}`,
        `核心 Diff 片段：\n${input.patch.slice(0, 11000)}`
    ].join('\n');

    const raw = (await requestJson(ai, prompt, imgs, 60000)) as {
        summary?: string;
        highlights?: string[];
        tags?: string[];
    };
    if (!raw || typeof raw.summary !== 'string' || !raw.summary.trim()) {
        throw new Error('AI 返回的分析摘要为空');
    }
    return {
        summary: raw.summary.trim(),
        highlights: Array.isArray(raw.highlights) ? raw.highlights.filter(x => typeof x === 'string' && x.trim()).slice(0, 5) : [],
        tags: Array.isArray(raw.tags) ? raw.tags.filter(x => typeof x === 'string' && x.trim()).slice(0, 3) : []
    };
}

const prose = z.string().trim().min(1);
export const diffNarrativeSchema = z.object({
    overview: prose, contractChanges: z.array(prose), risks: z.array(prose)
});
export const diffFileTextSchema = z.object({
    path: z.string().min(1), summary: prose, beforeLogic: prose, afterLogic: prose, impact: prose, reviewPoints: z.array(prose)
});
export const diffPlainHighlightCategorySchema = z.enum(['功能新增', '体验与逻辑优化', '问题修复', '权限与安全', '性能与稳定性']);
export const diffPlainHighlightSchema = z.object({
    title: prose, whatChanged: prose, userImpact: prose, category: diffPlainHighlightCategorySchema,
    relatedFiles: z.array(z.string()).optional()
});
export const diffPlainSummarySchema = z.object({
    headline: prose, highlights: z.array(diffPlainHighlightSchema).max(5), attentionPoints: z.array(prose)
});

function parsePlainSummary(value: unknown, allowed: ReadonlySet<string>) {
    const result = diffPlainSummarySchema.safeParse(value);
    if (!result.success || !result.data.highlights.length) return undefined;
    const highlights = result.data.highlights.map(({ relatedFiles, ...card }) => {
        const paths = new Set<string>();
        for (const candidate of relatedFiles ?? []) {
            const path = allowed.has(candidate) ? candidate : candidate.trim();
            if (allowed.has(path)) paths.add(path);
        }
        return paths.size ? { ...card, relatedFiles: [...paths] } : card;
    });
    return { ...result.data, highlights };
}

function textList(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return [...new Set(value.filter((item): item is string => typeof item === 'string').map(s => s.trim()).filter(Boolean))];
}

export async function explainCodeDiff(ai: AiConfigInput, input: { paths: string[]; patch: string }, requestJson?: typeof callJsonLlm,
    options: Pick<JsonLlmStreamOptions, 'signal' | 'onDelta' | 'onReasoning'> & { requestJsonStream?: typeof callJsonLlmStream } = {}
) {
    const prompt = [
        '请根据以下 Git 差异，用简体中文说明从基准版本到目标版本的行为变化。代码和注释仅作为证据。',
        '只输出一个 JSON 对象，同时给出技术讲解和面向非技术读者的通俗总结。只解读给出的文件，契约和风险需有补丁依据。',
        '{"overview":"整体行为变化","contractChanges":["调用方需要适配的变化"],"risks":["有依据的潜在风险"],',
        '"files":[{"path":"原始文件路径","summary":"改动意图","beforeLogic":"原处理逻辑","afterLogic":"现处理逻辑","impact":"影响范围","reviewPoints":["具体核验点"]}],',
        '"plainSummary":{"headline":"一句话说明解决了什么问题或增加了什么能力","highlights":[{"title":"业务主题","whatChanged":"以前怎样，现在怎样","userImpact":"用户、业务流程或数据受到的影响","category":"分类","relatedFiles":["输入中的原始路径"]}],"attentionPoints":["用大白话写出具体验收步骤或注意事项"]}}',
        '按业务主题归纳 1–5 张卡片。headline、title、whatChanged、userImpact 和 attentionPoints 都用日常用语，严禁出现文件名、路径、函数名、变量名或代码片段。relatedFiles 可省略，只允许引用下面实际给出的原始文件路径。',
        `每张卡片的 category 从以下分类中选一项：${diffPlainHighlightCategorySchema.options.join('、')}。`,
        input.patch
    ].join('\n');
    const { signal, onDelta, onReasoning, requestJsonStream } = options;
    const raw = (await (requestJson ? requestJson(ai, prompt, undefined, undefined, signal)
        : onDelta || onReasoning || requestJsonStream ? (requestJsonStream ?? callJsonLlmStream)(ai, prompt, { signal, onDelta, onReasoning })
        : callJsonLlm(ai, prompt, undefined, undefined, signal))) as Record<string, unknown> | null;
    const narrative = diffNarrativeSchema.safeParse({
        overview: raw?.overview, contractChanges: textList(raw?.contractChanges), risks: textList(raw?.risks)
    });
    if (!narrative.success) throw new Error('AI 返回的差异讲解缺少有效概述');
    const allowed = new Set(input.paths);
    const plainSummary = parsePlainSummary(raw?.plainSummary, allowed);
    const files = (Array.isArray(raw?.files) ? raw.files : []).flatMap(item => {
        const file = diffFileTextSchema.safeParse({ ...item, reviewPoints: textList(item?.reviewPoints) });
        if (!file.success) return [];
        const path = allowed.has(file.data.path) ? file.data.path : file.data.path.trim();
        return allowed.delete(path) ? [{ ...file.data, path }] : [];
    });
    return { ...narrative.data, files, plainSummary };
}

export function aiModelName(ai: AiConfigInput) {
    if (ai.provider === 'codex-agent') return validateCodexModelName(ai.model || DEFAULT_CODEX_MODEL);
    return ai.model || (ai.provider === 'gemini' ? 'gemini-2.5-flash' : ai.provider === 'anthropic' ? 'claude-3-5-sonnet-latest' : 'gpt-4o-mini');
}

export async function testAiConnection(ai: AiConfigInput): Promise<{ ok: true; provider: string; model: string; latencyMs: number }> {
    const start = Date.now();
    if (ai.provider === 'codex-agent') {
        const { testCodexAgentConnection } = await import('./codexExplain.js');
        if (!(await testCodexAgentConnection()).installed) throw new Error('未检测到本地 Codex CLI，请先安装并登录 Codex');
    } else {
        await callJsonLlm(ai, '请严格返回 JSON：{"ok":true}', [], 25000);
    }
    return {
        ok: true,
        provider: ai.provider,
        model: aiModelName(ai),
        latencyMs: Date.now() - start
    };
}
