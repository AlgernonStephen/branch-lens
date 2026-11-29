import { describe, expect, it } from 'vitest';
import type { BranchNode, CommitBrief } from '../../../types';
import { buildTreeIndex } from './treeIndex';
import { buildTrunkSegments, matchesWorkingNode } from './trunkSegments';

function makeCommit(sha: string, subject: string, date: string): CommitBrief {
  return {
    sha,
    shortSha: sha.slice(0, 7),
    subject,
    author: 'dev',
    date,
    relativeDate: '刚刚',
  };
}

function makeBranch(overrides: Partial<BranchNode> = {}): BranchNode {
  return {
    ref: 'main',
    label: 'main',
    sha: '1111111aaaa',
    shortSha: '1111111',
    subject: 'initial commit',
    author: 'dev',
    date: '2026-01-01T00:00:00Z',
    relativeDate: '刚刚',
    isWorkingTree: false,
    isCurrent: false,
    isBase: false,
    parentBranch: 'main',
    mergeBaseSha: '1111111aaaa',
    mergeBaseShortSha: '1111111',
    ahead: 1,
    behind: 0,
    aheadOfParent: 1,
    lane: 1,
    colorIndex: 1,
    changedFilesCount: 1,
    changedFrontendFilesCount: 1,
    changedFiles: [],
    recentCommits: [],
    ...overrides,
  };
}

