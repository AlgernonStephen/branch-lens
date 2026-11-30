import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { resolvePackageManagerSpawn } from './deps.js';
import { previewCommand } from './previewProcess.js';

test('预览命令按平台选择 Vite 可执行文件和包管理器包装', async t => {
    const cwd = await fs.mkdtemp(path.join(tmpdir(), 'branch-lens preview-'));
    t.after(() => fs.rm(cwd, { recursive: true, force: true }));
    const port = ['--port', '4444', '--host', '127.0.0.1'];
    const vite = [...port, '--strictPort'];
    const spec = async (platform: NodeJS.Platform, override?: string) =>
        (await previewCommand(cwd, override, platform))(4444);
    const windows = (command: string, args: string[]) =>
        ({ command: 'cmd.exe', args: ['/d', '/c', command, ...args], shell: false });

    const guidance = /当前仓库.*「代码差异」.*「设置 → 项目启动参数」.*devCommand/;
    for (const manifest of [undefined, '{}', '{"scripts":{"dev":" "}}', '{ broken json', 'null']) {
        if (manifest !== undefined) await fs.writeFile(path.join(cwd, 'package.json'), manifest);
        await assert.rejects(spec('darwin'), error => {
            assert.ok(error instanceof Error);
            assert.match(error.message, guidance);
            assert.doesNotMatch(error.message, /npm error enoent/i);
            return true;
        }, manifest);
        assert.deepEqual(await spec('win32', '启动 {port}'), { command: '启动 4444', args: [], shell: true });
    }
    await fs.writeFile(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.mjs' } }));
    assert.deepEqual(await spec('win32'), windows('npm', ['run', 'dev', '--', ...port]));
    assert.deepEqual(await spec('darwin'), { command: 'npm', args: ['run', 'dev', '--', ...port], shell: false });
    await fs.writeFile(path.join(cwd, 'package.json'), JSON.stringify({ devDependencies: { vite: '*' } }));
    assert.deepEqual(await spec('win32'), windows('npx', ['vite', ...vite]));
    assert.deepEqual(await spec('darwin'), { command: 'npx', args: ['vite', ...vite], shell: false });

    const bin = path.join(cwd, 'node_modules', '.bin');
    await fs.mkdir(bin, { recursive: true });
    await fs.writeFile(path.join(bin, 'vite'), '');
    assert.deepEqual(await spec('win32'), windows('npx', ['vite', ...vite]));
    await fs.writeFile(path.join(bin, 'vite.cmd'), '');
    assert.deepEqual(await spec('win32'), windows('node_modules\\.bin\\vite.cmd', vite));
    assert.deepEqual(await spec('darwin'), { command: path.join(bin, 'vite'), args: vite, shell: false });
    assert.deepEqual(await spec('win32', '启动 {port}'), { command: '启动 4444', args: [], shell: true });
});

test('Windows 通过 cmd.exe 启动 npm、pnpm、yarn，bun 与 POSIX 直接启动', () => {
    const args = ['install'];
    for (const manager of ['npm', 'pnpm', 'yarn', 'bun'] as const) {
        assert.deepEqual(resolvePackageManagerSpawn(manager, args, 'darwin'), { command: manager, args });
        assert.deepEqual(resolvePackageManagerSpawn(manager, args, 'win32'), manager === 'bun'
            ? { command: manager, args }
            : { command: 'cmd.exe', args: ['/d', '/c', manager, ...args] });
    }
});
