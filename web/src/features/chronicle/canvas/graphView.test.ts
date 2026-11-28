import { describe, expect, it } from 'vitest';
import type { ChronicleEdge, ChronicleNode } from '../../../types';
import {
  buildGraphAdjacency,
  buildSpanningEdges,
  collapseTrunkMilestones,
  computeBranchCollapseView,
  computeFocusScope,
  computeLineage,
  hasTrunkTag,
  revealNodeAncestors,
} from './graphView';

function makeNode(
  id: string,
  overrides: Partial<ChronicleNode> = {},
): ChronicleNode {
  return {
    id,
    phaseId: 'p1',
    ref: id.startsWith('trunk:') ? 'main' : id,
    title: id,
    sha: '1111111aaaaaaa',
    shortSha: '1111111',
    parentRef: 'main',
    mergeBaseSha: '1111111aaaaaaa',
    status: id.startsWith('trunk:') ? 'trunk' : 'active',
    timestamp: '2026-11-28T00:00:00.000Z',
    requirementOrigin: 'origin',
    summary: 'summary',
    improvements: [],
    impactCategory: 'frontend',
    origin: { kind: 'git-static', label: 'Git' },
    evidence: {
      commitShas: ['1111111aaaaaaa'],
      commitMessages: ['chore: commit'],
      changedFilesCount: 1,
    },
    ...overrides,
  };
}

