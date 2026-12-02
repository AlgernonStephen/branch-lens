import { ConversationLimitError, isoDate, repoConversationMatcher, sessionLimit, traceReadLimits } from '../agent/conversationFiles.js';
import { discoverTaskCodexTrace } from '../agent/providers/codexProvider.js';
import { discoverAllTraceSessions, getEnabledSessionProviders, getSessionProvider, isLocalSessionSource, readSessionData, sessionSourceCacheKey } from '../agent/providers/registry.js';
import { sanitizeSummary, sanitizeTrace } from '../agent/providers/redact.js';
import type { ParsedLocalTrace, ProviderTraceHandle } from '../agent/providers/types.js';
import { ACTIVE_TASK_STATUSES, TERMINAL_TASK_STATUSES } from '../agent/stateMachine.js';
import { validateTaskId, type TaskStore } from '../agent/taskStore.js';
import { taskWorktreePath } from '../agent/taskWorkspace.js';
import { chronicleCommits } from '../git/chronicleGraph.js';
import { GitRefNotFoundError, repoHash, resolveRefToSha, validRef } from '../git/tree.js';
import { HttpError } from '../http/errors.js';
import { dataHome } from '../store/configStore.js';
import { LOCAL_SESSION_SOURCES, type LocalSessionSource, type SessionSourcesConfig } from '../types.js';
import type {
    AgentEventBrief, AgentTask, ExecutionTrace, ExecutionTraceResponse, TraceSessionSummary, TraceSessionsResponse, TraceStepKind
} from '../types.js';
import { positiveIndex, TraceBuilder, traceStepLimit, traceText } from './executionTraceLog.js';

interface TraceQuery {
    source?: string;
    sessionId?: string;
    taskId?: string;
    nodeId?: string;
    turnIndex?: number;
}

interface TraceWorkspace {
    sessionSources?: SessionSourcesConfig;
    workspaceOnly?: boolean;
    activeDshSessionId?: string;
    baseBranch?: string;
}

type Catalog = Awaited<ReturnType<typeof catalog>>;
const safeId = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const localMetadata = new Map<string, { version: string; meta: TraceSessionSummary }>();
const details = new Map<string, { version: string; parsed: ParsedLocalTrace }>();
const handleKey = (handle: ProviderTraceHandle) => `${handle.source}:${handle.sessionId}`;

async function metadata(handle: ProviderTraceHandle, scope: string) {
    const key = scope + handleKey(handle);
    const cached = localMetadata.get(key);
    if (cached?.version === handle.version) return cached.meta;
    const raw = handle.summary ?? (await readSessionData(() => handle.readTrace(false), undefined))?.meta;
    if (!raw) return;
    const meta = sanitizeSummary(raw);
    localMetadata.set(key, { version: handle.version, meta });
    if (localMetadata.size > 256) localMetadata.delete(localMetadata.keys().next().value!);
    return meta;
}

async function localDetail(handle: ProviderTraceHandle, scope: string) {
    const key = scope + handleKey(handle);
    const cached = details.get(key);
    details.delete(key);
    if (cached?.version === handle.version) {
        details.set(key, cached);
        return cached.parsed;
    }
    const raw = await readSessionData(() => handle.readTrace(true), undefined);
    if (!raw?.trace) return;
    const parsed = { ...raw, meta: sanitizeSummary(raw.meta), trace: sanitizeTrace(raw.trace) };
    details.set(key, { version: handle.version, parsed });
    if (details.size > 24) details.delete(details.keys().next().value!);
    return parsed;
}

function taskMetadata(task: AgentTask): TraceSessionSummary {
    return {
        id: task.id, source: 'branch-lens-task', taskId: task.id, title: traceText(task.title, 160) ?? 'BranchLens 任务',
        startedAt: isoDate(task.createdAt), updatedAt: isoDate(task.updatedAt),
        turnCount: 1 + (task.followUps?.length ?? 0), model: traceText(task.modelOverride, 160), gitBranch: traceText(task.taskBranch, 250)
    };
}

