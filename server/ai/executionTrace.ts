import { codexHome, discoverCodexRollouts } from '../agent/codexSessionTurns.js';
import {
    canonicalFile, containsPath, conversationFileWithin, ConversationLimitError, isoDate,
    repoConversationMatcher, sessionLimit, traceReadLimits, validConversationCwd
} from '../agent/conversationFiles.js';
import { discoverDshConversations, dshHome } from '../agent/dshSessions.js';
import { ACTIVE_TASK_STATUSES, TERMINAL_TASK_STATUSES } from '../agent/stateMachine.js';
import { validateTaskId, type TaskStore } from '../agent/taskStore.js';
import { taskWorktreePath } from '../agent/taskWorkspace.js';
import { chronicleCommits } from '../git/chronicleGraph.js';
import { GitRefNotFoundError, repoHash, resolveRefToSha, validRef } from '../git/tree.js';
import { HttpError } from '../http/errors.js';
import { dataHome } from '../store/configStore.js';
import type {
    AgentEventBrief, AgentTask, ExecutionTrace, ExecutionTraceResponse, TraceSessionSummary, TraceSessionsResponse, TraceStepKind
} from '../types.js';
import { positiveIndex, readLocalTrace, TraceBuilder, traceStepLimit, traceText } from './executionTraceLog.js';

interface TraceQuery {
    source?: string;
    sessionId?: string;
    taskId?: string;
    nodeId?: string;
    turnIndex?: number;
}

interface TraceWorkspace {
    workspaceOnly?: boolean;
    activeDshSessionId?: string;
    baseBranch?: string;
}

type LocalFile = Parameters<typeof readLocalTrace>[0];
type Catalog = Awaited<ReturnType<typeof catalog>>;
const safeId = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const localMetadata = new Map<string, { version: string; meta?: TraceSessionSummary }>();
const details = new Map<string, { version: string; parsed: NonNullable<Awaited<ReturnType<typeof readLocalTrace>>> }>();
const fileKey = (file: LocalFile) => `${file.source}:${file.info.file}`;
const fileVersion = (file: LocalFile) => JSON.stringify([file.info.version, file.session.id, file.session.cwd]);

async function metadata(file: LocalFile) {
    const key = fileKey(file), version = fileVersion(file);
    const cached = localMetadata.get(key);
    if (cached?.version === version) return cached.meta;
    const meta = (await readLocalTrace(file, false))?.meta;
    if (localMetadata.size >= 96) localMetadata.delete(localMetadata.keys().next().value!);
    localMetadata.set(key, { version, meta });
    return meta;
}

async function localDetail(file: LocalFile) {
    const key = fileKey(file), version = fileVersion(file);
    const cached = details.get(key);
    details.delete(key);
    const parsed = cached?.version === version ? cached.parsed : await readLocalTrace(file, true);
    if (parsed) details.set(key, { version, parsed });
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
    filesByKey: Map<string, LocalFile>;
}
const directories = new WeakMap<TaskStore, Map<string, TraceDirectory>>();
const directoryKey = (repo: string, workspace: TraceWorkspace) =>
    JSON.stringify([dataHome(), repo, !!workspace.workspaceOnly, workspace.activeDshSessionId, dshHome(), codexHome()]);

