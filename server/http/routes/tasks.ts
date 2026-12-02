import { readJsonObjectBody } from '../body.js';
import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { git, repoHash } from '../../git/tree.js';
import { validateTaskId } from '../../agent/taskStore.js';
import { listCodexSessions } from '../../agent/codexSessions.js';
import { isSafeCodexId } from '../../agent/sessionBinding.js';
import { generatePrDraft } from '../../agent/prDraft.js';
import { getTaskExecutionTrace } from '../../ai/executionTrace.js';
import { HttpError } from '../errors.js';
import type {
    AcceptTaskRequest,
    AgentStatusResponse,
    ApproveTaskPlanRequest,
    CreateRaceRequest,
    CreateTaskRequest,
    FollowUpTaskRequest,
    PrDraftRequest,
    RejectTaskPlanRequest
} from '../../types.js';

export function register(app: Hono, ctx: AppContext): void {
    const activeRepoInfo = async () => {
        const r = await ctx.repo();
        const root = await git(r, 'rev-parse', '--show-toplevel');
        return { root, hash: repoHash(root) };
    };

    app.get('/api/agent/status', async (c) => {
        const [detected, agentCfg] = await Promise.all([
            ctx.codexAdapter.detect(),
            ctx.store.effectiveAgent()
        ]);
        const body: AgentStatusResponse = {
            codex: {
                installed: detected.installed,
                ...(detected.version ? { version: detected.version } : {}),
                model: agentCfg.codexModel,
                reasoningEffort: agentCfg.codexReasoningEffort
            }
        };
        return c.json(body);
    });

    app.get('/api/agent/codex-sessions', async (c) => {
        const projectId = c.req.query('projectId');
        if (projectId !== undefined && !isSafeCodexId(projectId)) {
            throw new HttpError(400, '无效的 Codex 项目 ID');
        }
        const all = c.req.query('all');
        const { repoPath, hasGitCommits } = await ctx.activeWorkspace();
        return c.json(await listCodexSessions(repoPath, { projectId, includeAll: all === '1' || all === 'true', workspaceOnly: !hasGitCommits }));
    });

    app.get('/api/tasks', async (c) => {
        const { repoPath, hasGitCommits } = await ctx.activeWorkspace();
        if (!hasGitCommits) return c.json([]);
        await ctx.taskRunner.ensureRecovered();
        return c.json(await ctx.taskStore.list(repoHash(repoPath)));
    });

    app.post('/api/tasks', async (c) => {
        const body = await readJsonObjectBody(c.req);
        const { root } = await activeRepoInfo();
        const task = await ctx.taskRunner.createTask(root, body as unknown as CreateTaskRequest);
        return c.json(task, 201);
    });

    app.post('/api/tasks/race', async (c) => {
        const body = await readJsonObjectBody(c.req);
        const { root } = await activeRepoInfo();
        return c.json(await ctx.taskRunner.createRace(root, body as unknown as CreateRaceRequest), 201);
    });

    app.post('/api/pr-draft', async (c) => {
        const body = await readJsonObjectBody(c.req);
        const { root } = await activeRepoInfo();
        return c.json(await generatePrDraft(root, body as PrDraftRequest, { store: ctx.store, taskStore: ctx.taskStore }));
    });

    app.get('/api/tasks/:id', async (c) => {
        await ctx.taskRunner.ensureRecovered();
        const id = validateTaskId(c.req.param('id'));
        const { hash } = await activeRepoInfo();
        const task = await ctx.taskStore.get(hash, id);
        if (!task) {
            throw new HttpError(404, `任务「${id}」不存在`);
        }
        return c.json(task);
    });

    app.get('/api/tasks/:id/trace', async c => {
        const id = validateTaskId(c.req.param('id'));
        const [{ repoPath, hasGitCommits, dshContext }, { sessionSources }] = await Promise.all([ctx.activeWorkspace(), ctx.store.read()]);
        return c.json(await getTaskExecutionTrace(repoPath, ctx.taskStore, id, {
            sessionSources, workspaceOnly: !hasGitCommits, activeDshSessionId: hasGitCommits ? undefined : dshContext?.sessionId
        }));
    });

    app.post('/api/tasks/:id/approve', async (c) => {
        const id = validateTaskId(c.req.param('id'));
        const body = await readJsonObjectBody(c.req, true);
        const { root, hash } = await activeRepoInfo();
        return c.json(await ctx.taskRunner.approvePlan(root, hash, id, body as ApproveTaskPlanRequest));
    });

    app.post('/api/tasks/:id/reject-plan', async (c) => {
        const id = validateTaskId(c.req.param('id'));
        const body = await readJsonObjectBody(c.req);
        const { root, hash } = await activeRepoInfo();
        return c.json(await ctx.taskRunner.rejectPlan(root, hash, id, body as unknown as RejectTaskPlanRequest));
    });

    app.post('/api/tasks/:id/follow-up', async (c) => {
        const id = validateTaskId(c.req.param('id'));
        const body = await readJsonObjectBody(c.req);
        const { root, hash } = await activeRepoInfo();
        return c.json(await ctx.taskRunner.followUpTask(root, hash, id, body as unknown as FollowUpTaskRequest));
    });

    app.post('/api/tasks/:id/accept', async (c) => {
        const id = validateTaskId(c.req.param('id'));
        const body = await readJsonObjectBody(c.req, true);
        const { root, hash } = await activeRepoInfo();
        const reqBody: AcceptTaskRequest = {
            strategy: (body.strategy === undefined ? 'squash' : body.strategy) as AcceptTaskRequest['strategy'],
            rejectOtherAttempts: body.rejectOtherAttempts as AcceptTaskRequest['rejectOtherAttempts']
        };
        return c.json(await ctx.taskRunner.acceptTask(root, hash, id, reqBody));
    });

    app.post('/api/tasks/:id/reject', async (c) => {
        const id = validateTaskId(c.req.param('id'));
        const { root, hash } = await activeRepoInfo();
        return c.json(await ctx.taskRunner.rejectTask(root, hash, id));
    });

    app.post('/api/tasks/:id/cancel', async (c) => {
        const id = validateTaskId(c.req.param('id'));
        const { root, hash } = await activeRepoInfo();
        return c.json(await ctx.taskRunner.cancelTask(hash, id, root));
    });

    app.post('/api/tasks/:id/cleanup', async (c) => {
        const id = validateTaskId(c.req.param('id'));
        const forceParam = c.req.query('force');
        let force = false;
        if (forceParam !== undefined) {
            if (forceParam === '1' || forceParam === 'true') {
                force = true;
            }
            else if (forceParam === '0' || forceParam === 'false') {
                force = false;
            }
            else {
                throw new HttpError(400, '参数 force 仅接受 1/0/true/false');
            }
        }
        const { root, hash } = await activeRepoInfo();
        return c.json(await ctx.taskRunner.cleanupTask(root, hash, id, { force }));
    });

    app.get('/api/tasks/:id/events', async (c) => {
        await ctx.taskRunner.ensureRecovered();
        const id = validateTaskId(c.req.param('id'));
        const { hash } = await activeRepoInfo();
        const task = await ctx.taskStore.get(hash, id);
        if (!task) {
            throw new HttpError(404, `任务「${id}」不存在`);
        }
        return c.json(await ctx.taskStore.readEvents(hash, id));
    });
}
