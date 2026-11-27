import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { AiConfigInput, ChangedFileStat, DiffExplanationResult, DiffFileExplanation, FileCategory } from '../types.js';
import { dataHome, writePrivateJson, type ConfigStore } from '../store/configStore.js';
import { classifyFile } from '../git/fileClassifier.js';
import { getBranchDiff, getFilePatch, mapLimit, repoHash, resolveRefToSha } from '../git/tree.js';
import { aiModelName, diffFileTextSchema, diffNarrativeSchema, explainCodeDiff } from './providers.js';

const cachedResult = diffNarrativeSchema.extend({
    cacheKey: z.string(), cached: z.boolean(), aiPowered: z.boolean(), aiProvider: z.string().optional(),
    aiModel: z.string().optional(), fallbackReason: z.string().optional(), createdAt: z.iso.datetime(),
    baseRef: z.string(), targetRef: z.string(), baseSha: z.string(), targetSha: z.string(),
    files: z.array(diffFileTextSchema.extend({ category: z.enum(['frontend', 'backend', 'config', 'test', 'other']) }))
});

async function readCached(file: string, key: string, baseSha: string, targetSha: string) {
    try {
        const result = cachedResult.safeParse(JSON.parse(await readFile(file, 'utf8')));
        if (result.success && result.data.cacheKey === key && result.data.baseSha === baseSha && result.data.targetSha === targetSha) {
            return result.data;
        }
    } catch (error) {
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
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

function describeLines(patch: string[], sign: '+' | '-') {
    const symbols = new Set<string>();
    const contracts = new Map<string, string>();
    let example: string | undefined;
    for (const { line, owner } of changedLines(patch, sign)) {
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
    return { symbols: [...symbols], contracts, example };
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
    return { explanation, contract: contracts && `${file.path}：${contracts}。`, risk: risk && `${file.path}：${risk}` };
}

async function collectEvidence(repo: string, base: string, target: string) {
    const diff = await getBranchDiff(repo, base, target);
    return mapLimit(diff.files, 4, async file => {
        const { patch } = diff.files.length === 1 && !diff.truncated ? diff : await getFilePatch(repo, base, target, file.path);
        return { ...explainFile(file, patch), snippet: patch.slice(0, 3000) };
    });
}

type Evidence = Awaited<ReturnType<typeof collectEvidence>>;

function promptInput(evidence: Evidence) {
    const priority = (item: Evidence[number]) => ['backend', 'frontend'].includes(item.explanation.category) ? 0 : 1;
    let patch = '';
    const paths: string[] = [];
    for (const { explanation, snippet } of [...evidence].sort((a, b) => priority(a) - priority(b))) {
        const header = `\n文件 ${explanation.path}（${categories[explanation.category].label}）\n`;
        const remaining = 14000 - patch.length - header.length;
        if (remaining <= 0) break;
        paths.push(explanation.path);
        patch += header + snippet.slice(0, remaining);
    }
    return { paths, patch };
}

function staticExplanation(evidence: Evidence) {
    const files = evidence.map(item => item.explanation);
    const contractChanges = evidence.map(item => item.contract).filter(Boolean);
    const risks = evidence.map(item => item.risk).filter(Boolean);
    const counts = Object.keys(categories).map(key => {
        const category = key as FileCategory;
        const count = files.filter(file => file.category === category).length;
        return count ? `${categories[category].label} ${count} 个` : '';
    }).filter(Boolean);
    const overview = files.length ? `共改动 ${files.length} 个文件（${counts.join('、')}）。${contractChanges[0] || files[0].summary}` : '两个版本之间没有文件差异。';
    return { overview, contractChanges, risks, files };
}

function failureReason(error: unknown) {
    // 服务商的错误详情可能带回凭据，不把原文写进可持久化的讲解。
    const message = error instanceof Error ? error.message : '';
    const status = /AI 服务请求失败（(\d+)/.exec(message)?.[1];
    if (status) return `AI 服务请求失败（${status}），已使用本地差异讲解。`;
    if (error instanceof SyntaxError || message.startsWith('AI 返回')) return 'AI 返回的讲解格式无效，已使用本地差异讲解。';
    return 'AI 调用未成功，已使用本地差异讲解。';
}

async function explainEvidence(ai: AiConfigInput, evidence: Evidence) {
    const local = staticExplanation(evidence);
    if (ai.provider === 'none' || !ai.apiKey) {
        return { ...local, aiPowered: false, fallbackReason: '未配置可用的 AI 密钥，已使用本地差异讲解。' };
    }
    if (!evidence.length) return { ...local, aiPowered: false };

    let analysis: Awaited<ReturnType<typeof explainCodeDiff>>;
    try {
        analysis = await explainCodeDiff(ai, promptInput(evidence));
    } catch (error) {
        return { ...local, aiPowered: false, fallbackReason: failureReason(error) };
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
        risks: completeList(analysis.risks, 'risk'), files, aiPowered: true, aiProvider: ai.provider, aiModel: aiModelName(ai)
    };
}

export async function explainBranchDiff(repo: string, baseRef: string, targetRef: string, store: ConfigStore, forceRefresh = false): Promise<DiffExplanationResult> {
    const base = resolveRefToSha(repo, baseRef);
    const [baseSha, targetSha, config] = await Promise.all([base, baseRef === targetRef ? base : resolveRefToSha(repo, targetRef), store.effectiveAi()]);
    const ai = { ...config, apiKey: config.apiKey?.trim() };
    const hash = repoHash(repo);
    const cacheKey = createHash('sha256').update(JSON.stringify(['v1', hash, baseSha, targetSha, ai.provider, ai.model || '', !!ai.apiKey])).digest('hex').slice(0, 16);
    const cacheFile = path.join(dataHome(), 'diff-explain', hash, `${cacheKey}.json`);
    if (!forceRefresh) {
        const cached = await readCached(cacheFile, cacheKey, baseSha, targetSha);
        if (cached) return { ...cached, baseRef, targetRef, cached: true };
    }

    // 分支名可以在请求期间移动。读取已解析的提交，并确认工作区证据属于同一快照。
    const evidence = await collectEvidence(repo, baseRef === '__working__' ? baseRef : baseSha, targetRef === '__working__' ? targetRef : targetSha);
    const workingSha = baseRef === '__working__' ? baseSha : targetRef === '__working__' ? targetSha : undefined;
    if (workingSha && await resolveRefToSha(repo, '__working__') !== workingSha) throw new Error('读取差异期间工作区已变更，请重试');
    const result: DiffExplanationResult = {
        cacheKey, cached: false, baseRef, baseSha, targetRef, targetSha,
        ...await explainEvidence(ai, evidence), createdAt: new Date().toISOString()
    };
    await writePrivateJson(cacheFile, result);
    return result;
}
