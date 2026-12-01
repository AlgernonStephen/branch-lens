import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../app.js';
import { git, getBranchDiff, getFilePatch } from '../git/tree.js';
import { ConfigStore } from '../store/configStore.js';
import { testEnv } from '../test/reportFixture.js';
import { deferred } from '../test/deferred.js';
import type { AiConfigInput, AiStreamEvent, SpotlightExplainRequest, SpotlightExplainResponse } from '../types.js';
import { cancelBackgroundFlights, runFlight } from './aiStreamFlight.js';
import type { callJsonLlmStream } from './providers.js';
import { buildLocalSpotlightExplain, clearSpotlightExplainCache, explainSpotlightBatch, explainSpotlightDiff, peekSpotlightExplainStatus } from './spotlightExplain.js';

const page = 'src/Account.tsx';
const css = 'src/共享.css';
const request: SpotlightExplainRequest = {
    baseRef: 'main', targetRef: 'target', route: '/account?tab=security', spotId: 3, kind: 'changed', label: '更新保存按钮', sideClicked: 'b',
    elementA: {
        tag: 'button', text: '保存', selector: 'section.profile > button.save', bg: 'rgb(15, 23, 42)', color: 'rgb(255, 255, 255)',
        fontSize: '14px', fontFamily: 'Arial, sans-serif', fontWeight: '400', borderRadius: '4px',
        borderColor: 'rgba(0, 0, 0, 0)', padding: '4px 8px', x: 20, y: 40, w: 72, h: 28
    },
    elementB: {
        tag: 'button', text: '保存设置', selector: 'section.profile > button.save', bg: 'rgb(255, 255, 255)', color: 'rgb(15, 23, 42)',
        fontSize: '18px', fontFamily: '"Noto Sans SC", sans-serif', fontWeight: '700', borderRadius: '8px',
        borderColor: 'rgb(255 248 232 / 50%)', padding: '8px 12px', x: 32, y: 44, w: 96, h: 36
    }
};
const aiAnswer = {
    title: '  保存设置按钮  ', summary: '更新按钮文案并调亮底色。', beforeSummary: '原版使用深色按钮，显示「保存」。',
    afterSummary: '对比版用浅色按钮显示「保存设置」。', differences: ['按钮底色由深转浅。', '按钮底色由深转浅。'],
    impact: '文案说明了保存的对象。'
};

async function fixture(t: TestContext) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-spotlight-'));
    testEnv(t, 'BRANCH_LENS_HOME', path.join(root, 'home'));
    testEnv(t, 'OPENAI_API_KEY', undefined);
    t.after(async () => {
        clearSpotlightExplainCache();
        await rm(root, { recursive: true, force: true });
    });
    const repo = path.join(root, 'repo');
    const write = async (name: string, content: string) => {
        const file = path.join(repo, name);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, content);
    };
    await write(page, 'export const button = <button className="save">保存</button>;\n');
    await write(css, '.save { background: #0f172a; font-family: Arial; }\n');
    await git(repo, 'init', '-qb', 'main');
    const snapshot = async (message: string, parent?: string) => {
        await git(repo, 'add', '.');
        const tree = await git(repo, 'write-tree');
        return git(repo, '-c', 'user.name=测试', '-c', 'user.email=test@example.invalid', 'commit-tree',
            tree, ...(parent ? ['-p', parent] : []), '-m', message);
    };
    const base = await snapshot('原版');
    await git(repo, 'update-ref', 'refs/heads/main', base);
    await write(page, 'export const button = <button className="save">保存设置</button>;\n// ' + 'x'.repeat(6000) + '\n');
    await write(css, '.save { background: #ffffff; font-family: "Noto Sans SC"; }\n');
    await write('src/Account.test.tsx', 'export const test = "保存设置 save #ffffff";\n');
    await write('server/account.ts', 'export const unrelated = "保存设置";\n');
    for (const name of ['home', 'footer', 'legal', 'aside', 'help']) await write('src/' + name + '.css', ':root { margin: 0; }\n');
    const target = await snapshot('对比版', base);
    await git(repo, 'update-ref', 'refs/heads/target', target);
    const store = new ConfigStore();
    const configure = async (ai: AiConfigInput) => store.save({ ...await store.read(), ai });
    await configure({ provider: 'openai', model: 'fixture-model', apiKey: 'fixture-key' });
    return { repo, store, configure, write, base, target };
}

