import type { BranchNode, CommitBrief } from '../../../types';
import { buildChildrenMap, type TreeIndex } from './treeIndex';

export interface TrunkSegment {
  id: string;
  commitSha: string | null;
  shortSha: string;
  subject: string;
  isHead: boolean;
  pairs: Array<{ left: BranchNode | null; right: BranchNode | null }>;
}

function branchPriorityTier(branch: BranchNode): number {
  if (branch.isCurrent) return 0;
  if (branch.ahead > 0) return 1;
  return 2;
}

/**
 * 同层分支排序：当前检出分支 > 最近活跃未合并分支（新到旧） > 已合并较旧分支。
 */
export function compareSiblingBranches(a: BranchNode, b: BranchNode): number {
  const tierDiff = branchPriorityTier(a) - branchPriorityTier(b);
  if (tierDiff !== 0) return tierDiff;
  if (branchPriorityTier(a) === 1) {
    return b.date.localeCompare(a.date) || a.ref.localeCompare(b.ref);
  }
  return a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref);
}

export function matchesWorkingNode(workingNode: BranchNode | null, keyword: string): boolean {
  const kw = keyword.trim().toLowerCase();
  if (!workingNode) return false;
  if (!kw) return true;
  return (
    workingNode.label.toLowerCase().includes(kw) ||
    workingNode.subject.toLowerCase().includes(kw) ||
    workingNode.ref.toLowerCase().includes(kw)
  );
}

export function buildTrunkSegments(
  branches: BranchNode[],
  trunkCommits: CommitBrief[] | undefined,
  baseBranch: string,
  keyword = '',
  precomputed?: Pick<TreeIndex, 'childrenMap' | 'baseNode'>,
): TrunkSegment[] {
  const kw = keyword.trim().toLowerCase();
  const childrenMap = precomputed?.childrenMap ?? buildChildrenMap(branches, baseBranch);
  const baseNode = precomputed !== undefined ? precomputed.baseNode : (branches.find((b) => b.isBase) ?? null);

  const directChildren = (childrenMap.get(baseBranch) || []).filter((b) => {
    if (!kw) return true;
    const matchSelf =
      b.label.toLowerCase().includes(kw) ||
      b.subject.toLowerCase().includes(kw) ||
      b.ref.toLowerCase().includes(kw);
    const matchDescendant = (childrenMap.get(b.ref) || []).some(
      (c) =>
        c.label.toLowerCase().includes(kw) ||
        c.subject.toLowerCase().includes(kw) ||
        c.ref.toLowerCase().includes(kw),
    );
    return matchSelf || matchDescendant;
  });

  const orderedTrunk =
    trunkCommits && trunkCommits.length > 0
      ? [...trunkCommits].reverse()
      : baseNode
        ? [
            {
              sha: baseNode.sha,
              shortSha: baseNode.shortSha,
              subject: baseNode.subject,
              author: baseNode.author,
              date: baseNode.date,
              relativeDate: baseNode.relativeDate,
            },
          ]
        : [];

  const trunkOrderMap = new Map<string, number>();
  const trunkInfoMap = new Map<string, CommitBrief>();
  orderedTrunk.forEach((c, idx) => {
    trunkOrderMap.set(c.sha, idx);
    trunkInfoMap.set(c.sha, c);
  });

  const groups = new Map<string, BranchNode[]>();
  for (const child of directChildren) {
    const key = child.mergeBaseSha || baseNode?.sha || 'root';
    const arr = groups.get(key) || [];
    arr.push(child);
    groups.set(key, arr);
  }

  const headSha = baseNode?.sha || orderedTrunk[orderedTrunk.length - 1]?.sha || null;
  const baseMatchesKw =
    !kw ||
    baseBranch.toLowerCase().includes(kw) ||
    (baseNode?.subject || '').toLowerCase().includes(kw) ||
    (baseNode?.shortSha || '').toLowerCase().includes(kw);

  // 搜索关键词时，仅在主干自身匹配或有子分支命中时才保留主干节点，避免空搜索留下孤立竖线
  if (headSha && !groups.has(headSha) && baseMatchesKw) {
    groups.set(headSha, []);
  }
  if (kw) {
    for (const c of orderedTrunk) {
      const hit =
        c.subject.toLowerCase().includes(kw) || c.shortSha.toLowerCase().includes(kw);
      if (hit && !groups.has(c.sha)) {
        groups.set(c.sha, []);
      }
    }
  }

  const sortedKeys = [...groups.keys()].sort((a, b) => {
    const ia = trunkOrderMap.get(a);
    const ib = trunkOrderMap.get(b);
    if (ia !== undefined && ib !== undefined) return ia - ib;
    if (ia !== undefined) return 1;
    if (ib !== undefined) return -1;
    const da = groups.get(a)?.[0]?.date || '';
    const db = groups.get(b)?.[0]?.date || '';
    return da.localeCompare(db);
  });

  const out: TrunkSegment[] = [];
  let singleToggleSide: 'left' | 'right' = 'left';

  for (const sha of sortedKeys) {
    const list = [...(groups.get(sha) || [])].sort(compareSiblingBranches);
    const info = trunkInfoMap.get(sha);
    const isHead = !!headSha && sha === headSha;
    const pairs: Array<{ left: BranchNode | null; right: BranchNode | null }> = [];

    for (let i = 0; i < list.length; i += 2) {
      const first = list[i] ?? null;
      const second = list[i + 1] ?? null;
      if (first && second) {
        pairs.push({ left: first, right: second });
      } else if (first) {
        if (singleToggleSide === 'left') {
          pairs.push({ left: first, right: null });
          singleToggleSide = 'right';
        } else {
          pairs.push({ left: null, right: first });
          singleToggleSide = 'left';
        }
      }
    }

    out.push({
      id: sha,
      commitSha: sha === 'root' ? null : sha,
      shortSha: info?.shortSha || (sha === 'root' ? baseBranch : sha.slice(0, 7)),
      subject: info?.subject || (isHead ? baseNode?.subject || '主干最新' : '主干分叉点'),
      isHead,
      pairs,
    });
  }

  return out;
}
