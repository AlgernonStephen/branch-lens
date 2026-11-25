import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { inspectRepo, getBranchDiff } from './tree.js';
test('真实仓库的分支关系、分叉点和工作区差异', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-test-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
    try {
        git('init', '-b', 'main');
        git('config', 'user.email', 'test@example.com');
        git('config', 'user.name', '测试');
        await writeFile(path.join(dir, 'a.ts'), '初始\n');
        git('add', '.');
        git('commit', '-m', '初始');
        git('checkout', '-b', 'feature');
        await writeFile(path.join(dir, 'a.ts'), '功能\n');
        git('commit', '-am', '功能');
        const feature = git('rev-parse', 'HEAD');
        git('checkout', '-b', 'child');
        await writeFile(path.join(dir, 'b.css'), '样式\n');
        git('add', '.');
        git('commit', '-m', '子分支');
        await writeFile(path.join(dir, 'b.css'), '修改\n');
        const tree = await inspectRepo(dir);
        assert.equal(tree.branches[0].ref, '__working__');
        assert.equal(tree.branches[0].dirtyFilesCount, 1);
        const child = tree.branches.find(b => b.ref === 'child')!;
        assert.equal(child.parentBranch, 'feature');
        assert.equal(child.mergeBaseSha, feature);
        assert.ok(child.lane > 0);
        const diff = await getBranchDiff(dir, 'main', 'child');
        assert.ok(diff.files.some(f => f.path === 'b.css' && f.isFrontend));
        assert.match(diff.patch, /样式/);
        const working = await getBranchDiff(dir, 'child', '__working__');
        assert.match(working.patch, /修改/);
        const reversed = await getBranchDiff(dir, '__working__', 'child');
        assert.match(reversed.patch, /-修改/);
        assert.match(reversed.patch, /\+样式/);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
