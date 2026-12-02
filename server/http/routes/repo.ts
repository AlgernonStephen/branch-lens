import type { Context, Hono, HonoRequest } from 'hono';
import { streamSSE } from 'hono/streaming';
import path from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { getBranchDiff, repoHash, git, validRef } from '../../git/tree.js';
import { discoverCompareTargets } from '../../git/routeFinder.js';
import { explainBranchDiff, peekBranchDiffExplain, preloadBranchDiffExplain } from '../../ai/diffExplain.js';
import { explainSpotlightDiff, peekSpotlightExplainStatus, preloadSpotlightBatch } from '../../ai/spotlightExplain.js';
import { cancelBackgroundFlights, cancelScopedFlights, type AiFlightOptions } from '../../ai/aiStreamFlight.js';
import { buildDshWorkspaceChronicle, buildProjectChronicle } from '../../ai/projectChronicle.js';
import { getChronicleExecutionTrace, listRepoTraceSessions } from '../../ai/executionTrace.js';
import { parsePickedElements, resolvePickedSources } from '../../agent/pickedElement.js';
import { parseBody, parseOptionalBoolean, readJsonObjectBody } from '../body.js';
import { compareRefs, spotlightRoute, spotlightItem, spotlightSpots } from '../spotlightBody.js';
import { HttpError } from '../errors.js';
import { emptyDepsPrewarmStatus } from '../../runner/pool.js';
import { deleteBranchReport, listResolvedBranchReports, resolveBranchReport, saveBranchReport } from '../../store/branchReportStore.js';
import { deleteStoredAgentChronicle, saveAgentChronicle } from '../../store/chronicleStore.js';
import type { AiPreloadStatusResponse, DiffExplanationResult, DshActiveContext, ProjectChronicle, SpotlightExplainResponse } from '../../types.js';
import { LOCAL_SESSION_SOURCES } from '../../types.js';

const traceSources = new Set([...LOCAL_SESSION_SOURCES, 'branch-lens-task', 'git']);

function trimChronicleText(value: string, limit: number) {
    if (value.length <= limit) return value;
    let chars = 0, end = 0;
    for (const char of value) {
        if (chars++ === limit) return value.slice(0, end) + '…';
        end += char.length;
    }
    return value;
}

function compactChronicle(result: ProjectChronicle): ProjectChronicle {
    return { ...result, fullMarkdown: '', nodes: result.nodes.map(node => {
        const { requirementOrigin, requirementMeta, evidence, summary } = node;
        return {
            ...node, requirementOrigin: trimChronicleText(requirementOrigin, 1200),
            requirementMeta: requirementMeta && {
                ...requirementMeta,
                userPrompt: requirementMeta.userPrompt === requirementOrigin ? '' : trimChronicleText(requirementMeta.userPrompt, 1200),
                outcomeSummary: requirementMeta.outcomeSummary === summary ? undefined : requirementMeta.outcomeSummary
            },
            evidence: evidence.reportMarkdown ? { ...evidence, reportMarkdown: trimChronicleText(evidence.reportMarkdown, 2000) } : evidence
        };
    }) };
}

const spotlightBody = z.strictObject({
    ...compareRefs, route: spotlightRoute, ...spotlightItem, sideClicked: z.enum(['a', 'b'])
});
const scopeKeyInput = z.string().trim().min(1).optional();
const preloadBody = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('cancel'), scopeKey: scopeKeyInput, includeForeground: z.boolean().default(false) }),
    z.strictObject({ kind: z.literal('diff-explain'), ...compareRefs, scopeKey: scopeKeyInput }),
    z.strictObject({ kind: z.literal('spotlight-batch'), ...compareRefs, route: spotlightRoute,
        spots: spotlightSpots, scopeKey: scopeKeyInput, priority: z.enum(['background', 'foreground']).default('background') })
]);
const preloadStatusBody = z.strictObject({ ...compareRefs, route: spotlightRoute, spots: spotlightSpots.default([]) });

async function readDiffExplainRequest(req: HonoRequest) {
    const { baseRef, targetRef, forceRefresh } = await readJsonObjectBody(req);
    if (typeof baseRef !== 'string' || !baseRef.trim() || typeof targetRef !== 'string' || !targetRef.trim()) {
        throw new HttpError(400, 'baseRef 和 targetRef 必须为非空字符串');
    }
    return { baseRef, targetRef, refresh: parseOptionalBoolean(forceRefresh, 'forceRefresh') };
}

