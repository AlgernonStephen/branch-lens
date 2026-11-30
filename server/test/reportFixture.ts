import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { git } from '../git/tree.js';

export function testEnv(t: TestContext, name: string, value: string | undefined) {
    const previous = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    t.after(() => {
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
    });
}

export async function reportFixture(t: TestContext) {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'branch-lens-report-')));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const home = path.join(dir, 'home'), repo = path.join(dir, 'repo');
    testEnv(t, 'BRANCH_LENS_HOME', home);
    await mkdir(repo);
    const run = (...args: string[]) => git(repo, ...args);
    const write = async (name: string, content: string) => {
        const file = path.join(repo, name);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, content);
    };
    const commit = async (message: string) => {
        await run('add', '.');
        await run('commit', '-qm', message);
        return run('rev-parse', 'HEAD');
    };
    await run('init', '-qb', 'main');
    await run('config', 'user.email', 'test@example.com');
    await run('config', 'user.name', '分支测试');
    await write('src/index.ts', 'export const count = 1;\n');
    const base = await commit('初始版本');
    return { repo, home, dir, run, write, commit, base };
}
