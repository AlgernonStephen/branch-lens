import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { canonicalFile, repoConversationMatcher } from '../agent/conversationFiles.js';
import { chronicleSourcesVersion, readAllChronicleTurns, sessionSourceCacheKey } from '../agent/providers/registry.js';
import type { TaskStore } from '../agent/taskStore.js';
import { buildChronicleGraph } from '../git/chronicleGraph.js';
import { classifyFile } from '../git/fileClassifier.js';
import { git, inspectRepo, repoHash, resolveRefToSha } from '../git/tree.js';
import { listResolvedBranchReports, listStoredBranchReports } from '../store/branchReportStore.js';
import { cancelChronicleJob, chronicleCacheFile, chronicleNodeCacheFile, finishChronicleJob, getChronicleJob, resolveAgentChronicles,
    startChronicleJob, withChronicleCacheLock } from '../store/chronicleStore.js';
import { chronicleFileStatKey, chronicleNodeKey, lookupChronicleNodeCache, updateChronicleNodeCache } from '../store/chronicleNodeCache.js';
import { parseBranchReportMarkdown } from '../store/branchReportMarkdown.js';
import { dataHome, writePrivateJson, type ConfigStore } from '../store/configStore.js';
import { normalizeVerification } from '../types.js';
import type {
    AgentChronicleEntryInput, AgentChroniclePhaseInput, AgentTask, BranchAnalysis, BranchChangeReport, ChronicleNode,
    ChronicleGranularity, ChronicleOriginKind, ChroniclePhase, DiffExplanationResult, DshActiveContext, ProjectChronicle,
    RepoTreeResponse, SessionSourcesConfig, StoredAgentChronicle
} from '../types.js';
import { branchAnalysisSettings, loadCachedBranchAnalyses } from './branchAnalysis.js';
import { synthesizeProjectChronicleWithCodex } from './codexExplain.js';
import { loadCachedDiffExplanations } from './diffExplain.js';
import { callJsonLlm } from './providers.js';
import { buildDshConversationGraph, buildRequirementChronicle } from './requirementChronicle.js';
import { traceText } from './executionTraceLog.js';
import { humanizeChronicleNode, needsPlainTitle } from './chronicleHumanizer.js';
import { buildLocalPhaseSummary, mechanicalPhaseText } from './chroniclePhaseSummary.js';
import { applyChronicleNodeText, applyChroniclePhases, chronicleCandidates, chronicleOutputSchema, chroniclePhaseSummariesSchema,
    enrichChronicleNodes, enrichChroniclePhaseSummaries, isHumanPhaseSummary,
    type ChronicleEnricher, type ChronicleNarrative, type ChronicleNodeHints, type ChronicleNodeText } from './chronicleEnricher.js';

const labels: Record<ChronicleOriginKind, string> = {
    'agent-chronicle': '开发 Agent 历程', 'agent-report': '开发 Agent 分支说明', 'branch-lens-task': 'BranchLens 任务',
    'ai-synthesis': 'AI 综合整理', 'git-static': 'Git 记录'
};
const statuses: Record<ChronicleNode['status'], string> = {
    merged: '已合入', active: '进行中', trunk: '主干', working: '未提交', accepted: '已采纳', archived: '已归档'
};
const localPhases = [
    { id: 'git-history', title: '主干演进', goal: '回顾主干版本与历史分叉点', summary: '' },
    { id: 'git-branches', title: '分支与任务迭代', goal: '追踪各项改动的来源与去向', summary: '' }
];

function matchEntries(nodes: ChronicleNode[], entries: AgentChronicleEntryInput[], baseBranch: string, stale: boolean) {
    const byNode = new Map<string, AgentChronicleEntryInput[]>();
    const refs = new Set(nodes.map(node => node.ref));
    for (const entry of entries) {
        const shas = [entry.sha, ...(entry.commitShas ?? [])].filter((sha): sha is string => !!sha);
        let best: ChronicleNode | undefined;
        let bestScore = 0;
        for (const node of nodes) {
            const aliases = [node.title, node.ref, ...(node.evidence.commitMessages?.slice(0, 1) ?? [])];
            const titleMatches = !!entry.title && aliases.includes(entry.title);
            const headMatches = shas.some(sha => node.sha.startsWith(sha));
            const historyMatches = shas.some(sha => node.evidence.commitShas.some(commit => commit.startsWith(sha)));
            const refMatches = entry.ref === node.ref;
            if (entry.ref && refs.has(entry.ref) && !refMatches) continue;
            if (shas.length && !headMatches && !historyMatches && !(stale && refMatches)) continue;
            if (!refMatches && !headMatches && !historyMatches && !titleMatches) continue;

            const score = (headMatches ? 16 : historyMatches ? 8 : 0) + (titleMatches ? 4 : 0) +
                (refMatches ? 2 : 0) + (node.status === 'trunk' ? 1 : 0);
            // 仅给主干分支名时，关联最新主干节点。具体提交优先保持精确匹配。
            const mainAlias = node.status === 'trunk' && (entry.ref === baseBranch || entry.title === baseBranch);
            if (score > bestScore || (score === bestScore && mainAlias && !shas.length)) {
                best = node;
                bestScore = score;
            }
        }
        if (best) byNode.set(best.id, [...byNode.get(best.id) ?? [], entry]);
    }
    return byNode;
}

