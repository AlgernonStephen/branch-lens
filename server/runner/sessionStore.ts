import path from 'node:path';
import { promises as fs } from 'node:fs';
import { dataHome } from '../store/configStore.js';
import type { RepoSessionData } from '../types.js';

const emptySession = (): RepoSessionData => ({
    cookies: {},
    localStorage: {},
    sessionStorage: {},
    updatedAt: new Date(0).toISOString()
});

export class RepoSessionStore {
    private cache = new Map<string, RepoSessionData>();

    private filePath(hash: string) {
        return path.join(dataHome(), 'sessions', `${hash}.json`);
    }

    async get(hash: string): Promise<RepoSessionData> {
        const hit = this.cache.get(hash);
        if (hit) return hit;
        try {
            const parsed = JSON.parse(await fs.readFile(this.filePath(hash), 'utf8')) as Partial<RepoSessionData>;
            const data: RepoSessionData = {
                cookies: parsed.cookies && typeof parsed.cookies === 'object' ? parsed.cookies : {},
                localStorage: parsed.localStorage && typeof parsed.localStorage === 'object' ? parsed.localStorage : {},
                sessionStorage: parsed.sessionStorage && typeof parsed.sessionStorage === 'object' ? parsed.sessionStorage : {},
                updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString()
            };
            this.cache.set(hash, data);
            return data;
        }
        catch {
            const fresh = emptySession();
            this.cache.set(hash, fresh);
            return fresh;
        }
    }

    private async persist(hash: string, data: RepoSessionData) {
        data.updatedAt = new Date().toISOString();
        this.cache.set(hash, data);
        const file = this.filePath(hash);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600 });
    }

    async captureSetCookies(hash: string, setCookieHeaders: string | string[] | undefined) {
        if (!setCookieHeaders) return;
        const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
        const data = await this.get(hash);
        let changed = false;
        for (const raw of list) {
            const pair = raw.split(';')[0]?.trim();
            if (!pair) continue;
            const eq = pair.indexOf('=');
            if (eq <= 0) continue;
            const name = pair.slice(0, eq).trim();
            const val = pair.slice(eq + 1).trim();
            const isExpired = /max-age\s*=\s*0\b/i.test(raw) || /expires=.*1970/i.test(raw);
            if (isExpired || val === '') {
                if (name in data.cookies) {
                    delete data.cookies[name];
                    changed = true;
                }
            }
            else if (data.cookies[name] !== val) {
                data.cookies[name] = val;
                changed = true;
            }
        }
        if (changed) {
            await this.persist(hash, data);
        }
    }

    async mergeStorage(hash: string, input: {
        localStorage?: Record<string, string>;
        sessionStorage?: Record<string, string>;
        cookies?: Record<string, string>;
    }): Promise<RepoSessionData> {
        const data = await this.get(hash);
        let changed = false;
        if (input.localStorage) {
            for (const [k, v] of Object.entries(input.localStorage)) {
                if (typeof v === 'string' && data.localStorage[k] !== v) {
                    data.localStorage[k] = v;
                    changed = true;
                }
            }
        }
        if (input.sessionStorage) {
            for (const [k, v] of Object.entries(input.sessionStorage)) {
                if (typeof v === 'string' && data.sessionStorage[k] !== v) {
                    data.sessionStorage[k] = v;
                    changed = true;
                }
            }
        }
        if (input.cookies) {
            for (const [k, v] of Object.entries(input.cookies)) {
                if (typeof v === 'string' && data.cookies[k] !== v) {
                    data.cookies[k] = v;
                    changed = true;
                }
            }
        }
        if (changed) {
            await this.persist(hash, data);
        }
        return data;
    }

    async clear(hash: string): Promise<void> {
        this.cache.set(hash, emptySession());
        try {
            await fs.unlink(this.filePath(hash));
        }
        catch {
        }
    }

    async hasSession(hash: string): Promise<boolean> {
        const data = await this.get(hash);
        return (
            Object.keys(data.cookies).length > 0 ||
            Object.keys(data.localStorage).length > 0 ||
            Object.keys(data.sessionStorage).length > 0
        );
    }

    buildCookieHeader(data: RepoSessionData, existingCookieHeader?: string): string | undefined {
        const merged = new Map<string, string>();
        for (const [k, v] of Object.entries(data.cookies)) {
            merged.set(k, v);
        }
        if (existingCookieHeader) {
            for (const part of existingCookieHeader.split(';')) {
                const trimmed = part.trim();
                const eq = trimmed.indexOf('=');
                if (eq > 0) {
                    merged.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
                }
            }
        }
        if (merged.size === 0) return undefined;
        return [...merged.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }
}
