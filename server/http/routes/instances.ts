import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { cleanRepoWorktreesUnlocked, sweepRepoTrash } from '../../git/worktree.js';
import { withRepoLock } from '../../core/repoLock.js';
import { parseOptionalBoolean, readJsonObjectBody } from '../body.js';
import { HttpError } from '../errors.js';

export function register(app: Hono, ctx: AppContext): void {
    app.get('/api/instances', c => c.json(Object.fromEntries(ctx.pool.instances)));
    app.post('/api/instances/start', async (c) => {
        const { ref, sha, label, waitReady } = await readJsonObjectBody(c.req);
        if (typeof ref !== 'string' || !ref.trim()) throw new HttpError(400, '请输入分支');
        if (sha !== undefined && typeof sha !== 'string') throw new HttpError(400, '提交标识必须为字符串');
        if (label !== undefined && typeof label !== 'string') throw new HttpError(400, '预览名称必须为字符串');
        const r = await ctx.repo();
        return c.json(await ctx.pool.start(r, ref, {
            sha, label, waitReady: parseOptionalBoolean(waitReady, 'waitReady'), config: await ctx.store.getRepoConfig(r)
        }));
    });
    app.post('/api/instances/stop', async (c) => {
        const { ref, all } = await readJsonObjectBody(c.req);
        if (ref !== undefined && typeof ref !== 'string') throw new HttpError(400, '分支必须为字符串');
        const refs = parseOptionalBoolean(all, 'all') ? [...ctx.pool.instances.keys()] : ref ? [ref] : [];
        await Promise.all(refs.map(r => ctx.pool.stop(r)));
        return c.json({ stopped: refs });
    });
    app.post('/api/worktrees/clean', async (c) => {
        const r = await ctx.repo();
        const cancelled = ctx.pool.cancelPrewarm(r);
        try {
            const cleaned = await withRepoLock(r, async () => {
                await cancelled;
                await ctx.pool.stopAllUnlocked();
                const count = await cleanRepoWorktreesUnlocked(r);
                ctx.pool.resetWorktreeSlots(r);
                return count;
            });
            return c.json({ cleaned });
        } finally {
            void sweepRepoTrash(r);
        }
    });
}
