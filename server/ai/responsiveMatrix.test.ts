import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { HttpError } from '../http/errors.js';
import { InstancePool } from '../runner/pool.js';
import { ConfigStore } from '../store/configStore.js';
import type { RepoSessionData, ResponsiveMatrixRequest } from '../types.js';
import { DEFAULT_RESPONSIVE_VIEWPORTS, runResponsiveMatrix, type AnnotateCellFn } from './responsiveMatrix.js';

const repo = '/matrix-fixture';
const refs = { baseRef: 'feature/base', targetRef: '__working__' };
const annotateFixture: AnnotateCellFn = async (_repo, _pool, _store, input, progress) => {
    const { baseRef, targetRef, route, width, height } = input;
    assert.ok(route && width && height);
    progress('正在采集基础版本');
    const viewport = { width, height };
    const cacheKey = '0123456789abcdef';
    const prefix = `/api/assets/cache/abcdef012345/${cacheKey}`;
    return {
        cacheKey, cached: !input.forceRefresh, aiPowered: false, baseRef, baseSha: 'abcdef0', targetRef, targetSha: '1234567',
        route, viewport, imageSize: viewport, baseImageUrl: `${prefix}/base.png`, targetImageUrl: `${prefix}/target.png`,
        diffImageUrl: `${prefix}/diff.png`, annotatedImageUrl: `${prefix}/annotated.png`, totalDiffRatio: 0,
        summary: '两版画面一致', highlights: [], regions: [], changedFiles: [], createdAt: '2026-01-01T00:00:00.000Z'
    };
};

function fixture(t: TestContext, defaultRoute?: string) {
    const pool = new InstancePool();
    const store = new ConfigStore();
    const config = t.mock.method(store, 'public', async () => ({ repoConfig: { defaultRoute } }));
    const annotate = t.mock.fn(annotateFixture);
    const messages: string[] = [];
    const run = (input: Partial<ResponsiveMatrixRequest>, session?: RepoSessionData | null) =>
        runResponsiveMatrix(repo, pool, store, input, message => messages.push(message), session, annotate);
    return { run, pool, store, config, annotate, messages };
}

test('默认路由和三种视口逐格透传引用、刷新标记及仓库会话，仅上报矩阵进度', async t => {
    const route = '/orders';
    const f = fixture(t, route);
    const session: RepoSessionData = {
        cookies: { theme: 'dark' }, localStorage: { tab: 'orders' }, sessionStorage: {}, updatedAt: '2026-01-01T00:00:00.000Z'
    };
    const result = await f.run({ baseRef: ' feature/base ', targetRef: ' __working__ ', forceRefresh: true }, session);
    const expectedViewports = [
        { id: 'mobile', label: '手机 375×812', width: 375, height: 812 },
        { id: 'tablet', label: '平板 768×1024', width: 768, height: 1024 },
        { id: 'desktop', label: '桌面 1440×900', width: 1440, height: 900 }
    ];
    assert.equal(f.config.mock.callCount(), 1);
    assert.equal(result.baseRef, refs.baseRef);
    assert.equal(result.targetRef, refs.targetRef);
    assert.deepEqual(result.routes, [route]);
    assert.deepEqual(DEFAULT_RESPONSIVE_VIEWPORTS, expectedViewports);
    assert.deepEqual(result.viewports, expectedViewports);
    assert.equal(new Date(result.createdAt).toISOString(), result.createdAt);
    assert.equal(f.annotate.mock.callCount(), 3);
    assert.equal(result.cells.length, 3);
    for (const [index, viewport] of expectedViewports.entries()) {
        const call = f.annotate.mock.calls[index];
        const [cellRepo, pool, store, input, , cellSession] = call.arguments;
        assert.equal(cellRepo, repo);
        assert.equal(pool, f.pool);
        assert.equal(store, f.store);
        assert.equal(cellSession, session);
        assert.deepEqual(input, { ...refs, route, width: viewport.width, height: viewport.height, forceRefresh: true });
        assert.deepEqual(result.cells[index], { route, viewport, status: 'ok', annotation: await call.result });
    }
    assert.deepEqual(f.messages, [
        '响应式矩阵 1/3：/orders · 手机 375×812', '响应式矩阵 2/3：/orders · 平板 768×1024', '响应式矩阵 3/3：/orders · 桌面 1440×900'
    ]);
});

