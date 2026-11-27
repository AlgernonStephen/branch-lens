import type { Hono } from 'hono';
import path from 'node:path';
import type { AppContext } from '../../context.js';
import { getBranchDiff, repoHash, git } from '../../git/tree.js';
import { discoverCompareTargets } from '../../git/routeFinder.js';
import { sanitizePickedElements } from '../../agent/pickedElement.js';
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
    app.post('/api/repo/sanitize-picked-elements', async (c) => {
        const body = await c.req.json().catch(() => null);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new HttpError(400, '请求体必须为合法的 JSON 对象');
        }
        const record = body as Record<string, unknown>;
        if (!Array.isArray(record.elements)) {
            throw new HttpError(400, 'elements 必须为数组');
        }
        const ref = typeof record.ref === 'string' ? record.ref.trim() : '';
        const root = await git(await ctx.repo(), 'rev-parse', '--show-toplevel');
        const inst = ref ? ctx.pool.instances.get(ref) : undefined;
        // 优先使用对应分支已就绪预览实例的 worktree 作为单一校验根，无实例时回退仓库根目录
        const validationRoot = inst?.status === 'ready' && inst.worktreePath
            ? inst.worktreePath
            : root;
        const elements = await sanitizePickedElements(record.elements, [validationRoot]);
        return c.json({ elements });
    });
}
