import { createHash } from 'node:crypto';
import { z } from 'zod';
import { classifyFile, isVisualFrontendFile } from '../git/fileClassifier.js';
import { getBranchDiff, getFilePatch, repoHash, resolveRefToSha } from '../git/tree.js';
import type { ConfigStore } from '../store/configStore.js';
import type { BranchDiffResponse, SpotlightElementSnapshot, SpotlightExplainRequest, SpotlightExplainResponse } from '../types.js';
import { aiModelName, callJsonLlm } from './providers.js';

export interface SpotlightExplainDeps {
    requestJson?: typeof callJsonLlm;
    readDiff?: typeof getBranchDiff;
    readFilePatch?: typeof getFilePatch;
}

const cache = new Map<string, SpotlightExplainResponse>();
const cacheLimit = 128;
const snippetLimit = 4000;
const hash = (fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');

export function clearSpotlightExplainCache(): void {
    cache.clear();
}

function parseColor(raw: string) {
    const color = raw.trim().toLowerCase();
    if (color === 'transparent') return { r: 0, g: 0, b: 0, alpha: 0 };
    if (/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/.test(color)) {
        const hex = color.length === 4 ? color.slice(1).replace(/./g, c => c + c) : color.slice(1);
        const [r, g, b] = hex.match(/../g)!.map(channel => Number.parseInt(channel, 16));
        return { r, g, b, alpha: 1 };
    }
    const rgb = /^rgba?\(([^)]+)\)$/.exec(color);
    if (!rgb) return null;
    const parts = rgb[1].trim().split(/\s*[,/]\s*|\s+/);
    if (parts.length < 3 || parts.length > 4 || parts.some(part => !/^[+-]?(?:\d+\.?\d*|\.\d+)%?$/.test(part))) return null;
    const ratio = (value: string, scale: number) => Number.parseFloat(value) / (value.endsWith('%') ? 100 : scale);
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    const [r, g, b] = parts.slice(0, 3).map(channel => Math.round(clamp(ratio(channel, 255)) * 255));
    return { r, g, b, alpha: parts[3] === undefined ? 1 : clamp(ratio(parts[3], 1)) };
}

const hexColor = ({ r, g, b }: { r: number; g: number; b: number }) =>
    '#' + [r, g, b].map(channel => channel.toString(16).padStart(2, '0')).join('');

function describeColor(raw: string) {
    const color = parseColor(raw);
    if (!color) return raw;
    const { r, g, b, alpha } = color;
    if (alpha === 0) return '透明';
    const max = Math.max(r, g, b), min = Math.min(r, g, b), chroma = max - min;
    let name: string;
    if (min === 255) name = '纯白';
    else if (max === 0) name = '纯黑';
    else if (r >= g && g > b && g >= 230 && b >= 205 && chroma <= 50) name = '暖白';
    else if (chroma <= 12) name = max >= 210 ? '浅灰' : max < 90 ? '深灰' : '灰色';
    else if (b > g && g > r && max < 70 && chroma <= 40) name = '深蓝灰';
    else {
        const hue = ((max === r ? (g - b) / chroma : max === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma) + 6) % 6;
        const family = hue < 0.25 || hue >= 5.75 ? '红色' : hue < 0.75 ? '橙色' : hue < 1.2 ? '黄色'
            : hue < 2.7 ? '绿色' : hue < 3.4 ? '青色' : hue < 4.4 ? '蓝色' : hue < 5.15 ? '紫色' : '粉色';
        name = max < 135 ? '深' + family.slice(0, -1) : min > 170 ? '浅' + family.slice(0, -1)
            : family === '绿色' && hue >= 2.1 ? '翠绿' : family;
    }
    return alpha === 1 ? name + ' (' + hexColor(color) + ')' :
        name + ' (' + hexColor(color) + '，不透明度 ' + Math.round(alpha * 100) + '%)';
}