async function readSpotlightExplainRequest(req: HonoRequest) {
    const { refresh, ...body } = await readJsonObjectBody(req);
    const input = parseBody(spotlightBody, body);
    return { ...input, refresh: parseOptionalBoolean(refresh, 'refresh') };
}

function streamExplain<T>(c: Context, explain: (options: AiFlightOptions<T>) => Promise<T>) {
    return streamSSE(c, async stream => {
        const controller = new AbortController();
        const requestSignal = c.req.raw.signal;
        const abortStream = () => stream.abort();
        stream.onAbort(() => controller.abort());
        requestSignal.addEventListener('abort', abortStream, { once: true });
        if (requestSignal.aborted) abortStream();
        let terminal = false;
        let lastWrite: Promise<void> | undefined;
        const onEvent: NonNullable<AiFlightOptions<T>['onEvent']> = ({ type, ...data }) => {
            if (controller.signal.aborted) return;
            terminal ||= type === 'done' || type === 'error';
            lastWrite = stream.writeSSE({ event: type, data: JSON.stringify(data) });
        };
        try {
            if (!controller.signal.aborted) await explain({ signal: controller.signal, onEvent });
        } catch {
            if (!terminal) onEvent({ type: 'error', message: 'AI 讲解生成失败，请重试' });
        } finally {
            try {
                await lastWrite;
            } finally {
                requestSignal.removeEventListener('abort', abortStream);
            }
        }
    });
}

