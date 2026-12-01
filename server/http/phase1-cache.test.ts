import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../app.js';
import { repoHash } from '../git/tree.js';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import type { RepoTreeResponse } from '../types.js';

test('非拓扑配置保留热树，修改基准分支会重建拓扑', async t => {
    const f = await reportFixture(t);
    await f.run('branch', 'release');
    const { app, store, closeChronicleEnrichment } = createApp({ serverPort: 14950 });
    t.after(closeChronicleEnrichment);
    await store.select(f.repo);
    const update = async (body: object) => {
        const response = await app.request('/api/config', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        });
        assert.equal(response.status, 200, await response.text());
    };
    await update({ ai: { provider: 'none', autoAnalyzeNewBranches: false } });
    const tree = async () => await (await app.request('/api/repo/tree')).json() as RepoTreeResponse;
    const trace = path.join(f.dir, 'git-trace.jsonl');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    assert.equal((await tree()).baseBranch, 'main');
    await fs.writeFile(trace, '');
    await update({ ai: { explainSourceMode: 'builtin' }, repoConfig: { defaultRoute: '/next', auth: { mockAuthEnabled: true } } });
    assert.equal((await tree()).baseBranch, 'main');
    assert.doesNotMatch(await fs.readFile(trace, 'utf8'), /%\(subject\)/);
    await update({ repoConfig: { baseBranch: 'release' } });
    assert.equal((await tree()).baseBranch, 'release');
    assert.match(await fs.readFile(trace, 'utf8'), /%\(subject\)/);
});

test('构建哈希资源长期缓存，HTML 和原地更新的 PNG 重新验证', async t => {
    const f = await reportFixture(t);
    const webRootDir = path.join(f.dir, 'web-fixture');
    await fs.mkdir(path.join(webRootDir, 'assets'), { recursive: true });
    await fs.writeFile(path.join(webRootDir, 'index.html'), '<h1>枝镜</h1>');
    await fs.writeFile(path.join(webRootDir, 'assets', 'index-D1Rvsx_2.js'), 'export {}');
    await fs.writeFile(path.join(webRootDir, 'assets', 'plain.js'), 'export {}');
    const { app, closeChronicleEnrichment } = createApp({ serverPort: 14950, webRootDir });
    t.after(closeChronicleEnrichment);
    const cache = async (url: string) => (await app.request(url)).headers.get('cache-control');
    assert.equal(await cache('/assets/index-D1Rvsx_2.js'), 'public, max-age=31536000, immutable');
    assert.equal(await cache('/assets/plain.js'), null);
    for (const url of ['/', '/index.html', '/compare', '/assets/missing-D1Rvsx_2.js']) {
        assert.equal(await cache(url), 'no-cache');
    }

    const hash = repoHash(f.repo), folder = 'annotation', url = `/api/assets/cache/${hash}/${folder}/diff.png`;
    const file = path.join(f.home, 'cache', hash, folder, 'diff.png');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '旧图');
    const first = await app.request(url);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-type'), 'image/png');
    assert.equal(first.headers.get('cache-control'), 'no-cache');
    assert.equal(await first.text(), '旧图');
    const etag = first.headers.get('etag')!;
    const { mtimeMs, size } = await fs.stat(file);
    assert.equal(etag, `W/"${mtimeMs}-${size}"`);
    const readFile = t.mock.method(fs, 'readFile');
    for (const match of [etag, `"other", ${etag.slice(2)}`, '*']) {
        const hit = await app.request(url, { headers: { 'If-None-Match': match } });
        assert.equal(hit.status, 304);
        assert.equal(hit.headers.get('etag'), etag);
        assert.equal(hit.headers.get('cache-control'), 'no-cache');
        assert.equal(await hit.text(), '');
    }
    assert.equal(readFile.mock.calls.filter(call => call.arguments[0] === file).length, 0);
    await fs.writeFile(file, '原地覆盖的新图');
    const updated = await app.request(url, { headers: { 'If-None-Match': etag } });
    assert.equal(updated.status, 200);
    assert.equal(updated.headers.get('cache-control'), 'no-cache');
    assert.notEqual(updated.headers.get('etag'), etag);
    assert.equal(await updated.text(), '原地覆盖的新图');
});
