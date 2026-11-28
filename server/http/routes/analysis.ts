import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';

export function register(app: Hono, ctx: AppContext): void {
    app.post('/api/branches/analyze', async (c) => {
        const gen = ctx.getRepoGeneration();
        const input = await c.req.json().catch(() => ({}));
        const r = await ctx.repo(), t = await ctx.tree(false);
        const targetRefs: string[] = Array.isArray(input.refs) && input.refs.length > 0
            ? input.refs
            : t.branches.filter(b => !b.isBase).map(b => b.ref);
        const forceRefresh = !!input.forceRefresh;
        const results = await ctx.runAnalysisBatch(r, t, targetRefs, forceRefresh, gen);
        return c.json(results);
    });
}
