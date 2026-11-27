import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { repoHash } from '../../git/tree.js';
import { validateAutoLoginPath } from '../../store/configStore.js';
import { readJsonObjectBody } from '../body.js';
import { HttpError } from '../errors.js';

async function extractToken(response: Response, tokenPath: string): Promise<string> {
    let value: unknown;
    try { value = await response.json(); }
    catch { throw new HttpError(400, '登录接口未返回合法 JSON'); }
    for (const key of tokenPath.split('.')) {
        value = value && typeof value === 'object' && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
    }
    if (typeof value !== 'string' || !value) throw new HttpError(400, '登录响应中未找到配置的 Token');
    return value;
}

export function register(app: Hono, ctx: AppContext): void {
    app.get('/api/repo/session', async (c) => {
        const r = await ctx.repo();
        const hash = repoHash(r);
        const [hasSession, session] = await Promise.all([
            ctx.sessionStore.hasSession(hash),
            ctx.sessionStore.get(hash)
        ]);
        return c.json({ hasSession, session });
    });
    app.post('/api/repo/session', async (c) => {
        const r = await ctx.repo();
        const body = await c.req.json().catch(() => ({}));
        const hash = repoHash(r);
        const session = await ctx.sessionStore.mergeStorage(hash, {
            localStorage: body.localStorage,
            sessionStorage: body.sessionStorage,
            cookies: body.cookies
        });
        return c.json({ hasSession: await ctx.sessionStore.hasSession(hash), session });
    });
    app.delete('/api/repo/session', async (c) => {
        const r = await ctx.repo();
        await ctx.sessionStore.clear(repoHash(r));
        return c.json({ hasSession: false });
    });
    app.post('/api/repo/session/auto-login', async (c) => {
        const origin = c.req.header('origin');
        if (origin && !ctx.pool.getAllowedParentOrigins().includes(origin)) throw new HttpError(403, '仅允许从枝镜工作台发起自动登录');
        const { ref } = await readJsonObjectBody(c.req, true);
        if (ref !== undefined && typeof ref !== 'string') throw new HttpError(400, '分支必须为字符串');
        const repo = await ctx.repo();
        const login = (await ctx.store.read()).repoConfigs[repo]?.auth?.autoLogin;
        if (!login) throw new HttpError(400, '请先配置测试账号的自动登录接口');
        validateAutoLoginPath(login.url);
        const available = ref === undefined ? ctx.pool.instances.values() : [ctx.pool.instances.get(ref)];
        const inst = Array.from(available).find(i => i?.status === 'ready' && i.upstreamPort);
        if (!inst) throw new HttpError(409, '请先启动对应分支的预览实例');

        const endpoint = `http://127.0.0.1:${inst.upstreamPort}${login.url}`;
        const response = await fetch(endpoint, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json' },
            body: login.bodyJson, signal: AbortSignal.timeout(15000) }).catch(() => { throw new HttpError(400, '无法连接预览实例的登录接口'); });
        if (!response.ok) {
            await response.body?.cancel();
            throw new HttpError(400, `自动登录失败，接口返回 HTTP ${response.status}`);
        }
        const storage: Record<string, string> = login.tokenPath
            ? { [login.storageKey || 'token']: await extractToken(response, login.tokenPath) } : {};
        if (!login.tokenPath) await response.body?.cancel();
        const hash = repoHash(repo);
        const { cookieNames } = await ctx.sessionStore.captureSetCookies(hash, response.headers.getSetCookie(), storage);
        const hasSession = await ctx.sessionStore.hasSession(hash);
        ctx.emit('session:update', { repoHash: hash, hasSession, cookieNames });
        return c.json({ ok: true, hasSession, capturedCookies: cookieNames, capturedStorageKeys: Object.keys(storage) });
    });
}
