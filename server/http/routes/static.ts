import type { Hono } from 'hono';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppContext } from '../../context.js';

async function resolveWebRoot(overrideDir?: string): Promise<string> {
    if (overrideDir)
        return path.resolve(overrideDir);
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    const bundled = path.resolve(moduleDir, 'web');
    try {
        await fs.access(bundled);
        return bundled;
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
            throw error;
        return path.resolve(moduleDir, '../../../dist/web');
    }
}

const webRoots = new Map<string, Promise<string>>();

function webRoot(overrideDir?: string) {
    const key = overrideDir ? path.resolve(overrideDir) : '';
    const hit = webRoots.get(key);
    if (hit) return hit;
    const result = resolveWebRoot(key).catch(error => {
        webRoots.delete(key);
        throw error;
    });
    webRoots.set(key, result);
    return result;
}

export function register(app: Hono, ctx: AppContext): void {
    app.get('*', async (c) => {
        if (c.req.path.startsWith('/api/'))
            return c.notFound();
        const root = await webRoot(ctx.webRootDir), relative = c.req.path === '/' ? 'index.html' : c.req.path.slice(1), candidate = path.resolve(root, relative);
        if (!candidate.startsWith(root + path.sep))
            return c.notFound();
        try {
            let file = candidate;
            try {
                await fs.access(file);
            }
            catch {
                file = path.join(root, 'index.html');
            }
            const data = await fs.readFile(file);
            const ext = path.extname(file);
            if (ext === '.html') {
                c.header('Cache-Control', 'no-cache');
                c.header('Content-Security-Policy', ["frame-ancestors 'self'", ...ctx.allowedParentOrigins].join(' '));
            } else if (file.startsWith(path.join(root, 'assets') + path.sep) && /-[\w-]{8}\.[^.]+$/.test(path.basename(file))) {
                c.header('Cache-Control', 'public, max-age=31536000, immutable');
            }
            return c.body(data, 200, { 'Content-Type': ({
                    '.html': 'text/html; charset=utf-8',
                    '.js': 'text/javascript',
                    '.css': 'text/css',
                    '.svg': 'image/svg+xml',
                    '.png': 'image/png'
                } as Record<string, string>)[ext] || 'application/octet-stream' });
        }
        catch {
            return c.notFound();
        }
    });
}