test('BL-QA-11 仅通过 OPENAI_API_KEY 提供密钥也会发送焦点解读请求', async t => {
    const { repo, store, configure } = await fixture(t);
    process.env.OPENAI_API_KEY = 'env-spotlight-key';
    await configure({ provider: 'openai', model: 'fixture-model', baseUrl: 'https://ai.example/v1' });
    assert.equal((await store.read()).ai.apiKey, undefined);
    const fetch = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
        assert.equal(url, 'https://ai.example/v1/chat/completions');
        assert.equal(new Headers(init.headers).get('authorization'), 'Bearer env-spotlight-key');
        return Response.json({ choices: [{ message: { content: JSON.stringify(aiAnswer) } }] });
    });
    const result = await explainSpotlightDiff(repo, request, store);
    assert.equal(fetch.mock.callCount(), 1);
    assert.deepEqual([result.isFallback, result.provider, result.title], [false, 'openai/fixture-model', '保存设置按钮']);
});

test('REQ-035 AI 讲解使用有界源码线索，过滤路径并支持缓存和强制刷新', async t => {
    const { repo, store, configure, base, target } = await fixture(t);
    let includePaths = true;
    const requestJson = t.mock.fn(async (_ai: AiConfigInput, prompt: string, images?: Buffer[], timeout?: number) => {
        assert.deepEqual(images, []);
        assert.equal(timeout, 25000);
        assert.match(prompt, /保存设置/);
        const clues = prompt.split('源码线索：\n')[1];
        assert.ok(clues.length <= 4000);
        assert.ok((clues.match(/^文件 /gm)?.length ?? 0) <= 3);
        assert.match(clues, /文件 src\/Account\.tsx/);
        assert.match(clues, /文件 src\/共享\.css/);
        assert.match(clues, /#ffffff/);
        assert.doesNotMatch(clues, /Account\.test\.tsx|server\/account\.ts/);
        return { ...aiAnswer, ...(includePaths ? { relatedFiles: [page, '../secrets.js', 'src/missing.css', page] } : {}) };
    });
    const readDiff = t.mock.fn(getBranchDiff);
    const explain = (input: SpotlightExplainRequest = request) => explainSpotlightDiff(repo, input, store, { requestJson, readDiff });
    const result = await explain();
    assert.deepEqual(result, { ...aiAnswer, title: '保存设置按钮', differences: ['按钮底色由深转浅。'], spotId: 3,
        relatedFiles: [page], provider: 'openai/fixture-model', isFallback: false, cached: false });
    assert.deepEqual(readDiff.mock.calls[0].arguments, [repo, base, target]);
    assert.deepEqual(await explain({ ...request, sideClicked: 'a' }), { ...result, cached: true });
    assert.equal(requestJson.mock.callCount(), 1);
    assert.equal(readDiff.mock.callCount(), 1);
    includePaths = false;
    const refreshed = await explain({ ...request, refresh: true });
    assert.equal(refreshed.cached, false);
    assert.deepEqual(refreshed.relatedFiles.slice(0, 2), [page, css]);
    assert.equal(refreshed.relatedFiles.length, 5);
    assert.deepEqual(await explain(), { ...refreshed, cached: true });
    await configure({ provider: 'openai', model: 'fixture-model', apiKey: 'rotated-key' });
    assert.equal((await explain()).cached, false);
    assert.equal(requestJson.mock.callCount(), 3);
});

test('REQ-035 无密钥时本地解释文案、颜色、字体、圆角及几何变化', async t => {
    const { repo, store, configure } = await fixture(t);
    await configure({ provider: 'openai' });
    const requestJson = t.mock.fn(async () => aiAnswer);
    const result = await explainSpotlightDiff(repo, request, store, { requestJson });
    assert.equal(requestJson.mock.callCount(), 0);
    assert.equal(result.isFallback, true);
    assert.equal(result.provider, 'local-fallback');
    assert.match(result.summary, /从「保存」改为「保存设置」，同时调整了/);
    assert.match(result.beforeSummary, /原版显示「保存」按钮/);
    assert.match(result.afterSummary, /对比版显示「保存设置」按钮/);
    assert.match(result.differences.join('\n'), /背景从深蓝灰 \(#0f172a\) 调整为纯白 \(#ffffff\)/);
    for (const part of ['文字颜色从纯白', '字号从14px调整为18px', '字重从常规调整为粗体', '字体从Arial、sans-serif调整为Noto Sans SC、sans-serif',
        '圆角从4px调整为8px', '边框颜色从透明调整为暖白 (#fff8e8，不透明度 50%)', '内边距从4px 8px调整为8px 12px',
        '宽度从72px调整为96px', '高度从28px调整为36px', '横向位置从20px调整为32px', '纵向位置从40px调整为44px']) {
        assert.ok(result.differences.some(line => line.includes(part)), part);
    }
    assert.deepEqual(result.relatedFiles.slice(0, 2), [page, css]);
    assert.deepEqual(await explainSpotlightDiff(repo, request, store, { requestJson }), { ...result, cached: true });
});

test('REQ-035 本地讲解覆盖新增、移除、样式变化和快照缺失', () => {
    const added = buildLocalSpotlightExplain({ ...request, kind: 'added', elementA: null }, []);
    assert.match(added.summary, /新增了「保存设置」按钮/);
    assert.match(added.beforeSummary, /原版没有显示此区域/);
    assert.match(added.afterSummary, /「保存设置」按钮/);
    const removed = buildLocalSpotlightExplain({ ...request, kind: 'removed', elementB: null }, []);
    assert.match(removed.summary, /移除了「保存」按钮/);
    assert.match(removed.afterSummary, /对比版不再显示此区域/);
    const style = buildLocalSpotlightExplain({ ...request, kind: 'style', elementB: { ...request.elementB!, text: '保存' } }, []);
    assert.match(style.summary, /调整了背景、文字颜色、字号/);
    assert.ok(style.differences.every(line => !line.includes('文案')));
    const missing = buildLocalSpotlightExplain({ ...request, kind: 'style', elementA: null, elementB: null }, []);
    for (const result of [added, removed, style, missing]) {
        assert.equal(result.isFallback, true);
        assert.ok(result.title && result.summary && result.beforeSummary && result.afterSummary && result.impact && result.differences.length);
    }
});

test('REQ-035 AI 异常和非法 JSON 结构均降级，下次请求可恢复', async t => {
    const { repo, store, configure } = await fixture(t);
    let attempt = 0;
    const requestJson = t.mock.fn(async () => {
        attempt++;
        if (attempt === 1) throw new Error('供应商请求超时');
        if (attempt === 2) return { ...aiAnswer, differences: [] };
        return aiAnswer;
    });
    const explain = () => explainSpotlightDiff(repo, request, store, { requestJson });
    for (let n = 0; n < 2; n++) {
        const fallback = await explain();
        assert.equal(fallback.isFallback, true);
        assert.equal(fallback.cached, false);
        assert.match(fallback.differences.join('\n'), /#0f172a/);
    }
    assert.equal((await explain()).isFallback, false);
    for (const provider of ['none', 'codex-agent'] as const) {
        await configure({ provider, apiKey: 'fixture' });
        assert.equal((await explain()).isFallback, true);
    }
    assert.equal(requestJson.mock.callCount(), 3);
});

test('REQ-035 工作区缓存识别未跟踪文件的等长修改，按需读取小文件补丁', async t => {
    const { repo, store, write } = await fixture(t);
    const file = 'src/account-extra.css';
    const text = (color: string) => '.save { border-color: ' + color + '; }\n';
    await write(file, text('#123456'));
    const working = { ...request, targetRef: '__working__' };
    const readDiff = async (...args: Parameters<typeof getBranchDiff>) => {
        const diff = await getBranchDiff(...args);
        // 模拟该文件位于全仓补丁截断的位置，保留 Git 的真实文件摘要。
        return { ...diff, patch: '', truncated: true };
    };
    const readFilePatch = t.mock.fn(getFilePatch);
    const requestJson = t.mock.fn(async (_ai: AiConfigInput, prompt: string) => ({
        ...aiAnswer, summary: prompt.includes('#123456') ? '第一次读取未跟踪的样式。' : '第二次读取修改后的样式。'
    }));
    const explain = () => explainSpotlightDiff(repo, working, store, { readDiff, readFilePatch, requestJson });
    const first = await explain();
    assert.match(first.summary, /第一次/);
    assert.ok(first.relatedFiles.includes(file));
    assert.ok(readFilePatch.mock.calls.some(call => call.arguments[2] === '__working__' && call.arguments[3] === file));
    assert.equal((await explain()).cached, true);
    await write(file, text('#654321'));
    const second = await explain();
    assert.equal(second.cached, false);
    assert.match(second.summary, /第二次/);
    assert.equal(requestJson.mock.callCount(), 2);
});

test('REQ-035 spotlight-explain 路由严格校验字段，规范化快照并返回缓存状态', async t => {
    const { repo, store } = await fixture(t);
    await store.select(repo);
    const { app } = createApp({ serverPort: 4950, devMode: false });
    let prompt = '';
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        prompt = JSON.parse(init.body as string).messages[0].content;
        return Response.json({ choices: [{ message: { content: JSON.stringify(aiAnswer) } }] });
    });
    const route = '/api/repo/spotlight-explain';
    const postRaw = (body: string) => app.request(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    const post = (body: object) => postRaw(JSON.stringify(body));
    assert.equal((await postRaw('{')).status, 400);
    assert.equal((await post({})).status, 400);
    for (const [field, value] of [
        ['baseRef', ''], ['targetRef', 3], ['route', ' '], ['route', null],
        ['kind', 'unknown'], ['spotId', 0], ['spotId', -1], ['spotId', 1.5], ['spotId', '3'], ['sideClicked', 'c'],
        ['label', 4], ['refresh', 'true'], ['elementA', []], ['elementB', { tag: 'button', text: '保存', x: '1' }],
        ['elementA', { tag: 'button', text: '保存', extra: 'ignored?' }]
    ] as const) {
        const invalid = await post({ ...request, [field]: value });
        assert.equal(invalid.status, 400, field);
        assert.match((await invalid.json()).error, new RegExp(field));
    }
    const valid = { ...request, route: undefined, label: '标'.repeat(240), elementA: null,
        elementB: { tag: 'button', text: '字'.repeat(400), fontFamily: 'F'.repeat(200), selector: 'x'.repeat(500) } };
    const first = await post(valid);
    assert.equal(first.status, 200);
    assert.equal((await first.json()).cached, false);
    const info = JSON.parse(prompt.split('\n').find(line => line.startsWith('红框信息：'))!.slice('红框信息：'.length));
    assert.equal(info.route, '/');
    assert.equal(info.label.length, 200);
    assert.equal(info.elementA, null);
    assert.equal(info.elementB.text.length, 260);
    assert.equal(info.elementB.fontFamily.length, 120);
    assert.equal(info.elementB.selector.length, 360);
    assert.equal((await (await post(valid)).json()).cached, true);
    assert.equal((await (await post({ ...valid, refresh: true })).json()).cached, false);
});

const spotlightScope = { baseRef: request.baseRef, targetRef: request.targetRef, route: request.route };
const batchSpot = (spotId: number) => ({
    spotId, kind: request.kind, label: request.label, elementA: request.elementA, elementB: request.elementB
});

test('红框批量预热只请求一次且最多 20 项，前台挂接后复用单点缓存', { timeout: 8000 }, async t => {
    const { repo, store } = await fixture(t);
    const first = deferred(), attached = deferred(), finish = deferred();
    const spots = Array.from({ length: 22 }, (_, i) => batchSpot(request.spotId + i));
    const input = { ...spotlightScope, spots, scopeKey: 'spot-batch' };
    let sentIds: number[] = [];
    const requestJsonStream = t.mock.fn<typeof callJsonLlmStream>(async (_ai, prompt, options) => {
        sentIds = JSON.parse(prompt.split('红框信息：')[1].split('\n', 1)[0]).spots.map((spot: { spotId: number }) => spot.spotId);
        options?.onDelta?.('{"items":[');
        first.resolve();
        await finish.promise;
        return { items: [
            ...sentIds.map(spotId => ({ ...aiAnswer, spotId })),
            { spotId: 999, ...aiAnswer }, { spotId: request.spotId, title: '重复项' }
        ] };
    });
    const deps = { requestJsonStream };
    const batch = explainSpotlightBatch(repo, input, store, deps);
    await first.promise;
    assert.deepEqual(sentIds, spots.slice(0, 20).map(spot => spot.spotId));
    const before = await peekSpotlightExplainStatus(repo, input, store);
    assert.deepEqual(before, { total: 22, cached: 0, inFlight: true, aiConfigured: true, cachedBySpotId: {} });
    const events: AiStreamEvent<SpotlightExplainResponse>[] = [];
    const foreground = explainSpotlightDiff(repo, request, store, deps, { onEvent: event => {
        events.push(event);
        if (event.type === 'status' && event.message.includes('正在接收')) attached.resolve();
    } });
    await attached.promise;
    assert.equal(cancelBackgroundFlights('spot-batch'), 0);
    assert.equal(requestJsonStream.mock.callCount(), 1);
    finish.resolve();
    const [batchResult, single] = await Promise.all([batch, foreground]);
    assert.deepEqual([batchResult.totalCount, batchResult.cachedCount, batchResult.generatedCount], [22, 0, 20]);
    assert.deepEqual(single, batchResult.results[request.spotId]);
    assert.deepEqual(events.at(-1), { type: 'done', result: single, cached: false });

    for (const spot of spots.slice(0, 20)) {
        const result = await explainSpotlightDiff(repo, { ...request, ...spot }, store, deps);
        assert.deepEqual(result, { ...batchResult.results[spot.spotId], cached: true });
    }
    const allCached = await explainSpotlightBatch(repo, { ...input, spots: spots.slice(0, 20) }, store, deps);
    assert.deepEqual([allCached.totalCount, allCached.cachedCount, allCached.generatedCount], [20, 20, 0]);
    assert.equal(requestJsonStream.mock.callCount(), 1);
    const after = await peekSpotlightExplainStatus(repo, input, store);
    assert.deepEqual([after.total, after.cached, after.inFlight], [22, 20, false]);
});

test('无可用密钥时静默跳过红框批量预热', async t => {
    const { repo, store, configure } = await fixture(t);
    await configure({ provider: 'none' });
    const requestJson = t.mock.fn(async () => assert.fail('无密钥时不应调用供应商'));
    const result = await explainSpotlightBatch(repo, { ...spotlightScope, spots: [batchSpot(request.spotId)] }, store, { requestJson });
    assert.deepEqual(result, { skipped: true, reason: 'ai-not-configured', totalCount: 1, cachedCount: 0, generatedCount: 0, results: {} });
    assert.equal(requestJson.mock.callCount(), 0);
});

test('批量红框的无效条目不写缓存，前台自动接续单点流式请求', { timeout: 8000 }, async t => {
    const { repo, store } = await fixture(t);
    const first = deferred(), attached = deferred(), finish = deferred();
    const requestJsonStream = t.mock.fn<typeof callJsonLlmStream>(async (_ai, prompt, options) => {
        if (!prompt.includes('逐一解释')) {
            options?.onDelta?.('单点正文');
            return aiAnswer;
        }
        options?.onDelta?.('批量正文');
        first.resolve();
        await finish.promise;
        return { items: [{ spotId: request.spotId, title: '缺少必要字段' }] };
    });
    const deps = { requestJsonStream };
    const batch = explainSpotlightBatch(repo, { ...spotlightScope, spots: [batchSpot(request.spotId)] }, store, deps);
    await first.promise;
    const events: AiStreamEvent<SpotlightExplainResponse>[] = [];
    const single = explainSpotlightDiff(repo, request, store, {
        ...deps, onEvent: event => {
            events.push(event);
            if (event.type === 'status' && event.message.includes('正在接收')) attached.resolve();
        }
    });
    await attached.promise;
    finish.resolve();
    assert.equal((await batch).generatedCount, 0);
    assert.equal((await single).isFallback, false);
    assert.equal(requestJsonStream.mock.callCount(), 2);
    assert.deepEqual(events.filter(event => event.type === 'delta'), [{ type: 'delta', text: '单点正文' }]);
    assert.equal(events.at(-1)?.type, 'done');
});

test('点击批量覆盖范围外的红框会取消后台请求，迟到的批量结果不写入缓存', { timeout: 8000 }, async t => {
    const { repo, store } = await fixture(t);
    const start = deferred<AbortSignal>(), finish = deferred();
    const requestJsonStream = t.mock.fn<typeof callJsonLlmStream>(async (_ai, prompt, options) => {
        if (!prompt.includes('逐一解释')) return aiAnswer;
        start.resolve(options!.signal!);
        await finish.promise;
        return { items: [{ spotId: request.spotId, ...aiAnswer }] };
    });
    const deps = { requestJsonStream };
    const input = { ...spotlightScope, spots: [batchSpot(request.spotId)] };
    const batch = explainSpotlightBatch(repo, input, store, deps);
    const cancelled = assert.rejects(batch, { name: 'AbortError' });
    const signal = await start.promise;
    assert.equal((await explainSpotlightDiff(repo, { ...request, spotId: 99 }, store, deps)).isFallback, false);
    assert.equal(signal.aborted, true);
    finish.resolve();
    await cancelled;
    await runFlight('spot-cleanup-barrier', { priority: 'background' }, async () => {});
    assert.equal((await peekSpotlightExplainStatus(repo, input, store)).cached, 0);
    assert.equal(requestJsonStream.mock.callCount(), 2);
});

test('单点后台讲解被前台复用，最后一个纯前台订阅断开时取消且不写缓存', { timeout: 8000 }, async t => {
    const { repo, store } = await fixture(t);
    const start = deferred(), attached = deferred(), finish = deferred();
    const requestJsonStream = t.mock.fn<typeof callJsonLlmStream>(async (_ai, _prompt, options) => {
        options?.onDelta?.('前半段');
        start.resolve();
        await finish.promise;
        return aiAnswer;
    });
    const deps = { requestJsonStream };
    const background = explainSpotlightDiff(repo, request, store, { ...deps, priority: 'background' });
    await start.promise;
    const foreground = explainSpotlightDiff(repo, request, store, { ...deps, onEvent: event => {
        if (event.type === 'delta') attached.resolve();
    } });
    await attached.promise;
    finish.resolve();
    assert.deepEqual(await foreground, await background);
    assert.equal(requestJsonStream.mock.callCount(), 1);

    const controller = new AbortController(), cancelled = deferred<AbortSignal>(), released = deferred();
    const input = { ...spotlightScope, spots: [batchSpot(77)] };
    const aborted = explainSpotlightDiff(repo, { ...request, spotId: 77 }, store, {
        signal: controller.signal,
        requestJsonStream: async (_ai, _prompt, options) => {
            const signal = options!.signal!;
            const abort = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
            cancelled.resolve(signal);
            await abort;
            released.resolve();
            return aiAnswer;
        }
    });
    const check = assert.rejects(aborted, { name: 'AbortError' });
    const signal = await cancelled.promise;
    controller.abort();
    assert.equal(signal.aborted, true);
    await Promise.all([check, released.promise]);
    assert.equal((await peekSpotlightExplainStatus(repo, input, store)).cached, 0);
});
