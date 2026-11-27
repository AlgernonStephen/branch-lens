import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { dataHome } from '../store/configStore.js';
import { git, repoHash } from './tree.js';
import { HttpError } from '../http/errors.js';
import type { BranchDeletePlan } from '../types.js';
import type { HygieneRuntimeDeps } from './hygiene.js';

interface LocalBranchMeta {
    ref: string;
    sha: string;
    date: string;
    upstreamShort: string;
    upstreamRemote: string;
    upstreamRemoteRef: string;
}

interface WorktreeEntry {
    path: string;
    head: string;
    branch: string;
}

function worktreeSlotForRef(ref: string): string {
    return createHash('sha256').update(ref).digest('hex').slice(0, 16);
}

function snapshotPrefixForRef(ref: string): string {
    const safeRef = ref.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    const refHash = createHash('sha256').update(ref).digest('hex').slice(0, 8);
    return `${safeRef}_${refHash}_`;
}

export async function inspectLocalBranches(root: string, baseBranchOverride?: string): Promise<{
    branches: LocalBranchMeta[];
    baseBranch: string;
    currentBranch: string;
}> {
    const raw = await git(
        root,
        'for-each-ref',
        '--format=%(refname:short)%00%(objectname)%00%(committerdate:iso-strict)%00%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)',
        'refs/heads'
    );
    const branches: LocalBranchMeta[] = raw
        .split('\n')
        .filter(Boolean)
        .map((line) => {
            const [ref, sha, date, upstreamShort = '', upstreamRemote = '', upstreamRemoteRef = ''] = line.split('\0');
            return { ref, sha, date, upstreamShort, upstreamRemote, upstreamRemoteRef };
        });
    if (branches.length === 0) {
        throw new HttpError(400, '仓库没有本地分支或提交');
    }
    const currentBranch = await git(root, 'branch', '--show-current');
    const baseBranch = baseBranchOverride || ['main', 'master', currentBranch, branches[0].ref].find(
        candidate => branches.some(b => b.ref === candidate)
    )!;
    if (!branches.some(b => b.ref === baseBranch)) {
        throw new HttpError(400, `基础分支「${baseBranch}」不存在`);
    }
    return { branches, baseBranch, currentBranch };
}

export async function listMergedBranches(root: string, baseBranch: string): Promise<Set<string>> {
    const raw = await git(root, 'branch', '--merged', baseBranch, '--format=%(refname:short)');
    return new Set(raw.split('\n').map(s => s.trim()).filter(Boolean));
}

async function listWorktrees(root: string): Promise<WorktreeEntry[]> {
    const raw = await git(root, 'worktree', 'list', '--porcelain');
    return raw.split('\n\n').map(block => {
        const fields = block.split('\n');
        const value = (key: string) => fields.find(line => line.startsWith(key))?.slice(key.length) ?? '';
        return { path: value('worktree '), head: value('HEAD '), branch: value('branch ') };
    });
}

async function canonicalPath(target: string): Promise<string> {
    const resolved = path.resolve(target);
    try {
        return await fs.realpath(resolved);
    }
    catch {
        return resolved;
    }
}

function isInsideDir(candidate: string, parentDir: string): boolean {
    const normalizedParent = parentDir.endsWith(path.sep) ? parentDir : parentDir + path.sep;
    return candidate.startsWith(normalizedParent);
}

async function entriesIfPresent(dir: string): Promise<string[]> {
    try { return await fs.readdir(dir); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
    }
}

async function cacheMentionsRef(file: string, ref: string, keys: string[]): Promise<boolean> {
    try {
        const data = JSON.parse(await fs.readFile(file, 'utf8'));
        return keys.some(key => data?.[key] === ref);
    }
    catch (error) {
        if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
    }
}

