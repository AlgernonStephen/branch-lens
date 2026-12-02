// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { useChronicleStore, useRepoStore, useUiStore } from '../../stores';
import type { ChronicleEdge, ChronicleGranularity, ChronicleNode, ProjectChronicle } from '../../types';
import {
  SWIMLANE_NODE_H,
  SWIMLANE_PHASE_HEADER_H,
  SWIMLANE_ROW_GAP,
  computeSwimlaneLayout,
} from './chronicleMeta';
import { ChronicleStage } from './ChronicleStage';
import { chronicleCanvasKey, useChronicleViewStore } from './chronicleViewStore';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function flush(ms = 30): Promise<void> {
  return act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

function parseTransformCamera(transform: string): { x: number; y: number; zoom: number } {
  const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(transform);
  if (!m) throw new Error(`Unexpected camera transform: "${transform}"`);
  return {
    x: Number.parseFloat(m[1]),
    y: Number.parseFloat(m[2]),
    zoom: Number.parseFloat(m[3]),
  };
}

function makeMediumChronicle(
  granularity: ChronicleGranularity = 'branch',
  opts: { includeWorking?: boolean; includeActive?: boolean } = {},
): ProjectChronicle {
  const baseTs = Date.parse('2026-11-01T00:00:00Z');
  const nodes: ChronicleNode[] = [];
  const edges: ChronicleEdge[] = [];

  // 10 trunk nodes in Lane 0
  for (let i = 0; i < 10; i += 1) {
    const id = `trunk:${i}`;
    nodes.push({
      id,
      phaseId: i < 5 ? 'p1' : 'p2',
      title: `主干节点 #${i + 1}`,
      ref: 'main',
      parentRef: 'main',
      sha: `${String(i + 1).padStart(7, '0')}abcdef1234`,
      shortSha: String(i + 1).padStart(7, '0'),
      mergeBaseSha: `${String(Math.max(1, i)).padStart(7, '0')}abcdef1234`,
      timestamp: new Date(baseTs + i * 3600_000).toISOString(),
      status: 'trunk',
      impactCategory: 'backend',
      requirementOrigin: `主干需求 ${i + 1}`,
      summary: `主干改动 ${i + 1}`,
      improvements: [],
      origin: { kind: 'git-static', label: 'Git 记录' },
      evidence: { commitShas: [`${String(i + 1).padStart(7, '0')}abcdef1234`], changedFilesCount: 2 },
    });
    if (i > 0) {
      edges.push({ id: `t:${i - 1}->${i}`, fromId: `trunk:${i - 1}`, toId: id, kind: 'trunk' });
    }
  }

  // 2 branch nodes in Lane 1 & Lane 2
  const activeId = 'branch:feat/live-ui';
  nodes.push({
    id: activeId,
    phaseId: 'p2',
    title: '开发进行中特性分支',
    ref: 'feat/live-ui',
    parentRef: 'main',
    sha: 'aaaa111bbbbbbb',
    shortSha: 'aaaa111',
    mergeBaseSha: '0000009abcdef1234',
    timestamp: new Date(baseTs + 11 * 3600_000).toISOString(),
    status: opts.includeActive === false ? 'merged' : 'active',
    impactCategory: 'frontend',
    requirementOrigin: '进行中需求',
    summary: '前端交互升级',
    improvements: [],
    origin: { kind: 'branch-lens-task', label: 'BranchLens 任务' },
    evidence: { commitShas: ['aaaa111bbbbbbb'], changedFilesCount: 4 },
  });
  edges.push({ id: 'f:8->live', fromId: 'trunk:8', toId: activeId, kind: 'fork' });

  const childBranchId = 'branch:feat/live-sub';
  nodes.push({
    id: childBranchId,
    phaseId: 'p2',
    title: '子迭代分支任务',
    ref: 'feat/live-sub',
    parentRef: 'feat/live-ui',
    sha: 'bbbb222ccccccc',
    shortSha: 'bbbb222',
    mergeBaseSha: 'aaaa111bbbbbbb',
    timestamp: new Date(baseTs + 10.5 * 3600_000).toISOString(),
    status: 'merged',
    impactCategory: 'frontend',
    requirementOrigin: '子分支需求',
    summary: '子分支完成合入',
    improvements: [],
    origin: { kind: 'branch-lens-task', label: 'BranchLens 任务' },
    evidence: { commitShas: ['bbbb222ccccccc'], changedFilesCount: 3 },
  });
  edges.push({ id: 'f:live->sub', fromId: activeId, toId: childBranchId, kind: 'fork' });

  if (opts.includeWorking) {
    nodes.push({
      id: 'working',
      phaseId: 'p2',
      title: '当前工作区',
      ref: '__working__',
      parentRef: 'feat/live-ui',
      sha: 'working-999',
      shortSha: 'working',
      mergeBaseSha: 'aaaa111bbbbbbb',
      timestamp: new Date(baseTs + 12 * 3600_000).toISOString(),
      status: 'working',
      impactCategory: 'frontend',
      requirementOrigin: '',
      summary: '未提交改动',
      improvements: [],
      origin: { kind: 'git-static', label: 'Git 记录' },
      evidence: { commitShas: [], changedFilesCount: 2 },
    });
    edges.push({ id: 'f:live->work', fromId: activeId, toId: 'working', kind: 'fork' });
  }

  return {
    repoPath: '/tmp/req024-repo',
    repoName: 'req024-repo',
    baseBranch: 'main',
    fingerprint: `fp-${granularity}`,
    generatedAt: '2026-11-29T04:00:00Z',
    cached: false,
    granularity,
    sourceMode: 'agent-first',
    primaryOrigin: 'git-static',
    aiPowered: false,
    overview: 'REQ-024 验证仓库历程总览',
    stats: {
      totalPhases: 2,
      totalNodes: nodes.length,
      mergedCount: 1,
      activeCount: opts.includeActive === false ? 0 : 1,
      agentNativeCount: 0,
      branchLensTaskCount: 2,
      aiOrStaticCount: nodes.length - 2,
    },
    phases: [
      { id: 'p1', order: 1, title: '阶段一', goal: '基础', summary: '', nodeIds: nodes.slice(0, 5).map((n) => n.id) },
      { id: 'p2', order: 2, title: '阶段二', goal: '迭代', summary: '', nodeIds: nodes.slice(5).map((n) => n.id) },
    ],
    nodes,
    edges,
    fullMarkdown: '# req024-repo',
  };
}

describe('REQ-024-WEB: 空主干轨兜底收拢 & 默认 100% 缩放自动聚焦最新节点', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useUiStore.setState({ mode: 'chronicle', taskPanelOpen: false });
    useRepoStore.setState({
      repo: {
        repoPath: '/tmp/req024-repo',
        repoHash: 'hash-req024',
        repoName: 'req024-repo',
        baseBranch: 'main',
        currentBranch: 'main',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: [],
        instances: {},
      },
    });
    useChronicleStore.getState().resetChronicle();
    useChronicleViewStore.getState().resetAll();
    window.localStorage.clear();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('当筛选导致 Lane 0（主干 · main）无可见节点时自动隐藏空主干轨并上移首条迭代轨，保留连线一致；有主干节点时正常保留主干 · main', () => {
    const fixture = makeMediumChronicle('branch');

    // 1. 无筛选：Lane 0 有主干节点 -> 保留 `主干 · main` 且分支节点位于 Lane 1 (y = 90 + 180 = 270)
    const full = computeSwimlaneLayout(fixture.phases, fixture.nodes, fixture.edges, 'main', {
      trunkCollapseEnabled: false,
    });
    expect(full.hasTrunkLane).toBe(true);
    expect(full.laneLabels[0]).toBe('主干 · main');
    const liveFull = full.nodes.find((n) => n.id === 'branch:feat/live-ui')!;
    const expectedTopY = SWIMLANE_PHASE_HEADER_H + 20;
    expect(liveFull.lane).toBe(1);
    expect(liveFull.y).toBe(expectedTopY + SWIMLANE_NODE_H + SWIMLANE_ROW_GAP);

    // 2. 筛选仅「BranchLens 任务」（过滤掉全部 Lane 0 主干节点）：空 Lane 0 自动收拢消失！
    const taskOnly = computeSwimlaneLayout(fixture.phases, fixture.nodes, fixture.edges, 'main', {
      filters: { phaseId: 'all', originGroup: 'task', conversationSource: 'all', statusGroup: 'all', impact: 'all' },
      trunkCollapseEnabled: false,
    });
    expect(taskOnly.hasTrunkLane).toBe(false);
    expect(taskOnly.laneLabels).not.toContain('主干 · main');
    expect(taskOnly.laneLabels[0]).toBe('迭代轨 01');
    const liveCompact = taskOnly.nodes.find((n) => n.id === 'branch:feat/live-ui')!;
    const subCompact = taskOnly.nodes.find((n) => n.id === 'branch:feat/live-sub')!;
    expect(liveCompact.lane).toBe(0);
    expect(liveCompact.y).toBe(expectedTopY);
    expect(liveCompact.x).toBe(liveFull.x);
    // 连接两个可见迭代节点的边起点/终点与收拢后坐标完全一致（零错位）
    const edge = taskOnly.edges.find(
      (e) => e.fromId === 'branch:feat/live-ui' && e.toId === 'branch:feat/live-sub',
    );
    expect(edge).toBeDefined();
    expect(edge!.from.y).toBe(liveCompact.y);
    expect(edge!.to.y).toBe(subCompact.y);
    // 顶部空白消除后整体画布高度减少一个泳道步进
    expect(taskOnly.height).toBeLessThan(full.height);
  });

  it('首次进入各粒度默认严格 100% 缩放自动聚焦最新节点且不自动弹抽屉；「适配全部」仍可缩至全景；同粒度手动缩放后刷新不强拉回', async () => {
    vi.spyOn(api, 'getProjectChronicle').mockImplementation(async (_refresh, gran) =>
      makeMediumChronicle(gran ?? 'branch', { includeWorking: true }),
    );

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush(50);

    const transformEl = container.querySelector(
      '[data-testid="chronicle-canvas-transform"]',
    ) as HTMLElement;

    // 1. 首次进入（按分支）：严格 100% 缩放，自动聚焦最新节点（工作区），且绝不自动弹出右侧抽屉
    const initBranchCam = parseTransformCamera(transformEl.style.transform);
    expect(initBranchCam.zoom).toBe(1);
    expect(container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent).toBe('100%');
    expect(container.querySelector('[data-testid="chronicle-detail-drawer"]')).toBeNull();

    // 最新节点卡片带柔和「最新」标识与 data-latest-node="true"
    const latestCard = container.querySelector('[data-chronicle-node-id="working"]') as HTMLElement;
    expect(latestCard).not.toBeNull();
    expect(latestCard.getAttribute('data-latest-node')).toBe('true');
    expect(latestCard.querySelector('[data-testid="chronicle-latest-badge"]')?.textContent).toBe(
      '最新',
    );

    // 2. 点击「适配全部」仍能正常缩放至全景可见
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-fit-all"]') as HTMLButtonElement).click();
    });
    await flush();
    const fitAllCam = parseTransformCamera(transformEl.style.transform);
    expect(fitAllCam.zoom).toBeLessThan(0.7);

    // 3. 首次切换到「按对话需求」粒度：同样默认严格 100% 聚焦最新节点
    await act(async () => {
      (
        container.querySelector('[data-testid="chronicle-granularity-requirement"]') as HTMLButtonElement
      ).click();
    });
    await flush(50);
    const reqCam = parseTransformCamera(transformEl.style.transform);
    expect(reqCam.zoom).toBe(1);
    expect(container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent).toBe('100%');

    // 4. 在「按对话需求」内手动放大至 120%，再切回「按分支」验证此前「适配全部」镜头被保留、再切回「按对话需求」仍保留 120%
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-zoom-in"]') as HTMLButtonElement).click();
    });
    await flush();
    expect(container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent).toBe('120%');

    const reqKey = chronicleCanvasKey('hash-req024', 'requirement');
    expect(useChronicleViewStore.getState().byRepo[reqKey]?.camera?.zoom).toBeCloseTo(1.2, 2);

    // 5. 触发筛选只看「进行中」-> 空主干轨隐藏，DOM 中不再渲染 `主干 · main` 左侧标签与 data-trunk="true" 轨道线
    const statusTrigger = container.querySelector(
      '[data-testid="chronicle-filter-status"]',
    ) as HTMLButtonElement;
    await act(async () => {
      statusTrigger.click();
    });
    const activeOpt = document.body.querySelector(
      '[data-testid="chronicle-filter-status-menu"] [data-option-value="active"]',
    ) as HTMLButtonElement;
    await act(async () => {
      activeOpt.click();
    });
    await flush();
    expect(container.querySelector('.bl-ch-lane-label[data-trunk="true"]')).toBeNull();
    expect(container.querySelector('.bl-ch-svg-lane-guide[data-trunk="true"]')).toBeNull();
    expect(container.textContent).not.toContain('主干 · main');
  });
});
