import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { writeUpdateMetadata } from '../scripts/artifacts.mjs';

const repo = path.resolve(import.meta.dirname, '../../..');
const desktop = path.resolve(import.meta.dirname, '..');
const macOS = { skip: process.platform !== 'darwin' && '需要 Apple Swift 6' };
const pkg = JSON.parse(await readFile(path.join(desktop, 'package.json'), 'utf8'));

async function temporary(t) {
    const dir = await mkdtemp(path.join(tmpdir(), 'branch-lens-desktop-test-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    return dir;
}

test('桌面工作区和锁文件无 Electron 依赖，旧入口已移除', async () => {
    for (const name of ['electron', 'electron-builder', 'electron-updater']) {
        assert.equal(pkg.dependencies?.[name], undefined);
        assert.equal(pkg.devDependencies?.[name], undefined);
        await assert.rejects(access(path.join(repo, 'node_modules', name)), { code: 'ENOENT' });
    }
    const lock = JSON.parse(await readFile(path.join(repo, 'package-lock.json'), 'utf8'));
    assert.ok(!Object.keys(lock.packages).some(name => /(?:^|\/)node_modules\/(?:electron(?:-builder|-updater)?(?:$|\/)|@electron\/)/.test(name)));
    for (const name of ['electron-builder.yml', 'tsup.config.ts', 'src/main.ts', 'src/preload.ts']) {
        await assert.rejects(access(path.join(desktop, name)), { code: 'ENOENT' });
    }
});

test('精简后的运行依赖能在独立目录加载，包含 Playwright', async t => {
    const root = await temporary(t);
    const workspace = path.join(root, 'workspace');
    const scripts = path.join(workspace, 'packages', 'desktop', 'scripts');
    await mkdir(scripts, { recursive: true });
    await copyFile(path.join(repo, 'package.json'), path.join(workspace, 'package.json'));
    await symlink(path.join(repo, 'node_modules'), path.join(workspace, 'node_modules'), 'junction');
    const script = path.join(scripts, 'stage-runtime.mjs');
    await copyFile(path.join(desktop, 'scripts', 'stage-runtime.mjs'), script);
    await mkdir(path.join(workspace, 'dist'));
    await writeFile(path.join(workspace, 'dist/cpuWorker.js'), 'export {};\n');
    assert.match(execFileSync(process.execPath, [script], { encoding: 'utf8' }), /运行依赖精简/);

    const resources = path.join(root, 'Resources');
    await rename(path.join(workspace, 'packages', 'desktop', 'dist', 'runtime'), resources);
    const modules = path.join(resources, 'node_modules');
    const dependencies = Object.keys(JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8')).dependencies);
    assert.ok(dependencies.includes('playwright-core'));
    for (const name of dependencies) {
        assert.equal(JSON.parse(await readFile(path.join(modules, name, 'package.json'), 'utf8')).name, name);
    }
    assert.equal(await readFile(path.join(resources, 'cpuWorker.js'), 'utf8'), 'export {};\n');
    const files = await readdir(modules, { recursive: true });
    assert.ok(!files.some(name => /\.(?:d\.[cm]?ts|map)$/.test(name)));
    assert.ok(files.some(name => /^playwright-core\/LICENSE(?:$|\.)/.test(name)));
    const entries = dependencies.flatMap(name => name === '@modelcontextprotocol/sdk'
        ? [`${name}/server/mcp.js`, `${name}/server/stdio.js`] : [name]);
    execFileSync(process.execPath, ['--input-type=module', '-e',
        `await Promise.all(${JSON.stringify(entries)}.map(name => import(name)))`], { cwd: resources });
});

test('Swift 6 编译 ARM64 轻壳，--print-info 解析宿主 Node', macOS, async t => {
    const home = await temporary(t);
    execFileSync(process.execPath, [path.join(desktop, 'scripts', 'package.mjs'), 'build'], { timeout: 90_000 });
    const shell = path.join(desktop, 'dist', 'BranchLens');
    assert.match(execFileSync('/usr/bin/file', ['-b', shell], { encoding: 'utf8' }), /Mach-O 64-bit executable arm64\b/);
    const raw = execFileSync(shell, ['--print-info'], {
        env: { ...process.env, BRANCH_LENS_HOME: home, BRANCH_LENS_NODE_BIN: process.execPath }, encoding: 'utf8'
    });
    const info = JSON.parse(raw);
    assert.deepEqual(Object.keys(info).sort(), ['browserPath', 'bundleId', 'nodePath', 'version']);
    assert.equal(info.version, pkg.version);
    assert.equal(info.bundleId, 'com.branchlens.desktop');
    assert.equal(info.nodePath, process.execPath);
    assert.ok(info.browserPath === null || path.isAbsolute(info.browserPath));
    assert.deepEqual(await readdir(home), []);
});

test('更新发布清单与校验文件绑定实际字节和版本', async t => {
    const dir = await temporary(t);
    const file = `BranchLens-${pkg.version}-arm64.dmg`;
    const dmg = path.join(dir, file);
    const bytes = Buffer.from('安装包字节');
    await writeFile(dmg, bytes);
    const now = '2026-01-01T12:00:00.000Z';
    const result = await writeUpdateMetadata(dmg, pkg.version, now);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'latest-mac.json'), 'utf8')), {
        version: pkg.version, tag: `v${pkg.version}`, publishedAt: now, notes: `枝镜 ${pkg.version}`,
        url: `https://github.com/AlgernonStephen/branch-lens/releases/download/v${pkg.version}/${file}`,
        sha256, size: bytes.length
    });
    assert.equal(result.sha256, sha256);
    assert.equal(await readFile(dmg + '.sha256', 'utf8'), sha256 + '  ' + file + '\n');
});
