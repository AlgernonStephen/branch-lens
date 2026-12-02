import { chronicleCommits, chronicleCommitsWithFiles, chronicleImpact, type ChronicleCommit } from '../git/chronicleGraph.js';
import { GitRefNotFoundError, mapLimit, resolveRefToSha } from '../git/tree.js';
import { cleanUserPrompt, excerpt, type ConversationTurn } from '../agent/conversationFiles.js';
import { getSessionProvider, SESSION_PROVIDER_METADATA } from '../agent/providers/registry.js';
import { redactedExcerpt, redactText, sanitizeTurn } from '../agent/providers/redact.js';
import { parseBranchReportMarkdown } from '../store/branchReportMarkdown.js';
import { traceText } from './executionTraceLog.js';
import type {
    AgentTask, BranchChangeReport, ChronicleConversationSource, ChronicleEdge, ChronicleNode, ChronicleNodeOrigin,
    ChroniclePhase, LocalSessionSource, StoredAgentChronicle
} from '../types.js';

type Source = ChronicleConversationSource;
const origins = {
    'branch-lens': { kind: 'branch-lens-task', label: 'BranchLens 任务', sourceChannel: 'task' },
    'agent-report': { kind: 'agent-report', label: '外部 Agent 说明' },
    'git-inferred': { kind: 'git-static', label: 'Git 归纳' }
} satisfies Record<Exclude<Source, LocalSessionSource>, ChronicleNodeOrigin>;

