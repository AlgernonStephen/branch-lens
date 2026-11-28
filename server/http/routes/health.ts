import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { dataHome } from '../../store/configStore.js';
import type { HealthResponse } from '../../types.js';
import { API_LEVEL, APP_VERSION } from '../../version.js';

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
}
