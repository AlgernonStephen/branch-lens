import { randomUUID } from 'node:crypto';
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

export const TASK_BRANCH_PREFIX = 'bl/task-';

export function assertTaskBranchPrefix(branch: string): string {
    const valid = validateBranchRef(branch);
    if (!valid.startsWith(TASK_BRANCH_PREFIX)) {
        throw new HttpError(400, `仅允许操作 ${TASK_BRANCH_PREFIX}* 前缀的任务分支（收到：${valid}）`);
    }
    return valid;
}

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

function buildExcludePathspecs(excludeFiles: string[]): string[] {
    if (excludeFiles.length === 0)
        return [];
    return ['--', '.', ...excludeFiles.map(rel => `:(exclude,literal)${rel.split(path.sep).join('/')}`)];
}

async function resolveCommitArgs(worktreePath: string, message: string): Promise<string[]> {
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
    const args: string[] = [];
    if (!hasUserName)
        args.push('-c', 'user.name=BranchLens');
    if (!hasUserEmail)
        args.push('-c', 'user.email=branch-lens@local');
    args.push('commit', '-m', message);
    return args;
}

function parseNumstat(numstat: string): ChangedFileStat[] {
    return numstat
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
}

/**
 * 方案阶段只读约束校验：
 * 检查 worktree 的 `git status --porcelain=v1`（排除 BranchLens 复制的未跟踪 `.env*` 文件）。
 * 若不为空，说明 Codex 违反了只读约束：立即丢弃全部修改与未跟踪文件并返回违规文件列表。
 */
export async function verifyWorktreeReadOnlyAndDiscard(
    worktreePath: string,
    excludeFiles: string[] = []
): Promise<{ clean: true } | { clean: false; dirtyFiles: string[] }> {
    const pathspecs = buildExcludePathspecs(excludeFiles);
    const statusRaw = await git(worktreePath, 'status', '--porcelain=v1', ...pathspecs);
    if (!statusRaw.trim()) {
        return { clean: true };
    }
    const dirtyFiles = statusRaw
        .split('\n')
        .map(line => line.slice(3).trim())
        .filter(Boolean);

    // 丢弃所有已跟踪修改，并移除非排除列表内的未跟踪文件
    await git(worktreePath, 'reset', '--hard', 'HEAD').catch(() => {});
    const cleanArgs = ['clean', '-fd', ...excludeFiles.flatMap(rel => ['-e', rel.split(path.sep).join('/')])];
    await git(worktreePath, ...cleanArgs).catch(() => {});

    return { clean: false, dirtyFiles };
}

/**
 * 追问阶段提交：在同一个任务 worktree 上追加新 commit，并通过 `git update-ref <ref> <new> <old>`
 * 带乐观锁移动任务分支指针；若期间任务分支被外部移动则抛出 409。
 */
