import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { AiConfigInput, BranchChangeReport, ChangedFileStat, DiffExplanationResult, DiffFileExplanation, DiffPlainHighlight, DiffPlainSummary, ExplainSourceMode, FileCategory } from '../types.js';
import { dataHome, writePrivateJson, type ConfigStore } from '../store/configStore.js';
import { classifyFile, isVisualFrontendFile } from '../git/fileClassifier.js';
import { getBranchDiff, getFilePatch, mapLimit, repoHash, resolveRefToSha } from '../git/tree.js';
import { callJsonLlmStream, aiModelName, diffFileTextSchema, diffPlainHighlightSchema, diffNarrativeSchema, diffPlainSummarySchema, explainCodeDiff } from './providers.js';

import { branchReportSchema, reportSourceSchema, resolveBranchReport } from '../store/branchReportStore.js';
import { agentOnlyReason, externalReportSource } from './reportAnalysis.js';
import { aiAbortError, explanationStreamProgress, getFlightStatus, isAiAbort, runFlight, type AiFlightOptions } from './aiStreamFlight.js';
import { codexExplainOptions, explainCodeDiffWithCodex, LOCAL_CODEX_NAME } from './codexExplain.js';

const cachedResult = diffNarrativeSchema.extend({
    cacheKey: z.string(), cached: z.boolean(), aiPowered: z.boolean(), aiProvider: z.string().optional(),
    aiModel: z.string().optional(), fallbackReason: z.string().optional(), createdAt: z.iso.datetime(),
    baseRef: z.string(), targetRef: z.string(), baseSha: z.string(), targetSha: z.string(),
    sourceKind: z.enum(['external-agent', 'builtin-agent', 'builtin-api', 'static']).optional(),
    agentName: z.string().optional(), reportSource: reportSourceSchema.optional(), reportMarkdown: z.string().optional(),
    reportStale: z.boolean().optional(), reportSha: z.string().optional(), staleReport: branchReportSchema.optional(),
    explainSourceMode: z.enum(['agent-first', 'agent-only', 'builtin']).optional(),
    plainSummary: diffPlainSummarySchema.extend({ highlights: z.array(diffPlainHighlightSchema) }),
    files: z.array(diffFileTextSchema.extend({ category: z.enum(['frontend', 'backend', 'config', 'test', 'other']) }))
});

async function readCached(file: string) {
    try {
        return cachedResult.safeParse(JSON.parse(await readFile(file, 'utf8'))).data;
    } catch (error) {
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
}

export async function loadCachedDiffExplanations(hash: string, mode: ExplainSourceMode, targetShas: ReadonlySet<string>) {
    const dir = path.join(dataHome(), 'diff-explain', hash);
    const files = await readdir(dir).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    const entries = await mapLimit(files.filter(file => /^[0-9a-f]{16}\.json$/.test(file)), 6, async file => {
        const result = await readCached(path.join(dir, file));
        if (result && result.cacheKey + '.json' === file && result.explainSourceMode === mode && targetShas.has(result.targetSha)) return result;
    });
    return entries.filter(entry => entry !== undefined).sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt) || a.cacheKey.localeCompare(b.cacheKey));
}

const categories: Record<FileCategory, { label: string; impact: string; review: string }> = {
    backend: { label: '后端', impact: '变更作用于服务端逻辑或开发工具。', review: '用已有调用和边界输入核对输出与错误处理。' },
    frontend: { label: '前端', impact: '引用该文件的页面可能改变渲染或交互行为。', review: '在受影响的页面复查显示、事件和状态切换。' },
    config: { label: '配置或文档', impact: '使用这些配置或说明的环境可能需要同步调整。', review: '核对变更项的使用位置、默认值和说明。' },
    test: { label: '测试', impact: '会影响这些用例所验证的行为。', review: '运行变更的用例，核对断言和实际行为。' },
    other: { label: '其他', impact: '影响取决于项目中引用此文件的位置。', review: '查找引用位置，确认使用方仍能读取和使用该文件。' }
};

