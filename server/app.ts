import { Hono } from 'hono';
import { compress, COMPRESSIBLE_CONTENT_TYPE_REGEX } from 'hono/compress';
import { createAppContext, type AppContextOptions } from './context.js';
import { registerWriteProtection } from './http/csrf.js';
import { HttpError } from './http/errors.js';
import { register as registerConfig } from './http/routes/config.js';
import { register as registerDoctor } from './http/routes/doctor.js';
import { register as registerDesktop } from './http/routes/desktop.js';
import { register as registerHealth } from './http/routes/health.js';
import { register as registerEvents } from './http/routes/events.js';
import { register as registerRepo } from './http/routes/repo.js';
import { register as registerSession } from './http/routes/session.js';
import { register as registerInstances } from './http/routes/instances.js';
import { register as registerAnnotate } from './http/routes/annotate.js';
import { register as registerAnalysis } from './http/routes/analysis.js';
import { register as registerBranches } from './http/routes/branches.js';
import { register as registerTasks } from './http/routes/tasks.js';
import { register as registerReport } from './http/routes/report.js';
import { register as registerSnapshots } from './http/routes/snapshots.js';
import { register as registerAssets } from './http/routes/assets.js';
import { register as registerMcp } from './http/routes/mcp.js';
import { register as registerStatic } from './http/routes/static.js';

export function createApp(options: AppContextOptions) {
    const app = new Hono();
    const ctx = createAppContext(options);

    app.onError((e, c) => {
        if (e instanceof HttpError) {
            return c.json({ error: e.message, ...e.details }, e.status);
        }
        return c.json({ error: e.message || '服务器发生错误' }, 400);
    });

    app.use('*', compress({
        contentTypeFilter: type => !/^text\/event-stream\b/i.test(type) && COMPRESSIBLE_CONTENT_TYPE_REGEX.test(type)
    }));
    registerWriteProtection(app, () => ctx.allowedParentOrigins);
    registerHealth(app, ctx);
    registerDesktop(app, ctx);
    registerDoctor(app, ctx);
    registerConfig(app, ctx);
    registerEvents(app, ctx);
    registerRepo(app, ctx);
    registerSession(app, ctx);
    registerInstances(app, ctx);
    registerAnnotate(app, ctx);
    registerAnalysis(app, ctx);
    registerBranches(app, ctx);
    registerTasks(app, ctx);
    registerReport(app, ctx);
    registerSnapshots(app, ctx);
    registerAssets(app, ctx);
    registerMcp(app, ctx);
    registerStatic(app, ctx);

    return {
        app,
        pool: ctx.pool,
        store: ctx.store,
        bus: ctx.bus,
        taskStore: ctx.taskStore,
        taskRunner: ctx.taskRunner,
        closeChronicleEnrichment: ctx.closeChronicleEnrichment,
        mcpToken: ctx.mcpToken
    };
}
