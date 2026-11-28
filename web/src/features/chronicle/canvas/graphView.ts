/**
 * Adapted from liangmianya/dsh-synapse v0.5.11 (commit 1c740dd, app.js)
 * under the MIT License. See THIRD_PARTY_NOTICES.md at the repository root.
 *
 * Pure graph view transformations for ChronicleNode topologies:
 * - O(V+E) precomputed adjacency & lineage highlighting
 * - Subtree focus scope along fork edges
 * - Nested cycle-safe branch subtree collapsing with +N descendant counts
 * - Trunk milestone folding (collapsing consecutive plain trunk commits between
 *   fork/merge anchors and tagged releases)
 * - Dashed spanning edges across filtered/hidden intermediate nodes
 */

import type { ChronicleEdge, ChronicleNode } from '../../../types';

export interface GraphAdjacency {
  nodeById: Map<string, ChronicleNode>;
  outgoingById: Map<string, ChronicleEdge[]>;
  incomingById: Map<string, ChronicleEdge[]>;
  forkChildrenById: Map<string, string[]>;
  forkParentsById: Map<string, string[]>;
}

export interface BranchCollapseView {
  visibleNodes: ChronicleNode[];
  hiddenIds: Set<string>;
  childCounts: Map<string, number>;
  descendantCounts: Map<string, number>;
}

export interface CollapsedTrunkSegment {
  id: string;
  phaseId: string;
  fromNodeId: string | null;
  toNodeId: string | null;
  nodes: ChronicleNode[];
  count: number;
}

export interface TrunkCollapseEdge extends ChronicleEdge {
  collapsedSegmentId?: string;
  collapsedCount?: number;
}

export interface TrunkCollapseResult {
  nodes: ChronicleNode[];
  edges: TrunkCollapseEdge[];
  segments: CollapsedTrunkSegment[];
  hiddenTrunkIds: Set<string>;
  keptTrunkIds: Set<string>;
}

export interface SpanningEdge extends ChronicleEdge {
  spanning: boolean;
  skippedCount?: number;
  collapsedSegmentId?: string;
  collapsedCount?: number;
}

export function buildGraphAdjacency(
  nodes: ReadonlyArray<ChronicleNode>,
  edges: ReadonlyArray<ChronicleEdge>,
): GraphAdjacency {
  const nodeById = new Map<string, ChronicleNode>();
  for (const node of nodes) {
    nodeById.set(node.id, node);
  }

  const outgoingById = new Map<string, ChronicleEdge[]>();
  const incomingById = new Map<string, ChronicleEdge[]>();
  const forkChildrenById = new Map<string, string[]>();
  const forkParentsById = new Map<string, string[]>();

  for (const edge of edges) {
    if (!nodeById.has(edge.fromId) || !nodeById.has(edge.toId)) continue;

    let out = outgoingById.get(edge.fromId);
    if (!out) {
      out = [];
      outgoingById.set(edge.fromId, out);
    }
    out.push(edge);

    let inc = incomingById.get(edge.toId);
    if (!inc) {
      inc = [];
      incomingById.set(edge.toId, inc);
    }
    inc.push(edge);

    if (edge.kind === 'fork') {
      let children = forkChildrenById.get(edge.fromId);
      if (!children) {
        children = [];
        forkChildrenById.set(edge.fromId, children);
      }
      if (!children.includes(edge.toId)) children.push(edge.toId);

      let parents = forkParentsById.get(edge.toId);
      if (!parents) {
        parents = [];
        forkParentsById.set(edge.toId, parents);
      }
      if (!parents.includes(edge.fromId)) parents.push(edge.fromId);
    }
  }

  return {
    nodeById,
    outgoingById,
    incomingById,
    forkChildrenById,
    forkParentsById,
  };
}

/**
 * O(V + E) lineage computation:
 * - Selecting a trunk node highlights ONLY that node and the fork subtree
 *   branching out from it (never lighting up the entire trunk chain).
 * - Selecting a non-trunk branch/task node highlights its upstream fork anchor
 *   and downstream fork/merge destinations without traversing across the trunk.
 */
