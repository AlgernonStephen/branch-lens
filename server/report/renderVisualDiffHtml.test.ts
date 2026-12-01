import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import type { VisualDiffReportImage, VisualDiffReportPayload, VisualDiffReportSpot } from '../types.js';
import { renderVisualDiffHtml } from './renderVisualDiffHtml.js';

const { JSDOM } = createRequire(import.meta.url)('jsdom');

function image(color: number): VisualDiffReportImage {
    const png = new PNG({ width: 20, height: 40 });
    png.data.fill(color);
    const bytes = PNG.sync.write(png);
    return { dataUri: 'data:image/png;base64,' + bytes.toString('base64'), mimeType: 'image/png',
        width: png.width, height: png.height, byteLength: bytes.length };
}

const normBox = { x: 0.125, y: 0.25, width: 0.5, height: 0.2 };
const spot: VisualDiffReportSpot = {
    id: 1, kind: 'changed', categoryLabel: '文案变更', title: '更新导航', summary: '导航文字变得更清楚。',
    beforeSummary: '旧版', afterSummary: '新版', differences: ['更新导航文字'], relatedFiles: ['web/src/nav.tsx'],
    sourceClues: ['#nav'], normBoxA: normBox, normBoxB: normBox, aiPowered: true, aiProvider: '测试助手',
    elementA: { tag: 'nav', text: '旧版', bg: '#fff', color: 'rgb(0, 0, 0)', borderRadius: '2px', w: 20 },
    elementB: { tag: 'nav', text: '新版', bg: '#cee', color: 'rgb(10, 20, 30)', borderRadius: '4px', w: 35 }
};

function payload(withImages = false): VisualDiffReportPayload {
    return {
        schemaVersion: 1, repoName: '示例仓库', baseRef: 'main', baseSha: 'a'.repeat(40), targetRef: 'topic',
        targetSha: 'b'.repeat(40), route: '/settings', viewport: { width: 1280, height: 800 },
        generatedAt: '2026-12-01T03:41:00.000Z', branchLensVersion: '0.3.2',
        kpi: { spotCount: 2, changedFilesCount: 2, additions: 7, deletions: 2, frontendFilesCount: 1, backendFilesCount: 1,
            otherFilesCount: 0, totalDiffRatio: withImages ? 0.02125 : null, aiExplainedSpotCount: 1 },
        overview: {
            headline: '更新导航和登录接口', summary: '合并后可以从右侧进入设置。',
            highlights: [{ title: '更新入口', whatChanged: '调整导航', userImpact: '用户可直接打开设置', category: '体验与逻辑优化' }],
            attentionPoints: ['核对登录后的跳转'], contractChanges: ['更新登录接口'], risks: ['检查旧版调用'], aiPowered: true
        },
        images: withImages ? { base: image(255), target: image(32), pixelDiff: image(122) } : undefined,
        spots: [spot, { ...spot, id: 2, title: '新增按钮', kind: 'added', categoryLabel: '新增', normBoxA: null, aiPowered: false }],
        changedFiles: [
            { path: 'web/src/nav.tsx', category: 'frontend', status: 'M', additions: 4, deletions: 2, isFrontend: true },
            { path: 'server/login.ts', category: 'backend', status: 'R', additions: 3, deletions: 0, isFrontend: false }
        ],
        fileExplanations: [{ path: 'server/login.ts', category: 'backend', summary: '登录返回字段调整', beforeLogic: '旧字段',
            afterLogic: '新字段', impact: '客户端要核对返回值', reviewPoints: ['运行登录测试'] }],
        notice: '本次报告包含已缓存的解读。'
    };
}

function documentOf(html: string): Document {
    return new JSDOM(html).window.document;
}

