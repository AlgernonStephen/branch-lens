import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { dataHome } from '../store/configStore.js';
import { branchHeadsSignature, git, localBranchExists, mapLimit, repoHash, validRef } from './tree.js';
import { buildDeletePlan, inspectLocalBranches, listMergedBranches } from './branchDeletePlan.js';
import { moveToRepoTrash, removeWorktreeUnlocked, sweepRepoTrash } from './worktree.js';
import { loadCommitGraph } from './commitGraph.js';
import { withRepoLock } from '../core/repoLock.js';
import { HttpError } from '../http/errors.js';
import { BRANCH_DELETED_START_CANCEL_MSG, type InstancePool } from '../runner/pool.js';
import type {
    BranchDeletePlan,
    BranchDeleteRequest,
    BranchDeleteResult,
    BranchUndoDeleteResult,
    RepoTreeResponse,
    StaleBranchItem
} from '../types.js';

const UNDO_TTL_MS = 7 * 24 * 60 * 60 * 1000;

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
    const records: UndoDeleteRecord[] = [];
    for (const item of parsed) {
        if (typeof item?.token !== 'string' || typeof item.ref !== 'string' || typeof item.sha !== 'string'
            || typeof item.expiresAt !== 'string' || !(Date.parse(item.expiresAt) > now)) continue;
        // 旧版撤销记录没有 status，当作已经删除的分支处理。
        records.push({ ...item, status: item.status === 'pending' ? 'pending' : 'committed' });
    }
    return { records, pruned: records.length !== parsed.length };
}

