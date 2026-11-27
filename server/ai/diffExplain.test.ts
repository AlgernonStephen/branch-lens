import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ConfigStore } from '../store/configStore.js';
import { repoHash } from '../git/tree.js';
import type { AiConfigInput } from '../types.js';
import { explainBranchDiff } from './diffExplain.js';

async function fixture(t: TestContext) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-explain-'));
    const repo = path.join(root, 'repo'), home = path.join(root, 'home');
    const previous = process.env.BRANCH_LENS_HOME;
    const previousKey = process.env.OPENAI_API_KEY;
    process.env.BRANCH_LENS_HOME = home;
    delete process.env.OPENAI_API_KEY;
    t.after(async () => {
        if (previous === undefined) delete process.env.BRANCH_LENS_HOME;
        else process.env.BRANCH_LENS_HOME = previous;
        if (previousKey !== undefined) process.env.OPENAI_API_KEY = previousKey;
        await rm(root, { recursive: true, force: true });
    });
    const write = async (p: string, content: string) => {
        await mkdir(path.dirname(path.join(repo, p)), { recursive: true });
        await writeFile(path.join(repo, p), content);
    };
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    const api = 'server/users.ts', ui = 'web/src/App.tsx';
    await write(api, "export interface User {\n    name: string;\n    id: number;\n}\nexport function allUsers() { return []; }\nrouter.get('/users', allUsers);\n");
    await write(ui, "export const title = '用户';\n");
    git('init', '-q', '-b', 'main');
    git('add', '.');
    const sha = git('-c', 'user.name=测试', '-c', 'user.email=test@example.com', 'commit-tree', git('write-tree'), '-m', '基准');
    git('update-ref', 'refs/heads/main', sha);
    await write(api, "export interface User {\n    displayName: string;\n    id: string;\n}\nexport function allMembers() { return []; }\nrouter.get('/members', allMembers);\n");
    await write(ui, "export const title = '成员';\n");
    const store = new ConfigStore();
    const configure = async (ai: AiConfigInput) => store.save({ ...await store.read(), ai });
    await configure({ provider: 'openai', model: 'fixture' });
    const explain = (force = false) => explainBranchDiff(repo, 'main', '__working__', store, force);
    const cacheFile = (key: string) => path.join(home, 'diff-explain', repoHash(repo), key + '.json');
    return { repo, api, ui, store, configure, explain, write, cacheFile, sha };
}

test('无密钥时用实际路由和导出声明解读前后逻辑，校验磁盘命中、强制刷新及损坏缓存重算', async t => {
    const f = await fixture(t);
    const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('测试期间不应调用 AI'); });
    const first = await f.explain();
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(first.aiPowered, false);
    assert.equal(first.cached, false);
    assert.match(first.fallbackReason!, /未配置/);
    assert.match(first.overview, /2 个文件/);
    assert.match(first.contractChanges.join('\n'), /GET \/users/);
    assert.match(first.contractChanges.join('\n'), /GET \/members/);
    assert.match(first.contractChanges.join('\n'), /User\.name/);
    assert.match(first.contractChanges.join('\n'), /User\.displayName/);
    assert.match(first.contractChanges.join('\n'), /User\.id/);
    assert.match(first.risks.join('\n'), /allUsers/);
    assert.equal(first.baseSha, f.sha);
    const api = first.files.find(file => file.path === f.api)!;
    assert.equal(api.category, 'backend');
    assert.match(api.beforeLogic, /allUsers/);
    assert.match(api.afterLogic, /allMembers/);
    assert.match(api.impact, /GET \/members/);
    for (const file of first.files) {
        assert.ok([file.summary, file.beforeLogic, file.afterLogic, file.impact, ...file.reviewPoints].every(s => /\p{Script=Han}/u.test(s)));
        assert.ok(file.reviewPoints.length > 0);
    }

    const file = f.cacheFile(first.cacheKey);
    assert.match(first.cacheKey, /^[0-9a-f]{16}$/);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), first);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const alias = await explainBranchDiff(f.repo, 'HEAD', '__working__', new ConfigStore());
    assert.deepEqual(alias, { ...first, baseRef: 'HEAD', cached: true });
    const refreshed = await f.explain(true);
    assert.equal(refreshed.cached, false);
    assert.equal(refreshed.cacheKey, first.cacheKey);
    assert.notEqual(refreshed.createdAt, first.createdAt);
    await writeFile(file, JSON.stringify({ ...first, files: [{ path: f.api }] }));
    const repaired = await f.explain();
    assert.equal(repaired.cached, false);
    assert.deepEqual(repaired.files, first.files);
});