export function computeLineage(
  selectedNodeId: string | null,
  adjacency: GraphAdjacency,
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  if (!selectedNodeId) return { nodeIds, edgeIds };

  const selected = adjacency.nodeById.get(selectedNodeId);
  if (!selected) return { nodeIds, edgeIds };

  nodeIds.add(selectedNodeId);

  if (selected.status === 'trunk') {
    const queue = [selectedNodeId];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const edge of adjacency.outgoingById.get(cur) ?? []) {
        if (edge.kind !== 'fork') continue;
        edgeIds.add(edge.id);
        if (!nodeIds.has(edge.toId)) {
          nodeIds.add(edge.toId);
          queue.push(edge.toId);
        }
      }
    }
    return { nodeIds, edgeIds };
  }

  // Non-trunk node: trace upstream & downstream along non-trunk edges, stopping at trunk anchors.
  const upQueue = [selectedNodeId];
  const upVisited = new Set([selectedNodeId]);
  while (upQueue.length > 0) {
    const cur = upQueue.shift()!;
    for (const edge of adjacency.incomingById.get(cur) ?? []) {
      if (edge.kind === 'trunk') continue;
      edgeIds.add(edge.id);
      nodeIds.add(edge.fromId);
      const fromNode = adjacency.nodeById.get(edge.fromId);
      if (fromNode && fromNode.status !== 'trunk' && !upVisited.has(edge.fromId)) {
        upVisited.add(edge.fromId);
        upQueue.push(edge.fromId);
      }
    }
  }

  const downQueue = [selectedNodeId];
  const downVisited = new Set([selectedNodeId]);
  while (downQueue.length > 0) {
    const cur = downQueue.shift()!;
    for (const edge of adjacency.outgoingById.get(cur) ?? []) {
      if (edge.kind === 'trunk') continue;
      edgeIds.add(edge.id);
      nodeIds.add(edge.toId);
      const toNode = adjacency.nodeById.get(edge.toId);
      if (toNode && toNode.status !== 'trunk' && !downVisited.has(edge.toId)) {
        downVisited.add(edge.toId);
        downQueue.push(edge.toId);
      }
    }
  }

  return { nodeIds, edgeIds };
}

/**
 * Returns the set of node IDs in the focused scope rooted at `rootNodeId`,
 * following fork edges iteratively (safe against deep chains and cycles).
 * Returns `null` when `rootNodeId` is null/undefined.
 */
export function computeFocusScope(
  nodes: ReadonlyArray<ChronicleNode>,
  edges: ReadonlyArray<ChronicleEdge>,
  rootNodeId: string | null | undefined,
): Set<string> | null {
  if (rootNodeId === null || rootNodeId === undefined) return null;
  const adjacency = buildGraphAdjacency(nodes, edges);
  const scope = new Set<string>();
  if (!adjacency.nodeById.has(rootNodeId)) return scope;

  const stack = [rootNodeId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (scope.has(id)) continue;
    scope.add(id);
    for (const childId of adjacency.forkChildrenById.get(id) ?? []) {
      if (!scope.has(childId)) stack.push(childId);
    }
  }
  return scope;
}

/**
 * Computes visible nodes, direct fork child counts, and total unique descendant
 * counts for fork subtrees while honoring nested folds and guarding cycles.
 */
