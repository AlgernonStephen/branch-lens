import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { git } from '../git/tree.js';
import { listLocalWorktreePaths } from '../git/worktree.js';
import { depsDirectoryExists, saveDepsSnapshot, useCachedDeps, type CloneDepsDir } from './depsCache.js';
import { terminateProcessTree } from '../core/processTree.js';
import { killProcessGroupOnExit } from './previewProcess.js';

const locks = [['pnpm-lock.yaml', 'pnpm'], ['package-lock.json', 'npm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun']] as const;
const exec = promisify(execFile);

export async function committedLockHash(repo: string, sha: string) {
    const files = (await git(repo, 'ls-tree', '--name-only', '-z', sha, '--', ...locks.map(([file]) => file))).split('\0');
    const lock = locks.find(([name]) => files.includes(name));
    if (!lock) return 'no-lockfile';
    const { stdout } = await exec('git', ['-C', repo, 'show', `${sha}:${lock[0]}`], {
        encoding: 'buffer', maxBuffer: 20 * 1024 * 1024
    });
    return createHash('sha256').update(stdout).digest('hex');
}

export async function hasInstalledDeps(dir: string, hash: string) {
    try {
        const [modules, marker] = await Promise.all([
            fs.stat(path.join(dir, 'node_modules')), fs.readFile(path.join(dir, '.branch-lens-lockhash'), 'utf8')
        ]);
        return modules.isDirectory() && marker === hash;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
    }
}

function createAbortError(): Error {
    const err = new Error('依赖安装已取消');
    err.name = 'AbortError';
    return err;
}

function throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw createAbortError();
    }
}

export async function readPackageManagerLock(dir: string) {
    for (const [file, manager] of locks) {
        try {
            return { manager, hash: createHash('sha256').update(await fs.readFile(path.join(dir, file))).digest('hex') };
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
                throw e;
        }
    }
    return { manager: 'npm' as const, hash: 'no-lockfile' };
}

export interface InstallDepsOptions {
    signal?: AbortSignal;
    terminateGraceMs?: number;
    lowPriority?: boolean;
    onPhase?: (phase: 'cloning' | 'seeding' | 'installing', message: string) => void;
    cacheMaxEntries?: number;
    branchHint?: string;
    platform?: NodeJS.Platform;
    cloneDirFn?: CloneDepsDir;
    extraWorktreePaths?: string[];
    excludedWorktreePaths?: ReadonlySet<string>;
}

export function resolvePackageManagerSpawn(
    manager: Awaited<ReturnType<typeof readPackageManagerLock>>['manager'],
    args: string[],
    platform = process.platform
) {
    return platform === 'win32' && manager !== 'bun'
        ? { command: 'cmd.exe', args: ['/d', '/c', manager, ...args] }
        : { command: manager, args };
}

export function buildPackageManagerInstallArgs(manager: Awaited<ReturnType<typeof readPackageManagerLock>>['manager']) {
    if (manager === 'npm') return ['install', '--prefer-offline', '--no-audit', '--no-fund'];
    return manager === 'bun' ? ['install'] : ['install', '--prefer-offline'];
}

const modulesPath = (dir: string) => path.join(dir, 'node_modules');
const markerPath = (dir: string) => path.join(dir, '.branch-lens-lockhash');

export function getDepsCloner(cwd: string, log: (s: string) => void, opts: InstallDepsOptions): CloneDepsDir | undefined {
    if (opts.cloneDirFn) return opts.cloneDirFn;
    if ((opts.platform ?? process.platform) === 'darwin') {
        return async (src, dest, signal) => run('cp', ['-c', '-R', await fs.realpath(src), dest],
            cwd, log, false, signal, opts.terminateGraceMs);
    }
}

