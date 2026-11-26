import { promises as fs } from 'node:fs';
import path from 'node:path';
import { dataHome } from '../store/configStore.js';
import { git, repoHash } from '../git/tree.js';
import { validateBranchRef } from '../git/hygiene.js';
import { removeWorktreeUnlocked } from '../git/worktree.js';
import { withRepoLock } from '../core/repoLock.js';
import { HttpError } from '../http/errors.js';
import { validateTaskId } from './taskStore.js';
import type { ChangedFileStat } from '../types.js';

const FRONTEND_EXT = /\.(tsx?|jsx?|vue|svelte|css|scss|less|html|svg)$/i;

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

/**
 * 在 `withRepoLock` 内基于 `sourceRef` 的 HEAD 创建独立 detached worktree 并复制 `.env*`。
 * 返回后即释放锁，Codex 运行期间绝不持有仓库锁。
 */
export async function createTaskWorktree(
    repo: string,
    taskId: string,
    sourceRef: string,
    copyFiles: string[] = []
): Promise<CreatedTaskWorkspace> {
    const validId = validateTaskId(taskId);
    const validSource = validateBranchRef(sourceRef);
    const root = await git(repo, 'rev-parse', '--show-toplevel');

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
            await fs.cp(source, target, { recursive: true });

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
    });
}

export interface CommitTaskWorkspaceResult {
    hasChanges: boolean;
    commitSha?: string;
    taskBranch?: string;
    changedFiles: ChangedFileStat[];
}

/**
 * Codex 执行完毕后，在 `withRepoLock` 内提交改动并创建任务分支 `bl/task-<id>-<slug>`（不 checkout 分支名）。
 * 无改动时不提交、不建分支；由 BranchLens 复制的未跟踪 `.env*` / `copyFiles` 永不提交。
 */
export async function commitTaskWorkspace(
    repo: string,
    worktreePath: string,
    taskBranch: string,
    title: string,
    excludeFiles: string[] = []
): Promise<CommitTaskWorkspaceResult> {
    const validBranch = validateBranchRef(taskBranch);
    const root = await git(repo, 'rev-parse', '--show-toplevel');

    return withRepoLock(root, async () => {
        // 先移除临时任务上下文目录，绝不提交进用户仓库分支
        await fs.rm(path.join(worktreePath, '.branch-lens-task'), { recursive: true, force: true });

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
