import type { Hono } from 'hono';
import path from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { getBranchDiff, repoHash, git } from '../../git/tree.js';
import { discoverCompareTargets } from '../../git/routeFinder.js';
import { explainBranchDiff } from '../../ai/diffExplain.js';
import { explainSpotlightDiff } from '../../ai/spotlightExplain.js';
import { buildDshWorkspaceChronicle, buildProjectChronicle } from '../../ai/projectChronicle.js';
import { getChronicleExecutionTrace, listRepoTraceSessions } from '../../ai/executionTrace.js';
import { parsePickedElements, resolvePickedSources } from '../../agent/pickedElement.js';
import { parseOptionalBoolean, readJsonObjectBody } from '../body.js';
import { HttpError } from '../errors.js';
import { deleteBranchReport, listResolvedBranchReports, resolveBranchReport, saveBranchReport } from '../../store/branchReportStore.js';
import { deleteStoredAgentChronicle, saveAgentChronicle } from '../../store/chronicleStore.js';
import type { DshActiveContext } from '../../types.js';

const traceSources = new Set(['dsh', 'codex', 'branch-lens-task', 'git']);

const clippedString = (limit: number) => z.string().transform(value => value.slice(0, limit));
const spotlightStyle = clippedString(160).optional();
const spotlightElement = z.strictObject({
    tag: clippedString(40),
    text: clippedString(260),
    x: z.number().optional(),
    y: z.number().optional(),
    w: z.number().optional(),
    h: z.number().optional(),
    bg: spotlightStyle,
    color: spotlightStyle,
    fontSize: spotlightStyle,
    fontWeight: spotlightStyle,
    fontFamily: clippedString(120).optional(),
    borderRadius: spotlightStyle,
    borderColor: spotlightStyle,
    padding: spotlightStyle,
    selector: clippedString(360).optional()
}).nullish();
const spotlightBody = z.strictObject({
    baseRef: z.string().trim().min(1),
    targetRef: z.string().trim().min(1),
    route: z.string().trim().min(1).transform(value => value.slice(0, 2048)).default('/'),
    spotId: z.number().int().positive(),
    kind: z.enum(['added', 'removed', 'changed', 'style']),
    label: clippedString(200),
    sideClicked: z.enum(['a', 'b']),
    elementA: spotlightElement,
    elementB: spotlightElement
});