const newest = (a: TraceSessionSummary, b: TraceSessionSummary) =>
    (b.updatedAt ?? b.startedAt ?? '').localeCompare(a.updatedAt ?? a.startedAt ?? '') || a.id.localeCompare(b.id);

interface TraceDirectory {
    signature: string;
    sessions: TraceSessionSummary[];
    handles: Map<string, ProviderTraceHandle>;
}
const directories = new WeakMap<TaskStore, Map<string, TraceDirectory>>();
const directoryKey = (repo: string, workspace: TraceWorkspace) =>
    JSON.stringify([dataHome(), repo, !!workspace.workspaceOnly, workspace.activeDshSessionId, sessionSourceCacheKey(workspace.sessionSources)]);

async function catalog(repo: string, taskStore: TaskStore, workspace: TraceWorkspace, requested?: string) {
    const matches = await repoConversationMatcher(repo, workspace.workspaceOnly);
    const scope = directoryKey(repo, workspace);
    const [handles, tasks] = await Promise.all([
        discoverAllTraceSessions(matches, workspace.sessionSources, { sessionId: requested, activeDshSessionId: workspace.activeDshSessionId }),
        workspace.workspaceOnly ? [] : taskStore.list(repoHash(repo))
    ]);
    let known = directories.get(taskStore);
    if (!known) directories.set(taskStore, known = new Map());
    const previous = known.get(scope);
    const sessions = tasks.map(taskMetadata).sort(newest).slice(0, sessionLimit);
    const signature = JSON.stringify([handles.map(h => [handleKey(h), h.version]), sessions]);
    if (!requested && previous?.signature === signature) return { sessions: previous.sessions, handles, tasks, matches, scope };

    // 摘要可由 SQLite 发现阶段直接给出。其余会话逐个读取，避免同时解压大日志。
    const bySource = new Map<LocalSessionSource, TraceSessionSummary[]>();
    const indexed = new Map<string, ProviderTraceHandle>();
    for (const handle of handles) {
        const summary = await metadata(handle, scope);
        if (!summary) continue;
        const group = bySource.get(handle.source) ?? [];
        group.push(summary);
        bySource.set(handle.source, group);
        indexed.set(handleKey(handle), handle);
    }
    for (const group of bySource.values()) sessions.push(...group.sort(newest).slice(0, sessionLimit));
    sessions.sort(newest);
    known.delete(scope);
    known.set(scope, { signature: !requested && indexed.size === handles.length ? signature : '', sessions, handles: indexed });
    if (known.size > 16) known.delete(known.keys().next().value!);
    return { sessions, handles, tasks, matches, scope };
}

async function knownDetail(repo: string, taskStore: TaskStore, workspace: TraceWorkspace, source: LocalSessionSource, id: string) {
    const scope = directoryKey(repo, workspace);
    const directory = directories.get(taskStore)?.get(scope);
    const key = `${source}:${id}`;
    const previous = directory?.handles.get(key);
    if (!directory || !previous) return;
    const matches = await repoConversationMatcher(repo, workspace.workspaceOnly);
    const refreshed = previous.refresh && await readSessionData(() => previous.refresh!(matches), undefined);
    const handle = refreshed ?? (await discoverAllTraceSessions(matches, workspace.sessionSources,
        { source, sessionId: id, activeDshSessionId: workspace.activeDshSessionId })).find(h => h.sessionId === id);
    if (!handle) return;
    const parsed = await localDetail(handle, scope);
    if (!parsed?.trace) return;
    if (handle.version !== previous.version) {
        directory.handles.set(key, handle);
        directory.sessions = directory.sessions.map(s => s.id === id && s.source === source ? parsed.meta : s).sort(newest);
        directory.signature = '';
    }
    return { parsed, sessions: directory.sessions };
}

export async function listRepoTraceSessions(repo: string, taskStore: TaskStore, workspace: TraceWorkspace = {}): Promise<TraceSessionsResponse> {
    const { sessions } = await catalog(repo, taskStore, workspace);
    return { repoPath: repo, sessions };
}