export function computeBranchCollapseView(
  nodes: ReadonlyArray<ChronicleNode>,
  edges: ReadonlyArray<ChronicleEdge>,
  collapsedNodeIds: ReadonlySet<string>,
): BranchCollapseView {
  const adjacency = buildGraphAdjacency(nodes, edges);
  const childrenByParent = adjacency.forkChildrenById;

  const hiddenIds = new Set<string>();
  const cyclicCollapsedIds = new Set<string>();

  for (const rootId of collapsedNodeIds) {
    if (!adjacency.nodeById.has(rootId)) continue;
    const visited = new Set<string>([rootId]);
    const pending = [rootId];
    while (pending.length > 0) {
      const current = pending.pop()!;
      for (const childId of childrenByParent.get(current) ?? []) {
        if (childId === rootId) cyclicCollapsedIds.add(rootId);
        if (visited.has(childId)) continue;
        visited.add(childId);
        hiddenIds.add(childId);
        pending.push(childId);
      }
    }
  }

  for (const rootId of cyclicCollapsedIds) {
    hiddenIds.delete(rootId);
  }

  // O(V + E) post-order descendant counting with cycle resolution.
  const descendantCounts = new Map<string, number>();
  const inStack = new Set<string>();

  for (const node of nodes) {
    if (descendantCounts.has(node.id)) continue;
    const stack: Array<{ id: string; children: string[]; index: number }> = [
      { id: node.id, children: childrenByParent.get(node.id) ?? [], index: 0 },
    ];
    const path = [node.id];
    let cycleEntry: string | null = null;
    let cycleMembers: Set<string> | null = null;
    let cycleOffCycleTotal = 0;
    inStack.add(node.id);

    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top.index < top.children.length) {
        const childId = top.children[top.index++];
        if (descendantCounts.has(childId)) continue;
        if (inStack.has(childId)) {
          cycleEntry = childId;
          cycleMembers = new Set(path.slice(path.indexOf(childId)));
          cycleOffCycleTotal = 0;
          continue;
        }
        inStack.add(childId);
        path.push(childId);
        stack.push({
          id: childId,
          children: childrenByParent.get(childId) ?? [],
          index: 0,
        });
      } else {
        stack.pop();
        path.pop();
        inStack.delete(top.id);
        let count = 0;
        for (const childId of top.children) {
          if (cycleMembers !== null && cycleMembers.has(childId)) continue;
          count += 1 + (descendantCounts.get(childId) ?? 0);
        }
        if (cycleMembers !== null && cycleMembers.has(top.id)) {
          cycleOffCycleTotal += count;
        }
        if (cycleMembers !== null && top.id === cycleEntry) {
          const base = cycleMembers.size - 1;
          for (const id of cycleMembers) {
            descendantCounts.set(id, base + cycleOffCycleTotal);
          }
          cycleEntry = null;
          cycleMembers = null;
        } else {
          descendantCounts.set(top.id, count);
        }
      }
    }
  }

  const childCounts = new Map<string, number>();
  for (const node of nodes) {
    childCounts.set(node.id, childrenByParent.get(node.id)?.length ?? 0);
  }

  return {
    visibleNodes: nodes.filter((n) => !hiddenIds.has(n.id)),
    hiddenIds,
    childCounts,
    descendantCounts,
  };
}

/**
 * Returns a new collapsed set with all fork ancestors of `targetNodeId`
 * expanded so `targetNodeId` becomes visible.
 */
export function revealNodeAncestors(
  nodes: ReadonlyArray<ChronicleNode>,
  edges: ReadonlyArray<ChronicleEdge>,
  targetNodeId: string,
  collapsedNodeIds: ReadonlySet<string>,
): Set<string> {
  const adjacency = buildGraphAdjacency(nodes, edges);
  const next = new Set(collapsedNodeIds);
  const visited = new Set<string>([targetNodeId]);
  const stack = [...(adjacency.forkParentsById.get(targetNodeId) ?? [])];
  while (stack.length > 0) {
    const parentId = stack.pop()!;
    if (visited.has(parentId)) continue;
    visited.add(parentId);
    next.delete(parentId);
    for (const gp of adjacency.forkParentsById.get(parentId) ?? []) {
      if (!visited.has(gp)) stack.push(gp);
    }
  }
  return next;
}

const TAG_SUFFIX_RE =
  /[（(]\s*(?:v\d[\w.-]*|release[-/][\w.-]+|tag[:：]\s*\S+)(?:[、,，]\s*[\w./-]+)*\s*[）)]\s*$/i;

export function hasTrunkTag(node: ChronicleNode): boolean {
  if (node.status !== 'trunk') return false;
  const subject = node.evidence?.commitMessages?.[0]?.trim();
  if (subject && node.title.startsWith(subject)) {
    const tail = node.title.slice(subject.length).trim();
    if (/^（.+）$/.test(tail)) return true;
  }
  return TAG_SUFFIX_RE.test(node.title);
}

/**
 * Collapses consecutive plain trunk commits (no fork/merge anchor and no Git
 * tag) into expandable milestone segments, keeping only milestone trunk nodes
 * (anchors + tagged commits) in the column grid.
 */
