import { loadCommitGraph } from './commitGraph.js';
import { classifyFile } from './fileClassifier.js';
import { GitRefNotFoundError, git, gitRaw, mapLimit, mergeBase, resolveRefToSha } from './tree.js';
import type { AgentTask, ChronicleEdge, ChronicleImpactCategory, ChronicleNode, RepoTreeResponse } from '../types.js';

const milestoneLimit = 120;
const mergedLimit = 50;
const phaseId = 'git-history';
const idForTrunk = (sha: string) => 'trunk:' + sha;

export function chronicleImpact(files: string[]): ChronicleImpactCategory {
    const categories = new Set(files.map(file => /(?:^|\/)docs\/|\.(?:md|mdx|rst|adoc|txt)$/i.test(file) ? 'docs' : classifyFile(file)));
    if (categories.has('frontend')) return categories.has('backend') ? 'fullstack' : 'frontend';
    if (categories.has('backend')) return 'backend';
    if (categories.has('config')) return 'config';
    return categories.has('docs') ? 'docs' : 'unknown';
}

export interface ChronicleCommit {
    sha: string;
    parents: string[];
    subject: string;
    date: string;
}

export async function chronicleCommits(repo: string, ...args: string[]): Promise<ChronicleCommit[]> {
    const raw = await git(repo, 'log', '--format=%H%x00%P%x00%s%x00%cI', ...args);
    return raw.split('\n').filter(Boolean).map(line => {
        const [sha, parents, subject, date] = line.split('\0');
        return { sha, parents: parents.split(' ').filter(Boolean), subject, date };
    });
}

export async function chronicleCommitsWithFiles(repo: string, ...args: string[]) {
    const raw = await gitRaw(repo, 'log', '--first-parent', '-m', '--no-renames', '--name-only', '-z',
        '--format=%x00%x1e%H%x00%P%x00%s%x00%cI%x00', ...args);
    const fields = raw.split('\0');
    const commits: (ChronicleCommit & { files: string[] })[] = [];
    // 额外的前导 NUL 标识记录边界，文件名即使包含换行或 RS 也不会被误认成提交。
    for (let i = 0; i < fields.length - 1;) {
        while (fields[i] === '') i++;
        if (i >= fields.length) break;
        const [marker, parents, subject, date] = fields.slice(i, i + 4);
        i += 5;
        const files: string[] = [];
        if (fields[i]?.startsWith('\n')) {
            files.push(fields[i++].slice(1));
            while (fields[i]) files.push(fields[i++]);
        }
        commits.push({ sha: marker.slice(1), parents: parents.split(' ').filter(Boolean), subject, date, files });
    }
    return commits;
}

export async function chronicleChangedPaths(repo: string, sha: string, base?: string) {
    const common = ['--name-only', '-z', '--no-renames'];
    const raw = base
        ? await git(repo, 'diff', ...common, base, sha, '--')
        : await git(repo, 'diff-tree', '--root', '-r', '--no-commit-id', ...common, sha, '--');
    return raw.split('\0').filter(Boolean);
}

async function contains(repo: string, ancestor: string, tip: string) {
    if (ancestor === tip) return true;
    return git(repo, 'merge-base', '--is-ancestor', ancestor, tip).then(() => true, error => {
        if (error.code === 1) return false;
        throw error;
    });
}

function resolveCommit(repo: string, ref: string) {
    return resolveRefToSha(repo, ref).catch(error => {
        if (error instanceof GitRefNotFoundError) return undefined;
        throw error;
    });
}

function acceptedCommit(repo: string, task: AgentTask | undefined) {
    if (task?.status !== 'accepted') return undefined;
    const acceptance = [...task.timeline ?? []].reverse().find(event => event.status === 'accepted')?.message;
    const sha = /^已 squash 采纳至 .+（([0-9a-f]{7,64})）$/.exec(acceptance ?? '')?.[1];
    return sha ? resolveCommit(repo, sha) : undefined;
}

