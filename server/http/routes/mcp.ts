import { readJsonObjectBody } from '../body.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { capturePage } from '../../ai/capture.js';
import { diffRegionsAsync } from '../../ai/diffRegions.js';
import { validateTaskId } from '../../agent/taskStore.js';
import { TASK_TRANSITIONS } from '../../agent/stateMachine.js';
import { git, repoHash } from '../../git/tree.js';
import { validateBranchRef } from '../../git/hygiene.js';
import { verifyMcpToken } from '../../mcp/runtime.js';
import { dataHome } from '../../store/configStore.js';
import { HttpError } from '../errors.js';
import type { AnnotationResult, TaskStatus } from '../../types.js';
import { getStoredBranchReport, saveBranchReport } from '../../store/branchReportStore.js';
import { getStoredAgentChronicle, invalidateChronicleCache, saveAgentChronicle } from '../../store/chronicleStore.js';

const VALID_TASK_STATUSES = new Set<string>(Object.keys(TASK_TRANSITIONS));


function validateRoutePath(raw: unknown, fallback: string): string {
    if (raw === undefined || raw === null || raw === '') {
        return fallback;
    }
    if (typeof raw !== 'string') {
        throw new HttpError(400, 'route 参数必须为字符串');
    }
    const trimmed = raw.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//') || /^https?:/i.test(trimmed)) {
        throw new HttpError(400, '无效的页面路由（route 必须以 / 开头）');
    }
    return trimmed;
}

function validateViewport(raw: unknown): { width: number; height: number } {
    if (raw === undefined || raw === null) {
        return { width: 1280, height: 800 };
    }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        throw new HttpError(400, 'viewport 参数必须为包含 width 和 height 的对象');
    }
    const v = raw as { width?: unknown; height?: unknown };
    const width = v.width === undefined ? 1280 : Number(v.width);
    const height = v.height === undefined ? 800 : Number(v.height);
    if (
        !Number.isInteger(width)
        || !Number.isInteger(height)
        || width < 100
        || height < 100
        || width > 4096
        || height > 4096
    ) {
        throw new HttpError(400, '视口尺寸无效（宽高须为 100～4096 之间的整数）');
    }
    return { width, height };
}

function validatePreviewRef(raw: unknown): string {
    if (typeof raw !== 'string' || !raw.trim()) {
        throw new HttpError(400, '请提供分支名称（ref）');
    }
    const trimmed = raw.trim();
    if (trimmed === '__working__') {
        return trimmed;
    }
    return validateBranchRef(trimmed);
}

/**
 * 收集任务目录下的截图文件（严格限制在 `<taskDir>` 的 realpath 内部），编码为 base64 供 MCP image content 返回。
 */
async function collectTaskImages(
    taskDir: string,
    screenshotPaths: string[] | undefined
): Promise<Array<{ name: string; mimeType: 'image/png'; dataBase64: string }>> {
    let realTaskDir: string;
    try {
        realTaskDir = await fs.realpath(taskDir);
    }
    catch {
        return [];
    }

    const candidates = new Set<string>();
    for (const p of screenshotPaths || []) {
        if (typeof p === 'string' && p.trim()) {
            candidates.add(p);
        }
    }
    try {
        const files = await fs.readdir(realTaskDir);
        const pngs = files.filter(f => f.toLowerCase().endsWith('.png')).sort();
        for (const f of pngs) {
            candidates.add(path.join(realTaskDir, f));
        }
    }
    catch {
    }

    const out: Array<{ name: string; mimeType: 'image/png'; dataBase64: string }> = [];
    const seenReal = new Set<string>();
    for (const candidate of candidates) {
        let realPath: string;
        try {
            realPath = await fs.realpath(candidate);
        }
        catch {
            continue;
        }
        const rel = path.relative(realTaskDir, realPath);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
            continue;
        }
        if (seenReal.has(realPath)) {
            continue;
        }
        seenReal.add(realPath);
        try {
            const buf = await fs.readFile(realPath);
            out.push({
                name: path.basename(realPath),
                mimeType: 'image/png',
                dataBase64: buf.toString('base64')
            });
        }
        catch {
        }
    }
    return out;
}

