import type { Hono } from 'hono';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AppContext } from '../../context.js';
import { dataHome } from '../../store/configStore.js';

export function register(app: Hono, _ctx: AppContext): void {
    app.get('/api/assets/:kind/:hash/:folder/:filename', async (c) => {
        const { kind, hash, folder, filename } = c.req.param();
        if (!['cache', 'snapshots'].includes(kind) || !/^[a-f0-9]{12}$/.test(hash) || !/^[a-zA-Z0-9_-]+$/.test(folder) || !['base.png', 'target.png', 'diff.png', 'annotated.png', 'thumbnail.png'].includes(filename))
            return c.notFound();
        try {
            const data = await fs.readFile(path.join(dataHome(), kind, hash, folder, filename));
            return c.body(data, 200, { 'Content-Type': 'image/png' });
        }
        catch {
            return c.notFound();
        }
    });
}
