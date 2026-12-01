import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { getPromptFilePath, loadPromptTemplate } from './loader.js';

test('BRANCH_LENS_PROMPTS_DIR 优先于内置提示词目录', async t => {
    const home = await fs.mkdtemp(path.join(tmpdir(), 'branch-lens-prompts-'));
    const previous = process.env.BRANCH_LENS_PROMPTS_DIR;
    t.after(async () => {
        if (previous === undefined) delete process.env.BRANCH_LENS_PROMPTS_DIR;
        else process.env.BRANCH_LENS_PROMPTS_DIR = previous;
        await fs.rm(home, { recursive: true, force: true });
    });
    process.env.BRANCH_LENS_PROMPTS_DIR = home;
    await fs.writeFile(path.join(home, 'context.md'), '自定义提示词');

    assert.equal(await loadPromptTemplate('context.md'), '自定义提示词');
    assert.equal(await getPromptFilePath('plan.schema.json'), path.join(home, 'plan.schema.json'));
    delete process.env.BRANCH_LENS_PROMPTS_DIR;
    assert.match(await getPromptFilePath('context.md'), /server[\\/]agent[\\/]prompts[\\/]context\.md$/);
});
