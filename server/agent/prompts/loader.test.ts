import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { getPromptFilePath, loadPromptTemplate } from './loader.js';

test('BRANCH_LENS_PROMPTS_DIR 优先于内置和 Electron 提示词目录', async t => {
    const home = await fs.mkdtemp(path.join(tmpdir(), 'branch-lens-prompts-'));
    const resources = path.join(home, 'resources');
    const packaged = path.join(resources, 'prompts');
    await fs.mkdir(packaged, { recursive: true });
    await fs.writeFile(path.join(packaged, 'context.md'), '打包提示词');
    const previous = process.env.BRANCH_LENS_PROMPTS_DIR;
    const electronProcess = process as NodeJS.Process & { resourcesPath?: string };
    const previousResources = electronProcess.resourcesPath;
    t.after(async () => {
        if (previous === undefined) delete process.env.BRANCH_LENS_PROMPTS_DIR;
        else process.env.BRANCH_LENS_PROMPTS_DIR = previous;
        if (previousResources === undefined) Reflect.deleteProperty(process, 'resourcesPath');
        else electronProcess.resourcesPath = previousResources;
        await fs.rm(home, { recursive: true, force: true });
    });
    electronProcess.resourcesPath = resources;
    process.env.BRANCH_LENS_PROMPTS_DIR = home;
    await fs.writeFile(path.join(home, 'context.md'), '自定义提示词');

    assert.equal(await loadPromptTemplate('context.md'), '自定义提示词');
    assert.equal(await getPromptFilePath('plan.schema.json'), path.join(home, 'plan.schema.json'));
    delete process.env.BRANCH_LENS_PROMPTS_DIR;
    assert.equal(await loadPromptTemplate('context.md'), '打包提示词');
});
