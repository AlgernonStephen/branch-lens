import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import nodeFs, { promises as fs } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtemp, mkdir, readFile, symlink, unlink, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { inspectRepo, getBranchChangedFiles, getBranchDiff, getFilePatch, GitRefNotFoundError, resolveRefToSha } from './tree.js';
import { classifyFile, isFrontendFile, isVisualFrontendFile, summarizeFileChanges } from './fileClassifier.js';
import { createApp } from '../app.js';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import type { CompareTargetsResponse, DiffExplanationResult, FileCategory } from '../types.js';

test('单次加载内存提交图，28 个分支的拓扑字段保持精确', async t => {
    const f = await reportFixture(t);
    for (let i = 0; i < 20; i++) await f.run('branch', `merged-${i}`);
    const stack: string[] = [];
    for (let i = 1; i <= 7; i++) {
        await f.run('switch', '-qc', `stack-${i}`);
        await f.write('src/index.ts', `export const count = ${i + 1};\n`);
        stack.push(await f.commit(`堆叠变更 ${i}`));
    }
    const trace = path.join(f.dir, 'git-trace.jsonl');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    const tree = await inspectRepo(f.repo);
    const committed = tree.branches.filter(node => !node.isWorkingTree);
    assert.equal(committed.length, 28);
    for (const node of committed) {
        const depth = node.ref.startsWith('stack-') ? Number(node.ref.slice(6)) : 0;
        const parentSha = depth > 1 ? stack[depth - 2] : f.base;
        assert.equal(node.ahead, depth, node.ref);
        assert.equal(node.parentBranch, node.isBase ? null : depth > 1 ? `stack-${depth - 1}` : 'main', node.ref);
        assert.equal(node.mergeBaseSha, parentSha, node.ref);
        assert.equal(node.mergeBaseShortSha, parentSha.slice(0, 7), node.ref);
        assert.equal(node.aheadOfParent, depth ? 1 : 0, node.ref);
    }
    assert.deepEqual(committed.map(node => node.lane), committed.map((_, i) => i));
    assert.deepEqual(committed.map(node => node.colorIndex), committed.map((_, i) => i % 8));
    const starts = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
        .filter(event => event.event === 'start').map(event => event.argv as string[]);
    assert.equal(starts.filter(args => args.some(arg => arg.startsWith('--merged='))).length, 0);
    assert.equal(starts.filter(args => args.includes('rev-list') && args.includes('--count')).length, 0);
    assert.equal(starts.filter(args => args.includes('rev-list') && args.includes('--parents') && args.includes('--branches')).length, 1);

    // 只剩同 SHA 别名和已合并节点时，ahead > 1 也没有潜在父分支。
    await f.run('branch', 'same-tip');
    await f.run('branch', '-D', ...stack.slice(0, -1).map((_, i) => `stack-${i + 1}`));
    await writeFile(trace, '');
    assert.equal((await inspectRepo(f.repo)).branches.find(node => node.ref === 'stack-7')?.parentBranch, 'main');
    assert.doesNotMatch(await readFile(trace, 'utf8'), /--merged=/);
});

test('文件清单热读跳过 numstat，按文件读取补丁并在分支移动后更新', async t => {
    const f = await reportFixture(t);
    await f.run('switch', '-qc', 'next');
    await f.write('src/index.ts', 'export const count = 2;\n');
    await f.write('readme.md', '说明\n');
    await f.commit('两处改动');
    const trace = path.join(f.dir, 'git-trace.jsonl');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    const first = await getBranchChangedFiles(f.repo, 'main', 'next');
    assert.equal(first.length, 2);
    const coldTrace = await readFile(trace, 'utf8');
    assert.match(coldTrace, /--numstat/);
    assert.doesNotMatch(coldTrace, /--no-textconv/);
    await writeFile(trace, '');
    const selected = await getBranchDiff(f.repo, 'main', 'next', 'src/index.ts');
    assert.deepEqual(selected.files, first);
    assert.match(selected.patch, /\+export const count = 2/);
    assert.doesNotMatch(selected.patch, /readme\.md/);
    assert.doesNotMatch(await readFile(trace, 'utf8'), /--numstat/);
    await f.write('src/new.ts', 'export {};\n');
    await f.commit('推进引用');
    assert.equal((await getBranchChangedFiles(f.repo, 'main', 'next')).length, 3);
    await assert.rejects(getBranchChangedFiles(f.repo, 'main', 'missing'), GitRefNotFoundError);
});