const typeBlock = /^(?:export\s+)?(?:declare\s+)?(?:interface|type)\s+([\w$]+)\b[^{]*\{[^}]*$/;
function* changedLines(patch: string[], sign: '+' | '-') {
    let inHunk = false;
    let owner: string | undefined;
    for (const row of patch) {
        if (row.startsWith('@@ ')) {
            inHunk = true;
            owner = typeBlock.exec(row.slice(row.indexOf('@@', 2) + 2).trim())?.[1];
        } else if (inHunk && (row[0] === sign || row[0] === ' ')) {
            const line = row.slice(1).trim();
            if (line.startsWith('}')) owner = undefined;
            else owner = typeBlock.exec(line)?.[1] ?? owner;
            if (row[0] === sign) yield { line, owner };
        }
    }
}

const declaration = /(?:^|\s)(function\s*\*?|class|interface|type|enum|const|let|def|func|fn|struct|trait|model)\s+([\p{L}_$][\p{L}\w$]*)/u;
const endpoint = /\b(?:[\w$]*(?:app|router)|server|fastify)\.(get|post|put|patch|delete|head|options|all)\s*\(\s*['"`]([^'"`]+)['"`]/i;

function mentionsAccess(text: string) {
    const words = text.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ');
    return /登录|登出|权限|鉴权|授权|认证|身份验证|安全|\b(?:auth|oauth2?|login|logout|sign[ -]?(?:in|out)|permissions?|authenticated?|authentication|authorized?|authorization|security)\b/i.test(words);
}

function describeLines(patch: string[], sign: '+' | '-') {
    const symbols = new Set<string>();
    const contracts = new Map<string, string>();
    const routes: string[] = [];
    let touchesAccess = false;
    let example: string | undefined;
    for (const { line, owner } of changedLines(patch, sign)) {
        touchesAccess ||= mentionsAccess(line);
        if (!example && /[\p{L}\d]/u.test(line)) example = line.slice(0, 140);
        const member = owner && /^(?:readonly\s+)?([\w$]+)\??\s*:/.exec(line);
        if (member) {
            const name = `${owner}.${member[1]}`;
            contracts.set(name, line);
            symbols.add(name);
        }
        const route = endpoint.exec(line);
        if (route) {
            const name = `${route[1].toUpperCase()} ${route[2]}`;
            routes.push(name);
            contracts.set(name, name);
            symbols.add(name);
        }
        const decl = declaration.exec(line);
        if (decl) {
            const [, kind, name] = decl;
            symbols.add(name);
            if (/\b(?:export|pub|public)\b/.test(line) || /^(?:interface|type|model)$/.test(kind)) {
                contracts.set(name, /^(interface|type|model)$/.test(kind) ? line : line.split('{', 1)[0].trim());
            }
        }
        const exports = /^export\s*\{([^}]+)\}/.exec(line);
        if (exports) for (const name of exports[1].split(',').map(n => n.trim()).filter(Boolean)) contracts.set(name, name);
    }
    return { symbols: [...symbols], contracts, example, routes, touchesAccess };
}

function sideLogic(side: ReturnType<typeof describeLines>, count: number, added: boolean) {
    if (!count) return added ? '目标版本没有新增文本行。' : '基准版本没有移除文本行。';
    const symbols = side.symbols.length ? `，涉及 ${side.symbols.slice(0, 5).join('、')}` : '';
    const example = side.example ? ` 其中一处为「${side.example}」。` : '';
    return `${added ? '目标版本加入' : '基准版本移除'} ${count} 行${symbols}。${example}`;
}

function explainFile(file: ChangedFileStat, patch: string) {
    const category = file.category ?? classifyFile(file.path);
    const hints = categories[category];
    const lines = patch.split('\n');
    const before = describeLines(lines, '-'), after = describeLines(lines, '+');
    const removed = [...before.contracts.keys()].filter(key => !after.contracts.has(key));
    const added = [...after.contracts.keys()].filter(key => !before.contracts.has(key));
    const revised = [...after.contracts.keys()].filter(key => before.contracts.has(key) && before.contracts.get(key) !== after.contracts.get(key));
    const contracts = [
        removed.length && `移除 ${removed.join('、')}`,
        added.length && `新增 ${added.join('、')}`,
        revised.length && `修改 ${revised.join('、')} 的声明`
    ].filter(Boolean).join('，');
    const isNew = /^new file mode /m.test(patch), isDeleted = /^deleted file mode /m.test(patch);
    const binary = /^Binary files /m.test(patch);
    const action = isNew ? '新增' : isDeleted ? '删除' : '修改';
    const summary = `${action}${hints.label}文件 ${file.path}（+${file.additions} / -${file.deletions} 行）。`;
    const impact = contracts ? `${contracts}，相关调用或类型引用需要核对。` : hints.impact;
    const reviewPoints = [hints.review];
    if (contracts) reviewPoints.unshift(`逐项检查声明及调用位置：${contracts}。`);
    if (binary) reviewPoints.unshift('用对应工具打开两个版本，对比二进制内容与读取结果。');
    const explanation: DiffFileExplanation = {
        path: file.path, category, summary,
        beforeLogic: isNew ? '基准版本中没有此文件。' : binary ? '基准版本使用原二进制内容。' : sideLogic(before, file.deletions, false),
        afterLogic: isDeleted ? '目标版本中已移除此文件。' : binary ? '目标版本使用新的二进制内容。' : sideLogic(after, file.additions, true),
        impact, reviewPoints
    };
    const risk = removed.length ? `仍引用 ${removed.join('、')} 的调用方可能失效。`
        : revised.length ? `需核对 ${revised.join('、')} 的新声明与现有调用是否兼容。`
        : isDeleted ? '仍引用此文件的位置可能无法正常加载。' : '';
    return {
        explanation, contract: contracts && `${file.path}：${contracts}。`, risk: risk && `${file.path}：${risk}`, action,
        beforeRoutes: before.routes, afterRoutes: after.routes,
        touchesAccess: before.touchesAccess || after.touchesAccess || mentionsAccess(file.path)
    };
}

async function collectEvidence(repo: string, base: string, target: string) {
    const diff = await getBranchDiff(repo, base, target);
    return mapLimit(diff.files, 4, async file => {
        const { patch } = diff.files.length === 1 && !diff.truncated ? diff : await getFilePatch(repo, base, target, file.path);
        return { ...explainFile(file, patch), snippet: patch.slice(0, 3000), weight: file.additions + file.deletions };
    });
}

type Evidence = Awaited<ReturnType<typeof collectEvidence>>;

function promptInput(evidence: Evidence) {
    const priority = (item: Evidence[number]) => ['backend', 'frontend'].includes(item.explanation.category) ? 0 : 1;
    let patch = '';
    const paths: string[] = [];
    for (const { explanation, snippet } of [...evidence].sort((a, b) => priority(a) - priority(b))) {
        const header = `\n文件 ${explanation.path}（${categories[explanation.category].label}）\n`;
        const remaining = 13200 - patch.length - header.length;
        if (remaining <= 0) break;
        paths.push(explanation.path);
        patch += header + snippet.slice(0, remaining);
    }
    return { paths, patch };
}

function businessHighlight(items: Evidence, touchesAccess: boolean): DiffPlainHighlight {
    const backend = items.filter(item => item.explanation.category === 'backend');
    // 按整份差异比较入口，跨文件移动也能识别为同一个办理入口。
    const before = new Set(backend.flatMap(item => item.beforeRoutes));
    const after = new Set(backend.flatMap(item => item.afterRoutes));
    const adds = [...after].some(route => !before.has(route));
    const removes = [...before].some(route => !after.has(route));
    let title = backend.length ? '后台办理业务的步骤有调整' : '页面整理和传递资料的方式有调整';
    let whatChanged = backend.length ? '新版调整了后台接收业务后执行的步骤。' : '新版调整了页面准备或传递资料时所依据的规则。';
    let userImpact = backend.length ? '提交相同的资料时，得到的结果或后续办理步骤可能与以前不同。' : '填写的内容能否传到下一步，取决于各个环节能否按相同的规则接收资料。';
    if (adds || removes) {
        title = adds && removes ? '后台更换了部分业务入口' : adds ? '后台新增了业务入口' : '后台撤下了部分业务入口';
        whatChanged = [removes && '部分原有的办理入口已撤下', adds && '新版提供了新的办理入口'].filter(Boolean).join('，') + '。';
        userImpact = removes ? '仍从旧入口办理的业务可能会中断。' : '要查询或提交资料时，页面或其他系统现在多了一个可用入口。';
    } else if (touchesAccess) {
        title = (backend.length ? '后台' : '页面') + '核对身份或权限的步骤有调整';
        whatChanged = '新版调整了与登录身份或操作权限有关的处理。';
        userImpact = '使用不同身份办理同一件事时，能看到的资料或能执行的操作可能有变化。';
    } else if (before.size) {
        title = '后台沿用了原有业务入口';
        whatChanged = '新版保留了原有的办理入口，后台接手这些请求的部分有调整。';
        userImpact = '仍可从熟悉的入口发起办理，提交资料后收到的结果需要核对。';
    } else if (backend.some(item => item.contract)) {
        title = '后台与其他功能的衔接方式有调整';
        whatChanged = '原先供其他功能使用的数据格式或办理方式有了调整。';
        userImpact = '沿用旧方式提交或读取资料时，可能收不到预期的结果。';
    }
    if (backend.length && backend.length < items.length) {
        title += '，页面传递资料的方式也有调整';
        whatChanged += '页面整理或传递资料的步骤也有调整。';
    }
    return {
        title, whatChanged, userImpact, relatedFiles: items.map(item => item.explanation.path),
        category: touchesAccess ? '权限与安全' : adds && !removes ? '功能新增' : '体验与逻辑优化'
    };
}

function staticPlainSummary(evidence: Evidence): DiffPlainSummary {
    if (!evidence.length) return {
        headline: '两个版本暂无功能与行为差异。', highlights: [], attentionPoints: ['本次无需额外回归验证。']
    };

    const business: Evidence = [], visual: string[] = [], maintenance: Evidence = [], tests: Evidence = [];
    for (const item of evidence) {
        const { category, path } = item.explanation;
        if (category === 'frontend' && isVisualFrontendFile(path)) visual.push(path);
        else if (category === 'backend' || category === 'frontend') business.push(item);
        else if (category === 'test') tests.push(item);
        else maintenance.push(item);
    }

    const highlights: DiffPlainHighlight[] = [];
    const attentionPoints: string[] = [];
    if (business.length) {
        const access = business.filter(item => item.touchesAccess);
        const accessWeight = access.reduce((total, item) => total + item.weight, 0);
        const otherWeight = business.reduce((total, item) => total + item.weight, 0) - accessWeight;
        highlights.push(businessHighlight(business, access.length > 0 && accessWeight >= otherWeight));
        attentionPoints.push(business.some(item => item.risk)
            ? '用旧版已有的资料走一遍原来的办理流程，核对每一步和最终结果。'
            : '用一笔熟悉的业务资料走完流程，核对收到的内容和实际办理结果。');
        if (access.length) attentionPoints.push('分别使用有权限和无权限的账号操作，核对各自能看到和办理的内容。');
    }
    if (visual.length) {
        const stylesOnly = visual.every(file => /\.(?:css|scss|sass|less)$/i.test(file));
        highlights.push({
            title: stylesOnly ? '页面样式有调整' : '页面展示或操作方式有调整',
            whatChanged: stylesOnly ? '同一页面现在按新版样式显示，内容的外观或排列可能与原版不同。' : '新版调整了页面呈现内容或响应操作的方式。',
            userImpact: stylesOnly ? '在不同大小的屏幕上，阅读内容和点选按钮的体验可能有变化。' : '用户在原来的页面上可能看到不同的内容，或在操作后收到不同的反馈。',
            category: '体验与逻辑优化', relatedFiles: visual
        });
        attentionPoints.push('打开受影响的页面，核对显示内容，再完成一次常用操作。');
    }
    const primary = highlights.map(card => card.title);
    if (maintenance.length) {
        const topics = new Set(maintenance.map(({ explanation }) => explanation.category === 'other' ? '配套资料'
            : /\.(?:mdx?|txt)$/i.test(explanation.path) ? '使用说明' : '运行设置'));
        const subject = [...topics].join('、');
        const action = maintenance.every(item => item.action === '新增') ? '补充' : maintenance.every(item => item.action === '删除') ? '移除' : '修订';
        highlights.push({
            title: `${subject}有更新`, whatChanged: `相比旧版，这次${action}了部分${subject}。`,
            userImpact: topics.has('运行设置') ? '沿用旧设置的环境可能需要调整才能按预期运行。' : '查阅或使用这些资料时，旧版内容可能已经不适用。',
            category: topics.has('运行设置') ? '性能与稳定性' : '体验与逻辑优化',
            relatedFiles: maintenance.map(item => item.explanation.path)
        });
        attentionPoints.push(topics.has('运行设置') ? '按新版设置实际启动一次，核对常用功能是否可用。' : '对照更新的资料走一遍常用流程，核对说明与实际结果。');
    }
    if (tests.length) {
        const added = tests.every(item => item.action === '新增'), removed = tests.every(item => item.action === '删除');
        highlights.push({
            title: '发布前的自动检查有调整',
            whatChanged: added ? '新版增加了自动核对业务结果的检查。' : removed ? '原先用于核对结果的部分自动检查已移除。' : '新版调整了自动检查的步骤或对正确结果的判断。',
            userImpact: '发布前会按新版检查判断业务是否正常，能被提前发现的问题取决于这些检查覆盖的情形。',
            category: '性能与稳定性', relatedFiles: tests.map(item => item.explanation.path)
        });
        attentionPoints.push('运行新版的自动检查，核对关键业务仍有对应的检查结果。');
    }
    const candidates = evidence.filter(({ explanation }) => explanation.category === 'backend' || explanation.category === 'frontend');
    const ranked = candidates.length ? candidates : evidence;
    const mainFiles = [...new Set(ranked.filter(item => item.weight * 2 >= ranked[0].weight)
        .map(item => path.posix.basename(item.explanation.path)))].slice(0, 3);
    const headline = (primary.length ? primary : highlights.map(card => card.title)).join('，') +
        `（主要涉及 ${mainFiles.join('、')}）。`;
    return { headline, highlights, attentionPoints: attentionPoints.slice(0, 3) };
}

function staticExplanation(evidence: Evidence) {
    const ranked = [...evidence].sort((a, b) => b.weight - a.weight);
    const files = ranked.map(item => item.explanation);
    const contractChanges = ranked.map(item => item.contract).filter(Boolean);
    const risks = ranked.map(item => item.risk).filter(Boolean);
    const counts = Object.keys(categories).map(key => {
        const category = key as FileCategory;
        const count = files.filter(file => file.category === category).length;
        return count ? `${categories[category].label} ${count} 个` : '';
    }).filter(Boolean);
    const overview = files.length ? `共改动 ${files.length} 个文件（${counts.join('、')}）。${ranked[0].contract || files[0].summary}` : '两个版本之间没有文件差异。';
    return { overview, contractChanges, risks, files, plainSummary: staticPlainSummary(ranked) };
}

function failureReason(error: unknown) {
    // 服务商的错误详情可能带回凭据，不把原文写进可持久化的讲解。
    const message = error instanceof Error ? error.message : '';
    const status = /AI 服务请求失败（(\d+)/.exec(message)?.[1];
    if (status) return `AI 服务请求失败（${status}），已使用本地差异讲解。`;
    if (error instanceof SyntaxError || message.startsWith('AI 返回')) return 'AI 返回的讲解格式无效，已使用本地差异讲解。';
    return 'AI 调用未成功，已使用本地差异讲解。';
}

async function explainEvidence(
    repo: string, targetRef: string, ai: AiConfigInput, evidence: Evidence, report: BranchChangeReport | null,
    codex: Awaited<ReturnType<typeof codexExplainOptions>> | undefined,
    options: {
        signal: AbortSignal;
        onStatus: (message: string) => void;
        onDelta: (text: string) => void;
        onReasoning: (chunk: string, totalChars: number) => void;
        deps?: ExplainBranchDiffOptions['deps'];
    }
) {
    const local = staticExplanation(evidence);
    if (report && !report.stale) return {
        ...externalReportSource(report), overview: report.overview, contractChanges: report.contractChanges, risks: report.risks, files: local.files,
        plainSummary: { headline: report.headline, attentionPoints: report.attentionPoints, highlights: report.plainChanges.length
            ? report.plainChanges : [{ title: report.headline, whatChanged: report.overview, userImpact: report.overview, category: '体验与逻辑优化' as const }] }
    };
    const fallback = { ...local, sourceKind: 'static' as const, aiPowered: false };
    if (ai.explainSourceMode === 'agent-only') return { ...fallback, fallbackReason: agentOnlyReason(report) };
    if (!codex && (ai.provider === 'none' || !ai.apiKey)) {
        return { ...fallback, fallbackReason: '未配置可用的 AI 密钥，已使用本地差异讲解。' };
    }
    if (!evidence.length) return fallback;

    let analysis: Awaited<ReturnType<typeof explainCodeDiff>>;
    try {
        const input = promptInput(evidence);
        const { deps, signal, onStatus, onDelta, onReasoning } = options;
        onStatus('正在生成 AI 差异讲解…');
        if (codex) {
            analysis = await (deps?.explainWithCodexFn ?? explainCodeDiffWithCodex)(repo, targetRef, input,
                { ...codex, signal, onStatus });
            signal.throwIfAborted();
            onDelta(analysis.overview);
        } else {
            analysis = await (deps?.explainCodeDiffFn ?? explainCodeDiff)(ai, input, undefined,
                { signal, onDelta, onReasoning, requestJsonStream: deps?.callJsonStreamFn });
        }
    } catch (error) {
        options.signal.throwIfAborted();
        if (isAiAbort(error)) throw error;
        return { ...fallback, fallbackReason: codex ? '本地 Codex 解读失败，已使用本地差异讲解。' : failureReason(error) };
    }
    const byPath = new Map(analysis.files.map(file => [file.path, file]));
    const uncovered = evidence.filter(item => !byPath.has(item.explanation.path));
    const completeList = (values: string[], field: 'risk' | 'contract') => [...new Set([
        ...values, ...(values.length ? uncovered : evidence).map(item => item[field]).filter(Boolean)
    ])];
    const files = local.files.map(file => {
        const model = byPath.get(file.path);
        return model ? { ...file, ...model, reviewPoints: model.reviewPoints.length ? model.reviewPoints : file.reviewPoints } : file;
    });
    return {
        overview: analysis.overview, contractChanges: completeList(analysis.contractChanges, 'contract'),
        risks: completeList(analysis.risks, 'risk'), files, plainSummary: analysis.plainSummary ?? local.plainSummary,
        aiPowered: true, aiProvider: ai.provider, aiModel: codex?.model ?? aiModelName(ai),
        ...(codex ? { sourceKind: 'builtin-agent' as const, agentName: LOCAL_CODEX_NAME } : { sourceKind: 'builtin-api' as const })
    };
}

export interface ExplainBranchDiffOptions extends AiFlightOptions<DiffExplanationResult> {
    deps?: {
        explainCodeDiffFn?: typeof explainCodeDiff;
        explainWithCodexFn?: typeof explainCodeDiffWithCodex;
        callJsonStreamFn?: typeof callJsonLlmStream;
    };
}

export function diffAiConfigured(ai: AiConfigInput): boolean {
    return ai.explainSourceMode !== 'agent-only'
        && (ai.provider === 'codex-agent' || (ai.provider !== 'none' && !!ai.apiKey?.trim()));
}

async function prepareBranchDiff(repo: string, baseRef: string, targetRef: string, store: ConfigStore,
    config = store.effectiveAi()
) {
    const base = resolveRefToSha(repo, baseRef);
    const [baseSha, targetSha, effective] = await Promise.all([base, baseRef === targetRef ? base : resolveRefToSha(repo, targetRef), config]);
    const ai = { ...effective, apiKey: effective.apiKey?.trim() };
    const hash = repoHash(repo);
    const sourceMode = ai.explainSourceMode ?? 'agent-first';
    const report = sourceMode === 'builtin' ? null : await resolveBranchReport(repo, targetRef, targetSha);
    const codex = ai.provider === 'codex-agent' && sourceMode !== 'agent-only' && (!report || report.stale)
        ? await codexExplainOptions(ai, store) : undefined;
    const cacheKey = createHash('sha256').update(JSON.stringify([
        'v4', hash, baseSha, targetSha, ai.provider, ai.model || '', !!ai.apiKey, sourceMode,
        ...(report ? [report.id] : []), ...(codex ? [codex.model, codex.effort] : [])
    ])).digest('hex').slice(0, 16);
    const cacheFile = path.join(dataHome(), 'diff-explain', hash, `${cacheKey}.json`);
    return { repo, baseRef, targetRef, baseSha, targetSha, ai, codex, sourceMode, report, cacheKey, cacheFile };
}

type BranchDiffContext = Awaited<ReturnType<typeof prepareBranchDiff>>;

function isFailedAiExplanation(ai: AiConfigInput, result: DiffExplanationResult): boolean {
    return diffAiConfigured(ai) && !result.aiPowered && Boolean(result.fallbackReason);
}

async function cachedBranchDiff(context: BranchDiffContext): Promise<DiffExplanationResult | undefined> {
    const { cacheFile, cacheKey, baseSha, targetSha, baseRef, targetRef, ai } = context;
    const cached = await readCached(cacheFile);
    if (cached?.cacheKey === cacheKey && cached.baseSha === baseSha && cached.targetSha === targetSha && !isFailedAiExplanation(ai, cached)) {
        return { ...cached, baseRef, targetRef, cached: true };
    }
}

function runBranchDiff(context: BranchDiffContext, forceRefresh: boolean, options: ExplainBranchDiffOptions) {
    const { repo, baseRef, targetRef, baseSha, targetSha, ai, report, codex, sourceMode, cacheKey, cacheFile } = context;
    const withRefs = (result: DiffExplanationResult) => result.baseRef === baseRef && result.targetRef === targetRef
        ? result : { ...result, baseRef, targetRef };
    const { onEvent } = options;
    return runFlight<DiffExplanationResult>(cacheKey, { ...options, onEvent: onEvent && (event => {
        onEvent(event.type === 'done' ? { ...event, result: withRefs(event.result) } : event);
    }) }, async (signal, emit) => {
        if (!forceRefresh) {
            // 排队期间可能已有前台请求填充缓存。
            const cached = await cachedBranchDiff(context);
            signal.throwIfAborted();
            if (cached) return cached;
        }
        emit({ type: 'status', message: '正在整理分支代码差异…' });
        // 分支名可以在请求期间移动。读取已解析的提交，并确认工作区证据属于同一快照。
        const evidence = await collectEvidence(repo, baseRef === '__working__' ? baseRef : baseSha, targetRef === '__working__' ? targetRef : targetSha);
        const workingSha = baseRef === '__working__' ? baseSha : targetRef === '__working__' ? targetSha : undefined;
        if (workingSha && await resolveRefToSha(repo, '__working__') !== workingSha) throw new Error('读取差异期间工作区已变更，请重试');
        signal.throwIfAborted();
        const explanation = await explainEvidence(repo, targetRef, ai, evidence, report, codex, {
            signal, deps: options.deps,
            onStatus: message => emit({ type: 'status', message }),
            ...explanationStreamProgress(emit)
        });
        const result: DiffExplanationResult = {
            cacheKey, cached: false, baseRef, baseSha, targetRef, targetSha, ...explanation, explainSourceMode: sourceMode,
            ...(report?.stale ? { reportStale: true, reportSha: report.headSha, staleReport: report } : {}),
            createdAt: new Date().toISOString()
        };
        if (!isFailedAiExplanation(ai, result)) await writePrivateJson(cacheFile, result, signal);
        return result;
    }).then(withRefs);
}

export async function explainBranchDiff(repo: string, baseRef: string, targetRef: string, store: ConfigStore,
    forceRefresh = false, options: ExplainBranchDiffOptions = {}
): Promise<DiffExplanationResult> {
    const context = await prepareBranchDiff(repo, baseRef, targetRef, store);
    const cached = forceRefresh ? undefined : await cachedBranchDiff(context);
    if (options.signal?.aborted) throw aiAbortError();
    if (cached) {
        options.onEvent?.({ type: 'done', result: cached, cached: true });
        return cached;
    }
    return runBranchDiff(context, forceRefresh, options);
}

export async function peekBranchDiffExplain(repo: string, baseRef: string, targetRef: string, store: ConfigStore) {
    const context = await prepareBranchDiff(repo, baseRef, targetRef, store);
    const cached = await cachedBranchDiff(context);
    return {
        status: cached ? 'cached' as const : getFlightStatus(context.cacheKey),
        ...(cached ? { cached } : {}),
        aiConfigured: diffAiConfigured(context.ai),
        cacheKey: context.cacheKey
    };
}

export async function preloadBranchDiffExplain(repo: string, baseRef: string, targetRef: string, store: ConfigStore, scopeKey: string) {
    const ai = await store.effectiveAi();
    if (!diffAiConfigured(ai)) return { status: 'skipped', reason: 'ai-not-configured' } as const;
    const context = await prepareBranchDiff(repo, baseRef, targetRef, store, Promise.resolve(ai));
    if (await cachedBranchDiff(context)) return { status: 'cached' } as const;
    const status = getFlightStatus(context.cacheKey) === 'in-flight' ? 'in-flight' : 'started';
    if (status === 'started') {
        void runBranchDiff(context, false, { priority: 'background', scopeKey }).catch(() => {});
    }
    return { status, scopeKey } as const;
}
