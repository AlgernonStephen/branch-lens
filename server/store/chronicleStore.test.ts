import assert from 'node:assert/strict';
import { readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { repoHash } from '../git/tree.js';
import { reportFixture } from '../test/reportFixture.js';
import { chronicleCacheFile, chronicleToolSchema, deleteStoredAgentChronicle, getStoredAgentChronicle,
    resolveAgentChronicle, saveAgentChronicle } from './chronicleStore.js';

test('项目历程校验、Frontmatter 与 Markdown 阶段解析、私有权限和增删', async t => {
    const f = await reportFixture(t);
    assert.equal(chronicleToolSchema.safeParse({ phases: [{ title: '首版' }] }).success, true);
    assert.equal(chronicleToolSchema.safeParse({ markdown: '# 首版' }).success, true);
    for (const input of [{}, { overview: ' ', markdown: ' ', phases: [], entries: [] }]) {
        const result = chronicleToolSchema.safeParse(input);
        assert.equal(result.error?.issues[0].message, '请提供非空的历程 Markdown、概述、阶段或条目');
    }
    assert.equal(chronicleToolSchema.safeParse({ entries: [{}] }).success, false);

    const file = path.join(f.home, 'chronicles', repoHash(f.repo), 'agent-chronicle.json');
    const cache = chronicleCacheFile(f.repo);
    assert.equal(await getStoredAgentChronicle(f.repo), null);
    const markdown = `---\r\nagentName: "开发组"\r\nheadSha: ${f.base.slice(0, 7)}\r\n---\r\n# 项目\r\n\r\n## 概述\r\n完成首版。\r\n\r\n## 第一阶段\r\n实现基础功能。\r\n\r\n- **main**：交付入口\r\n* 验证启动\r\n\`\`\`md\r\n## 示例\r\n- 不属于历程\r\n\`\`\`\r\n`;
    const stored = await saveAgentChronicle(path.join(f.repo, 'src'), { source: 'cli', markdown });
    assert.equal(stored.agentName, '开发组');
    assert.equal(stored.overview, '完成首版。');
    assert.deepEqual(stored.phases, [{ id: 'markdown-1', title: '第一阶段', summary: '实现基础功能。', order: 1 }]);
    assert.deepEqual(stored.entries?.map(entry => [entry.title, entry.summary]), [['main', '交付入口'], ['验证启动', '验证启动']]);
    assert.equal(stored.markdown, markdown);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), await getStoredAgentChronicle(f.repo));
    assert.equal((await resolveAgentChronicle(f.repo))?.stale, false);
    assert.equal(await f.run('status', '--porcelain'), '');

    await writeFile(cache, '{}');
    const replacement = await saveAgentChronicle(f.repo, { source: 'http', overview: '结构化概述' });
    assert.notEqual(replacement.id, stored.id);
    assert.equal(replacement.headSha, f.base);
    await assert.rejects(stat(cache), { code: 'ENOENT' });
    await writeFile(cache, '{}');
    assert.equal(await deleteStoredAgentChronicle(f.repo), true);
    assert.equal(await deleteStoredAgentChronicle(f.repo), false);
    await assert.rejects(stat(cache), { code: 'ENOENT' });
    assert.equal(await resolveAgentChronicle(f.repo), null);
});

test('发现仓库 JSON/Markdown，按鲜度和创建时间择优并拦截符号链接逃逸', async t => {
    const f = await reportFixture(t);
    const markdownPath = path.join(f.repo, '.branch-lens/chronicle.md');
    const jsonPath = path.join(f.repo, '.branch-lens/chronicle.json');
    await f.write('.branch-lens/chronicle.md', '# 历程\n\n## 概述\n从 Markdown 读取。\n\n## 阶段\n- 初始版本');
    const documentSha = await f.commit('添加项目历程');
    const doc = await resolveAgentChronicle(f.repo);
    assert.deepEqual([doc?.chronicle.source, doc?.chronicle.headSha, doc?.stale], ['repo-file', documentSha, false]);

    await f.write('README.md', '更新');
    const current = await f.commit('更新说明');
    assert.deepEqual([(await resolveAgentChronicle(f.repo))?.stale, (await resolveAgentChronicle(f.repo))?.currentHeadSha], [true, current]);
    await saveAgentChronicle(f.repo, { source: 'mcp', overview: '私有新鲜资料' });
    assert.equal((await resolveAgentChronicle(f.repo))?.chronicle.overview, '私有新鲜资料');

    const json = JSON.stringify({ headSha: current, createdAt: '2099-01-01T00:00:00Z', overview: '从 JSON 读取。' });
    await f.write('.branch-lens/chronicle.json', json);
    const status = await f.run('status', '--porcelain');
    assert.equal((await resolveAgentChronicle(f.repo))?.chronicle.overview, '从 JSON 读取。');
    assert.equal(await readFile(jsonPath, 'utf8'), json);
    assert.equal(await f.run('status', '--porcelain'), status);

    await deleteStoredAgentChronicle(f.repo);
    await rm(jsonPath);
    await rm(markdownPath);
    const outside = path.join(f.dir, 'private.md');
    await writeFile(outside, '这是仓库外的文件。');
    await symlink(outside, markdownPath);
    await symlink(outside, jsonPath);
    assert.equal(await resolveAgentChronicle(f.repo), null);
    await rm(markdownPath);
    await f.write('docs/chronicle.md', '## 概述\n仓库内的历程。');
    await symlink('../docs/chronicle.md', markdownPath);
    assert.equal((await resolveAgentChronicle(f.repo))?.chronicle.overview, '仓库内的历程。');
});
