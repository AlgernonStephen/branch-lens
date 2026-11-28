import type { SseEventPayload } from '../types.js';

export type BusEvent = SseEventPayload;

export interface EventBus {
    emit(e: BusEvent): void;
    subscribe(fn: (e: BusEvent) => void): () => void;
    readonly subscriberCount: number;
}

interface Subscription {
    fn: (e: BusEvent) => void;
}

export function createEventBus(onEmit?: (event: BusEvent) => void): EventBus {
    const subscribers = new Set<Subscription>();

    return {
        emit(e: BusEvent) {
            onEmit?.(e);
            for (const sub of [...subscribers]) {
                try {
                    sub.fn(e);
                }
                catch {
                    // 单个订阅者异常不影响其他订阅者接收事件
                }
            }
        },
        subscribe(fn: (e: BusEvent) => void) {
            const sub: Subscription = { fn };
            subscribers.add(sub);
            let active = true;
            return () => {
                if (!active)
                    return;
                active = false;
                subscribers.delete(sub);
            };
        },
        get subscriberCount() {
            return subscribers.size;
        }
    };
}