async function catalog(repo: string, taskStore: TaskStore, workspace: TraceWorkspace, requested?: string) {
    const matches = await repoConversationMatcher(repo, workspace.workspaceOnly);
    const [dsh, codex, tasks] = await Promise.all([
        discoverDshConversations(matches, { sessionId: requested, activeSessionId: workspace.activeDshSessionId, trace: true }),
        discoverCodexRollouts(matches, requested),
        workspace.workspaceOnly ? [] : taskStore.list(repoHash(repo))
    ]);
    const dshFiles = dsh.sessions.map(({ info, header }): LocalFile => ({ source: 'dsh', info, session: header }));
    const codexFiles = codex.map(({ info, session }): LocalFile => ({ source: 'codex', info, session }));
    const files = [...dshFiles, ...codexFiles];
    const key = directoryKey(repo, workspace);
    let known = directories.get(taskStore);
    if (!known) directories.set(taskStore, known = new Map());
    const snapshot = !requested ? known.get(key) : undefined;
    const sessions = tasks.map(taskMetadata).sort(newest).slice(0, sessionLimit);
    const signature = JSON.stringify([files.map(file => [fileKey(file), fileVersion(file)]), sessions]);
    if (snapshot?.signature === signature) return { sessions: snapshot.sessions, files, tasks, matches };
    // 逐个读元数据，避免同时展开多个达到解压上限的会话。
    for (const files of [dshFiles, codexFiles]) {
        const summaries: TraceSessionSummary[] = [];
        for (const file of files) {
            const summary = await metadata(file);
            if (summary) summaries.push(summary);
        }
        sessions.push(...summaries.sort(newest).slice(0, sessionLimit));
    }
    sessions.sort(newest);
    const filesByKey = new Map((known.get(key)?.filesByKey ?? []));
    if (!requested) filesByKey.clear();
    for (const file of files) filesByKey.set(`${file.source}:${file.session.id}`, file);
    if (filesByKey.size > 96) filesByKey.delete(filesByKey.keys().next().value!);
    known.delete(key);
    known.set(key, { signature: requested ? '' : signature, sessions, filesByKey });
    if (known.size > 16) known.delete(known.keys().next().value!);
    return { sessions, files, tasks, matches };
}