export async function planBranchDelete(
    repo: string,
    ref: string,
    deps: Pick<HygieneRuntimeDeps, 'pool' | 'baseBranchOverride'>
): Promise<BranchDeletePlan> {
    const root = await git(repo, 'rev-parse', '--show-toplevel');
    const internal = await buildDeletePlan(root, validateBranchRef(ref), deps);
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
    const { ref, force = false, deleteRemote = false } = request;
    const root = await git(repo, 'rev-parse', '--show-toplevel');
    const hooks = deps.hooks;

    let usedTrash = false;
    const relocate = (target: string) => {
        usedTrash = true;
        return moveToRepoTrash(root, target);
    };
    const result = await withRepoLock(root, async () => {
        await hooks?.onLockAcquired?.();

        // ① 生成只读删除计划。提前读取注册信息，锁定状态在实际移除 worktree 时使用。
        const registrations = hooks?.removeWorktree ? null :
            git(root, 'worktree', 'list', '--porcelain', '-z').then(
                list => ({ list }), (error: unknown) => ({ error })
            );
        const info = await buildDeletePlan(root, ref, deps);
        const { plan, hash, baseBranch, currentBranch, unmergedCount, remoteName, remoteBranch, remoteSha: localTrackedRemoteSha } = info;

        if (plan.blockers.length) throw new HttpError(409, plan.blockers.join('；'));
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
            remoteDeleted: deleteRemote && (realRemoteSha !== null || !!prevPending?.remoteDeleted),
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

        // 各清理步骤共享同一份已完成清单，保留失败阶段供 HTTP 客户端重试。
        const cleanupStep = async (step: string, label: string, work: () => Promise<void>) => {
            try {
                await work();
            }
            catch (error) {
                const reason = formatGitError(error, label);
                throw new HttpError(500, `${label}（本地分支仍保留，可直接重试）：${reason}`, {
                    completed: deleted, failedStep: step, reason
                });
            }
        };
        await cleanupStep('stop-instance', '停止预览实例失败', async () => {
            const hadInstance = deps.pool.instances.has(ref);
            if (hooks?.stopInstance) await hooks.stopInstance(ref);
            else if (hadInstance) {
                await deps.pool.stopUnlocked(ref, BRANCH_DELETED_START_CANCEL_MSG);
                deps.pool.instances.delete(ref);
            }
            if (hadInstance) deleted.push(`预览实例:${ref}`);
        });
        await cleanupStep('remove-worktree', '移除关联 worktree 失败', async () => {
            if (!plan.worktrees.length) return;
            const registered = new Map<string, boolean>();
            if (registrations) {
                const result = await registrations;
                if ('error' in result) throw result.error;
                for (const record of result.list.split('\0\0')) {
                    const [folder, ...fields] = record.split('\0');
                    if (folder.startsWith('worktree ')) {
                        const worktreePath = folder.slice(9);
                        const canonical = await fs.realpath(worktreePath).catch(() => path.resolve(worktreePath));
                        registered.set(canonical, fields.some(field => field === 'locked' || field.startsWith('locked ')));
                    }
                }
            }
            let prune = false;
            try {
                for (const wt of plan.worktrees) {
                    let removed: boolean;
                    if (hooks?.removeWorktree) removed = await hooks.removeWorktree(root, wt);
                    // 保留 Git 对锁定 worktree 的保护。
                    else if (registered.get(wt)) removed = await removeWorktreeUnlocked(root, wt);
                    else {
                        try {
                            removed = await relocate(wt);
                            prune ||= removed || registered.has(wt);
                        } catch (error) {
                            if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
                            removed = await removeWorktreeUnlocked(root, wt);
                        }
                    }
                    if (removed) deleted.push(`worktree:${path.basename(wt)}`);
                }
            } finally {
                if (prune) await git(root, 'worktree', 'prune', '--expire', 'now');
            }
        });
        await cleanupStep('clean-cache', '清理分支缓存失败', async () => {
            for (const dir of plan.cacheDirs) {
                if (hooks?.removeCachePath) await hooks.removeCachePath(dir);
                else {
                    try {
                        if (!await relocate(dir)) continue;
                    } catch (error) {
                        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
                        await fs.rm(dir, { recursive: true, force: true });
                    }
                }
                deleted.push(`缓存:${path.basename(dir)}`);
            }
        });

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

        // ⑧ 将撤销记录标记为 committed；此步失败不改写删除成功结果
        const warnings: string[] = [];
        const commitUndo = hooks?.commitUndo ?? writeJsonAtomic;
        try {
            const committedRecords = recordsWithPending.map(item =>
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

        return {
            ref,
            sha: plan.sha,
            deleted,
            undoToken,
            ...(warnings.length > 0 ? { warnings } : {})
        };
    }).finally(() => {
        if (usedTrash) void sweepRepoTrash(root);
    });
    try {
        await deps.onRepoMutated?.();
    }
    catch (error) {
        console.error('广播 repo:update 失败：', error);
    }
    return result;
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

    const result = await withRepoLock(root, async () => {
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
        if (await localBranchExists(root, record.ref)) {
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

        const result: BranchUndoDeleteResult = {
            ref: record.ref,
            sha: record.sha,
            restored: true
        };

        if (record.remoteDeleted && record.remoteName && record.remoteBranch) {
            result.remoteRef = record.remoteRef;
            result.remoteSha = record.remoteSha;
            result.suggestedPushCommand = `git push ${record.remoteName} ${record.remoteSha ?? record.sha}:refs/heads/${record.remoteBranch}`;
            result.note = `已恢复本地分支「${record.ref}」；远程分支 ${record.remoteRef || record.remoteBranch}${record.remoteSha ? `（原远端 SHA ${record.remoteSha.slice(0, 7)}）` : ''} 不会自动恢复，如需重新推送请手动执行建议命令。`;
        }

        return result;
    });
    try {
        await deps.onRepoMutated?.();
    }
    catch (error) {
        console.error('撤销后广播 repo:update 失败：', error);
    }
    return result;
}

export async function listStaleBranches(
    repo: string,
    opts: {
        days?: number;
        behind?: number;
        baseBranchOverride?: string;
        now?: number;
        cachedTree?: { data: RepoTreeResponse; heads: string; baseBranch?: string };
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

    const cached = opts.cachedTree;
    // Git 从任意仓库子目录都能读取本地引用。无缓存时并行读取提交图。
    const graphRead = cached ? undefined : loadCommitGraph(repo);
    const { branches, baseBranch, currentBranch } = await inspectLocalBranches(repo, opts.baseBranchOverride);
    const cachedBranches = cached?.data.baseBranch === baseBranch && cached.heads === branchHeadsSignature(branches, currentBranch)
        ? new Map(cached.data.branches.filter(branch => !branch.isWorkingTree).map(branch => [branch.ref, branch])) : null;
    const graph = cachedBranches ? null : await (graphRead ?? loadCommitGraph(repo));
    const baseSha = branches.find(branch => branch.ref === baseBranch)!.sha;
    let mergedSet: ReturnType<typeof listMergedBranches> | undefined;
    const now = opts.now ?? Date.now();
    const candidates = branches.filter(branch => branch.ref !== baseBranch && branch.ref !== currentBranch);
    const assessed = await mapLimit(candidates, 6, async (branch): Promise<StaleBranchItem | undefined> => {
        const cachedBranch = cachedBranches?.get(branch.ref);
        const inMemory = graph?.has(baseSha) && graph.has(branch.sha) ? graph : null;
        const isMerged = cachedBranch ? cachedBranch.ahead === 0 : inMemory
            ? inMemory.isAncestor(branch.sha, baseSha)
            : (await (mergedSet ??= listMergedBranches(repo, baseBranch))).has(branch.ref);
        if (isMerged) {
            return {
                ref: branch.ref,
                reason: '已合并',
                detail: `已合并进 ${baseBranch}，可安全清理`,
                lastCommitDate: branch.date
            };
        }

        const behindCount = cachedBranch ? cachedBranch.behind : inMemory
            ? inMemory.countExclusive(branch.sha, baseSha)
            : Number(await git(repo, 'rev-list', '--count', `${branch.ref}..${baseBranch}`)) || 0;
        if (behindCount >= behind) {
            return {
                ref: branch.ref,
                reason: '严重落后主干',
                detail: `落后 ${baseBranch} ${behindCount} 个提交（阈值 ${behind}）`,
                lastCommitDate: branch.date
            };
        }

        const commitMs = Date.parse(branch.date);
        const ageDays = Number.isFinite(commitMs)
            ? Math.floor((now - commitMs) / (24 * 60 * 60 * 1000))
            : 0;
        if (ageDays >= days) {
            return {
                ref: branch.ref,
                reason: '长期未更新',
                detail: `已 ${ageDays} 天未更新（阈值 ${days} 天）`,
                lastCommitDate: branch.date
            };
        }
    });
    const results = assessed.filter(item => item !== undefined);

    const priority: Record<StaleBranchItem['reason'], number> = {
        已合并: 0,
        严重落后主干: 1,
        长期未更新: 2
    };
    results.sort((a, b) => priority[a.reason] - priority[b.reason] || a.lastCommitDate.localeCompare(b.lastCommitDate) || a.ref.localeCompare(b.ref));
    return results;
}
