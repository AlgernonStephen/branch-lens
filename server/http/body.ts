import type { HonoRequest } from 'hono';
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

export async function readJsonObjectBody(req: HonoRequest, allowEmpty = false): Promise<Record<string, unknown>> {
    const raw = await req.text();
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

export function parseOptionalBoolean(value: unknown, fieldName: string): boolean {
    if (value === undefined)
        return false;
    if (typeof value === 'boolean')
        return value;
    throw new HttpError(400, `参数 ${fieldName} 必须为布尔值（true 或 false）`);
}