async function knownDetail(repo: string, taskStore: TaskStore, workspace: TraceWorkspace, source: 'dsh' | 'codex', id: string) {
    const known = directories.get(taskStore)?.get(directoryKey(repo, workspace));
    const file = known?.filesByKey.get(`${source}:${id}`);
    if (!file) return;
    const [info, matches] = await Promise.all([
        conversationFileWithin(source === 'dsh' ? dshHome() : codexHome(), file.info.file),
        repoConversationMatcher(repo, workspace.workspaceOnly)
    ]);
    if (!info || !await matches(file.session.cwd)) return;
    const parsed = await localDetail({ ...file, info });
    if (!parsed?.trace) return;
    const sessions = info.version === file.info.version ? known!.sessions :
        known!.sessions.map(session => session.id === id && session.source === source ? parsed.meta : session).sort(newest);
    return { parsed, sessions };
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

async function taskTrace(repo: string, task: AgentTask, taskStore: TaskStore, index: Catalog) {
    if (task.codexSessionId && safeId.test(task.codexSessionId)) {
        let local = index.files.find(file => file.source === 'codex' && file.session.id === task.codexSessionId);
        if (!local) {
            const historicalWorktree = taskWorktreePath(repo, task.id);
            const files = await discoverCodexRollouts(async cwd => {
                if (await index.matches(cwd)) return true;
                // 任务清理 worktree 后，只有该任务的固定工作区路径可以继续授权自己的 rollout。
                return validConversationCwd(cwd) && containsPath(historicalWorktree, cwd) &&
                    !await canonicalFile(historicalWorktree);
            }, task.codexSessionId);
            const found = files.find(file => file.session.id === task.codexSessionId);
            if (found) local = { source: 'codex', ...found };
        }
        const trace = local && (await localDetail(local))?.trace;
        if (trace?.steps.length) return { ...trace, taskId: task.id };
    }
    return projectTask(task, taskStore);
}

export async function getTaskExecutionTrace(repo: string, taskStore: TaskStore, taskId: string,
    workspace: TraceWorkspace = {}): Promise<ExecutionTraceResponse> {
    const task = await taskStore.require(repoHash(repo), validateTaskId(taskId));
    const index = await catalog(repo, taskStore, workspace, task.codexSessionId);
    return { repoPath: repo, trace: await taskTrace(repo, task, taskStore, index), sessions: index.sessions };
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

async function gitTrace(repo: string, node: GitNode, nodeId: string, baseBranch?: string): Promise<ExecutionTrace | null> {
    const { prefix, ref } = node;
    let args: string[];
    if (prefix === 'req') {
        if (!/^\d{1,10}$/.test(ref)) return null;
        args = ['--all', '--extended-regexp', '--regexp-ignore-case', `--grep=(^|[^[:alnum:]])REQ[-_ ]?0*${ref}([^[:digit:]]|$)`];
    } else if (prefix === 'branch') {
        const head = await resolveGitRef(repo, `refs/heads/${ref}`);
        if (!head) return null;
        const base = await resolveGitRef(repo, baseBranch ?? 'refs/heads/main') ??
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
    return { ...builder.build(), emptyReason: '该节点暂无本地 DSH / Codex 执行轨迹记录，下方展示 Git 提交时间线。' };
}

export async function getChronicleExecutionTrace(repo: string, taskStore: TaskStore, query: TraceQuery,
    workspace: TraceWorkspace = {}): Promise<ExecutionTraceResponse> {
    if (query.sessionId !== undefined && !safeId.test(query.sessionId)) throw new HttpError(400, '无效的会话 ID');
    const node = query.nodeId && /^(dsh|codex|task):([A-Za-z0-9][A-Za-z0-9_.-]{0,127})(?::([1-9]\d*))?$/.exec(query.nodeId);
    const nodeIndex = node ? Number(node[3]) : undefined;
    const directTask = query.taskId ?? (node?.[1] === 'task' && (!query.sessionId || query.sessionId === node[2]) ? node[2] : undefined);
    const task = directTask === undefined ? undefined : await taskStore.require(repoHash(repo), validateTaskId(directTask));
    const id = query.sessionId ?? (node && node[1] !== 'task' ? node[2] : undefined);
    const directSource = query.source ?? node?.[1];
    if (!task && id && (directSource === 'dsh' || directSource === 'codex')) {
        const hit = await knownDetail(repo, taskStore, workspace, directSource, id);
        if (hit) {
            const { trace, turnByEvent } = hit.parsed;
            const focus = node?.[1] === directSource && node[2] === id && nodeIndex !== undefined ?
                turnByEvent?.get(nodeIndex) ?? nodeIndex : nodeIndex;
            return { repoPath: repo, trace: query.nodeId ? { ...trace!, nodeId: query.nodeId } : trace!, sessions: hit.sessions,
                focusTurnIndex: positiveIndex(query.turnIndex) ? query.turnIndex : positiveIndex(focus) ? focus : undefined };
        }
    }
    const index = await catalog(repo, taskStore, workspace, task?.codexSessionId ?? id);
    const latest = !task && !id && query.nodeId === undefined ? index.sessions[0] : undefined;
    let trace: ExecutionTrace | null = null;
    let focused = nodeIndex;
    if (task || latest?.taskId) {
        trace = await taskTrace(repo, task ?? index.tasks.find(item => item.id === latest!.taskId)!, taskStore, index);
    } else if (id || latest) {
        const source = id ? query.source ?? node?.[1] : latest?.source;
        const file = index.files.find(item => item.session.id === (id ?? latest?.id) && (!source || item.source === source));
        if (file) {
            const parsed = await localDetail(file);
            trace = parsed?.trace ?? null;
            if (node?.[1] === file.source && node[2] === file.session.id && nodeIndex !== undefined) {
                focused = parsed?.turnByEvent?.get(nodeIndex) ?? nodeIndex;
            }
        }
    } else if (query.nodeId && !workspace.workspaceOnly) {
        const git = gitNode(query.nodeId);
        if (git) {
            const linked = index.tasks.find(item => git.prefix === 'branch' ? item.taskBranch === git.ref :
                hashPattern.test(git.ref) && [item.taskBranchSha, item.initialDelivery?.commitSha,
                    ...item.followUps?.map(followUp => followUp.commitSha) ?? []].some(sha => sha?.startsWith(git.ref.toLowerCase())));
            trace = linked ? await taskTrace(repo, linked, taskStore, index) : await gitTrace(repo, git, query.nodeId, workspace.baseBranch);
        }
    }
    if (trace && query.nodeId) trace = { ...trace, nodeId: query.nodeId };
    return {
        repoPath: repo, trace, sessions: index.sessions,
        focusTurnIndex: positiveIndex(query.turnIndex) ? query.turnIndex : positiveIndex(focused) ? focused : undefined
    };
}
