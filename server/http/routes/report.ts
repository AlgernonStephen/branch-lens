import type { Hono } from 'hono';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { buildVisualDiffReport } from '../../report/visualDiffReport.js';
import { parseBody, readJsonObjectBody } from '../body.js';
import { compareRefs, spotlightSpots } from '../spotlightBody.js';

const viewport = {
    width: z.number().int().min(100).max(4096),
    height: z.number().int().min(100).max(4096)
};

const request = z.strictObject({
    ...compareRefs,
    route: z.string().trim().min(1).max(2048).regex(/^(?!\/\/)[^\\\x00-\x20]+$/).refine(value => !/^[a-z][a-z\d+.-]*:/i.test(value)).optional(),
    viewport: z.strictObject(viewport).optional(),
    annotationCacheKey: z.string().optional(),
    spots: spotlightSpots.refine(spots => spots.every(({ elementA, elementB }) => [elementA, elementB].every(element =>
        !element || (element.w ?? 1) > 0 && (element.h ?? 1) > 0))).optional(),
    domViewport: z.strictObject({ ...viewport, scrollHeight: z.number().int().positive().optional() }).optional(),
    enrichWithAi: z.boolean().optional(),
    saveArtifact: z.boolean().optional(),
    includeScreenshots: z.boolean().optional()
});

export function register(app: Hono, ctx: AppContext): void {
    app.post('/api/report/visual-diff-html', async c => {
        const input = parseBody(request, await readJsonObjectBody(c.req));
        return c.json(await buildVisualDiffReport(await ctx.repo(), input, ctx));
    });
}
