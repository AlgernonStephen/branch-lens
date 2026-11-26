import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
const locks = [['pnpm-lock.yaml', 'pnpm'], ['package-lock.json', 'npm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun']] as const;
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

export async function installDeps(main: string, worktree: string, log: (s: string) => void, command?: string) {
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
    const marker = path.join(worktree, '.branch-lens-lockhash');
    try {
        await fs.access(path.join(worktree, 'node_modules'));
        if ((await fs.readFile(marker, 'utf8')) === l.hash)
            return;
    }
    catch {
    }
    if (process.platform === 'darwin' && (await lock(main)).hash === l.hash) {
        try {
            await fs.rm(path.join(worktree, 'node_modules'), { recursive: true, force: true });
            await run('cp', ['-c', '-R', path.join(main, 'node_modules'), path.join(worktree, 'node_modules')], worktree, log);
            await fs.writeFile(marker, l.hash);
            return;
        }
        catch {
            log('依赖克隆失败，改为安装依赖');
        }
    }
    const args = l.manager === 'pnpm' ? ['install', '--prefer-offline'] : l.manager === 'npm' ? ['install', '--no-audit', '--no-fund'] : l.manager === 'yarn' ? ['install', '--prefer-offline'] : ['install'];
    if (command)
        await run(command, [], worktree, log, true);
    else
        await run(l.manager, args, worktree, log);
    await fs.writeFile(marker, l.hash);
}

function run(cmd: string, args: string[], cwd: string, log: (s: string) => void, shell = false) {
    return new Promise<void>((resolve, reject) => {
        const p = spawn(cmd, args, {
            cwd,
            shell,
            stdio: ['ignore', 'pipe', 'pipe']
        });
        p.stdout.on('data', d => log(String(d)));
        p.stderr.on('data', d => log(String(d)));
        p.on('error', reject);
        p.on('close', code => code === 0 ? resolve() : reject(new Error(`依赖安装失败（退出码 ${code}）`)));
    });
}
