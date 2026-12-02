import { createHash } from 'node:crypto';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { ConfigStore, dataHome, writePrivateJson } from '../store/configStore.js';
import { getBranchDiff, git, repoHash, resolveRefToSha, snapshotFolder } from '../git/tree.js';
import { resolveBranchReport } from '../store/branchReportStore.js';
import { agentOnlyReason, reportBranchAnalysis } from './reportAnalysis.js';
import { analyzeBranchDiffWithCodex, codexExplainOptions, LOCAL_CODEX_NAME } from './codexExplain.js';
import { aiModelName, analyzeBranchDiff } from './providers.js';
import { aiTransportCacheParts, isAiConfigured } from './apiConfig.js';
import type { BranchAnalysis, BranchNode, ChangedFileStat, ExplainSourceMode } from '../types.js';

async function readThumbnail(hash: string, ref: string, sha: string): Promise<Buffer | null> {
    const folder = snapshotFolder(ref, sha);
    try {
        return await fs.readFile(path.join(dataHome(), 'snapshots', hash, folder, 'thumbnail.png'));
    }
    catch {
        return null;
    }
}

function buildLocalBranchFallback(branch: BranchNode, comparedToLabel: string, commits: string[], files: ChangedFileStat[]): {
    summary: string;
    highlights: string[];
    tags: string[];
} {
    const frontendFiles = files.filter(f => f.isFrontend);
    const totalAdd = files.reduce((s, f) => s + f.additions, 0);
    const totalDel = files.reduce((s, f) => s + f.deletions, 0);
    const hasCss = files.some(f => /\.(css|scss|less)$/i.test(f.path));
    const hasUi = files.some(f => /\.(tsx|jsx|vue|svelte|html)$/i.test(f.path));
    const tags: string[] = [];
    if (hasUi) tags.push('UI 视觉');
    if (hasCss) tags.push('样式重构');
    if (tags.length === 0) tags.push('逻辑调整');

    const headSubject = (commits[0] || branch.subject || '').replace(/^[a-f0-9]{7,}\s+/, '').trim();
    const summary = headSubject
        ? `相较 ${comparedToLabel}：${headSubject}`
        : `相较 ${comparedToLabel} 改动了 ${files.length} 个文件（+${totalAdd} / -${totalDel}）`;

    const highlights: string[] = [];
    if (commits.length > 0) {
        highlights.push(`包含 ${commits.length} 条增量提交，最新提交：${headSubject || commits[0]}`);
    }
    if (frontendFiles.length > 0) {
        const sample = frontendFiles.slice(0, 3).map(f => path.basename(f.path)).join('、');
        highlights.push(`涉及 ${frontendFiles.length} 个前端视图/样式文件：${sample}${frontendFiles.length > 3 ? ' 等' : ''}`);
    }
    if (files.length > 0) {
        highlights.push(`累计代码增删 +${totalAdd} / -${totalDel} 行（共 ${files.length} 个文件）`);
    }
    else {
        highlights.push('与前置基准版本代码内容一致，暂无未合并的文件差异。');
    }

    return { summary, highlights, tags: tags.slice(0, 2) };
}

export function localNodeAnalysis(branch: BranchNode, sha: string): BranchAnalysis {
    const parent = branch.parentBranch || branch.ref;
    return {
        ref: branch.ref, sha, comparedToRef: parent, comparedToSha: branch.mergeBaseSha || branch.sha, comparedToLabel: parent,
        summary: branch.subject, highlights: branch.changedFilesCount ? [`涉及 ${branch.changedFilesCount} 个改动文件`] : [], tags: [],
        sourceKind: 'static', aiPowered: false, usedScreenshots: false, createdAt: new Date().toISOString()
    };
}

