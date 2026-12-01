import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestContext } from 'node:test';
import { git } from '../git/tree.js';
import { testEnv } from './reportFixture.js';

// 用现有提交做基准，只在临时工作区写测试输入。
export async function visualReportFixture(t: TestContext, file: string) {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'branch-lens-visual-report-')));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const repo = path.join(dir, 'report-fixture'), home = path.join(dir, 'home');
    testEnv(t, 'BRANCH_LENS_HOME', home);
    await git(dir, 'clone', '--quiet', '--shared', '--no-checkout', '--', fileURLToPath(new URL('../../', import.meta.url)), repo);
    await git(repo, 'sparse-checkout', 'set', '--no-cone', '/package.json');
    await git(repo, 'read-tree', '-mu', 'HEAD');
    const filePath = path.join(repo, file);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, 'export const fixture = 1;\n');
    return { dir, repo, home };
}
