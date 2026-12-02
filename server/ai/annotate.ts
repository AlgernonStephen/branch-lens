import { createHash } from 'node:crypto';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { dataHome, ConfigStore, writePrivateJson } from '../store/configStore.js';
import { repoHash, resolveRefToSha, getBranchDiff, getBranchChangedFiles } from '../git/tree.js';
import { annotationSummaryDirectoryMtime, recordAnnotationSummary } from '../context.js';
import { InstancePool } from '../runner/pool.js';
import { capturePage } from './capture.js';
import { diffRegionsAsync } from './diffRegions.js';
import { describeChanges } from './providers.js';
import { aiTransportCacheParts } from './apiConfig.js';
import type { AnnotatedRegion, AnnotationResult, ChangedFileStat, RepoSessionData } from '../types.js';

interface ParsedDomHint {
    tag: string;
    text: string;
}

function parseDomHints(hints: string[]): { removed: ParsedDomHint[]; added: ParsedDomHint[] } {
    const removed: ParsedDomHint[] = [];
    const added: ParsedDomHint[] = [];
    for (const raw of hints) {
        const isRemoved = raw.startsWith('消失：');
        const isAdded = raw.startsWith('新增：');
        if (!isRemoved && !isAdded) continue;
        const body = raw.slice(3);
        const sep = body.indexOf('：');
        const tag = (sep > 0 ? body.slice(0, sep) : '元素').trim().toLowerCase();
        const text = (sep > 0 ? body.slice(sep + 1) : body).replace(/\s+/g, ' ').trim();
        if (!text) continue;
        (isRemoved ? removed : added).push({ tag, text });
    }
    return { removed, added };
}

