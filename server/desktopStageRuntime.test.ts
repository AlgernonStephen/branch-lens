import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('BL-QA-29 桌面 runtime 排除已安装的可选 peer 并递归复制必需依赖', async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'bl-runtime-stage-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const relative = 'packages/desktop/scripts/stage-runtime.mjs';
    const script = path.join(root, relative);
    await mkdir(path.dirname(script), { recursive: true });
    await copyFile(new URL('../' + relative, import.meta.url), script);
    async function pkg(folder: string, name: string, fields = {}) {
        const directory = path.join(root, folder);
        await mkdir(directory, { recursive: true });
        await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name, ...fields }));
        await writeFile(path.join(directory, 'index.js'), 'module.exports = ' + JSON.stringify(name));
    }
    await pkg('.', 'branch-lens', {
        dependencies: { hono: '*' },
        peerDependencies: { typescript: '*', 'runtime-peer': '*', 'absent-optional': '*' },
        peerDependenciesMeta: { typescript: { optional: true }, 'absent-optional': { optional: true } }
    });
    await pkg('node_modules/hono', 'hono', { dependencies: { 'runtime-child': '*' } });
    await pkg('node_modules/hono/node_modules/runtime-child', 'runtime-child');
    await pkg('node_modules/runtime-peer', 'runtime-peer');
    await pkg('node_modules/typescript', 'typescript');
    execFileSync(process.execPath, [script]);
    const modules = path.join(root, 'packages/desktop/dist/runtime/node_modules');
    await assert.rejects(access(path.join(modules, 'typescript')), { code: 'ENOENT' });
    for (const folder of ['hono', 'runtime-peer', 'hono/node_modules/runtime-child']) {
        const name = path.basename(folder);
        assert.equal(JSON.parse(await readFile(path.join(modules, folder, 'package.json'), 'utf8')).name, name);
        assert.equal(await readFile(path.join(modules, folder, 'index.js'), 'utf8'), `module.exports = "${name}"`);
    }
    await rm(path.join(root, 'node_modules/runtime-peer'), { recursive: true });
    const missing = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    assert.ifError(missing.error);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /找不到 branch-lens 的运行依赖 runtime-peer/);
});