const taskKinds = {
    thinking: ['thinking', '模型思考'],
    command: ['tool_call', '命令记录'],
    file_change: ['tool_result', '文件改动'],
    message: ['assistant', '任务消息'],
    error: ['system', '任务错误'],
    status: ['system', '任务状态']
} satisfies Record<AgentEventBrief['kind'], [TraceStepKind, string]>;

async function projectTask(task: AgentTask, taskStore: TaskStore) {
    const builder = new TraceBuilder({
        source: 'branch-lens-task', title: task.title || 'BranchLens 任务', taskId: task.id, gitBranch: task.taskBranch
    }, isoDate(task.createdAt));
    builder.model = task.modelOverride;
    const followUps = task.followUps ?? [];
    let turn = 1;
    builder.begin(turn, isoDate(task.createdAt));
    builder.add('user', '任务指令', isoDate(task.createdAt), { previewText: task.instruction });
    const plan = task.editedPlan ?? task.plan;
    if (plan) {
        const at = task.timeline?.find(item => item.status === 'awaiting')?.ts;
        builder.add('assistant', '执行方案', isoDate(at), { previewText: plan });
    }
    const addFollowUp = (index: number) => {
        const item = followUps[index - 1];
        const at = isoDate(item.createdAt);
        builder.begin(++turn, at);
        builder.add('user', '任务追问', at, { previewText: item.prompt });
    };
    let events: AgentEventBrief[] = [];
    try {
        events = await taskStore.readEvents(task.repoHash, task.id, traceReadLimits);
    } catch (error) {
        if (!(error instanceof ConversationLimitError)) throw error;
        builder.truncated = true;
    }
    for (const event of events) {
        const at = isoDate(event.ts);
        while (at && followUps[turn - 1] && at >= followUps[turn - 1].createdAt) addFollowUp(turn);
        const [kind, title] = taskKinds[event.kind] ?? taskKinds.status;
        builder.add(kind, title, at, {
            status: event.kind === 'error' ? 'error' : event.kind === 'command' ? 'unknown' : 'ok',
            thinkingText: kind === 'thinking' ? event.text : undefined,
            toolArgs: kind === 'tool_call' ? event.text : undefined,
            toolOutput: kind === 'tool_result' ? event.text : undefined,
            previewText: kind === 'assistant' || kind === 'system' ? event.text : undefined
        });
    }
    while (turn <= followUps.length) addFollowUp(turn);
    const terminal = TERMINAL_TASK_STATUSES.has(task.status);
    const end = terminal ? isoDate(task.timeline?.filter(item => item.status === task.status).at(-1)?.ts) : undefined;
    const result = task.resultSummary ?? task.completionIntent?.summary ?? followUps.at(-1)?.outcomeSummary ?? task.initialDelivery?.outcomeSummary;
    if (result || task.error) builder.add('assistant', '任务结果', isoDate(task.completionIntent?.reportedAt) ?? end, {
        previewText: task.error ?? result,
        status: task.error || task.status === 'failed' ? 'error' : ACTIVE_TASK_STATUSES.has(task.status) ? 'running' : 'ok'
    });
    if (end) builder.finish(end);
    return builder.build();
}

async function taskTrace(repo: string, task: AgentTask, taskStore: TaskStore, index: Catalog, workspace: TraceWorkspace) {
    const id = task.agentSessionId ?? task.codexSessionId;
    const provider = workspace.sessionSources?.[task.agent] !== false && getSessionProvider(task.agent);
    if (provider && id && safeId.test(id)) {
        let handle = index.handles.find(h => h.source === task.agent && h.sessionId === id);
        if (!handle && task.agent === 'codex') {
            handle = await readSessionData(() => discoverTaskCodexTrace(provider, index.matches, taskWorktreePath(repo, task.id), id), undefined);
        }
        const trace = handle && (await localDetail(handle, index.scope))?.trace;
        if (trace?.steps.length) return { ...trace, taskId: task.id };
    }
    return projectTask(task, taskStore);
}

