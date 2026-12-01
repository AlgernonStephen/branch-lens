import path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { git, repoHash } from './tree.js';
import { dataHome } from '../store/configStore.js';
import { normalizeRepoKeySync, withRepoLock } from '../core/repoLock.js';

const projectDir = (repo: string) => path.join(dataHome(), 'projects', repoHash(repo));
const dir = (repo: string) => path.join(projectDir(repo), 'worktrees');
const trashDir = (repo: string) => path.join(projectDir(repo), '.trash');
export const worktreeSlotsFile = (repo: string) => path.join(projectDir(repo), 'worktree-slots.json');
export const worktreeSlotPath = (repo: string, slot: string) => path.join(dir(repo), slot);
export const prewarmWorktreePath = (repo: string) => path.join(projectDir(repo), 'prewarm-worktree');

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
    const dest = worktreeSlotPath(repo, slot);
    await checkoutWorktreeUnlocked(repo, dest, sha);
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

export async function checkoutWorktreeUnlocked(repo: string, dest: string, sha: string) {
    await fs.mkdir(path.dirname(dest), { recursive: true });
    try {
        await fs.access(path.join(dest, '.git'));
        const [head, status] = await Promise.all([
            git(dest, 'rev-parse', 'HEAD'),
            git(dest, '--no-optional-locks', 'status', '--porcelain', '--no-renames', '-z')
        ]);
        const dirty = status.split('\0').some(row => row && !/^\?\? (?:node_modules\/?|\.env[^/]*|\.branch-lens-lockhash)$/.test(row));
        if (head !== sha || dirty) {
            await git(dest, 'checkout', '--detach', '--force', sha);
            await git(dest, 'clean', '-fd', '-e', 'node_modules', '-e', '.env*', '-e', '.branch-lens-lockhash');
        }
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
            throw e;
        // 槽位目录可能被外部删除，Git 此时仍保留原注册记录。
        await git(repo, 'worktree', 'add', '--force', '--detach', dest, sha);
    }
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

async function directoryEntries(root: string) {
    try {
        return await fs.readdir(root);
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT')
            return [];
        throw e;
    }
}

export async function listLocalWorktreePaths(repo: string) {
    return (await git(repo, 'worktree', 'list', '--porcelain', '-z')).split('\0')
        .filter(field => field.startsWith('worktree ')).map(field => field.slice('worktree '.length));
}

export async function cleanOrphanWorktreesUnlocked(repo: string, activePaths?: ReadonlySet<string>) {
    const entries = (await directoryEntries(dir(repo))).filter(entry => !/^slot-\d+$/.test(entry));
    if (!entries.length) return 0;
    const protectedPaths = new Set([...(activePaths ?? [])].map(normalizeRepoKeySync));
    let count = 0;
    for (const entry of entries) {
        const target = worktreeSlotPath(repo, entry);
        // 不跟随历史目录中的符号链接。
        const stat = await fs.lstat(target).catch(error => {
            if (error.code !== 'ENOENT') throw error;
        });
        if (stat?.isDirectory() && !protectedPaths.has(normalizeRepoKeySync(target)) &&
            await removeWorktreeUnlocked(repo, target)) count++;
    }
    return count;
}

export async function cleanOrphanWorktrees(repo: string, activePaths?: ReadonlySet<string>) {
    if (!(await directoryEntries(dir(repo))).some(entry => !/^slot-\d+$/.test(entry))) return 0;
    return withRepoLock(repo, () => cleanOrphanWorktreesUnlocked(repo, activePaths));
}

// EXDEV 交给调用方使用对应资源的原有删除流程。
export async function moveToRepoTrash(repo: string, target: string): Promise<boolean> {
    const trash = trashDir(repo);
    await fs.mkdir(trash, { recursive: true });
    try {
        await fs.rename(target, path.join(trash, `${path.basename(target)}-${randomUUID()}`));
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
    }
}

export async function cleanRepoWorktreesUnlocked(repo: string) {
    const entries = await directoryEntries(dir(repo));
    let count = 0;
    for (const entry of entries) {
        const target = worktreeSlotPath(repo, entry);
        try {
            if (await moveToRepoTrash(repo, target)) count++;
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
            if (await removeWorktreeUnlocked(repo, target)) count++;
        }
    }
    if (entries.length) await git(repo, 'worktree', 'prune', '--expire', 'now');
    await fs.rm(worktreeSlotsFile(repo), { force: true });
    return count;
}

export async function cleanRepoWorktrees(repo: string) {
    try {
        return await withRepoLock(repo, () => cleanRepoWorktreesUnlocked(repo));
    } finally {
        void sweepRepoTrash(repo);
    }
}

const pendingTrash = new Set<Promise<void>>();

export function sweepRepoTrash(repo: string) {
    const root = trashDir(repo);
    const sweep = (async () => {
        for (const entry of await directoryEntries(root)) {
            await fs.rm(path.join(root, entry), { recursive: true, force: true }).catch(error =>
                console.error('清理工作树垃圾桶失败：', error));
        }
    })().catch(error => console.error('读取工作树垃圾桶失败：', error));
    pendingTrash.add(sweep);
    void sweep.then(() => pendingTrash.delete(sweep));
    return sweep;
}

export async function waitPendingTrashCleanup() {
    while (pendingTrash.size) await Promise.all(pendingTrash);
}
