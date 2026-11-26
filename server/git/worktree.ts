import path from 'node:path';
import { promises as fs } from 'node:fs';
import { git, repoHash } from './tree.js';
import { dataHome } from '../store/configStore.js';
import { withRepoLock } from '../core/repoLock.js';

const dir = (repo: string) => path.join(dataHome(), 'projects', repoHash(repo), 'worktrees');

/**
 * 锁策略说明：
 * 本仓库统一采用不可重入的 `withRepoLock` + 显式 `*Unlocked` 内部版本避免死锁。
 * - 外部调用方应调用带锁的 `prepareWorktree` / `cleanRepoWorktrees`；
 * - 已持有 `withRepoLock(repo)` 的内部流程（如 `hygiene.deleteBranch`、`pool.launch`、
 *   `POST /api/worktrees/clean`）必须调用 `*Unlocked` 版本，禁止再次获取同一仓库锁。
 */
export async function prepareWorktreeUnlocked(repo: string, slot: string, sha: string, copyFiles: string[] = []) {
    if (!/^[a-zA-Z0-9_-]+$/.test(slot))
        throw new Error('无效的工作树槽位');
    const root = dir(repo), dest = path.join(root, slot);
    await fs.mkdir(root, { recursive: true });
    try {
        await fs.access(path.join(dest, '.git'));
        await git(dest, 'checkout', '--detach', '--force', sha);
        await git(dest, 'clean', '-fd', '-e', 'node_modules', '-e', '.env*', '-e', '.branch-lens-lockhash');
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
            throw e;
        await git(repo, 'worktree', 'add', '--detach', dest, sha);
    }
    for (const file of ['.env', '.env.local', '.env.development', '.env.development.local', ...copyFiles]) {
        const source = path.resolve(repo, file), target = path.resolve(dest, file);
        if (!source.startsWith(repo + path.sep) || !target.startsWith(dest + path.sep))
            throw new Error('复制文件路径无效');
        try {
            await fs.mkdir(path.dirname(target), { recursive: true });
            await fs.cp(source, target, { recursive: true });
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
                throw e;
        }
    }
    return dest;
}

export async function prepareWorktree(repo: string, slot: string, sha: string, copyFiles: string[] = []) {
    return withRepoLock(repo, () => prepareWorktreeUnlocked(repo, slot, sha, copyFiles));
}

export interface RemoveWorktreeFsOps {
    access?: (p: string) => Promise<void>;
    rm?: (p: string, opts: { recursive: boolean; force: boolean }) => Promise<void>;
}

/**
 * 幂等移除单个 worktree（要求调用方已持有 `withRepoLock(repo)`）：
 * - 只有“目录已不存在”或“git 中未注册且残留目录已成功删除”才视为幂等成功；
 * - 权限错误（EACCES/EPERM）或 `git worktree remove` 失败后目录仍存在等异常一律向上抛出，绝不吞错。
 */
export async function removeWorktreeUnlocked(
    repo: string,
    wtPath: string,
    fsOps: RemoveWorktreeFsOps = {}
): Promise<boolean> {
    const doAccess = fsOps.access ?? ((p: string) => fs.access(p));
    const doRm = fsOps.rm ?? ((p: string, opts: { recursive: boolean; force: boolean }) => fs.rm(p, opts));

    const checkExists = async (): Promise<boolean> => {
        try {
            await doAccess(wtPath);
            return true;
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT')
                return false;
            throw error;
        }
    };

    try {
        await git(repo, 'worktree', 'remove', '--force', wtPath);
        await git(repo, 'worktree', 'prune');
        if (await checkExists()) {
            throw new Error(`移除 worktree 后目录仍然存在：${wtPath}`);
        }
        return true;
    }
    catch (gitErr) {
        const stderr = (gitErr && typeof gitErr === 'object' && 'stderr' in gitErr)
            ? String((gitErr as { stderr?: unknown }).stderr || '')
            : (gitErr instanceof Error ? gitErr.message : '');
        const isNotWorkingTree = /is not a working tree/i.test(stderr);

        // 只有在目录确实不存在（ENOENT）时才视为幂等已完成；权限错误会从 checkExists 抛出
        const exists = await checkExists();
        if (!exists) {
            await git(repo, 'worktree', 'prune');
            return false;
        }

        // 若 git 明确提示该路径未注册为工作树，尝试删除残留目录（force: false 保留权限等真实错误）
        if (isNotWorkingTree) {
            await doRm(wtPath, { recursive: true, force: false });
            if (await checkExists()) {
                throw new Error(`清理未注册的 worktree 残留目录后仍存在：${wtPath}`);
            }
            await git(repo, 'worktree', 'prune');
            return true;
        }

        throw gitErr;
    }
}

export async function cleanRepoWorktreesUnlocked(repo: string) {
    let entries: string[];
    try {
        entries = await fs.readdir(dir(repo));
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT')
            return 0;
        throw e;
    }
    let count = 0;
    for (const entry of entries) {
        const target = path.join(dir(repo), entry);
        if (await removeWorktreeUnlocked(repo, target)) {
            count++;
        }
    }
    await git(repo, 'worktree', 'prune');
    return count;
}

export async function cleanRepoWorktrees(repo: string) {
    return withRepoLock(repo, () => cleanRepoWorktreesUnlocked(repo));
}