function taskThumbnails(task: AgentTask) {
    const verification = normalizeVerification(task.verification);
    const annotation = verification?.annotation;
    const prefix = `/api/assets/cache/${task.repoHash}/`;
    const valid = /^\/api\/assets\/cache\/[a-f0-9]{12}\/[a-f0-9]{16}\/(?:base|target|diff|annotated|thumbnail)\.png$/;
    const links = [
        annotation?.targetImageUrl, annotation?.annotatedImageUrl, annotation?.diffImageUrl,
        ...verification?.otherRouteEffects?.map(effect => effect.annotationCacheKey && prefix + effect.annotationCacheKey + '/target.png') ?? [],
        ...task.context.screenshots ?? []
    ];
    return [...new Set(links.filter((url): url is string => !!url && url.startsWith(prefix) && valid.test(url)))];
}

function enrichNode(node: ChronicleNode, entries: AgentChronicleEntryInput[], chronicle: StoredAgentChronicle | undefined,
    stale: boolean, report: BranchChangeReport | undefined, task: AgentTask | undefined,
    analysis: BranchAnalysis | undefined, diff: DiffExplanationResult | undefined) {
    if (task) {
        const thumbnails = taskThumbnails(task);
        const planned = task.planStructured?.steps.map(step => [step.action, step.detail].filter(Boolean).join(' · '));
        const timeline = (task.timeline ?? []).map(event => event.message).filter((message): message is string => !!message);
        node.requirementOrigin = task.instruction || node.requirementOrigin;
        node.summary = task.resultSummary || task.completionIntent?.summary || task.planStructured?.summary || task.editedPlan ||
            task.plan || analysis?.summary || diff?.overview || node.summary;
        node.improvements = planned?.length ? planned : analysis?.highlights.length ? analysis.highlights :
            diff?.plainSummary?.highlights.length ? diff.plainSummary.highlights.map(item => item.whatChanged) :
                timeline.length ? timeline.slice(-3) : node.improvements;
        Object.assign(node.evidence, {
            taskId: task.id, taskStatus: task.status, route: task.context.route ?? normalizeVerification(task.verification)?.annotation?.route,
            ...(thumbnails.length ? { previewThumbnails: thumbnails } : {})
        });
        node.origin = { kind: 'branch-lens-task', label: labels['branch-lens-task'], sourceChannel: 'task' };
    } else {
        node.summary = analysis?.summary || diff?.plainSummary?.headline || diff?.overview || node.summary;
        const improvements = analysis?.highlights.length ? analysis.highlights : diff?.plainSummary?.highlights.map(item => item.whatChanged);
        if (improvements?.length) node.improvements = improvements;
    }
    if (report) {
        const requirement = report.requirementOrigin ?? parseBranchReportMarkdown(report.markdown).requirementOrigin;
        if (requirement) node.requirementOrigin = requirement;
        if (report.headline && !needsPlainTitle(report.headline) && report.headline !== node.title) {
            node.rawTitle ??= node.title;
            node.title = report.headline;
        }
        node.summary = report.overview || report.headline || node.summary;
        const improvements = report.plainChanges.map(item => item.whatChanged || item.title);
        if (improvements.length) node.improvements = improvements;
        node.origin = { kind: 'agent-report', label: labels['agent-report'], agentName: report.agentName,
            sourceChannel: report.source, stale: !!report.stale };
        Object.assign(node.evidence, { reportId: report.id, reportSource: report.source, reportMarkdown: report.markdown,
            route: report.affectedRoutes?.[0] ?? node.evidence.route });
    }
    if (chronicle && entries.length) {
        const title = entries.find(entry => entry.title)?.title;
        if (title && title !== node.title) {
            node.rawTitle ??= node.title;
            node.title = title;
        }
        node.requirementOrigin = entries.find(entry => entry.requirementOrigin)?.requirementOrigin || node.requirementOrigin;
        node.summary = entries.find(entry => entry.summary)?.summary || node.summary;
        const improvements = [...new Set(entries.flatMap(entry => entry.improvements ?? []))];
        if (improvements.length) node.improvements = improvements;
        node.origin = { kind: 'agent-chronicle', label: labels['agent-chronicle'], agentName: chronicle.agentName,
            sourceChannel: chronicle.source, stale };
        if (!report) Object.assign(node.evidence, { reportId: chronicle.id, reportSource: chronicle.source, reportMarkdown: chronicle.markdown });
    }
}

