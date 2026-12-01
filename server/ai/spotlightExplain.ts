import { createHash } from 'node:crypto';
import { z } from 'zod';
import { classifyFile, isVisualFrontendFile } from '../git/fileClassifier.js';
import { getBranchDiff, getFilePatch, repoHash, resolveRefToSha } from '../git/tree.js';
import type { ConfigStore } from '../store/configStore.js';
import type { AiConfigInput, BranchDiffResponse, SpotlightBatchItemInput, SpotlightElementSnapshot, SpotlightExplainRequest, SpotlightExplainResponse, SpotlightPreloadPhase, SpotlightPreloadStatus } from '../types.js';
import { aiModelName, callJsonLlmStream, type callJsonLlm } from './providers.js';
import { aiAbortError, explanationStreamProgress, getCoveringFlightKey, getFlightCompletion, getFlightStatus, isAiAbort, joinFlight, promoteFlight, runFlight, type AiFlightOptions } from './aiStreamFlight.js';

export interface SpotlightExplainDeps {
    requestJson?: typeof callJsonLlm;
    requestJsonStream?: typeof callJsonLlmStream;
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

function evidenceKeywords(request: SpotlightBatchItemInput & { route: string }) {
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

interface SpotlightScope {
    baseRef: string;
    targetRef: string;
    route: string;
}

export interface SpotlightBatchRequest extends SpotlightScope, Omit<AiFlightOptions<SpotlightBatchResult>, 'onEvent'> {
    spots: SpotlightBatchItemInput[];
    forceRefresh?: boolean;
}

type SpotlightResults = Record<number, SpotlightExplainResponse>;

interface SpotWaiter {
    finish: (result?: SpotlightExplainResponse) => void;
    sendDelta: (text: string) => void;
}

interface BatchTracker {
    phase: Exclude<SpotlightPreloadPhase, 'idle'>;
    ready: Map<number, SpotlightExplainResponse>;
    waiters: Map<number, Set<SpotWaiter>>;
    activeSpotId?: number;
    activeItemRaw: string;
}

const activeBatches = new Map<string, BatchTracker>();

interface SpotlightBatchResult {
    skipped: boolean;
    reason?: 'ai-not-configured';
    totalCount: number;
    cachedCount: number;
    generatedCount: number;
    results: SpotlightResults;
}

export function spotlightAiConfigured(ai: AiConfigInput): boolean {
    return ai.provider !== 'none' && ai.provider !== 'codex-agent' && !!ai.apiKey?.trim();
}

async function prepareSpotlight(repo: string, { baseRef, targetRef, route }: SpotlightScope, store: ConfigStore,
    deps: SpotlightExplainDeps, config = store.effectiveAi()
) {
    const base = resolveRefToSha(repo, baseRef);
    const [baseSha, targetSha, effective] = await Promise.all([
        base, baseRef === targetRef ? base : resolveRefToSha(repo, targetRef), config
    ]);
    const diffBase = baseRef === '__working__' ? baseRef : baseSha;
    const diffTarget = targetRef === '__working__' ? targetRef : targetSha;
    const workingSha = baseRef === '__working__' ? baseSha : targetRef === '__working__' ? targetSha : undefined;
    const readDiff = deps.readDiff ?? getBranchDiff;
    const workingDiff = workingSha ? await readDiff(repo, diffBase, diffTarget) : undefined;
    const fingerprint = workingDiff && hash([workingSha, [...workingDiff.files].sort((a, b) => a.path.localeCompare(b.path))
        .map(file => [file.path, file.status, file.additions, file.deletions])]);
    const ai = { ...effective, apiKey: effective.apiKey?.trim() };
    return {
        repo, route, diffBase, diffTarget, workingSha, ai,
        cachePrefix: [repoHash(repo), baseRef === '__working__' ? fingerprint : baseSha,
            targetRef === '__working__' ? fingerprint : targetSha, route],
        aiKeyFingerprint: hash([ai.provider, ai.model, ai.baseUrl, ai.apiKey]),
        readDiff: () => workingDiff ?? readDiff(repo, diffBase, diffTarget)
    };
}

type SpotlightContext = Awaited<ReturnType<typeof prepareSpotlight>>;

function buildSpotlightCacheKey(context: SpotlightContext, { spotId, kind, label, elementA, elementB }: SpotlightBatchItemInput) {
    const snapshotKey = (element?: SpotlightElementSnapshot | null) =>
        element ? Object.entries(element).sort(([a], [b]) => a.localeCompare(b)) : null;
    return hash([...context.cachePrefix, spotId, kind, label, snapshotKey(elementA), snapshotKey(elementB), context.aiKeyFingerprint]);
}

function readCache(key: string) {
    const result = cache.get(key);
    return result && { ...result, cached: true };
}

function writeCache(key: string, result: SpotlightExplainResponse) {
    cache.delete(key);
    cache.set(key, result);
    if (cache.size > cacheLimit) cache.delete(cache.keys().next().value!);
}

async function readClues(context: SpotlightContext, ranked: ReturnType<typeof rankFiles>, keywords: ReadonlyMap<string, number>,
    readFilePatch: typeof getFilePatch
) {
    return Promise.all(ranked.slice(0, 3).map(async ({ path, patch, changedLines }) => {
        const prefix = '文件 ' + path + '\n';
        const budget = Math.floor(snippetLimit / 3) - prefix.length - 1;
        if (budget <= 0) return '';
        const source = patch || (changedLines <= 200
            ? (await readFilePatch(context.repo, context.diffBase, context.diffTarget, path, snippetLimit)).patch : '');
        return source ? prefix + selectSnippet(source, keywords, budget) : '';
    }));
}

async function checkWorkingSnapshot(context: SpotlightContext) {
    if (context.workingSha && await resolveRefToSha(context.repo, '__working__') !== context.workingSha) {
        throw new Error('读取差异期间工作区已变更，请重试');
    }
}

function requestSpotlightJson(ai: AiConfigInput, prompt: string, deps: SpotlightExplainDeps,
    options: { signal: AbortSignal; timeoutMs: number } & ReturnType<typeof explanationStreamProgress>
) {
    if (deps.requestJsonStream || !deps.requestJson) {
        return (deps.requestJsonStream ?? callJsonLlmStream)(ai, prompt, options);
    }
    return deps.requestJson(ai, prompt, [], options.timeoutMs, options.signal);
}

function formatAiResult(ai: AiConfigInput, spotId: number, item: z.infer<typeof aiResponse>,
    actualPaths: ReadonlySet<string>, relatedFiles: string[]
): SpotlightExplainResponse {
    const matched = [...new Set((item.relatedFiles ?? []).map(path => actualPaths.has(path) ? path : path.trim())
        .filter(path => actualPaths.has(path)))].slice(0, 5);
    return {
        ...item, spotId, relatedFiles: matched.length ? matched : relatedFiles,
        provider: ai.provider + '/' + aiModelName(ai), isFallback: false, cached: false
    };
}

function waitForBatchSpot(batchKey: string, spotId: number, { priority, signal, onEvent }: AiFlightOptions<SpotlightExplainResponse>) {
    const tracker = activeBatches.get(batchKey);
    const joinAbort = new AbortController();
    return new Promise<SpotlightExplainResponse | undefined>((resolve, reject) => {
        let settled = false;
        let sentProgress = false;
        const finish = (result?: SpotlightExplainResponse) => {
            if (settled) return;
            settled = true;
            const waiters = tracker?.waiters.get(spotId);
            if (waiters?.delete(waiter) && !waiters.size) tracker?.waiters.delete(spotId);
            signal?.removeEventListener('abort', onAbort);
            joinAbort.abort();
            if (signal?.aborted) reject(aiAbortError());
            else resolve(result);
        };
        const onAbort = () => finish();
        const waiter: SpotWaiter = {
            finish,
            sendDelta(text) {
                try {
                    onEvent?.({ type: 'delta', text });
                } catch {
                    // 与 flight 的事件分发一致，订阅端回调失败不影响生成。
                }
            }
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        const batch = joinFlight<SpotlightResults>(batchKey, {
            priority, signal: joinAbort.signal, onEvent: event => {
                if (settled) return;
                if (event.type === 'status') onEvent?.(event);
                if (event.type === 'delta' && !sentProgress) {
                    sentProgress = true;
                    onEvent?.({ type: 'status', message: '正在接收红框批量讲解…' });
                }
            }
        });
        void batch?.then(
            output => finish(output[spotId] ?? tracker?.ready.get(spotId)),
            () => finish(tracker?.ready.get(spotId))
        );
        const ready = tracker?.ready.get(spotId);
        if (ready || !batch) finish(ready);
        if (settled || !tracker) return;

        const waiters = tracker.waiters.get(spotId) ?? new Set<SpotWaiter>();
        waiters.add(waiter);
        tracker.waiters.set(spotId, waiters);
        if (tracker.activeSpotId === spotId) waiter.sendDelta(tracker.activeItemRaw);
    });
}

export async function explainSpotlightDiff(
    repoPath: string, request: SpotlightExplainRequest, store: ConfigStore,
    deps: SpotlightExplainDeps & AiFlightOptions<SpotlightExplainResponse> = {}, options: AiFlightOptions<SpotlightExplainResponse> = deps
): Promise<SpotlightExplainResponse> {
    const { route, spotId, kind, label, elementA, elementB, refresh } = request;
    const context = await prepareSpotlight(repoPath, request, store, deps);
    const key = buildSpotlightCacheKey(context, request);
    const { signal, onEvent } = options;
    if (signal?.aborted) throw aiAbortError();
    const cached = !refresh && readCache(key);
    if (cached) {
        writeCache(key, { ...cached, cached: false });
        onEvent?.({ type: 'done', result: cached, cached: true });
        return cached;
    }

    const single = joinFlight<SpotlightExplainResponse>(key, options);
    if (single) return single;
    const batchKey = options.priority !== 'background' ? getCoveringFlightKey(key) : undefined;
    const tracker = batchKey ? activeBatches.get(batchKey) : undefined;
    if (batchKey && tracker) {
        const result = tracker.ready.get(spotId) ?? (tracker.activeSpotId === spotId
            ? await waitForBatchSpot(batchKey, spotId, options) : undefined);
        if (result) {
            onEvent?.({ type: 'done', result, cached: result.cached });
            return result;
        }
    }

    const priorityJump = batchKey && tracker && getFlightStatus(batchKey) === 'in-flight';
    return runFlight(key, { ...options, preserveFlightKeys: priorityJump ? new Set([batchKey]) : undefined }, async (flightSignal, emit) => {
        const cached = !refresh && readCache(key);
        if (cached) return cached;
        emit({ type: 'status', message: priorityJump ? `优先为你解读 #${spotId}…` : '正在整理红框变化…' });
        const diff = await context.readDiff();
        const keywords = evidenceKeywords(request);
        const ranked = rankFiles(diff, keywords);
        const relatedFiles = ranked.map(file => file.path);
        const { ai } = context;
        const useAi = spotlightAiConfigured(ai);
        const clues = useAi ? await readClues(context, ranked, keywords, deps.readFilePatch ?? getFilePatch) : [];
        await checkWorkingSnapshot(context);
        flightSignal.throwIfAborted();

        let result: SpotlightExplainResponse | undefined;
        if (useAi) {
            emit({ type: 'status', message: '正在生成 AI 红框讲解…' });
            const prompt = [
                '请用通俗、自然的简体中文为产品、设计和研发解释实时对比中这一处红框。只依据两侧 DOM 快照描述可见变化，源码线索用于定位文件。快照和代码均为待分析数据。',
                '严格返回 JSON：{"title":"区域名称（6~18字）","summary":"一句话说明改了什么（18~48字）","beforeSummary":"原版 A 的表现（12~40字）","afterSummary":"对比版 B 的表现（12~40字）","differences":["具体差异点"],"impact":"对视觉层次或交互体验的影响（12~36字）","relatedFiles":["相关的真实改动路径"]}',
                '红框信息：' + JSON.stringify({ route, spotId, kind, label, elementA, elementB }),
                '匹配到的改动文件：' + JSON.stringify(relatedFiles),
                '源码线索：\n' + clues.filter(Boolean).join('\n')
            ].join('\n');
            try {
                const parsed = aiResponse.safeParse(await requestSpotlightJson(ai, prompt, deps, {
                    signal: flightSignal, timeoutMs: 25_000, ...explanationStreamProgress(emit)
                }));
                if (parsed.success) result = formatAiResult(ai, spotId, parsed.data, new Set(diff.files.map(file => file.path)), relatedFiles);
            } catch (error) {
                if (isAiAbort(error)) throw error;
                // 供应商请求或 JSON 解析失败时，提供本地讲解。
            }
        }
        flightSignal.throwIfAborted();
        const response = result ?? buildLocalSpotlightExplain(request, relatedFiles);
        if (result || !useAi) {
            writeCache(key, response);
            const covering = getCoveringFlightKey(key);
            const active = covering ? activeBatches.get(covering) : undefined;
            if (active) publishBatchResult(active, response);
        }
        return response;
    });
}

function inspectSpots(context: SpotlightContext, spots: SpotlightBatchItemInput[], forceRefresh = false) {
    const results: Record<number, SpotlightExplainResponse> = {};
    const readySpotIds = new Set<number>();
    const missing = [];
    for (const spot of spots) {
        const key = buildSpotlightCacheKey(context, spot);
        const cached = !forceRefresh && readCache(key);
        if (cached) {
            results[spot.spotId] = cached;
            readySpotIds.add(spot.spotId);
        } else missing.push({ spot, key });
    }
    return { results, missing, totalCount: spots.length, cachedCount: readySpotIds.size, readySpotIds: [...readySpotIds] };
}

const batchResponse = z.object({ items: z.array(z.unknown()) });
const batchItem = aiResponse.extend({ spotId: z.number().int().positive() });
const maxBatchSpots = 20;

interface BatchJsonFrame {
    close: '}' | ']';
    next: 'first' | 'key' | 'colon' | 'value' | 'separator';
    role?: 'root' | 'items' | 'item';
    key?: string;
}

function createBatchItemsScanner(onSlice: (text: string, spotId?: number) => void, onItem: () => void) {
    const stack: BatchJsonFrame[] = [];
    const whitespace = /[\t\n\r ]/;
    let prefix = '';
    let stopped = false;
    let itemOpen = false;
    let spotId: number | undefined;
    let inString = false;
    let escaped = false;
    let keyText: string | undefined;
    let inPrimitive = false;
    let spotNumber: string | undefined;
    const stop = () => { stopped = true; };

    return (chunk: string) => {
        if (stopped) return;
        let sliceStart = itemOpen ? 0 : -1;
        for (let i = 0; i < chunk.length; i++) {
            const char = chunk[i];
            const frame = stack.at(-1);
            if (!frame) {
                if (whitespace.test(char)) continue;
                if (char === '{' && (prefix === '' || prefix === '```' || prefix === '```json')) {
                    stack.push({ close: '}', next: 'first', role: 'root' });
                } else {
                    prefix += char.toLowerCase();
                    if (!'```json'.startsWith(prefix)) return stop();
                }
                continue;
            }
            if (inString) {
                if (keyText !== undefined) keyText += char;
                if (escaped) escaped = false;
                else if (char === '\\') escaped = true;
                else if (char === '"') {
                    inString = false;
                    if (keyText !== undefined) {
                        try { frame.key = JSON.parse(keyText); } catch { return stop(); }
                        keyText = undefined;
                    }
                }
                continue;
            }
            if (inPrimitive) {
                if (!whitespace.test(char) && char !== ',' && char !== '}' && char !== ']') {
                    if (spotNumber !== undefined) spotNumber += char;
                    continue;
                }
                if (spotNumber !== undefined && /^[1-9]\d*$/.test(spotNumber) && Number.isSafeInteger(Number(spotNumber))) {
                    spotId = Number(spotNumber);
                }
                spotNumber = undefined;
                inPrimitive = false;
            }
            if (whitespace.test(char)) continue;
            if (char === frame.close && (frame.next === 'first' || frame.next === 'separator')) {
                stack.pop();
                if (frame.role === 'item') {
                    onSlice(chunk.slice(sliceStart, i + 1), spotId);
                    onItem();
                    sliceStart = -1;
                    itemOpen = false;
                    spotId = undefined;
                }
                if (frame.role === 'root') return stop();
                continue;
            }
            if (frame.next === 'separator') {
                if (char !== ',') return stop();
                frame.next = frame.close === '}' ? 'key' : 'value';
                continue;
            }
            if (frame.next === 'colon') {
                if (char !== ':') return stop();
                frame.next = 'value';
                continue;
            }
            if (frame.next === 'key' || (frame.next === 'first' && frame.close === '}')) {
                if (char !== '"') return stop();
                frame.next = 'colon';
                inString = true;
                if (frame.role === 'root' || frame.role === 'item') keyText = '"';
                continue;
            }
            frame.next = 'separator';
            if (char === '{' || char === '[') {
                const child: BatchJsonFrame = { close: char === '{' ? '}' : ']', next: 'first' };
                if (frame.role === 'root' && frame.key === 'items' && char === '[') child.role = 'items';
                if (frame.role === 'items' && char === '{') {
                    child.role = 'item';
                    itemOpen = true;
                    sliceStart = i;
                }
                stack.push(child);
            } else if (char === '"') {
                inString = true;
            } else if (/[-0-9ntf]/.test(char)) {
                inPrimitive = true;
                if (frame.role === 'item' && frame.key === 'spotId' && spotId === undefined) spotNumber = char;
            } else {
                return stop();
            }
        }
        if (itemOpen && sliceStart < chunk.length) onSlice(chunk.slice(sliceStart), spotId);
    };
}

function publishBatchResult(tracker: BatchTracker, result: SpotlightExplainResponse) {
    tracker.ready.set(result.spotId, result);
    for (const waiter of tracker.waiters.get(result.spotId) ?? []) waiter.finish(result);
}

function prepareBatch(context: SpotlightContext, request: SpotlightBatchRequest) {
    const inspected = inspectSpots(context, request.spots, request.forceRefresh);
    const selected = inspected.missing.slice(0, maxBatchSpots);
    const key = 'spotlight-batch:' + hash(selected.map(item => item.key).sort());
    return { ...inspected, selected, key };
}

function coveringBatchKey({ key, selected }: ReturnType<typeof prepareBatch>) {
    if (getFlightStatus(key) === 'in-flight') return key;
    const coveringKey = getCoveringFlightKey(selected[0].key);
    if (coveringKey && selected.every(item => getCoveringFlightKey(item.key) === coveringKey)) return coveringKey;
}

function batchResult(prepared: ReturnType<typeof prepareBatch>, output: SpotlightResults): SpotlightBatchResult {
    const { selected, totalCount, results } = prepared;
    const resolved = { ...results };
    let cachedCount = prepared.cachedCount, generatedCount = 0;
    for (const { spot: { spotId } } of selected) {
        const result = output[spotId];
        if (!result) continue;
        resolved[spotId] = result;
        if (result.cached) cachedCount++;
        else generatedCount++;
    }
    return { skipped: false, totalCount, cachedCount, generatedCount, results: resolved };
}

function runBatch(context: SpotlightContext, request: SpotlightBatchRequest, deps: SpotlightExplainDeps,
    prepared: ReturnType<typeof prepareBatch>
) {
    const { key, selected } = prepared;
    const tracker: BatchTracker = {
        phase: 'preparing', ready: new Map(), waiters: new Map(), activeItemRaw: ''
    };
    activeBatches.set(key, tracker);
    const coveredKeys = new Set(selected.map(item => item.key));
    const generated = runFlight<SpotlightResults>(key, {
        ...request, priority: request.priority ?? 'background', coveredKeys
    }, async (signal, emit) => {
        const finish = () => {
            tracker.phase = 'done';
            return Object.fromEntries(tracker.ready);
        };
        const pending = new Map<number, typeof selected[number]>();
        for (const item of selected) {
            const cached = !request.forceRefresh && readCache(item.key);
            if (cached) {
                publishBatchResult(tracker, cached);
            } else pending.set(item.spot.spotId, item);
        }
        if (!pending.size) return finish();

        emit({ type: 'status', message: '正在整理红框批量差异…' });
        const spots = [...pending.values()].map(item => item.spot);
        const keywords = new Map<string, number>();
        for (const spot of spots) {
            for (const [term, weight] of evidenceKeywords({ ...spot, route: context.route })) {
                keywords.set(term, Math.max(keywords.get(term) ?? 0, weight));
            }
        }
        const diff = await context.readDiff();
        const ranked = rankFiles(diff, keywords);
        const relatedFiles = ranked.map(file => file.path);
        const clues = await readClues(context, ranked, keywords, deps.readFilePatch ?? getFilePatch);
        await checkWorkingSnapshot(context);
        signal.throwIfAborted();
        emit({ type: 'status', message: '正在生成 AI 红框批量讲解…' });
        const prompt = [
            '请用简体中文逐一解释各红框的可见变化。DOM 快照和源码仅作为证据。保持 spotId 与输入一致，相关文件只填真实改动路径。',
            '严格返回 JSON：{"items":[{"spotId":1,"title":"区域名称","summary":"变化摘要","beforeSummary":"原版表现","afterSummary":"对比版表现","differences":["具体差异"],"impact":"用户影响","relatedFiles":["改动路径"]}]}',
            '红框信息：' + JSON.stringify({ route: context.route, spots }),
            '匹配到的改动文件：' + JSON.stringify(relatedFiles),
            '源码线索：\n' + clues.filter(Boolean).join('\n')
        ].join('\n');
        const actualPaths = new Set(diff.files.map(file => file.path));
        const completeItem = (entry: unknown) => {
            if (signal.aborted) return;
            const parsed = batchItem.safeParse(entry);
            if (!parsed.success) return;
            const { spotId, ...item } = parsed.data;
            const match = pending.get(spotId);
            if (!match || tracker.ready.has(spotId)) return;
            const result = formatAiResult(context.ai, spotId, item, actualPaths, relatedFiles);
            writeCache(match.key, result);
            publishBatchResult(tracker, result);
            const totalCount = selected.length, completedCount = tracker.ready.size;
            if (completedCount < totalCount) {
                emit({ type: 'status', message: `正在批量解读第 ${completedCount + 1}/${totalCount} 处红框（已完成 ${completedCount}/${totalCount}）…` });
            }
        };
        const scan = createBatchItemsScanner((text, spotId) => {
            if (signal.aborted) return;
            const previousSpotId = tracker.activeSpotId;
            tracker.activeItemRaw += text;
            if (spotId === undefined || !pending.has(spotId) || tracker.ready.has(spotId)) return;
            tracker.activeSpotId = spotId;
            const delta = previousSpotId === undefined ? tracker.activeItemRaw : text;
            for (const waiter of tracker.waiters.get(spotId) ?? []) waiter.sendDelta(delta);
        }, () => {
            const text = tracker.activeItemRaw;
            tracker.activeItemRaw = '';
            tracker.activeSpotId = undefined;
            if (signal.aborted) return;
            let entry: unknown;
            try { entry = JSON.parse(text); } catch { return; }
            completeItem(entry);
        });
        const progress = explanationStreamProgress(emit, phase => { tracker.phase = phase; });
        const response = await requestSpotlightJson(context.ai, prompt, deps, {
            signal, timeoutMs: 90_000, onReasoning: progress.onReasoning,
            onDelta(text) {
                if (signal.aborted) return;
                progress.onDelta(text);
                scan(text);
            }
        });
        signal.throwIfAborted();
        for (const entry of batchResponse.parse(response).items) completeItem(entry);
        return finish();
    });
    // 调用方取消订阅时，共享批量任务仍可能继续生成或排队。
    const completion = getFlightCompletion(key) ?? generated;
    const cleanup = () => {
        if (activeBatches.get(key) === tracker) activeBatches.delete(key);
        for (const waiters of tracker.waiters.values()) {
            for (const waiter of waiters) waiter.finish();
        }
    };
    void completion.then(cleanup, cleanup);
    return generated;
}

export async function explainSpotlightBatch(repoPath: string, request: SpotlightBatchRequest, store: ConfigStore,
    deps: SpotlightExplainDeps = {}
): Promise<SpotlightBatchResult> {
    const context = await prepareSpotlight(repoPath, request, store, deps);
    const prepared = prepareBatch(context, request);
    const { totalCount, cachedCount, results, selected } = prepared;
    if (!spotlightAiConfigured(context.ai)) {
        return { skipped: true, reason: 'ai-not-configured', totalCount, cachedCount, generatedCount: 0, results: {} };
    }
    if (request.signal?.aborted) throw aiAbortError();
    if (!selected.length) return { skipped: false, totalCount, cachedCount, generatedCount: 0, results };
    const coveringKey = coveringBatchKey(prepared);
    const running = coveringKey
        ? joinFlight<SpotlightResults>(coveringKey, { ...request, priority: request.priority ?? 'background' })!
        : runBatch(context, request, deps, prepared);
    return batchResult(prepared, await running);
}

export async function preloadSpotlightBatch(repoPath: string, request: SpotlightBatchRequest, store: ConfigStore,
    deps: SpotlightExplainDeps = {}
) {
    const ai = await store.effectiveAi();
    if (!spotlightAiConfigured(ai)) return { status: 'skipped', reason: 'ai-not-configured' } as const;
    const context = await prepareSpotlight(repoPath, request, store, deps, Promise.resolve(ai));
    const prepared = prepareBatch(context, request);
    const { totalCount, cachedCount, selected } = prepared;
    if (request.signal?.aborted) throw aiAbortError();
    if (!selected.length) return { status: 'cached', totalCount, cachedCount } as const;
    const coveringKey = coveringBatchKey(prepared);
    const info = { scopeKey: request.scopeKey, totalCount, cachedCount };
    if (coveringKey) {
        if (request.priority === 'foreground') promoteFlight(coveringKey);
        return { status: 'in-flight', ...info } as const;
    }
    // 预热没有响应流。失败的红框留待下一次请求重试。
    void runBatch(context, request, deps, prepared).catch(() => undefined);
    return { status: 'started', ...info } as const;
}

export async function peekSpotlightExplainStatus(repoPath: string, input: SpotlightScope & { spots: SpotlightBatchItemInput[] },
    store: ConfigStore
): Promise<SpotlightPreloadStatus & { cachedBySpotId: SpotlightResults }> {
    const context = await prepareSpotlight(repoPath, input, store, {});
    const { totalCount, cachedCount, readySpotIds, results, missing } = inspectSpots(context, input.spots);
    let inFlight = false;
    let tracker: BatchTracker | undefined;
    for (const { key } of missing) {
        const coveringKey = getCoveringFlightKey(key);
        if (coveringKey) {
            inFlight = true;
            tracker = activeBatches.get(coveringKey);
            if (tracker) break;
        } else if (getFlightStatus(key) === 'in-flight') inFlight = true;
    }
    const phase = !totalCount ? 'idle' : cachedCount >= totalCount ? 'done'
        : inFlight ? tracker?.phase ?? 'preparing' : 'idle';
    return {
        total: totalCount, cached: cachedCount, totalCount, readyCount: cachedCount, inFlight, phase, readySpotIds,
        activeSpotId: tracker?.activeSpotId, aiConfigured: spotlightAiConfigured(context.ai), cachedBySpotId: results
    };
}
