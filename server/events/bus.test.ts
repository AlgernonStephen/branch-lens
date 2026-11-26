import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { createEventBus, type BusEvent } from './bus.js';
import { createApp } from '../app.js';

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > timeoutMs) {
            throw new Error('等待条件超时');
        }
        await new Promise(r => setTimeout(r, 10));
    }
}

test('EventBus：订阅、派发、异常隔离与幂等退订', () => {
    const bus = createEventBus();
    assert.equal(bus.subscriberCount, 0);

    const received: BusEvent[] = [];
    const unsubBad = bus.subscribe(() => {
        throw new Error('订阅者内部错误');
    });
    const unsubGood = bus.subscribe((event) => {
        received.push(event);
    });
    assert.equal(bus.subscriberCount, 2);

    bus.emit({ type: 'ai:progress', data: { message: '正在对比' } });
    assert.deepEqual(received, [{ type: 'ai:progress', data: { message: '正在对比' } }]);

    // 幂等重复调用退订不会影响其他订阅者
    unsubBad();
    unsubBad();
    assert.equal(bus.subscriberCount, 1);

    bus.emit({ type: 'snapshot:update', data: { ref: 'main' } });
    assert.equal(received.length, 2);

    unsubGood();
    unsubGood();
    assert.equal(bus.subscriberCount, 0);
});

test('GET /api/events：通过事件总线推送事件，多次连接断开后订阅者数量归零', async () => {
    const { app, bus, pool } = createApp({ serverPort: 4950 });
    assert.equal(bus.subscriberCount, 0);

    const decoder = new TextDecoder();

    // 1. 通过 app.request + reader.cancel 反复连接和断开（同时验证 bus 与 pool 转发）
    for (let i = 0; i < 3; i++) {
        const res = await app.request('/api/events');
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
        assert.equal(bus.subscriberCount, 1);

        const reader = res.body!.getReader();
        const heartbeat = await reader.read();
        assert.equal(heartbeat.done, false);
        assert.match(decoder.decode(heartbeat.value), /: 心跳/);

        if (i === 0) {
            bus.emit({ type: 'ai:progress', data: { message: '进度测试' } });
            const chunk = await reader.read();
            const text = decoder.decode(chunk.value);
            assert.match(text, /event: ai:progress/);
            assert.match(text, /进度测试/);
        }
        else if (i === 1) {
            pool.emit('instance:log', { ref: 'main', line: 'ready' });
            const chunk = await reader.read();
            const text = decoder.decode(chunk.value);
            assert.match(text, /event: instance:log/);
            assert.match(text, /ready/);
        }

        await reader.cancel();
        await waitUntil(() => bus.subscriberCount === 0);
        assert.equal(bus.subscriberCount, 0);
    }

    // 2. 通过 AbortController 中止请求信号，确认订阅立即清理
    for (let i = 0; i < 2; i++) {
        const ac = new AbortController();
        const res = await app.request('/api/events', { signal: ac.signal });
        assert.equal(res.status, 200);
        assert.equal(bus.subscriberCount, 1);

        ac.abort();
        await waitUntil(() => bus.subscriberCount === 0);
        assert.equal(bus.subscriberCount, 0);
    }

    // 3. 通过真实本地 HTTP (127.0.0.1) 连接与断开验证无订阅泄漏
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
        await new Promise<void>(resolve => {
            if (server.listening) resolve();
            else server.once('listening', () => resolve());
        });
        const port = (server.address() as AddressInfo).port;
        for (let i = 0; i < 2; i++) {
            const ac = new AbortController();
            const res = await fetch(`http://127.0.0.1:${port}/api/events`, { signal: ac.signal });
            assert.equal(res.status, 200);
            const reader = res.body!.getReader();
            const first = await reader.read();
            assert.match(decoder.decode(first.value), /: 心跳/);
            assert.equal(bus.subscriberCount, 1);

            ac.abort();
            await reader.cancel().catch(() => {});
            await waitUntil(() => bus.subscriberCount === 0);
            assert.equal(bus.subscriberCount, 0);
        }
    }
    finally {
        server.close();
        if ('closeAllConnections' in server)
            server.closeAllConnections();
    }
});