function buildAgentPhases(chronicle: StoredAgentChronicle | undefined, nodes: ChronicleNode[],
    matches: Map<string, AgentChronicleEntryInput[]>) {
    const phases: ChroniclePhase[] = [];
    const ids = new Map<string, string>();
    const titles = new Map<string, string>();
    const addPhase = (phase: AgentChroniclePhaseInput) => {
        const existing = phase.id ? ids.get(phase.id) : titles.get(phase.title);
        if (existing) return existing;
        const id = `agent:${phases.length + 1}`;
        if (phase.id) ids.set(phase.id, id);
        if (!titles.has(phase.title)) titles.set(phase.title, id);
        phases.push({ id, title: phase.title, goal: phase.goal ?? '', summary: phase.summary ?? '',
            order: phases.length + 1, nodeIds: [] });
        return id;
    };
    const definitions = (chronicle?.phases ?? []).map((phase, i) => ({ phase, order: phase.order ?? i + 1 }));
    definitions.sort((a, b) => a.order - b.order).forEach(({ phase }) => addPhase(phase));
    for (const node of nodes) {
        const entries = matches.get(node.id) ?? [];
        for (const entry of entries) {
            const id = (entry.phaseId && ids.get(entry.phaseId)) || (entry.phaseTitle &&
                (titles.get(entry.phaseTitle) ?? addPhase({ id: entry.phaseId, title: entry.phaseTitle })));
            if (id) {
                node.phaseId = id;
                break;
            }
        }
        if (node.phaseId === 'git-history' && !node.id.startsWith('trunk:') && !node.id.startsWith('commit:')) {
            node.phaseId = 'git-branches';
        }
    }
    return phases;
}

function finishPhases(phases: ChroniclePhase[], nodes: ChronicleNode[]) {
    const byId = new Map(phases.map(phase => [phase.id, phase]));
    for (const phase of localPhases) {
        if (!nodes.some(node => node.phaseId === phase.id)) continue;
        const result = { ...phase, order: phases.length + 1, nodeIds: [] };
        phases.push(result);
        byId.set(phase.id, result);
    }
    for (const node of nodes) {
        const phase = byId.get(node.phaseId)!;
        phase.nodeIds.push(node.id);
        phase.startAt ??= node.timestamp;
        phase.endAt = node.timestamp;
    }
}

function preparePhases(definitions: ChroniclePhase[], nodes: ChronicleNode[], granularity: ChronicleGranularity) {
    let phases = definitions.map(phase => ({ ...phase, nodeIds: [] }));
    finishPhases(phases, nodes);
    if (granularity !== 'commit') {
        phases = phases.filter(phase => phase.nodeIds.length);
        phases.forEach((phase, index) => { phase.order = index + 1; });
    }
    const byId = new Map(nodes.map(node => [node.id, node]));
    const pending = phases.filter(phase => phase.nodeIds.length && (!phase.summary.trim() ||
        mechanicalPhaseText.test(phase.summary) || phase.id.startsWith('ai:') && !isHumanPhaseSummary(phase.summary)));
    for (const phase of pending) {
        phase.summary = buildLocalPhaseSummary(phase, phase.nodeIds.map(id => byId.get(id)!), granularity);
    }
    return { phases, pending };
}

async function polishPhases(pending: ChroniclePhase[], nodes: ChronicleNode[], request: ChronicleEnricher, signal: AbortSignal) {
    const updates = await enrichChroniclePhaseSummaries(pending, nodes, { request, signal });
    for (const phase of pending) phase.summary = updates.get(phase.id) ?? phase.summary;
    return updates.size > 0;
}

function markdown(result: Omit<ProjectChronicle, 'fullMarkdown'>, chronicle: StoredAgentChronicle | undefined,
    unmatched: AgentChronicleEntryInput[]) {
    const { stats } = result;
    const lines = [`# ${result.repoName} · 开发历程`, '', '## 概述', '', result.overview, '',
        `- 主干分支：${result.baseBranch}`, `- 演进阶段：${stats.totalPhases}`, `- 迭代节点：${stats.totalNodes}`,
        `- 已合入或采纳：${stats.mergedCount}`, `- 进行中：${stats.activeCount}`,
        `- 开发 Agent：${stats.agentNativeCount} · BranchLens 任务：${stats.branchLensTaskCount} · AI 或 Git：${stats.aiOrStaticCount}`];
    const byId = new Map(result.nodes.map(node => [node.id, node]));
    for (const phase of result.phases) {
        lines.push('', `## ${phase.order}. ${phase.title}`);
        if (phase.goal) lines.push('', '目标：' + phase.goal);
        if (phase.summary) lines.push('', phase.summary);
        for (const id of phase.nodeIds) {
            const node = byId.get(id)!;
            lines.push('', `### ${node.title}`);
            if (node.subtitle) lines.push('', `- 具体改动：${node.subtitle}`);
            lines.push('', node.summary, '',
                `- 需求由来：${node.hasRecordedRequirement ? node.requirementOrigin : '原始需求尚未记录'}`,
                `- 来源：${node.origin.label}${node.origin.agentName ? ' · ' + node.origin.agentName : ''}${node.origin.stale ? '（基于旧提交）' : ''}`,
                `- 状态：${statuses[node.status]}`,
                node.sha ? `- Git 坐标：${node.parentRef} \`${node.mergeBaseSha}\` → ${node.ref} \`${node.shortSha}\`` :
                    '- Git 坐标：历史分支与提交已不可用',
                `- 改动文件：${node.evidence.changedFilesCount} 个`);
            if (node.mergedIntoRef) lines.push(`- 合入去向：${node.mergedIntoRef}`);
            if (node.branchMeta) {
                lines.push(`- 提交数：${node.branchMeta.commitCount}`);
                if (node.branchMeta.absorbedTrunkCommits) lines.push(`- 吸收主干提交：${node.branchMeta.absorbedTrunkCommits}`);
            }
            if (node.requirementMeta) {
                lines.push(`- 关联提交：${node.requirementMeta.linkedCommitCount} 个`);
                if (node.requirementMeta.linkedRefs.length) lines.push(`- 关联分支：${node.requirementMeta.linkedRefs.join('、')}`);
            }
            if (node.improvements.length) lines.push('- 改进点', ...node.improvements.map(item => '  - ' + item));
        }
    }
    if (unmatched.length && !chronicle?.markdown) {
        lines.push('', '## 原 Agent 尚未关联 Git 节点的条目');
        for (const entry of unmatched) {
            lines.push('', '### ' + (entry.title || entry.ref || entry.sha || '开发记录'));
            if (entry.requirementOrigin) lines.push('', '需求由来：' + entry.requirementOrigin);
            if (entry.summary) lines.push('', entry.summary);
            if (entry.improvements?.length) lines.push(...entry.improvements.map(item => '- ' + item));
        }
    }
    if (chronicle?.markdown) lines.push('', '## 原开发 Agent 历程', '', chronicle.markdown);
    return lines.join('\n').trimEnd() + '\n';
}