async function collectBranchCachePaths(hash: string, ref: string): Promise<string[]> {
    const snapshots = path.join(dataHome(), 'snapshots', hash);
    const cache = path.join(dataHome(), 'cache', hash);
    const analysis = path.join(dataHome(), 'branch-analysis', hash);
    const prefix = snapshotPrefixForRef(ref);
    const paths = (await entriesIfPresent(snapshots)).filter(name => name.startsWith(prefix))
        .map(name => path.join(snapshots, name));
    for (const key of await entriesIfPresent(cache)) {
        if (!/^[a-f0-9]{16}$/.test(key)) continue;
        const dir = path.join(cache, key);
        if (await cacheMentionsRef(path.join(dir, 'result.json'), ref, ['baseRef', 'targetRef'])) paths.push(dir);
    }
    for (const name of await entriesIfPresent(analysis)) {
        const file = path.join(analysis, name);
        if (name.endsWith('.json') && await cacheMentionsRef(file, ref, ['ref'])) paths.push(file);
    }
    return paths.sort();
}

async function resolveUpstreamRemote(
    root: string,
    branch: LocalBranchMeta
): Promise<{
    hasRemote: boolean;
    remoteRef?: string;
    remoteName?: string;
    remoteBranch?: string;
    remoteSha?: string;
}> {
    if (!branch.upstreamShort) {
        return { hasRemote: false };
    }
    const remoteName = branch.upstreamRemote;
    const rawRemoteRef = branch.upstreamRemoteRef;
    if (!remoteName || remoteName.startsWith('-') || !rawRemoteRef) {
        return { hasRemote: false };
    }
    const remoteBranch = rawRemoteRef.startsWith('refs/heads/')
        ? rawRemoteRef.slice('refs/heads/'.length)
        : '';
    if (!remoteBranch || remoteBranch.startsWith('-')) {
        return { hasRemote: false };
    }
    // 确认该 upstream 对应的本地远程追踪引用存在，并读取远程 SHA 供撤销提示使用
    let remoteSha: string;
    try {
        remoteSha = await git(root, 'rev-parse', '--verify', '--quiet', `refs/remotes/${branch.upstreamShort}`);
    }
    catch {
        return { hasRemote: false };
    }
    return {
        hasRemote: true,
        remoteRef: branch.upstreamShort,
        remoteName,
        remoteBranch,
        remoteSha
    };
}

interface InternalDeletePlan {
    plan: BranchDeletePlan;
    hash: string;
    baseBranch: string;
    currentBranch: string;
    unmergedCount: number;
    remoteName?: string;
    remoteBranch?: string;
    remoteSha?: string;
}

