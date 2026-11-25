import { createHash } from 'node:crypto';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { dataHome, ConfigStore } from '../store/configStore.js';
import { repoHash, resolveRefToSha, getBranchDiff } from '../git/tree.js';
import { InstancePool } from '../runner/pool.js';
import { capturePage } from './capture.js';
import { diffRegions } from './diffRegions.js';
import { describeChanges } from './providers.js';
import type { AnnotationResult } from '../types.js';
export async function annotate(repo: string, pool: InstancePool, store: ConfigStore, input: {
    baseRef: string;
    targetRef: string;
    route?: string;
    width?: number;
    height?: number;
    forceRefresh?: boolean;
}, progress: (s: string) => void): Promise<AnnotationResult> {
    const config = await store.public(), ai = await store.effectiveAi();
    const route = input.route || config.repoConfig.defaultRoute || '/', width = input.width || 1280, height = input.height || 800;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 100 || height < 100 || width > 4096 || height > 4096)
        throw new Error('视口尺寸无效');
    const [baseSha, targetSha] = await Promise.all([resolveRefToSha(repo, input.baseRef), resolveRefToSha(repo, input.targetRef)]);
    const key = createHash('sha256').update(JSON.stringify([baseSha, targetSha, route, width, height, ai.provider, ai.model, ai.baseUrl])).digest('hex').slice(0, 16), hash = repoHash(repo), dir = path.join(dataHome(), 'cache', hash, key);
    if (!input.forceRefresh)
        try {
            return { ...JSON.parse(await fs.readFile(path.join(dir, 'result.json'), 'utf8')), cached: true };
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
                throw e;
        }
    progress('正在启动基础版本');
    const base = await pool.start(repo, input.baseRef, { waitReady: true, config: config.repoConfig });
    if (base.status !== 'ready' || !base.previewUrl)
        throw new Error(base.error || '基础版本启动失败');
    progress('正在采集基础版本');
    const a = await capturePage(base.previewUrl, route, { width, height });
    progress('正在启动目标版本');
    const target = await pool.start(repo, input.targetRef, { waitReady: true, config: config.repoConfig });
    if (target.status !== 'ready' || !target.previewUrl)
        throw new Error(target.error || '目标版本启动失败');
    progress('正在采集目标版本');
    const b = await capturePage(target.previewUrl, route, { width, height });
    progress('正在分析页面差异');
    const diff = diffRegions(a.png, b.png, a.dom, b.dom);
    const gitDiff = await getBranchDiff(repo, input.baseRef, input.targetRef);
    let aiPowered = false, reason = '', summary = `发现 ${diff.regions.length} 处页面变化`, highlights: string[] = [];
    if (diff.regions.length === 0) {
        summary = '两个版本在当前路由下画面完全一致，未检测到视觉变化';
    }
    else
        try {
            progress('正在生成 AI 批注');
            const out = await describeChanges(ai, diff.basePng, diff.annotatedPng, diff.regions, gitDiff.files, gitDiff.patch);
            if (!out.summary || !Array.isArray(out.regions))
                throw new Error('AI 返回格式无效');
            summary = out.summary;
            highlights = Array.isArray(out.highlights) ? out.highlights : [];
            for (const r of diff.regions) {
                const v = out.regions.find(x => x.id === r.id);
                if (v)
                    Object.assign(r, {
                        category: v.category || r.category,
                        title: v.title || r.title,
                        description: v.description || r.description,
                        beforeDesc: v.beforeDesc,
                        afterDesc: v.afterDesc,
                        relatedFiles: v.relatedFiles || []
                    });
            }
            aiPowered = true;
        }
        catch (e) {
            reason = `AI 批注不可用：${e instanceof Error ? e.message : '请求失败'}`;
            for (const r of diff.regions) {
                const pos = r.normBox.y < .33 ? '顶部' : r.normBox.y > .66 ? '底部' : '中部';
                r.title = `页面${pos}区域发生变化`;
                r.description = r.domHints.join('；') || `页面${pos}出现视觉变化，请结合代码核对。`;
                r.relatedFiles = gitDiff.files.filter(f => f.isFrontend).slice(0, 5).map(f => f.path);
            }
            highlights = diff.regions.map(r => r.title);
        }
    const prefix = `/api/assets/cache/${hash}/${key}`;
    const result: AnnotationResult = {
        cacheKey: key,
        cached: false,
        aiPowered,
        aiProvider: aiPowered ? ai.provider : undefined,
        aiFallbackReason: reason || undefined,
        baseRef: input.baseRef,
        baseSha,
        targetRef: input.targetRef,
        targetSha,
        route,
        viewport: { width, height },
        imageSize: { width: diff.width, height: diff.height },
        baseImageUrl: `${prefix}/base.png`,
        targetImageUrl: `${prefix}/target.png`,
        diffImageUrl: `${prefix}/diff.png`,
        annotatedImageUrl: `${prefix}/annotated.png`,
        totalDiffRatio: diff.totalDiffRatio,
        summary,
        highlights,
        regions: diff.regions,
        changedFiles: gitDiff.files,
        createdAt: new Date().toISOString()
    };
    await fs.mkdir(dir, { recursive: true });
    await Promise.all([['base.png', diff.basePng], ['target.png', diff.targetPng], ['diff.png', diff.diffPng], ['annotated.png', diff.annotatedPng], ['result.json', JSON.stringify(result)]].map(([name, data]) => fs.writeFile(path.join(dir, name as string), data)));
    progress('分析完成');
    return result;
}
