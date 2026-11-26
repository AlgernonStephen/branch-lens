import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { repoHash } from '../../git/tree.js';

export function register(app: Hono, ctx: AppContext): void {
    app.get('/api/repo/session', async (c) => {
        const r = await ctx.repo();
        const hash = repoHash(r);
        const [hasSession, session] = await Promise.all([
            ctx.sessionStore.hasSession(hash),
            ctx.sessionStore.get(hash)
        ]);
        return c.json({ hasSession, session });
    });
    app.post('/api/repo/session', async (c) => {
        const r = await ctx.repo();
        const body = await c.req.json().catch(() => ({}));
        const hash = repoHash(r);
        const session = await ctx.sessionStore.mergeStorage(hash, {
            localStorage: body.localStorage,
            sessionStorage: body.sessionStorage,
            cookies: body.cookies
        });
        return c.json({ hasSession: await ctx.sessionStore.hasSession(hash), session });
    });
    app.delete('/api/repo/session', async (c) => {
        const r = await ctx.repo();
        await ctx.sessionStore.clear(repoHash(r));
        return c.json({ hasSession: false });
    });
}