export async function commitFollowUpWorkspace(
    repo: string,
    worktreePath: string,
    taskBranch: string,
    expectedOldSha: string,
    sourceRef: string,
    title: string,
    excludeFiles: string[] = [],
    options: CommitTaskWorkspaceOptions = {}
): Promise<CommitTaskWorkspaceResult> {
    const validBranch = assertTaskBranchPrefix(taskBranch);
    const validSource = validateBranchRef(sourceRef);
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

        const pathspecs = buildExcludePathspecs(excludeFiles);
        const statusRaw = await git(worktreePath, 'status', '--porcelain=v1', ...pathspecs);
        if (!statusRaw.trim()) {
            const existingNumstat = await git(root, 'diff', '--numstat', '--no-renames', `${validSource}...${validBranch}`).catch(() => '');
            return {
                hasChanges: false,
                commitSha: expectedOldSha,
                taskBranch: validBranch,
                changedFiles: parseNumstat(existingNumstat)
            };
        }

        await git(worktreePath, 'add', '-A', ...pathspecs);
        const statusAfterAdd = await git(worktreePath, 'diff', '--cached', '--name-only');
        if (!statusAfterAdd.trim()) {
            return {
                hasChanges: false,
                commitSha: expectedOldSha,
                taskBranch: validBranch,
                changedFiles: []
            };
        }

        const commitMsg = `bl(follow-up): ${title.replace(/[\r\n]+/g, ' ').trim().slice(0, 100) || '追问修正'}`;
        const commitArgs = await resolveCommitArgs(worktreePath, commitMsg);
        await git(worktreePath, ...commitArgs);
        const newSha = await git(worktreePath, 'rev-parse', 'HEAD');

        try {
            await git(root, 'update-ref', `refs/heads/${validBranch}`, newSha, expectedOldSha);
        }
        catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new HttpError(
                409,
                `任务分支「${validBranch}」在追问执行期间已发生变动（乐观锁校验失败），未能更新引用：${detail}`
            );
        }

        const totalNumstat = await git(root, 'diff', '--numstat', '--no-renames', `${validSource}...${newSha}`).catch(() => '');
        return {
            hasChanges: true,
            commitSha: newSha,
            taskBranch: validBranch,
            changedFiles: parseNumstat(totalNumstat)
        };
    });
}

export interface SquashAcceptOptions {
    /** 测试用钩子：进入 squash 流程后、实际执行 merge 前触发（用于构造 accepting 并发屏障） */
    beforeSquash?: (sourceRef: string, taskBranch: string) => Promise<void>;
    /** 测试用钩子：在 merge 成功提交后、update-ref 前触发（用于模拟并发移动源分支） */
    beforeUpdateRef?: (sourceRef: string, oldSha: string) => Promise<void>;
}

export interface SquashAcceptResult {
    sourceRef: string;
    oldSourceSha: string;
    newSourceSha: string;
}

/**
 * 采纳任务（squash 合并）：
 * - 全程在 `withRepoLock(root)` 内执行，不碰主仓库工作区；
 * - 若 `sourceRef` 正被主仓库（或任意其他 worktree）检出，直接返回 409 并附建议手动合并命令；
 * - 使用临时 detached worktree 执行 `git merge --squash <taskBranch>` 并提交；
 * - 使用 `git update-ref refs/heads/<sourceRef> <newSha> <oldSha>` 带 old 值乐观锁前移源分支；
 * - 发生合并冲突时返回 409 与冲突文件列表，并在 `finally` 中彻底删除临时 worktree，不留任何残留。
 */
