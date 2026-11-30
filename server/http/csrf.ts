import type { Hono } from 'hono';
import type { ParentOriginsSource } from '../runner/proxy.js';
import { hasRequestBody, isJsonContentType } from './body.js';

const writeMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function registerWriteProtection(app: Hono, allowedParentOrigins: ParentOriginsSource): void {
    app.use('/api/*', async (c, next) => {
        if (!writeMethods.has(c.req.method) || c.req.path === '/api/mcp' || c.req.path.startsWith('/api/mcp/')) {
            return next();
        }
        const origin = c.req.header('origin');
        const site = c.req.header('sec-fetch-site');
        const registeringOrigin = c.req.path === '/api/dsh/register-origin';
        const origins = typeof allowedParentOrigins === 'function' ? allowedParentOrigins() : allowedParentOrigins;
        const allowedOrigin = origin !== undefined && origins.some(o => o === origin || new URL(o).origin === origin);
        if ((origin !== undefined && !allowedOrigin) ||
            (registeringOrigin && site === 'cross-site') ||
            (site !== undefined && site !== 'same-origin' && site !== 'none' && !allowedOrigin)) {
            return c.json({ error: '拒绝跨站来源的写操作请求' }, 403);
        }
        const contentType = c.req.header('content-type');
        if (!isJsonContentType(contentType) &&
            (registeringOrigin || (origin !== undefined && contentType !== undefined) || await hasRequestBody(c.req))) {
            return c.json({ error: '写操作请求必须使用 application/json 格式' }, 415);
        }
        return next();
    });
}