export async function getTaskExecutionTrace(repo: string, taskStore: TaskStore, taskId: string,
    workspace: TraceWorkspace = {}): Promise<ExecutionTraceResponse> {
    const task = await taskStore.require(repoHash(repo), validateTaskId(taskId));
    const index = await catalog(repo, taskStore, workspace, task.agentSessionId ?? task.codexSessionId);
    return { repoPath: repo, trace: await taskTrace(repo, task, taskStore, index, workspace), sessions: index.sessions };
}

const hashPattern = /^[a-f\d]{7,64}$/i;
type GitNode = { prefix: 'git' | 'trunk' | 'commit' | 'branch' | 'merge' | 'req'; ref: string };

function gitNode(nodeId: string): GitNode | undefined {
    const match = /^(git|trunk|commit|branch|merge|req):(.+)$/.exec(nodeId);
    if (match) return { prefix: match[1] as GitNode['prefix'], ref: match[2] };
}

async function resolveGitRef(repo: string, ref: string) {
    try { validRef(ref); }
    catch { return; }
    if (ref === '__working__') return;
    try { return await resolveRefToSha(repo, ref); }
    catch (error) {
        if (!(error instanceof GitRefNotFoundError)) throw error;
    }
}

async function gitTrace(repo: string, node: GitNode, nodeId: string, workspace: TraceWorkspace): Promise<ExecutionTrace | null> {
    const { prefix, ref } = node;
    let args: string[];
    if (prefix === 'req') {
        if (!/^\d{1,10}$/.test(ref)) return null;
        args = ['--all', '--extended-regexp', '--regexp-ignore-case', `--grep=(^|[^[:alnum:]])REQ[-_ ]?0*${ref}([^[:digit:]]|$)`];
    } else if (prefix === 'branch') {
        const head = await resolveGitRef(repo, `refs/heads/${ref}`);
        if (!head) return null;
        const base = await resolveGitRef(repo, workspace.baseBranch ?? 'refs/heads/main') ??
            await resolveGitRef(repo, 'refs/heads/master') ?? await resolveGitRef(repo, 'HEAD');
        args = base && base !== head ? [`${base}..${head}`] : ['--first-parent', head];
    } else {
        const refs = prefix === 'git' ? ref.split('..') : [ref];
        if (refs.length > 2 || !refs.every(sha => hashPattern.test(sha))) return null;
        const shas = await Promise.all(refs.map(sha => resolveGitRef(repo, sha)));
        if (shas.some(sha => !sha)) return null;
        const [base, tip] = shas;
        args = tip ? [`${base}..${tip}`] : ['-1', base!];
        if (prefix === 'merge' && base) args = [`${base}^1..${base}`];
    }
    const commits = await chronicleCommits(repo, `--max-count=${traceStepLimit + 1}`, ...args, '--');
    if (!commits.length && prefix === 'branch') {
        const sha = await resolveGitRef(repo, `refs/heads/${ref}`);
        if (sha) commits.push(...await chronicleCommits(repo, '-1', sha, '--'));
    }
    if (!commits.length) return null;
    const builder = new TraceBuilder({
        source: 'git', nodeId, title: prefix === 'branch' ? ref : commits[0].subject || 'Git 提交',
        gitBranch: prefix === 'branch' ? ref : undefined
    });
    for (const commit of commits.reverse()) {
        builder.add('commit', commit.subject || `提交 ${commit.sha.slice(0, 7)}`, isoDate(commit.date), { summary: commit.sha });
    }
    const labels = getEnabledSessionProviders(workspace.sessionSources).map(p => p.label).reverse().join(' / ');
    return { ...builder.build(), emptyReason: `该节点暂无本地${labels ? ' ' + labels + ' ' : '对话'}执行轨迹记录，下方展示 Git 提交时间线。` };
}

const sessionNode = new RegExp(`^(${[...LOCAL_SESSION_SOURCES, 'task'].join('|')}):(${safeId.source.slice(1, -1)})(?::([1-9][0-9]*))?$`);