function origin(source: Source): ChronicleNodeOrigin {
    if (source === 'branch-lens' || source === 'agent-report' || source === 'git-inferred') return origins[source];
    const { label, agentName } = getSessionProvider(source) ?? SESSION_PROVIDER_METADATA[source];
    return { kind: 'agent-chronicle', label: label + ' 对话', agentName, sourceChannel: source + '-session' };
}
const twoHours = 2 * 60 * 60 * 1000;
const nodeLimit = 120;
const requirementNumber = (text: string) => /\bREQ[-_ ]?(\d+)\b/i.exec(text)?.[1]?.replace(/^0+(?=\d)/, '');
const chronological = (a: { timestamp: string }, b: { timestamp: string }) => Date.parse(a.timestamp) - Date.parse(b.timestamp);
const unique = <T>(items: T[]) => [...new Set(items)];
const refName = (ref: string) => ref.replace(/^refs\/heads\//, '');
const shaPrefix = (sha: string, prefix: string) => /^[a-f0-9]{7,64}$/i.test(prefix) && sha.startsWith(prefix.toLowerCase());

interface Turn extends Omit<ConversationTurn, 'sessionId'> {
    source: Source;
    sessionId?: string;
    title?: string;
    ref?: string;
    anchor?: ChronicleNode;
    agentName?: string;
    sourceChannel?: string;
    reportId?: string;
    explicitShas?: string[];
    commits: HistoryCommit[];
}

interface HistoryCommit extends ChronicleCommit {
    refs: string[];
    mergeUnit?: string;
    onTrunk?: boolean;
}

function localTurns(source: LocalSessionSource, turns: ConversationTurn[]): Turn[] {
    return turns.flatMap(turn => {
        const userPrompt = recordedPrompt(turn.userPrompt);
        if (!userPrompt) return [];
        return [{
            ...turn, id: `${source}:${turn.id}`, source, userPrompt,
            parentTurnId: turn.parentTurnId ? `${source}:${turn.parentTurnId}` : undefined,
            ref: turn.gitBranch ? refName(turn.gitBranch) : undefined, commits: []
        }];
    });
}

function recordedPrompt(value: unknown) {
    const prompt = cleanUserPrompt(value, Infinity);
    return prompt === '原始需求尚未记录' ? '' : prompt;
}

function userPromptTitle(prompt: string) {
    const chars = [...excerpt(prompt, 73)];
    return chars.length <= 72 ? prompt : chars.slice(0, 71).join('').trimEnd() + '…';
}

function skipInheritedCodexTurns(turns: Turn[]) {
    const bySession = new Map<string, Turn[]>();
    for (const turn of turns) {
        const items = bySession.get(turn.sessionId!) ?? [];
        items.push(turn);
        bySession.set(turn.sessionId!, items);
    }
    const duplicateIds = new Set<string>();
    for (const items of bySession.values()) {
        const first = items[0];
        const parent = first.parentSessionId && bySession.get(first.parentSessionId);
        if (!parent) continue;
        const start = parent.findIndex(turn => turn.userPrompt === first.userPrompt && turn.timestamp === first.timestamp);
        if (start === -1) continue;
        let inherited = 0;
        while (items[inherited] && items[inherited].userPrompt === parent[start + inherited]?.userPrompt &&
            items[inherited].timestamp === parent[start + inherited].timestamp) {
            duplicateIds.add(items[inherited++].id);
        }
        const child = items[inherited];
        if (child) {
            child.parentSessionId = first.parentSessionId;
            child.parentTurnId = parent[start + inherited - 1].id;
        }
    }
    return turns.filter(turn => !duplicateIds.has(turn.id));
}

function addTaskTurns(sessions: Turn[], tasks: AgentTask[], anchors: Map<string, ChronicleNode>) {
    const turns: Turn[] = [];
    const used = new Set<string>();
    const generated = new Set<string>();
    for (const task of [...tasks].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
        const anchor = anchors.get(task.id);
        const ref = task.taskBranch || undefined;
        const id = task.agentSessionId ?? task.codexSessionId;
        const thread = sessions.filter(turn => id && turn.source === task.agent && turn.sessionId === id && !used.has(turn.id));
        const known = [{
            prompt: task.instruction, createdAt: task.createdAt,
            outcomeSummary: task.initialDelivery?.outcomeSummary ?? (task.followUpCount ? undefined : task.resultSummary ?? task.completionIntent?.summary),
            commitSha: task.initialDelivery?.commitSha ?? (task.followUpCount ? undefined : task.taskBranchSha ?? undefined)
        }, ...task.followUps ?? []];
        let parent: Turn | undefined;
        for (const [index, item] of known.entries()) {
            const prompt = redactText(recordedPrompt(item.prompt));
            if (!prompt) continue;
            const exact = thread.find(turn => !used.has(turn.id) && turn.userPrompt === prompt &&
                Date.parse(turn.timestamp) >= Date.parse(task.createdAt) - 60_000);
            const next = known[index + 1]?.createdAt ?? task.updatedAt;
            const wrapped = index === 0 ? thread.filter(turn => !used.has(turn.id) && turn.branchLensPrompt === 'initial' &&
                turn.timestamp >= task.createdAt && turn.timestamp <= next) : [];
            const match = exact ?? wrapped[0];
            wrapped.forEach(turn => generated.add(turn.id));
            // 已删除的任务分支可能只能通过 squash 落地提交定位。
            const explicitShas = item.commitSha ? [item.commitSha] : index === 0 && !task.followUpCount && anchor?.status === 'accepted' ?
                anchor.evidence.commitShas : undefined;
            const turn: Turn = match ?? {
                id: `task:${task.id}:${index + 1}`, source: 'branch-lens', sessionId: task.id, sessionTitle: redactedExcerpt(task.title, 120),
                timestamp: item.createdAt, endedAt: next, userPrompt: prompt, commits: [],
                parentSessionId: index === 0 && task.usedSessionMode === 'fork' ? task.baseSessionId : undefined
            };
            if (match) used.add(match.id);
            Object.assign(turn, {
                ref, anchor, explicitShas, userPrompt: prompt, gitSha: task.sourceSha ?? turn.gitSha,
                outcomeSummary: redactedExcerpt(item.outcomeSummary, 500) ||
                    [...wrapped].reverse().find(candidate => candidate.outcomeSummary)?.outcomeSummary || turn.outcomeSummary,
                parentTurnId: parent?.id ?? turn.parentTurnId
            });
            if (parent) turn.parentSessionId = parent.sessionId;
            turns.push(turn);
            parent = turn;
        }
        // 旧任务只保存了追问次数。旧版 Codex 模板中有用户补充说明，可以从对应线程恢复。
        for (const turn of thread) {
            if (used.has(turn.id) || turn.branchLensPrompt !== 'follow-up' ||
                turn.timestamp < task.createdAt || turn.timestamp > task.updatedAt) continue;
            Object.assign(turn, { ref, anchor, parentTurnId: parent?.id, parentSessionId: parent?.sessionId });
            turns.push(turn);
            used.add(turn.id);
            parent = turn;
        }
    }
    return [...turns, ...sessions.filter(turn => !used.has(turn.id) && !generated.has(turn.id) && (turn.source !== 'codex' || turn.branchLensPrompt !== 'initial'))];
}

function reportTurns(chronicles: StoredAgentChronicle[], reports: BranchChangeReport[], refShas: Map<string, string>) {
    const turns: Turn[] = [];
    chronicles.forEach(chronicle => chronicle.entries?.forEach((entry, index) => {
        const userPrompt = redactText(recordedPrompt(entry.requirementOrigin));
        if (!userPrompt) return;
        const ref = entry.ref && refName(entry.ref);
        const shas = [entry.sha, ...entry.commitShas ?? []].filter((sha): sha is string => !!sha);
        const tip = ref && refShas.get(ref);
        if (tip && !shas.length) shas.push(tip);
        turns.push({
            id: `chronicle:${chronicle.id}:${index}`, source: 'agent-report', timestamp: chronicle.createdAt,
            userPrompt, outcomeSummary: redactedExcerpt(entry.summary, 500) || undefined, title: redactedExcerpt(entry.title, 100),
            ref, agentName: chronicle.agentName, sourceChannel: chronicle.source, explicitShas: shas,
            reportId: chronicle.id, commits: []
        });
    }));
    for (const report of reports) {
        const userPrompt = redactText(recordedPrompt(report.requirementOrigin ?? parseBranchReportMarkdown(report.markdown).requirementOrigin));
        if (!userPrompt) continue;
        turns.push({
            id: `report:${report.id}`, source: 'agent-report', timestamp: report.createdAt, ref: report.ref,
            userPrompt, outcomeSummary: redactedExcerpt(report.overview || report.headline, 500), title: redactedExcerpt(report.headline, 100),
            agentName: report.agentName, sourceChannel: report.source, reportId: report.id,
            explicitShas: [report.headSha], commits: []
        });
    }
    return turns;
}

async function history(repo: string, baseRef: string, baseSha: string, headSha: string, nodes: ChronicleNode[], external: Turn[]) {
    const refs = new Map<string, string[]>();
    for (const node of nodes) {
        if (node.status === 'trunk' || node.status === 'working' || node.id.startsWith('commit:')) continue;
        for (const sha of node.evidence.commitShas) {
            const known = refs.get(sha) ?? [];
            if (node.ref && !known.includes(node.ref)) known.push(node.ref);
            refs.set(sha, known);
        }
    }
    const knownShas = new Set(nodes.flatMap(node => [node.sha, ...node.evidence.commitShas]));
    const unknownShas = unique(external.flatMap(turn => turn.explicitShas ?? []))
        .filter(sha => /^[a-f0-9]{7,64}$/i.test(sha) && !knownShas.has(sha));
    const historicalShas = await mapLimit(unknownShas, 6, sha => resolveRefToSha(repo, sha).catch(error => {
        if (!(error instanceof GitRefNotFoundError)) throw error;
        return '';
    }));
    const tips = unique([baseSha, headSha, ...historicalShas,
        ...nodes.filter(node => node.status !== 'working').map(node => node.sha)].filter(Boolean));
    const commits: HistoryCommit[] = (await chronicleCommits(repo, '--topo-order', '--reverse', ...tips, '--'))
        .map(commit => ({ ...commit, refs: refs.get(commit.sha) ?? [] }));
    const bySha = new Map(commits.map(commit => [commit.sha, commit]));
    const trunk: HistoryCommit[] = [];
    for (let commit = bySha.get(baseSha); commit; commit = bySha.get(commit.parents[0])) {
        commit.onTrunk = true;
        trunk.push(commit);
        if (!commit.refs.includes(baseRef)) commit.refs = [...commit.refs, baseRef];
    }
    const reached = new Set(trunk.map(commit => commit.sha));
    for (const merge of trunk.reverse()) {
        if (merge.parents.length < 2) continue;
        const label = /^Merge branch(?:es)? ['"]([^'"]+)['"]/i.exec(merge.subject)?.[1] ??
            /^Merge pull request #\d+ from [^/]+\/(\S+)/i.exec(merge.subject)?.[1];
        const pending = merge.parents.slice(1);
        merge.mergeUnit = merge.sha;
        while (pending.length) {
            const sha = pending.pop()!;
            if (reached.has(sha)) continue;
            const commit = bySha.get(sha);
            if (!commit) continue;
            reached.add(sha);
            commit.mergeUnit = merge.sha;
            if (label && !commit.refs.length) commit.refs = [label];
            pending.push(...commit.parents);
        }
    }
    return commits;
}

function assignCommits(commits: HistoryCommit[], turns: Turn[], baseRef: string) {
    const bySession = new Map<string, Turn>();
    const next = new Map<string, number>();
    for (const turn of [...turns].sort(chronological).reverse()) {
        const lane = turn.sessionId && `${turn.source}:${turn.sessionId}`;
        if (!lane) continue;
        const successor = bySession.get(lane);
        if (successor) next.set(turn.id, Date.parse(successor.timestamp));
        bySession.set(lane, turn);
    }
    const hints = turns.map(turn => ({
        turn, number: requirementNumber(turn.userPrompt) ?? requirementNumber(turn.ref ?? ''),
        start: Date.parse(turn.timestamp), end: Date.parse(turn.endedAt ?? turn.timestamp),
        next: next.get(turn.id) ?? Infinity, shas: turn.explicitShas ?? []
    }));

    const assigned = new Map<string, Turn>();
    for (const commit of commits) {
        const date = Date.parse(commit.date);
        const number = requirementNumber(commit.subject);
        const numbers = number ? [number] : commit.refs.map(requirementNumber);
        let best: { turn: Turn; score: number; distance: number } | undefined;
        for (const hint of hints) {
            const { turn, start, end } = hint;
            const explicit = hint.shas.some(sha => shaPrefix(commit.sha, sha));
            const matchingNumber = !!hint.number && numbers.includes(hint.number);
            const onRef = !!turn.ref && commit.refs.includes(turn.ref);
            const atStart = !!turn.gitSha && shaPrefix(commit.sha, turn.gitSha);
            const sessionWindow = date >= start && date < hint.next && (matchingNumber || date <= Math.max(start, end) + twoHours);
            if (!explicit && (atStart || !sessionWindow || (turn.anchor?.evidence.taskId && !turn.ref) ||
                (turn.ref && !onRef && !matchingNumber) || (!turn.ref && !matchingNumber && !commit.refs.includes(baseRef)))) continue;
            const score = (explicit ? (turn.source === 'agent-report' ? 12 : 24) : 0) + (matchingNumber ? 8 : 0) +
                (onRef && turn.ref !== baseRef ? 4 : 0) +
                (turn.source === 'agent-report' ? 0 : 1);
            const distance = Math.abs(date - start);
            if (!best || score > best.score || (score === best.score && distance < best.distance)) best = { turn, score, distance };
        }
        if (best) assigned.set(commit.sha, best.turn);
    }

    // 报告可能只记录支线 tip。用它认领合并单元内尚未关联到真实对话的提交。
    const reportByMerge = new Map<string, Turn>();
    for (const commit of [...commits].reverse()) {
        if (!commit.mergeUnit || reportByMerge.has(commit.mergeUnit)) continue;
        const turn = assigned.get(commit.sha);
        if (turn?.source === 'agent-report' && (turn.ref !== baseRef || commit.onTrunk) &&
            turn.explicitShas?.some(sha => shaPrefix(commit.sha, sha))) {
            reportByMerge.set(commit.mergeUnit, turn);
        }
    }
    for (const commit of commits) {
        const turn = assigned.get(commit.sha) ?? (commit.mergeUnit ? reportByMerge.get(commit.mergeUnit) : undefined);
        if (!turn) continue;
        assigned.set(commit.sha, turn);
        turn.commits.push(commit);
    }
    return assigned;
}

function inferGitTurns(commits: HistoryCommit[], assigned: Map<string, Turn>, baseRef: string) {
    const groups = new Map<string, Turn>();
    let previous: { theme: string; timestamp: string; turn: Turn } | undefined;
    for (const commit of commits.filter(item => !assigned.has(item.sha)).sort((a, b) => a.date.localeCompare(b.date))) {
        const ref = commit.refs.find(item => item !== baseRef) ?? baseRef;
        const number = requirementNumber(commit.subject) ?? requirementNumber(ref);
        const theme = /^(\w+\([^)]+\))!?\s*:/.exec(commit.subject)?.[1] ??
            commit.subject.toLowerCase().replace(/^\w+!?\s*:\s*/, '').split(/[\s：:，。/]+/).slice(0, 2).join(' ');
        const key = commit.mergeUnit ? `merge:${commit.mergeUnit}` : number ? `req:${number}` :
            theme && previous?.theme === `${ref}:${theme}` &&
                Date.parse(commit.date) - Date.parse(previous.timestamp) <= twoHours ? previous.turn.id : `git:${commit.sha}`;
        let turn = groups.get(key);
        if (!turn) {
            turn = { id: key, source: 'git-inferred', ref, timestamp: commit.date, userPrompt: excerpt(commit.subject, 400) ||
                `开发提交 ${commit.sha.slice(0, 7)}`, commits: [] };
            groups.set(key, turn);
        }
        if (!number && !commit.mergeUnit) previous = { theme: `${ref}:${theme}`, timestamp: commit.date, turn };
        else previous = undefined;
        turn.commits.push(commit);
    }
    return [...groups.values()];
}

