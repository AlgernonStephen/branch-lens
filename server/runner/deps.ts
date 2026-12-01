import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { git } from '../git/tree.js';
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

export async function installDeps(
    main: string,
    worktree: string,
    log: (s: string) => void,
    command?: string,
    signalOrOpts?: AbortSignal | InstallDepsOptions
) {
    const opts: InstallDepsOptions = signalOrOpts instanceof AbortSignal
        ? { signal: signalOrOpts }
        : (signalOrOpts || {});
    const signal = opts.signal;
    const terminateGraceMs = opts.terminateGraceMs ?? 3000;

    throwIfAborted(signal);
    if (!command) {
        try {
            await fs.access(path.join(worktree, 'package.json'));
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT')
                return;
            throw e;
        }
    }
    const l = await readPackageManagerLock(worktree);
    throwIfAborted(signal);
    const marker = path.join(worktree, '.branch-lens-lockhash');
    if (await hasInstalledDeps(worktree, l.hash)) return;
    // 中止或失败的安装不得留下此前锁文件的有效标记。
    await fs.rm(marker, { force: true });
    if (!command && process.platform === 'darwin' && (await readPackageManagerLock(main)).hash === l.hash) {
        try {
            await fs.rm(path.join(worktree, 'node_modules'), { recursive: true, force: true });
            await run('cp', ['-c', '-R', path.join(main, 'node_modules'), path.join(worktree, 'node_modules')], worktree, log, false, signal, terminateGraceMs);
            throwIfAborted(signal);
            await fs.writeFile(marker, l.hash);
            return;
        }
        catch (e) {
            if (signal?.aborted) throw e;
            log('依赖克隆失败，改为安装依赖');
        }
    }
    const args = l.manager === 'pnpm' ? ['install', '--prefer-offline'] : l.manager === 'npm' ? ['install', '--no-audit', '--no-fund'] : l.manager === 'yarn' ? ['install', '--prefer-offline'] : ['install'];
    if (command)
        await run(command, [], worktree, log, true, signal, terminateGraceMs);
    else {
        const spawnSpec = resolvePackageManagerSpawn(l.manager, args);
        await run(spawnSpec.command, spawnSpec.args, worktree, log, false, signal, terminateGraceMs);
    }
    throwIfAborted(signal);
    await fs.writeFile(marker, l.hash);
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
