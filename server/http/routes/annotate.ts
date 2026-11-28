import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { repoHash } from '../../git/tree.js';
import { annotate } from '../../ai/annotate.js';
import { testAiConnection } from '../../ai/providers.js';
import { runResponsiveMatrix } from '../../ai/responsiveMatrix.js';
import { readJsonObjectBody } from '../body.js';

export function register(app: Hono, ctx: AppContext): void {
    app.post('/api/annotate', async (c) => {
        const input = await c.req.json();
        const r = await ctx.repo();
        const session = await ctx.sessionStore.get(repoHash(r));
        return c.json(await annotate(r, ctx.pool, ctx.store, input, message => ctx.emit('ai:progress', { message }), session));
    });
    app.post('/api/annotate/matrix', async (c) => {
        const body = await readJsonObjectBody(c.req);
        const r = await ctx.repo();
        const session = await ctx.sessionStore.get(repoHash(r));
        return c.json(await runResponsiveMatrix(r, ctx.pool, ctx.store, body, message => ctx.emit('ai:progress', { message }), session));
    });
    app.post('/api/ai/test', async (c) => {
        const body = await c.req.json().catch(() => ({}));
        const effective = await ctx.store.effectiveAi();
        const provider = body.provider || effective.provider;
        let model = body.model ?? (provider === 'codex-agent' && effective.provider !== provider ? undefined : effective.model);
        if (provider === 'codex-agent' && !model) model = (await ctx.store.effectiveAgent()).codexModel;
        const probe = {
            provider,
            baseUrl: body.baseUrl !== undefined ? body.baseUrl : effective.baseUrl,
            model,
            apiKey: body.apiKey && !/^\S*\*+\S*$/.test(body.apiKey) ? body.apiKey : effective.apiKey
        };
        return c.json(await testAiConnection(probe));
    });
}