export function register(app: Hono, ctx: AppContext): void {
    const traceWorkspace = async () => {
        const [active, config] = await Promise.all([ctx.activeWorkspace(), ctx.store.read()]);
        return {
            repo: active.repoPath,
            sessionSources: config.sessionSources,
            workspaceOnly: !active.hasGitCommits,
            activeDshSessionId: active.hasGitCommits ? undefined : active.dshContext?.sessionId
        };
    };

    app.post('/api/repo/select', async (c) => {
        const { repoPath, prewarmAllBranches } = await readJsonObjectBody(c.req);
        if (typeof repoPath !== 'string' || !repoPath)
            throw new HttpError(400, '请输入仓库路径');
        const prewarm = prewarmAllBranches === undefined ? undefined : parseOptionalBoolean(prewarmAllBranches, 'prewarmAllBranches');
        let root: string;
        try {
            root = await git(path.resolve(repoPath), 'rev-parse', '--show-toplevel');
        }
        catch (error) {
            if ((error as { code?: number }).code !== 128) throw error;
            throw new HttpError(400, '指定路径不是有效的 Git 仓库');
        }
        return c.json(await ctx.selectRepo(root, { prewarmAllBranches: prewarm }));
    });
    app.get('/api/repo/deps-prewarm/status', async c => {
        if (!(await ctx.store.read()).activeRepoPath) return c.json(emptyDepsPrewarmStatus());
        const { repoPath, hasGitCommits } = await ctx.activeWorkspace();
        const head = hasGitCommits && await git(repoPath, 'rev-parse', '--verify', '--quiet', 'HEAD').catch(error => {
            if (error.code !== 1 && error.code !== 128) throw error;
        });
        if (!head) return c.json(emptyDepsPrewarmStatus());
        return c.json(await ctx.pool.getDepsPrewarmStatus(repoPath, await ctx.store.getRepoConfig(repoPath)));
    });
    app.post('/api/repo/deps-cache/clear', c => ctx.withWorkspaceLock(async () => {
        const repo = await ctx.repo();
        return c.json(await ctx.pool.clearDepsCache(repo, await ctx.store.getRepoConfig(repo)));
    }));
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
    const traceSessions = async (c: Context) => {
        const workspace = await traceWorkspace();
        return c.json(await listRepoTraceSessions(workspace.repo, ctx.taskStore, workspace));
    };
    app.get('/api/repo/chronicle/traces', traceSessions);
    app.get('/api/trace/sessions', traceSessions);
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
    async function loadChronicle(c: Context, refresh = false) {
        const granularity = c.req.query('granularity') ?? 'commit';
        if (granularity !== 'commit' && granularity !== 'branch' && granularity !== 'requirement') {
            throw new HttpError(400, '历程粒度必须为 branch、requirement 或 commit');
        }
        const { repoPath: root, hasGitCommits, dshContext } = await ctx.activeWorkspace();
        const options = {
            asyncEnrich: true,
            getTree: () => ctx.tree(false, false),
            signal: ctx.chronicleSignal,
            onEnriched: (repoPath: string, view: typeof granularity) =>
                ctx.emit('chronicle:update', { repoHash: repoHash(repoPath), granularity: view })
        };
        return hasGitCommits ? buildProjectChronicle(root, ctx.store, ctx.taskStore, refresh, granularity, options) :
            buildDshWorkspaceChronicle(root, dshContext, ctx.store, refresh, options);
    }
    const chronicle = async (c: Context) => {
        const result = await loadChronicle(c, c.req.query('refresh') === '1');
        return c.json(c.req.query('omitMarkdown') === '1' ? compactChronicle(result) : result);
    };
    app.get('/api/repo/chronicle', chronicle);
    app.get('/api/chronicle', chronicle);
    app.get('/api/repo/chronicle/markdown', async c => {
        const result = await loadChronicle(c);
        return c.json({ markdown: result.fullMarkdown });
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
        const cfg = await ctx.store.getRepoConfig(r);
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
    app.post('/api/repo/diff-explain', async c => {
        const { baseRef, targetRef, refresh } = await readDiffExplainRequest(c.req);
        return c.json(await explainBranchDiff(await ctx.repo(), baseRef, targetRef, ctx.store, refresh));
    });
    app.post('/api/repo/diff-explain/stream', async c => {
        const { baseRef, targetRef, refresh } = await readDiffExplainRequest(c.req);
        const repo = await ctx.repo();
        return streamExplain<DiffExplanationResult>(c, options => explainBranchDiff(repo, baseRef, targetRef, ctx.store, refresh, options));
    });
    app.post('/api/repo/spotlight-explain', async c => {
        const input = await readSpotlightExplainRequest(c.req);
        return c.json(await explainSpotlightDiff(await ctx.repo(), input, ctx.store));
    });
    app.post('/api/repo/spotlight-explain/stream', async c => {
        const input = await readSpotlightExplainRequest(c.req);
        const repo = await ctx.repo();
        return streamExplain<SpotlightExplainResponse>(c, options => explainSpotlightDiff(repo, input, ctx.store, {}, options));
    });
    app.post('/api/ai/preload', async c => {
        const input = parseBody(preloadBody, await readJsonObjectBody(c.req));
        if (input.kind === 'cancel') {
            const { scopeKey, includeForeground } = input;
            const cancelled = includeForeground && scopeKey ? cancelScopedFlights(scopeKey) : cancelBackgroundFlights(scopeKey);
            return c.json({ ok: true, status: 'cancelled', cancelled });
        }
        const { baseRef, targetRef } = input;
        for (const ref of [baseRef, targetRef]) validRef(ref);
        const foreground = input.kind === 'spotlight-batch' && input.priority === 'foreground';
        if (!foreground && (await ctx.store.effectiveAi()).autoPreloadAi === false) {
            return c.json({ ok: true, status: 'skipped', reason: 'disabled' });
        }
        const repo = await ctx.repo();
        const scopeKey = input.scopeKey ?? `${repoHash(repo)}::${baseRef}::${targetRef}`;
        const result = input.kind === 'diff-explain'
            ? await preloadBranchDiffExplain(repo, baseRef, targetRef, ctx.store, scopeKey)
            : await preloadSpotlightBatch(repo, { ...input, scopeKey }, ctx.store);
        return c.json({ ok: true, ...result });
    });
    app.post('/api/ai/preload/status', async c => {
        const input = parseBody(preloadStatusBody, await readJsonObjectBody(c.req));
        const repo = await ctx.repo();
        const { baseRef, targetRef } = input;
        const [diff, { cachedBySpotId: _cachedBySpotId, ...spotlight }, ai] = await Promise.all([
            peekBranchDiffExplain(repo, baseRef, targetRef, ctx.store),
            peekSpotlightExplainStatus(repo, input, ctx.store),
            ctx.store.effectiveAi()
        ]);
        return c.json<AiPreloadStatusResponse>({
            diffExplain: diff.status,
            spotlight,
            aiConfigured: diff.aiConfigured, spotlightAiConfigured: spotlight.aiConfigured, autoPreloadAi: ai.autoPreloadAi !== false
        });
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