export function collapseTrunkMilestones(
  nodes: ReadonlyArray<ChronicleNode>,
  edges: ReadonlyArray<ChronicleEdge>,
  options: {
    enabled: boolean;
    expandedSegmentIds?: ReadonlySet<string>;
  },
): TrunkCollapseResult {
  const trunkNodes = nodes.filter((n) => n.status === 'trunk');
  if (!options.enabled || trunkNodes.length <= 2) {
    return {
      nodes: [...nodes],
      edges: edges.map((e) => ({ ...e })),
      segments: [],
      hiddenTrunkIds: new Set(),
      keptTrunkIds: new Set(trunkNodes.map((n) => n.id)),
    };
  }

  const expandedSegments = options.expandedSegmentIds ?? new Set<string>();
  const trunkIdSet = new Set(trunkNodes.map((n) => n.id));
  const trunkById = new Map(trunkNodes.map((n) => [n.id, n]));

  // Order trunk nodes along the trunk edge chain when available.
  const trunkNext = new Map<string, string>();
  const trunkPrev = new Map<string, string>();
  const anchorIds = new Set<string>();

  for (const edge of edges) {
    if (edge.kind === 'trunk' && trunkIdSet.has(edge.fromId) && trunkIdSet.has(edge.toId)) {
      if (!trunkNext.has(edge.fromId) && !trunkPrev.has(edge.toId)) {
        trunkNext.set(edge.fromId, edge.toId);
        trunkPrev.set(edge.toId, edge.fromId);
      }
    } else if (edge.kind === 'fork' || edge.kind === 'merge') {
      if (trunkIdSet.has(edge.fromId)) anchorIds.add(edge.fromId);
      if (trunkIdSet.has(edge.toId)) anchorIds.add(edge.toId);
    }
  }

  const orderedTrunk: ChronicleNode[] = [];
  const visitedTrunk = new Set<string>();
  const roots = trunkNodes.filter((n) => !trunkPrev.has(n.id));
  for (const root of roots) {
    let cur: string | undefined = root.id;
    while (cur && !visitedTrunk.has(cur)) {
      visitedTrunk.add(cur);
      const node = trunkById.get(cur);
      if (node) orderedTrunk.push(node);
      cur = trunkNext.get(cur);
    }
  }
  for (const node of trunkNodes) {
    if (!visitedTrunk.has(node.id)) orderedTrunk.push(node);
  }

  const isMilestone = (node: ChronicleNode): boolean =>
    anchorIds.has(node.id) || hasTrunkTag(node);

  // If the repo has zero anchors and zero tags on trunk, keep the first and last
  // trunk commits so the timeline always shows start & tip with a middle segment.
  const hasAnyMilestone = orderedTrunk.some(isMilestone);
  const keepSet = new Set<string>();
  for (let i = 0; i < orderedTrunk.length; i += 1) {
    const node = orderedTrunk[i];
    if (
      isMilestone(node) ||
      (!hasAnyMilestone && (i === 0 || i === orderedTrunk.length - 1))
    ) {
      keepSet.add(node.id);
    }
  }

  const segments: CollapsedTrunkSegment[] = [];
  const hiddenTrunkIds = new Set<string>();
  const bridgedEdges: TrunkCollapseEdge[] = [];

  let i = 0;
  let lastKeptId: string | null = null;
  while (i < orderedTrunk.length) {
    const cur = orderedTrunk[i];
    if (keepSet.has(cur.id)) {
      lastKeptId = cur.id;
      i += 1;
      continue;
    }

    // Collect maximal consecutive collapsible run between milestone trunk nodes.
    const runStart = i;
    const runPhase = cur.phaseId;
    while (i < orderedTrunk.length && !keepSet.has(orderedTrunk[i].id)) {
      i += 1;
    }
    const runNodes = orderedTrunk.slice(runStart, i);
    const nextKeptId =
      i < orderedTrunk.length && keepSet.has(orderedTrunk[i].id)
        ? orderedTrunk[i].id
        : null;
    const segId = `trunk-seg:${runNodes[0].id}..${runNodes[runNodes.length - 1].id}`;

    if (expandedSegments.has(segId)) {
      for (const n of runNodes) keepSet.add(n.id);
      lastKeptId = runNodes[runNodes.length - 1].id;
      continue;
    }

    segments.push({
      id: segId,
      phaseId: runPhase,
      fromNodeId: lastKeptId,
      toNodeId: nextKeptId,
      nodes: runNodes,
      count: runNodes.length,
    });
    for (const n of runNodes) hiddenTrunkIds.add(n.id);

    if (lastKeptId && nextKeptId) {
      bridgedEdges.push({
        id: `trunk-collapsed:${lastKeptId}->${nextKeptId}`,
        fromId: lastKeptId,
        toId: nextKeptId,
        kind: 'trunk',
        collapsedSegmentId: segId,
        collapsedCount: runNodes.length,
      });
    }
  }

  // Keep all non-hidden nodes, and preserve edges whose endpoints are not hidden,
  // plus synthetic bridged trunk edges across collapsed segments.
  const keptNodes = nodes.filter((n) => !hiddenTrunkIds.has(n.id));
  const keptEdges: TrunkCollapseEdge[] = edges
    .filter((e) => !hiddenTrunkIds.has(e.fromId) && !hiddenTrunkIds.has(e.toId))
    .map((e) => ({ ...e }));

  const existingPairKeys = new Set(keptEdges.map((e) => `${e.fromId}->${e.toId}`));
  for (const bridged of bridgedEdges) {
    const key = `${bridged.fromId}->${bridged.toId}`;
    if (!existingPairKeys.has(key)) {
      keptEdges.push(bridged);
      existingPairKeys.add(key);
    }
  }

  return {
    nodes: keptNodes,
    edges: keptEdges,
    segments,
    hiddenTrunkIds,
    keptTrunkIds: keepSet,
  };
}

