import type { Hono } from 'hono';
import type { AppContext } from '../../context.js';
import { buildDoctorReport } from '../../core/doctor.js';

export function register(app: Hono, ctx: AppContext): void {
    app.get('/api/doctor', async c => c.json(await buildDoctorReport(ctx, {}, { refresh: c.req.query('refresh') === '1' })));
}
