import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { readJsonObjectBody } from '../body.js';

export function register(app: Hono, ctx: AppContext): void {
    app.get('/api/health', async (c) => c.json({
        ok: true,
        version: '0.1.0',
        activeRepoPath: (await ctx.store.public()).activeRepoPath
    }));
    app.get('/api/config', async (c) => c.json(await ctx.store.public()));
    app.put('/api/config', async (c) => c.json(await ctx.store.update(await readJsonObjectBody(c.req))));
}