/**
 * Preserves edges between visible nodes and synthesizes dashed spanning edges
 * across filtered/hidden intermediate nodes so lineage continuity is never lost.
 */
export function buildSpanningEdges(
  allEdges: ReadonlyArray<TrunkCollapseEdge>,
  visibleNodeIds: ReadonlySet<string>,
): SpanningEdge[] {
  const result: SpanningEdge[] = [];
  const directPairs = new Set<string>();
  const outgoing = new Map<string, TrunkCollapseEdge[]>();

  for (const edge of allEdges) {
    let list = outgoing.get(edge.fromId);
    if (!list) {
      list = [];
      outgoing.set(edge.fromId, list);
    }
    list.push(edge);

    if (visibleNodeIds.has(edge.fromId) && visibleNodeIds.has(edge.toId)) {
      directPairs.add(`${edge.fromId}->${edge.toId}`);
      result.push({ ...edge, spanning: false });
    }
  }

  const spannedPairs = new Set<string>(directPairs);

  for (const startId of visibleNodeIds) {
    const firstHop = outgoing.get(startId);
    if (!firstHop) continue;

    // BFS across hidden nodes only.
    const queue: Array<{
      id: string;
      depth: number;
      kind: ChronicleEdge['kind'];
    }> = [];
    const visitedHidden = new Set<string>();

    for (const edge of firstHop) {
      if (visibleNodeIds.has(edge.toId)) continue;
      if (!visitedHidden.has(edge.toId)) {
        visitedHidden.add(edge.toId);
        queue.push({ id: edge.toId, depth: 1, kind: edge.kind });
      }
    }

    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const nextEdge of outgoing.get(cur.id) ?? []) {
        if (nextEdge.toId === startId) continue;
        if (visibleNodeIds.has(nextEdge.toId)) {
          const pairKey = `${startId}->${nextEdge.toId}`;
          if (!spannedPairs.has(pairKey)) {
            spannedPairs.add(pairKey);
            const spanKind: ChronicleEdge['kind'] =
              cur.kind === 'trunk' && nextEdge.kind === 'trunk'
                ? 'trunk'
                : nextEdge.kind === 'merge'
                  ? 'merge'
                  : 'fork';
            result.push({
              id: `span:${startId}->${nextEdge.toId}`,
              fromId: startId,
              toId: nextEdge.toId,
              kind: spanKind,
              spanning: true,
              skippedCount: cur.depth,
            });
          }
        } else if (!visitedHidden.has(nextEdge.toId)) {
          visitedHidden.add(nextEdge.toId);
          queue.push({ id: nextEdge.toId, depth: cur.depth + 1, kind: cur.kind });
        }
      }
    }
  }

  return result;
}