export async function squashAcceptTaskBranch(
    repo: string,
    taskId: string,
    sourceRef: string,
    taskBranch: string,
    commitMessage: string,
    options: SquashAcceptOptions = {}
): Promise<SquashAcceptResult> {
    const validId = validateTaskId(taskId);
    const validSource = validateBranchRef(sourceRef);
    const validTaskBranch = assertTaskBranchPrefix(taskBranch);
    const root = await git(repo, 'rev-parse', '--show-toplevel');
    const hash = repoHash(root);

    return withRepoLock(root, async () => {
        await options.beforeSquash?.(validSource, validTaskBranch);
        const currentBranch = (await git(root, 'branch', '--show-current')).trim();
        const suggestedManualCmd = `git merge --squash ${validTaskBranch} && git commit -m ${JSON.stringify(commitMessage.split('\n')[0] || `bl: merge ${validTaskBranch}`)}`;

        if (currentBranch === validSource) {
            throw new HttpError(
                409,
                `源分支「${validSource}」是主仓库当前检出的分支，无法在后台直接移动指针。请在主仓库手动执行合并命令。`,
                {
                    sourceRef: validSource,
                    taskBranch: validTaskBranch,
                    suggestedCommand: suggestedManualCmd
                }
            );
        }

        // 同时检查是否被其他外部 worktree 检出
        const wtRaw = await git(root, 'worktree', 'list', '--porcelain');
        if (wtRaw.split('\n').some(line => line.trim() === `branch refs/heads/${validSource}`)) {
            throw new HttpError(
                409,
                `源分支「${validSource}」正被某个工作区检出，请在对应工作区手动执行合并命令。`,
                {
                    sourceRef: validSource,
                    taskBranch: validTaskBranch,
                    suggestedCommand: suggestedManualCmd
                }
            );
        }

        let oldSourceSha: string;
        try {
            oldSourceSha = await git(root, 'rev-parse', '--verify', `refs/heads/${validSource}`);
        }
        catch {
            throw new HttpError(404, `源分支「${validSource}」不存在`);
        }

        try {
            await git(root, 'rev-parse', '--verify', `refs/heads/${validTaskBranch}`);
        }
        catch {
            throw new HttpError(404, `任务分支「${validTaskBranch}」不存在`);
        }

        const mergeWt = path.join(
            dataHome(),
            'projects',
            hash,
            'merge-worktrees',
            `${validId}-${randomUUID().slice(0, 8)}`
        );
        await fs.mkdir(path.dirname(mergeWt), { recursive: true });
        await git(root, 'worktree', 'add', '--detach', mergeWt, oldSourceSha);

        try {
            try {
                await git(mergeWt, 'merge', '--squash', '--', validTaskBranch);
            }
            catch (mergeErr) {
                let conflicts: string[] = [];
                try {
                    const unmerged = await git(mergeWt, 'diff', '--name-only', '--diff-filter=U');
                    conflicts = unmerged.split('\n').map(s => s.trim()).filter(Boolean);
                }
                catch {
                }
                if (conflicts.length === 0) {
                    try {
                        const porcelain = await git(mergeWt, 'status', '--porcelain=v1');
                        conflicts = porcelain
                            .split('\n')
                            .filter(l => /^(UU|AA|DD|DU|UD|AU|UA)\s/.test(l))
                            .map(l => l.slice(3).trim())
                            .filter(Boolean);
                    }
                    catch {
                    }
                }
                const detail = mergeErr && typeof mergeErr === 'object' && 'stderr' in mergeErr
                    ? String((mergeErr as { stderr?: unknown }).stderr || '').trim()
                    : mergeErr instanceof Error ? mergeErr.message : String(mergeErr);
                throw new HttpError(
                    409,
                    conflicts.length > 0
                        ? `采纳失败：合并任务分支「${validTaskBranch}」到「${validSource}」时存在 ${conflicts.length} 个冲突文件`
                        : `采纳失败：squash 合并失败（${detail || '存在冲突'}）`,
                    {
                        conflicts,
                        sourceRef: validSource,
                        taskBranch: validTaskBranch,
                        suggestedCommand: `git checkout ${validSource} && git merge --squash ${validTaskBranch}`
                    }
                );
            }

            const staged = (await git(mergeWt, 'diff', '--cached', '--name-only')).trim();
            if (!staged) {
                throw new HttpError(409, `任务分支「${validTaskBranch}」相对「${validSource}」没有可合入的新改动`);
            }

            const commitArgs = await resolveCommitArgs(mergeWt, commitMessage);
            await git(mergeWt, ...commitArgs);
            const newSourceSha = await git(mergeWt, 'rev-parse', 'HEAD');

            await options.beforeUpdateRef?.(validSource, oldSourceSha);

            try {
                await git(root, 'update-ref', `refs/heads/${validSource}`, newSourceSha, oldSourceSha);
            }
            catch (refErr) {
                const detail = refErr instanceof Error ? refErr.message : String(refErr);
                throw new HttpError(
                    409,
                    `采纳失败：源分支「${validSource}」在合并期间已被移动（乐观锁冲突），请刷新后重试：${detail}`,
                    {
                        sourceRef: validSource,
                        taskBranch: validTaskBranch,
                        expectedSha: oldSourceSha
                    }
                );
            }

            return {
                sourceRef: validSource,
                oldSourceSha,
                newSourceSha
            };
        }
        finally {
            await removeWorktreeUnlocked(root, mergeWt).catch(() => {});
        }
    });
}
