import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, symlink, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRepoLock, withRepoLock } from './repoLock.js';

function deferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

test('withRepoLock：同一仓库并发调用严格串行执行', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-lock-'));
    try {
        const repoDir = path.join(root, 'repo-a');
        await mkdir(repoDir);

        const log: string[] = [];
        const firstEntered = deferred();
        const releaseFirst = deferred();
        const secondEntered = deferred();
        const releaseSecond = deferred();

        const p1 = withRepoLock(repoDir, async () => {
            log.push('start-1');
            firstEntered.resolve();
            await releaseFirst.promise;
            log.push('end-1');
            return 'r1';
        });

        await firstEntered.promise;

        const p2 = withRepoLock(repoDir, async () => {
            log.push('start-2');
            secondEntered.resolve();
            await releaseSecond.promise;
            log.push('end-2');
            return 'r2';
        });

        const p3 = withRepoLock(repoDir, async () => {
            log.push('start-3');
            log.push('end-3');
            return 'r3';
        });

        // 等待一个事件循环，确保 p2 不会提前进入临界区
        await new Promise(r => setTimeout(r, 20));
        assert.deepEqual(log, ['start-1']);

        releaseFirst.resolve();
        await secondEntered.promise;
        assert.deepEqual(log, ['start-1', 'end-1', 'start-2']);

        releaseSecond.resolve();
        assert.deepEqual(await Promise.all([p1, p2, p3]), ['r1', 'r2', 'r3']);
        assert.deepEqual(log, ['start-1', 'end-1', 'start-2', 'end-2', 'start-3', 'end-3']);
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('withRepoLock：不同仓库可并发执行，互不阻塞', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-lock-'));
    try {
        const repoA = path.join(root, 'repo-a');
        const repoB = path.join(root, 'repo-b');
        await Promise.all([mkdir(repoA), mkdir(repoB)]);

        const aEntered = deferred();
        const bEntered = deferred();
        let active = 0;
        let maxConcurrent = 0;

        const pA = withRepoLock(repoA, async () => {
            active++;
            maxConcurrent = Math.max(maxConcurrent, active);
            aEntered.resolve();
            // 必须等 repoB 进入临界区才能继续；若错误串行则会死锁
            await bEntered.promise;
            active--;
            return 'A';
        });

        await aEntered.promise;

        const pB = withRepoLock(repoB, async () => {
            active++;
            maxConcurrent = Math.max(maxConcurrent, active);
            bEntered.resolve();
            await new Promise(r => setTimeout(r, 10));
            active--;
            return 'B';
        });

        assert.deepEqual(await Promise.all([pA, pB]), ['A', 'B']);
        assert.equal(maxConcurrent, 2);
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('withRepoLock：任务抛出异常后必须释放锁，不影响后续任务', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-lock-'));
    try {
        const repoDir = path.join(root, 'repo-err');
        await mkdir(repoDir);

        const gate = deferred();
        const pFail = withRepoLock(repoDir, async () => {
            await gate.promise;
            throw new Error('模拟写操作异常');
        });
        const pQueued = withRepoLock(repoDir, async () => 'queued-ok');

        gate.resolve();
        await assert.rejects(pFail, /模拟写操作异常/);
        assert.equal(await pQueued, 'queued-ok');

        // 锁已彻底释放，新任务可立即执行
        const pAfter = await withRepoLock(repoDir, async () => 'after-ok');
        assert.equal(pAfter, 'after-ok');
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('withRepoLock：软链接与尾部斜杠按 realpath 归一化为同一把锁', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-lock-'));
    try {
        const realRepo = path.join(root, 'real-repo');
        const linkRepo = path.join(root, 'link-repo');
        await mkdir(realRepo);
        await symlink(realRepo, linkRepo);

        const order: string[] = [];
        let active = 0;
        let maxConcurrent = 0;
        const firstEntered = deferred();
        const releaseFirst = deferred();

        const p1 = withRepoLock(`${realRepo}${path.sep}`, async () => {
            active++;
            maxConcurrent = Math.max(maxConcurrent, active);
            order.push('slash-start');
            firstEntered.resolve();
            await releaseFirst.promise;
            order.push('slash-end');
            active--;
        });

        await firstEntered.promise;

        const p2 = withRepoLock(linkRepo, async () => {
            active++;
            maxConcurrent = Math.max(maxConcurrent, active);
            order.push('link-start');
            await new Promise(r => setTimeout(r, 15));
            order.push('link-end');
            active--;
        });

        const p3 = withRepoLock(path.join(realRepo, '.'), async () => {
            active++;
            maxConcurrent = Math.max(maxConcurrent, active);
            order.push('dot-start');
            order.push('dot-end');
            active--;
        });

        await new Promise(r => setTimeout(r, 20));
        assert.deepEqual(order, ['slash-start']);

        releaseFirst.resolve();
        await Promise.all([p1, p2, p3]);
        assert.equal(maxConcurrent, 1);
        assert.deepEqual(order, [
            'slash-start',
            'slash-end',
            'link-start',
            'link-end',
            'dot-start',
            'dot-end'
        ]);
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('createRepoLock：当 key 解析速度不同（先调用者更慢）时仍严格按调用顺序 FIFO 执行', async () => {
    const slowGate = deferred();
    const fastResolved: string[] = [];

    const withControlledLock = createRepoLock(async (input) => {
        if (input === 'slow-1') {
            await slowGate.promise;
            return '/canonical/repo';
        }
        if (input === 'fail-key') {
            throw new Error('解析路径失败');
        }
        fastResolved.push(input);
        return '/canonical/repo';
    });

    const order: string[] = [];
    const p1 = withControlledLock('slow-1', async () => {
        order.push('1-start');
        await new Promise(r => setTimeout(r, 10));
        order.push('1-end');
        return 1;
    });
    const p2 = withControlledLock('fast-2', async () => {
        order.push('2-start');
        order.push('2-end');
        return 2;
    });
    const p3 = withControlledLock('fast-3', async () => {
        order.push('3-start');
        order.push('3-end');
        return 3;
    });

    // 等 fast-2 和 fast-3 的 key 解析先完成，此时 slow-1 尚未解析完成
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(fastResolved, ['fast-2', 'fast-3']);
    assert.deepEqual(order, []);

    // 放行 slow-1 的 key 解析，三者必须严格按调用顺序 1 -> 2 -> 3 执行
    slowGate.resolve();
    assert.deepEqual(await Promise.all([p1, p2, p3]), [1, 2, 3]);
    assert.deepEqual(order, ['1-start', '1-end', '2-start', '2-end', '3-start', '3-end']);

    // 解析失败不阻塞后续调用
    const pBad = withControlledLock('fail-key', async () => 'never');
    const pAfterBad = withControlledLock('fast-4', async () => 'recovered');
    await assert.rejects(pBad, /解析路径失败/);
    assert.equal(await pAfterBad, 'recovered');
});