export async function branchAnalysisSettings(store: ConfigStore): Promise<{
    ai: Awaited<ReturnType<ConfigStore['effectiveAi']>>;
    sourceMode: ExplainSourceMode;
    codex: Awaited<ReturnType<typeof codexExplainOptions>> | undefined;
    profile: string;
}> {
    const ai = await store.effectiveAi();
    const sourceMode = ai.explainSourceMode ?? 'agent-first';
    const codex = ai.provider === 'codex-agent' && sourceMode !== 'agent-only' ? await codexExplainOptions(ai, store) : undefined;
    const profile = JSON.stringify([sourceMode, ai.provider, codex?.model ?? ai.model, codex?.effort, isAiConfigured(ai), ...aiTransportCacheParts(ai)]);
    return { ai, sourceMode, codex, profile };
}

async function readCachedAnalysis(file: string) {
    try {
        const entry = JSON.parse(await fs.readFile(file, 'utf8')) as BranchAnalysis & { profile?: string; reportId?: string };
        if (!entry?.summary || !entry.profile || typeof entry.ref !== 'string' || typeof entry.sha !== 'string') return null;
        const { profile, reportId, ...analysis } = entry;
        return { profile, reportId, analysis };
    } catch (error) {
        if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}

export async function loadCachedBranchAnalyses(hash: string, profile: string): Promise<Map<string, BranchAnalysis>> {
    const dir = path.join(dataHome(), 'branch-analysis', hash);
    let files: string[];
    try {
        files = await fs.readdir(dir);
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT')
            return new Map();
        throw e;
    }
    const latest = new Map<string, BranchAnalysis>();
    for (const f of files) {
        if (!f.endsWith('.json')) continue;
        const entry = await readCachedAnalysis(path.join(dir, f));
        if (entry?.profile !== profile) continue;
        const { analysis, reportId } = entry;
        const key = JSON.stringify([analysis.ref, analysis.sha, reportId]);
        const prev = latest.get(key);
        if (!prev || Date.parse(analysis.createdAt) > Date.parse(prev.createdAt) || (analysis.aiPowered && !prev.aiPowered)) {
            latest.set(key, analysis);
        }
    }
    return latest;
}

export async function analyzeBranchEvolution(
    repo: string,
    branch: BranchNode,
    allBranches: BranchNode[],
    baseBranch: string,
    store: ConfigStore,
    forceRefresh = false
): Promise<BranchAnalysis> {
    const { ai, sourceMode, codex, profile } = await branchAnalysisSettings(store);
    const hash = repoHash(repo);
    const sha = branch.isWorkingTree ? await resolveRefToSha(repo, branch.ref) : branch.sha;

    const report = sourceMode === 'builtin' ? null : await resolveBranchReport(repo, branch.ref, sha);
    if (report && !report.stale) return reportBranchAnalysis(report, branch);

    // 确定前置对比版本：优先父分支（或分叉点提交）；主干自身则对比其前一个主干提交
    let comparedToRef = branch.parentBranch || baseBranch;
    let comparedToSha = branch.mergeBaseSha || '';
    let comparedToLabel = comparedToRef;

    if (branch.isBase) {
        try {
            comparedToSha = await git(repo, 'rev-parse', '--verify', `${branch.sha}~1`);
            comparedToRef = comparedToSha;
            comparedToLabel = `${baseBranch}@${comparedToSha.slice(0, 7)}`;
        }
        catch {
            comparedToSha = branch.sha;
            comparedToRef = branch.ref;
            comparedToLabel = `${baseBranch}（初始版本）`;
        }
    }
    else {
        const parentNode = allBranches.find(b => b.ref === comparedToRef);
        if (!comparedToSha) {
            comparedToSha = parentNode?.sha || await resolveRefToSha(repo, comparedToRef);
        }
        if (comparedToSha === sha && !branch.isWorkingTree) {
            // 该分支已并入主干（merge-base 等于分支自身提交），自动回退到其前一个父提交对比，避免空 Diff
            try {
                const prevSha = await git(repo, 'rev-parse', '--verify', `${branch.sha}~1`);
                comparedToSha = prevSha;
                comparedToRef = prevSha;
                comparedToLabel = `上一版本 @ ${prevSha.slice(0, 7)}`;
            }
            catch {
                comparedToLabel = `${baseBranch} @ ${comparedToSha.slice(0, 7)}`;
            }
        }
        else if (comparedToRef === baseBranch && parentNode && comparedToSha !== parentNode.sha) {
            comparedToLabel = `${baseBranch} @ ${comparedToSha.slice(0, 7)}`;
        }
        else {
            comparedToLabel = comparedToRef;
        }
    }

    const [baseThumb, targetThumb] = codex || sourceMode === 'agent-only' ? [null, null] : await Promise.all([
        readThumbnail(hash, comparedToRef, comparedToSha),
        readThumbnail(hash, branch.ref, sha)
    ]);
    const hasBothThumbs = !!(baseThumb && targetThumb);

    const cacheKey = createHash('sha256')
        .update(JSON.stringify(['v2', branch.ref, sha, comparedToSha, profile, report?.id, hasBothThumbs]))
        .digest('hex')
        .slice(0, 16);
    const dir = path.join(dataHome(), 'branch-analysis', hash);
    const cacheFile = path.join(dir, `${cacheKey}.json`);

    if (!forceRefresh) {
        const cached = await readCachedAnalysis(cacheFile);
        if (cached) return cached.analysis;
    }

    let commits: string[] = [];
    try {
        const range = branch.isWorkingTree ? `${comparedToSha}..HEAD` : `${comparedToSha}..${branch.sha}`;
        const logRaw = await git(repo, 'log', '-15', '--format=%h %s', range);
        commits = logRaw.split('\n').filter(Boolean);
    }
    catch {
        commits = branch.recentCommits.slice(0, 8).map(c => `${c.shortSha} ${c.subject}`);
    }

    const diffBase = comparedToSha || comparedToRef;
    const gitDiff = await getBranchDiff(repo, diffBase, branch.isWorkingTree ? branch.ref : sha);

    let content = buildLocalBranchFallback(branch, comparedToLabel, commits, gitDiff.files);
    let engine: Pick<BranchAnalysis, 'aiPowered' | 'sourceKind' | 'agentName' | 'aiProvider' | 'aiModel' | 'usedScreenshots' | 'fallbackReason'> = {
        aiPowered: false, sourceKind: 'static', usedScreenshots: false
    };
    if (sourceMode === 'agent-only') {
        engine.fallbackReason = agentOnlyReason(report);
    } else if (codex || isAiConfigured(ai)) {
        try {
            const input = {
                branchLabel: branch.label, comparedToLabel, commits, files: gitDiff.files, patch: gitDiff.patch,
                baseScreenshot: baseThumb, targetScreenshot: targetThumb
            };
            content = codex ? await analyzeBranchDiffWithCodex(repo, input, codex) : await analyzeBranchDiff(ai, input);
            engine = {
                aiPowered: true, aiProvider: ai.provider, aiModel: codex?.model ?? aiModelName(ai), usedScreenshots: hasBothThumbs,
                ...(codex ? { sourceKind: 'builtin-agent', agentName: LOCAL_CODEX_NAME } : { sourceKind: 'builtin-api' })
            };
        } catch {
            engine.fallbackReason = codex ? '本地 Codex 解读失败，已使用本地分支摘要。' : 'AI 分析失败，已使用本地分支摘要。';
        }
    }

    const result: BranchAnalysis = {
        ref: branch.ref,
        sha,
        comparedToRef,
        comparedToSha,
        comparedToLabel,
        ...content, ...engine,
        ...(report?.stale ? { reportStale: true, reportSha: report.headSha } : {}),
        createdAt: new Date().toISOString()
    };

    await writePrivateJson(cacheFile, { ...result, profile, reportId: report?.id });
    return result;
}
