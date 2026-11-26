import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ConfigStore, dataHome } from './store/configStore.js';
import { inspectRepo, getBranchDiff, resolveRefToSha, repoHash, git } from './git/tree.js';
import { discoverCompareTargets } from './git/routeFinder.js';
import { cleanRepoWorktrees } from './git/worktree.js';
import { InstancePool } from './runner/pool.js';
import { RepoSessionStore } from './runner/sessionStore.js';
import { capturePage } from './ai/capture.js';
import { annotate } from './ai/annotate.js';
import { analyzeBranchEvolution, loadCachedBranchAnalyses } from './ai/branchAnalysis.js';
import { testAiConnection } from './ai/providers.js';
import type { BatchSnapshotItem, BranchAnalysis } from './types.js';
function snapshotFolder(ref: string, sha: string): string {
    const safeRef = ref.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    const refHash = createHash('sha256').update(ref).digest('hex').slice(0, 8);
    return `${safeRef}_${refHash}_${sha.startsWith('working-') ? sha : sha.slice(0, 7)}`;
}

async function latestSummaries(hash: string): Promise<Map<string, string>> {
    const root = path.join(dataHome(), 'cache', hash);
    let folders: string[];
    try {
        folders = await fs.readdir(root);
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
            return new Map();
        throw error;
    }
    const latest = new Map<string, {
        date: number;
        summary: string;
    }>();
    for (const folder of folders) {
        if (!/^[a-f0-9]{16}$/.test(folder))
            continue;
        try {
            const result = JSON.parse(await fs.readFile(path.join(root, folder, 'result.json'), 'utf8'));
            if (typeof result.targetRef !== 'string' || typeof result.targetSha !== 'string' || typeof result.summary !== 'string')
                continue;
            const date = Date.parse(result.createdAt);
            if (!Number.isFinite(date))
                continue;
            const key = JSON.stringify([result.targetRef, result.targetSha]);
            if (!latest.has(key) || latest.get(key)!.date < date)
                latest.set(key, { date, summary: result.summary });
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError))
                throw error;
        }
    }
    return new Map([...latest].map(([key, value]) => [key, value.summary]));
}

async function webRoot(): Promise<string> {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    const bundled = path.resolve(moduleDir, 'web');
    try {
        await fs.access(bundled);
        return bundled;
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
            throw error;
        return path.resolve(moduleDir, '../dist/web');
    }
}

