import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { dataHome } from '../store/configStore.js';
import { git, repoHash, validRef } from './tree.js';
import { withRepoLock } from '../core/repoLock.js';
import { HttpError } from '../http/errors.js';
import type { InstancePool } from '../runner/pool.js';
import type {
    BranchDeletePlan,
    BranchDeleteRequest,
    BranchDeleteResult,
    StaleBranchItem
} from '../types.js';

const UNDO_TTL_MS = 7 * 24 * 60 * 60 * 1000;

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

interface UndoDeleteRecord {
    token: string;
    ref: string;
    sha: string;
    deletedAt: string;
    expiresAt: string;
}

export interface HygieneRuntimeDeps {
    pool: InstancePool;
    baseBranchOverride?: string;
    onRepoMutated?: () => Promise<void>;
}

export interface UndoDeleteResult {
    ref: string;
    sha: string;
    restored: true;
}

export function validateBranchRef(ref: unknown): string {
    if (typeof ref !== 'string' || !ref.trim()) {
        throw new HttpError(400, '请提供有效的分支名称');
    }
    if (ref === '__working__') {
        throw new HttpError(400, '不能删除当前工作区（__working__）');
    }
    try {
        validRef(ref);
    }
    catch {
        throw new HttpError(400, '无效的分支名称');
    }
    if (
        ref.startsWith('/') ||
        ref.endsWith('/') ||
        ref.includes('//') ||
        ref.endsWith('.') ||
        ref.endsWith('.lock') ||
        ref.includes('/.') ||
        ref.includes('\x7f')
    ) {
        throw new HttpError(400, '无效的分支名称');
    }
    return ref;
}

function worktreeSlotForRef(ref: string): string {
    return createHash('sha256').update(ref).digest('hex').slice(0, 16);
}

function snapshotPrefixForRef(ref: string): string {
    const safeRef = ref.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    const refHash = createHash('sha256').update(ref).digest('hex').slice(0, 8);
    return `${safeRef}_${refHash}_`;
}

function undoFilePath(hash: string): string {
    return path.join(dataHome(), 'projects', hash, 'undo.json');
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
    try {
        await fs.rename(tmpPath, filePath);
    }
    catch (error) {
        await fs.rm(tmpPath, { force: true }).catch(() => {});
        throw error;
    }
}

async function readUndoRecords(hash: string, now = Date.now()): Promise<{ records: UndoDeleteRecord[]; pruned: boolean }> {
    const file = undoFilePath(hash);
    let raw: string;
    try {
        raw = await fs.readFile(file, 'utf8');
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return { records: [], pruned: false };
        }
        throw error;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        return { records: [], pruned: true };
    }
    if (!Array.isArray(parsed)) {
        return { records: [], pruned: true };
    }
    const active: UndoDeleteRecord[] = [];
    let pruned = false;
    for (const item of parsed) {
        if (
            !item ||
            typeof item !== 'object' ||
            typeof (item as UndoDeleteRecord).token !== 'string' ||
            typeof (item as UndoDeleteRecord).ref !== 'string' ||
            typeof (item as UndoDeleteRecord).sha !== 'string' ||
            typeof (item as UndoDeleteRecord).expiresAt !== 'string'
        ) {
            pruned = true;
            continue;
        }
        const expiresMs = Date.parse((item as UndoDeleteRecord).expiresAt);
        if (!Number.isFinite(expiresMs) || expiresMs <= now) {
            pruned = true;
            continue;
        }
        active.push(item as UndoDeleteRecord);
    }
    return { records: active, pruned };
}