export async function getChronicleExecutionTrace(repo: string, taskStore: TaskStore, query: TraceQuery,
    workspace: TraceWorkspace = {}): Promise<ExecutionTraceResponse> {
    if (query.sessionId !== undefined && !safeId.test(query.sessionId)) throw new HttpError(400, '无效的会话 ID');
    const node = query.nodeId ? sessionNode.exec(query.nodeId) : undefined;
    const nodeIndex = node ? Number(node[3]) : undefined;
    const directTask = query.taskId ?? (node?.[1] === 'task' && (!query.sessionId || query.sessionId === node[2]) ? node[2] : undefined);
    const task = directTask === undefined ? undefined : await taskStore.require(repoHash(repo), validateTaskId(directTask));
    const id = query.sessionId ?? (node && node[1] !== 'task' ? node[2] : undefined);
    const directSource = query.source ?? node?.[1];
    if (isLocalSessionSource(directSource)) {
        if (workspace.sessionSources?.[directSource] === false) throw new HttpError(404, '该本地会话来源已关闭');
        if (!getSessionProvider(directSource)) throw new HttpError(404, '该本地会话来源尚未接入');
    }
    if (!task && id && isLocalSessionSource(directSource)) {
        const hit = await knownDetail(repo, taskStore, workspace, directSource, id);
        if (hit) {
            const { trace, turnByEvent } = hit.parsed;
            const focus = node?.[1] === directSource && node[2] === id && nodeIndex !== undefined ?
                turnByEvent?.get(nodeIndex) ?? nodeIndex : nodeIndex;
            return { repoPath: repo, trace: query.nodeId ? { ...trace!, nodeId: query.nodeId } : trace!, sessions: hit.sessions,
                focusTurnIndex: positiveIndex(query.turnIndex) ? query.turnIndex : positiveIndex(focus) ? focus : undefined };
        }
    }
    const index = await catalog(repo, taskStore, workspace, task?.agentSessionId ?? task?.codexSessionId ?? id);
    const latest = !task && !id && query.nodeId === undefined ? index.sessions.find(s => !isLocalSessionSource(directSource) || s.source === directSource) : undefined;
    let trace: ExecutionTrace | null = null;
    let focused = nodeIndex;
    if (task || latest?.source === 'branch-lens-task') {
        trace = await taskTrace(repo, task ?? index.tasks.find(item => item.id === latest!.taskId)!, taskStore, index, workspace);
    } else if (id || latest) {
        const source = id ? query.source ?? node?.[1] : latest?.source;
        const handle = index.handles.find(h => h.sessionId === (id ?? latest?.id) && (!source || h.source === source));
        if (handle) {
            const parsed = await localDetail(handle, index.scope);
            trace = parsed?.trace ?? null;
            if (node?.[1] === handle.source && node[2] === handle.sessionId && nodeIndex !== undefined) {
                focused = parsed?.turnByEvent?.get(nodeIndex) ?? nodeIndex;
            }
        }
    } else if (query.nodeId && !workspace.workspaceOnly) {
        const git = gitNode(query.nodeId);
        if (git) {
            const linked = index.tasks.find(item => git.prefix === 'branch' ? item.taskBranch === git.ref :
                hashPattern.test(git.ref) && [item.taskBranchSha, item.initialDelivery?.commitSha,
                    ...item.followUps?.map(followUp => followUp.commitSha) ?? []].some(sha => sha?.startsWith(git.ref.toLowerCase())));
            trace = linked ? await taskTrace(repo, linked, taskStore, index, workspace) : await gitTrace(repo, git, query.nodeId, workspace);
        }
    }
    if (trace && query.nodeId) trace = { ...trace, nodeId: query.nodeId };
    return {
        repoPath: repo, trace, sessions: index.sessions,
        focusTurnIndex: positiveIndex(query.turnIndex) ? query.turnIndex : positiveIndex(focused) ? focused : undefined
    };
}