test('工作区复用文件摘要，等长覆写即时失效且超大未跟踪文件跳过行扫描', async t => {
    const f = await reportFixture(t);
    const file = path.join(f.repo, 'note.txt'), large = path.join(f.repo, 'large.txt');
    await writeFile(file, 'a\n');
    const stream = t.mock.method(nodeFs, 'createReadStream');
    syncBuiltinESMExports();
    t.after(() => { stream.mock.restore(); syncBuiltinESMExports(); });
    const first = await resolveRefToSha(f.repo, '__working__');
    assert.equal(await resolveRefToSha(f.repo, '__working__'), first);
    assert.equal(stream.mock.calls.filter(call => call.arguments[0] === file).length, 1);
    await writeFile(file, 'b\n');
    await fs.utimes(file, new Date(), new Date(Date.now() + 2000));
    assert.notEqual(await resolveRefToSha(f.repo, '__working__'), first);
    assert.equal(stream.mock.calls.filter(call => call.arguments[0] === file).length, 2);
    await writeFile(large, 'x\n'.repeat(1024 * 1024 + 1));
    await resolveRefToSha(f.repo, '__working__');
    const changes = await getBranchChangedFiles(f.repo, f.base, '__working__');
    assert.deepEqual(changes.map(change => [change.path, change.additions]), [['large.txt', 0], ['note.txt', 1]]);
    assert.equal(stream.mock.calls.filter(call => call.arguments[0] === large).length, 1);
});

test('BL-QA-07 孤儿分支按两棵提交树对比，三个 HTTP 入口支持并拒绝失效引用', async t => {
    const f = await reportFixture(t);
    await f.run('checkout', '--orphan', 'gh-pages');
    const unborn = await inspectRepo(f.repo);
    assert.equal(unborn.currentBranch, 'gh-pages');
    assert.equal(unborn.branches[0].ref, '__working__');
    await f.run('rm', '-rf', '.');
    await f.write('index.html', '<h1>独立站点</h1>\n');
    const orphan = await f.commit('独立站点首个版本');
    await f.run('checkout', 'main');
    const diff = await getBranchDiff(f.repo, 'main', 'gh-pages');
    assert.deepEqual(diff.files.map(({ path, status }) => [path, status]), [['index.html', 'A'], ['src/index.ts', 'D']]);
    assert.match(diff.patch, /\+<h1>独立站点/);
    assert.deepEqual(await getFilePatch(f.repo, 'main', 'gh-pages', 'index.html'), {
        patch: (await getBranchDiff(f.repo, 'main', 'gh-pages', 'index.html')).patch, truncated: false
    });
    assert.equal((await getBranchDiff(f.repo, f.base, orphan)).patch, diff.patch);
    for (const [base, target] of [['main', 'missing'], ['missing', 'gh-pages'], ['__working__', 'missing']]) {
        await assert.rejects(getBranchDiff(f.repo, base, target), error => {
            assert.ok(error instanceof Error);
            assert.match(error.message, /找不到对比目标分支或提交/);
            assert.doesNotMatch(error.message, /Command failed:/);
            return true;
        });
    }
    const { app, store, taskRunner, closeChronicleEnrichment } = createApp({ serverPort: 14950 });
    t.after(closeChronicleEnrichment);
    await taskRunner.ensureRecovered();
    await store.select(f.repo);
    await store.update({ ai: { provider: 'none' } });
    const compare = (route: string, target: string) => route === 'diff-explain'
        ? app.request('/api/repo/' + route, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ baseRef: 'main', targetRef: target }) })
        : app.request(`/api/repo/${route}?base=main&target=${target}`);
    const targets = await compare('compare-targets', 'gh-pages');
    assert.equal(targets.status, 200);
    assert.equal((await targets.json() as CompareTargetsResponse).changeSummary?.totalFiles, 2);
    const raw = await compare('diff', 'gh-pages');
    assert.equal(raw.status, 200);
    assert.deepEqual(await raw.json(), JSON.parse(JSON.stringify(diff)));
    const explanation = await compare('diff-explain', 'gh-pages');
    assert.equal(explanation.status, 200);
    assert.equal((await explanation.json() as DiffExplanationResult).targetSha, orphan);
    for (const route of ['diff', 'compare-targets', 'diff-explain']) {
        const response = await compare(route, 'missing');
        assert.equal(response.status, 400, route);
        const { error } = await response.json() as { error: string };
        assert.match(error, /找不到|引用不存在/, route);
        assert.doesNotMatch(error, /Command failed:/);
    }
});