function mergedBranchLabel(subject: string) {
    const ref = /^Merge branch ['"]([^'"]+)['"]/i.exec(subject)?.[1] ??
        /^Merge remote-tracking branch ['"][^/'"]+\/([^'"]+)['"]/i.exec(subject)?.[1];
    if (ref) return { ref, title: ref };
    const pr = /^Merge pull request #(\d+)\b(?: from [^/\s]+\/(\S+))?/i.exec(subject);
    if (pr) {
        const [, number, branch] = pr;
        return { ref: branch ?? `pr-${number}`, title: `PR #${number}` + (branch ? ` · ${branch}` : '') };
    }
}

function syntheticMergedRef(tip: string, occupiedRefs: ReadonlySet<string>) {
    const stem = 'merged/' + tip.slice(0, 7);
    let ref = stem;
    for (let number = 2; occupiedRefs.has(ref); number++) ref = `${stem}-${number}`;
    return ref;
}

function nodeFromGit(identity: Pick<ChronicleNode, 'id' | 'ref' | 'title' | 'parentRef' | 'status' | 'mergedIntoRef'>,
    head: ChronicleCommit, base: string, files: string[], history: Pick<ChronicleCommit, 'sha' | 'subject'>[], comparePair?: ChronicleNode['evidence']['comparePair']): ChronicleNode {
    const working = identity.status === 'working';
    const shortSha = head.sha.replace(/^working-/, '').slice(0, 7);
    return {
        ...identity, phaseId, sha: head.sha, shortSha, timestamp: head.date, mergeBaseSha: base,
        requirementOrigin: '原始需求尚未记录',
        summary: head.subject || `涉及 ${files.length} 个改动文件`,
        improvements: history.filter(commit => commit.subject).slice(0, 5).map(commit => commit.subject),
        impactCategory: chronicleImpact(files), origin: { kind: 'git-static', label: 'Git 记录' },
        evidence: {
            commitShas: history.map(commit => commit.sha), commitMessages: history.map(commit => commit.subject),
            changedFilesCount: files.length, changedFiles: files,
            comparePair: comparePair ?? (base && base !== head.sha ? { baseRef: base, targetRef: working ? '__working__' : head.sha } : undefined)
        }
    };
}