async function readCache(file: string, fingerprint: string): Promise<ProjectChronicle | undefined> {
    try {
        const result = JSON.parse(await readFile(file, 'utf8')) as ProjectChronicle | null;
        if (result?.fingerprint === fingerprint) return { ...result, cached: true };
    } catch (error) {
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
}

export interface BuildChronicleOptions {
    asyncEnrich?: boolean;
    onEnriched?: (repoPath: string, granularity: ChronicleGranularity) => void | Promise<void>;
    signal?: AbortSignal;
    enricher?: ChronicleEnricher;
    getTree?: () => Promise<RepoTreeResponse>;
}

type Settings = Awaited<ReturnType<typeof branchAnalysisSettings>>;
type PreparedChronicle = { result: ProjectChronicle } | { job: ReturnType<typeof startChronicleJob> };

function engineIsAvailable({ ai, sourceMode, codex }: Settings) {
    return sourceMode !== 'agent-only' && (!!codex || (ai.provider !== 'none' && !!ai.apiKey?.trim()));
}

function chronicleRequest(root: string, { ai, codex }: Settings, options: BuildChronicleOptions,
    schema: typeof chronicleOutputSchema | typeof chroniclePhaseSummariesSchema): ChronicleEnricher {
    return options.enricher ?? ((prompt, signal) => codex ?
        synthesizeProjectChronicleWithCodex(root, prompt, schema, codex, signal) :
        callJsonLlm({ ...ai, apiKey: ai.apiKey!.trim() }, prompt, [], 60_000, signal));
}

function reuseChronicleJob(file: string, fingerprint: string, onSaved?: () => void | Promise<void>) {
    const job = getChronicleJob(file);
    if (job?.preview.fingerprint === fingerprint && !job.owner?.aborted) {
        job.onSaved ??= onSaved;
        return job;
    }
    if (job) cancelChronicleJob(file);
}

function publishChronicleJob(root: string, file: string, preview: ProjectChronicle, options: BuildChronicleOptions,
    onSaved: (() => void | Promise<void>) | undefined, build: (signal: AbortSignal) => Promise<{
        result: ProjectChronicle;
        saveNodeCache?: () => Promise<void>;
    }>, fastSig?: string) {
    return startChronicleJob(file, preview, options.signal, onSaved, async (signal, notify) => {
        const { result, saveNodeCache } = await build(signal);
        if (signal.aborted) return { ...preview, aiEnriching: false, aiPendingCount: 0 };
        const saved = await withChronicleCacheLock(root, async () => {
            if (signal.aborted || getChronicleJob(file)?.preview !== preview) return false;
            await saveNodeCache?.();
            if (signal.aborted) return false;
            await writePrivateJson(file, result);
            if (fastSig) rememberChronicle(file, fastSig, await chronicleFileStatKey(file), result);
            finishChronicleJob(file);
            return true;
        });
        if (saved && !signal.aborted) await notify();
        return result;
    });
}

function chronicleResponse(prepared: PreparedChronicle, options: BuildChronicleOptions) {
    if ('result' in prepared) return prepared.result;
    if (options.asyncEnrich) {
        void prepared.job.completion.catch(() => console.error('开发历程后台润色未能完成'));
        return prepared.job.preview;
    }
    return prepared.job.completion;
}

function onChronicleSaved(root: string, granularity: ChronicleGranularity, options: BuildChronicleOptions) {
    return options.asyncEnrich && options.onEnriched ?
        () => options.onEnriched!(root, granularity) : undefined;
}

export async function buildProjectChronicle(repoPath: string, store: ConfigStore, taskStore: TaskStore,
    forceRefresh = false, granularity: ChronicleGranularity = 'commit', options: BuildChronicleOptions = {}): Promise<ProjectChronicle> {
    const root = await git(repoPath, 'rev-parse', '--show-toplevel');
    const prepared = await withChronicleCacheLock(root, () => prepareChronicle(root, store, taskStore, forceRefresh, granularity, options));
    return chronicleResponse(prepared, options);
}

async function chronicleConversations(repo: string, config?: SessionSourcesConfig, workspace?: { activeDshSessionId?: string }) {
    const options = workspace && { source: 'dsh' as const, ...workspace };
    const read = async () => readAllChronicleTurns(await repoConversationMatcher(repo, !!workspace), config, options);
    // 无 Git 工作区的分叉归属依赖当前家族锚点，须按本次匹配到的轮次生成指纹。
    const version = !workspace && await chronicleSourcesVersion(config);
    if (version) return { version, read };
    const turns = await read();
    return { version: [sessionSourceCacheKey(config), turns], read: async () => turns };
}

export async function buildDshWorkspaceChronicle(repo: string, context?: DshActiveContext, store?: ConfigStore,
    forceRefresh = false, options: BuildChronicleOptions = {}): Promise<ProjectChronicle> {
    const prepared = await withChronicleCacheLock(repo, async (): Promise<PreparedChronicle> => {
        const granularity = 'requirement';
        const file = chronicleCacheFile(repo, granularity);
        if (forceRefresh) cancelChronicleJob(file);
        const [settings, config] = await Promise.all([store && branchAnalysisSettings(store), store?.read()]);
        const conversations = await chronicleConversations(repo, config?.sessionSources, { activeDshSessionId: context?.sessionId });
        const engineAvailable = !!options.enricher && !!settings && engineIsAvailable(settings);
        const fingerprint = createHash('sha256').update(JSON.stringify([
            'humanized-v5', 'dsh-workspace', repo, context, conversations.version, settings?.profile, settings?.ai.baseUrl, engineAvailable
        ])).digest('hex');
        const onSaved = onChronicleSaved(repo, granularity, options);
        if (store) {
            const job = reuseChronicleJob(file, fingerprint, onSaved);
            if (job) return { job };
            const hit = !forceRefresh && await readCache(file, fingerprint);
            if (hit) return { result: hit };
        }

        const baseBranch = '对话';
        const [dsh] = await conversations.read();
        const { nodes, phases: definitions, edges } = buildDshConversationGraph(dsh?.turns ?? [], baseBranch);
        for (const node of nodes) humanizeChronicleNode(node);
        const { phases, pending } = preparePhases(definitions, nodes, granularity);
        const result = {
            repoPath: repo, repoName: traceText(context?.workspaceTitle, 160) ?? path.basename(repo), baseBranch,
            granularity, generatedAt: new Date().toISOString(), cached: false, fingerprint,
            sourceMode: engineAvailable ? settings.sourceMode : 'agent-only', primaryOrigin: 'agent-chronicle', aiPowered: false, overview: '',
            stats: {
                totalPhases: phases.length, totalNodes: nodes.length, mergedCount: 0, activeCount: 0,
                agentNativeCount: nodes.length, branchLensTaskCount: 0, aiOrStaticCount: 0
            },
            nodes, phases, edges
        } satisfies Omit<ProjectChronicle, 'fullMarkdown'>;
        const local = { ...result, fullMarkdown: markdown(result, undefined, []) };
        if (!engineAvailable || !pending.length || options.signal?.aborted) {
            if (store && !options.signal?.aborted) await writePrivateJson(file, local);
            return { result: local };
        }
        const preview = { ...local, aiEnriching: true, aiPendingCount: 0 };
        const request = chronicleRequest(repo, settings, options, chroniclePhaseSummariesSchema);
        const job = publishChronicleJob(repo, file, preview, options, onSaved, async signal => {
            const final = preparePhases(definitions, nodes, granularity);
            const aiPowered = await polishPhases(final.pending, nodes, request, signal);
            const enriched = { ...result, phases: final.phases, aiPowered, aiProvider: aiPowered ? settings.ai.provider : undefined,
                aiEnriching: false, aiPendingCount: 0 };
            return { result: { ...enriched, fullMarkdown: markdown(enriched, undefined, []) } };
        });
        return { job };
    });
    return chronicleResponse(prepared, options);
}

const recentChronicles = new Map<string, { fastSig: string; key: string; data: ProjectChronicle }>();

function rememberChronicle(file: string, fastSig: string, key: string | undefined, data: ProjectChronicle) {
    recentChronicles.delete(file);
    if (!key) return;
    recentChronicles.set(file, { fastSig, key, data });
    if (recentChronicles.size > 16) recentChronicles.delete(recentChronicles.keys().next().value!);
}

async function jsonDirectorySignature(directory: string) {
    const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    return Promise.all(files.filter(file => file.endsWith('.json')).sort().map(async file =>
        [file, await chronicleFileStatKey(path.join(directory, file))]));
}

async function chronicleDocumentSignature(root: string, relative: string, head: string) {
    const file = path.join(root, relative);
    const stat = await chronicleFileStatKey(file);
    if (!stat) return;
    const canonical = await canonicalFile(file);
    if (!canonical?.startsWith(root + path.sep)) return;
    const trackedPath = path.relative(root, canonical);
    const dirty = await git(root, '--no-optional-locks', '--literal-pathspecs', 'status', '--porcelain',
        '--ignored', '--untracked-files=all', '--', trackedPath);
    return [stat, dirty || await git(root, '--literal-pathspecs', 'log', '-1', '--format=%H%x00%cI', head, '--', trackedPath)];
}

async function gitChronicleSignature(root: string) {
    const refs = await git(root, 'for-each-ref', '--format=%(refname:short)%00%(objectname)%00%(HEAD)%00%(*objectname)', 'refs/heads', 'refs/tags');
    const head = refs.split('\n').find(row => row.split('\0')[2] === '*')?.split('\0')[1] ?? await git(root, 'rev-parse', 'HEAD');
    return { refs, head };
}

async function chronicleTree(root: string, options: BuildChronicleOptions, baseBranch?: string) {
    if (!options.getTree) return inspectRepo(root, baseBranch);
    const tree = await options.getTree();
    // 切仓可能与旧请求重叠，另一个仓库的树不能写入当前缓存。
    if (tree.repoPath !== root) return inspectRepo(root, baseBranch);
    // 树缓存的提交拓扑可复用，工作区文件清单须反映当前 Git 状态。
    const status = await git(root, '--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=all', '--no-renames', '-z');
    const changedFiles = status.split('\0').filter(Boolean).map(row => {
        const file = row.slice(3), flag = row.slice(0, 2).trim(), category = classifyFile(file);
        return { path: file, status: flag === '??' ? 'A' : flag, additions: 0, deletions: 0, category, isFrontend: category === 'frontend' };
    });
    return { ...tree, branches: tree.branches.map(branch => branch.isWorkingTree ?
        { ...branch, changedFiles, dirtyFilesCount: changedFiles.length } : branch) };
}

async function prepareChronicle(root: string, store: ConfigStore, taskStore: TaskStore, forceRefresh: boolean,
    granularity: ChronicleGranularity, options: BuildChronicleOptions):
    Promise<PreparedChronicle> {
    const cacheFile = chronicleCacheFile(root, granularity);
    if (forceRefresh) cancelChronicleJob(cacheFile);
    const hash = repoHash(root);
    const home = dataHome();
    const gitState = gitChronicleSignature(root);
    const configRead = store.read();
    const [config, settings, tasks, workingSha, { refs: gitRefs, head: headSha }, files, sessions, cacheKey, documents] = await Promise.all([
        configRead, branchAnalysisSettings(store), taskStore.list(hash), resolveRefToSha(root, '__working__'), gitState,
        Promise.all([
            chronicleFileStatKey(path.join(home, 'chronicles', hash, 'agent-chronicle.json')),
            ...['branch-reports', 'branch-analysis', 'diff-explain'].map(dir => jsonDirectorySignature(path.join(home, dir, hash)))
        ]),
        granularity === 'requirement' ? configRead.then(c => chronicleConversations(root, c.sessionSources)) : undefined,
        chronicleFileStatKey(cacheFile),
        gitState.then(({ head }) => Promise.all(['.branch-lens/chronicle.json', '.branch-lens/chronicle.md']
            .map(file => chronicleDocumentSignature(root, file, head))))
    ]);
    const baseBranch = config.repoConfigs[root]?.baseBranch;
    const { ai, sourceMode, codex, profile } = settings;
    const configuredEngine = engineIsAvailable(settings);
    const taskSignature = tasks.map(task => [task.id, task.status, task.sourceSha ?? null, task.taskBranch, task.updatedAt,
        ...(granularity === 'commit' ? [] : [task.version])]);
    const fastSig = createHash('sha256').update(JSON.stringify([
        gitRefs, headSha, workingSha, baseBranch, profile, ai.baseUrl, configuredEngine, !!options.enricher, sourceMode, taskSignature,
        files, sessions?.version, documents
    ])).digest('hex');
    const memory = recentChronicles.get(cacheFile);
    if (!forceRefresh && !getChronicleJob(cacheFile) && memory?.key === cacheKey && memory?.fastSig === fastSig) {
        rememberChronicle(cacheFile, fastSig, cacheKey, memory.data);
        return { result: { ...memory.data, cached: true, granularity } };
    }
    const [tree, agentChronicles, tags, conversations, storedReports] = await Promise.all([
        chronicleTree(root, options, baseBranch), resolveAgentChronicles(root),
        git(root, 'for-each-ref', '--format=%(refname:lstrip=2)%00%(objectname)%00%(*objectname)', 'refs/tags'),
        sessions?.read(),
        granularity === 'requirement' ? listStoredBranchReports(root) : []
    ]);
    // 本地对话不能作为内置远端 AI 或外部 Codex 进程的输入。显式传入的整理函数在调用方进程内运行。
    const engineAvailable = configuredEngine && (!!options.enricher || !conversations?.some(group => group.turns.length));
    const resolved = agentChronicles[0];
    const hasWorking = tree.branches.some(branch => branch.isWorkingTree && branch.dirtyFilesCount);
    const refs = tree.branches.filter(branch => !branch.isWorkingTree).map(({ ref, sha }) => ({ ref, sha }));
    const targetShas = new Set([...refs.map(branch => branch.sha), workingSha, ...tree.trunkCommits?.map(commit => commit.sha) ?? [],
        ...tasks.flatMap(task => task.taskBranchSha ? [task.taskBranchSha] : [])]);
    const [reports, analyses, diffs] = await Promise.all([
        listResolvedBranchReports(root, hasWorking ? [...refs, { ref: '__working__' }] : refs),
        loadCachedBranchAnalyses(hash, profile), loadCachedDiffExplanations(hash, sourceMode, targetShas)
    ]);
    const chronicle = resolved?.chronicle;
    const fingerprint = createHash('sha256').update(JSON.stringify([
        'humanized-v5', granularity, root, tree.baseBranch, tree.currentBranch, headSha, refs, workingSha, tags, profile, ai.baseUrl, engineAvailable,
        chronicle && [chronicle.id, chronicle.createdAt, chronicle.updatedAt, chronicle.headSha, resolved.stale],
        reports.map(report => [report.id, report.headSha, report.stale]),
        taskSignature,
        [...analyses].filter(([, analysis]) => targetShas.has(analysis.sha)).sort(([a], [b]) => a.localeCompare(b)), diffs,
        ...(conversations ? ['req-providers-v1', sessionSourceCacheKey(config.sessionSources), conversations,
            agentChronicles.map(({ chronicle }) => [chronicle.id, chronicle.createdAt, chronicle.updatedAt]),
            storedReports.map(report => report.id).sort()] : [])
    ])).digest('hex');
    const onEnriched = onChronicleSaved(root, granularity, options);
    const currentJob = reuseChronicleJob(cacheFile, fingerprint, onEnriched);
    if (currentJob) return { job: currentJob };
    if (!forceRefresh) {
        const hit = await readCache(cacheFile, fingerprint);
        if (hit) {
            rememberChronicle(cacheFile, fastSig, cacheKey, hit);
            return { result: { ...hit, granularity } };
        }
    }

    const generatedAt = new Date().toISOString();
    // 需求粒度直接遍历 Git 合入记录，无需再还原独立支线节点。
    let { nodes, edges, taskByNode } = await buildChronicleGraph(tree, tasks, headSha, workingSha, tags, generatedAt,
        granularity !== 'commit', { includeMerged: granularity !== 'requirement' });
    const matches = matchEntries(nodes, chronicle?.entries ?? [], tree.baseBranch, !!resolved?.stale);
    let definitions = buildAgentPhases(chronicle, nodes, matches);
    const reportsByRef = new Map(reports.map(report => [report.ref, report]));
    const refShas = new Map(refs.map(branch => [branch.ref, branch.sha]));
    const nativeText = new Map<string, { title: boolean; summary: boolean }>();
    let hints = new Map<string, ChronicleNodeHints>();
    const hintsBySha = new Map<string, ChronicleNodeHints>();
    for (const node of nodes) {
        const isRefHead = refShas.get(node.ref) === node.sha || node.status === 'working';
        const report = isRefHead ? reportsByRef.get(node.ref) : undefined;
        const analysis = analyses.get(JSON.stringify([node.ref, node.sha, undefined]));
        const diff = diffs.find(entry => entry.targetSha === node.sha && (entry.baseSha === node.mergeBaseSha ||
            entry.baseSha === refShas.get(node.parentRef)) && entry.targetSha !== entry.baseSha);
        const entries = matches.get(node.id) ?? [];
        enrichNode(node, entries, chronicle, !!resolved?.stale, report, taskByNode.get(node.id), analysis, diff);
        if (entries.length || report) nativeText.set(node.id, {
            title: entries.some(entry => entry.title) && !resolved?.stale,
            summary: entries.some(entry => entry.summary) || !!(report?.overview || report?.headline)
        });
        if (analysis || diff) {
            const hint = { branchAnalysis: analysis?.summary.slice(0, 360),
                diffExplain: (diff?.plainSummary?.headline || diff?.overview)?.slice(0, 360) };
            hints.set(node.id, hint);
            hintsBySha.set(node.sha, hint);
        }
    }
    nodes.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    if (conversations) {
        ({ nodes, edges, phases: definitions } = await buildRequirementChronicle({
            repo: root, baseRef: tree.baseBranch, baseSha: tree.branches.find(branch => branch.isBase)!.sha, headSha, graphNodes: nodes, tasks,
            providerTurns: conversations, chronicles: agentChronicles.map(item => item.chronicle),
            reports: [...new Map([...storedReports, ...reports].map(report => [report.id, report])).values()]
        }));
        hints = new Map(nodes.flatMap(node => {
            const hint = hintsBySha.get(node.sha);
            return hint ? [[node.id, hint]] : [];
        }));
    }
    for (const node of nodes) humanizeChronicleNode(node, nativeText.get(node.id));

    const candidates = engineAvailable ? chronicleCandidates(nodes, edges, granularity, sourceMode) : [];
    const keys = new Map(candidates.map(node => [node.id, chronicleNodeKey(node, granularity, profile, ai.baseUrl)]));
    const nodeFile = chronicleNodeCacheFile(root);
    const hits = !forceRefresh && keys.size ? await lookupChronicleNodeCache(nodeFile, [...keys.values()]) :
        new Map<string, ChronicleNodeText>();
    const pending = candidates.filter(node => {
        const hit = hits.get(keys.get(node.id)!);
        if (hit) applyChronicleNodeText(node, hit);
        return !hit;
    });

    const matchedEntries = new Set([...matches.values()].flat());
    const unmatched = (chronicle?.entries ?? []).filter(entry => !matchedEntries.has(entry));
    function resultFor(resultNodes: ChronicleNode[], finalPhases: ChroniclePhase[], aiPowered: boolean,
        pendingCount = 0, aiEnriching = false, aiFallbackReason?: string, aiOverview?: string) {
        const agentNativeCount = resultNodes.filter(node => node.origin.kind === 'agent-chronicle' || node.origin.kind === 'agent-report').length;
        const branchLensTaskCount = resultNodes.filter(node => node.origin.kind === 'branch-lens-task').length;
        const mergedCount = resultNodes.filter(node => node.status === 'merged' || node.status === 'accepted').length;
        const activeCount = resultNodes.filter(node => node.status === 'active' || node.status === 'working').length;
        const primaryOrigin = (chronicle && granularity === 'commit') || resultNodes.some(node => node.origin.kind === 'agent-chronicle') ?
            'agent-chronicle' : agentNativeCount ? 'agent-report' : branchLensTaskCount ?
            'branch-lens-task' : aiPowered ? 'ai-synthesis' : 'git-static';
        let overview = chronicle?.overview || aiOverview;
        if (granularity === 'branch') {
            const milestones = resultNodes.filter(node => node.branchMeta?.isMilestone).length;
            overview = `按分支梳理「${tree.baseBranch}」的 ${milestones} 个主干里程碑与 ${resultNodes.length - milestones} 个分支、任务或工作区节点。`;
        } else if (granularity === 'requirement') {
            const inferred = resultNodes.filter(node => node.origin.conversationSource === 'git-inferred').length;
            overview = `按对话需求梳理 ${resultNodes.length} 轮，其中 ${resultNodes.length - inferred} 轮来自对话、任务或开发 Agent 上报，${inferred} 轮由 Git 历史归纳。`;
        }
        overview ||= `${tree.repoName} 以「${tree.baseBranch}」为主干，共梳理 ${resultNodes.length} 个节点，${mergedCount} 个分支或任务已合入或采纳。`;
        const result = {
            repoPath: root, repoName: tree.repoName, baseBranch: tree.baseBranch, granularity, fingerprint, generatedAt, cached: false,
            sourceMode, primaryOrigin, aiPowered, aiProvider: aiPowered ? ai.provider : undefined, aiFallbackReason, overview,
            aiEnriching, aiPendingCount: pendingCount,
            ...(chronicle ? { agentChronicleSource: chronicle.source } : {}),
            stats: { totalPhases: finalPhases.length, totalNodes: resultNodes.length, mergedCount, activeCount, agentNativeCount, branchLensTaskCount,
                aiOrStaticCount: resultNodes.length - agentNativeCount - branchLensTaskCount },
            phases: finalPhases, nodes: resultNodes, edges
        } satisfies Omit<ProjectChronicle, 'fullMarkdown'>;
        return { ...result, fullMarkdown: granularity === 'commit' ?
            markdown(result, chronicle, unmatched) : markdown(result, undefined, []) };
    }

    const { phases, pending: pendingPhases } = preparePhases(definitions, nodes, granularity);
    if (!engineAvailable || !pending.length && !pendingPhases.length || options.signal?.aborted) {
        const result = resultFor(nodes, phases, hits.size > 0);
        if (!options.signal?.aborted) {
            await writePrivateJson(cacheFile, result);
            rememberChronicle(cacheFile, fastSig, await chronicleFileStatKey(cacheFile), result);
        }
        return { result };
    }
    const preview = resultFor(nodes, phases, hits.size > 0, pending.length, true);
    const request = chronicleRequest(root, settings, options, chronicleOutputSchema);
    const phaseRequest = chronicleRequest(root, settings, options, chroniclePhaseSummariesSchema);
    const job = publishChronicleJob(root, cacheFile, preview, options, onEnriched, async signal => {
        const batches = await enrichChronicleNodes(pending, {
            repoName: tree.repoName, baseBranch: tree.baseBranch, hints, request, signal,
            withNarrative: granularity === 'commit' && nodes.length <= 24 && hits.size === 0
        });
        if (signal.aborted) return { result: preview };

        const updates = new Map<string, ChronicleNodeText>();
        let narrative: ChronicleNarrative | undefined;
        for (const batch of batches) {
            for (const [id, update] of batch.updates ?? []) updates.set(id, update);
            narrative ??= batch.narrative;
        }
        const finalNodes = nodes.map(node => {
            const update = updates.get(node.id);
            const enriched = { ...node };
            if (update) applyChronicleNodeText(enriched, update);
            return enriched;
        });
        const finalDefinitions = [...definitions];
        if (narrative) applyChroniclePhases(narrative, finalNodes, finalDefinitions);
        const final = preparePhases(finalDefinitions, finalNodes, granularity);
        const polishedPhases = await polishPhases(final.pending, finalNodes, phaseRequest, signal);
        const aiFallbackReason = batches.some(batch => batch.failure === 'request') ?
            `${codex ? '本地 Codex' : 'AI 服务'}整理失败，已使用本地资料梳理。` :
            batches.some(batch => batch.failure === 'format') ? 'AI 返回的历程格式无效，已使用本地资料梳理。' : undefined;
        const result = resultFor(finalNodes, final.phases, hits.size > 0 || updates.size > 0 || !!narrative || polishedPhases, 0, false,
            aiFallbackReason, narrative?.overview);
        return {
            result,
            saveNodeCache: () => updateChronicleNodeCache(nodeFile,
                new Map([...updates].map(([id, update]) => [keys.get(id)!, update])), forceRefresh ? [...keys.values()] : [])
        };
    }, fastSig);
    return { job };
}
