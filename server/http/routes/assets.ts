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
            const file = path.join(dataHome(), kind, hash, folder, filename);
            const stat = await fs.stat(file);
            if (!stat.isFile()) return c.notFound();
            const tag = `"${stat.mtimeMs}-${stat.size}"`;
            const headers = { ETag: `W/${tag}`, 'Cache-Control': 'no-cache' };
            if (c.req.header('If-None-Match')?.split(',').some(value => {
                const candidate = value.trim();
                return candidate === '*' || candidate.replace(/^W\//, '') === tag;
            })) return c.body(null, 304, headers);
            return c.body(await fs.readFile(file), 200, { ...headers, 'Content-Type': 'image/png' });
        }
        catch {
            return c.notFound();
        }
    });
}
