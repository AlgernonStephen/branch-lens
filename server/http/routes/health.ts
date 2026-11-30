import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { dataHome } from '../../store/configStore.js';
import type { HealthResponse } from '../../types.js';
import { API_LEVEL, APP_VERSION } from '../../version.js';
import { readJsonObjectBody } from '../body.js';
import { HttpError } from '../errors.js';

export async function buildHealthResponse(ctx: Pick<AppContext, 'store' | 'serverPort' | 'startedAt' | 'host'>): Promise<HealthResponse> {
    const { activeRepoPath } = await ctx.store.read();
    return {
        ok: true,
        name: 'branch-lens',
        version: APP_VERSION,
        pid: process.pid,
        port: ctx.serverPort,
        startedAt: ctx.startedAt,
        dataHome: dataHome(),
        activeRepoPath,
        apiLevel: API_LEVEL,
        host: ctx.host
    };
}

export function register(app: Hono, ctx: AppContext): void {
    app.get('/api/health', async c => c.json(await buildHealthResponse(ctx)));
    app.post('/api/dsh/register-origin', async c => {
        const { origin } = await readJsonObjectBody(c.req);
        if (typeof origin !== 'string') throw new HttpError(400, '参数 origin 必须为字符串');
        return c.json({ ok: true, ...ctx.registerParentOrigin(origin) });
    });
}