function clipText(text: string, max = 14): string {
    return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function applySmartLocalFallback(regions: AnnotatedRegion[], gitFiles: ChangedFileStat[],
    removalHint = '，可按住空格键闪看原版核对'): {
    summary: string;
    highlights: string[];
} {
    const frontendFiles = gitFiles.filter(f => f.isFrontend).slice(0, 5).map(f => f.path);
    const fallbackFiles = frontendFiles.length > 0 ? frontendFiles : gitFiles.slice(0, 5).map(f => f.path);

    for (const r of regions) {
        const pos = r.normBox.y < 0.28 ? '顶部' : r.normBox.y > 0.68 ? '底部' : '中部';
        const { removed, added } = parseDomHints(r.domHints || []);
        r.relatedFiles = fallbackFiles;

        if (removed.length > 0 && added.length === 0) {
            r.category = '删除';
            const first = clipText(removed[0].text, 14);
            r.title = `移除「${first}」`;
            r.beforeDesc = removed.slice(0, 3).map(x => `${x.tag}「${clipText(x.text, 34)}」`).join('、');
            r.afterDesc = '该区域内容在新版中已移除';
            r.description = `原版页面${pos}的 ${removed.length} 处内容在新版中已被移除${removalHint}。`;
        }
        else if (added.length > 0 && removed.length === 0) {
            r.category = '新增';
            const first = clipText(added[0].text, 14);
            r.title = `新增「${first}」`;
            r.beforeDesc = '原版该区域未包含此内容';
            r.afterDesc = added.slice(0, 3).map(x => `${x.tag}「${clipText(x.text, 34)}」`).join('、');
            r.description = `新版在页面${pos}新增了 ${added.length} 处展示元素。`;
        }
        else if (removed.length > 0 && added.length > 0) {
            const sameTag = removed[0].tag === added[0].tag;
            const oldTxt = clipText(removed[0].text, 10);
            const newTxt = clipText(added[0].text, 10);
            r.category = sameTag && removed.length <= 2 && added.length <= 2 ? '文案变更' : '布局移动';
            r.title = oldTxt !== newTxt
                ? `「${oldTxt}」改为「${newTxt}」`
                : `页面${pos}内容与排版调整`;
            r.beforeDesc = removed.slice(0, 2).map(x => clipText(x.text, 40)).join('；');
            r.afterDesc = added.slice(0, 2).map(x => clipText(x.text, 40)).join('；');
            r.description = `页面${pos}区域发生内容替换或结构调整，涉及 ${removed.length} 处旧元素与 ${added.length} 处新元素。`;
        }
        else {
            r.category = '样式调整';
            r.title = `页面${pos}视觉样式调整`;
            r.beforeDesc = '原版视觉配色与样式';
            r.afterDesc = `新版该区域像素变化占比 ${Math.max(1, Math.round(r.diffRatio * 100))}%`;
            r.description = `页面${pos}区域未检测到文字增删，但配色、背景、边框或间距等视觉样式发生了明显变化。`;
        }
    }

    const highlights = regions.map(r => r.title);
    const preview = highlights.slice(0, 2).join('、');
    const summary = regions.length === 1
        ? `共 1 处变化：${preview}`
        : `共 ${regions.length} 处变化：${preview}${regions.length > 2 ? ' 等' : ''}`;
    return { summary, highlights };
}

export async function annotate(repo: string, pool: InstancePool, store: ConfigStore, input: {
    baseRef: string;
    targetRef: string;
    route?: string;
    width?: number;
    height?: number;
    forceRefresh?: boolean;
    skipAi?: boolean;
    onDiffComputed?: (raw: { width: number; height: number; data: Uint8Array }) => void;
}, progress: (s: string) => void, session?: RepoSessionData | null,
capture: typeof capturePage = capturePage): Promise<AnnotationResult> {
    const [config, ai] = await Promise.all([store.getRepoConfig(repo), store.effectiveAi()]);
    const route = input.route || config.defaultRoute || '/', width = input.width || 1280, height = input.height || 800;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 100 || height < 100 || width > 4096 || height > 4096)
        throw new Error('视口尺寸无效');
    const [baseSha, targetSha] = await Promise.all([resolveRefToSha(repo, input.baseRef), resolveRefToSha(repo, input.targetRef)]);
    const provider = input.skipAi ? 'local-skip-ai' : ai.provider;
    const key = createHash('sha256').update(JSON.stringify(['v2', baseSha, targetSha, route, width, height, provider,
        ai.model, ai.baseUrl, ...aiTransportCacheParts(ai)])).digest('hex').slice(0, 16);
    const hash = repoHash(repo), root = path.resolve(dataHome(), 'cache', hash), dir = path.join(root, key);
    if (!input.forceRefresh)
        try {
            return { ...JSON.parse(await fs.readFile(path.join(dir, 'result.json'), 'utf8')), cached: true };
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
                throw e;
        }
    progress('正在启动基础版本和目标版本');
    const previewConfig = config.maxConcurrentInstances === 1 ? { ...config, maxConcurrentInstances: 2 } : config;
    const [base, target] = await Promise.all([
        pool.start(repo, input.baseRef, { waitReady: true, config: previewConfig }),
        pool.start(repo, input.targetRef, { waitReady: true, config: previewConfig })
    ]);
    if (base.status !== 'ready' || !base.previewUrl)
        throw new Error(base.error || '基础版本启动失败');
    if (target.status !== 'ready' || !target.previewUrl)
        throw new Error(target.error || '目标版本启动失败');
    progress('正在采集基础版本和目标版本');
    const [a, b, gitDiff] = await Promise.all([
        capture(base.previewUrl, route, { width, height }, session),
        capture(target.previewUrl, route, { width, height }, session),
        input.skipAi ? getBranchChangedFiles(repo, input.baseRef, input.targetRef).then(files => ({ files, patch: '' }))
            : getBranchDiff(repo, input.baseRef, input.targetRef)
    ]);
    progress('正在分析页面差异');
    const diff = await diffRegionsAsync(a.png, b.png, a.dom, b.dom);
    input.onDiffComputed?.({ width: diff.width, height: diff.height, data: diff.diffData });
    let aiPowered = false, reason = '', summary = `发现 ${diff.regions.length} 处页面变化`, highlights: string[] = [];
    if (diff.regions.length === 0) {
        summary = '两个版本在当前路由下画面完全一致，未检测到视觉变化';
    }
    else if (input.skipAi) {
        ({ summary, highlights } = applySmartLocalFallback(diff.regions, gitDiff.files));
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
            const local = applySmartLocalFallback(diff.regions, gitDiff.files);
            summary = local.summary;
            highlights = local.highlights;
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
    const before = await annotationSummaryDirectoryMtime(root);
    await fs.mkdir(dir, { recursive: true });
    const after = await annotationSummaryDirectoryMtime(root);
    await Promise.all(Object.entries({ 'base.png': diff.basePng, 'target.png': diff.targetPng, 'diff.png': diff.diffPng,
        'annotated.png': diff.annotatedPng }).map(([name, data]) => fs.writeFile(path.join(dir, name), data)));
    await writePrivateJson(path.join(dir, 'result.json'), result);
    recordAnnotationSummary(hash, input.targetRef, targetSha, summary, result.createdAt, { root, cacheKey: key, before, after });
    progress('分析完成');
    return result;
}
