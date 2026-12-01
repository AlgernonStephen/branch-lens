import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const builderRequire = createRequire(require.resolve('electron-builder'));
const { load } = createRequire(builderRequire.resolve('app-builder-lib/package.json'))('js-yaml');
const repo = path.resolve(import.meta.dirname, '../../..');

test('打包配置显式映射运行依赖目录及 ESM 清单', async () => {
    const config = load(await readFile(new URL('../electron-builder.yml', import.meta.url), 'utf8'));
    const resources = config.extraResources;
    assert.ok(resources.some(entry => entry.from === '../../dist/cpuWorker.js' && entry.to === 'cpuWorker.js'));
    const worker = await stat(path.join(repo, 'dist/cpuWorker.js')).catch(error => {
        if (error.code !== 'ENOENT') throw error;
    });
    if (worker) assert.ok(worker.isFile() && worker.size > 0);
    assert.ok(resources.some(entry => entry.from === 'dist/runtime/node_modules' && entry.to === 'node_modules' && !entry.filter));
    assert.ok(resources.some(entry => entry.from === 'dist/runtime/package.json' && entry.to === 'package.json'));
    assert.ok(!resources.some(entry => entry.from === 'dist/runtime' &&
        [].concat(entry.filter ?? []).some(pattern => pattern.includes('node_modules/'))));
});

test('stage-runtime 产物在独立目录可加载全部直接运行依赖及其传递依赖', async t => {
    const fixture = await mkdtemp(path.join(tmpdir(), 'bl-codex-test-stage-'));
    t.after(() => rm(fixture, { recursive: true, force: true }));
    const scripts = path.join(fixture, 'workspace', 'packages', 'desktop', 'scripts');
    await mkdir(scripts, { recursive: true });
    const workspace = path.join(fixture, 'workspace');
    const manifest = path.join(repo, 'package.json');
    await copyFile(manifest, path.join(workspace, 'package.json'));
    await symlink(path.join(repo, 'node_modules'), path.join(workspace, 'node_modules'), 'junction');
    const script = path.join(scripts, 'stage-runtime.mjs');
    await copyFile(new URL('../scripts/stage-runtime.mjs', import.meta.url), script);
    await mkdir(path.join(workspace, 'dist'));
    const workerSource = 'export {};\n';
    await writeFile(path.join(workspace, 'dist/cpuWorker.js'), workerSource);
    execFileSync(process.execPath, [script]);

    const staged = path.resolve(scripts, '../dist/runtime');
    const resources = path.join(fixture, 'Resources');
    // 把待验证产物移出工作区，避免 Node 解析到构建者的依赖。
    await rename(staged, resources);
    assert.equal(JSON.parse(await readFile(path.join(resources, 'package.json'), 'utf8')).type, 'module');
    assert.equal(await readFile(path.join(resources, 'cpuWorker.js'), 'utf8'), workerSource);
    const { dependencies } = JSON.parse(await readFile(manifest, 'utf8'));
    const names = Object.keys(dependencies);
    assert.ok(names.includes('playwright-core'));
    for (const name of names) {
        assert.equal(JSON.parse(await readFile(path.join(resources, 'node_modules', name, 'package.json'), 'utf8')).name, name);
    }
    const entrypoints = names.flatMap(name => name === '@modelcontextprotocol/sdk'
        ? [`${name}/server/mcp.js`, `${name}/server/stdio.js`] : [name]);
    execFileSync(process.execPath, ['--input-type=module', '-e',
        `await Promise.all(${JSON.stringify(entrypoints)}.map(name => import(name)))`], { cwd: resources });
});
