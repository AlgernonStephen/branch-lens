import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { deferred } from '../test/deferred.js';
import type { AiStreamEvent } from '../types.js';
import { cancelBackgroundFlights, getFlightStatus, resetAiFlightsForTest, runFlight } from './aiStreamFlight.js';

afterEach(resetAiFlightsForTest);

test('同键的并发请求共用一次执行和最终结果', async t => {
    const release = deferred();
    const execute = t.mock.fn(async () => {
        await release.promise;
        return '讲解';
    });
    const requests = Array.from({ length: 5 }, () => runFlight('same', {}, execute));
    assert.equal(getFlightStatus('same'), 'in-flight');
    await Promise.resolve();
    assert.equal(execute.mock.callCount(), 1);
    release.resolve();
    assert.deepEqual(await Promise.all(requests), Array(5).fill('讲解'));
    assert.equal(getFlightStatus('same'), 'idle');
});

test('前台挂接同步回放并升级后台任务，随后收到实时片段和完成结果', async t => {
    const first = deferred(), release = deferred();
    let jobSignal!: AbortSignal;
    const execute = t.mock.fn(async (signal: AbortSignal, emit: (event: { type: 'delta'; text: string }) => void) => {
        jobSignal = signal;
        emit({ type: 'delta', text: '前半段' });
        first.resolve();
        await release.promise;
        emit({ type: 'delta', text: '后半段' });
        return '完整讲解';
    });
    const background = runFlight('same', { priority: 'background', scopeKey: 'branch-a' }, execute);
    await first.promise;
    const events: AiStreamEvent<string>[] = [];
    const foreground = runFlight('same', { onEvent: e => events.push(e) }, execute);
    assert.deepEqual(events, [{ type: 'delta', text: '前半段' }]);
    assert.equal(cancelBackgroundFlights('branch-a'), 0);
    await runFlight('different', {}, async () => '另一个前台讲解');
    assert.equal(jobSignal.aborted, false);
    release.resolve();
    assert.deepEqual(await Promise.all([background, foreground]), ['完整讲解', '完整讲解']);
    assert.equal(execute.mock.callCount(), 1);
    assert.deepEqual(events, [
        { type: 'delta', text: '前半段' }, { type: 'delta', text: '后半段' },
        { type: 'done', result: '完整讲解', cached: false }
    ]);
});

test('新前台立即抢占后台，后台清理完成前其他预热不会并发执行', async t => {
    const started = deferred<AbortSignal>(), cleanup = deferred();
    const first = runFlight('first', { priority: 'background', scopeKey: 'a' }, async signal => {
        started.resolve(signal);
        await cleanup.promise;
        signal.throwIfAborted();
    });
    const cancelled = assert.rejects(first, { name: 'AbortError' });
    const signal = await started.promise;
    const queued = t.mock.fn(async () => '旧排队');
    const oldQueue = runFlight('old-queue', { priority: 'background', scopeKey: 'a' }, queued);
    const queueCancelled = assert.rejects(oldQueue, { name: 'AbortError' });
    const foreground = runFlight('foreground', {}, async () => '前台完成');
    assert.equal(signal.aborted, true);
    assert.equal(await foreground, '前台完成');
    assert.equal(queued.mock.callCount(), 0);
    const next = t.mock.fn(async () => '后台完成');
    const second = runFlight('second', { priority: 'background', scopeKey: 'b' }, next);
    assert.equal(next.mock.callCount(), 0);
    cleanup.resolve();
    assert.equal(await second, '后台完成');
    await Promise.all([cancelled, queueCancelled]);
});

test('切换或精确取消作用域只中止后台，前台订阅者断开后其他订阅者继续接收', async () => {
    const finish = deferred();
    const controller = new AbortController();
    const progress: AiStreamEvent<string>[] = [];
    let foregroundSignal!: AbortSignal;
    const foreground = runFlight('foreground', { scopeKey: 'b', signal: controller.signal }, async (signal, emit) => {
        foregroundSignal = signal;
        await finish.promise;
        emit({ type: 'delta', text: '后续内容' });
        return '保留';
    });
    const retained = runFlight('foreground', { onEvent: e => progress.push(e) }, async () => assert.fail('重复执行'));
    const disconnected = assert.rejects(foreground, { name: 'AbortError' });
    controller.abort();
    const beginA = deferred<AbortSignal>(), beginB = deferred<AbortSignal>();
    const waitForAbort = async (signal: AbortSignal, started: typeof beginA) => {
        const abort = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        started.resolve(signal);
        await abort;
        signal.throwIfAborted();
    };
    const a = runFlight('a', { priority: 'background', scopeKey: 'a' }, signal => waitForAbort(signal, beginA));
    const aRejected = assert.rejects(a, { name: 'AbortError' });
    const signalA = await beginA.promise;
    const b = runFlight('b', { priority: 'background', scopeKey: 'b' }, signal => waitForAbort(signal, beginB));
    const bRejected = assert.rejects(b, { name: 'AbortError' });
    assert.equal(signalA.aborted, true);
    const signalB = await beginB.promise;
    assert.equal(cancelBackgroundFlights('a'), 0);
    assert.equal(signalB.aborted, false);
    assert.equal(cancelBackgroundFlights('b'), 1);
    assert.equal(signalB.aborted, true);
    assert.equal(foregroundSignal.aborted, false);
    finish.resolve();
    assert.equal(await retained, '保留');
    assert.deepEqual(progress, [{ type: 'delta', text: '后续内容' }, { type: 'done', result: '保留', cached: false }]);
    await Promise.all([disconnected, aRejected, bRejected]);
});

test('回放缓冲限制累计大小，实时订阅仍接收每个片段', async () => {
    const emitted = deferred(), finish = deferred();
    const live: AiStreamEvent[] = [], replay: AiStreamEvent[] = [];
    const initial = runFlight('bounded', { onEvent: event => live.push(event) }, async (_signal, emit) => {
        for (let i = 0; i < 200; i++) emit({ type: 'delta', text: '甲'.repeat(1000) });
        emitted.resolve();
        await finish.promise;
    });
    await emitted.promise;
    const late = runFlight('bounded', { onEvent: event => replay.push(event) }, async () => assert.fail('重复执行'));
    assert.equal(live.length, 200);
    assert.ok(replay.length > 0 && replay.length < live.length);
    finish.resolve();
    await Promise.all([initial, late]);
    assert.equal(replay.at(-1)?.type, 'done');
});
