import type { HonoRequest } from 'hono';
import { HttpError } from './errors.js';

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
