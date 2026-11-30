import type { Hono } from 'hono';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { snapshotFolder, type AppContext } from '../../context.js';
import { dataHome } from '../../store/configStore.js';
import { resolveRefToSha, repoHash } from '../../git/tree.js';
import { capturePage } from '../../ai/capture.js';
import type { BatchSnapshotItem } from '../../types.js';
import { parseOptionalPreviewOptions, parseOptionalRefs, readJsonObjectBody } from '../body.js';

export function register(app: Hono, ctx: AppContext): void {
    app.post('/api/snapshots/batch', async (c) => {
        const gen = ctx.getRepoGeneration();
        const body = await readJsonObjectBody(c.req);
        const requestedRefs = parseOptionalRefs(body.refs);
        const input = parseOptionalPreviewOptions(body);
        const r = await ctx.repo(), t = await ctx.tree(false), cfg = (await ctx.store.public()).repoConfig;
        const refs = requestedRefs ?? t.branches.filter(b => !b.isWorkingTree).map(b => b.ref);
        const result: BatchSnapshotItem[] = [];
        for (const [index, ref] of refs.entries()) {
            if (gen !== ctx.getRepoGeneration()) break;
            ctx.emit('snapshot:update', { ref, message: `正在抓取 (${index + 1}/${refs.length})：${ref}` });
            let sha = '';
            try {
                sha = await resolveRefToSha(r, ref);
                const instance = await ctx.pool.start(r, ref, { waitReady: true, config: cfg });
                if (instance.status !== 'ready' || !instance.previewUrl)
                    throw new Error(instance.error || '预览启动失败');
                const session = await ctx.sessionStore.get(repoHash(r));
                const { png } = await capturePage(instance.previewUrl, input.route || cfg.defaultRoute || '/', { width: input.width || 1280, height: input.height || 800 }, session);
                const folder = snapshotFolder(ref, sha), dest = path.join(dataHome(), 'snapshots', repoHash(r), folder);
                await fs.mkdir(dest, { recursive: true });
                await fs.writeFile(path.join(dest, 'thumbnail.png'), png);
                const thumbUrl = `/api/assets/snapshots/${t.repoHash}/${folder}/thumbnail.png`;
                ctx.setCachedBranchThumbnail(r, ref, thumbUrl);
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
            ctx.emit('snapshot:update', { ...result[result.length - 1], message: `已完成 (${index + 1}/${refs.length})：${ref}` });
        }
        return c.json(result);
    });
}
