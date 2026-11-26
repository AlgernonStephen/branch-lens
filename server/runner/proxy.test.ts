import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
    buildAllowedParentOrigins,
    buildBridgeScript,
    normalizeLocalOrigin
} from './proxy.js';
import { createApp } from '../app.js';
import type { PreviewInstance } from '../types.js';

test('normalizeLocalOrigin 与 buildAllowedParentOrigins：仅允许本机回环 origin，固定推导双白名单', () => {
    assert.deepEqual(buildAllowedParentOrigins(4955), [
        'http://127.0.0.1:4955',
        'http://localhost:4955'
    ]);
    assert.deepEqual(buildAllowedParentOrigins(), [
        'http://127.0.0.1:4950',
        'http://localhost:4950'
    ]);

    assert.equal(normalizeLocalOrigin('http://127.0.0.1:4950'), 'http://127.0.0.1:4950');
    assert.equal(normalizeLocalOrigin('http://127.0.0.1:4950/path?x=1'), 'http://127.0.0.1:4950');
    assert.equal(normalizeLocalOrigin('http://localhost:5179'), 'http://localhost:5179');
    assert.equal(normalizeLocalOrigin('http://[::1]:4950'), 'http://[::1]:4950');

    assert.equal(normalizeLocalOrigin('*'), null);
    assert.equal(normalizeLocalOrigin('https://evil.example'), null);
    assert.equal(normalizeLocalOrigin('http://192.168.1.10:4950'), null);
    assert.equal(normalizeLocalOrigin('javascript:alert(1)'), null);
    assert.equal(normalizeLocalOrigin('null'), null);
    assert.equal(normalizeLocalOrigin(''), null);
    assert.equal(normalizeLocalOrigin(undefined), null);
});

test('buildBridgeScript：注入脚本包含两个白名单 origin、不包含通配符 *，外域自动过滤', () => {
    const origins = buildAllowedParentOrigins(4955);
    const script = buildBridgeScript(origins);

    assert.match(script, /const PARENT_ORIGINS = \["http:\/\/127\.0\.0\.1:4955","http:\/\/localhost:4955"\];/);
    assert.match(script, /for \(const origin of PARENT_ORIGINS\)/);
    assert.match(script, /window\.parent\.postMessage\(msg, origin\)/);
    assert.match(script, /ev\.source !== window\.parent \|\| !PARENT_ORIGINS\.includes\(ev\.origin\)/);
    assert.doesNotMatch(script, /postMessage\([^)]*['"]\*['"]\s*\)/);

    // 非法或外域 origin 必须被过滤（fail-closed 为空数组）
    const rejected = buildBridgeScript(['https://evil.example', '*']);
    assert.match(rejected, /const PARENT_ORIGINS = \[\];/);
    assert.doesNotMatch(rejected, /evil\.example/);
    assert.doesNotMatch(rejected, /postMessage\([^)]*['"]\*['"]\s*\)/);
});

test('无状态白名单：交替使用 localhost 与 127.0.0.1 启动实例后，注入脚本内容保持完全不变', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-proxy-stateless-'));
    const previousHome = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = path.join(root, 'home');
    const fakeRepo = path.join(root, 'repo');
    await mkdir(fakeRepo, { recursive: true });

    try {
        const { app, pool, store } = createApp({ serverPort: 4955 });
        await store.select(fakeRepo);

        const initialOrigins = [...pool.getAllowedParentOrigins()];
        const initialScript = buildBridgeScript(pool.getAllowedParentOrigins());
        assert.deepEqual(initialOrigins, [
            'http://127.0.0.1:4955',
            'http://localhost:4955'
        ]);

        // stub pool.start 避免在测试中真正拉起 dev server，仅验证路由层与 pool 无状态
        pool.start = async (_repo, ref): Promise<PreviewInstance> => ({
            id: ref,
            ref,
            sha: '0000000',
            label: ref,
            status: 'ready',
            statusMessage: '预览已就绪',
            upstreamPort: 4410,
            proxyPort: 4411,
            previewUrl: 'http://127.0.0.1:4411',
            worktreePath: fakeRepo,
            startedAt: 1,
            lastUsedAt: 1,
            logs: []
        });

        for (const origin of [
            'http://localhost:4955',
            'http://127.0.0.1:4955',
            'http://localhost:4955',
            'http://127.0.0.1:4411',
            'https://evil.example'
        ]) {
            const res = await app.request('/api/instances/start', {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin
                },
                body: JSON.stringify({ ref: 'main' })
            });
            assert.equal(res.status, 200);
            assert.deepEqual([...pool.getAllowedParentOrigins()], initialOrigins);
            assert.equal(buildBridgeScript(pool.getAllowedParentOrigins()), initialScript);
        }
    }
    finally {
        if (previousHome === undefined)
            delete process.env.BRANCH_LENS_HOME;
        else
            process.env.BRANCH_LENS_HOME = previousHome;
        await rm(root, { recursive: true, force: true });
    }
});