function comparePair(commits: HistoryCommit[]) {
    const merge = commits.find(commit => commit.mergeUnit === commit.sha);
    if (merge?.parents.length === 2 && commits.every(commit => commit.mergeUnit === merge.sha)) {
        return { baseRef: merge.parents[0], targetRef: merge.parents[1] };
    }
    const shas = new Set(commits.map(commit => commit.sha));
    const parents = new Set(commits.flatMap(commit => commit.parents));
    const tips = commits.filter(commit => !parents.has(commit.sha));
    if (tips.length !== 1) return;
    const roots = unique(commits.flatMap(commit => commit.parents[0] && !shas.has(commit.parents[0]) ? [commit.parents[0]] : []));
    if (roots.length === 1 && commits.every(commit => commit.parents.length)) {
        return { baseRef: roots[0], targetRef: tips[0].sha };
    }
}

const isCrossSessionFork = (turn: Turn) => !!turn.parentSessionId && turn.parentSessionId !== turn.sessionId;

function linkTurns(turns: Turn[], forkedSessions: Set<string>) {
    const edges: ChronicleEdge[] = [];
    const byId = new Map(turns.map(turn => [turn.id, turn]));
    const sameSession = new Map<string, Turn[]>();
    for (const turn of turns) {
        if (!turn.sessionId) continue;
        const key = `${turn.source}:${turn.sessionId}`;
        const known = sameSession.get(key) ?? [];
        known.unshift(turn);
        sameSession.set(key, known);
    }
    const previous = new Map<string, Turn>();
    for (const turn of turns) {
        const session = `${turn.source}:${turn.sessionId}`;
        const lane = forkedSessions.has(session) ? session : turn.source;
        let parent = turn.parentTurnId ? byId.get(turn.parentTurnId) : undefined;
        if (!parent && turn.parentSessionId) {
            const candidates = sameSession.get(`${turn.source}:${turn.parentSessionId}`) ??
                (turn.source === 'branch-lens' ? sameSession.get(`codex:${turn.parentSessionId}`) : undefined);
            parent = candidates?.find(candidate => candidate.id !== turn.id && candidate.timestamp <= turn.timestamp &&
                (turn.parentEventIndex === undefined || (candidate.eventIndex ?? Infinity) <= turn.parentEventIndex));
        }
        const from = parent ?? previous.get(lane);
        if (from) {
            const kind = parent ? 'fork' : 'trunk';
            edges.push({ id: `${kind}:${from.id}->${turn.id}`, fromId: from.id, toId: turn.id, kind });
        }
        previous.set(lane, turn);
    }
    return edges;
}

