import { promises as fs } from 'node:fs';
import path from 'node:path';

const repoLocks = new Map<string, Promise<void>>();

async function normalizeRepoKey(repoPath: string): Promise<string> {
    const resolved = path.resolve(repoPath);
    try {
        return await fs.realpath(resolved);
    }
    catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'ENOTDIR')
            throw error;
        const suffix: string[] = [];
        let current = resolved;
        while (true) {
            const parent = path.dirname(current);
            if (parent === current)
                return resolved;
            suffix.unshift(path.basename(current));
            current = parent;
            try {
                const realParent = await fs.realpath(current);
                return path.join(realParent, ...suffix);
            }
            catch (inner) {
                const innerCode = (inner as NodeJS.ErrnoException).code;
                if (innerCode !== 'ENOENT' && innerCode !== 'ENOTDIR')
                    throw inner;
            }
        }
    }
}

export async function withRepoLock<T>(repoPath: string, fn: () => Promise<T>): Promise<T> {
    const key = await normalizeRepoKey(repoPath);
    const previous = repoLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
        release = resolve;
    });
    const tail = previous.then(() => current);
    repoLocks.set(key, tail);

    await previous;
    try {
        return await fn();
    }
    finally {
        release();
        if (repoLocks.get(key) === tail) {
            repoLocks.delete(key);
        }
    }
}