export async function buildDeletePlan(
    root: string,
    ref: string,
    deps: Pick<HygieneRuntimeDeps, 'pool' | 'baseBranchOverride'>
): Promise<InternalDeletePlan> {
    const hash = repoHash(root);

    const { branches, baseBranch, currentBranch } = await inspectLocalBranches(root, deps.baseBranchOverride);
    if (ref === baseBranch) {
        throw new HttpError(400, `不能删除主干基准分支「${baseBranch}」`);
    }
    if (ref === currentBranch) {
        throw new HttpError(400, `不能删除当前检出的分支「${currentBranch}」`);
    }

    const target = branches.find(b => b.ref === ref);
    if (!target) {
        throw new HttpError(404, `本地分支「${ref}」不存在`);
    }

    const [mergedSet, worktreesList, cacheDirs, upstream] = await Promise.all([
        listMergedBranches(root, baseBranch),
        listWorktrees(root),
        collectBranchCachePaths(hash, ref),
        resolveUpstreamRemote(root, target)
    ]);

    const isMerged = mergedSet.has(ref);
    const unmergedCount = isMerged
        ? 0
        : Number(await git(root, 'rev-list', '--count', `${baseBranch}..${ref}`)) || 0;

    const blProjectRoot = await canonicalPath(path.join(dataHome(), 'projects', hash));
    const blWorktreeDir = path.join(blProjectRoot, 'worktrees');
    const expectedSlotPath = path.join(blWorktreeDir, worktreeSlotForRef(ref));
    const canonicalRoot = await canonicalPath(root);

    const instance = deps.pool.instances.get(ref);
    const runningInstance = !!instance && !['stopped', 'error'].includes(instance.status);
    let instanceWtCanonical: string | null = null;
    if (instance?.worktreePath) {
        const instWt = await canonicalPath(instance.worktreePath);
        if (isInsideDir(instWt, blProjectRoot)) {
            instanceWtCanonical = instWt;
        }
    }

    // 严格归属判断：绝不按 SHA 推断归属；仅移除按 slot 命名规则明确属于该 ref、
    // 或由 pool 中该 ref 对应实例持有、或在 BranchLens 目录内直接检出该分支的 worktree。
    // 仅仅 SHA 相同的 detached worktree 一律保留，并在 warnings 中明确提示。
    const ownedWorktrees = new Set<string>();
    const sameShaKeptWorktrees: string[] = [];
    const externalWorktrees: string[] = [];

    for (const wt of worktreesList) {
        const wtCanonical = await canonicalPath(wt.path);
        if (wtCanonical === canonicalRoot)
            continue;
        const isBranchLensWt = isInsideDir(wtCanonical, blProjectRoot);
        const matchesSlot = wtCanonical === expectedSlotPath;
        const matchesInstanceSlot = instanceWtCanonical !== null && wtCanonical === instanceWtCanonical;
        const matchesCheckedOutBranch = wt.branch === `refs/heads/${ref}`;

        if (isBranchLensWt && (matchesSlot || matchesInstanceSlot || matchesCheckedOutBranch)) {
            ownedWorktrees.add(wtCanonical);
        }
        else if (!isBranchLensWt && matchesCheckedOutBranch) {
            externalWorktrees.push(wt.path);
        }
        else if (wt.head === target.sha && !wt.branch) {
            sameShaKeptWorktrees.push(wt.path);
        }
    }

    // 若按 slot 命名规则或当前实例对应的目录仍存在于磁盘（即便已脱离 git worktree 列表），仍纳入清理清单
    for (const explicitCandidate of [expectedSlotPath, ...(instanceWtCanonical ? [instanceWtCanonical] : [])]) {
        try {
            await fs.access(explicitCandidate);
            ownedWorktrees.add(explicitCandidate);
        }
        catch {
        }
    }

    const worktrees = [...ownedWorktrees].sort();
    const warnings: string[] = [];
    if (!isMerged) {
        warnings.push(`该分支有 ${unmergedCount} 个提交尚未合并进 ${baseBranch}`);
    }
    if (runningInstance) {
        warnings.push('该分支有正在运行的预览实例，删除前将自动停止');
    }
    if (worktrees.length > 0) {
        warnings.push(`将一并移除 ${worktrees.length} 个明确归属该分支的 BranchLens worktree`);
    }
    if (sameShaKeptWorktrees.length > 0) {
        warnings.push(`存在 ${sameShaKeptWorktrees.length} 个同 SHA 但非本分支专属的 detached worktree，将予以保留：${sameShaKeptWorktrees.join('、')}`);
    }
    if (externalWorktrees.length > 0) {
        warnings.push(`该分支正被外部 worktree 检出（${externalWorktrees.join('、')}），删除本地分支可能会失败`);
    }
    if (upstream.hasRemote && upstream.remoteRef) {
        warnings.push(`存在关联的远程追踪分支 ${upstream.remoteRef}（仅在勾选删除远程分支时清理）`);
    }

    return {
        plan: {
            ref,
            sha: target.sha,
            isMerged,
            hasRemote: upstream.hasRemote,
            remoteRef: upstream.remoteRef,
            worktrees,
            cacheDirs,
            runningInstance,
            warnings
        },
        hash,
        baseBranch,
        currentBranch,
        unmergedCount,
        remoteName: upstream.remoteName,
        remoteBranch: upstream.remoteBranch,
        remoteSha: upstream.remoteSha
    };
}
