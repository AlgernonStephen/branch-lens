import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { test, type TestContext } from 'node:test';
import { PNG } from 'pngjs';
import { diffRegions, diffRegionsAsync } from '../ai/diffRegions.js';
import { cropRegionsPngSync } from '../agent/contextBundle.js';
import type { CpuRequest } from './cpuWorker.js';
import { asBuffer, CpuPool, disposeCpuPool, getCpuPoolStats } from './cpuPool.js';

const exec = promisify(execFile);

function png(width: number, height: number, changed = false) {
    const image = new PNG({ width, height });
    image.data.fill(255);
    if (changed) {
        for (let y = 80; y < Math.min(160, height); y++) {
            image.data.fill(90, (y * width + 60) * 4, (y * width + Math.min(120, width)) * 4);
        }
    }
    return PNG.sync.write(image);
}

const regions = [
    { id: 8, box: { x: -10, y: 0, width: 20, height: 20 } },
    { id: 9, box: { x: 300, y: 0, width: 10, height: 10 } },
    { id: 2, box: { x: 60, y: 80, width: 60, height: 60 } }
];

async function workerFixture(t: TestContext, body: string) {
    const dir = await mkdtemp(path.join(tmpdir(), 'bl-worker-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'worker.mjs');
    await writeFile(file, body);
    return pathToFileURL(file);
}

test('最多两个 Worker，FIFO 队列连续完成，单任务错误隔离并回收空闲线程', async t => {
    const pool = new CpuPool({ idleTimeoutMs: 200 });
    t.after(() => pool.dispose());
    const image = png(200, 200, true);
    const run = (data: Buffer) => pool.run({ kind: 'cropRegions', image: data, regions }, () => {
        throw new Error('预期使用 Worker');
    });
    // 前两个任务占满工作线程，其余入队。错误后的任务继续消费队列。
    const work = [run(image), run(Buffer.from('损坏图像')), run(image), run(image), run(image)];
    assert.deepEqual(pool.stats(), { active: 2, idle: 0, queued: 3, workerMode: true });
    const result = await Promise.allSettled(work);
    assert.equal(pool.stats().idle, 2);
    assert.equal(result[1].status, 'rejected');
    const expected = cropRegionsPngSync(image, regions);
    for (const job of result.filter(job => job.status === 'fulfilled')) {
        assert.deepEqual(job.value.outOfBoundsIds, [9]);
        assert.deepEqual(job.value.cropped.map(({ id, png }) => ({ id, png: asBuffer(png) })), expected.cropped);
    }
    assert.equal(result.filter(job => job.status === 'fulfilled').length, 4);
    await sleep(320);
    assert.deepEqual(pool.stats(), { active: 0, idle: 0, queued: 0, workerMode: true });
    assert.equal((await run(image)).cropped.length, 2);
});

test('Worker 崩溃后替换线程并处理排队任务', async t => {
    const workerUrl = await workerFixture(t, `
        import { parentPort } from 'node:worker_threads';
        parentPort.postMessage({ ready: true });
        parentPort.on('message', request => {
            if (request.image[0] === 0) process.exit(7);
            parentPort.postMessage({ result: { cropped: [], outOfBoundsIds: [request.image[0]] } });
        });
    `);
    const pool = new CpuPool({ workerUrl });
    t.after(() => pool.dispose());
    const jobs = [0, 0, 3, 4].map(value => pool.run({ kind: 'cropRegions', image: Uint8Array.of(value), regions: [] }, () => {
        throw new Error('预期使用 Worker');
    }));
    const [first, second, third, fourth] = await Promise.allSettled(jobs);
    for (const job of [first, second]) {
        assert.equal(job.status, 'rejected');
        assert.match(String(job.reason), /退出码 7/);
    }
    assert.deepEqual([third, fourth].map(job => job.status === 'fulfilled' && job.value.outOfBoundsIds), [[3], [4]]);
});

test('Worker 路径缺失或启动失败时降级，空闲线程和计时器不阻塞子进程退出', async t => {
    const broken = await workerFixture(t, 'throw new Error("启动失败");');
    const missing = new URL('./missing.mjs', broken);
    const request: CpuRequest<'cropRegions'> = { kind: 'cropRegions', image: Uint8Array.of(1), regions: [] };
    const fallback = () => '已降级';
    const warn = t.mock.method(console, 'warn', () => {});
    for (const workerUrl of [missing, broken]) {
        const pool = new CpuPool({ workerUrl });
        assert.deepEqual(await Promise.all([pool.run(request, fallback), pool.run(request, fallback)]), ['已降级', '已降级']);
        assert.equal(pool.stats().workerMode, false);
        await pool.dispose();
    }
    assert.equal(warn.mock.callCount(), 2);

    const workerUrl = await workerFixture(t, `
        import { parentPort } from 'node:worker_threads';
        parentPort.postMessage({ ready: true });
        parentPort.on('message', () => parentPort.postMessage({ result: '已退出' }));
    `);
    const { stdout } = await exec(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
        import { CpuPool } from ${JSON.stringify(new URL('./cpuPool.ts', import.meta.url).href)};
        const pool = new CpuPool({ workerUrl: new URL(${JSON.stringify(workerUrl.href)}) });
        console.log(await pool.run({ kind: 'cropRegions', image: new Uint8Array(), regions: [] }, () => '降级'));
    `], { timeout: 5000 });
    assert.equal(stdout.trim(), '已退出');
});

test('预热后的 Worker 差异图与同步逐字节一致，主事件循环延迟 p95 不超过 15ms', async t => {
    t.after(disposeCpuPool);
    const warmup = png(16, 16);
    await diffRegionsAsync(warmup, warmup);
    for (const [width, height] of [[1440, 900], [2560, 1440]]) {
        const base = png(width, height), target = png(width, height, true);
        const syncStart = performance.now();
        const expected = diffRegions(base, target);
        const syncMs = performance.now() - syncStart;
        const delay = monitorEventLoopDelay({ resolution: 1 });
        delay.enable();
        await sleep(10);
        delay.reset();
        const actual = await diffRegionsAsync(base, target).finally(() => delay.disable());
        const maxMs = delay.max / 1e6;
        const p95 = delay.percentile(95) / 1e6;
        const maxLimit = Math.min(80, Math.max(40, syncMs * 0.25));
        t.diagnostic(`${width}×${height} 主线程延迟 max ${maxMs.toFixed(2)} ms，p95 ${p95.toFixed(2)} ms，同步耗时 ${syncMs.toFixed(2)} ms`);
        assert.ok(delay.count > 0);
        assert.ok(p95 <= 15, `主线程 p95 延迟 ${p95.toFixed(2)} ms`);
        assert.ok(maxMs < maxLimit, `主线程最大延迟 ${maxMs.toFixed(2)} ms，上限 ${maxLimit.toFixed(2)} ms`);
        assert.equal(getCpuPoolStats().workerMode, true);
        assert.strictEqual(actual.basePng, base);
        assert.strictEqual(actual.targetPng, target);
        assert.deepEqual(actual, expected);
    }
    const larger = png(240, 220, true), smaller = png(100, 100);
    assert.deepEqual(await diffRegionsAsync(smaller, larger), diffRegions(smaller, larger));
});