async function inspectLocalBranches(root: string, baseBranchOverride?: string): Promise<{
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

async function listMergedBranches(root: string, baseBranch: string): Promise<Set<string>> {
    const raw = await git(root, 'branch', '--merged', baseBranch, '--format=%(refname:short)');
    return new Set(raw.split('\n').map(s => s.trim()).filter(Boolean));
}

async function listWorktrees(root: string): Promise<WorktreeEntry[]> {
    const raw = await git(root, 'worktree', 'list', '--porcelain');
    const entries: WorktreeEntry[] = [];
    let current: Partial<WorktreeEntry> = {};
    for (const line of raw.split('\n')) {
        if (!line.trim()) {
            if (current.path) {
                entries.push({
                    path: current.path,
                    head: current.head || '',
                    branch: current.branch || ''
                });
            }
            current = {};
            continue;
        }
        if (line.startsWith('worktree ')) {
            current.path = line.slice('worktree '.length).trim();
        }
        else if (line.startsWith('HEAD ')) {
            current.head = line.slice('HEAD '.length).trim();
        }
        else if (line.startsWith('branch ')) {
            current.branch = line.slice('branch '.length).trim();
        }
    }
    if (current.path) {
        entries.push({
            path: current.path,
            head: current.head || '',
            branch: current.branch || ''
        });
    }
    return entries;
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

async function collectBranchCachePaths(hash: string, ref: string): Promise<string[]> {
    const paths: string[] = [];

    // 1. snapshots/<hash>/<safeRef>_<refHash>_*
    const snapshotsRoot = path.join(dataHome(), 'snapshots', hash);
    const snapPrefix = snapshotPrefixForRef(ref);
    try {
        const entries = await fs.readdir(snapshotsRoot);
        for (const entry of entries) {
            if (entry.startsWith(snapPrefix)) {
                paths.push(path.join(snapshotsRoot, entry));
            }
        }
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
            throw error;
    }

    // 2. cache/<hash>/<16hex>（检查 result.json 中的 baseRef / targetRef）
    const cacheRoot = path.join(dataHome(), 'cache', hash);
    try {
        const folders = await fs.readdir(cacheRoot);
        for (const folder of folders) {
            if (!/^[a-f0-9]{16}$/.test(folder))
                continue;
            const folderPath = path.join(cacheRoot, folder);
            try {
                const parsed = JSON.parse(await fs.readFile(path.join(folderPath, 'result.json'), 'utf8')) as {
                    baseRef?: unknown;
                    targetRef?: unknown;
                };
                if (parsed.baseRef === ref || parsed.targetRef === ref) {
                    paths.push(folderPath);
                }
            }
            catch {
            }
        }
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
            throw error;
    }

    // 3. branch-analysis/<hash>/*.json（检查 JSON 中的 ref）
    const analysisRoot = path.join(dataHome(), 'branch-analysis', hash);
    try {
        const files = await fs.readdir(analysisRoot);
        for (const file of files) {
            if (!file.endsWith('.json'))
                continue;
            const filePath = path.join(analysisRoot, file);
            try {
                const parsed = JSON.parse(await fs.readFile(filePath, 'utf8')) as { ref?: unknown };
                if (parsed.ref === ref) {
                    paths.push(filePath);
                }
            }
            catch {
            }
        }
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
            throw error;
    }

    return paths.sort();
}

async function resolveUpstreamRemote(
    root: string,
    branch: LocalBranchMeta
): Promise<{ hasRemote: boolean; remoteRef?: string; remoteName?: string; remoteBranch?: string }> {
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
    // 确认该 upstream 对应的本地远程追踪引用存在（避免 [gone] 残留误判）
    try {
        await git(root, 'rev-parse', '--verify', '--quiet', `refs/remotes/${branch.upstreamShort}`);
    }
    catch {
        return { hasRemote: false };
    }
    return {
        hasRemote: true,
        remoteRef: branch.upstreamShort,
        remoteName,
        remoteBranch
    };
}

interface InternalDeletePlan {
    plan: BranchDeletePlan;
    root: string;
    hash: string;
    baseBranch: string;
    currentBranch: string;
    unmergedCount: number;
    remoteName?: string;
    remoteBranch?: string;
}

async function buildDeletePlanInternal(
    repo: string,
    rawRef: string,
    deps: Pick<HygieneRuntimeDeps, 'pool' | 'baseBranchOverride'>
): Promise<InternalDeletePlan> {
    const ref = validateBranchRef(rawRef);
    const root = await git(repo, 'rev-parse', '--show-toplevel');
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

    const matchedBlWorktrees = new Set<string>();
    const externalWorktrees: string[] = [];
    const otherBranchSlots = new Set(
        branches.filter(b => b.ref !== ref).map(b => worktreeSlotForRef(b.ref))
    );

    for (const wt of worktreesList) {
        const wtCanonical = await canonicalPath(wt.path);
        if (wtCanonical === canonicalRoot)
            continue;
        const isBranchLensWt = isInsideDir(wtCanonical, blProjectRoot);
        const matchesBranch = wt.branch === `refs/heads/${ref}`;
        const matchesSlot = wtCanonical === expectedSlotPath;
        const matchesOrphanSha = wt.head === target.sha && !wt.branch && !otherBranchSlots.has(path.basename(wtCanonical));
        if (isBranchLensWt && (matchesBranch || matchesSlot || matchesOrphanSha)) {
            matchedBlWorktrees.add(wtCanonical);
        }
        else if (!isBranchLensWt && matchesBranch) {
            externalWorktrees.push(wt.path);
        }
    }

    // 补充检查目录存在但尚未或已脱离 git worktree 注册表的 BranchLens 槽位目录
    try {
        await fs.access(expectedSlotPath);
        matchedBlWorktrees.add(expectedSlotPath);
    }
    catch {
    }

    const instance = deps.pool.instances.get(ref);
    const runningInstance = !!instance && !['stopped', 'error'].includes(instance.status);
    if (instance?.worktreePath) {
        const instWt = await canonicalPath(instance.worktreePath);
        if (isInsideDir(instWt, blProjectRoot)) {
            try {
                await fs.access(instWt);
                matchedBlWorktrees.add(instWt);
            }
            catch {
            }
        }
    }

    const worktrees = [...matchedBlWorktrees].sort();
    const warnings: string[] = [];
    if (!isMerged) {
        warnings.push(`该分支有 ${unmergedCount} 个提交尚未合并进 ${baseBranch}`);
    }
    if (runningInstance) {
        warnings.push('该分支有正在运行的预览实例，删除前将自动停止');
    }
    if (worktrees.length > 0) {
        warnings.push(`将一并移除 ${worktrees.length} 个关联的 BranchLens worktree`);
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
        root,
        hash,
        baseBranch,
        currentBranch,
        unmergedCount,
        remoteName: upstream.remoteName,
        remoteBranch: upstream.remoteBranch
    };
}

export async function planBranchDelete(
    repo: string,
    ref: string,
    deps: Pick<HygieneRuntimeDeps, 'pool' | 'baseBranchOverride'>
): Promise<BranchDeletePlan> {
    const internal = await buildDeletePlanInternal(repo, ref, deps);
    return internal.plan;
}

async function removeWorktreeIdempotent(root: string, wtPath: string): Promise<boolean> {
    let removed = false;
    try {
        await git(root, 'worktree', 'remove', '--force', wtPath);
        removed = true;
    }
    catch {
        // worktree 可能未注册或目录已不存在，改为清理磁盘残留并 prune
        try {
            await fs.access(wtPath);
            await fs.rm(wtPath, { recursive: true, force: true });
            removed = true;
        }
        catch {
        }
    }
    await git(root, 'worktree', 'prune').catch(() => {});
    return removed;
}

function formatGitError(error: unknown, fallback: string): string {
    if (error && typeof error === 'object' && 'stderr' in error) {
        const stderr = String((error as { stderr?: unknown }).stderr || '').trim();
        if (stderr)
            return stderr;
    }
    return error instanceof Error && error.message ? error.message : fallback;
}

export async function deleteBranch(
    repo: string,
    request: BranchDeleteRequest,
    deps: HygieneRuntimeDeps
): Promise<BranchDeleteResult> {
    const ref = validateBranchRef(request.ref);
    const force = !!request.force;
    const deleteRemote = !!request.deleteRemote;
    const root = await git(repo, 'rev-parse', '--show-toplevel');

    return withRepoLock(root, async () => {
        const info = await buildDeletePlanInternal(root, ref, deps);
        const { plan, hash, baseBranch, currentBranch, unmergedCount, remoteName, remoteBranch } = info;

        if (!plan.isMerged && !force) {
            throw new HttpError(
                409,
                `分支「${ref}」有 ${unmergedCount} 个提交尚未合并进 ${baseBranch}，请先合并或勾选强制删除`
            );
        }

        const deleted: string[] = [];

        // 1. 停止该分支的预览实例
        if (deps.pool.instances.has(ref)) {
            await deps.pool.stop(ref);
            deps.pool.instances.delete(ref);
            deleted.push(`预览实例:${ref}`);
        }

        // 2. 幂等移除关联的 BranchLens worktree
        for (const wt of plan.worktrees) {
            const removed = await removeWorktreeIdempotent(root, wt);
            if (removed) {
                deleted.push(`worktree:${path.basename(wt)}`);
            }
        }

        // 3. 删除本地分支（已合并且 HEAD 等于 baseBranch 时用 -d；强制或已合并进 baseBranch 但 HEAD 在其他分支时用 -D）
        const branchDeleteFlag = force || (plan.isMerged && currentBranch !== baseBranch) ? '-D' : '-d';
        try {
            await git(root, 'branch', branchDeleteFlag, '--', ref);
            deleted.push(`本地分支:${ref}`);
        }
        catch (error) {
            if (deleted.length > 0) {
                await deps.onRepoMutated?.().catch(() => {});
            }
            const detail = formatGitError(error, '删除本地分支失败');
            const isUnmergedErr = /not fully merged/i.test(detail);
            throw new HttpError(
                isUnmergedErr ? 409 : 500,
                `删除本地分支「${ref}」失败：${detail}`,
                {
                    completed: deleted,
                    failedStep: 'delete-local-branch'
                }
            );
        }

        // 4. 本地分支已删除，立即原子写入撤销凭证（保留 7 天）
        const undoToken = randomUUID();
        const now = Date.now();
        const { records } = await readUndoRecords(hash, now);
        records.push({
            token: undoToken,
            ref,
            sha: plan.sha,
            deletedAt: new Date(now).toISOString(),
            expiresAt: new Date(now + UNDO_TTL_MS).toISOString()
        });
        await writeJsonAtomic(undoFilePath(hash), records);

        // 5. 可选删除实际追踪的远程分支（严禁拼接用户输入）
        if (deleteRemote && plan.hasRemote && remoteName && remoteBranch) {
            try {
                await git(root, 'push', remoteName, '--delete', '--', remoteBranch);
                deleted.push(`远程分支:${plan.remoteRef}`);
            }
            catch (error) {
                await deps.onRepoMutated?.().catch(() => {});
                const detail = formatGitError(error, '删除远程分支失败');
                throw new HttpError(
                    500,
                    `本地分支已删除，但删除远程分支「${plan.remoteRef}」失败：${detail}`,
                    {
                        completed: deleted,
                        failedStep: 'delete-remote-branch',
                        undoToken
                    }
                );
            }
        }

        // 6. 清理关联缓存目录/文件（snapshots、cache、branch-analysis）
        for (const targetPath of plan.cacheDirs) {
            await fs.rm(targetPath, { recursive: true, force: true });
            deleted.push(`缓存:${path.basename(targetPath)}`);
        }

        // 7. 刷新分支树并通过事件总线广播 repo:update
        await deps.onRepoMutated?.();

        return {
            ref,
            sha: plan.sha,
            deleted,
            undoToken
        };
    });
}

export async function undoBranchDelete(
    repo: string,
    undoToken: unknown,
    deps: Pick<HygieneRuntimeDeps, 'onRepoMutated'>
): Promise<UndoDeleteResult> {
    if (typeof undoToken !== 'string' || !undoToken.trim()) {
        throw new HttpError(400, '请提供有效的撤销凭证');
    }
    const token = undoToken.trim();
    const root = await git(repo, 'rev-parse', '--show-toplevel');
    const hash = repoHash(root);

    return withRepoLock(root, async () => {
        const now = Date.now();
        const { records, pruned } = await readUndoRecords(hash, now);
        const index = records.findIndex(item => item.token === token);
        if (index === -1) {
            if (pruned) {
                await writeJsonAtomic(undoFilePath(hash), records);
            }
            throw new HttpError(404, '撤销凭证无效或已过期');
        }

        const record = records[index];
        validateBranchRef(record.ref);
        if (!/^[0-9a-f]{40}$/i.test(record.sha)) {
            throw new HttpError(400, '撤销记录中的提交 SHA 无效');
        }

        // 若同名本地分支已存在，返回 409，绝不覆盖
        let exists = false;
        try {
            await git(root, 'show-ref', '--verify', '--quiet', `refs/heads/${record.ref}`);
            exists = true;
        }
        catch {
            exists = false;
        }
        if (exists) {
            throw new HttpError(409, `本地分支「${record.ref}」已存在，无法撤销恢复`);
        }

        // 确认原提交对象仍存在
        try {
            await git(root, 'rev-parse', '--verify', '--quiet', `${record.sha}^{commit}`);
        }
        catch {
            throw new HttpError(409, `原提交 ${record.sha.slice(0, 7)} 已不存在，无法恢复分支「${record.ref}」`);
        }

        await git(root, 'branch', '--', record.ref, record.sha);

        const remaining = records.filter((_, i) => i !== index);
        await writeJsonAtomic(undoFilePath(hash), remaining);

        await deps.onRepoMutated?.();

        return {
            ref: record.ref,
            sha: record.sha,
            restored: true
        };
    });
}

export async function listStaleBranches(
    repo: string,
    opts: {
        days?: number;
        behind?: number;
        baseBranchOverride?: string;
        now?: number;
    } = {}
): Promise<StaleBranchItem[]> {
    const days = opts.days ?? 30;
    const behind = opts.behind ?? 50;
    if (!Number.isFinite(days) || days <= 0) {
        throw new HttpError(400, 'days 参数必须为大于 0 的数字');
    }
    if (!Number.isInteger(behind) || behind <= 0) {
        throw new HttpError(400, 'behind 参数必须为正整数');
    }

    const root = await git(repo, 'rev-parse', '--show-toplevel');
    const { branches, baseBranch, currentBranch } = await inspectLocalBranches(root, opts.baseBranchOverride);
    const mergedSet = await listMergedBranches(root, baseBranch);
    const now = opts.now ?? Date.now();
    const results: StaleBranchItem[] = [];

    for (const branch of branches) {
        if (branch.ref === baseBranch || branch.ref === currentBranch)
            continue;

        if (mergedSet.has(branch.ref)) {
            results.push({
                ref: branch.ref,
                reason: '已合并',
                detail: `已合并进 ${baseBranch}，可安全清理`,
                lastCommitDate: branch.date
            });
            continue;
        }

        const behindCount = Number(await git(root, 'rev-list', '--count', `${branch.ref}..${baseBranch}`)) || 0;
        if (behindCount >= behind) {
            results.push({
                ref: branch.ref,
                reason: '严重落后主干',
                detail: `落后 ${baseBranch} ${behindCount} 个提交（阈值 ${behind}）`,
                lastCommitDate: branch.date
            });
            continue;
        }

        const commitMs = Date.parse(branch.date);
        const ageDays = Number.isFinite(commitMs)
            ? Math.floor((now - commitMs) / (24 * 60 * 60 * 1000))
            : 0;
        if (ageDays >= days) {
            results.push({
                ref: branch.ref,
                reason: '长期未更新',
                detail: `已 ${ageDays} 天未更新（阈值 ${days} 天）`,
                lastCommitDate: branch.date
            });
        }
    }

    const priority: Record<StaleBranchItem['reason'], number> = {
        已合并: 0,
        严重落后主干: 1,
        长期未更新: 2
    };
    results.sort((a, b) => priority[a.reason] - priority[b.reason] || a.lastCommitDate.localeCompare(b.lastCommitDate) || a.ref.localeCompare(b.ref));
    return results;
}
