import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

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

export async function installDeps(
    main: string,
    worktree: string,
    log: (s: string) => void,
    command?: string,
    signal?: AbortSignal
) {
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
            await run('cp', ['-c', '-R', path.join(main, 'node_modules'), path.join(worktree, 'node_modules')], worktree, log, false, signal);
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
        await run(command, [], worktree, log, true, signal);
    else
        await run(l.manager, args, worktree, log, false, signal);
    throwIfAborted(signal);
    await fs.writeFile(marker, l.hash);
}

/**
 * 启动依赖安装子进程并支持 AbortSignal：
 * - 以独立进程组（detached: true）运行，abort 时向整个进程组发 SIGTERM（超时升级 SIGKILL），
 *   确保 shell 包装下的孙子进程一并终止；
 * - 严格等待子进程 close 事件后才 reject，保证调用方 await 返回时子进程已彻底退出。
 */
function run(
    cmd: string,
    args: string[],
    cwd: string,
    log: (s: string) => void,
    shell = false,
    signal?: AbortSignal
) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(createAbortError());
            return;
        }
        const p = spawn(cmd, args, {
            cwd,
            shell,
            detached: true,
            stdio: ['ignore', 'pipe', 'pipe']
        });
        let aborted = false;
        let killTimer: ReturnType<typeof setTimeout> | null = null;

        const terminateGroup = (sig: NodeJS.Signals) => {
            if (p.pid) {
                try {
                    process.kill(-p.pid, sig);
                    return;
                }
                catch {
                }
            }
            try {
                p.kill(sig);
            }
            catch {
            }
        };

        const onAbort = () => {
            if (aborted)
                return;
            aborted = true;
            terminateGroup('SIGTERM');
            killTimer = setTimeout(() => terminateGroup('SIGKILL'), 1500);
            killTimer.unref();
        };

        const cleanupListeners = () => {
            if (killTimer) {
                clearTimeout(killTimer);
                killTimer = null;
            }
            signal?.removeEventListener('abort', onAbort);
        };

        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) {
            onAbort();
        }

        p.stdout.on('data', d => log(String(d)));
        p.stderr.on('data', d => log(String(d)));
        p.on('error', (err) => {
            cleanupListeners();
            reject(aborted ? createAbortError() : err);
        });
        p.on('close', (code) => {
            cleanupListeners();
            if (aborted || signal?.aborted) {
                reject(createAbortError());
            }
            else if (code === 0) {
                resolve();
            }
            else {
                reject(new Error(`依赖安装失败（退出码 ${code}）`));
            }
        });
    });
}
