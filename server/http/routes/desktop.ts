import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { createDesktopNative } from '../../desktop/native.js';
import { createDesktopUpdater, currentDesktopVersion } from '../../desktop/updater.js';
import { readJsonObjectBody } from '../body.js';

export function register(
    app: Hono,
    ctx: Pick<AppContext, 'host' | 'serverPort'>,
    nativeOptions?: Parameters<typeof createDesktopNative>[2]
): void {
    const native = createDesktopNative(ctx.host, currentDesktopVersion, nativeOptions);
    const updater = createDesktopUpdater(native);
    const localOrigins = ['127.0.0.1', 'localhost'].map(host => new URL(`http://${host}:${ctx.serverPort}`).origin);

    app.use('/api/desktop/*', async (c, next) => {
        const target = new URL(c.req.url);
        const authority = `${target.hostname}:${ctx.serverPort}`;
        const host = c.req.header('host')?.toLowerCase();
        const source = c.req.header('origin');
        const site = c.req.header('sec-fetch-site');
        if (!localOrigins.includes(target.origin) ||
            (host !== undefined && host !== target.host && host !== authority) ||
            (source !== undefined && source !== target.origin && source !== `http://${authority}`) ||
            (site !== undefined && site !== 'same-origin' && site !== 'none')) {
            return c.json({ error: '桌面接口只接受枝镜本机同源请求' }, 403);
        }
        c.header('Cache-Control', 'no-store');
        return next();
    });

    app.get('/api/desktop/info', async c => c.json(await native.info()));
    app.post('/api/desktop/register-shell', async c => {
        const { appBundlePath, shellPid } = await readJsonObjectBody(c.req, false, 8192);
        return c.json(await native.registerShell(appBundlePath, shellPid));
    });
    app.post('/api/desktop/pick-folder', async c => c.json({ ok: true, path: await native.pickFolder() }));
    app.post('/api/desktop/open-data-dir', async c => c.json({ ok: true, path: await native.openDataDir() }));
    app.get('/api/desktop/update/check', async c => c.json(await updater.check()));
    app.get('/api/desktop/update/status', async c => c.json(await updater.status()));
    app.post('/api/desktop/update/install', async c =>
        c.json(await updater.install(await readJsonObjectBody(c.req, true, 8192)))
    );
}