export const copyDepsDir: CloneDepsDir = async (src, dest, signal) => {
    throwIfAborted(signal);
    await fs.cp(await fs.realpath(src), dest, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    throwIfAborted(signal);
};

export async function findMainDeps(main: string, hash: string) {
    if (await depsDirectoryExists(modulesPath(main)) && (await readPackageManagerLock(main)).hash === hash) {
        return modulesPath(main);
    }
}

export async function listOtherWorktrees(main: string, worktree: string, extra: string[] = []) {
    const excluded = new Set(await Promise.all([main, worktree].map(dir => fs.realpath(dir))));
    const entries = await Promise.all([...new Set([...await listLocalWorktreePaths(main), ...extra])].map(dir =>
        fs.realpath(dir).catch(error => {
            if (error.code !== 'ENOENT') throw error;
        })));
    return [...new Set(entries)].flatMap(dir => dir && !excluded.has(dir) ? [dir] : []);
}

export async function readReusableWorktreeDeps(dir: string) {
    if (!await depsDirectoryExists(modulesPath(dir))) return;
    const lock = await readPackageManagerLock(dir);
    const marker = await fs.readFile(markerPath(dir), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
    });
    if (marker === undefined || marker === lock.hash) return lock;
}

async function replaceModules(source: string, worktree: string, clone: CloneDepsDir, signal?: AbortSignal) {
    throwIfAborted(signal);
    const dest = modulesPath(worktree);
    await fs.rm(dest, { recursive: true, force: true });
    try {
        await clone(source, dest, signal);
        throwIfAborted(signal);
    } catch (error) {
        await fs.rm(dest, { recursive: true, force: true });
        throw error;
    }
}

export async function copyInstalledDeps(source: string, worktree: string, hash: string, log: (s: string) => void, opts: InstallDepsOptions) {
    const { signal } = opts;
    throwIfAborted(signal);
    if (await hasInstalledDeps(worktree, hash)) return;
    if (!await hasInstalledDeps(source, hash)) throw new Error('共享依赖安装未生成完整依赖目录');
    await fs.rm(markerPath(worktree), { force: true });
    const clone = getDepsCloner(worktree, log, opts);
    try {
        await replaceModules(modulesPath(source), worktree, clone ?? copyDepsDir, signal);
    } catch (error) {
        throwIfAborted(signal);
        if (!clone || clone === copyDepsDir) throw error;
        log('依赖零拷贝复用失败，改为复制共享依赖');
        await replaceModules(modulesPath(source), worktree, copyDepsDir, signal);
    }
    await fs.writeFile(markerPath(worktree), hash);
}

export async function cacheInstalledDeps(repo: string, source: string, lock: Awaited<ReturnType<typeof readPackageManagerLock>>,
    clone: CloneDepsDir, log: (s: string) => void, opts: InstallDepsOptions) {
    try {
        await saveDepsSnapshot(repo, lock, source, clone, {
            signal: opts.signal, maxEntries: opts.cacheMaxEntries, branchHint: opts.branchHint
        });
    } catch (error) {
        throwIfAborted(opts.signal);
        log(`保存依赖快照失败：${error instanceof Error ? error.message : String(error)}`);
    }
}

async function reuseExactDeps(main: string, worktree: string, lock: Awaited<ReturnType<typeof readPackageManagerLock>>,
    clone: CloneDepsDir, log: (s: string) => void, opts: InstallDepsOptions) {
    const { signal } = opts;
    const use = async (source: string) => {
        opts.onPhase?.('cloning', clone === copyDepsDir ? '正在复用依赖快照…' : '正在零拷贝复用依赖…');
        await replaceModules(source, worktree, clone, signal);
    };
    try {
        const source = await findMainDeps(main, lock.hash);
        if (source) await use(source);
        else if (await useCachedDeps(main, lock.hash, use)) return 'cache';
        else {
            const paths = await listOtherWorktrees(main, worktree, opts.extraWorktreePaths);
            const match = await findWorktree(paths, lock.hash, opts.excludedWorktreePaths, signal);
            if (!match) return;
            await use(match);
        }
    } catch (error) {
        throwIfAborted(signal);
        log('依赖克隆失败，改为安装依赖');
        return;
    }
    return 'worktree';
}

async function findWorktree(paths: string[], hash: string, excluded?: ReadonlySet<string>, signal?: AbortSignal) {
    for (const dir of paths) {
        throwIfAborted(signal);
        if (!excluded?.has(dir) && (await readReusableWorktreeDeps(dir))?.hash === hash) return modulesPath(dir);
    }
}

