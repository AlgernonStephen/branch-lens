import type { RateLimiter, RateLimitNamespace } from './types';

const TEN_MINUTES = 10 * 60 * 1000;
const HOUR = 6 * TEN_MINUTES;

interface AttemptStore {
    read(key: string): number[];
    write(key: string, attempts: number[], now: number): void;
    prune(before: number): void;
}

function slidingWindow(store: AttemptStore): RateLimiter {
    let nextCleanup = -Infinity;
    return {
        consume(key, now) {
            if (now >= nextCleanup) {
                store.prune(now - HOUR);
                nextCleanup = now + TEN_MINUTES;
            }

            const attempts = store.read(key).filter(attempt => attempt > now - HOUR);
            const hourReset = (attempts.at(-15) ?? -Infinity) + HOUR;
            const shortReset = (attempts.at(-5) ?? -Infinity) + TEN_MINUTES;
            const retryAt = Math.max(hourReset, shortReset);
            if (retryAt > now) return Math.ceil((retryAt - now) / 1000);

            attempts.push(now);
            store.write(key, attempts, now);
            return 0;
        },
    };
}

export function createMemoryRateLimiter(): RateLimiter {
    const entries = new Map<string, number[]>();
    return slidingWindow({
        read: key => entries.get(key) ?? [],
        write: (key, attempts) => { entries.set(key, attempts); },
        prune: before => {
            for (const [key, attempts] of entries) {
                if (attempts[attempts.length - 1] <= before) entries.delete(key);
            }
        },
    });
}

interface RateLimitState {
    storage: {
        sql: {
            exec<Row>(query: string, ...bindings: Array<string | number>): { toArray(): Row[] };
        };
    };
}

export class FeedbackRateLimit {
    private readonly limiter: RateLimiter;

    constructor({ storage: { sql } }: RateLimitState) {
        sql.exec(`CREATE TABLE IF NOT EXISTS attempts (
            key TEXT PRIMARY KEY,
            timestamps TEXT NOT NULL,
            last_attempt INTEGER NOT NULL
        )`);

        this.limiter = slidingWindow({
            read: key => {
                const [row] = sql.exec<{ timestamps: string }>('SELECT timestamps FROM attempts WHERE key = ?', key).toArray();
                return row ? JSON.parse(row.timestamps) : [];
            },
            write: (key, attempts, now) => {
                sql.exec(`INSERT INTO attempts (key, timestamps, last_attempt) VALUES (?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET timestamps = excluded.timestamps, last_attempt = excluded.last_attempt`,
                key, JSON.stringify(attempts), now);
            },
            prune: before => { sql.exec('DELETE FROM attempts WHERE last_attempt <= ?', before); },
        });
    }

    async fetch(request: Request): Promise<Response> {
        const key = await request.text();
        // 从读到写均为同步操作，同一个对象上的并发请求不会交叉更新计数。
        return Response.json(this.limiter.consume(key, Date.now()));
    }
}

export async function consumeGlobalLimit(namespace: RateLimitNamespace, ip: string): Promise<number> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip));
    const key = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    // 同一个 IP 始终落在同一分片，存储键使用 IP 哈希值。
    const shard = namespace.getByName(key.slice(0, 2));
    const response = await shard.fetch('https://rate-limit.internal/consume', { method: 'POST', body: key });
    if (!response.ok) throw new Error('限流服务请求失败。');
    return response.json();
}