test('报告正文与 JSON 转义阻止标签、脚本闭合和图片 URL 注入', () => {
    const input = payload(true);
    const code = '<script>alert(1)</script>';
    const close = '</script><img onerror=alert(1)>';
    const attribute = '\"><svg onload=alert(1)>';
    const all = code + close + attribute + '&"\'\u2028\u2029';
    Object.assign(input, { repoName: code, baseRef: close, targetRef: attribute, route: all, notice: all });
    const element = { tag: all, text: all, bg: all, color: all };
    Object.assign(input.spots[0] = { ...spot }, { title: all, summary: all, beforeSummary: all, afterSummary: all,
        differences: [all], relatedFiles: [all], elementA: element, elementB: { ...element, bg: '#eef' }, sourceClues: [all] });
    input.changedFiles[0].path = all;
    Object.assign(input.overview, { headline: all, summary: all, attentionPoints: [all], contractChanges: [all], risks: [all],
        aiProvider: all, highlights: [{ title: all, whatChanged: all, userImpact: all, category: '体验与逻辑优化' }] });
    input.images!.pixelDiff!.dataUri = 'javascript:alert(1)';

    const html = renderVisualDiffHtml(input);
    assert.equal(html.match(/<\/script>/gi)?.length, 2);
    assert.doesNotMatch(html, /<script>alert\(1\)|<img onerror|<svg onload|javascript:alert/);
    assert.match(html, /&lt;\/script&gt;/);
    assert.match(html, /&amp;&quot;&#39;/);
    const doc = documentOf(html);
    assert.equal(doc.querySelectorAll('[onerror], [onload], #tab-heat').length, 0);
    assert.equal(doc.querySelectorAll('script').length, 2);
    const data = doc.getElementById('bl-report-data')!.textContent!;
    assert.doesNotMatch(data, /[<>&\u2028\u2029]/u);
    for (const escaped of ['003c', '003e', '0026', '2028', '2029']) assert.ok(data.includes('\\u' + escaped));
    const decoded = JSON.parse(data);
    assert.equal(decoded.spots[0].elementA.text, all);
    assert.equal(decoded.overview.risks[0], all);
    assert.equal(decoded.route, all);
    assert.equal(decoded.images.pixelDiff, undefined);
    assert.equal(doc.querySelector('.spot h3')!.textContent, '#1 ' + all);
    input.images!.base!.dataUri = 'https://example.invalid/screenshot.png';
    assert.equal(documentOf(renderVisualDiffHtml(input)).querySelectorAll('img').length, 0);
});

test('报告使用离线 CSP、双份官方 SVG 标识和深浅主题', () => {
    const html = renderVisualDiffHtml(payload(true));
    const doc = documentOf(html);
    assert.doesNotMatch(html, /<(?:script|link|img)\b[^>]*\b(?:src|href)\s*=\s*["']?https?:|url\(\s*["']?https?:/i);
    assert.equal(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content'),
        "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:;");
    assert.deepEqual([...doc.querySelectorAll('header svg path, footer svg path')].map(path => path.getAttribute('d')), [
        'M7 57V24L24 7H38V21L21 38V57H7Z', 'M26 48V38L57 7V31L40 48H26Z',
        'M7 57V24L24 7H38V21L21 38V57H7Z', 'M26 48V38L57 7V31L40 48H26Z'
    ]);
    assert.equal(doc.documentElement.dataset.theme, 'light');
    assert.match(html, /data-theme="dark"/);
    assert.equal(doc.querySelector('#theme-toggle')?.textContent, '切换深色');
});

test('无图报告折叠舞台并保留 KPI、总览、文件解读及风险', () => {
    const doc = documentOf(renderVisualDiffHtml(payload()));
    assert.equal(doc.querySelectorAll('.kpi').length, 4);
    assert.match(doc.querySelector('#overview')!.textContent!, /更新导航和登录接口/);
    assert.match(doc.querySelector('#compare details:not([open]) summary')!.textContent!, /未附带页面截图/);
    assert.equal(doc.querySelectorAll('[role=tabpanel], canvas, img').length, 0);
    assert.match(doc.querySelector('#files tbody')!.textContent!, /登录返回字段调整/);
    assert.match(doc.querySelector('.risk-note')!.textContent!, /检查旧版调用/);
    assert.match(doc.querySelector('.kpi:last-child')!.textContent!, /纯代码改动/);
});

test('整页三种模式、局部裁切与离线审阅通过同一份报告数据联动', async () => {
    const input = payload(true);
    const html = renderVisualDiffHtml(input);
    for (const image of Object.values(input.images!)) assert.equal(html.split(image!.dataUri).length, 2);
    const { window } = new JSDOM(html, { url: 'file:///test-report.html', runScripts: 'outside-only' });
    try {
        window.matchMedia = () => ({ matches: true });
        window.ResizeObserver = window.IntersectionObserver = class { observe() {} };
        window.HTMLElement.prototype.scrollIntoView = () => {};
        window.requestAnimationFrame = (callback: () => void) => { callback(); };
        window.document.execCommand = () => false;
        Object.defineProperty(window, 'localStorage', { get() { throw new Error('本地存储被禁用'); } });
        const doc: Document = window.document;
        const query = <T extends HTMLElement = HTMLElement>(selector: string) => doc.querySelector<T>(selector)!;
        window.eval(doc.querySelector('script:last-of-type')!.textContent);
        assert.deepEqual(JSON.parse(query('#bl-report-data').textContent!).spots[0].normBoxA, normBox);
        assert.equal(doc.querySelectorAll('#panel-pair [data-mark="1"]').length, 2);
        assert.equal(doc.querySelectorAll('#panel-pair [data-mark="2"]').length, 1);
        assert.equal(doc.querySelectorAll('canvas[data-crop]').length, 4);
        assert.equal(query('.swatch').style.backgroundColor, 'rgb(255, 255, 255)');
        assert.match(query('.changes').textContent!, /圆角 · 2px → 4px/);
        assert.equal(query<HTMLImageElement>('#imgA').src, input.images!.base!.dataUri);

        query('#theme-toggle').click();
        assert.equal(doc.documentElement.dataset.theme, 'dark');
        query('#tab-curtain').click();
        const range = query<HTMLInputElement>('#curtain-range');
        range.value = '72';
        range.dispatchEvent(new window.Event('input'));
        assert.equal(query<HTMLDivElement>('.curtain').style.getPropertyValue('--split'), '72%');
        query('#tab-heat').click();
        query('#mask-only').click();
        assert.ok(query('.heat').classList.contains('is-mask'));
        query('#tab-pair').click();
        query('#panel-pair [data-mark="1"]').dispatchEvent(new window.Event('pointerenter'));
        assert.equal(doc.querySelectorAll('#panel-pair [data-hovered]').length, 2);
        query('#panel-pair [data-mark="1"]').click();
        assert.equal(doc.activeElement?.id, 'spot-card-1');
        assert.ok(query('#spot-card-1').classList.contains('pulse'));
        query('#show-marks').click();
        assert.ok(query('.stage').classList.contains('hide-marks'));

        query('#spot-card-1 [data-status="question"]').click();
        query('#spot-card-2 [data-status="approved"]').click();
        const note = query<HTMLTextAreaElement>('#spot-card-1 textarea');
        note.value = '复查登录入口';
        note.dispatchEvent(new window.Event('input'));
        assert.equal(query('#review-progress').textContent, '已审阅 2 / 2');
        query('[data-filter="review"] [data-value="question"]').click();
        assert.equal(query('#spot-card-2').hidden, true);
        query('#copy-feedback').click();
        const feedback = query<HTMLTextAreaElement>('#feedback-text');
        assert.equal(feedback.hidden, false);
        assert.match(feedback.value, /main \(aaaaaaa\) ⇄ topic \(bbbbbbb\)/);
        assert.match(feedback.value, /已通过 1 · 有疑问 1/);
        assert.match(feedback.value, /### #1 更新导航（有疑问）[\s\S]*> 复查登录入口/);
        assert.doesNotMatch(feedback.value, /### #2/);

        query('[data-filter="file"] [data-value="backend"]').click();
        assert.equal(query('[data-file-category="frontend"]').hidden, true);
        const search = query<HTMLInputElement>('#file-search');
        search.value = 'missing';
        search.dispatchEvent(new window.Event('input'));
        assert.equal(query('#no-files').hidden, false);
    } finally {
        window.close();
    }
});
