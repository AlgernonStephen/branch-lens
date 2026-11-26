import { promises as fs } from 'node:fs';
import path from 'node:path';
import { dataHome } from '../store/configStore.js';
import { git, repoHash } from '../git/tree.js';
import { validateBranchRef } from '../git/hygiene.js';
import { removeWorktreeUnlocked } from '../git/worktree.js';
import { withRepoLock } from '../core/repoLock.js';
import { HttpError, type HttpErrorStatus } from '../http/errors.js';
import { validateTaskId } from './taskStore.js';
import type { ChangedFileStat } from '../types.js';

const FRONTEND_EXT = /\.(tsx?|jsx?|vue|svelte|css|scss|less|html|svg)$/i;

/**
 * 任务工作区创建或回滚失败时抛出的结构化错误：
 * 当磁盘上已产生临时 worktree 且回滚清理也失败时，必须携带 `worktreePath` 与 `cleanupError`，
 * 由调用方持久化到任务记录中，确保后续 `/cleanup` 可找回并重试清理。
 */
export class TaskWorkspaceError extends HttpError {
    readonly worktreePath: string | null;
    readonly cleanupError: string | null;

    constructor(
        status: HttpErrorStatus,
        message: string,
        opts: { worktreePath?: string | null; cleanupError?: string | null; cause?: unknown } = {}
    ) {
        super(status, message);
        this.name = 'TaskWorkspaceError';
        this.worktreePath = opts.worktreePath ?? null;
        this.cleanupError = opts.cleanupError ?? null;
        if (opts.cause !== undefined) {
            this.cause = opts.cause;
        }
    }
}

export function buildTaskBranchName(taskId: string, title: string): string {
    const safeId = validateTaskId(taskId).toLowerCase();
    const asciiSlug = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 28);
    const slug = asciiSlug || 'task';
    const branch = `bl/task-${safeId}-${slug}`;
    return validateBranchRef(branch);
}

export function taskWorktreePath(repo: string, taskId: string): string {
    return path.join(dataHome(), 'projects', repoHash(repo), 'task-worktrees', validateTaskId(taskId));
}

export interface CreatedTaskWorkspace {
    root: string;
    repoHash: string;
    worktreePath: string;
    sourceSha: string;
    untrackedCopiedFiles: string[];
}

export interface CreateTaskWorktreeHooks {
    cp?: (src: string, dest: string, opts: { recursive: boolean }) => Promise<void>;
    removeWorktree?: (repo: string, wtPath: string) => Promise<unknown>;
}

/**
 * 在 `withRepoLock` 内基于 `sourceRef` 的 HEAD 创建独立 detached worktree 并复制 `.env*`。
 * `worktree add` 之后若发生任何错误（路径校验、复制失败等），必须在同一锁内执行
 * `worktree remove --force` 并 `prune` 回滚；回滚也失败时合并两个错误向上抛出。
 * 返回后即释放锁，Codex 运行期间绝不持有仓库锁。
 */
export async function createTaskWorktree(
    repo: string,
    taskId: string,
    sourceRef: string,
    copyFiles: string[] = [],
    hooks: CreateTaskWorktreeHooks = {}
): Promise<CreatedTaskWorkspace> {
    const validId = validateTaskId(taskId);
    const validSource = validateBranchRef(sourceRef);
    const root = await git(repo, 'rev-parse', '--show-toplevel');
    const doCp = hooks.cp ?? ((src: string, dst: string, opts: { recursive: boolean }) => fs.cp(src, dst, opts));
    const doRollbackRemove = hooks.removeWorktree ?? ((r: string, wt: string) => removeWorktreeUnlocked(r, wt));

    return withRepoLock(root, async () => {
        let sourceSha: string;
        try {
            sourceSha = await git(root, 'rev-parse', '--verify', `${validSource}^{commit}`);
        }
        catch {
            throw new HttpError(404, `源分支「${validSource}」不存在`);
        }

        const hash = repoHash(root);
        const dest = path.join(dataHome(), 'projects', hash, 'task-worktrees', validId);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await git(root, 'worktree', 'add', '--detach', dest, sourceSha);

        try {
            const untrackedCopiedFiles: string[] = [];
            const seenRel = new Set<string>();

            for (const file of ['.env', '.env.local', '.env.development', '.env.development.local', ...copyFiles]) {
                const source = path.resolve(root, file);
                const target = path.resolve(dest, file);
                if (!source.startsWith(root + path.sep) || !target.startsWith(dest + path.sep)) {
                    throw new HttpError(400, '复制文件路径无效');
                }
                const relPosix = path.relative(root, source).split(path.sep).join('/');
                if (!relPosix || seenRel.has(relPosix))
                    continue;
                try {
                    await fs.lstat(source);
                }
                catch (error) {
                    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
                        continue;
                    throw error;
                }
                seenRel.add(relPosix);
                await fs.mkdir(path.dirname(target), { recursive: true });
                await doCp(source, target, { recursive: true });

                // 若该文件在 sourceSha 中未被跟踪，则记录为需排除的临时复制文件，绝不提交进任务分支
                let tracked = '';
                try {
                    tracked = (await git(root, 'ls-tree', '-r', '--name-only', sourceSha, '--', relPosix)).trim();
                }
                catch {
                    tracked = '';
                }
                if (!tracked) {
                    untrackedCopiedFiles.push(relPosix);
                }
            }

            return {
                root,
                repoHash: hash,
                worktreePath: dest,
                sourceSha,
                untrackedCopiedFiles
            };
        }
        catch (originalError) {
            try {
                await doRollbackRemove(root, dest);
            }
            catch (cleanupError) {
                const origMsg = originalError instanceof Error ? originalError.message : String(originalError);
                const cleanMsg = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
                const cleanupMessage = `回滚清理临时 worktree 失败：${cleanMsg}`;
                const status: HttpErrorStatus = originalError instanceof HttpError ? originalError.status : 500;
                const combinedMessage = `${origMsg}；且${cleanupMessage}`;
                throw new TaskWorkspaceError(status, combinedMessage, {
                    worktreePath: dest,
                    cleanupError: cleanupMessage,
                    cause: new AggregateError([originalError, cleanupError], combinedMessage)
                });
            }
            throw originalError;
        }
    });
}

