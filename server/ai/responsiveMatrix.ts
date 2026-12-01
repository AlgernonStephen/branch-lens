import { validRef } from '../git/tree.js';
import { parseOptionalBoolean } from '../http/body.js';
import { HttpError } from '../http/errors.js';
import type { InstancePool } from '../runner/pool.js';
import type { ConfigStore } from '../store/configStore.js';
import type {
    RepoSessionData, ResponsiveMatrixCell, ResponsiveMatrixRequest, ResponsiveMatrixResult, ResponsiveViewportSpec
} from '../types.js';
import { annotate } from './annotate.js';

export const DEFAULT_RESPONSIVE_VIEWPORTS: ResponsiveViewportSpec[] = [
    { id: 'mobile', label: '手机 375×812', width: 375, height: 812 },
    { id: 'tablet', label: '平板 768×1024', width: 768, height: 1024 },
    { id: 'desktop', label: '桌面 1440×900', width: 1440, height: 900 }
];

export type AnnotateCellFn = typeof annotate;

function parseRef(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new HttpError(400, `${field} 必须为非空字符串`);
    }
    const ref = value.trim();
    if (ref !== '__working__') {
        try {
            validRef(ref);
        } catch (error) {
            throw new HttpError(400, (error as Error).message);
        }
    }
    return ref;
}

function parseRoutes(value: unknown): string[] {
    if (!Array.isArray(value) || value.length < 1 || value.length > 6) {
        throw new HttpError(400, 'routes 必须是包含 1 到 6 条路由的数组');
    }
    const routes = new Set<string>();
    for (const route of value) {
        if (typeof route !== 'string' || !route.startsWith('/') || route.includes('//') || /[\\\p{Cc}]/u.test(route)) {
            throw new HttpError(400, '路由必须以单个 / 开头，且不能包含双斜杠、反斜杠或控制字符');
        }
        routes.add(route);
    }
    return [...routes];
}

function parseViewports(value: unknown): ResponsiveViewportSpec[] {
    if (value === undefined) return [...DEFAULT_RESPONSIVE_VIEWPORTS];
    if (!Array.isArray(value) || value.length < 1 || value.length > 4) {
        throw new HttpError(400, 'viewports 必须是包含 1 到 4 个视口的数组');
    }
    return Array.from(value, (spec, index) => {
        const field = `第 ${index + 1} 个视口`;
        if (!spec || typeof spec !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(spec))) {
            throw new HttpError(400, `${field}必须为普通对象`);
        }
        const { id, label, width, height } = spec;
        if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(id)) {
            throw new HttpError(400, `${field}的 id 必须由 1 到 32 个英文字母、数字、下划线或连字符组成`);
        }
        if (typeof label !== 'string' || !label.trim()) {
            throw new HttpError(400, `${field}的 label 必须为非空字符串`);
        }
        if (![width, height].every(size => Number.isInteger(size) && size >= 240 && size <= 2560)) {
            throw new HttpError(400, `${field}的宽高必须为 240 到 2560 之间的整数`);
        }
        return { id, label, width, height };
    });
}

export async function runResponsiveMatrix(
    repo: string,
    pool: InstancePool,
    store: ConfigStore,
    input: Partial<ResponsiveMatrixRequest>,
    progress: (message: string) => void,
    session?: RepoSessionData | null,
    annotateFn: AnnotateCellFn = annotate
): Promise<ResponsiveMatrixResult> {
    const baseRef = parseRef(input.baseRef, 'baseRef');
    const targetRef = parseRef(input.targetRef, 'targetRef');
    const forceRefresh = parseOptionalBoolean(input.forceRefresh, 'forceRefresh');
    const routes = parseRoutes(input.routes === undefined ? [(await store.public()).repoConfig.defaultRoute || '/'] : input.routes);
    const viewports = parseViewports(input.viewports);
    const total = routes.length * viewports.length;
    if (total > 12) {
        throw new HttpError(400, '单次响应式矩阵最多支持 12 个组合（路由数 × 视口数）');
    }

    const cells = new Array<ResponsiveMatrixCell>(total);
    let next = 0;
    async function worker() {
        while (next < total) {
            const index = next++;
            const route = routes[Math.floor(index / viewports.length)];
            const viewport = viewports[index % viewports.length];
            progress(`响应式矩阵 ${index + 1}/${total}：${route} · ${viewport.label}`);
            try {
                const annotation = await annotateFn(repo, pool, store, {
                    baseRef, targetRef, route, width: viewport.width, height: viewport.height, forceRefresh
                }, () => {}, session);
                cells[index] = { route, viewport, status: 'ok', annotation };
            } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                cells[index] = { route, viewport, status: 'error', error: detail };
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(3, total) }, worker));
    return { baseRef, targetRef, routes, viewports, cells, createdAt: new Date().toISOString() };
}
