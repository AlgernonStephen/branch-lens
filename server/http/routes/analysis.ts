import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { parseOptionalBoolean, parseOptionalRefs, readJsonObjectBody } from '../body.js';

export function register(app: Hono, ctx: AppContext): void {
    app.post('/api/branches/analyze', async (c) => {
        const gen = ctx.getRepoGeneration();
        const input = await readJsonObjectBody(c.req, true);
        const refs = parseOptionalRefs(input.refs);
        const forceRefresh = parseOptionalBoolean(input.forceRefresh, 'forceRefresh');
        const r = await ctx.repo(), t = await ctx.tree(false);
        const targetRefs = refs?.length
            ? refs
            : t.branches.filter(b => !b.isBase).map(b => b.ref);
        const results = await ctx.runAnalysisBatch(r, t, targetRefs, forceRefresh, gen);
        return c.json(results);
    });
}