export interface CommitTaskWorkspaceOptions {
    /**
     * 在 `repoLock` 内尝试进入提交阶段（实现应在每任务锁 `task:<id>` 内检查取消并持久化 `committing`）：
     * 返回 true 允许继续提交；返回 false 表示已取消，立即中止且不建分支。
     */
    tryBeginCommit?: () => Promise<boolean>;
    /** 测试用屏障：进入锁后、取消检查前触发 */
    beforeLockCheck?: () => Promise<void>;
    /** 测试用屏障：进入 committing 后、执行 git 提交前触发 */
    duringCommit?: () => Promise<void>;
}

export interface CommitTaskWorkspaceResult {
    cancelledBeforeCommit?: boolean;
    hasChanges: boolean;
    commitSha?: string;
    taskBranch?: string;
    changedFiles: ChangedFileStat[];
}

/**
 * Codex 执行完毕后，在 `withRepoLock` 内提交改动并创建任务分支 `bl/task-<id>-<slug>`（不 checkout 分支名）。
 * - 锁内开始提交前经由 `tryBeginCommit` 在任务互斥锁内检查取消并持久化 `committing` 状态；
 * - 无改动时不提交、不建分支；由 BranchLens 复制的未跟踪 `.env*` / `copyFiles` 永不提交；
 * - 绝不删除用户仓库中任何文件（包括用户可能自行跟踪的 `.branch-lens-task`）。
 */
export async function commitTaskWorkspace(
    repo: string,
    worktreePath: string,
    taskBranch: string,
    title: string,
    excludeFiles: string[] = [],
    options: CommitTaskWorkspaceOptions = {}
): Promise<CommitTaskWorkspaceResult> {
    const validBranch = validateBranchRef(taskBranch);
    const root = await git(repo, 'rev-parse', '--show-toplevel');

    return withRepoLock(root, async () => {
        await options.beforeLockCheck?.();
        if (options.tryBeginCommit) {
            const allowed = await options.tryBeginCommit();
            if (!allowed) {
                return {
                    cancelledBeforeCommit: true,
                    hasChanges: false,
                    changedFiles: []
                };
            }
        }
        await options.duringCommit?.();

        const pathspecs = excludeFiles.length > 0
            ? ['--', '.', ...excludeFiles.map(rel => `:(exclude,literal)${rel.split(path.sep).join('/')}`)]
            : [];

        const statusRaw = await git(worktreePath, 'status', '--porcelain=v1', ...pathspecs);
        if (!statusRaw.trim()) {
            return {
                hasChanges: false,
                changedFiles: []
            };
        }

        await git(worktreePath, 'add', '-A', ...pathspecs);

        const statusAfterAdd = await git(worktreePath, 'diff', '--cached', '--name-only');
        if (!statusAfterAdd.trim()) {
            return {
                hasChanges: false,
                changedFiles: []
            };
        }

        const numstat = await git(worktreePath, 'diff', '--cached', '--numstat', '--no-renames');
        const changedFiles: ChangedFileStat[] = numstat
            .split('\n')
            .filter(Boolean)
            .map((line) => {
                const [a, d, ...parts] = line.split('\t');
                const filePath = parts.join('\t');
                const additions = Number(a) || 0;
                const deletions = Number(d) || 0;
                return {
                    path: filePath,
                    status: additions > 0 && deletions === 0 ? 'A' : deletions > 0 && additions === 0 ? 'D' : 'M',
                    additions,
                    deletions,
                    isFrontend: FRONTEND_EXT.test(filePath)
                };
            });

        // 保留用户已配置的 git 身份；若测试/裸环境未配置则使用临时兜底身份
        let hasUserName = false;
        let hasUserEmail = false;
        try {
            hasUserName = !!(await git(worktreePath, 'config', 'user.name')).trim();
        }
        catch {
        }
        try {
            hasUserEmail = !!(await git(worktreePath, 'config', 'user.email')).trim();
        }
        catch {
        }

        const commitMsg = `bl: ${title.replace(/[\r\n]+/g, ' ').trim().slice(0, 100) || '自动任务修改'}`;
        const commitArgs: string[] = [];
        if (!hasUserName)
            commitArgs.push('-c', 'user.name=BranchLens');
        if (!hasUserEmail)
            commitArgs.push('-c', 'user.email=branch-lens@local');
        commitArgs.push('commit', '-m', commitMsg);

        await git(worktreePath, ...commitArgs);
        const headSha = await git(worktreePath, 'rev-parse', 'HEAD');
        await git(root, 'branch', '--', validBranch, headSha);

        return {
            hasChanges: true,
            commitSha: headSha,
            taskBranch: validBranch,
            changedFiles
        };
    });
}

export async function removeTaskWorktree(repo: string, worktreePath: string): Promise<void> {
    const root = await git(repo, 'rev-parse', '--show-toplevel');
    await withRepoLock(root, async () => {
        await removeWorktreeUnlocked(root, worktreePath);
    });
}
