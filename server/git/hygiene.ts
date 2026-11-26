import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { dataHome } from '../store/configStore.js';
import { git, repoHash, validRef } from './tree.js';
import { removeWorktreeUnlocked } from './worktree.js';
import { withRepoLock } from '../core/repoLock.js';
import { HttpError } from '../http/errors.js';
import { BRANCH_DELETED_START_CANCEL_MSG, type InstancePool } from '../runner/pool.js';
import type {
    BranchDeletePlan,
    BranchDeleteRequest,
    BranchDeleteResult,
    BranchUndoDeleteResult,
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

export interface UndoDeleteRecord {
    token: string;
    ref: string;
    sha: string;
    status: 'pending' | 'committed';
    remoteRef?: string;
    remoteName?: string;
    remoteBranch?: string;
    remoteSha?: string;
    remoteDeleted?: boolean;
    deletedAt: string;
    expiresAt: string;
}

export interface HygieneTestHooks {
    writePendingUndo?: (filePath: string, records: UndoDeleteRecord[]) => Promise<void>;
    commitUndo?: (filePath: string, records: UndoDeleteRecord[]) => Promise<void>;
    stopInstance?: (ref: string) => Promise<void>;
    removeWorktree?: (root: string, wtPath: string) => Promise<boolean>;
    removeCachePath?: (targetPath: string) => Promise<void>;
    readRemoteSha?: (root: string, remoteName: string, remoteBranch: string) => Promise<string | null>;
    afterReadRemoteSha?: (remoteSha: string | null) => Promise<void>;
    deleteRemoteBranch?: (root: string, remoteName: string, remoteBranch: string, expectedSha: string) => Promise<void>;
    deleteLocalBranch?: (root: string, ref: string, flag: '-d' | '-D') => Promise<void>;
    onLockAcquired?: () => Promise<void>;
}

export interface HygieneRuntimeDeps {
    pool: InstancePool;
    baseBranchOverride?: string;
    onRepoMutated?: () => Promise<void>;
    hooks?: HygieneTestHooks;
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

export function parseOptionalBoolean(value: unknown, fieldName: string): boolean {
    if (value === undefined)
        return false;
    if (typeof value === 'boolean')
        return value;
    throw new HttpError(400, `参数 ${fieldName} 必须为布尔值（true 或 false）`);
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
        const rawStatus = (item as Partial<UndoDeleteRecord>).status;
        const status: 'pending' | 'committed' = rawStatus === 'pending' ? 'pending' : 'committed';
        active.push({
            ...(item as UndoDeleteRecord),
            status
        });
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
    root: string;
    hash: string;
    baseBranch: string;
    currentBranch: string;
    unmergedCount: number;
    remoteName?: string;
    remoteBranch?: string;
    remoteSha?: string;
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
        root,
        hash,
        baseBranch,
        currentBranch,
        unmergedCount,
        remoteName: upstream.remoteName,
        remoteBranch: upstream.remoteBranch,
        remoteSha: upstream.remoteSha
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

function formatGitError(error: unknown, fallback: string): string {
    if (error && typeof error === 'object' && 'stderr' in error) {
        const stderr = String((error as { stderr?: unknown }).stderr || '').trim();
        if (stderr)
            return stderr;
    }
    return error instanceof Error && error.message ? error.message : fallback;
}

function isRemoteRefMissingError(detail: string): boolean {
    return /remote ref does not exist|unable to delete .* remote ref does not exist/i.test(detail);
}

async function queryRemoteHeadSha(root: string, remoteName: string, remoteBranch: string): Promise<string | null> {
    const fullRef = `refs/heads/${remoteBranch}`;
    const raw = await git(root, 'ls-remote', '--', remoteName, fullRef);
    for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;
        const [sha, refName] = trimmed.split(/\s+/);
        if (refName === fullRef && /^[0-9a-f]{40}$/i.test(sha)) {
            return sha;
        }
    }
    return null;
}

/**
 * 删除分支的 8 步安全流程（全程持有不可重入 `withRepoLock(root)`；内部所有清理动作均调用 `*Unlocked` 版本避免死锁）：
 * ① 生成只读删除计划并校验未合并拦截；若勾选删远程，通过 `git ls-remote` 读取远端真实 SHA
 * ② 先原子写入 pending 撤销记录（含 ref / sha / upstream / 远端真实 SHA），失败则直接中止、什么都不删
 * ③ 停止预览实例（含中止进行中的依赖安装并等待子进程退出，幂等）
 * ④ 移除明确归属该分支的 worktree（幂等，权限/移除失败向上抛错）
 * ⑤ 清理缓存目录与分析文件（幂等）
 * ⑥ 可选带租约（--force-with-lease）删除实际追踪的远程分支（幂等，远端已更新则租约拒绝、本地分支保留）
 * ⑦ 最后删除本地分支（不可逆步骤放最后，前面任何一步失败本地分支仍在、可直接重试）
 * ⑧ 将撤销记录标记为 committed 并 emit `repo:update`（失败不改变删除成功结果，返回告警并保留可用 pending 撤销凭证）
 */
export async function deleteBranch(
    repo: string,
    request: BranchDeleteRequest,
    deps: HygieneRuntimeDeps
): Promise<BranchDeleteResult> {
    const ref = validateBranchRef(request.ref);
    const force = parseOptionalBoolean(request.force, 'force');
    const deleteRemote = parseOptionalBoolean(request.deleteRemote, 'deleteRemote');
    const root = await git(repo, 'rev-parse', '--show-toplevel');
    const hooks = deps.hooks;

    return withRepoLock(root, async () => {
        await hooks?.onLockAcquired?.();

        // ① 生成只读删除计划
        const info = await buildDeletePlanInternal(root, ref, deps);
        const { plan, hash, baseBranch, currentBranch, unmergedCount, remoteName, remoteBranch, remoteSha: localTrackedRemoteSha } = info;

        if (!plan.isMerged && !force) {
            throw new HttpError(
                409,
                `分支「${ref}」有 ${unmergedCount} 个提交尚未合并进 ${baseBranch}，请先合并或勾选强制删除`
            );
        }

        // 若需要删除远程分支，在写入撤销记录前先通过 git ls-remote 获取远端真实 SHA
        let realRemoteSha: string | null = null;
        const shouldAttemptRemoteDelete = deleteRemote && plan.hasRemote && !!remoteName && !!remoteBranch;
        if (shouldAttemptRemoteDelete && remoteName && remoteBranch) {
            const readRemote = hooks?.readRemoteSha ?? queryRemoteHeadSha;
            try {
                realRemoteSha = await readRemote(root, remoteName, remoteBranch);
            }
            catch (error) {
                const reason = formatGitError(error, '读取远端分支 SHA 失败');
                throw new HttpError(500, `读取远端分支「${plan.remoteRef}」失败，已中止删除操作：${reason}`, {
                    completed: [],
                    failedStep: 'read-remote-sha',
                    reason
                });
            }
            await hooks?.afterReadRemoteSha?.(realRemoteSha);
        }

        // ② 先原子写入 pending 撤销记录；失败则直接中止，绝不做任何破坏性操作
        const now = Date.now();
        const { records: existingRecords } = await readUndoRecords(hash, now);
        // 若上一轮中途在删完远程后失败并重试，继承上次 pending 记录中的远端真实 SHA 以保留撤销提示
        const prevPending = existingRecords.find(r => r.status === 'pending' && r.ref === ref && r.sha === plan.sha);
        const recordedRemoteSha = shouldAttemptRemoteDelete
            ? (realRemoteSha ?? prevPending?.remoteSha)
            : (localTrackedRemoteSha ?? prevPending?.remoteSha);
        const undoToken = randomUUID();
        const pendingRecord: UndoDeleteRecord = {
            token: undoToken,
            ref,
            sha: plan.sha,
            status: 'pending',
            remoteRef: plan.remoteRef || prevPending?.remoteRef,
            remoteName: remoteName || prevPending?.remoteName,
            remoteBranch: remoteBranch || prevPending?.remoteBranch,
            remoteSha: recordedRemoteSha,
            remoteDeleted: (deleteRemote && (realRemoteSha !== null || !!prevPending?.remoteDeleted)) || false,
            deletedAt: new Date(now).toISOString(),
            expiresAt: new Date(now + UNDO_TTL_MS).toISOString()
        };
        const recordsWithPending = [
            ...existingRecords.filter(r => !(r.status === 'pending' && r.ref === ref)),
            pendingRecord
        ];
        const writePending = hooks?.writePendingUndo ?? writeJsonAtomic;
        try {
            await writePending(undoFilePath(hash), recordsWithPending);
        }
        catch (error) {
            const reason = formatGitError(error, '写入撤销记录失败');
            throw new HttpError(500, `写入撤销记录失败，已中止删除操作：${reason}`, {
                completed: [],
                failedStep: 'write-undo-pending',
                reason
            });
        }

        const deleted: string[] = [];

        // ③ 停止预览实例（含中止进行中的依赖安装并等待子进程退出；调用 stopUnlocked 避免死锁）
        const hadInstance = deps.pool.instances.has(ref);
        try {
            if (hooks?.stopInstance) {
                await hooks.stopInstance(ref);
            }
            else if (hadInstance) {
                await deps.pool.stopUnlocked(ref, BRANCH_DELETED_START_CANCEL_MSG);
                deps.pool.instances.delete(ref);
            }
            if (hadInstance) {
                deleted.push(`预览实例:${ref}`);
            }
        }
        catch (error) {
            const reason = formatGitError(error, '停止预览实例失败');
            throw new HttpError(500, `停止预览实例失败（本地分支仍保留，可直接重试）：${reason}`, {
                completed: deleted,
                failedStep: 'stop-instance',
                reason
            });
        }

        // ④ 移除明确归属该分支的 worktree（幂等；权限或移除失败直接抛出，保留本地分支）
        const removeWt = hooks?.removeWorktree ?? removeWorktreeUnlocked;
        for (const wt of plan.worktrees) {
            try {
                const removed = await removeWt(root, wt);
                if (removed) {
                    deleted.push(`worktree:${path.basename(wt)}`);
                }
            }
            catch (error) {
                const reason = formatGitError(error, '移除 worktree 失败');
                throw new HttpError(500, `移除关联 worktree 失败（本地分支仍保留，可直接重试）：${reason}`, {
                    completed: deleted,
                    failedStep: 'remove-worktree',
                    reason
                });
            }
        }

        // ⑤ 清理缓存目录与分析文件（幂等）
        const removeCache = hooks?.removeCachePath ?? (async (targetPath: string) => {
            await fs.rm(targetPath, { recursive: true, force: true });
        });
        for (const targetPath of plan.cacheDirs) {
            try {
                await removeCache(targetPath);
                deleted.push(`缓存:${path.basename(targetPath)}`);
            }
            catch (error) {
                const reason = formatGitError(error, '清理缓存失败');
                throw new HttpError(500, `清理分支缓存失败（本地分支仍保留，可直接重试）：${reason}`, {
                    completed: deleted,
                    failedStep: 'clean-cache',
                    reason
                });
            }
        }

        // ⑥ 可选带租约删除实际追踪的远程分支（绝不拼接用户输入；远端已不存在视为幂等成功）
        if (shouldAttemptRemoteDelete && remoteName && remoteBranch) {
            if (!realRemoteSha) {
                deleted.push(`远程分支:${plan.remoteRef}（已不存在）`);
            }
            else {
                const deleteRemoteFn = hooks?.deleteRemoteBranch ?? (async (r: string, rn: string, rb: string, expectedSha: string) => {
                    await git(r, 'push', rn, '--delete', `--force-with-lease=refs/heads/${rb}:${expectedSha}`, '--', rb);
                });
                try {
                    await deleteRemoteFn(root, remoteName, remoteBranch, realRemoteSha);
                    deleted.push(`远程分支:${plan.remoteRef}`);
                }
                catch (error) {
                    const reason = formatGitError(error, '删除远程分支失败');
                    if (isRemoteRefMissingError(reason)) {
                        deleted.push(`远程分支:${plan.remoteRef}（已不存在）`);
                    }
                    else {
                        throw new HttpError(500, `删除远程分支「${plan.remoteRef}」失败（本地分支仍保留，可直接重试）：${reason}`, {
                            completed: deleted,
                            failedStep: 'delete-remote-branch',
                            reason
                        });
                    }
                }
            }
        }

        // ⑦ 最后删除本地分支（不可逆操作放到最后）
        const branchDeleteFlag: '-d' | '-D' = force || (plan.isMerged && currentBranch !== baseBranch) ? '-D' : '-d';
        const deleteLocalFn = hooks?.deleteLocalBranch ?? (async (r: string, branchRef: string, flag: '-d' | '-D') => {
            await git(r, 'branch', flag, '--', branchRef);
        });
        try {
            await deleteLocalFn(root, ref, branchDeleteFlag);
            deleted.push(`本地分支:${ref}`);
        }
        catch (error) {
            const reason = formatGitError(error, '删除本地分支失败');
            const isUnmergedErr = /not fully merged/i.test(reason);
            throw new HttpError(
                isUnmergedErr ? 409 : 500,
                `删除本地分支「${ref}」失败：${reason}`,
                {
                    completed: deleted,
                    failedStep: 'delete-local-branch',
                    reason
                }
            );
        }

        // ⑧ 将撤销记录标记为 committed，并广播 repo:update；此步失败不改写删除成功结果
        const warnings: string[] = [];
        const commitUndo = hooks?.commitUndo ?? writeJsonAtomic;
        try {
            const { records: latestRecords } = await readUndoRecords(hash, Date.now());
            const committedRecords = latestRecords.map(item =>
                item.token === undoToken
                    ? { ...item, status: 'committed' as const }
                    : item
            );
            await commitUndo(undoFilePath(hash), committedRecords);
        }
        catch (error) {
            const reason = formatGitError(error, '更新撤销记录状态失败');
            warnings.push(`分支已删除，但提交撤销记录状态失败（仍可使用该 undoToken 恢复本地分支）：${reason}`);
        }

        try {
            await deps.onRepoMutated?.();
        }
        catch (error) {
            console.error('广播 repo:update 失败：', error);
        }

        return {
            ref,
            sha: plan.sha,
            deleted,
            undoToken,
            ...(warnings.length > 0 ? { warnings } : {})
        };
    });
}

export async function undoBranchDelete(
    repo: string,
    undoToken: unknown,
    deps: Pick<HygieneRuntimeDeps, 'onRepoMutated'>
): Promise<BranchUndoDeleteResult> {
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

        // 接受 pending 和 committed 两种状态；若分支其实仍在，返回 409 且绝不覆盖
        let exists = false;
        try {
            await git(root, 'show-ref', '--verify', '--quiet', `refs/heads/${record.ref}`);
            exists = true;
        }
        catch {
            exists = false;
        }
        if (exists) {
            throw new HttpError(409, `分支仍存在，无需恢复（${record.ref}）`);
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

        try {
            await deps.onRepoMutated?.();
        }
        catch (error) {
            console.error('撤销后广播 repo:update 失败：', error);
        }

        const result: BranchUndoDeleteResult = {
            ref: record.ref,
            sha: record.sha,
            restored: true
        };

        if (record.remoteDeleted && record.remoteName && record.remoteBranch) {
            result.remoteRef = record.remoteRef;
            result.remoteSha = record.remoteSha;
            result.suggestedPushCommand = record.remoteSha
                ? `git push ${record.remoteName} ${record.remoteSha}:refs/heads/${record.remoteBranch}`
                : `git push ${record.remoteName} ${record.sha}:refs/heads/${record.remoteBranch}`;
            result.note = `已恢复本地分支「${record.ref}」；远程分支 ${record.remoteRef || record.remoteBranch}${record.remoteSha ? `（原远端 SHA ${record.remoteSha.slice(0, 7)}）` : ''} 不会自动恢复，如需重新推送请手动执行建议命令。`;
        }

        return result;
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
