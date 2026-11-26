import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { terminateProcessTree } from '../core/processTree.js';

const locks = [['pnpm-lock.yaml', 'pnpm'], ['package-lock.json', 'npm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun']] as const;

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

async function lock(dir: string) {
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
    const l = await lock(worktree);
    throwIfAborted(signal);
    const marker = path.join(worktree, '.branch-lens-lockhash');
    try {
        await fs.access(path.join(worktree, 'node_modules'));
        if ((await fs.readFile(marker, 'utf8')) === l.hash)
            return;
    }
    catch {
    }
    if (!command && process.platform === 'darwin' && (await lock(main)).hash === l.hash) {
        try {
            await fs.rm(path.join(worktree, 'node_modules'), { recursive: true, force: true });
            await run('cp', ['-c', '-R', path.join(main, 'node_modules'), path.join(worktree, 'node_modules')], worktree, log, false, signal, terminateGraceMs);
            throwIfAborted(signal);
            await fs.writeFile(marker, l.hash);
            return;
        }
        catch (e) {
            if (signal?.aborted || (e instanceof Error && e.name === 'AbortError'))
                throw createAbortError();
            log('依赖克隆失败，改为安装依赖');
        }
    }
    const args = l.manager === 'pnpm' ? ['install', '--prefer-offline'] : l.manager === 'npm' ? ['install', '--no-audit', '--no-fund'] : l.manager === 'yarn' ? ['install', '--prefer-offline'] : ['install'];
    if (command)
        await run(command, [], worktree, log, true, signal, terminateGraceMs);
    else
        await run(l.manager, args, worktree, log, false, signal, terminateGraceMs);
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
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(createAbortError());
            return;
        }
        const p = spawn(cmd, args, {
            cwd,
            shell,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe']
        });

        let aborted = false;
        let settled = false;
        let terminationPromise: Promise<void> | null = null;
        let terminationError: Error | null = null;
        let closed = false;
        let exitCode: number | null = null;
        let spawnErr: Error | null = null;

        const finishWithError = (err: Error) => {
            if (settled)
                return;
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            reject(err);
        };

        const tryFinish = () => {
            if (settled)
                return;
            if (terminationError) {
                finishWithError(terminationError);
                return;
            }
            if (!closed && !spawnErr)
                return;
            if (terminationPromise) {
                const wait = terminationPromise;
                settled = true;
                wait.then(
                    () => {
                        signal?.removeEventListener('abort', onAbort);
                        reject(createAbortError());
                    },
                    (err) => {
                        signal?.removeEventListener('abort', onAbort);
                        reject(err instanceof Error ? err : new Error(String(err)));
                    }
                );
                return;
            }
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            if (spawnErr) {
                reject(aborted ? createAbortError() : spawnErr);
            }
            else if (aborted || signal?.aborted) {
                reject(createAbortError());
            }
            else if (exitCode === 0) {
                resolve();
            }
            else {
                reject(new Error(`依赖安装失败（退出码 ${exitCode}）`));
            }
        };

        const onAbort = () => {
            if (aborted)
                return;
            aborted = true;
            terminationPromise = terminateProcessTree(p.pid, {
                graceMs: terminateGraceMs,
                initialSignal: 'SIGTERM'
            });
            terminationPromise.then(
                () => {
                    tryFinish();
                },
                (err) => {
                    terminationError = err instanceof Error ? err : new Error(String(err));
                    finishWithError(terminationError);
                }
            );
            tryFinish();
        };

        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) {
            onAbort();
        }

        p.stdout.on('data', d => log(String(d)));
        p.stderr.on('data', d => log(String(d)));
        p.on('error', (err) => {
            spawnErr = err;
            tryFinish();
        });
        p.on('close', (code) => {
            closed = true;
            exitCode = code;
            tryFinish();
        });
    });
}
