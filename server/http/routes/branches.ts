import { parseOptionalBoolean, readJsonObjectBody } from '../body.js';
import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import {
    deleteBranch,
    listStaleBranches,
    planBranchDelete,
    undoBranchDelete,
    validateBranchRef
} from '../../git/hygiene.js';
import { HttpError } from '../errors.js';

function parsePositiveNumberQuery(raw: string | undefined, defaultValue: number, name: string, integerOnly: boolean): number {
    if (raw === undefined || raw === '')
        return defaultValue;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0 || (integerOnly && !Number.isInteger(value))) {
        throw new HttpError(400, integerOnly ? `${name} 参数必须为正整数` : `${name} 参数必须为大于 0 的数字`);
    }
    return value;
}

export function register(app: Hono, ctx: AppContext): void {
    const emitFreshTree = async () => {
        const fresh = await ctx.tree(false, true);
        ctx.emit('repo:update', fresh);
    };

    app.get('/api/branches/stale', async (c) => {
        const r = await ctx.repo();
        const cfg = (await ctx.store.public()).repoConfig;
        const days = parsePositiveNumberQuery(c.req.query('days'), 30, 'days', false);
        const behind = parsePositiveNumberQuery(c.req.query('behind'), 50, 'behind', true);
        return c.json(await listStaleBranches(r, {
            days,
            behind,
            baseBranchOverride: cfg.baseBranch
        }));
    });

    app.get('/api/branches/:ref/delete-plan', async (c) => {
        const ref = c.req.param('ref');
        const r = await ctx.repo();
        const cfg = (await ctx.store.public()).repoConfig;
        return c.json(await planBranchDelete(r, ref, {
            pool: ctx.pool,
            baseBranchOverride: cfg.baseBranch
        }));
    });

    app.post('/api/branches/delete', async (c) => {
        const body = await readJsonObjectBody(c.req);
        const ref = validateBranchRef(body.ref);
        const deleteRemote = parseOptionalBoolean(body.deleteRemote, 'deleteRemote');
        const force = parseOptionalBoolean(body.force, 'force');
        const r = await ctx.repo();
        const cfg = (await ctx.store.public()).repoConfig;
        return c.json(await deleteBranch(
            r,
            {
                ref,
                deleteRemote,
                force
            },
            {
                pool: ctx.pool,
                baseBranchOverride: cfg.baseBranch,
                onRepoMutated: emitFreshTree
            }
        ));
    });

    app.post('/api/branches/undo-delete', async (c) => {
        const body = await readJsonObjectBody(c.req);
        const r = await ctx.repo();
        return c.json(await undoBranchDelete(r, body.undoToken, {
            onRepoMutated: emitFreshTree
        }));
    });
}