async function seedDeps(main: string, worktree: string, clone: CloneDepsDir, log: (s: string) => void, opts: InstallDepsOptions) {
    const reportSeeding = () => opts.onPhase?.('seeding', '正在基于现有依赖增量安装…');
    if (await depsDirectoryExists(modulesPath(worktree))) {
        reportSeeding();
        return true;
    }
    const use = async (source: string) => {
        reportSeeding();
        await replaceModules(source, worktree, clone, opts.signal);
    };
    try {
        if (await depsDirectoryExists(modulesPath(main))) {
            await use(modulesPath(main));
            return true;
        }
        return await useCachedDeps(main, undefined, use);
    } catch (error) {
        throwIfAborted(opts.signal);
        log('依赖种子克隆失败，继续安装依赖');
        return false;
    }
}

export async function installDeps(
    main: string,
    worktree: string,
    log: (s: string) => void,
    command?: string,
    signalOrOpts?: AbortSignal | InstallDepsOptions
) {
    const opts = signalOrOpts instanceof AbortSignal ? { signal: signalOrOpts } : (signalOrOpts ?? {});
    const { signal, terminateGraceMs, platform = process.platform } = opts;
    throwIfAborted(signal);
    if (!command) {
        try {
            await fs.access(path.join(worktree, 'package.json'));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
            throw error;
        }
    }
    const lock = await readPackageManagerLock(worktree);
    throwIfAborted(signal);
    if (await hasInstalledDeps(worktree, lock.hash)) return;
    // 中止或失败的安装不得留下此前锁文件的有效标记。
    await fs.rm(markerPath(worktree), { force: true });
    const clone = command ? undefined : getDepsCloner(worktree, log, opts);
    const reused = clone && await reuseExactDeps(main, worktree, lock, clone, log, opts);
    if (!reused) {
        const seeded = clone && await seedDeps(main, worktree, clone, log, opts);
        if (!seeded) opts.onPhase?.('installing', '正在安装依赖…');
        const lowPriority = opts.lowPriority && platform !== 'win32';
        if (command) {
            if (lowPriority) await run('nice', ['-n', '10', '/bin/sh', '-c', command], worktree, log, false, signal, terminateGraceMs);
            else await run(command, [], worktree, log, true, signal, terminateGraceMs);
        } else {
            const spec = resolvePackageManagerSpawn(lock.manager, buildPackageManagerInstallArgs(lock.manager), platform);
            await run(lowPriority ? 'nice' : spec.command, lowPriority ? ['-n', '10', spec.command, ...spec.args] : spec.args,
                worktree, log, false, signal, terminateGraceMs);
        }
    }
    throwIfAborted(signal);
    if (!command) await fs.mkdir(modulesPath(worktree), { recursive: true });
    throwIfAborted(signal);
    await fs.writeFile(markerPath(worktree), lock.hash);
    if (reused !== 'cache' && clone && await depsDirectoryExists(modulesPath(worktree))) {
        await cacheInstalledDeps(main, modulesPath(worktree), lock, clone, log, opts);
    }
}

/**
 * 启动依赖安装子进程并可靠终止整个进程树：
 * - Unix 下以 `detached: true` 启动新进程组；
 * - abort 时调用公共 `terminateProcessTree`，绝不因直接子进程先触发 close 而跳过整组宽限期/SIGKILL；
 * - 只有当直接子进程关闭且整个进程组终止（ESRCH 或 SIGKILL/taskkill 完成）后，Promise 才 settle。
 */
function run(
    cmd: string,
    args: string[],
    cwd: string,
    log: (s: string) => void,
    shell = false,
    signal?: AbortSignal,
    terminateGraceMs = 3000
) {
    throwIfAborted(signal);
    const child = spawn(cmd, args, {
        cwd, shell, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.on('data', chunk => log(String(chunk)));
    child.stderr.on('data', chunk => log(String(chunk)));
    const onExit = () => killProcessGroupOnExit(child.pid);
    process.once('exit', onExit);

    return new Promise<void>((resolve, reject) => {
        let stopping: Promise<void> | undefined;
        const onAbort = () => {
            stopping = terminateProcessTree(child.pid, { graceMs: terminateGraceMs });
            stopping.catch(reject);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        child.once('error', reject);
        child.once('close', async code => {
            signal?.removeEventListener('abort', onAbort);
            try {
                await stopping;
                throwIfAborted(signal);
                if (code !== 0) throw new Error(`依赖安装失败（退出码 ${code}）`);
                resolve();
            }
            catch (error) {
                reject(error);
            } finally {
                process.off('exit', onExit);
            }
        });
    });
}