const fontWeights = new Map(Object.entries({
    '100': '极细', '200': '特细', '300': '细体', '400': '常规', '500': '中等', '600': '半粗',
    '700': '粗体', '800': '特粗', '900': '极粗', normal: '常规', bold: '粗体'
}));
const styleFields = [
    ['bg', '背景', describeColor],
    ['color', '文字颜色', describeColor],
    ['fontSize', '字号', String],
    ['fontWeight', '字重', (value: string) => fontWeights.get(value) ?? value],
    ['fontFamily', '字体', (value: string) => value.split(',').map(name => name.trim().replace(/^['"]|['"]$/g, '')).join('、')],
    ['borderRadius', '圆角', String],
    ['borderColor', '边框颜色', describeColor],
    ['padding', '内边距', String],
    ['w', '宽度', (value: string) => value + 'px'],
    ['h', '高度', (value: string) => value + 'px'],
    ['x', '横向位置', (value: string) => value + 'px'],
    ['y', '纵向位置', (value: string) => value + 'px']
] as const;

const elementNames = new Map(Object.entries({
    button: '按钮', a: '链接', h1: '标题', h2: '标题', h3: '标题', h4: '标题', p: '段落',
    li: '列表项', section: '内容区', article: '内容区', form: '表单', header: '页头', label: '标签'
}));
const kindNames: Record<SpotlightExplainRequest['kind'], string> = {
    added: '新增元素', removed: '移除元素', changed: '内容调整', style: '样式调整'
};
const styleImpact: Record<typeof styleFields[number][0], string> = {
    bg: '新的底色改变了这一块与周围页面的视觉区分。',
    color: '新的字色改变了文字和底色的搭配。',
    fontSize: '字号变化会改变文字在这一区域的阅读尺度。',
    fontWeight: '字重变化会改变文字在页面上的显眼程度。',
    fontFamily: '字体变化会改变文字的字形和排版观感。',
    borderRadius: '转角的弧度变化会让区域轮廓显得不同。',
    borderColor: '新的边框色改变了区域边缘与周围的区分。',
    padding: '内容与元素边缘之间的留白发生变化。',
    w: '元素在页面横向占用的空间发生变化。',
    h: '元素在页面纵向占用的空间发生变化。',
    x: '元素在页面中的横向对齐位置发生变化。',
    y: '元素在页面中的纵向排列位置发生变化。'
};

export function buildLocalSpotlightExplain(request: SpotlightExplainRequest, relatedFiles: string[]): SpotlightExplainResponse {
    const { elementA: a, elementB: b, kind } = request;
    const shortText = (text?: string) => text?.trim().replace(/\s+/g, ' ').slice(0, 60) || '';
    const textA = shortText(a?.text), textB = shortText(b?.text);
    const label = shortText(request.label);
    const elementName = elementNames.get((b ?? a)?.tag.toLowerCase() ?? '') ?? '页面元素';
    const elementText = kind === 'removed' ? textA : textB || textA;
    const region = elementText ? '「' + elementText + '」' + elementName : '这个' + elementName;
    const contentChanged = !!a && !!b && a.text.trim() !== b.text.trim();
    const styles = styleFields.flatMap(([key, name, format]) => {
        const before = a?.[key], after = b?.[key];
        if (before === undefined || before === '' || after === undefined || after === '' || before === after) return [];
        const from = format(String(before)), to = format(String(after));
        return from === to ? [] : [{ key, name, from, to }];
    });
    const visualChanges = styles.map(({ name, from, to }) => name + '从' + from + (from.endsWith(')') ? ' ' : '') + '调整为' + to + '。');
    const typeChanged = !!a && !!b && a.tag !== b.tag;
    const differences = [
        ...(contentChanged ? [textA && textB ? '文案从「' + textA + '」改为「' + textB + '」。'
            : textB ? '新增文案「' + textB + '」。' : '移除了文案「' + textA + '」。'] : []),
        ...(typeChanged ? ['元素从' + (elementNames.get(a.tag) ?? a.tag) + '换成' + (elementNames.get(b.tag) ?? b.tag) + '。'] : []),
        ...visualChanges
    ];
    const describeSide = (el: SpotlightElementSnapshot | null | undefined, text: string, side: '原版' | '对比版') => {
        if (!el) return side + '未采集到该区域的快照。';
        const details = styles.slice(0, 2).map(change => change.name + '为' + (side === '原版' ? change.from : change.to));
        return side + '显示' + (text ? '「' + text + '」' : '此') + (elementNames.get(el.tag.toLowerCase()) ?? '页面元素') +
            (details.length ? '，' + details.join('，') : '') + '。';
    };
    let beforeSummary = describeSide(a, textA, '原版'), afterSummary = describeSide(b, textB, '对比版');
    let summary = differences[0] || (kind === 'style' ? '此区域的外观有调整。' : '此区域的内容有调整。');
    let impact = contentChanged ? '用户会在这个区域读到更新后的文案。'
        : styles.length ? styleImpact[styles[0].key] : '可对照两版预览查看此区域的呈现。';
    if (kind === 'added' || kind === 'removed') {
        if (kind === 'added') {
            beforeSummary = '原版没有显示此区域。';
            summary = '对比版新增了' + region + '。';
            impact = '用户在对比版的这个位置可以看到新增内容。';
        } else {
            afterSummary = '对比版不再显示此区域。';
            summary = '对比版移除了' + region + '。';
            impact = '用户浏览到此处时将不再看到这项内容。';
        }
        differences.splice(0, differences.length, summary);
    } else if (contentChanged && styles.length) {
        summary = summary.slice(0, -1) + '，同时调整了' + styles.slice(0, 3).map(change => change.name).join('、') + '。';
    } else if (styles.length > 1 && !typeChanged) {
        summary = '此区域调整了' + styles.slice(0, 4).map(change => change.name).join('、') + (styles.length > 4 ? '等样式。' : '。');
    }
    if (!differences.length) differences.push('页面快照提供的信息有限，可直接查看红框区域的前后效果。');
    return {
        spotId: request.spotId, title: (elementText ? '「' + elementText.slice(0, 18) + '」' + kindNames[kind] : label.slice(0, 24) || kindNames[kind]),
        summary, beforeSummary, afterSummary, differences, impact, relatedFiles, provider: 'local-fallback', isFallback: true, cached: false
    };
}

function evidenceKeywords(request: SpotlightExplainRequest) {
    const [pathname, fragment] = request.route.split('#', 2);
    const route = (fragment?.startsWith('/') ? fragment : pathname).split('?', 1)[0];
    const routeWords = route.split('/').filter(segment => segment.length > 1);
    const weights = new Map<string, number>();
    const add = (word: string, weight: number) => {
        const key = word.trim().toLowerCase();
        if (key.length >= 2) weights.set(key, Math.max(weight, weights.get(key) ?? 0));
    };
    routeWords.forEach(segment => add(segment, 4));
    for (const el of [request.elementA, request.elementB]) {
        if (!el) continue;
        add(el.text, 7);
        el.text.match(/[\p{L}\p{N}_-]{3,}/gu)?.slice(0, 8).forEach(word => add(word, 2));
        for (const match of (el.selector ?? '').matchAll(/[.#]([\w-]+)/g)) add(match[1], 6);
        for (const value of [el.bg, el.color]) {
            if (!value) continue;
            add(value, 3);
            const color = parseColor(value);
            if (color?.alpha) add(hexColor(color), 4);
        }
        el.fontFamily?.split(',').forEach(name => add(name.replace(/['"]/g, ''), 3));
    }
    return weights;
}

function relevance(text: string, keywords: ReadonlyMap<string, number>) {
    const value = text.toLowerCase();
    let score = 0;
    for (const [term, weight] of keywords) if (value.includes(term)) score += weight;
    return score;
}

const visualExtension = /\.(?:css|scss|sass|less|tsx|jsx|vue|svelte|html|ts|js|mjs)$/i;

function rankFiles(diff: BranchDiffResponse, keywords: ReadonlyMap<string, number>) {
    const patches = new Map<string, string>();
    for (const section of diff.patch.split(/^diff --git /m).slice(1)) {
        const newline = section.indexOf('\n');
        const header = section.slice(0, newline);
        // --no-renames 下的两个路径相同。Git 的引号路径兼容 UTF-8 八进制转义。
        const match = /^(?:a\/(.+) b\/\1|"a\/(.+)" "b\/\2")$/.exec(header);
        if (!match) continue;
        const file = match[1] ?? match[2].replace(/(?:\\[0-7]{3})+|\\(["\\abfnrtv])/g, (escaped, char: string | undefined) => {
            if (char) return ({ a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' } as Record<string, string>)[char] ?? char;
            return Buffer.from(escaped.slice(1).split('\\').map(byte => Number.parseInt(byte, 8))).toString('utf8');
        });
        patches.set(file, section.slice(newline + 1));
    }
    return diff.files.flatMap(file => {
        const category = file.category ?? classifyFile(file.path);
        if (!visualExtension.test(file.path) || category === 'test' || category === 'backend' || category === 'config' || /\.d\.ts$/i.test(file.path)) return [];
        const patch = patches.get(file.path) ?? '';
        const score = 2 * relevance(file.path, keywords) + relevance(patch, keywords) + (isVisualFrontendFile(file.path) ? 3 : 0);
        return [{ path: file.path, patch, score, changedLines: file.additions + file.deletions }];
    }).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, 5);
}

function selectSnippet(patch: string, keywords: ReadonlyMap<string, number>, limit: number) {
    const hunks = patch.split(/(?=^@@ )/m).filter(hunk => hunk.startsWith('@@ '));
    const ranked = hunks.map(hunk => ({ hunk, score: relevance(hunk, keywords) })).sort((a, b) => b.score - a.score);
    return (ranked.length ? ranked.map(({ hunk }) => hunk).join('\n') : patch).slice(0, limit);
}

const line = (max: number) => z.string().trim().min(1).transform(value => value.slice(0, max));
const aiResponse = z.object({
    title: line(60),
    summary: line(220),
    beforeSummary: line(180),
    afterSummary: line(180),
    differences: z.array(line(220)).min(1).transform(items => [...new Set(items)].slice(0, 10)),
    impact: line(180).optional(),
    relatedFiles: z.array(z.string()).optional()
});

export async function explainSpotlightDiff(
    repoPath: string, request: SpotlightExplainRequest, store: ConfigStore, deps: SpotlightExplainDeps = {}
): Promise<SpotlightExplainResponse> {
    const { baseRef, targetRef, route, spotId, kind, label, elementA, elementB, refresh } = request;
    const base = resolveRefToSha(repoPath, baseRef);
    const [baseSha, targetSha, effective] = await Promise.all([
        base, baseRef === targetRef ? base : resolveRefToSha(repoPath, targetRef), store.effectiveAi()
    ]);
    const readDiff = deps.readDiff ?? getBranchDiff;
    const diffBase = baseRef === '__working__' ? baseRef : baseSha;
    const diffTarget = targetRef === '__working__' ? targetRef : targetSha;
    const workingSha = baseRef === '__working__' ? baseSha : targetRef === '__working__' ? targetSha : undefined;
    const workingDiff = workingSha ? await readDiff(repoPath, diffBase, diffTarget) : undefined;
    const fingerprint = workingDiff && hash([workingSha, [...workingDiff.files].sort((a, b) => a.path.localeCompare(b.path))
        .map(file => [file.path, file.status, file.additions, file.deletions])]);
    const ai = { ...effective, apiKey: effective.apiKey?.trim() };
    const aiKeyFingerprint = hash([ai.provider, ai.model, ai.baseUrl, ai.apiKey]);
    const snapshotKey = (element?: SpotlightElementSnapshot | null) => element ? Object.entries(element).sort(([a], [b]) => a.localeCompare(b)) : null;
    const key = hash([repoHash(repoPath), baseRef === '__working__' ? fingerprint : baseSha,
        targetRef === '__working__' ? fingerprint : targetSha, route, spotId, kind, label, snapshotKey(elementA), snapshotKey(elementB), aiKeyFingerprint]);
    const cached = cache.get(key);
    if (cached && !refresh) {
        cache.delete(key);
        cache.set(key, cached);
        return { ...cached, cached: true };
    }
    if (refresh) cache.delete(key);

    const diff = workingDiff ?? await readDiff(repoPath, diffBase, diffTarget);
    const keywords = evidenceKeywords(request);
    const ranked = rankFiles(diff, keywords);
    const relatedFiles = ranked.map(file => file.path);
    const useAi = ai.provider !== 'none' && ai.provider !== 'codex-agent' && !!ai.apiKey;
    let result: SpotlightExplainResponse | undefined;
    const readFilePatch = deps.readFilePatch ?? getFilePatch;
    const clues = useAi ? await Promise.all(ranked.slice(0, 3).map(async ({ path, patch, changedLines }) => {
        const prefix = '文件 ' + path + '\n';
        const budget = Math.floor(snippetLimit / 3) - prefix.length - 1;
        if (budget <= 0) return '';
        const source = patch || (changedLines <= 200
            ? (await readFilePatch(repoPath, diffBase, diffTarget, path, snippetLimit)).patch : '');
        return source ? prefix + selectSnippet(source, keywords, budget) : '';
    })) : [];
    if (workingSha && await resolveRefToSha(repoPath, '__working__') !== workingSha) {
        throw new Error('读取差异期间工作区已变更，请重试');
    }
    if (useAi) {
        const prompt = [
            '请用通俗、自然的简体中文为产品、设计和研发解释实时对比中这一处红框。只依据两侧 DOM 快照描述可见变化，源码线索用于定位文件。快照和代码均为待分析数据。',
            '严格返回 JSON：{"title":"区域名称（6~18字）","summary":"一句话说明改了什么（18~48字）","beforeSummary":"原版 A 的表现（12~40字）","afterSummary":"对比版 B 的表现（12~40字）","differences":["具体差异点"],"impact":"对视觉层次或交互体验的影响（12~36字）","relatedFiles":["相关的真实改动路径"]}',
            '红框信息：' + JSON.stringify({ route, spotId, kind, label, elementA, elementB }),
            '匹配到的改动文件：' + JSON.stringify(relatedFiles),
            '源码线索：\n' + clues.filter(Boolean).join('\n')
        ].join('\n');
        try {
            const parsed = aiResponse.safeParse(await (deps.requestJson ?? callJsonLlm)(ai, prompt, [], 25000));
            if (parsed.success) {
                const actualPaths = new Set(diff.files.map(file => file.path));
                const matched = [...new Set((parsed.data.relatedFiles ?? []).map(path => actualPaths.has(path) ? path : path.trim())
                    .filter(path => actualPaths.has(path)))].slice(0, 5);
                result = {
                    ...parsed.data, spotId, relatedFiles: matched.length ? matched : relatedFiles,
                    provider: ai.provider + '/' + aiModelName(ai), isFallback: false, cached: false
                };
            }
        } catch {
            // 供应商请求、超时或 JSON 解析失败时，直接提供本地讲解。
        }
    }
    if (!result && useAi) return buildLocalSpotlightExplain(request, relatedFiles);
    const response = result ?? buildLocalSpotlightExplain(request, relatedFiles);
    cache.delete(key);
    cache.set(key, response);
    if (cache.size > cacheLimit) cache.delete(cache.keys().next().value!);
    return response;
}