export function createApp() {
    const app = new Hono(), store = new ConfigStore(), sessionStore = new RepoSessionStore(), pool = new InstancePool(sessionStore), events = new EventEmitter();
    let repoGeneration = 0;
    const inFlightAnalysis = new Map<string, Promise<BranchAnalysis | null>>();
    for (const type of ['instance:update', 'instance:log'])
        pool.on(type, data => events.emit('event', type, data));
    const emit = (type: string, data: unknown) => events.emit('event', type, data);
    const repo = async () => {
        const c = await store.public();
        if (!c.activeRepoPath)
            throw new Error('尚未选择仓库');
        return c.activeRepoPath;
    };
    const runAnalysisBatch = async (
        repoPath: string,
        t: Awaited<ReturnType<typeof inspectRepo>>,
        targetRefs: string[],
        forceRefresh: boolean,
        gen: number
    ): Promise<BranchAnalysis[]> => {
        const results: BranchAnalysis[] = [];
        const queue: string[] = [];
        const awaitedPromises: Promise<BranchAnalysis | null>[] = [];
        for (const ref of targetRefs) {
            const b = t.branches.find(x => x.ref === ref);
            if (!b) continue;
            const k = `${t.repoHash}:${b.ref}:${b.sha}`;
            const existing = inFlightAnalysis.get(k);
            if (!forceRefresh && existing) {
                awaitedPromises.push(existing);
            }
            else {
                queue.push(ref);
            }
        }
        const total = queue.length;
        let done = 0;
        let cursor = 0;
        const concurrency = Math.min(4, Math.max(1, total));
        const worker = async () => {
            while (cursor < total) {
                if (gen !== repoGeneration) return;
                const ref = queue[cursor++];
                const branch = t.branches.find(b => b.ref === ref);
                if (!branch) continue;
                const key = `${t.repoHash}:${branch.ref}:${branch.sha}`;
                emit('analysis:update', {
                    ref,
                    status: 'analyzing',
                    message: `AI 正在分析 (${Math.min(done + 1, total)}/${total})：${branch.label}`
                });
                const task = (async (): Promise<BranchAnalysis | null> => {
                    try {
                        const analysis = await analyzeBranchEvolution(repoPath, branch, t.branches, t.baseBranch, store, forceRefresh);
                        done++;
                        branch.aiAnalysis = analysis;
                        branch.aiSummary = analysis.summary;
                        emit('analysis:update', {
                            ref,
                            status: 'ok',
                            analysis,
                            message: done >= total ? '' : `已完成 AI 分析 (${done}/${total})：${branch.label}`
                        });
                        return analysis;
                    }
                    catch (e) {
                        done++;
                        emit('analysis:update', {
                            ref,
                            status: 'error',
                            error: e instanceof Error ? e.message : '分析失败',
                            message: done >= total ? '' : `分析失败 (${done}/${total})：${branch.label}`
                        });
                        return null;
                    }
                    finally {
                        inFlightAnalysis.delete(key);
                    }
                })();
                inFlightAnalysis.set(key, task);
                const analysis = await task;
                if (analysis) results.push(analysis);
            }
        };
        if (total > 0) {
            await Promise.all(Array.from({ length: concurrency }, () => worker()));
        }
        if (awaitedPromises.length > 0) {
            const awaited = await Promise.all(awaitedPromises);
            for (const item of awaited) {
                if (item) results.push(item);
            }
        }
        return results;
    };
    const scheduleAutoAnalyze = async (repoPath: string, t: Awaited<ReturnType<typeof inspectRepo>>, gen: number) => {
        const ai = await store.effectiveAi();
        if (ai.provider === 'none' || !ai.apiKey || ai.autoAnalyzeNewBranches === false) return;
        const pending = t.branches
            .filter(b => !b.isBase && !b.aiAnalysis?.aiPowered)
            .map(b => b.ref);
        if (pending.length === 0) return;
        void runAnalysisBatch(repoPath, t, pending, false, gen).catch(() => {});
    };
    const hydrateTreeMeta = async (r: string, t: Awaited<ReturnType<typeof inspectRepo>>, workingShaOverride?: string) => {
        t.instances = Object.fromEntries(pool.instances);
        const [summaries, analyses] = await Promise.all([
            latestSummaries(t.repoHash),
            loadCachedBranchAnalyses(t.repoHash)
        ]);
        let computedWorkingSha = workingShaOverride;
        await Promise.all(t.branches.map(async (b) => {
            const sha = b.isWorkingTree
                ? (computedWorkingSha ?? (computedWorkingSha = await resolveRefToSha(r, b.ref)))
                : b.sha;
            const folder = snapshotFolder(b.ref, sha);
            const key = JSON.stringify([b.ref, sha]);
            b.aiAnalysis = analyses.get(key) || null;
            b.aiSummary = b.aiAnalysis?.summary || summaries.get(key) || null;
            try {
                await fs.access(path.join(dataHome(), 'snapshots', t.repoHash, folder, 'thumbnail.png'));
                b.thumbnailUrl = `/api/assets/snapshots/${t.repoHash}/${folder}/thumbnail.png`;
            }
            catch (e) {
                if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
                    throw e;
                b.thumbnailUrl = null;
            }
        }));
        return { tree: t, workingSha: computedWorkingSha };
    };
    const treeCache = new Map<string, { data: Awaited<ReturnType<typeof inspectRepo>>; workingSha?: string; ts: number }>();
    const treeInFlight = new Map<string, Promise<Awaited<ReturnType<typeof inspectRepo>>>>();
    const buildTreeFresh = async (r: string, triggerAutoAnalyze = true) => {
        const existing = treeInFlight.get(r);
        if (existing) {
            const data = await existing;
            data.instances = Object.fromEntries(pool.instances);
            return data;
        }
        const task = (async () => {
            const c = await store.public(), t = await inspectRepo(r, c.repoConfig.baseBranch);
            const recent = c.recentRepos.find(item => item.path === t.repoPath);
            if (recent?.name) t.repoName = recent.name;
            const { workingSha } = await hydrateTreeMeta(r, t);
            treeCache.set(r, { data: t, workingSha, ts: Date.now() });
            if (triggerAutoAnalyze)
                void scheduleAutoAnalyze(r, t, repoGeneration);
            return t;
        })().finally(() => treeInFlight.delete(r));
        treeInFlight.set(r, task);
        return task;
    };
    const tree = async (triggerAutoAnalyze = true, forceRefresh = false) => {
        const r = await repo();
        const cached = treeCache.get(r);
        if (!forceRefresh && cached && Date.now() - cached.ts < 5 * 60 * 1000) {
            await hydrateTreeMeta(r, cached.data, cached.workingSha);
            if (Date.now() - cached.ts > 60000) {
                // 超过 60s 时后台静默更新 Git 拓扑，前台 0 阻塞毫秒秒出
                void buildTreeFresh(r, triggerAutoAnalyze)
                    .then(fresh => emit('repo:update', fresh))
                    .catch(() => {});
            }
            else if (triggerAutoAnalyze) {
                void scheduleAutoAnalyze(r, cached.data, repoGeneration);
            }
            return cached.data;
        }
        return buildTreeFresh(r, triggerAutoAnalyze);
    };
    app.onError((e, c) => c.json({ error: e.message || '服务器发生错误' }, 400));
    app.get('/api/health', async (c) => c.json({
        ok: true,
        version: '0.1.0',
        activeRepoPath: (await store.public()).activeRepoPath
    }));
    app.get('/api/config', async (c) => c.json(await store.public()));
    app.put('/api/config', async (c) => c.json(await store.update(await c.req.json())));
    app.get('/api/events', c => streamSSE(c, async (stream) => {
        const listener = (type: string, data: unknown) => {
            void stream.writeSSE({ event: type, data: JSON.stringify(data) }).catch(() => {
            });
        };
        events.on('event', listener);
        stream.onAbort(() => {
            events.off('event', listener);
        });
        try {
            while (!stream.aborted) {
                await stream.write(': 心跳\n\n');
                await stream.sleep(20000);
            }
        }
        finally {
            events.off('event', listener);
        }
    }));
    app.post('/api/repo/select', async (c) => {
        const { repoPath } = await c.req.json();
        if (typeof repoPath !== 'string' || !repoPath)
            throw new Error('请输入仓库路径');
        const root = await git(path.resolve(repoPath), 'rev-parse', '--show-toplevel');
        repoGeneration++;
        await pool.stopAll();
        pool.instances.clear();
        await store.select(root);
        const full = await tree();
        emit('repo:update', full);
        return c.json(full);
    });
    app.get('/api/repo/tree', async (c) => c.json(await tree(true, c.req.query('refresh') === '1')));
    app.get('/api/repo/diff', async (c) => c.json(await getBranchDiff(await repo(), c.req.query('base') || '', c.req.query('target') || '', c.req.query('file'))));
    app.get('/api/repo/compare-targets', async (c) => {
        const r = await repo();
        const cfg = (await store.public()).repoConfig;
        const baseRef = c.req.query('base') || cfg.baseBranch || 'main';
        const targetRef = c.req.query('target') || '__working__';
        const [found, hasSavedSession] = await Promise.all([
            discoverCompareTargets(r, baseRef, targetRef, cfg.devCommand),
            sessionStore.hasSession(repoHash(r))
        ]);
        return c.json({
            baseRef,
            targetRef,
            ...found,
            hasSavedSession
        });
    });
    app.get('/api/repo/session', async (c) => {
        const r = await repo();
        const hash = repoHash(r);
        const [hasSession, session] = await Promise.all([
            sessionStore.hasSession(hash),
            sessionStore.get(hash)
        ]);
        return c.json({ hasSession, session });
    });
    app.post('/api/repo/session', async (c) => {
        const r = await repo();
        const body = await c.req.json().catch(() => ({}));
        const hash = repoHash(r);
        const session = await sessionStore.mergeStorage(hash, {
            localStorage: body.localStorage,
            sessionStorage: body.sessionStorage,
            cookies: body.cookies
        });
        return c.json({ hasSession: await sessionStore.hasSession(hash), session });
    });
    app.delete('/api/repo/session', async (c) => {
        const r = await repo();
        await sessionStore.clear(repoHash(r));
        return c.json({ hasSession: false });
    });
    app.get('/api/instances', c => c.json(Object.fromEntries(pool.instances)));
    app.post('/api/instances/start', async (c) => {
        const body = await c.req.json();
        if (typeof body.ref !== 'string')
            throw new Error('请输入分支');
        return c.json(await pool.start(await repo(), body.ref, { ...body, config: (await store.public()).repoConfig }));
    });
    app.post('/api/instances/stop', async (c) => {
        const b = await c.req.json();
        const refs = b.all ? [...pool.instances.keys()] : b.ref ? [b.ref] : [];
        await Promise.all(refs.map((r: string) => pool.stop(r)));
        return c.json({ stopped: refs });
    });
    app.post('/api/worktrees/clean', async (c) => {
        await pool.stopAll();
        return c.json({ cleaned: await cleanRepoWorktrees(await repo()) });
    });
    app.post('/api/annotate', async (c) => {
        const input = await c.req.json();
        const r = await repo();
        const session = await sessionStore.get(repoHash(r));
        return c.json(await annotate(r, pool, store, input, message => emit('ai:progress', { message }), session));
    });
    app.post('/api/ai/test', async (c) => {
        const body = await c.req.json().catch(() => ({}));
        const effective = await store.effectiveAi();
        const probe = {
            provider: body.provider || effective.provider,
            baseUrl: body.baseUrl !== undefined ? body.baseUrl : effective.baseUrl,
            model: body.model !== undefined ? body.model : effective.model,
            apiKey: body.apiKey && !/^\S*\*+\S*$/.test(body.apiKey) ? body.apiKey : effective.apiKey
        };
        return c.json(await testAiConnection(probe));
    });
    app.post('/api/branches/analyze', async (c) => {
        const gen = repoGeneration;
        const input = await c.req.json().catch(() => ({}));
        const r = await repo(), t = await tree(false);
        const targetRefs: string[] = Array.isArray(input.refs) && input.refs.length > 0
            ? input.refs
            : t.branches.filter(b => !b.isBase).map(b => b.ref);
        const forceRefresh = !!input.forceRefresh;
        const results = await runAnalysisBatch(r, t, targetRefs, forceRefresh, gen);
        return c.json(results);
    });
    app.post('/api/snapshots/batch', async (c) => {
        const gen = repoGeneration;
        const input = await c.req.json(), r = await repo(), t = await tree(false), cfg = (await store.public()).repoConfig;
        const refs: string[] = input.refs || t.branches.filter(b => !b.isWorkingTree).map(b => b.ref);
        const result: BatchSnapshotItem[] = [];
        for (const [index, ref] of refs.entries()) {
            if (gen !== repoGeneration) break;
            emit('snapshot:update', { ref, message: `正在抓取 (${index + 1}/${refs.length})：${ref}` });
            let sha = '';
            try {
                sha = await resolveRefToSha(r, ref);
                const instance = await pool.start(r, ref, { waitReady: true, config: cfg });
                if (instance.status !== 'ready' || !instance.previewUrl)
                    throw new Error(instance.error || '预览启动失败');
                const session = await sessionStore.get(repoHash(r));
                const { png } = await capturePage(instance.previewUrl, input.route || cfg.defaultRoute || '/', { width: input.width || 1280, height: input.height || 800 }, session);
                const folder = snapshotFolder(ref, sha), dest = path.join(dataHome(), 'snapshots', repoHash(r), folder);
                await fs.mkdir(dest, { recursive: true });
                await fs.writeFile(path.join(dest, 'thumbnail.png'), png);
                const thumbUrl = `/api/assets/snapshots/${t.repoHash}/${folder}/thumbnail.png`;
                const cachedNode = treeCache.get(r)?.data.branches.find(b => b.ref === ref);
                if (cachedNode) cachedNode.thumbnailUrl = thumbUrl;
                result.push({
                    ref,
                    sha,
                    status: 'ok',
                    thumbnailUrl: thumbUrl
                });
            }
            catch (e) {
                result.push({
                    ref,
                    sha,
                    status: 'error',
                    error: e instanceof Error ? e.message : '截图失败'
                });
            }
            emit('snapshot:update', { ...result[result.length - 1], message: `已完成 (${index + 1}/${refs.length})：${ref}` });
        }
        return c.json(result);
    });
    app.get('/api/assets/:kind/:hash/:folder/:filename', async (c) => {
        const { kind, hash, folder, filename } = c.req.param();
        if (!['cache', 'snapshots'].includes(kind) || !/^[a-f0-9]{12}$/.test(hash) || !/^[a-zA-Z0-9_-]+$/.test(folder) || !['base.png', 'target.png', 'diff.png', 'annotated.png', 'thumbnail.png'].includes(filename))
            return c.notFound();
        try {
            const data = await fs.readFile(path.join(dataHome(), kind, hash, folder, filename));
            return c.body(data, 200, { 'Content-Type': 'image/png' });
        }
        catch {
            return c.notFound();
        }
    });
    app.get('*', async (c) => {
        if (c.req.path.startsWith('/api/'))
            return c.notFound();
        const root = await webRoot(), relative = c.req.path === '/' ? 'index.html' : c.req.path.slice(1), candidate = path.resolve(root, relative);
        if (!candidate.startsWith(root + path.sep))
            return c.notFound();
        try {
            let file = candidate;
            try {
                await fs.access(file);
            }
            catch {
                file = path.join(root, 'index.html');
            }
            const data = await fs.readFile(file);
            const ext = path.extname(file);
            return c.body(data, 200, { 'Content-Type': ({
                    '.html': 'text/html; charset=utf-8',
                    '.js': 'text/javascript',
                    '.css': 'text/css',
                    '.svg': 'image/svg+xml',
                    '.png': 'image/png'
                } as Record<string, string>)[ext] || 'application/octet-stream' });
        }
        catch {
            return c.notFound();
        }
    });
    return {
        app,
        pool,
        store
    };
}