export function buildDshConversationGraph(input: ConversationTurn[], baseRef: string) {
    const all = localTurns('dsh', input).sort(chronological);
    const forkedSessions = new Set(all.filter(isCrossSessionFork).map(turn => `dsh:${turn.sessionId}`));
    const turns = all.slice(-nodeLimit);
    const phases = new Map<string, ChroniclePhase>();
    const indices = new Map<string, number>();
    const sessionRef = (id: string | undefined) => forkedSessions.has(`dsh:${id}`) ? `dsh:${id}` : baseRef;
    const nodes: ChronicleNode[] = turns.map(turn => {
        const date = turn.timestamp.slice(0, 10);
        const phaseId = `date:${date}`;
        if (!phases.has(phaseId)) phases.set(phaseId, { id: phaseId, order: phases.size + 1, title: date, goal: '', summary: '', nodeIds: [] });
        const sessionId = turn.sessionId!;
        const turnIndex = turn.turnIndex ?? (indices.get(sessionId) ?? 0) + 1;
        indices.set(sessionId, turnIndex);
        const ref = sessionRef(sessionId);
        const prompt = turn.userPrompt;
        const outcome = traceText(turn.outcomeSummary, 500);
        return {
            id: turn.id, phaseId, ref, title: userPromptTitle(prompt), parentRef: sessionRef(turn.parentSessionId),
            sha: '', shortSha: '', mergeBaseSha: '', status: ref === baseRef ? 'trunk' : 'archived', timestamp: turn.timestamp,
            requirementOrigin: prompt, hasRecordedRequirement: true, summary: outcome ?? '尚未记录改进结论',
            improvements: [], impactCategory: 'unknown', origin: { ...origin('dsh'), conversationSource: 'dsh' },
            requirementMeta: {
                turnIndex, conversationSource: 'dsh', sessionId, sessionTitle: traceText(turn.sessionTitle, 120),
                parentSessionId: turn.parentSessionId, userPrompt: prompt, outcomeSummary: outcome, linkedRefs: [], linkedCommitCount: 0
            },
            evidence: { commitShas: [], changedFilesCount: 0 }
        };
    });
    return { nodes, phases: [...phases.values()], edges: linkTurns(turns, forkedSessions) };
}

