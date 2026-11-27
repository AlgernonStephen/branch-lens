import type { Hono } from 'hono';
import path from 'node:path';
import type { AppContext } from '../../context.js';
import { getBranchDiff, repoHash, git } from '../../git/tree.js';
import { discoverCompareTargets } from '../../git/routeFinder.js';
import { explainBranchDiff } from '../../ai/diffExplain.js';
import { parsePickedElements, resolvePickedSources } from '../../agent/pickedElement.js';
import { parseOptionalBoolean, readJsonObjectBody } from '../body.js';
import { HttpError } from '../errors.js';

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
        const cfg = (await ctx.store.read()).repoConfigs[r] ?? {};
        const baseRef = c.req.query('base') || cfg.baseBranch || 'main';
        const targetRef = c.req.query('target') || '__working__';
        const [found, hasSavedSession] = await Promise.all([
            discoverCompareTargets(r, baseRef, targetRef, cfg),
            ctx.sessionStore.hasSession(repoHash(r))
        ]);
        return c.json({
            baseRef,
            targetRef,
            ...found,
            hasSavedSession,
            mockAuthEnabled: !!cfg.auth?.mockAuthEnabled
        });
    });
    app.post('/api/repo/diff-explain', async (c) => {
        const { baseRef, targetRef, forceRefresh } = await readJsonObjectBody(c.req);
        if (typeof baseRef !== 'string' || !baseRef.trim() || typeof targetRef !== 'string' || !targetRef.trim()) {
            throw new HttpError(400, 'baseRef 和 targetRef 必须为非空字符串');
        }
        const refresh = parseOptionalBoolean(forceRefresh, 'forceRefresh');
        return c.json(await explainBranchDiff(await ctx.repo(), baseRef, targetRef, ctx.store, refresh));
    });
    app.post('/api/repo/sanitize-picked-elements', async (c) => {
        const { ref, instanceId, elements } = await readJsonObjectBody(c.req);
        if (ref !== undefined && typeof ref !== 'string') throw new HttpError(400, 'ref 必须为字符串');
        if (instanceId !== undefined && (typeof instanceId !== 'string' || !instanceId.trim())) {
            throw new HttpError(400, 'instanceId 必须为非空字符串');
        }
        if (!Array.isArray(elements)) throw new HttpError(400, 'elements 必须为数组');

        const repo = await ctx.repo();
        const targetRef = ref?.trim() ?? '';
        const inst = ctx.pool.instances.get(targetRef);
        const match = inst?.status === 'ready' && (instanceId === undefined || inst.id === instanceId.trim());
        const root = (match && inst.worktreePath) || (targetRef === '__working__' ? repo : undefined);
        return c.json({ elements: await resolvePickedSources(parsePickedElements(elements), root) });
    });
}
