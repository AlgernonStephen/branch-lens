import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { cleanRepoWorktrees } from '../../git/worktree.js';
import { withRepoLock } from '../../core/repoLock.js';

export function register(app: Hono, ctx: AppContext): void {
    app.get('/api/instances', c => c.json(Object.fromEntries(ctx.pool.instances)));
    app.post('/api/instances/start', async (c) => {
        const body = await c.req.json();
        if (typeof body.ref !== 'string')
            throw new Error('请输入分支');
        ctx.pool.selectParentOrigin(c.req.header('origin'));
        return c.json(await ctx.pool.start(await ctx.repo(), body.ref, { ...body, config: (await ctx.store.public()).repoConfig }));
    });
    app.post('/api/instances/stop', async (c) => {
        const b = await c.req.json();
        const refs = b.all ? [...ctx.pool.instances.keys()] : b.ref ? [b.ref] : [];
        await Promise.all(refs.map((r: string) => ctx.pool.stop(r)));
        return c.json({ stopped: refs });
    });
    app.post('/api/worktrees/clean', async (c) => {
        const r = await ctx.repo();
        const cleaned = await withRepoLock(r, async () => {
            await ctx.pool.stopAll();
            return cleanRepoWorktrees(r);
        });
        return c.json({ cleaned });
    });
}