export async function buildChronicleGraph(tree: RepoTreeResponse, tasks: AgentTask[], headSha: string, workingSha: string,
    tags: string, now: string, compact = false, { includeMerged = true }: { includeMerged?: boolean } = {}) {
    const { repoPath: repo, baseBranch } = tree;
    const depth = `-${compact ? 500 : milestoneLimit}`;
    const commits = (...args: string[]) => chronicleCommits(repo, depth, ...args);
    const trunkSha = tree.branches.find(branch => branch.isBase)!.sha;
    const [graph, trunk] = await Promise.all([loadCommitGraph(repo), chronicleCommitsWithFiles(repo, depth, trunkSha)]);
    trunk.reverse();
    const hasAncestor = (ancestor: string, tip: string) =>
        graph?.has(ancestor) && graph.has(tip) ? graph.isAncestor(ancestor, tip) : contains(repo, ancestor, tip);
    const findMergeBase = (left: string, right: string) => mergeBase(repo, left, right, graph);
    const trunkBySha = new Map(trunk.map(commit => [commit.sha, commit]));
    const tagsBySha = new Map<string, string[]>();
    for (const row of tags.split('\n').filter(Boolean)) {
        const [name, objectSha, peeledSha] = row.split('\0');
        const sha = peeledSha || objectSha;
        tagsBySha.set(sha, [...tagsBySha.get(sha) ?? [], name]);
    }
    const local = tree.branches.filter(branch => !branch.isBase && !branch.isWorkingTree);
    const taskByBranch = new Map([...tasks].reverse().map(task => [task.taskBranch, task]));
    const branchByRef = new Map(local.map(branch => [branch.ref, branch]));

    // 在一级父链上二分定位第一次包含该分支的真实提交。
    async function integration(tip: string, history: ChronicleCommit[]) {
        let low = 0, high = history.length - 1;
        while (low < high) {
            const mid = Math.floor((low + high) / 2);
            if (await hasAncestor(tip, history[mid].sha)) high = mid;
            else low = mid + 1;
        }
        const commit = history[low];
        if (low > 0 || !commit.parents[0] || !await hasAncestor(tip, commit.parents[0])) return commit;
        // 合入点早于展示窗口。
    }

    const otherHistories = new Map<string, Promise<ChronicleCommit[]>>();
    async function localMerge(tip: string) {
        const containing = graph?.has(tip) && local.every(branch => graph.has(branch.sha))
            ? local.filter(branch => branch.sha !== tip && graph.isAncestor(tip, branch.sha))
            : (await git(repo, 'for-each-ref', `--contains=${tip}`,
                '--format=%(refname:lstrip=2)%00%(objectname)', 'refs/heads')).split('\n').flatMap(row => {
                    const [ref, sha] = row.split('\0');
                    const branch = branchByRef.get(ref);
                    return branch && branch.sha === sha && sha !== tip ? [branch] : [];
                });
        const merges = [];
        for (const branch of containing) {
            const history = otherHistories.get(branch.sha) ?? commits('--first-parent', branch.sha).then(list => list.reverse());
            otherHistories.set(branch.sha, history);
            const commit = await integration(tip, await history);
            // 任务或功能分支也可能是该分支的线性祖先。只有明确的合并提交能确定去向。
            if (commit && commit.sha !== tip && commit.parents.length > 1) merges.push({ ref: branch.ref, commit });
        }
        return merges.sort((a, b) => Date.parse(a.commit.date) - Date.parse(b.commit.date) || a.ref.localeCompare(b.ref))[0];
    }

    const branches = await mapLimit(local, 6, async branch => {
        const task = taskByBranch.get(branch.ref);
        const onTrunk = branch.ahead === 0;
        const nestedMerge = !onTrunk ? await localMerge(branch.sha) : undefined;
        const merge = onTrunk ? trunkBySha.get(branch.sha) ?? await integration(branch.sha, trunk) : nestedMerge?.commit;
        const acceptedSha = await acceptedCommit(repo, task);
        const mergedIntoRef = onTrunk ? baseBranch : nestedMerge?.ref ?? (task?.status === 'accepted' ? task.sourceRef : undefined);
        const parentRef = task?.sourceRef ?? (onTrunk ? baseBranch : nestedMerge?.ref ?? branch.parentBranch ?? baseBranch);
        // 已合并时，现时 merge-base 经常是分支自身。应回溯到合入前的主干。
        let fork = branch.mergeBaseSha ?? '';
        if (merge?.parents[0]) fork = await findMergeBase(merge.parents[0], branch.sha);
        const taskSource = task?.sourceSha ? await resolveCommit(repo, task.sourceSha) : undefined;
        if (taskSource && await hasAncestor(taskSource, branch.sha)) fork = taskSource;
        const inMemory = graph?.has(fork) && graph.has(branch.sha) ? graph : null;
        const trunkBases = !onTrunk && inMemory?.has(trunkSha) ? inMemory.mergeBases(trunkSha, branch.sha) : [];
        // 树的文件清单以主干合并基点为起点，即使后来调整了分支的父节点。
        const useTreeFiles = !fork || (trunkBases.length === 1 && trunkBases[0] === fork);
        const count = inMemory?.countExclusive(fork, branch.sha);
        const [files, history] = await Promise.all([
            useTreeFiles ? branch.changedFiles.map(file => file.path) : chronicleChangedPaths(repo, branch.sha, fork),
            count === 0 ? [] : count === 1 ? [{ sha: branch.sha, subject: branch.subject }]
                : commits(fork ? `${fork}..${branch.sha}` : branch.sha)
        ]);
        const node = nodeFromGit({
            id: 'branch:' + branch.ref, ref: branch.ref, title: task?.title || branch.ref, parentRef,
            status: task?.status === 'accepted' ? 'accepted' : mergedIntoRef ? 'merged' : 'active',
            mergedIntoRef
        }, { sha: branch.sha, subject: history.length ? branch.subject : '', date: branch.date, parents: [] }, fork || branch.sha, files, history,
        fork && fork !== branch.sha ? { baseRef: fork, targetRef: branch.ref } : undefined);
        return { node, fork: compact || fork !== branch.sha ? fork : undefined, mergeSha: merge?.sha ?? acceptedSha, task };
    });

    const existingTaskIds = new Set(branches.map(branch => branch.task?.id));
    const historicalTasks = await mapLimit(tasks.filter(task => !existingTaskIds.has(task.id)), 6, async task => {
        const sourceTip = task.sourceRef === baseBranch ? trunkSha : branchByRef.get(task.sourceRef)?.sha;
        const [source, delivery, acceptedSha] = await Promise.all([
            task.sourceSha ? resolveCommit(repo, task.sourceSha) : sourceTip,
            task.taskBranchSha ? resolveCommit(repo, task.taskBranchSha) : undefined,
            acceptedCommit(repo, task)
        ]);
        const sha = delivery ?? acceptedSha ?? source ?? '';
        const base = source && await hasAncestor(source, sha) ? source : sha;
        const hasDelivery = !!(delivery || acceptedSha);
        const [files, history] = hasDelivery
            ? await Promise.all([chronicleChangedPaths(repo, sha, base), commits(`${base}..${sha}`)])
            : [task.changedFiles?.map(file => file.path) ?? [], []];
        const status = task.status === 'accepted' ? 'accepted' :
            !sha || ['rejected', 'cancelled', 'failed', 'interrupted'].includes(task.status) ? 'archived' : 'active';
        const node = nodeFromGit({
            id: 'task:' + task.id, ref: task.taskBranch, title: task.title, parentRef: task.sourceRef, status,
            ...(status === 'accepted' ? { mergedIntoRef: task.sourceRef } : {})
        }, { sha, subject: task.title, date: task.updatedAt, parents: [] }, base, files, history);
        return { node, fork: source, mergeSha: acceptedSha, task };
    });
    const graphBranches = [...branches, ...historicalTasks];

    if (includeMerged) {
        const coveredShas = new Set(graphBranches.map(({ node }) => node.sha));
        const coveredMerges = new Set(graphBranches.map(({ mergeSha }) => mergeSha));
        const occupiedRefs = new Set([baseBranch, ...graphBranches.map(({ node }) => node.ref)]);
        const candidates = trunk.filter(commit => commit.parents.length >= 2).slice(-mergedLimit).reverse().flatMap(merge => {
            if (coveredShas.has(merge.sha) || (merge.parents.length === 2 && coveredMerges.has(merge.sha))) return [];
            return merge.parents.slice(1).flatMap((tip, index) =>
                trunkBySha.has(tip) || coveredShas.has(tip) ? [] : [{ merge, tip, index }]);
        });
        const restored = await mapLimit(candidates, 6, async ({ merge, tip, index }) => {
            const p1 = merge.parents[0];
            const history = await commits('--topo-order', `${p1}..${tip}`);
            if (!history.length) return;
            const fork = await findMergeBase(p1, tip);
            const files = fork ? await chronicleChangedPaths(repo, tip, fork) : await chronicleChangedPaths(repo, merge.sha, p1);
            const [tipCommit] = history;
            const head = { ...tipCommit, date: tipCommit.date || merge.date, subject: merge.subject || tipCommit.subject };
            const label = merge.parents.length === 2 ? mergedBranchLabel(merge.subject) : undefined;
            const id = 'merged:' + merge.sha + (index ? `:${index + 1}` : '');
            const node = nodeFromGit({
                id, ref: label?.ref ?? syntheticMergedRef(tip, occupiedRefs), title: label?.title ?? head.subject,
                status: 'merged', parentRef: baseBranch, mergedIntoRef: baseBranch
            }, head, fork, files, history, { baseRef: fork || p1, targetRef: tip });
            if (label && tipCommit.subject) node.summary = tipCommit.subject;
            return { node, fork: fork || undefined, mergeSha: merge.sha, task: undefined };
        });
        for (const branch of restored) if (branch) graphBranches.push(branch);
    }

    const working = tree.branches.find(branch => branch.isWorkingTree)!;
    if (working.dirtyFilesCount) {
        const parentRef = tree.currentBranch || 'HEAD';
        graphBranches.push({ node: nodeFromGit({
            id: 'working', ref: '__working__', title: '当前工作区', parentRef, status: 'working'
        }, { sha: workingSha, subject: '当前工作区存在未提交的改动', date: now, parents: [] }, headSha,
        working.changedFiles.map(file => file.path), []), fork: headSha, mergeSha: undefined, task: undefined });
    }

    const links: ChronicleEdge[] = [];
    function link(kind: ChronicleEdge['kind'], from: string, to: string) {
        if (from !== to) links.push({ id: `${kind}:${from}->${to}`, fromId: from, toId: to, kind });
    }
    const byRef = new Map(branches.map(branch => [branch.node.ref, branch.node]));
    const anchors = new Map<string, Promise<ChronicleNode>>();
    const milestones = new Set([trunk[0]?.sha, trunkSha, ...tagsBySha.keys()]);
    async function anchor(sha: string, ref: string) {
        if (trunkBySha.has(sha)) {
            milestones.add(sha);
            return idForTrunk(sha);
        }
        const branch = byRef.get(ref);
        if (branch && (compact || branch.sha === sha)) return branch.id;
        const id = 'commit:' + sha;
        if (!anchors.has(id)) {
            anchors.set(id, (async () => {
                const [commit] = await commits('-1', sha);
                return nodeFromGit({
                    id, ref, title: commit.subject || `提交 ${sha.slice(0, 7)}`, parentRef: ref, status: 'archived'
                }, commit, commit.parents[0] ?? sha, await chronicleChangedPaths(repo, sha, commit.parents[0]), [commit]);
            })());
        }
        await anchors.get(id);
        return id;
    }
    const taskByNode = new Map<string, AgentTask>();
    for (const { node, fork, mergeSha, task } of graphBranches) {
        if (fork) link('fork', await anchor(fork, node.parentRef), node.id);
        if (mergeSha && node.mergedIntoRef) link('merge', node.id, await anchor(mergeSha, node.mergedIntoRef));
        if (task) taskByNode.set(node.id, task);
    }
    let previous = -1;
    const retained = trunk.flatMap((commit, index) => {
        if (compact && !milestones.has(commit.sha)) return [];
        const item = { commit, from: previous + 1, to: index };
        previous = index;
        return [item];
    });
    const trunkNodes = await mapLimit(retained, 6, async ({ commit, from, to }) => {
        const parent = trunk[from].parents[0];
        const tagNames = tagsBySha.get(commit.sha);
        const title = commit.subject || baseBranch;
        const node = nodeFromGit({
            id: idForTrunk(commit.sha), ref: baseBranch, title, parentRef: baseBranch, status: 'trunk'
        }, commit, parent ?? commit.sha, from === to ? commit.files : await chronicleChangedPaths(repo, commit.sha, parent), [commit]);
        if (tagNames?.length) node.branchMeta = { isMilestone: true, tagNames, commitCount: 1 };
        if (compact) {
            const included = trunk.slice(from, to + 1).reverse();
            node.branchMeta = { isMilestone: true, tagNames: tagNames ?? [], commitCount: included.length, absorbedTrunkCommits: to - from };
            node.evidence.commitShas = included.map(item => item.sha);
            node.evidence.commitMessages = included.map(item => item.subject);
        }
        return node;
    });
    const branchEdges = links.splice(0);
    trunkNodes.slice(1).forEach((node, i) => link('trunk', trunkNodes[i].id, node.id));
    const nonTrunk = [...await Promise.all(anchors.values()), ...graphBranches.map(branch => branch.node)];
    if (compact) for (const node of nonTrunk) node.branchMeta = { commitCount: node.evidence.commitShas.length };
    const nodes = [...trunkNodes, ...nonTrunk];
    const edges = [...links, ...branchEdges];
    return { nodes, edges, taskByNode };
}