describe('graphView (ported from dsh-synapse conversation-focus/cards + BranchLens trunk folding)', () => {
  it('computes focus scope along fork edges, handling missing roots and cycles safely', () => {
    const nodes = [
      makeNode('trunk:1'),
      makeNode('trunk:2'),
      makeNode('branch:a'),
      makeNode('branch:b'),
      makeNode('branch:other'),
    ];
    const edges: ChronicleEdge[] = [
      { id: 't1', fromId: 'trunk:1', toId: 'trunk:2', kind: 'trunk' },
      { id: 'f1', fromId: 'trunk:1', toId: 'branch:a', kind: 'fork' },
      { id: 'f2', fromId: 'branch:a', toId: 'branch:b', kind: 'fork' },
      { id: 'f3', fromId: 'trunk:2', toId: 'branch:other', kind: 'fork' },
    ];

    expect(computeFocusScope(nodes, edges, null)).toBeNull();
    expect(computeFocusScope(nodes, edges, 'missing')?.size).toBe(0);
    expect([...computeFocusScope(nodes, edges, 'trunk:1')!].sort()).toEqual([
      'branch:a',
      'branch:b',
      'trunk:1',
    ]);

    // Cycle safety
    const cyclicEdges: ChronicleEdge[] = [
      { id: 'c1', fromId: 'branch:a', toId: 'branch:b', kind: 'fork' },
      { id: 'c2', fromId: 'branch:b', toId: 'branch:a', kind: 'fork' },
    ];
    expect([...computeFocusScope(nodes, cyclicEdges, 'branch:a')!].sort()).toEqual([
      'branch:a',
      'branch:b',
    ]);
  });

  it('supports nested branch subtree collapse, descendant counts, ancestor reveal, and cyclic collapse safety', () => {
    const nodes = [
      makeNode('trunk:1'),
      makeNode('branch:a'),
      makeNode('branch:b'),
      makeNode('branch:c'),
      makeNode('branch:other'),
    ];
    const edges: ChronicleEdge[] = [
      { id: 'f1', fromId: 'trunk:1', toId: 'branch:a', kind: 'fork' },
      { id: 'f2', fromId: 'branch:a', toId: 'branch:b', kind: 'fork' },
      { id: 'f3', fromId: 'branch:b', toId: 'branch:c', kind: 'fork' },
    ];

    // Nested collapse: folding parent hides already-folded child
    const nested = computeBranchCollapseView(nodes, edges, new Set(['branch:a', 'branch:b']));
    expect(nested.visibleNodes.map((n) => n.id)).toEqual(['trunk:1', 'branch:a', 'branch:other']);
    expect(nested.childCounts.get('branch:a')).toBe(1);
    expect(nested.descendantCounts.get('branch:a')).toBe(2);
    expect(nested.descendantCounts.get('branch:b')).toBe(1);

    // Expanding parent preserves child fold
    const childOnly = computeBranchCollapseView(nodes, edges, new Set(['branch:b']));
    expect(childOnly.visibleNodes.map((n) => n.id)).toEqual([
      'trunk:1',
      'branch:a',
      'branch:b',
      'branch:other',
    ]);

    // Reveal ancestors of branch:c clears both branch:a and branch:b
    const revealed = revealNodeAncestors(nodes, edges, 'branch:c', new Set(['branch:a', 'branch:b']));
    expect(revealed.size).toBe(0);

    // Malformed cycle keeps cyclic collapsed roots visible with unique descendant count
    const cycNodes = [makeNode('a'), makeNode('b')];
    const cycEdges: ChronicleEdge[] = [
      { id: 'e1', fromId: 'a', toId: 'b', kind: 'fork' },
      { id: 'e2', fromId: 'b', toId: 'a', kind: 'fork' },
    ];
    const cycView = computeBranchCollapseView(cycNodes, cycEdges, new Set(['a', 'b']));
    expect(cycView.visibleNodes.map((n) => n.id)).toEqual(['a', 'b']);
    expect(cycView.descendantCounts.get('a')).toBe(1);
    expect(cycView.descendantCounts.get('b')).toBe(1);
  });

  it('highlights only a trunk node and its fork subtree when selected (never the whole trunk chain)', () => {
    const nodes = [
      makeNode('trunk:1'),
      makeNode('trunk:2'),
      makeNode('trunk:3'),
      makeNode('branch:a'),
      makeNode('branch:b'),
    ];
    const edges: ChronicleEdge[] = [
      { id: 't1', fromId: 'trunk:1', toId: 'trunk:2', kind: 'trunk' },
      { id: 't2', fromId: 'trunk:2', toId: 'trunk:3', kind: 'trunk' },
      { id: 'f1', fromId: 'trunk:1', toId: 'branch:a', kind: 'fork' },
      { id: 'f2', fromId: 'branch:a', toId: 'branch:b', kind: 'fork' },
      { id: 'm1', fromId: 'branch:a', toId: 'trunk:2', kind: 'merge' },
    ];
    const adj = buildGraphAdjacency(nodes, edges);

    const trunkLineage = computeLineage('trunk:1', adj);
    expect([...trunkLineage.nodeIds].sort()).toEqual(['branch:a', 'branch:b', 'trunk:1']);
    expect([...trunkLineage.edgeIds].sort()).toEqual(['f1', 'f2']);

    // Selecting a branch highlights its fork anchor + merge target without walking across trunk:3
    const branchLineage = computeLineage('branch:a', adj);
    expect([...branchLineage.nodeIds].sort()).toEqual(['branch:a', 'branch:b', 'trunk:1', 'trunk:2']);
    expect(branchLineage.nodeIds.has('trunk:3')).toBe(false);
    expect(branchLineage.edgeIds.has('f1')).toBe(true);
    expect(branchLineage.edgeIds.has('m1')).toBe(true);
    expect(branchLineage.edgeIds.has('t1')).toBe(false);
  });

  it('collapses plain trunk commits between fork/merge anchors and tagged milestones, with per-segment expand', () => {
    // 10 trunk commits: t0 (tag), t1..t3 (plain), t4 (fork anchor), t5..t6 (plain), t7 (merge anchor), t8 (plain), t9 (tag)
    const nodes: ChronicleNode[] = [];
    const edges: ChronicleEdge[] = [];
    for (let i = 0; i < 10; i += 1) {
      const tagged = i === 0 || i === 9;
      nodes.push(
        makeNode(`trunk:${i}`, {
          title: tagged ? `chore: commit ${i}（v0.${i === 0 ? 1 : 2}.0）` : `chore: commit ${i}`,
          evidence: {
            commitShas: [`${i}`],
            commitMessages: [`chore: commit ${i}`],
            changedFilesCount: 1,
          },
        }),
      );
      if (i > 0) {
        edges.push({ id: `t:${i - 1}->${i}`, fromId: `trunk:${i - 1}`, toId: `trunk:${i}`, kind: 'trunk' });
      }
    }
    nodes.push(makeNode('branch:feat'));
    edges.push({ id: 'f:4->feat', fromId: 'trunk:4', toId: 'branch:feat', kind: 'fork' });
    edges.push({ id: 'm:feat->7', fromId: 'branch:feat', toId: 'trunk:7', kind: 'merge' });

    expect(hasTrunkTag(nodes[0])).toBe(true);
    expect(hasTrunkTag(nodes[1])).toBe(false);
    expect(hasTrunkTag(nodes[9])).toBe(true);

    const collapsed = collapseTrunkMilestones(nodes, edges, { enabled: true });
    // Kept trunk nodes = 2 tags (0, 9) + 2 anchors (4, 7) = 4
    expect(collapsed.keptTrunkIds.size).toBe(4);
    expect(collapsed.nodes.filter((n) => n.status === 'trunk').map((n) => n.id)).toEqual([
      'trunk:0',
      'trunk:4',
      'trunk:7',
      'trunk:9',
    ]);
    expect(collapsed.segments.map((s) => s.count)).toEqual([3, 2, 1]);
    expect(collapsed.edges.filter((e) => e.collapsedSegmentId).length).toBe(3);

    // Expanding first segment restores t1..t3 in place while keeping remaining segments collapsed
    const expandedOne = collapseTrunkMilestones(nodes, edges, {
      enabled: true,
      expandedSegmentIds: new Set([collapsed.segments[0].id]),
    });
    expect(expandedOne.nodes.filter((n) => n.status === 'trunk').map((n) => n.id)).toEqual([
      'trunk:0',
      'trunk:1',
      'trunk:2',
      'trunk:3',
      'trunk:4',
      'trunk:7',
      'trunk:9',
    ]);
    expect(expandedOne.segments.map((s) => s.count)).toEqual([2, 1]);

    // Disabling returns all 10 trunk commits
    const disabled = collapseTrunkMilestones(nodes, edges, { enabled: false });
    expect(disabled.nodes.filter((n) => n.status === 'trunk')).toHaveLength(10);
    expect(disabled.segments).toHaveLength(0);
  });

  it('builds dashed spanning edges across filtered-out intermediate nodes without duplicating direct edges', () => {
    const edges: ChronicleEdge[] = [
      { id: 'e1', fromId: 'a', toId: 'b', kind: 'trunk' },
      { id: 'e2', fromId: 'b', toId: 'c', kind: 'trunk' },
      { id: 'e3', fromId: 'c', toId: 'd', kind: 'fork' },
    ];
    const spanning = buildSpanningEdges(edges, new Set(['a', 'd']));
    expect(spanning).toHaveLength(1);
    expect(spanning[0]).toMatchObject({
      fromId: 'a',
      toId: 'd',
      spanning: true,
      skippedCount: 2,
    });
  });
});
