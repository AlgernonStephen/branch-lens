import type { SseEventPayload } from '../types';
import { resolveApiUrl } from './client';

export function subscribeEvents(onEvent: (event: SseEventPayload) => void): () => void {
  let es: EventSource | null = null;
  let closed = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    if (closed) return;
    es = new EventSource(resolveApiUrl('/api/events'));
    const types: SseEventPayload['type'][] = [
      'instance:update',
      'instance:log',
      'ai:progress',
      'snapshot:update',
      'analysis:update',
      'repo:update',
      'chronicle:update',
      'session:update',
      'deps-prewarm:update',
      'task:update',
      'task:log',
    ];
    for (const type of types) {
      es.addEventListener(type, (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data);
          onEvent({ type, data: parsed });
        } catch {
          // ignore malformed event
        }
      });
    }
    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data);
        if (parsed && parsed.type) {
          onEvent(parsed as SseEventPayload);
        }
      } catch {
        // ignore heartbeat
      }
    };
    es.onerror = () => {
      es?.close();
      es = null;
      if (!closed) {
        retryTimer = setTimeout(connect, 2500);
      }
    };
  };

  connect();
  return () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    es?.close();
  };
}
