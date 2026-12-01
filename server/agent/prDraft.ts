import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { explainBranchDiff, peekBranchDiffExplain } from '../ai/diffExplain.js';
import { classifyFile } from '../git/fileClassifier.js';
import { getBranchChangedFiles, git, localBranchExists, repoHash, validRef } from '../git/tree.js';
import { parseOptionalBoolean } from '../http/body.js';
import { HttpError } from '../http/errors.js';
import { getStoredBranchReport, isReportFresh, resolveBranchReport } from '../store/branchReportStore.js';
import { dataHome, writePrivateText, type ConfigStore } from '../store/configStore.js';
import {
    normalizeVerification, type AgentTask, type AnnotationResult, type ChangedFileStat, type DiffExplanationResult,
    type FileCategory, type PrDraftAsset, type PrDraftRequest, type PrDraftResult, type TaskContext, type TaskVerification
} from '../types.js';
import { validateTaskId, type TaskStore } from './taskStore.js';

export interface GeneratePrDraftDeps {
    store: ConfigStore;
    taskStore: TaskStore;
    explainDiffFn?: typeof explainBranchDiff;
}

const cacheKeyPattern = /^[a-f0-9]{16}$/;
const categoryLabels: Record<FileCategory, string> = {
    frontend: '前端', backend: '后端', config: '配置或文档', test: '测试', other: '其他'
};
const imageLabels = [
    ['annotated', '标注重框对比'], ['diff', '像素差异热图'], ['base', '改前原版'], ['target', '改后新版']
] as const;

function draftSource(req: PrDraftRequest): { taskId: string } | { baseRef: string; targetRef: string } {
    const taskId = req.taskId === undefined ? undefined : validateTaskId(req.taskId);
    const { baseRef, targetRef } = req;
    if (taskId && baseRef === undefined && targetRef === undefined) return { taskId };
    if (typeof baseRef !== 'string' || typeof targetRef !== 'string') {
        throw new HttpError(400, '请提供任务 ID（taskId）或完整的分支对（baseRef 和 targetRef）');
    }
    try {
        for (const ref of [baseRef, targetRef]) {
            if (ref !== '__working__') validRef(ref);
        }
    } catch (error) {
        throw new HttpError(400, (error as Error).message);
    }
    return taskId ? { taskId } : { baseRef, targetRef };
}

