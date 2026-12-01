import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createRepoLock } from '../core/repoLock.js';
import { assertStringMap } from '../core/input.js';
import { dataHome, writePrivateJson } from '../store/configStore.js';
import type { RepoSessionData } from '../types.js';

const emptySession = (): RepoSessionData => ({
    cookies: {},
    localStorage: {},
    sessionStorage: {},
    updatedAt: new Date(0).toISOString()
});

type StorageInput = Partial<Record<'cookies' | 'localStorage' | 'sessionStorage', unknown>>;

function mergeEntries(previous: Record<string, string>, input?: Record<string, string>) {
    const changes = Object.entries(input ?? {}).filter(([key, value]) => previous[key] !== value);
    return changes.length ? { ...previous, ...Object.fromEntries(changes) } : previous;
}

function parseSetCookies(headers: string | string[]) {
    const updates = new Map<string, string | null>();
    for (const header of Array.isArray(headers) ? headers : [headers]) {
        const pair = header.split(';', 1)[0];
        const eq = pair.indexOf('=');
        if (eq <= 0) continue;
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        const age = /;\s*max-age\s*=\s*(-?\d+)/i.exec(header);
        const expires = /;\s*expires\s*=\s*([^;]+)/i.exec(header);
        const expired = age ? Number(age[1]) <= 0 : expires && Date.parse(expires[1]) <= Date.now();
        updates.set(name, expired || !value ? null : value);
    }
    return updates;
}

export class RepoSessionStore {
    private cache = new Map<string, RepoSessionData>();
    private locked = createRepoLock(file => file);

    private filePath(hash: string) {
        return path.resolve(dataHome(), 'sessions', `${hash}.json`);
    }

    private cached(file: string) {
        const hit = this.cache.get(file);
        if (hit) {
            this.cache.delete(file);
            this.cache.set(file, hit);
        }
        return hit;
    }

    private remember(file: string, data: RepoSessionData) {
        this.cache.delete(file);
        this.cache.set(file, data);
        if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value!);
        return data;
    }

    private async read(file: string): Promise<RepoSessionData> {
        const hit = this.cached(file);
        if (hit) return hit;
        let data = emptySession();
        try {
            const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<RepoSessionData>;
            data = {
                cookies: parsed.cookies && typeof parsed.cookies === 'object' ? parsed.cookies : {},
                localStorage: parsed.localStorage && typeof parsed.localStorage === 'object' ? parsed.localStorage : {},
                sessionStorage: parsed.sessionStorage && typeof parsed.sessionStorage === 'object' ? parsed.sessionStorage : {},
                updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : data.updatedAt
            };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('无法读取仓库会话');
        }
        return this.remember(file, data);
    }

    get(hash: string) {
        const file = this.filePath(hash);
        const hit = this.cached(file);
        return hit ? Promise.resolve(hit) : this.locked(file, () => this.read(file));
    }

    private async persist(file: string, data: RepoSessionData) {
        data.updatedAt = new Date().toISOString();
        await writePrivateJson(file, data);
        return this.remember(file, data);
    }

    // 自动登录可在同一次落盘中写入响应 Cookie 和 Token，两个预览实例共享同一仓库锁。
    async captureSetCookies(hash: string, headers: string | string[] | undefined, storage?: Record<string, string>): Promise<{ changed: boolean; cookieNames: string[] }> {
        if (!headers && !storage) return { changed: false, cookieNames: [] };
        const file = this.filePath(hash);
        return this.locked(file, async () => {
            const data = await this.read(file);
            const cookies = new Map(Object.entries(data.cookies));
            const cookieNames: string[] = [];
            for (const [name, value] of parseSetCookies(headers ?? [])) {
                if ((cookies.get(name) ?? null) === value) continue;
                if (value === null) cookies.delete(name);
                else cookies.set(name, value);
                cookieNames.push(name);
            }
            const localStorage = mergeEntries(data.localStorage, storage);
            const changed = cookieNames.length > 0 || localStorage !== data.localStorage;
            if (changed) await this.persist(file, { ...data, cookies: Object.fromEntries(cookies), localStorage });
            return { changed, cookieNames };
        });
    }

    mergeStorage(hash: string, input: StorageInput): Promise<RepoSessionData> {
        const file = this.filePath(hash);
        return this.locked(file, async () => {
            const data = await this.read(file);
            const next = { ...data };
            let changed = false;
            for (const field of ['localStorage', 'sessionStorage', 'cookies'] as const) {
                const entries = input[field];
                if (entries === undefined) continue;
                assertStringMap(entries, `会话数据中的 ${field}`);
                next[field] = mergeEntries(data[field], entries);
                if (next[field] !== data[field]) changed = true;
            }
            return changed ? this.persist(file, next) : data;
        });
    }

    clear(hash: string): Promise<void> {
        const file = this.filePath(hash);
        return this.locked(file, async () => {
            await fs.rm(file, { force: true });
            this.remember(file, emptySession());
        });
    }

    async hasSession(hash: string): Promise<boolean> {
        const data = await this.get(hash);
        return [data.cookies, data.localStorage, data.sessionStorage].some(entries => Object.keys(entries).length > 0);
    }

    buildCookieHeader(data: RepoSessionData, existingCookieHeader = '', presetCookies?: Record<string, string>): string | undefined {
        const merged = new Map<string, string>();
        for (const part of existingCookieHeader.split(';')) {
            const eq = part.indexOf('=');
            if (eq > 0) merged.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
        }
        for (const [key, value] of Object.entries({ ...presetCookies, ...data.cookies })) merged.set(key, value);
        return [...merged].map(([key, value]) => `${key}=${value}`).join('; ') || undefined;
    }
}
