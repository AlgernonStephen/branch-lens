import type { BranchNode } from '../../../types';

export interface TreeIndex {
  indexMap: Map<string, number>;
  branchByRef: Map<string, BranchNode>;
  childrenMap: Map<string, BranchNode[]>;
  workingNode: BranchNode | null;
  baseNode: BranchNode | null;
}

export function buildIndexMap(branches: BranchNode[]): Map<string, number> {
  const map = new Map<string, number>();
  branches.forEach((b, i) => map.set(b.ref, i + 1));
  return map;
}

export function buildBranchByRef(branches: BranchNode[]): Map<string, BranchNode> {
  const map = new Map<string, BranchNode>();
  branches.forEach((b) => map.set(b.ref, b));
  return map;
}

export function buildChildrenMap(
  branches: BranchNode[],
  baseBranch: string,
): Map<string, BranchNode[]> {
  const map = new Map<string, BranchNode[]>();
  for (const b of branches) {
    if (b.isWorkingTree || b.isBase) continue;
    const parent = b.parentBranch || baseBranch;
    const list = map.get(parent) || [];
    list.push(b);
    map.set(parent, list);
  }
  return map;
}

export function buildTreeIndex(branches: BranchNode[], baseBranch: string): TreeIndex {
  return {
    indexMap: buildIndexMap(branches),
    branchByRef: buildBranchByRef(branches),
    childrenMap: buildChildrenMap(branches, baseBranch),
    workingNode: branches.find((b) => b.isWorkingTree) ?? null,
    baseNode: branches.find((b) => b.isBase) ?? null,
  };
}
