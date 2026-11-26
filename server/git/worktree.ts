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

export async function removeWorktreeUnlocked(repo: string, wtPath: string): Promise<boolean> {
    let removed = false;
    try {
        await git(repo, 'worktree', 'remove', '--force', wtPath);
        removed = true;
    }
    catch {
        // worktree 可能未注册或目录已不存在，改为幂等清理磁盘残留并 prune
        try {
            await fs.access(wtPath);
            await fs.rm(wtPath, { recursive: true, force: true });
            removed = true;
        }
        catch {
        }
    }
    await git(repo, 'worktree', 'prune').catch(() => {});
    return removed;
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
        await removeWorktreeUnlocked(repo, target);
        count++;
    }
    await git(repo, 'worktree', 'prune');
    return count;
}

export async function cleanRepoWorktrees(repo: string) {
    return withRepoLock(repo, () => cleanRepoWorktreesUnlocked(repo));
}
