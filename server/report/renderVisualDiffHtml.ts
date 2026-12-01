import { classifyFile } from '../git/fileClassifier.js';
import type { BoundingBox, FileCategory, VisualDiffReportImage, VisualDiffReportPayload, VisualDiffReportSpot, VisualDiffSpotKind } from '../types.js';
import { visualDiffStyles } from './visualDiffStyles.js';
import { visualDiffScript } from './visualDiffScript.js';

const logo = `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
  <path d="M7 57V24L24 7H38V21L21 38V57H7Z" fill="var(--logo-trunk)"/>
  <path d="M26 48V38L57 7V31L40 48H26Z" fill="var(--logo-branch)"/>
</svg>`;

const htmlEntities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const jsonEntities: Record<string, string> = { '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\u2028': '\\u2028', '\u2029': '\\u2029' };
const escapeHtml = (value: string | number) => String(value).replace(/[&<>"']/g, char => htmlEntities[char]);
const safeJson = (value: VisualDiffReportPayload) => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, char => jsonEntities[char]);
const imageUri = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const safeImage = (image?: VisualDiffReportImage | null) => image && imageUri.test(image.dataUri) ? image : undefined;
const pct = (fraction: number) => escapeHtml(fraction * 100) + '%';

const kindLabels: Record<VisualDiffSpotKind, string> = {
    added: '新增', removed: '删除', changed: '文案变更', style: '样式调整', layout: '布局移动', mixed: '综合改动'
};
const fileLabels: Record<FileCategory, string> = { frontend: '前端', backend: '后端', test: '测试', config: '配置', other: '其他' };
const reviewLabels = { pending: '待审阅', approved: '已通过', question: '有疑问' };

function list(items: string[]) {
    return items.length ? '<ul>' + items.map(item => `<li>${escapeHtml(item)}</li>`).join('') + '</ul>' : '';
}

function sourceBadge(ai: boolean, provider?: string) {
    return '<span class="badge">' + (ai ? 'AI 解读' + (provider ? ' · ' + escapeHtml(provider) : '') : '本地分析') + '</span>';
}

function filterGroup(name: string, label: string, values: Record<string, string>) {
    return `<div class="filters" role="group" aria-label="${label}" data-filter="${name}">
        <button type="button" data-value="" aria-pressed="true">全部</button>
        ${Object.entries(values).map(([key, text]) => `<button type="button" data-value="${key}" aria-pressed="false">${text}</button>`).join('')}
    </div>`;
}

function overviewSection({ kpi, overview }: VisualDiffReportPayload) {
    const { spotCount, changedFilesCount, additions, deletions, frontendFilesCount, backendFilesCount,
        otherFilesCount, totalDiffRatio, aiExplainedSpotCount } = kpi;
    const { headline, summary, highlights, attentionPoints, aiPowered, aiProvider } = overview;
    const total = changedFilesCount || 1;
    return `<div class="kpis" aria-label="改动概览">
        <article class="glass kpi"><h2>视觉差异点</h2><strong class="metric">${escapeHtml(spotCount)}</strong><small>含 AI 解读 ${escapeHtml(aiExplainedSpotCount)} 条</small></article>
        <article class="glass kpi"><h2>文件与代码行数</h2><strong class="metric">${escapeHtml(changedFilesCount)} 个文件</strong><small><span class="add">+${escapeHtml(additions)}</span> / <span class="del">−${escapeHtml(deletions)}</span> 行</small></article>
        <article class="glass kpi"><h2>影响面占比</h2><p class="small">前端 ${escapeHtml(frontendFilesCount)} · 后端 ${escapeHtml(backendFilesCount)} · 其他 ${escapeHtml(otherFilesCount)}</p>
            <div class="bar" aria-hidden="true"><i style="width:${pct(frontendFilesCount / total)}"></i><i class="back" style="width:${pct(backendFilesCount / total)}"></i><i class="minor" style="width:${pct(otherFilesCount / total)}"></i></div></article>
        <article class="glass kpi"><h2>像素变化率</h2><strong class="metric">${totalDiffRatio === null ? '纯代码改动' : escapeHtml((totalDiffRatio * 100).toFixed(2)) + '%'}</strong>
            <small>${totalDiffRatio === null ? '仅统计文件与代码差异' : '按两张对齐后的整页截图统计'}</small></article>
    </div>
    <section class="glass pad" id="overview">
        <div class="section-head"><h2>大白话总览</h2>${sourceBadge(aiPowered, aiProvider)}</div>
        <div class="overview-cols">
            <div><h3>${escapeHtml(headline)}</h3><p>${escapeHtml(summary)}</p>
            ${highlights.length ? `<ul class="highlights">${highlights.map(item => `<li><small>${escapeHtml(item.category)}</small> <strong>${escapeHtml(item.title)}</strong>
                <p>${escapeHtml(item.whatChanged)}</p><p class="muted">${escapeHtml(item.userImpact)}</p></li>`).join('')}</ul>` : ''}</div>
            ${attentionPoints.length ? `<div><strong>审阅时留意</strong>${list(attentionPoints)}</div>` : ''}
        </div>
    </section>`;
}

function marks(spots: VisualDiffReportSpot[], key: 'normBoxA' | 'normBoxB') {
    const side = key === 'normBoxA' ? '原版' : '新版';
    return spots.map(spot => {
        const box = spot[key];
        const id = escapeHtml(spot.id);
        return box ? `<button type="button" class="mark" data-mark="${id}" aria-pressed="false" aria-label="${side}差异点 #${id} ${escapeHtml(spot.title)}"
          style="left:${pct(box.x)};top:${pct(box.y)};width:${pct(box.width)};height:${pct(box.height)}"><span>#${id}</span></button>` : '';
    }).join('');
}

function compareStage(spots: VisualDiffReportSpot[], base?: VisualDiffReportImage, target?: VisualDiffReportImage, pixelDiff?: VisualDiffReportImage) {
    if (!base || !target) return `<section id="compare" class="glass pad">
        <details><summary><strong>整页对比</strong> · 未附带页面截图</summary><p>已保留代码改动、差异点与总结。</p></details>
    </section>`;
    const a = marks(spots, 'normBoxA'), b = marks(spots, 'normBoxB');
    const ratio = (image: VisualDiffReportImage) => `style="aspect-ratio:${escapeHtml(image.width)}/${escapeHtml(image.height)}"`;
    // 图片的 base64 只出现在 JSON，多个视图共享同一来源。
    const image = (key: string, alt: string, extra = '') => `<img data-image="${key}" alt="${alt}" ${extra}>`;
    return `<section id="compare" class="glass pad stage">
        <div class="section-head"><h2>整页对比</h2></div>
        <div class="controls controls-spaced">
            <div class="controls" role="tablist" aria-label="对比模式">
                <button type="button" role="tab" id="tab-pair" aria-controls="panel-pair" aria-selected="true">编号红框并排</button>
                <button type="button" role="tab" id="tab-curtain" aria-controls="panel-curtain" aria-selected="false" tabindex="-1">交互卷帘</button>
                ${pixelDiff ? '<button type="button" role="tab" id="tab-heat" aria-controls="panel-heat" aria-selected="false" tabindex="-1">像素差异热图</button>' : ''}
            </div>
            ${a || b ? '<label><input type="checkbox" id="show-marks" checked> 显示红框</label>' : ''}
        </div>
        ${a || b ? `<div class="controls jump-list" aria-label="定位差异点">${spots.filter(spot => spot.normBoxA || spot.normBoxB)
            .map(spot => `<button type="button" data-locate="${escapeHtml(spot.id)}" aria-pressed="false">#${escapeHtml(spot.id)}</button>`).join('')}</div>` : ''}
        <div id="panel-pair" role="tabpanel" aria-labelledby="tab-pair">
            <div class="stage-window shot-pair" tabindex="0">
                <figure><figcaption>A 原版</figcaption><div class="shot" ${ratio(base)}>${image('base', 'A 原版整页截图', 'id="imgA"')}${a}</div></figure>
                <figure><figcaption>B 新版</figcaption><div class="shot" ${ratio(target)}>${image('target', 'B 新版整页截图', 'id="imgB"')}${b}</div></figure>
            </div>
        </div>
        <div id="panel-curtain" role="tabpanel" aria-labelledby="tab-curtain" hidden>
            <label class="range-label">卷帘位置 <input id="curtain-range" type="range" min="0" max="100" value="50"><output for="curtain-range">50%</output></label>
            <div class="stage-window" tabindex="0">
                <div class="controls curtain-labels"><span>A 原版</span><span>B 新版</span></div>
                <div class="shot curtain" ${ratio(base)}>
                    ${image('base', 'A 原版整页截图')}
                    <div class="shot-layer curtain-a">${a}</div>
                    <div class="shot-layer curtain-b">${image('target', 'B 新版整页截图')}${b}</div>
                    <div class="curtain-bar" aria-hidden="true"></div>
                </div>
            </div>
        </div>
        ${pixelDiff ? `<div id="panel-heat" role="tabpanel" aria-labelledby="tab-heat" hidden>
            <label><input type="checkbox" id="mask-only"> 仅看差异掩码</label>
            <div class="stage-window" tabindex="0"><div class="shot heat" ${ratio(target)}>
                ${image('target', 'B 新版背景')}${image('pixelDiff', '像素差异掩码', pixelDiff.mimeType === 'image/jpeg' ? 'class="jpeg-mask"' : '')}
            </div></div>
        </div>` : ''}
    </section>`;
}

function cropPair(a?: BoundingBox | null, b?: BoundingBox | null) {
    return a || b ? `<div class="crop-pair">
        <figure><figcaption>A 原版局部</figcaption><canvas data-crop="a" role="img" aria-label="A 原版局部截图"></canvas></figure>
        <figure><figcaption>B 新版局部</figcaption><canvas data-crop="b" role="img" aria-label="B 新版局部截图"></canvas></figure>
    </div>` : '';
}

const visualFields = {
    bg: '背景', color: '文字颜色', borderColor: '边框颜色', fontSize: '字号', fontWeight: '字重',
    borderRadius: '圆角', w: '宽度', h: '高度', text: '文案'
} as const;

function visualChanges({ elementA, elementB }: VisualDiffReportSpot) {
    if (!elementA || !elementB) return '';
    const changes = (Object.keys(visualFields) as Array<keyof typeof visualFields>).flatMap(key => {
        const a = elementA[key], b = elementB[key];
        if (a === b || a === undefined || b === undefined) return [];
        const color = key === 'bg' || key === 'color' || key === 'borderColor';
        const value = (part: string | number) => `${color ? `<span class="swatch" data-swatch="${escapeHtml(part)}" aria-hidden="true"></span> ` : ''}${escapeHtml(part)}${typeof part === 'number' ? ' px' : ''}`;
        return `<span class="badge">${visualFields[key]} · ${value(a)} → ${value(b)}</span>`;
    });
    return changes.length ? `<div class="tags changes">${changes.join('')}</div>` : '';
}

function spotCard(spot: VisualDiffReportSpot, withImages: boolean) {
    const { id, kind, categoryLabel, title, summary, normBoxA, normBoxB, beforeSummary, afterSummary,
        aiPowered, aiProvider, relatedFiles, sourceClues, impact, differences } = spot;
    const shot = withImages && (normBoxA || normBoxB);
    const spotId = escapeHtml(id);
    const tags = [...new Set([...relatedFiles, ...(sourceClues ?? [])])].map(value => `<code class="source small">${escapeHtml(value)}</code>`).join('');
    return `<article class="glass pad spot" id="spot-card-${spotId}" data-spot-id="${spotId}" data-kind="${escapeHtml(kind)}" tabindex="-1">
        <div class="headline"><h3><span class="spot-id">#${spotId}</span> ${escapeHtml(title)}</h3>
            <div class="tags"><span class="badge">${escapeHtml(categoryLabel)}</span>${sourceBadge(aiPowered, aiProvider)}
            ${shot ? `<button type="button" data-return="${spotId}">定位到整页</button>` : ''}</div>
        </div>
        ${tags ? `<div class="tags">${tags}</div>` : ''}
        ${shot ? cropPair(normBoxA, normBoxB) : ''}
        <div class="spot-content"><p>${escapeHtml(summary)}</p>
        ${beforeSummary || afterSummary ? `<div class="side-by-side"><div><strong>A 改前</strong><p>${escapeHtml(beforeSummary ?? '暂无说明')}</p></div>
            <div><strong>B 改后</strong><p>${escapeHtml(afterSummary ?? '暂无说明')}</p></div></div>` : ''}
        ${visualChanges(spot)}${list(differences)}
        ${impact ? `<p><strong>影响</strong> ${escapeHtml(impact)}</p>` : ''}</div>
        <div class="controls spot-actions" aria-label="审阅差异点 #${spotId}">
            <button type="button" data-status="approved" aria-pressed="false">✓ 通过</button>
            <button type="button" data-status="question" aria-pressed="false">? 有疑问</button>
            <textarea class="input" rows="1" placeholder="添加审阅备注" aria-label="差异点 #${spotId} 的审阅备注"></textarea>
        </div>
    </article>`;
}

function spotSection(spots: VisualDiffReportSpot[], withImages: boolean) {
    return `<section id="spots">
        <div class="glass pad">
            <div class="section-head"><h2>全部差异点</h2><span class="badge" id="review-progress" aria-live="polite">已审阅 0 / ${escapeHtml(spots.length)}</span></div>
            ${spots.length ? `
                ${filterGroup('kind', '改动类型', kindLabels)}
                <div class="controls controls-spaced">${filterGroup('review', '审阅状态', reviewLabels)}
                    <button class="primary" type="button" id="copy-feedback">一键复制审阅反馈清单</button></div>
                <p class="feedback" role="status" id="copy-status" hidden></p>
                <textarea class="input" id="feedback-text" aria-label="审阅反馈 Markdown" readonly rows="6" hidden></textarea>
            ` : '<p class="muted">当前报告没有视觉差异点。</p>'}
        </div>
        <div class="spot-list">${spots.map(spot => spotCard(spot, withImages)).join('')}</div>
        <p class="filter-empty muted" id="no-spots" hidden>没有符合当前筛选条件的差异点。</p>
    </section>`;
}

function codeSection({ changedFiles, fileExplanations, overview: { contractChanges, risks } }: VisualDiffReportPayload) {
    const explained = new Map(fileExplanations?.map(item => [item.path, item]));
    const largestChange = changedFiles.reduce((max, file) => Math.max(max, file.additions + file.deletions), 1);
    const rows = changedFiles.map(file => {
        const category = file.category ?? classifyFile(file.path), details = explained.get(file.path);
        return `<tr data-file-category="${escapeHtml(category)}">
            <td><span class="badge">${escapeHtml(fileLabels[category])}</span></td><td class="git">${escapeHtml(file.status)}</td>
            <td><code data-file-path>${escapeHtml(file.path)}</code>${details ? `<details><summary>${escapeHtml(details.summary)}</summary>
                <p><strong>改前</strong> ${escapeHtml(details.beforeLogic)}</p><p><strong>改后</strong> ${escapeHtml(details.afterLogic)}</p>
                <p><strong>影响</strong> ${escapeHtml(details.impact)}</p>${list(details.reviewPoints)}</details>` : ''}</td>
            <td><div class="file-delta"><span class="add">+${escapeHtml(file.additions)}</span> / <span class="del">−${escapeHtml(file.deletions)}</span></div>
                <div class="bar" aria-hidden="true"><i class="add" style="width:${pct(file.additions / largestChange)}"></i><i class="del" style="width:${pct(file.deletions / largestChange)}"></i></div></td>
        </tr>`;
    }).join('');
    return `<section class="glass pad" id="files">
        <div class="section-head"><h2>代码与文件改动</h2></div>
        ${changedFiles.length ? `<div class="controls controls-spaced">
            ${filterGroup('file', '文件分类', fileLabels)}
            <input class="input" type="search" id="file-search" aria-label="搜索文件路径" placeholder="搜索文件路径">
        </div>
        <div class="file-table"><table>
            <thead><tr><th scope="col">分类</th><th scope="col">Git</th><th scope="col">路径</th><th scope="col">增删行</th></tr></thead>
            <tbody>${rows}</tbody>
        </table></div>
        <p class="filter-empty muted" id="no-files" hidden>没有符合当前筛选条件的文件。</p>` : '<p class="muted">没有文件改动。</p>'}
        ${contractChanges.length || risks.length ? `<aside class="risk-note">
            <h3>代码契约变化与风险提示</h3>
            ${contractChanges.length ? '<div><strong>契约变化</strong>' + list(contractChanges) + '</div>' : ''}
            ${risks.length ? '<div><strong>风险提示</strong>' + list(risks) + '</div>' : ''}
        </aside>` : ''}
    </section>`;
}

export function renderVisualDiffHtml(payload: VisualDiffReportPayload): string {
    const { repoName, baseRef, baseSha, targetRef, targetSha, route, viewport, generatedAt, branchLensVersion, notice, spots } = payload;
    const base = safeImage(payload.images?.base), target = safeImage(payload.images?.target);
    const pixelDiff = safeImage(payload.images?.pixelDiff);
    const images = base && target ? { base, target, pixelDiff } : undefined;
    const date = escapeHtml(generatedAt);
    return `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:;">
<title>BranchLens 枝镜 · 差异可视化报告 · ${escapeHtml(repoName)}</title>
<style>${visualDiffStyles}</style>
</head>
<body>
<header class="masthead"><div class="header-inner">
    <div class="brand">${logo}<span>BranchLens 枝镜</span></div>
    <nav aria-label="报告目录"><a href="#overview">总览</a><a href="#compare">整页对比</a><a href="#spots">差异点</a><a href="#files">文件改动</a></nav>
    <button type="button" id="theme-toggle" aria-pressed="false">切换深色</button>
</div></header>
<main>
    <section class="hero" aria-labelledby="report-title">
        <h1 id="report-title">差异可视化报告</h1>
        <p class="repo">${escapeHtml(repoName)}</p>
        <div class="branch-pair">
            <span><strong>${escapeHtml(baseRef)}</strong> (<code>${escapeHtml(baseSha.slice(0, 7))}</code>)</span>
            <span aria-label="对比">⇄</span>
            <span><strong>${escapeHtml(targetRef)}</strong> (<code>${escapeHtml(targetSha.slice(0, 7))}</code>)</span>
        </div>
        <div class="meta"><span class="badge">路由 <code>${escapeHtml(route)}</code></span>
            <span class="badge">视口 ${escapeHtml(viewport.width)} × ${escapeHtml(viewport.height)}</span>
            <time datetime="${date}">${date}</time>
        </div>
    </section>
    ${notice ? `<p class="notice">${escapeHtml(notice)}</p>` : ''}
    ${overviewSection(payload)}
    ${compareStage(spots, base, target, pixelDiff)}
    ${spotSection(spots, !!images)}
    ${codeSection(payload)}
</main>
<footer><div class="footer-inner">${logo}<span>Generated locally by BranchLens v${escapeHtml(branchLensVersion)}</span>
    <time datetime="${date}">${date}</time><span>纯离线，报告不会发起外部网络请求或上传代码。</span>
</div></footer>
<script id="bl-report-data" type="application/json">${safeJson({ ...payload, images })}</script>
<script>${visualDiffScript}</script>
</body></html>`;
}
