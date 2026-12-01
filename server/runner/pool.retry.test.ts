import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { InstancePool } from './pool.js';
import { respondsToHttp } from './previewProcess.js';
import { withRepoLock } from '../core/repoLock.js';
import { setTimeout as delay } from 'node:timers/promises';

test('HTTP 探活在静默超时或仅收到 close 时返回 false', async t => {
    let expire!: () => void;
    const req = Object.assign(new EventEmitter(), {
        destroy: t.mock.fn(), // 无参 destroy 不触发 error
        setTimeout(ms: number, callback: () => void) {
            assert.equal(ms, 500);
            expire = callback;
        }
    });
    t.mock.method(http, 'get', () => req);
    const signal = new AbortController().signal;
    const timeout = respondsToHttp(4100, signal);
    expire();
    assert.equal(await timeout, false);
    assert.equal(req.destroy.mock.callCount(), 1);
    const closed = respondsToHttp(4100, signal);
    req.emit('close');
    assert.equal(await closed, false);
});

async function withPool(script: string, run: (pool: InstancePool, repo: string) => Promise<void>, allocatePort?: () => Promise<number>) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-preview-'));
    const previous = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = path.join(root, 'home');
    const pool = new InstancePool(undefined, [], undefined, allocatePort);
    try {
        const repo = path.join(root, 'repo');
        await mkdir(repo);
        const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args]);
        git('init', '-b', 'main');
        await writeFile(path.join(repo, 'serve.mjs'), script);
        git('add', 'serve.mjs');
        git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init');
        await run(pool, repo);
    }
    finally {
        await pool.dispose();
        if (previous === undefined) delete process.env.BRANCH_LENS_HOME;
        else process.env.BRANCH_LENS_HOME = previous;
        await rm(root, { recursive: true, force: true });
    }
}

const serve = `
import http from 'node:http';
const port = Number(process.env.PORT);
console.warn('WebSocket HMR: Port ' + (port === 24678 ? 24679 : 24678) + ' is already in use');
http.createServer((_req, res) => res.end(String(port))).listen(port, '127.0.0.1');
`;
const options = { waitReady: true, config: { devCommand: 'node serve.mjs' } };

test('工作区预览绕过仓库锁，在启动期间用不同 HEAD SHA 仍复用同一实例', async () => {
    let reached!: () => void;
    const allocated = new Promise<void>(resolve => { reached = resolve; });
    let finish!: () => void;
    const finishAllocation = new Promise<void>(resolve => { finish = resolve; });
    let allocations = 0;
    await withPool(serve, async (pool, repo) => {
        let release!: () => void;
        let acquired!: () => void;
        const entered = new Promise<void>(resolve => { acquired = resolve; });
        const lock = withRepoLock(repo, () => new Promise<void>(resolve => { release = resolve; acquired(); }));
        await entered;
        const start = (sha: string) => pool.start(repo, '__working__', { ...options, waitReady: false, sha });
        const controller = new AbortController();
        try {
            const first = await start('a'.repeat(40));
            await Promise.race([allocated, delay(2000, undefined, { signal: controller.signal })
                .then(() => assert.fail('工作区启动被仓库锁阻塞'))]);
            assert.match(first.sha, /^working-[a-f0-9]{16}$/);
            const reused = await Promise.race([start('b'.repeat(40)), delay(2000, undefined, { signal: controller.signal })
                .then(() => assert.fail('复用工作区时等待了旧实例退出'))]);
            assert.equal(reused.id, first.id);
            assert.equal(allocations, 1);
        } finally {
            controller.abort();
            finish();
            release();
            await lock;
        }
    }, async () => {
        allocations++;
        reached();
        await finishAllocation;
        throw new Error('测试结束，取消端口分配');
    });
});

test('并发的工作区和分支各有可用预览，重复启动复用实例，停止其一后另一实例仍可访问', async () => {
    await withPool(serve, async (pool, repo) => {
        const [a, b] = await Promise.all([
            pool.start(repo, '__working__', options),
            pool.start(repo, 'main', options)
        ]);
        assert.equal(a.status, 'ready', a.error ?? undefined);
        assert.equal(b.status, 'ready', b.error ?? undefined);
        assert.notEqual(a.upstreamPort, b.upstreamPort);
        assert.equal((await pool.start(repo, 'main', options)).id, b.id);
        const url = a.previewUrl!;
        await pool.stop(a.ref);
        assert.equal(a.status, 'stopped');
        assert.equal(a.previewUrl, null);
        await assert.rejects(fetch(url));
        assert.equal(await (await fetch(b.previewUrl!)).text(), String(b.upstreamPort));
    });
});

test('预览启动未报告端口冲突时直接失败，清理进程后可重新启动', async () => {
    await withPool('process.exit(1);', async (pool, repo) => {
        const first = await pool.start(repo, '__working__', options);
        assert.equal(first.status, 'error');
        assert.equal(first.previewUrl, null);
        assert.match(first.error ?? '', /预览进程已退出/);
        await writeFile(path.join(repo, 'serve.mjs'), serve);
        const next = await pool.start(repo, '__working__', options);
        assert.notEqual(first.id, next.id);
        assert.equal(next.status, 'ready', next.error ?? undefined);
    });
});

test('持续报告 EADDRINUSE 时有界重试并返回错误', async () => {
    const script = "console.error('listen EADDRINUSE 127.0.0.1:' + process.env.PORT); process.exit(1);";
    let port = 48000;
    await withPool(script, async (pool, repo) => {
        const instance = await pool.start(repo, '__working__', options);
        assert.equal(instance.status, 'error');
        assert.match(instance.error ?? '', /EADDRINUSE/);
        assert.equal(instance.previewUrl, null);
        assert.equal(instance.upstreamPort, null);
        assert.equal(instance.logs.filter(line => line.startsWith('listen EADDRINUSE')).length, 5);
    }, async () => ++port);
});
