import { createHash } from 'node:crypto';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { ConfigStore, dataHome } from '../store/configStore.js';
import { getBranchDiff, git, repoHash, resolveRefToSha } from '../git/tree.js';
import { analyzeBranchDiff } from './providers.js';
import type { BranchAnalysis, BranchNode, ChangedFileStat } from '../types.js';

function snapshotFolder(ref: string, sha: string): string {
    const safeRef = ref.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    const refHash = createHash('sha256').update(ref).digest('hex').slice(0, 8);
    return `${safeRef}_${refHash}_${sha.startsWith('working-') ? sha : sha.slice(0, 7)}`;
}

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

export async function loadCachedBranchAnalyses(hash: string): Promise<Map<string, BranchAnalysis>> {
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
        try {
            const parsed = JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')) as BranchAnalysis;
            if (!parsed || typeof parsed.ref !== 'string' || typeof parsed.sha !== 'string') continue;
            const key = JSON.stringify([parsed.ref, parsed.sha]);
            const prev = latest.get(key);
            if (!prev || Date.parse(parsed.createdAt) > Date.parse(prev.createdAt) || (parsed.aiPowered && !prev.aiPowered)) {
                latest.set(key, parsed);
            }
        }
        catch {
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
    const ai = await store.effectiveAi();
    const hash = repoHash(repo);
    const sha = branch.isWorkingTree ? await resolveRefToSha(repo, branch.ref) : branch.sha;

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

    const [baseThumb, targetThumb] = await Promise.all([
        readThumbnail(hash, comparedToRef, comparedToSha),
        readThumbnail(hash, branch.ref, sha)
    ]);
    const hasBothThumbs = !!(baseThumb && targetThumb);

    const cacheKey = createHash('sha256')
        .update(JSON.stringify(['v1', branch.ref, sha, comparedToSha, ai.provider, ai.model || '', !!ai.apiKey, hasBothThumbs]))
        .digest('hex')
        .slice(0, 16);
    const dir = path.join(dataHome(), 'branch-analysis', hash);
    const cacheFile = path.join(dir, `${cacheKey}.json`);

    if (!forceRefresh) {
        try {
            const cached = JSON.parse(await fs.readFile(cacheFile, 'utf8')) as BranchAnalysis;
            if (cached && cached.summary) return cached;
        }
        catch {
        }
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
    const gitDiff = await getBranchDiff(repo, diffBase, branch.ref);

    let summary = '';
    let highlights: string[] = [];
    let tags: string[] = [];
    let aiPowered = false;
    let fallbackReason: string | undefined;

    if (ai.provider !== 'none' && ai.apiKey) {
        try {
            const aiOut = await analyzeBranchDiff(ai, {
                branchLabel: branch.label,
                comparedToLabel,
                commits,
                files: gitDiff.files,
                patch: gitDiff.patch,
                baseScreenshot: baseThumb,
                targetScreenshot: targetThumb
            });
            summary = aiOut.summary;
            highlights = aiOut.highlights;
            tags = aiOut.tags;
            aiPowered = true;
        }
        catch (e) {
            fallbackReason = e instanceof Error ? e.message : 'AI 分析请求失败';
            const local = buildLocalBranchFallback(branch, comparedToLabel, commits, gitDiff.files);
            summary = local.summary;
            highlights = local.highlights;
            tags = local.tags;
        }
    }
    else {
        fallbackReason = '尚未配置 Google Gemini API Key，当前为基于 Git 提交与代码文件的本地摘要';
        const local = buildLocalBranchFallback(branch, comparedToLabel, commits, gitDiff.files);
        summary = local.summary;
        highlights = local.highlights;
        tags = local.tags;
    }

    const result: BranchAnalysis = {
        ref: branch.ref,
        sha,
        comparedToRef,
        comparedToSha,
        comparedToLabel,
        summary,
        highlights,
        tags,
        aiPowered,
        aiProvider: aiPowered ? ai.provider : undefined,
        aiModel: aiPowered ? (ai.model || (ai.provider === 'gemini' ? 'gemini-2.5-flash' : undefined)) : undefined,
        usedScreenshots: aiPowered && hasBothThumbs,
        fallbackReason,
        createdAt: new Date().toISOString()
    };

    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(cacheFile, JSON.stringify(result, null, 2));
    return result;
}