export function register(app: Hono, ctx: AppContext): void {
    // /api/mcp/* 统一安全屏障：禁止任何带 Origin 头的浏览器跨域访问，并用常量时间比较校验 x-branch-lens-token
    app.use('/api/mcp/*', async (c, next) => {
        if (c.req.raw.headers.has('origin')) {
            return c.json({ error: '禁止浏览器来源（Origin）访问 MCP 接口' }, 403);
        }
        const token = c.req.header('x-branch-lens-token');
        if (!verifyMcpToken(ctx.mcpToken, token)) {
            return c.json({ error: 'MCP 鉴权失败：缺少或无效的 x-branch-lens-token' }, 401);
        }
        await next();
    });

    const activeRepoInfo = async () => {
        const r = await ctx.repo();
        const root = await git(r, 'rev-parse', '--show-toplevel');
        return { root, hash: repoHash(root) };
    };

    const startTargetPreview = async (
        root: string,
        hash: string,
        opts: { ref?: unknown; taskId?: unknown }
    ) => {
        const config = await ctx.store.getRepoConfig(root);
        const rawRef = typeof opts.ref === 'string' ? opts.ref.trim() : '';
        const explicitTaskId = typeof opts.taskId === 'string' && opts.taskId.trim()
            ? opts.taskId.trim()
            : rawRef.startsWith('task:')
                ? rawRef.slice(5).trim()
                : '';

        if (explicitTaskId) {
            const taskId = validateTaskId(explicitTaskId);
            const task = await ctx.taskStore.get(hash, taskId);
            const worktreeDir = task?.worktreePath
                || path.join(dataHome(), 'projects', hash, 'task-worktrees', taskId);
            const inst = await ctx.pool.startFromDirectory(
                worktreeDir,
                task ? `任务 #${task.id}（${task.title}）` : `任务工作区 #${taskId}`,
                {
                    repo: root,
                    waitReady: true,
                    config
                }
            );
            if (inst.status !== 'ready' || !inst.previewUrl) {
                throw new HttpError(500, inst.error || '任务工作区预览启动失败');
            }
            return { inst, refLabel: `task:${taskId}`, taskId };
        }

        const validRef = validatePreviewRef(opts.ref);
        const inst = await ctx.pool.start(root, validRef, {
            waitReady: true,
            config
        });
        if (inst.status !== 'ready' || !inst.previewUrl) {
            throw new HttpError(500, inst.error || `分支「${validRef}」预览启动失败`);
        }
        return { inst, refLabel: validRef, taskId: undefined };
    };

    app.post('/api/mcp/branch-reports', async c => {
        const body = await readJsonObjectBody(c.req);
        const { root, hash } = await activeRepoInfo();
        if (body.storedReportId !== undefined) {
            if (body.repoHash !== hash) throw new HttpError(409, '活动仓库与报告仓库不同');
            const report = await getStoredBranchReport(root, body.ref);
            if (!report || report.id !== body.storedReportId) throw new HttpError(409, '本地报告版本已变化');
            await ctx.publishReportUpdate(root, report.ref);
            return c.json({ ok: true, report });
        }
        const report = await saveBranchReport(root, { ...body, source: 'mcp' });
        await ctx.publishReportUpdate(root, report.ref);
        return c.json({ ok: true, report }, 201);
    });

    app.post('/api/mcp/chronicle', async c => {
        const body = await readJsonObjectBody(c.req);
        const { root, hash } = await activeRepoInfo();
        if (body.storedChronicleId !== undefined) {
            if (body.repoHash !== hash) throw new HttpError(409, '活动仓库与历程仓库不同');
            const chronicle = await getStoredAgentChronicle(root);
            if (!chronicle || chronicle.id !== body.storedChronicleId) throw new HttpError(409, '本地历程版本已变化');
            await invalidateChronicleCache(root);
            await ctx.publishChronicleUpdate(root);
            return c.json({ ok: true, chronicle });
        }
        const chronicle = await saveAgentChronicle(root, { ...body, source: 'mcp' });
        await ctx.publishChronicleUpdate(root);
        return c.json({ ok: true, chronicle }, 201);
    });

    app.get('/api/mcp/tasks', async (c) => {
        await ctx.taskRunner.ensureRecovered();
        const { hash } = await activeRepoInfo();
        const statusParam = c.req.query('status');
        if (statusParam !== undefined && statusParam !== '' && !VALID_TASK_STATUSES.has(statusParam)) {
            throw new HttpError(400, `无效的任务状态过滤条件：${statusParam}`);
        }
        const all = await ctx.taskStore.list(hash);
        const filtered = statusParam
            ? all.filter(t => t.status === (statusParam as TaskStatus))
            : all;
        return c.json({ tasks: filtered });
    });

    app.get('/api/mcp/tasks/:id', async (c) => {
        await ctx.taskRunner.ensureRecovered();
        const id = validateTaskId(c.req.param('id'));
        const { hash } = await activeRepoInfo();
        const task = await ctx.taskStore.get(hash, id);
        if (!task) {
            throw new HttpError(404, `任务「${id}」不存在`);
        }
        const taskDir = ctx.taskStore.taskDir(hash, id);
        let contextMd = '';
        try {
            contextMd = await fs.readFile(path.join(taskDir, 'context.md'), 'utf8');
        }
        catch {
            contextMd = `# BranchLens 任务 #${task.id}：${task.title}\n\n## 用户的要求\n${task.instruction}\n`;
        }
        const images = await collectTaskImages(taskDir, task.context?.screenshots);
        return c.json({ task, contextMd, images });
    });

    app.get('/api/mcp/annotations/:cacheKey', async (c) => {
        const cacheKey = c.req.param('cacheKey');
        if (!/^[a-f0-9]{16}$/.test(cacheKey)) {
            throw new HttpError(400, '无效的批注缓存标识（cacheKey 须为 16 位十六进制）');
        }
        const { hash } = await activeRepoInfo();
        const resultPath = path.join(dataHome(), 'cache', hash, cacheKey, 'result.json');
        let annotation: AnnotationResult;
        try {
            annotation = JSON.parse(await fs.readFile(resultPath, 'utf8')) as AnnotationResult;
        }
        catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
                throw new HttpError(404, `未找到批注缓存（${cacheKey}）`);
            }
            throw err;
        }
        return c.json(annotation);
    });

    app.post('/api/mcp/capture-preview', async (c) => {
        const body = await readJsonObjectBody(c.req);
        const { root, hash } = await activeRepoInfo();
        const config = await ctx.store.getRepoConfig(root);
        const route = validateRoutePath(body.route, config.defaultRoute || '/');
        const viewport = validateViewport(body.viewport);
        const session = await ctx.sessionStore.get(hash);

        const { inst, refLabel, taskId } = await startTargetPreview(root, hash, {
            ref: body.ref,
            taskId: body.taskId
        });
        const runCapture = ctx.mcpCapturePageFn ?? capturePage;
        const captured = await runCapture(inst.previewUrl!, route, viewport, session);

        return c.json({
            ref: refLabel,
            ...(taskId ? { taskId } : {}),
            route,
            viewport,
            domCount: captured.dom.length,
            mimeType: 'image/png',
            imageBase64: captured.png.toString('base64')
        });
    });

    app.post('/api/mcp/compare-visual', async (c) => {
        const body = await readJsonObjectBody(c.req);
        const { root, hash } = await activeRepoInfo();
        const config = await ctx.store.getRepoConfig(root);
        const route = validateRoutePath(body.route, config.defaultRoute || '/');
        const viewport = validateViewport(body.viewport);
        const session = await ctx.sessionStore.get(hash);

        const baseStarted = await startTargetPreview(root, hash, { ref: body.baseRef });
        const targetStarted = await startTargetPreview(root, hash, {
            ref: body.targetRef,
            taskId: body.taskId
        });

        const runCapture = ctx.mcpCapturePageFn ?? capturePage;
        const [baseCap, targetCap] = await Promise.all([
            runCapture(baseStarted.inst.previewUrl!, route, viewport, session),
            runCapture(targetStarted.inst.previewUrl!, route, viewport, session)
        ]);
        const diff = await diffRegionsAsync(baseCap.png, targetCap.png, baseCap.dom, targetCap.dom);

        return c.json({
            baseRef: baseStarted.refLabel,
            targetRef: targetStarted.refLabel,
            route,
            viewport,
            imageSize: { width: diff.width, height: diff.height },
            totalDiffRatio: diff.totalDiffRatio,
            regions: diff.regions,
            mimeType: 'image/png',
            diffImageBase64: diff.diffPng.toString('base64'),
            annotatedImageBase64: diff.annotatedPng.toString('base64')
        });
    });

    app.post('/api/mcp/tasks/:id/progress', async (c) => {
        const id = validateTaskId(c.req.param('id'));
        const body = await readJsonObjectBody(c.req);
        const { hash } = await activeRepoInfo();
        if (typeof body.text !== 'string' || !body.text.trim()) throw new HttpError(400, '请提供非空的进度文本（text）');
        const result = await ctx.taskRunner.reportMcpProgress(hash, id, body.text.trim().slice(0, 500));
        return c.json({ ok: true, ...result });
    });

    app.post('/api/mcp/tasks/:id/complete', async (c) => {
        const id = validateTaskId(c.req.param('id'));
        const body = await readJsonObjectBody(c.req);
        const { hash } = await activeRepoInfo();
        if (typeof body.summary !== 'string' || !body.summary.trim()) throw new HttpError(400, '请提供中文完成总结（summary）');
        if (body.needsHuman != null && typeof body.needsHuman !== 'string') throw new HttpError(400, 'needsHuman 必须为字符串');
        const task = await ctx.taskRunner.completeMcpTask(hash, id, body.summary.trim(), body.needsHuman?.trim() || null);
        return c.json({ ok: true, task });
    });
}
