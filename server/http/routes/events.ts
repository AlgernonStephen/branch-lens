import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { BusEvent } from '../../events/bus.js';
import type { AppContext } from '../../context.js';

export function register(app: Hono, ctx: AppContext): void {
    const serialized = new WeakMap<BusEvent, string | undefined>();
    app.get('/api/events', c => streamSSE(c, async (stream) => {
        const unsubscribe = ctx.bus.subscribe((event) => {
            let data = serialized.get(event);
            if (!serialized.has(event)) {
                data = JSON.stringify(event.data);
                serialized.set(event, data);
            }
            void stream.writeSSE({ event: event.type, data: data! }).catch(() => {
            });
        });
        let wakeAbort: (() => void) | null = null;
        const cleanup = () => {
            unsubscribe();
            wakeAbort?.();
        };
        stream.onAbort(cleanup);
        const onReqAbort = () => {
            if (!stream.closed)
                stream.abort();
        };
        c.req.raw.signal?.addEventListener('abort', onReqAbort, { once: true });
        try {
            if (c.req.raw.signal?.aborted) {
                stream.abort();
                return;
            }
            while (!stream.aborted && !c.req.raw.signal?.aborted) {
                await stream.write(': 心跳\n\n');
                if (stream.aborted || c.req.raw.signal?.aborted)
                    break;
                await new Promise<void>((resolve) => {
                    let settled = false;
                    const done = () => {
                        if (settled)
                            return;
                        settled = true;
                        clearTimeout(timer);
                        if (wakeAbort === done)
                            wakeAbort = null;
                        resolve();
                    };
                    const timer = setTimeout(done, 20000);
                    wakeAbort = done;
                    if (stream.aborted || c.req.raw.signal?.aborted)
                        done();
                });
            }
        }
        finally {
            c.req.raw.signal?.removeEventListener('abort', onReqAbort);
            cleanup();
        }
    }));
}