export function register(app: Hono, ctx: AppContext): void {
    const traceWorkspace = async () => {
        const active = await ctx.activeWorkspace();
        return {
            repo: active.repoPath,
            workspaceOnly: !active.hasGitCommits,
            activeDshSessionId: active.hasGitCommits ? undefined : active.dshContext?.sessionId
        };
    };

    app.post('/api/repo/select', async (c) => {
        const { repoPath } = await readJsonObjectBody(c.req);
        if (typeof repoPath !== 'string' || !repoPath)
            throw new HttpError(400, '请输入仓库路径');
        let root: string;
        try {
            root = await git(path.resolve(repoPath), 'rev-parse', '--show-toplevel');
        }
        catch (error) {
            if ((error as { code?: number }).code !== 128) throw error;
            throw new HttpError(400, '指定路径不是有效的 Git 仓库');
        }
        return c.json(await ctx.selectRepo(root));
    });
    app.post('/api/repo/dsh-context', async c => {
        const body = await readJsonObjectBody(c.req);
        const input: DshActiveContext = {};
        for (const key of ['sessionId', 'sessionTitle', 'workspaceId', 'workspaceTitle', 'cwd'] as const) {
            const value = body[key];
            if (value === undefined) continue;
            if (typeof value !== 'string') throw new HttpError(400, `参数 ${key} 必须为字符串`);
            input[key] = value;
        }
        if (input.cwd !== undefined) {
            const invalid = () => new HttpError(400, 'cwd 必须是存在的绝对目录路径');
            if (!path.isAbsolute(input.cwd) || input.cwd.includes('\0')) throw invalid();
            try {
                input.cwd = await realpath(input.cwd);
                if (!(await stat(input.cwd)).isDirectory()) throw invalid();
            } catch (error) {
                if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw invalid();
                throw error;
            }
        }
        const tree = await ctx.setDshContext(input);
        return c.json({ ok: true, isGitRepo: tree.isGitRepo, hasGitCommits: tree.hasGitCommits, tree });
    });
    app.get('/api/repo/tree', async (c) => c.json(await ctx.tree(true, c.req.query('refresh') === '1')));
    app.get('/api/repo/chronicle/traces', async c => {
        const workspace = await traceWorkspace();
        return c.json(await listRepoTraceSessions(workspace.repo, ctx.taskStore, workspace));
    });
    app.get('/api/repo/chronicle/trace', async c => {
        const { source, sessionId, taskId, nodeId, turnIndex: rawIndex } = c.req.query();
        if (source !== undefined && !traceSources.has(source)) throw new HttpError(400, '无效的执行轨迹来源');
        const turnIndex = rawIndex === undefined ? undefined : Number(rawIndex);
        if (rawIndex !== undefined && (!/^[1-9]\d*$/.test(rawIndex) || !Number.isSafeInteger(turnIndex))) {
            throw new HttpError(400, 'turnIndex 必须为正整数');
        }
        const workspace = await traceWorkspace();
        const baseBranch = !workspace.workspaceOnly && nodeId?.startsWith('branch:') ?
            (await ctx.store.read()).repoConfigs[workspace.repo]?.baseBranch : undefined;
        return c.json(await getChronicleExecutionTrace(workspace.repo, ctx.taskStore, { source, sessionId, taskId, nodeId, turnIndex }, {
            ...workspace, baseBranch
        }));
    });
    app.get('/api/repo/chronicle', async c => {
        const granularity = c.req.query('granularity') ?? 'commit';
        if (granularity !== 'commit' && granularity !== 'branch' && granularity !== 'requirement') {
            throw new HttpError(400, '历程粒度必须为 branch、requirement 或 commit');
        }
        const { repoPath: root, hasGitCommits, dshContext } = await ctx.activeWorkspace();
        const refresh = c.req.query('refresh') === '1';
        const options = {
            asyncEnrich: !refresh,
            signal: ctx.chronicleSignal,
            onEnriched: (repoPath: string, view: typeof granularity) =>
                ctx.emit('chronicle:update', { repoHash: repoHash(repoPath), granularity: view })
        };
        return c.json(await (hasGitCommits ? buildProjectChronicle(root, ctx.store, ctx.taskStore, refresh, granularity, options) :
            buildDshWorkspaceChronicle(root, dshContext, ctx.store, refresh, options)));
    });
    app.post('/api/repo/chronicle', async c => {
        const root = await ctx.repo();
        const body = await readJsonObjectBody(c.req);
        const chronicle = await saveAgentChronicle(root, { ...body, source: 'http' });
        await ctx.publishChronicleUpdate(root);
        return c.json({ ok: true, chronicle }, 201);
    });
    app.delete('/api/repo/chronicle', async c => {
        const root = await ctx.repo();
        const deleted = await deleteStoredAgentChronicle(root);
        await ctx.publishChronicleUpdate(root);
        return c.json({ ok: true, deleted });
    });
    app.get('/api/repo/branch-reports', async c => {
        const { repoPath: root, hasGitCommits } = await ctx.activeWorkspace();
        if (!hasGitCommits) return c.json({ reports: [] });
        const ref = c.req.query('ref');
        if (ref !== undefined) return c.json(await resolveBranchReport(root, ref));
        const heads = await git(root, 'for-each-ref', '--format=%(refname:lstrip=2)%00%(objectname)', 'refs/heads');
        const branches = heads.split('\n').filter(Boolean).map(line => {
            const [ref, sha] = line.split('\0');
            return { ref, sha };
        });
        return c.json({ reports: await listResolvedBranchReports(root, [{ ref: '__working__' }, ...branches]) });
    });
    app.post('/api/repo/branch-reports', async c => {
        const root = await ctx.repo();
        const report = await saveBranchReport(root, await readJsonObjectBody(c.req));
        await ctx.publishReportUpdate(root, report.ref);
        return c.json({ ok: true, report }, 201);
    });
    app.delete('/api/repo/branch-reports', async c => {
        const root = await ctx.repo();
        await deleteBranchReport(root, c.req.query('ref'));
        await ctx.publishReportUpdate(root);
        return c.json({ ok: true });
    });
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
    app.post('/api/repo/spotlight-explain', async c => {
        const { refresh, ...body } = await readJsonObjectBody(c.req);
        const parsed = spotlightBody.safeParse(body);
        if (!parsed.success) {
            const issue = parsed.error.issues[0];
            const field = issue.path.join('.') || '请求体';
            throw new HttpError(400, issue.code === 'unrecognized_keys' ? `${field} 包含未定义字段` : `参数 ${field} 无效`);
        }
        const forceRefresh = parseOptionalBoolean(refresh, 'refresh');
        return c.json(await explainSpotlightDiff(await ctx.repo(), { ...parsed.data, refresh: forceRefresh }, ctx.store));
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