test('BL-QA-08 游离工作区显示实际 HEAD，只有同 SHA 的分支可作父节点', async t => {
    const f = await reportFixture(t);
    await f.run('branch', 'aaa-first');
    await f.run('switch', '-qc', 'zzz-feature');
    await f.write('src/feature.ts', 'export const feature = 1;\n');
    const historical = await f.commit('历史功能提交');
    await f.write('src/feature.ts', 'export const feature = 2;\n');
    const feature = await f.commit('分支末端');
    for (const [sha, expectedParent] of [[feature, 'zzz-feature'], [historical, null], [f.base, 'main']] as const) {
        await f.run('checkout', '--detach', sha);
        const tree = await inspectRepo(f.repo);
        const working = tree.branches.find(node => node.isWorkingTree)!;
        assert.equal(tree.currentBranch, '');
        assert.equal(working.sha, sha);
        const actual = (await f.run('log', '-1', '--format=%h%x00%s%x00%an%x00%cI', 'HEAD')).split('\0');
        assert.deepEqual([working.shortSha, working.subject, working.author, working.date], actual);
        assert.equal(working.parentBranch, expectedParent);
    }
});

test('BL-QA-17 坏清单与已删除的基准分支不会影响仓库树', async t => {
    const f = await reportFixture(t);
    await f.run('branch', 'alternate');
    await f.write('package.json', '{"devDependencies":{"vite":"*"}}');
    assert.deepEqual([(await inspectRepo(f.repo, 'alternate')).baseBranch, (await inspectRepo(f.repo)).framework], ['alternate', 'vite']);
    await f.run('branch', '-D', 'alternate');
    for (const raw of ['{ broken json', 'null', '[]']) {
        await f.write('package.json', raw);
        const tree = await inspectRepo(f.repo, 'alternate');
        assert.deepEqual([tree.baseBranch, tree.framework], ['main', 'unknown']);
    }
    await f.run('branch', '-m', 'master');
    await f.run('switch', '-qc', 'work');
    assert.equal((await inspectRepo(f.repo, 'alternate')).baseBranch, 'master');
    await f.run('branch', '-D', 'master');
    assert.equal((await inspectRepo(f.repo, 'alternate')).baseBranch, 'work');
});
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
    assert.equal(reverse.files[0].status, 'A');
    assert.equal(reverse.files[0].additions, 0);
    assert.equal(reverse.files[0].deletions, 1);
    assert.match(reverse.patch, /-export const version/);
    const same = await getBranchDiff(repo, '__working__', '__working__');
    assert.deepEqual([same.files, same.patch, same.truncated], [[], '', false]);
});

async function initUntrackedRepo(t: TestContext) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-untracked-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const repo = path.join(root, 'repo');
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    git('init', '-q');
    return { root, repo, git, base: git('write-tree').trim() };
}

test('未跟踪目录软链在正反向仅显示 120000 补丁和链接目标', async t => {
    const { root, repo, base } = await initUntrackedRepo(t);
    const target = path.join(root, 'external-dir');
    const file = 'tmp/presentations/student-adaptation/node_modules';
    await mkdir(target);
    await mkdir(path.dirname(path.join(repo, file)), { recursive: true });
    await symlink(target, path.join(repo, file), 'dir');
    const header = `diff --git a/${file} b/${file}\n`;
    const noNewline = '\\ No newline at end of file\n';
    for (const { from, to, additions, deletions, body } of [
        { from: base, to: '__working__', additions: 1, deletions: 0,
            body: `new file mode 120000\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+${target}\n` },
        { from: '__working__', to: base, additions: 0, deletions: 1,
            body: `deleted file mode 120000\n--- a/${file}\n+++ /dev/null\n@@ -1 +0,0 @@\n-${target}\n` }
    ]) {
        const expected = { patch: header + body + noNewline, truncated: false };
        const all = await getBranchDiff(repo, from, to);
        assert.deepEqual(all.files, [{ path: file, status: 'A', additions, deletions, category: 'other', isFrontend: false }]);
        assert.equal(all.patch, expected.patch);
        assert.equal(all.truncated, expected.truncated);
        assert.deepEqual(await getFilePatch(repo, from, to, file), expected);
    }
});

