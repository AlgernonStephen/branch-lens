import type { HonoRequest } from 'hono';
import type { z } from 'zod';
import { HttpError } from './errors.js';

export function isJsonContentType(contentType: string | undefined): boolean {
    return contentType?.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}

export async function hasRequestBody(req: HonoRequest): Promise<boolean> {
    const size = req.header('content-length');
    if (size !== undefined) return Number(size) > 0;
    // 只探测是否有字节，保留空请求体供后续处理。
    const reader = req.raw.clone().body?.getReader();
    if (!reader) return false;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return false;
            if (value.byteLength > 0) return true;
        }
    }
    finally {
        // 原始流和探测流共享源，取消探测流无需等待原始流读取完毕。
        void reader.cancel().catch(() => {});
    }
}

const defaultMaxBytes = 2 * 1024 * 1024;

async function readLimitedBody(req: HonoRequest, maxBytes: number): Promise<string> {
    const tooLarge = () => new HttpError(413, `请求体过大，单次请求不能超过 ${maxBytes} 字节`);
    if (Number(req.header('content-length')) > maxBytes) throw tooLarge();
    const reader = req.raw.body?.getReader();
    if (!reader) return '';
    const decoder = new TextDecoder();
    let size = 0;
    let raw = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return raw + decoder.decode();
            size += value.byteLength;
            if (size > maxBytes) {
                void reader.cancel().catch(() => {});
                throw tooLarge();
            }
            raw += decoder.decode(value, { stream: true });
        }
    }
    finally {
        reader.releaseLock();
    }
}

export async function readJsonObjectBody(req: HonoRequest, allowEmpty = false, maxBytes = defaultMaxBytes): Promise<Record<string, unknown>> {
    const raw = await readLimitedBody(req, maxBytes);
    if (allowEmpty && !raw.trim()) return {};
    let body: unknown;
    try {
        body = JSON.parse(raw);
    }
    catch {
        throw new HttpError(400, '请求体必须为合法的 JSON 对象');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new HttpError(400, '请求体必须为 JSON 对象');
    }
    return body as Record<string, unknown>;
}

export function parseOptionalRefs(value: unknown): string[] | undefined {
    if (value === undefined) return;
    if (!Array.isArray(value) || value.some(ref => typeof ref !== 'string' || !ref.trim())) {
        throw new HttpError(400, '参数 refs 必须为非空分支名称组成的字符串数组');
    }
    return value;
}

export function parseOptionalPreviewOptions(body: Record<string, unknown>) {
    const { route, width, height } = body;
    if (route !== undefined && typeof route !== 'string') throw new HttpError(400, '参数 route 必须为字符串');
    if (width !== undefined && (typeof width !== 'number' || !Number.isInteger(width) || width <= 0))
        throw new HttpError(400, '参数 width 必须为正整数');
    if (height !== undefined && (typeof height !== 'number' || !Number.isInteger(height) || height <= 0))
        throw new HttpError(400, '参数 height 必须为正整数');
    return { route, width, height };
}

export function parseOptionalBoolean(value: unknown, fieldName: string): boolean {
    if (value === undefined)
        return false;
    if (typeof value === 'boolean')
        return value;
    throw new HttpError(400, `参数 ${fieldName} 必须为布尔值（true 或 false）`);
}

export function parseBody<T>(schema: z.ZodType<T>, body: Record<string, unknown>): T {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const field = issue.path.join('.') || '请求体';
        throw new HttpError(400, issue.code === 'unrecognized_keys' ? `${field} 包含未定义字段` : `参数 ${field} 无效`);
    }
    return parsed.data;
}
