import type { Hono } from 'hono';
import path from 'node:path';
import type { AppContext } from '../../context.js';
import { getBranchDiff, repoHash, git } from '../../git/tree.js';
import { discoverCompareTargets } from '../../git/routeFinder.js';

export function register(app: Hono, ctx: AppContext): void {
    app.post('/api/repo/select', async (c) => {
        const { repoPath } = await c.req.json();
        if (typeof repoPath !== 'string' || !repoPath)
            throw new Error('请输入仓库路径');
        const root = await git(path.resolve(repoPath), 'rev-parse', '--show-toplevel');
        ctx.bumpRepoGeneration();
        await ctx.pool.stopAll();
        ctx.pool.instances.clear();
        await ctx.store.select(root);
        const full = await ctx.tree();
        ctx.emit('repo:update', full);
        return c.json(full);
    });
    app.get('/api/repo/tree', async (c) => c.json(await ctx.tree(true, c.req.query('refresh') === '1')));
    app.get('/api/repo/diff', async (c) => c.json(await getBranchDiff(await ctx.repo(), c.req.query('base') || '', c.req.query('target') || '', c.req.query('file'))));
    app.get('/api/repo/compare-targets', async (c) => {
        const r = await ctx.repo();
        const cfg = (await ctx.store.public()).repoConfig;
        const baseRef = c.req.query('base') || cfg.baseBranch || 'main';
        const targetRef = c.req.query('target') || '__working__';
        const [found, hasSavedSession] = await Promise.all([
            discoverCompareTargets(r, baseRef, targetRef, cfg.devCommand),
            ctx.sessionStore.hasSession(repoHash(r))
        ]);
        return c.json({
            baseRef,
            targetRef,
            ...found,
            hasSavedSession
        });
    });
}