export async function buildRequirementChronicle(input: {
    repo: string; baseRef: string; baseSha: string; headSha: string; graphNodes: ChronicleNode[]; tasks: AgentTask[];
    providerTurns?: Array<{ source: LocalSessionSource; turns: ConversationTurn[] }>;
    dshTurns?: ConversationTurn[]; codexTurns?: ConversationTurn[]; dsh?: ConversationTurn[]; codex?: ConversationTurn[];
    chronicles: StoredAgentChronicle[]; reports: BranchChangeReport[];
}) {
    const { repo, baseRef, baseSha, headSha, graphNodes, tasks } = input;
    const byTask = new Map(graphNodes.flatMap(node => node.evidence.taskId ? [[node.evidence.taskId, node] as const] : []));
    const byRef = new Map(graphNodes.filter(node => node.id.startsWith('branch:') || node.status === 'working').map(node => [node.ref, node]));
    const groups = new Map(input.providerTurns?.map(({ source, turns }) => [source, turns]));
    for (const [source, turns] of [['dsh', input.dshTurns ?? input.dsh], ['codex', input.codexTurns ?? input.codex]] as const) {
        if (turns && !groups.has(source)) groups.set(source, turns.map(sanitizeTurn));
    }
    const codex = skipInheritedCodexTurns(localTurns('codex', groups.get('codex') ?? [])).sort(chronological);
    groups.delete('codex');
    const sessions = [...groups].flatMap(([source, turns]) => localTurns(source, turns));
    const real = addTaskTurns([...sessions, ...codex], tasks, byTask);
    const refShas = new Map([...byRef.values()].map(node => [node.ref, node.sha]));
    refShas.set(baseRef, baseSha);
    const reported = reportTurns(input.chronicles, input.reports, refShas).filter(report => {
        const match = real.find(turn => turn.userPrompt === report.userPrompt &&
            (!report.ref || !turn.ref || report.ref === turn.ref));
        if (match) {
            match.reportId ??= report.reportId;
            match.outcomeSummary ??= report.outcomeSummary;
            match.title ??= report.title;
            match.explicitShas = unique([...(match.explicitShas ?? []), ...(report.explicitShas ?? [])]);
        }
        return !match;
    });
    const commits = await history(repo, baseRef, baseSha, headSha, graphNodes, [...real, ...reported]);
    const assigned = assignCommits(commits, [...real, ...reported], baseRef);
    const realShas = [...assigned].filter(([, turn]) => turn.source !== 'agent-report').map(([sha]) => sha);
    const covered = new Set(realShas);
    const uncovered = reported.filter(report => !report.explicitShas?.length || !report.explicitShas.every(sha =>
        covered.has(sha.toLowerCase()) || (sha.length < 64 && realShas.some(full => shaPrefix(full, sha)))));
    const forkedSessions = new Set(real.filter(turn => turn.sessionId && isCrossSessionFork(turn))
        .map(turn => `${turn.source}:${turn.sessionId}`));
    const turns = [...real, ...uncovered].sort(chronological).slice(-nodeLimit);
    const inferred = inferGitTurns(commits, assigned, baseRef).sort(chronological);
    turns.push(...inferred.slice(Math.max(0, inferred.length - (nodeLimit - turns.length))));
    turns.sort(chronological);

    const visibleShas = new Set(turns.flatMap(turn => turn.commits.map(commit => commit.sha)));
    const filesByCommit = new Map(visibleShas.size ? (await chronicleCommitsWithFiles(repo, '--no-walk=unsorted', ...visibleShas, '--'))
        .map(commit => [commit.sha, commit.files] as const) : []);
    const phases = new Map<string, ChroniclePhase>();
    const nodes: ChronicleNode[] = turns.map((turn, index) => {
        const date = turn.timestamp.slice(0, 10);
        const phaseId = `date:${date}`;
        if (!phases.has(phaseId)) phases.set(phaseId, { id: phaseId, order: phases.size + 1, title: date, goal: '', summary: '', nodeIds: [] });
        const linkedRefs = unique([turn.ref, ...turn.commits.flatMap(commit => commit.refs)].filter((ref): ref is string => !!ref));
        const ref = linkedRefs[0] ?? baseRef;
        const anchor = turn.anchor ?? byRef.get(ref);
        const taskEvidence = turn.anchor?.evidence;
        const working = ref === '__working__' ? byRef.get(ref)?.evidence : undefined;
        const items = [...turn.commits].reverse();
        const compare = comparePair(turn.commits) ?? working?.comparePair;
        const shas = items.map(commit => commit.sha);
        const forkedSession = forkedSessions.has(`${turn.source}:${turn.sessionId}`);
        const onTrunk = ref === baseRef && (!anchor || anchor.status === 'trunk') &&
            !forkedSession && !isCrossSessionFork(turn) &&
            shas.length > 0 && turn.commits.some(commit => commit.onTrunk);
        const anchorStatus = forkedSession && turn.source === 'dsh' ? undefined : anchor?.status;
        const head = compare?.targetRef === '__working__' ? anchor?.sha : compare?.targetRef ?? shas[0];
        const files = unique([...turn.commits.flatMap(commit => filesByCommit.get(commit.sha)!), ...working?.changedFiles ?? []]);
        const summary = turn.outcomeSummary || excerpt(items[0]?.subject, 500);
        const hasRecordedRequirement = turn.source !== 'git-inferred';
        const title = hasRecordedRequirement ? userPromptTitle(turn.userPrompt) : excerpt(turn.userPrompt, 72);
        const subtitle = cleanUserPrompt(turn.title);
        const inferredSubject = !hasRecordedRequirement ? turn.commits[0].subject : undefined;
        return {
            id: turn.id, phaseId, ref, title, hasRecordedRequirement,
            ...(subtitle && subtitle !== turn.userPrompt ? { subtitle } : {}),
            ...(inferredSubject && inferredSubject !== title ? { rawTitle: inferredSubject } : {}),
            parentRef: anchor?.parentRef ?? baseRef, mergedIntoRef: anchor?.mergedIntoRef,
            sha: head ?? '', shortSha: (head ?? '').replace(/^working-/, '').slice(0, 7), mergeBaseSha: compare?.baseRef ?? '',
            status: onTrunk ? 'trunk' : anchorStatus ?? (shas.length ? 'merged' : 'archived'), timestamp: turn.timestamp,
            requirementOrigin: turn.userPrompt, summary: summary || '尚未记录改进结论',
            improvements: items.slice(0, 5).map(commit => excerpt(commit.subject, 240)),
            impactCategory: chronicleImpact(files),
            origin: { ...origin(turn.source), conversationSource: turn.source,
                ...(turn.agentName ? { agentName: turn.agentName } : {}),
                ...(turn.sourceChannel ? { sourceChannel: turn.sourceChannel } : {}) },
            requirementMeta: {
                turnIndex: index + 1, conversationSource: turn.source, sessionId: turn.sessionId, sessionTitle: turn.sessionTitle,
                parentSessionId: turn.parentSessionId, userPrompt: turn.userPrompt, outcomeSummary: turn.outcomeSummary,
                linkedRefs, linkedCommitCount: shas.length
            },
            evidence: {
                commitShas: shas, commitMessages: items.map(commit => excerpt(commit.subject, 240)), changedFilesCount: files.length,
                changedFiles: files.slice(0, 40), comparePair: compare,
                taskId: taskEvidence?.taskId, taskStatus: taskEvidence?.taskStatus,
                previewThumbnails: taskEvidence?.previewThumbnails, route: taskEvidence?.route, reportId: turn.reportId
            }
        };
    });
    return { nodes, edges: linkTurns(turns, forkedSessions), phases: [...phases.values()] };
}
