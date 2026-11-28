import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { inspectRepo, getBranchDiff } from './tree.js';
import { classifyFile, isFrontendFile, isVisualFrontendFile, summarizeFileChanges } from './fileClassifier.js';
import type { FileCategory } from '../types.js';
test('真实仓库的分支关系、分叉点和工作区差异', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-test-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
    try {
        git('init', '-b', 'main');
        git('config', 'user.email', 'test@example.com');
        git('config', 'user.name', '测试');
        await mkdir(path.join(dir, 'server'));
        await writeFile(path.join(dir, 'server/api.ts'), '初始\n');
        git('add', '.');
        git('commit', '-m', '初始');
        git('checkout', '-b', 'feature');
        await writeFile(path.join(dir, 'server/api.ts'), '功能\n');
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
        assert.equal(tree.branches[0].changeKind, 'frontend');
        assert.equal(tree.branches[0].changedBackendFilesCount, 0);
        assert.equal(tree.branches.find(b => b.isBase)?.changeKind, 'none');
        const backend = tree.branches.find(b => b.ref === 'feature')!;
        assert.equal(backend.changeKind, 'backend');
        assert.equal(backend.changedBackendFilesCount, 1);
        assert.equal(backend.changedFrontendFilesCount, 0);
        assert.equal(child.changeKind, 'mixed');
        assert.equal(child.changedBackendFilesCount, 1);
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

test('按测试、后端、配置、前端的优先顺序分类，并统一路径分隔符', () => {
    const cases: Record<FileCategory, string[]> = {
        backend: ['server/api.ts', 'app/api/users/route.ts', 'src/app/api/route.ts', 'pages/api/items.tsx',
            'prisma/schema.prisma', 'scripts/seed.ts', './.\\apps\\my\\server\\handler.ts', 'tsup.config.ts', 'src/queries.gql'],
        test: ['web/src/App.test.tsx', 'server/main.spec.ts', 'packages/site/__tests__/App.vue', 'e2e/setup.mjs', 'src/TEST/ui.js'],
        config: ['web/vite.config.ts', 'packages/a/tsconfig.build.json', 'jsconfig.json', '.github/actions/build.ts',
            '.env.local', 'Dockerfile.dev', 'docker-compose.override.yml', 'package.json', 'package-lock.json', 'pnpm-lock.yaml',
            'yarn.lock', 'bun.lockb', 'docs/guide.mdx'],
        frontend: ['web/src/App.tsx', 'src/styles/main.css', '.\\client\\index.js', 'packages/site/src/utils.mjs',
            'apps/dashboard/views/data.ts', 'renderer/app/view.js', 'icon.svg'],
        other: ['root.ts', 'tasks/data.js', 'lib/module.mjs', 'docs/image.png']
    };
    for (const [category, paths] of Object.entries(cases)) {
        for (const p of paths) {
            assert.equal(classifyFile(p), category, p);
            assert.equal(isFrontendFile(p), category === 'frontend', p);
        }
    }
    assert.equal(summarizeFileChanges([]).mode, 'visual');
    assert.deepEqual(summarizeFileChanges([{ isFrontend: true }, { category: 'backend', isFrontend: false }]), {
        totalFiles: 2, frontendFiles: 1, visualFrontendFiles: 1, backendFiles: 1, configOrTestFiles: 0, mode: 'mixed'
    });
});

test('视觉前端包含组件、样式和入口，类型及数据处理仍计入前端文件数', () => {
    for (const file of ['web/src/App.tsx', 'src/styles/main.css', 'src/ui.ts', './client/index.js',
        '.\\client\\index.js', 'web/src/stores/Card.tsx', 'web/src/api/icon.svg']) {
        assert.equal(isVisualFrontendFile(file), true, file);
    }
    const glue = ['web/src/types.ts', 'web/src/api/tasks.ts', 'web/src/stores/app.ts', 'src/utils/fmt.ts', 'src/env.d.ts',
        '.\\web\\src\\client\\request.mjs', 'src/interfaces.js', 'web/schema.ts', 'src/constants.ts'];
    for (const file of glue) {
        assert.equal(isFrontendFile(file), true, file);
        assert.equal(isVisualFrontendFile(file), false, file);
    }
    for (const file of ['server/Page.tsx', 'src/styles/theme.test.css', 'README.md']) {
        assert.equal(isVisualFrontendFile(file), false, file);
    }
    const files = glue.map(path => ({ path, isFrontend: true, category: classifyFile(path) }));
    assert.equal(summarizeFileChanges(files).mode, 'visual');
    assert.deepEqual(summarizeFileChanges([...files, { path: 'server/tasks.ts', category: 'backend', isFrontend: false }]), {
        totalFiles: files.length + 1, frontendFiles: files.length, visualFrontendFiles: 0, backendFiles: 1, configOrTestFiles: 0, mode: 'code'
    });
});

test('全量与单文件补丁按字节截断，保留完整 UTF-8 和末尾换行', async t => {
    const repo = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-patch-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    git('init', '-q');
    const file = '大文件 [id].ts';
    await writeFile(path.join(repo, file), '基准\n');
    git('add', '.');
    const base = git('write-tree').trim();
    await writeFile(path.join(repo, file), '界面功能\n'.repeat(7000) + '末尾  \n');
    const all = await getBranchDiff(repo, base, '__working__');
    const one = await getBranchDiff(repo, base, '__working__', file);
    const expected = git('--literal-pathspecs', 'diff', '--no-color', base, '--', file);
    assert.equal(all.truncated, true);
    assert.ok(Buffer.byteLength(all.patch) <= 60 * 1024 && !all.patch.includes('\uFFFD'));
    assert.ok(Buffer.byteLength(one.patch) > 60 * 1024);
    assert.equal(one.truncated, false);
    assert.equal(one.patch, expected);
    await writeFile(path.join(repo, file), '改'.repeat(180000) + '\n');
    const huge = await getBranchDiff(repo, base, '__working__', file);
    assert.equal(huge.truncated, true);
    assert.ok(Buffer.byteLength(huge.patch) <= 512 * 1024 && !huge.patch.includes('\uFFFD'));
});

test('未跟踪文件参与正反向差异并显示实际 hunk，忽略文件与工作区自比较保持为空', async t => {
    const repo = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-untracked-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    await writeFile(path.join(repo, '.gitignore'), '*.ignored\n');
    git('add', '.');
    const base = git('write-tree');
    await mkdir(path.join(repo, 'server'));
    const file = 'server/新 接口.ts';
    await writeFile(path.join(repo, file), 'export const version = 1;');
    await writeFile(path.join(repo, 'secret.ignored'), '忽略');
    const forward = await getBranchDiff(repo, base, '__working__', file);
    assert.deepEqual(forward.files, [{ path: file, status: 'A', isFrontend: false, category: 'backend', additions: 1, deletions: 0 }]);
    assert.equal(forward.truncated, false);
    assert.match(forward.patch, /@@ -0,0 \+1 @@\n\+export const version/);
    assert.match((await getBranchDiff(repo, base, '__working__')).patch, /\+export const version/);
    const reverse = await getBranchDiff(repo, '__working__', base, file);
    assert.equal(reverse.files.length, 1);
    assert.equal(reverse.files[0].deletions, 1);
    assert.match(reverse.patch, /-export const version/);
    const same = await getBranchDiff(repo, '__working__', '__working__');
    assert.deepEqual([same.files, same.patch, same.truncated], [[], '', false]);
});