test('悬空软链有统计和补丁，单文件和全量补丁均只保留完整 UTF-8 字符', async t => {
    const { repo, git } = await initUntrackedRepo(t);
    const file = '悬空 链接';
    const target = '不存在的目标';
    const tracked = 'tracked.txt';
    await writeFile(path.join(repo, tracked), '');
    git('add', '--', tracked);
    const base = git('write-tree').trim();
    await symlink(target, path.join(repo, file));
    const diff = await getBranchDiff(repo, base, '__working__', file);
    assert.deepEqual(diff.files, [{ path: file, status: 'A', additions: 1, deletions: 0, category: 'other', isFrontend: false }]);
    assert.equal(diff.truncated, false);
    assert.ok(diff.patch.includes(`@@ -0,0 +1 @@\n+${target}\n`));
    const prefix = diff.patch.slice(0, diff.patch.indexOf(target));
    const remaining = Buffer.byteLength(prefix) + 1;
    assert.deepEqual(await getFilePatch(repo, base, '__working__', file, remaining), { patch: prefix, truncated: true });

    await writeFile(path.join(repo, tracked), 'x\n');
    const initial = await getFilePatch(repo, base, '__working__', tracked);
    const fillerLength = 60 * 1024 - remaining - Buffer.byteLength(initial.patch) + 1;
    await writeFile(path.join(repo, tracked), 'x'.repeat(fillerLength) + '\n');
    const trackedPatch = await getFilePatch(repo, base, '__working__', tracked);
    const all = await getBranchDiff(repo, base, '__working__');
    assert.equal(all.truncated, true);
    assert.equal(all.patch, trackedPatch.patch + prefix);
    assert.equal(Buffer.byteLength(all.patch), 60 * 1024 - 1);
});

test('未跟踪软链指向仓库外文件时，补丁只展示链接目标', async t => {
    const { root, repo, base } = await initUntrackedRepo(t);
    const target = path.join(root, 'external.txt');
    const secret = 'SUPER_SECRET_OUTSIDE_REPO_CONTENT';
    const file = 'file-link';
    await writeFile(target, secret);
    await symlink(target, path.join(repo, file));
    for (const [from, to, sign] of [[base, '__working__', '+'], ['__working__', base, '-']]) {
        const all = await getBranchDiff(repo, from, to);
        const one = await getFilePatch(repo, from, to, file);
        assert.equal(all.patch, one.patch);
        assert.equal(one.truncated, false);
        assert.match(one.patch, /file mode 120000/);
        assert.ok(one.patch.includes(`\n${sign}${target}\n`));
        assert.ok(!one.patch.includes(secret));
    }
});

test('零字节未跟踪文件在正反向均保留 A 和 0/0 行数', async t => {
    const { repo, base } = await initUntrackedRepo(t);
    const file = 'empty.txt';
    await writeFile(path.join(repo, file), '');
    for (const [from, to] of [[base, '__working__'], ['__working__', base]]) {
        const { files, patch, truncated } = await getBranchDiff(repo, from, to);
        assert.deepEqual(files, [{ path: file, status: 'A', additions: 0, deletions: 0, category: 'config', isFrontend: false }]);
        assert.equal(truncated, false);
        assert.deepEqual(await getFilePatch(repo, from, to, file), { patch, truncated });
    }
});