async function taskFiles(root: string, task: AgentTask): Promise<ChangedFileStat[]> {
    if (task.changedFiles?.length || !task.taskBranch) return task.changedFiles ?? [];
    // 一次读取本地分支的存在性及提交，采纳操作随后删除分支也能完成此次比较。
    const sha = await git(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${task.taskBranch}`).catch(error => {
        if (error.code !== 1) throw error;
    });
    return sha ? getBranchChangedFiles(root, task.sourceRef, sha) : [];
}

async function readAnnotation(hash: string, key: string): Promise<AnnotationResult> {
    const file = path.join(dataHome(), 'cache', hash, key, 'result.json');
    try {
        return JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(404, `未找到批注缓存（${key}）`);
        throw error;
    }
}

async function annotationAssets(hash: string, annotation: AnnotationResult): Promise<PrDraftAsset[]> {
    if (!cacheKeyPattern.test(annotation.cacheKey)) throw new HttpError(500, '批注记录中的缓存标识无效');
    const dir = path.join(dataHome(), 'cache', hash, annotation.cacheKey);
    return Promise.all(imageLabels.map(async ([kind, label]) => {
        const url = annotation[`${kind}ImageUrl`];
        if (!/^\/api\/assets\/(?:[\w-]+\/)*[\w-]+\.png$/.test(url)) throw new HttpError(500, '批注记录中的截图地址无效');
        const filePath = path.join(dir, `${kind}.png`);
        const file = await stat(filePath).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
        });
        return { kind, label, url, ...(file?.isFile() ? { filePath } : {}) };
    }));
}

function inline(text: string): string {
    return text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_\[\]<>|]/g, '\\$&');
}

function routeAndViewport({ route, viewport }: TaskContext): string {
    return [route && `路由 ${route}`, viewport && `视口 ${viewport.width} × ${viewport.height}`].filter(Boolean).join('，');
}

function verificationDetails(
    verification: TaskVerification | undefined, annotation: AnnotationResult | undefined, context?: TaskContext
): string[] {
    if (!verification && !annotation) return [];
    let verdict = '视觉验收待复核';
    if (verification?.skipped) verdict = '已跳过视觉验收';
    else if (verification?.passed != null) verdict = verification.passed ? '视觉验收通过' : '视觉验收未通过';
    const details = [verdict];
    if (verification) {
        const note = verification.reason || verification.note;
        if (note && note !== annotation?.summary) details.push(note);
        if (!verification.skipped && verification.passed !== null) {
            const hits = verification.hitRegions.join('、');
            const effects = verification.sideEffects.map(region => region.title);
            for (const effect of verification.otherRouteEffects ?? []) {
                effects.push(`路由 ${effect.route}（像素变化率 ${(effect.totalDiffRatio * 100).toFixed(2)}%）`);
            }
            details.push(`命中区域：${hits || '无'}`, `副作用：${effects.join('、') || '无'}`);
        }
        const checkedView = verification.annotation ?? context;
        if (checkedView && (!annotation || verification.annotation?.cacheKey !== annotation.cacheKey)) {
            const view = routeAndViewport(checkedView);
            if (view) details.push(`任务验收${view}`);
        }
    }
    if (annotation) {
        details.push(`对比${routeAndViewport(annotation)}，像素变化率 ${(annotation.totalDiffRatio * 100).toFixed(2)}%`, annotation.summary);
    }
    return details;
}

export async function generatePrDraft(repoPath: string, req: PrDraftRequest, deps: GeneratePrDraftDeps): Promise<PrDraftResult> {
    const source = draftSource(req);
    const key = req.annotationCacheKey;
    if (key !== undefined && (typeof key !== 'string' || !cacheKeyPattern.test(key))) {
        throw new HttpError(400, '无效的批注缓存标识（annotationCacheKey）');
    }
    const includeExplain = req.includeDiffExplain === undefined ? true : parseOptionalBoolean(req.includeDiffExplain, 'includeDiffExplain');
    const save = parseOptionalBoolean(req.saveArtifact, 'saveArtifact');
    const root = await git(repoPath, 'rev-parse', '--show-toplevel');
    const hash = repoHash(root);
    let task: AgentTask | undefined;
    let baseRef: string, targetRef: string, changedFiles: ChangedFileStat[];
    if ('taskId' in source) {
        task = await deps.taskStore.require(hash, source.taskId);
        if (task.status === 'draft') throw new HttpError(409, '草稿任务尚无可生成 PR 的产物');
        baseRef = task.sourceRef;
        targetRef = task.taskBranch || baseRef;
        changedFiles = await taskFiles(root, task);
    } else {
        ({ baseRef, targetRef } = source);
        changedFiles = await getBranchChangedFiles(root, baseRef, targetRef);
    }

    const verification = normalizeVerification(task?.verification);
    const annotation = key ? await readAnnotation(hash, key) : verification?.annotation;
    const assets = annotation ? await annotationAssets(hash, annotation) : [];
    let explanation: DiffExplanationResult | undefined;
    let aiExplainStatus: PrDraftResult['aiExplainStatus'];
    let attribution: { headline: string; agentName: string; attentionPoints: string[] } | undefined;
    if (!task && includeExplain && changedFiles.length) {
        parseOptionalBoolean(req.fastMode, 'fastMode');
        if (req.fastMode === false || (deps.explainDiffFn && req.fastMode === undefined)) {
            try {
                explanation = await (deps.explainDiffFn ?? explainBranchDiff)(root, baseRef, targetRef, deps.store, false);
            } catch {
                // 讲解是可选信息，草稿仍使用已读取的 Git 差异。
            }
        } else {
            const peek = await peekBranchDiffExplain(root, baseRef, targetRef, deps.store);
            explanation = peek.cached;
            if (!explanation && (await deps.store.effectiveAi()).explainSourceMode !== 'builtin') {
                const report = await resolveBranchReport(root, targetRef);
                if (report && !report.stale) attribution = report;
            }
            aiExplainStatus = explanation || attribution ? 'ready' : !peek.aiConfigured ? 'static'
                : peek.status === 'in-flight' ? 'in-flight' : 'pending';
        }
        if (explanation?.sourceKind === 'external-agent' && explanation.plainSummary && explanation.agentName) {
            attribution = { ...explanation.plainSummary, agentName: explanation.agentName };
        }
    } else if (includeExplain && (!task || (task.taskBranch && ['done', 'accepted'].includes(task.status)))
        && (await deps.store.effectiveAi()).explainSourceMode !== 'builtin') {
        // 采纳后任务分支可能已删除，使用任务记录中的最后一次提交恢复说明。
        if (!task || await localBranchExists(root, targetRef)) {
            const report = await resolveBranchReport(root, targetRef);
            if (report && !report.stale) attribution = report;
        } else if (task.taskBranchSha) {
            const archived = await getStoredBranchReport(root, targetRef);
            if (archived && isReportFresh(archived.headSha, task.taskBranchSha)) attribution = archived;
        }
    }

    const firstSentence = explanation?.overview.trim().split(/[。！？\r\n]|[.!?](?:\s|$)/, 1)[0];
    const title = (task?.title || attribution?.headline || firstSentence || `${targetRef} → ${baseRef}`).replace(/\s+/g, ' ').trim();
    const lines = [`# ${inline(title)}`, '', '## 变更摘要', '', `- ${task ? '源分支' : '基准分支'}：${inline(baseRef)}`, `- 目标分支：${inline(targetRef)}`];
    if (task) {
        lines.push(`- 来源任务：${inline(task.id)}${task.raceLabel ? `（${inline(task.raceLabel)}）` : ''}`);
        if (!verification && !annotation) {
            const view = routeAndViewport(task.context);
            if (view) lines.push(`- 任务${inline(view)}`);
        }
        if (task.resultSummary) lines.push('', inline(task.resultSummary));
        if (task.notes) lines.push('', `注意点：${inline(task.notes)}`);
    }
    if (attribution) {
        lines.push('', `开发说明来自 ${inline(attribution.agentName)}。`);
        if (attribution.headline !== title) lines.push('', inline(attribution.headline));
        if (attribution.attentionPoints.length) lines.push('', '验收要点', '', ...attribution.attentionPoints.map(point => '- ' + inline(point)));
    }
    if (explanation?.overview) lines.push('', inline(explanation.overview));
    else if (aiExplainStatus) {
        const additions = changedFiles.reduce((sum, file) => sum + file.additions, 0);
        const deletions = changedFiles.reduce((sum, file) => sum + file.deletions, 0);
        lines.push('', `共改动 ${changedFiles.length} 个文件，新增 ${additions} 行，删除 ${deletions} 行。`);
    }

    const details = verificationDetails(verification, annotation, task?.context);
    if (details.length) lines.push('', '## 视觉验收与对比', '', ...details.map(item => `- ${inline(item)}`));
    if (annotation) {
        const highlights = annotation.highlights.length ? annotation.highlights : annotation.regions.map(r => r.title || r.description);
        for (const highlight of highlights) lines.push(`  - ${inline(highlight)}`);
        lines.push('', ...assets.map(asset => `- [${asset.label}](${asset.url})`));
    }
    if (explanation && (explanation.contractChanges.length || explanation.risks.length)) {
        lines.push('', '## 关键代码与契约变化', '');
        for (const change of explanation.contractChanges) lines.push(`- 契约变化：${inline(change)}`);
        for (const risk of explanation.risks) lines.push(`- 风险：${inline(risk)}`);
    }
    lines.push('', `## 改动文件清单（${changedFiles.length} 个文件）`, '',
        '| 分类 | 状态 | 文件路径 | 变更行数 (+add / -del) |', '| --- | --- | --- | ---: |');
    for (const f of changedFiles) {
        lines.push(`| ${categoryLabels[f.category ?? classifyFile(f.path)]} | ${f.status} | ${inline(f.path)} | +${f.additions} / -${f.deletions} |`);
    }
    lines.push('', '## 自检清单', '', '- [ ] 类型检查通过',
        `- [${verification?.passed && !verification.skipped ? 'x' : ' '}] 视觉验收通过`, '- [ ] 已复核改动影响面', '');

    const markdown = lines.join('\n');
    const now = new Date();
    const result: PrDraftResult = {
        title, markdown, baseRef, targetRef, changedFiles, assets, createdAt: now.toISOString(),
        ...(aiExplainStatus ? {
            aiExplainStatus, aiPending: aiExplainStatus === 'in-flight' || aiExplainStatus === 'pending',
            ...(explanation ? { diffExplain: explanation } : {})
        } : {}),
        ...(task ? { taskId: task.id } : {}), ...(details.length ? { verificationSummary: details.join('\n') } : {})
    };
    if (save) {
        const slug = (task?.id ?? targetRef).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 64).replace(/^-+|-+$/g, '') || 'pr';
        const filename = `${slug}-${randomUUID()}-${now.getTime()}.md`;
        result.savedPath = path.join(dataHome(), 'projects', hash, 'pr-drafts', filename);
        await writePrivateText(result.savedPath, markdown);
    }
    return result;
}