test('未暂存内容继续编辑、同大小同时间戳的未跟踪文件改变都会使旧讲解失效', async t => {
    const f = await fixture(t);
    const untracked = 'scripts/seed.ts';
    const stamp = new Date('2026-01-01T00:00:00Z');
    await f.write(untracked, 'export const seed = 1;\n');
    await utimes(path.join(f.repo, untracked), stamp, stamp);
    const first = await f.explain();
    await f.write(f.ui, "export const title = '同事';\n");
    const second = await f.explain();
    assert.notEqual(second.targetSha, first.targetSha);
    assert.equal(second.cached, false);
    assert.match(second.files.find(file => file.path === f.ui)!.afterLogic, /同事/);
    await f.write(untracked, 'export const seed = 2;\n');
    await utimes(path.join(f.repo, untracked), stamp, stamp);
    const third = await f.explain();
    assert.notEqual(third.cacheKey, second.cacheKey);
    assert.match(third.files.find(file => file.path === untracked)!.afterLogic, /seed = 2/);
    const reverse = await explainBranchDiff(f.repo, '__working__', 'main', f.store);
    assert.match(reverse.files.find(file => file.path === untracked)!.afterLogic, /移除/);
});

test('模拟 Anthropic 中文讲解，规范化字段、过滤多报文件、补齐遗漏并复用磁盘缓存', async t => {
    const f = await fixture(t);
    const noKey = await f.explain();
    await f.configure({ provider: 'anthropic', model: 'fixture', apiKey: 'fixture-only' });
    await f.write('README.md', '配置说明\n');
    for (let i = 0; i < 6; i++) await f.write(`server/module${i}.ts`, 'export const startsHere = 1;\n' + '// 说明\n'.repeat(800) + '// 片段末尾标记\n');
    const modelFile = { path: f.api, category: 'config', summary: ' 调整成员接口 ', beforeLogic: '原入口读取用户。',
        afterLogic: '新入口读取成员。', impact: '调用方需要使用新入口。', reviewPoints: [' 检查调用方 ', '', 1, '检查调用方'] };
    const content = JSON.stringify({
        overview: ' 更新成员接口和页面文案 ', contractChanges: [' 使用新的入口 ', null], risks: [false, ' 旧入口仍可能被引用 '],
        files: [modelFile, { ...modelFile, path: '不存在.ts' }, { path: f.ui, summary: '缺少其余讲解字段' }]
    });
    const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ content: [{ text: content }] }));
    const result = await f.explain();
    assert.equal(result.aiPowered, true);
    assert.equal(result.aiProvider, 'anthropic');
    assert.equal(result.aiModel, 'fixture');
    assert.equal(result.overview, '更新成员接口和页面文案');
    assert.equal(result.contractChanges[0], '使用新的入口');
    assert.match(result.contractChanges.join('\n'), /web\/src\/App\.tsx.*title/);
    assert.equal(result.risks[0], '旧入口仍可能被引用');
    assert.match(result.risks.join('\n'), /web\/src\/App\.tsx.*title/);
    assert.ok(!result.files.some(f => f.path === '不存在.ts'));
    assert.deepEqual(result.files.find(file => file.path === f.api), {
        ...modelFile, summary: '调整成员接口', category: 'backend', reviewPoints: ['检查调用方']
    });
    assert.match(result.files.find(file => file.path === f.ui)!.afterLogic, /成员/);
    assert.equal(result.files.length, 9);
    const request = JSON.parse(String(mock.mock.calls[0].arguments[1]?.body));
    assert.equal(request.max_tokens, 4096);
    const prompt = request.messages[0].content[0].text as string;
    assert.match(prompt, /GET|allUsers/);
    assert.ok(prompt.length < 14500);
    assert.doesNotMatch(prompt, /片段末尾标记|文件 README\.md/);
    assert.equal((await f.explain()).cached, true);
    assert.equal(mock.mock.callCount(), 1);
    assert.equal((await f.explain(true)).cached, false);
    assert.equal(mock.mock.callCount(), 2);
    assert.notEqual(noKey.cacheKey, result.cacheKey);
});

test('服务错误与无效 JSON 返回静态讲解，切换密钥状态与模型分别生成新缓存', async t => {
    const f = await fixture(t);
    const noKey = await f.explain();
    await f.configure({ provider: 'openai', model: 'fixture', apiKey: 'fixture-secret' });
    const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: 'fixture-secret' } }, { status: 503 }));
    const failed = await f.explain();
    assert.match(failed.fallbackReason!, /503/);
    assert.equal(failed.aiPowered, false);
    assert.notEqual(noKey.cacheKey, failed.cacheKey);
    assert.deepEqual(failed.files, noKey.files);
    assert.doesNotMatch(await readFile(f.cacheFile(failed.cacheKey), 'utf8'), /fixture-secret/);
    await f.configure({ provider: 'openai', model: 'another-fixture', apiKey: 'fixture-secret' });
    mock.mock.mockImplementation(async () => Response.json({ choices: [{ message: { content: '{' } }] }));
    const badJson = await f.explain();
    assert.match(badJson.fallbackReason!, /格式无效/);
    assert.notEqual(badJson.cacheKey, failed.cacheKey);
    assert.deepEqual(badJson.contractChanges, noKey.contractChanges);
    assert.equal(mock.mock.callCount(), 2);
});