test('普通未跟踪文件的行数与 Git numstat 一致，覆盖 8000 字节边界和跨块换行', async t => {
    const { repo, base } = await initUntrackedRepo(t);
    const entries = [
        { file: 'no-final-newline.txt', contents: '第一行\n\n最后一行', lines: 3 },
        { file: 'final-newline.txt', contents: 'a\nb\n', lines: 2 },
        { file: 'binary.dat', contents: 'a\n\0b\n', lines: 0 },
        { file: 'nul-inside-probe.dat', contents: 'a'.repeat(7999) + '\0\n', lines: 0 },
        { file: 'nul-outside-probe.txt', contents: 'a'.repeat(8000) + '\0\nb', lines: 2 },
        { file: 'multiple-chunks.txt', contents: 'a'.repeat(65535) + '\n\n尾', lines: 3 }
    ];
    await Promise.all(entries.map(({ file, contents }) => writeFile(path.join(repo, file), contents)));
    for (const reverse of [false, true]) {
        const diff = await getBranchDiff(repo, reverse ? '__working__' : base, reverse ? base : '__working__', entries[0].file);
        assert.equal(diff.files.length, entries.length);
        for (const { file, lines } of entries) {
            const git = spawnSync('git', ['-C', repo, 'diff', '--numstat', '--no-index', ...(reverse ? ['-R'] : []), '--', '/dev/null', file], { encoding: 'utf8' });
            assert.equal(git.status, 1, git.stderr);
            const expected = reverse ? [0, lines] : [lines, 0];
            assert.deepEqual(git.stdout.split('\t', 2).map(value => Number(value) || 0), expected, file);
            const stat = diff.files.find(entry => entry.path === file)!;
            assert.deepEqual([stat.status, stat.additions, stat.deletions], ['A', ...expected], file);
        }
    }
});

test('统计 1009 个普通未跟踪文件时，Git 只生成选中文件的 no-index 补丁', async t => {
    const { root, repo, base } = await initUntrackedRepo(t);
    const names = Array.from({ length: 1009 }, (_, i) => `untracked-${i}.txt`);
    for (let i = 0; i < names.length; i += 32) {
        await Promise.all(names.slice(i, i + 32).map(file => writeFile(path.join(repo, file), 'a\nb')));
    }
    const trace = path.join(root, 'git-trace.json');
    const previousTrace = process.env.GIT_TRACE2_EVENT;
    process.env.GIT_TRACE2_EVENT = trace;
    try {
        const diff = await getBranchDiff(repo, base, '__working__', names[0]);
        assert.equal(diff.files.length, names.length);
        assert.ok(diff.files.every(file => file.status === 'A' && file.additions === 2 && file.deletions === 0));
        assert.match(diff.patch, /\+a\n\+b/);
    }
    finally {
        if (previousTrace === undefined) delete process.env.GIT_TRACE2_EVENT;
        else process.env.GIT_TRACE2_EVENT = previousTrace;
    }
    const invocations = (await readFile(trace, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
        .filter(event => event.event === 'start' && event.argv.includes('--no-index'));
    assert.equal(invocations.length, 1);
    assert.ok(!invocations[0].argv.includes('--numstat'));
});

test('Git 枚举后消失或变成目录的未跟踪文件会被过滤并返回空补丁', async t => {
    const { repo, base } = await initUntrackedRepo(t);
    const missing = 'missing.txt';
    const directory = 'directory.txt';
    const missingPath = path.join(repo, missing);
    const directoryPath = path.join(repo, directory);
    await writeFile(missingPath, 'a\n');
    await writeFile(directoryPath, 'b\n');
    const lstat = fs.lstat;
    t.mock.method(fs, 'lstat', async (file: string) => {
        if (file === missingPath) await unlink(file);
        if (file === directoryPath) {
            await unlink(file);
            await mkdir(file);
        }
        return lstat(file);
    });
    const diff = await getBranchDiff(repo, base, '__working__');
    assert.deepEqual([diff.files, diff.patch, diff.truncated], [[], '', false]);
    await rm(directoryPath, { recursive: true });
    await writeFile(directoryPath, 'b\n');
    assert.deepEqual(await getFilePatch(repo, base, '__working__', directory), { patch: '', truncated: false });
});

test('未跟踪文件通过 lstat 后被删除，单文件补丁安全返回空结果', async t => {
    const { repo, base } = await initUntrackedRepo(t);
    const file = 'deleted-after-lstat.txt';
    const fullPath = path.join(repo, file);
    const lstat = fs.lstat;
    t.mock.method(fs, 'lstat', async (file: string) => {
        const stat = await lstat(file);
        if (file === fullPath) await unlink(file);
        return stat;
    });
    for (const limit of [undefined, 8]) {
        await writeFile(fullPath, 'a\n');
        assert.deepEqual(await getFilePatch(repo, base, '__working__', file, limit), { patch: '', truncated: false });
    }
});