describe('buildTreeIndex & buildTrunkSegments', () => {
  it('只有主干：无子分支时仅生成主干 HEAD 分段且 pairs 为空', () => {
    const base = makeBranch({
      ref: 'main',
      label: 'main',
      sha: 'head1111111',
      shortSha: 'head111',
      subject: '主干最新提交',
      isBase: true,
      isCurrent: true,
      parentBranch: null,
      mergeBaseSha: null,
      mergeBaseShortSha: null,
      lane: 0,
      colorIndex: 0,
    });
    const trunkCommits = [
      makeCommit('head1111111', '主干最新提交', '2026-01-03T00:00:00Z'),
      makeCommit('prev2222222', '更早提交', '2026-01-01T00:00:00Z'),
    ];

    const segments = buildTrunkSegments([base], trunkCommits, 'main');
    expect(segments).toHaveLength(1);
    expect(segments[0]).toEqual({
      id: 'head1111111',
      commitSha: 'head1111111',
      shortSha: 'head111',
      subject: '主干最新提交',
      isHead: true,
      pairs: [],
    });
  });

  it('多层子分支：直接子分支挂到对应分叉段，二级子分支留在 childrenMap 并在关键词搜索时能反推命中父分支', () => {
    const base = makeBranch({
      ref: 'main',
      sha: 'c2000000000',
      shortSha: 'c200000',
      subject: 'release v2',
      isBase: true,
      parentBranch: null,
      mergeBaseSha: null,
    });
    const featA = makeBranch({
      ref: 'feat/parent-a',
      label: 'feat/parent-a',
      sha: 'aaaa1111111',
      date: '2026-01-02T00:00:00Z',
      parentBranch: 'main',
      mergeBaseSha: 'c1000000000',
    });
    const subA = makeBranch({
      ref: 'feat/child-deep-target',
      label: 'feat/child-deep-target',
      sha: 'bbbb2222222',
      subject: '深度子分支改动',
      date: '2026-01-03T00:00:00Z',
      parentBranch: 'feat/parent-a',
      mergeBaseSha: 'aaaa1111111',
    });
    const featB = makeBranch({
      ref: 'feat/other-b',
      label: 'feat/other-b',
      sha: 'cccc3333333',
      date: '2026-01-04T00:00:00Z',
      parentBranch: 'main',
      mergeBaseSha: 'c2000000000',
    });
    const trunkCommits = [
      makeCommit('c2000000000', 'release v2', '2026-01-04T00:00:00Z'),
      makeCommit('c1000000000', 'release v1', '2026-01-01T00:00:00Z'),
    ];
    const branches = [base, featA, subA, featB];

    const idx = buildTreeIndex(branches, 'main');
    expect(idx.childrenMap.get('main')?.map((b) => b.ref)).toEqual(['feat/parent-a', 'feat/other-b']);
    expect(idx.childrenMap.get('feat/parent-a')?.map((b) => b.ref)).toEqual(['feat/child-deep-target']);

    // 全量构建：按主干时间由旧到新排列，单数分支交替放左/右
    const allSegs = buildTrunkSegments(branches, trunkCommits, 'main', '', idx);
    expect(allSegs.map((s) => s.id)).toEqual(['c1000000000', 'c2000000000']);
    expect(allSegs[0].pairs).toEqual([{ left: featA, right: null }]);
    expect(allSegs[1].pairs).toEqual([{ left: null, right: featB }]);
    expect(allSegs[1].isHead).toBe(true);

    // 搜索二级子分支关键词：父分支 feat/parent-a 命中保留，无关分支 feat/other-b 被过滤
    const filtered = buildTrunkSegments(branches, trunkCommits, 'main', 'deep-target', idx);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('c1000000000');
    expect(filtered[0].pairs).toEqual([{ left: featA, right: null }]);
  });

  it('已合并分支（ahead=0 且 mergeBaseSha 指向历史主干提交）：归入对应主干分叉点并与同点分支成对排列', () => {
    const base = makeBranch({
      ref: 'main',
      sha: 'c3000000000',
      shortSha: 'c300000',
      subject: 'merge feat-1 & feat-2',
      isBase: true,
      parentBranch: null,
      mergeBaseSha: null,
    });
    const merged1 = makeBranch({
      ref: 'feat/merged-alpha',
      label: 'feat/merged-alpha',
      sha: 'm1000000000',
      ahead: 0,
      behind: 2,
      date: '2026-01-02T10:00:00Z',
      parentBranch: 'main',
      mergeBaseSha: 'c1000000000',
    });
    const merged2 = makeBranch({
      ref: 'feat/merged-beta',
      label: 'feat/merged-beta',
      sha: 'm2000000000',
      ahead: 0,
      behind: 1,
      date: '2026-01-02T12:00:00Z',
      parentBranch: 'main',
      mergeBaseSha: 'c1000000000',
    });
    const trunkCommits = [
      makeCommit('c3000000000', 'merge feat-1 & feat-2', '2026-01-05T00:00:00Z'),
      makeCommit('c1000000000', 'base fork point', '2026-01-01T00:00:00Z'),
    ];

    const segs = buildTrunkSegments([base, merged2, merged1], trunkCommits, 'main');
    expect(segs.map((s) => s.id)).toEqual(['c1000000000', 'c3000000000']);
    // 同一分叉点内按 date 升序排布成一对（left=merged1, right=merged2）
    expect(segs[0].pairs).toEqual([{ left: merged1, right: merged2 }]);
    expect(segs[1].isHead).toBe(true);
    expect(segs[1].pairs).toEqual([]);
  });

  it('含工作区节点（__working__）：工作区不混入主干分叉段，单独由 workingNode 索引与 matchesWorkingNode 匹配', () => {
    const working = makeBranch({
      ref: '__working__',
      label: '当前工作区（实时）',
      sha: 'working',
      shortSha: 'working',
      subject: '未提交本地改动',
      isWorkingTree: true,
      parentBranch: 'main',
      mergeBaseSha: 'head9999999',
    });
    const base = makeBranch({
      ref: 'main',
      sha: 'head9999999',
      shortSha: 'head999',
      subject: 'main head',
      isBase: true,
      parentBranch: null,
      mergeBaseSha: null,
    });
    const feat = makeBranch({
      ref: 'feat/ui',
      label: 'feat/ui',
      sha: 'feat8888888',
      parentBranch: 'main',
      mergeBaseSha: 'head9999999',
    });

    const idx = buildTreeIndex([working, base, feat], 'main');
    expect(idx.workingNode?.ref).toBe('__working__');
    expect(idx.indexMap.get('__working__')).toBe(1);
    expect(idx.childrenMap.get('main')?.map((b) => b.ref)).toEqual(['feat/ui']);

    const segs = buildTrunkSegments([working, base, feat], undefined, 'main', '', idx);
    expect(segs).toHaveLength(1);
    expect(segs[0].pairs).toEqual([{ left: feat, right: null }]);
    expect(matchesWorkingNode(idx.workingNode, '')).toBe(true);
    expect(matchesWorkingNode(idx.workingNode, '未提交')).toBe(true);
    expect(matchesWorkingNode(idx.workingNode, '不存在的词')).toBe(false);
  });

  it('长分支名：包含多层斜杠和超长字符的分支名可正确索引、排序与关键词检索', () => {
    const longRefA =
      'feature/team-design-system/refactor-responsive-navigation-drawer-and-header-tokens-v2-iteration-01';
    const longRefB =
      'feature/team-design-system/refactor-responsive-navigation-drawer-and-header-tokens-v2-iteration-02';
    const base = makeBranch({
      ref: 'main',
      sha: 'base1234567',
      shortSha: 'base123',
      subject: 'root',
      isBase: true,
      parentBranch: null,
      mergeBaseSha: null,
    });
    const branchA = makeBranch({
      ref: longRefA,
      label: longRefA,
      sha: 'aaa12345678',
      date: '2026-01-02T00:00:00Z',
      parentBranch: 'main',
      mergeBaseSha: 'base1234567',
    });
    const branchB = makeBranch({
      ref: longRefB,
      label: longRefB,
      sha: 'bbb12345678',
      date: '2026-01-02T00:00:00Z', // 相同日期时按 ref 字典序稳定排序
      parentBranch: 'main',
      mergeBaseSha: 'base1234567',
    });

    const segs = buildTrunkSegments([base, branchB, branchA], undefined, 'main');
    expect(segs).toHaveLength(1);
    expect(segs[0].pairs).toEqual([{ left: branchA, right: branchB }]);

    const searchHit = buildTrunkSegments([base, branchB, branchA], undefined, 'main', 'iteration-02');
    expect(searchHit).toHaveLength(1);
    expect(searchHit[0].pairs).toEqual([{ left: branchB, right: null }]);
  });

  it('同层分支优先排序：当前分支与最近活跃分支前置，已合并较旧分支后置', () => {
    const base = makeBranch({
      ref: 'main',
      sha: 'base0000001',
      shortSha: 'base000',
      isBase: true,
      parentBranch: null,
      mergeBaseSha: null,
    });
    const mergedOld = makeBranch({
      ref: 'feat/merged-old',
      label: 'feat/merged-old',
      ahead: 0,
      behind: 3,
      date: '2026-01-01T00:00:00Z',
      mergeBaseSha: 'base0000001',
    });
    const activeOlder = makeBranch({
      ref: 'feat/active-older',
      label: 'feat/active-older',
      ahead: 2,
      date: '2026-01-03T00:00:00Z',
      mergeBaseSha: 'base0000001',
    });
    const activeNewer = makeBranch({
      ref: 'feat/active-newer',
      label: 'feat/active-newer',
      ahead: 1,
      date: '2026-01-05T00:00:00Z',
      mergeBaseSha: 'base0000001',
    });
    const currentBranch = makeBranch({
      ref: 'feat/current-wip',
      label: 'feat/current-wip',
      isCurrent: true,
      ahead: 1,
      date: '2026-01-02T00:00:00Z',
      mergeBaseSha: 'base0000001',
    });

    const segs = buildTrunkSegments(
      [base, mergedOld, activeOlder, activeNewer, currentBranch],
      undefined,
      'main',
    );
    expect(segs).toHaveLength(1);
    const orderedRefs = segs[0].pairs.flatMap((p) => [p.left?.ref, p.right?.ref].filter(Boolean));
    expect(orderedRefs).toEqual([
      'feat/current-wip',
      'feat/active-newer',
      'feat/active-older',
      'feat/merged-old',
    ]);
  });
});