test('12 格最多同时采集三格，完成顺序不影响结果顺序', async t => {
    const f = fixture(t);
    const completed: number[] = [];
    let active = 0, peak = 0;
    let releaseFirst!: () => void;
    const first = new Promise<void>(resolve => { releaseFirst = resolve; });
    f.annotate.mock.mockImplementation(async (...args) => {
        const call = f.annotate.mock.callCount();
        peak = Math.max(peak, ++active);
        if (call === 0) await first;
        const annotation = await annotateFixture(...args);
        completed.push(call);
        active--;
        if (call === 2) releaseFirst();
        return annotation;
    });
    const routes = ['/search?q=中文', '/orders', '/'];
    const viewports = [
        { id: 'x'.repeat(32), label: '自定义', width: 240, height: 2560 },
        ...DEFAULT_RESPONSIVE_VIEWPORTS
    ];
    const result = await f.run({ ...refs, routes: [routes[0], routes[1], routes[0], routes[2]], viewports });
    assert.equal(f.config.mock.callCount(), 0);
    assert.deepEqual(result.routes, routes);
    assert.deepEqual(result.viewports, viewports);
    assert.deepEqual(result.cells.map(cell => [cell.route, cell.viewport.id, cell.status]),
        routes.flatMap(route => viewports.map(viewport => [route, viewport.id, 'ok'])));
    assert.deepEqual(f.annotate.mock.calls.map(call => call.arguments[3]), routes.flatMap(route =>
        viewports.map(({ width, height }) => ({ ...refs, route, width, height, forceRefresh: false }))));
    assert.equal(peak, 3);
    assert.equal(completed.length, 12);
    assert.ok(completed.indexOf(2) < completed.indexOf(0));
});

test('任一入参无效都在首次抓图前抛出 HTTP 400', async t => {
    const f = fixture(t);
    const mobile = DEFAULT_RESPONSIVE_VIEWPORTS[0];
    const invalid: Array<[Record<string, unknown>, RegExp]> = [
        [{ baseRef: '' }, /baseRef/], [{ baseRef: '  ' }, /baseRef/], [{ targetRef: null }, /targetRef/],
        [{ targetRef: '' }, /targetRef/], [{ baseRef: '--help' }, /无效的 Git 引用/], [{ targetRef: 'main~1' }, /无效的 Git 引用/],
        [{ forceRefresh: 'false' }, /forceRefresh.*布尔/], [{ forceRefresh: null }, /forceRefresh.*布尔/],
        [{ routes: '/' }, /数组/], [{ routes: null }, /数组/], [{ routes: [] }, /1 到 6/],
        [{ routes: Array.from({ length: 7 }, (_, i) => `/${i}`) }, /1 到 6/],
        ...['', ' ', 2, 'bad', '//other', '/a//b', '/?to=https://other', '/a\\b', '/a\n', '/a\x7f']
            .map((route): [Record<string, unknown>, RegExp] => [{ routes: ['/', route] }, /路由/]),
        [{ viewports: {} }, /数组/], [{ viewports: null }, /数组/], [{ viewports: [] }, /1 到 4/],
        [{ viewports: Array(5).fill(mobile) }, /1 到 4/],
        ...[null, [], new Date()].map((spec): [Record<string, unknown>, RegExp] => [{ viewports: [mobile, spec] }, /普通对象/]),
        [{ viewports: [{ ...mobile, id: '' }] }, /id/], [{ viewports: [{ ...mobile, id: 'x'.repeat(33) }] }, /id/],
        [{ viewports: [{ ...mobile, id: 'a/b' }] }, /id/], [{ viewports: [{ ...mobile, label: '  ' }] }, /label/],
        [{ viewports: [{ ...mobile, label: 1 }] }, /label/],
        ...[{ width: 239 }, { height: 2561 }, { width: 240.5 }, { height: '812' }].map(
            (size): [Record<string, unknown>, RegExp] => [{ viewports: [mobile, { ...mobile, ...size }] }, /宽高/]),
        [{ routes: ['/1', '/2', '/3', '/4', '/5'] }, /^单次响应式矩阵最多支持 12 个组合（路由数 × 视口数）$/]
    ];
    for (const [patch, message] of invalid) {
        await assert.rejects(f.run({ ...refs, routes: ['/'], ...patch }), error => {
            assert.ok(error instanceof HttpError);
            assert.equal(error.status, 400);
            assert.match(error.message, message);
            return true;
        });
    }
    assert.equal(f.annotate.mock.callCount(), 0);
    assert.deepEqual(f.messages, []);
});

test('无配置时使用根路由，第二格抓图失败后第三格仍返回完整批注', async t => {
    const f = fixture(t);
    const detail = '平板预览启动失败';
    f.annotate.mock.mockImplementationOnce(async () => { throw new Error(detail); }, 1);
    const result = await f.run(refs);
    assert.deepEqual(result.routes, ['/']);
    assert.equal(f.annotate.mock.callCount(), 3);
    const [first, , third] = f.annotate.mock.calls;
    const [mobile, tablet, desktop] = DEFAULT_RESPONSIVE_VIEWPORTS;
    assert.deepEqual(result.cells, [
        { route: '/', viewport: mobile, status: 'ok', annotation: await first.result },
        { route: '/', viewport: tablet, status: 'error', error: detail },
        { route: '/', viewport: desktop, status: 'ok', annotation: await third.result }
    ]);
    assert.equal(f.messages[2], '响应式矩阵 3/3：/ · 桌面 1440×900');
});
