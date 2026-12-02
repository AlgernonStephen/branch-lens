import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { dataHome } from '../../store/configStore.js';
import { APP_VERSION } from '../../version.js';
import { readJsonObjectBody } from '../body.js';

export function register(app: Hono, ctx: AppContext): void {
    const runtime = { host: ctx.host, version: APP_VERSION, dataHome: dataHome(), port: ctx.serverPort };
    app.get('/api/config', async (c) => c.json({ ...await ctx.store.getPublicConfig(), ...runtime }));
    app.put('/api/config', async c => {
        const body = await readJsonObjectBody(c.req);
        const config = await ctx.withWorkspaceLock(async () => {
            const previous = await ctx.store.getRepoConfig();
            const next = await ctx.store.update(body);
            if (previous.baseBranch !== next.repoConfig.baseBranch) ctx.invalidateRepoCache(next.activeRepoPath ?? undefined);
            const prewarm = Boolean(next.repoConfig.prewarmAllBranches);
            if (next.activeRepoPath && (Boolean(previous.prewarmAllBranches) !== prewarm ||
                (prewarm && previous.installCommand !== next.repoConfig.installCommand))) {
                if (prewarm) ctx.pool.schedulePrewarm(next.activeRepoPath, next.repoConfig);
                else await ctx.pool.cancelPrewarm(next.activeRepoPath, next.repoConfig);
            }
            return next;
        });
        return c.json({ ...config, ...runtime });
    });
}
