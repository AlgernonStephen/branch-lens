import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { dataHome } from '../../store/configStore.js';
import { APP_VERSION } from '../../version.js';
import { readJsonObjectBody } from '../body.js';

export function register(app: Hono, ctx: AppContext): void {
    const runtime = { host: ctx.host, version: APP_VERSION, dataHome: dataHome(), port: ctx.serverPort };
    app.get('/api/config', async (c) => c.json({ ...await ctx.store.public(), ...runtime }));
    app.put('/api/config', async c => {
        const body = await readJsonObjectBody(c.req);
        const config = await ctx.store.update(body);
        if (body.ai !== undefined || body.agent !== undefined || body.repoConfig !== undefined) ctx.invalidateRepoCache();
        return c.json({ ...config, ...runtime });
    });
}
