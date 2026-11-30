// @vitest-environment jsdom
import React, { Profiler, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { dispatchServerEvent } from '../../hooks/useServerEvents';
import { useChronicleStore, useRepoStore, useUiStore } from '../../stores';
import type {
  ChronicleEdge,
  ChronicleNode,
  ChroniclePhase,
  ProjectChronicle,
  RepoTreeResponse,
} from '../../types';
import { AmbientBackdrop } from '../../ui/AmbientBackdrop';
import * as regionPlanModule from './canvas/regionPlan';
import {
  SWIMLANE_LEFT_RAIL,
  SWIMLANE_NODE_H,
  SWIMLANE_NODE_W,
  computeSwimlaneLayout,
} from './chronicleMeta';
import { ChronicleStage } from './ChronicleStage';
import { ChronicleSwimlaneGraph } from './ChronicleSwimlaneGraph';
import { chronicleCanvasKey, useChronicleViewStore } from './chronicleViewStore';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makePointerEvent(
  type: string,
  init: { pointerId?: number; button?: number; clientX?: number; clientY?: number } = {},
): Event {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  });
  Object.defineProperty(ev, 'pointerId', { value: init.pointerId ?? 1 });
  Object.defineProperty(ev, 'isPrimary', { value: true });
  return ev;
}

function makeTrunkNode(
  idx: number,
  phaseId: string,
  overrides: Partial<ChronicleNode> = {},
): ChronicleNode {
  const day = String(1 + (idx % 27)).padStart(2, '0');
  const hour = String(idx % 24).padStart(2, '0');
  return {
    id: `trunk:${idx}`,
    phaseId,
    ref: 'main',
    title: `主干提交 #${idx}`,
    sha: `sha-${idx}`,
    shortSha: `s${String(idx).padStart(6, '0')}`,
    parentRef: 'main',
    mergeBaseSha: `sha-${Math.max(0, idx - 1)}`,
    status: 'trunk',
    timestamp: `2026-11-${day}T${hour}:00:00.000Z`,
    requirementOrigin: `主干提交 ${idx} 的迭代需求`,
    summary: `主干摘要 ${idx}`,
    improvements: [],
    impactCategory: 'backend',
    origin: { kind: 'git-static', label: 'Git 记录' },
    evidence: { commitShas: [`sha-${idx}`], changedFilesCount: 2 },
    ...overrides,
  };
}

function makeBranchNode(
  id: string,
  phaseId: string,
  ref: string,
  timestamp: string,
): ChronicleNode {
  return {
    id,
    phaseId,
    ref,
    title: `特性分支 ${ref}`,
    sha: `b-${id}`,
    shortSha: id.slice(-7),
    parentRef: 'main',
    mergeBaseSha: 'sha-0',
    mergedIntoRef: 'main',
    status: 'merged',
    timestamp,
    requirementOrigin: `分支 ${ref} 的功能实现`,
    summary: `分支摘要 ${ref}`,
    improvements: [],
    impactCategory: 'frontend',
    origin: { kind: 'agent-chronicle', label: '开发 Agent 历程', agentName: 'Codex' },
    evidence: { commitShas: [`b-${id}`], changedFilesCount: 4 },
  };
}

function makeRepoTree(repoPath: string, repoHash: string, repoName: string): RepoTreeResponse {
  return {
    repoPath,
    repoHash,
    repoName,
    baseBranch: 'main',
    currentBranch: 'main',
    framework: 'vite',
    packageManager: 'npm',
    detectedDevCommand: 'npm run dev',
    branches: [],
    instances: {},
  };
}

function makeSimpleChronicle(repoPath: string, repoName: string): ProjectChronicle {
  const n0 = makeTrunkNode(0, 'p1', { title: '初始化主干（v0.1.0）' });
  const n1 = makeTrunkNode(1, 'p1');
  const n2 = makeTrunkNode(2, 'p1');
  const n3 = makeTrunkNode(3, 'p1', { title: '合入里程碑（v0.2.0）' });
  const b1 = makeBranchNode('branch:feat/ui', 'p1', 'feat/ui', '2026-11-02T12:00:00.000Z');
  const b2 = makeBranchNode('branch:feat/api', 'p1', 'feat/api', '2026-11-03T12:00:00.000Z');

  return {
    repoPath,
    repoName,
    baseBranch: 'main',
    fingerprint: `fp-${repoName}`,
    generatedAt: '2026-11-28T08:00:00.000Z',
    cached: false,
    sourceMode: 'agent-first',
    primaryOrigin: 'agent-chronicle',
    aiPowered: false,
    overview: `${repoName} 开发历程总览`,
    stats: {
      totalPhases: 1,
      totalNodes: 6,
      mergedCount: 2,
      activeCount: 0,
      agentNativeCount: 2,
      branchLensTaskCount: 0,
      aiOrStaticCount: 4,
    },
    phases: [
      {
        id: 'p1',
        order: 1,
        title: `${repoName} 阶段一`,
        goal: '核心功能迭代',
        summary: '',
        nodeIds: [n0.id, n1.id, n2.id, n3.id, b1.id, b2.id],
      },
    ],
    nodes: [n0, n1, n2, n3, b1, b2],
    edges: [
      { id: 't:0->1', fromId: n0.id, toId: n1.id, kind: 'trunk' },
      { id: 't:1->2', fromId: n1.id, toId: n2.id, kind: 'trunk' },
      { id: 't:2->3', fromId: n2.id, toId: n3.id, kind: 'trunk' },
      { id: 'f:0->ui', fromId: n0.id, toId: b1.id, kind: 'fork' },
      { id: 'm:ui->3', fromId: b1.id, toId: n3.id, kind: 'merge' },
      { id: 'f:0->api', fromId: n0.id, toId: b2.id, kind: 'fork' },
      { id: 'm:api->3', fromId: b2.id, toId: n3.id, kind: 'merge' },
    ],
    fullMarkdown: `# ${repoName}`,
  };
}

function build120x40Graph(): {
  phases: ChroniclePhase[];
  nodes: ChronicleNode[];
  edges: ChronicleEdge[];
} {
  const phases: ChroniclePhase[] = [
    { id: 'p1', order: 1, title: '阶段一', goal: '基础', summary: '', nodeIds: [] },
    { id: 'p2', order: 2, title: '阶段二', goal: '业务', summary: '', nodeIds: [] },
    { id: 'p3', order: 3, title: '阶段三', goal: '优化', summary: '', nodeIds: [] },
    { id: 'p4', order: 4, title: '阶段四', goal: '发布', summary: '', nodeIds: [] },
  ];
  const nodes: ChronicleNode[] = [];
  const edges: ChronicleEdge[] = [];

  for (let i = 0; i < 120; i += 1) {
    const phaseIdx = Math.min(3, Math.floor(i / 30));
    const phaseId = phases[phaseIdx].id;
    const isTagged = i === 0 || i === 119 || i % 25 === 0;
    const node = makeTrunkNode(i, phaseId, {
      title: isTagged ? `主干提交 #${i}（v0.${phaseIdx + 1}.0）` : `主干提交 #${i}`,
    });
    nodes.push(node);
    phases[phaseIdx].nodeIds.push(node.id);
    if (i > 0) {
      edges.push({ id: `t:${i - 1}->${i}`, fromId: `trunk:${i - 1}`, toId: `trunk:${i}`, kind: 'trunk' });
    }
  }

  for (let b = 0; b < 40; b += 1) {
    const anchorIdx = b * 3;
    const mergeIdx = Math.min(119, anchorIdx + 2);
    const phaseIdx = Math.min(3, Math.floor(anchorIdx / 30));
    const phaseId = phases[phaseIdx].id;
    const bn = makeBranchNode(`branch:feat-${b}`, phaseId, `feat/${b}`, `2026-11-15T12:00:00.000Z`);
    nodes.push(bn);
    phases[phaseIdx].nodeIds.push(bn.id);
    edges.push({ id: `f:${b}`, fromId: `trunk:${anchorIdx}`, toId: bn.id, kind: 'fork' });
    edges.push({ id: `m:${b}`, fromId: bn.id, toId: `trunk:${mergeIdx}`, kind: 'merge' });
  }

  return { phases, nodes, edges };
}

async function flush(ms = 25): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

describe('REQ-014 / REQ-015 / REQ-016 开发历程画布 60fps 架构、切仓防串仓与主干折叠胶囊零重叠回归', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({ mode: 'chronicle', theme: 'light', visualStyle: 'glass' });
    useRepoStore.setState({
      repo: makeRepoTree('/tmp/repo-a', 'hash-a', 'repo-a'),
    });
    useChronicleStore.getState().resetChronicle();
    useChronicleViewStore.getState().resetAll();
    window.localStorage.clear();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('REQ-014 Part A: 同桶连续 wheel 平移零 Stage/Graph 渲染与零区域规划、停轮 150ms 写 1 次 store、固定视口 SVG、单卡拖拽仅改关联边', async () => {
    const graph = build120x40Graph();
    const chronicle: ProjectChronicle = {
      ...makeSimpleChronicle('/tmp/repo-a', 'repo-a'),
      phases: graph.phases,
      nodes: graph.nodes,
      edges: graph.edges,
    };

    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(chronicle);

    // Pre-initialize camera under `${repoKey}::branch` so viewport [30, 1030] has 98px headroom inside bucket (0, 8)
    const branchCanvasKey = chronicleCanvasKey('hash-a', 'branch');
    useChronicleViewStore.getState().ensureRepo(branchCanvasKey, 'swimlane');
    useChronicleViewStore.getState().setCamera(branchCanvasKey, { x: -30, y: 0, zoom: 1 }, true);

    let stageCommits = 0;
    const planSpy = vi.spyOn(regionPlanModule, 'planCanvasRegion');
    const setCameraSpy = vi.spyOn(useChronicleViewStore.getState(), 'setCamera');

    await act(async () => {
      root.render(
        <Profiler
          id="chronicle-stage"
          onRender={() => {
            stageCommits += 1;
          }}
        >
          <ChronicleStage />
        </Profiler>,
      );
    });
    await flush(40);

    const viewport = container.querySelector('[data-testid="chronicle-canvas-viewport"]') as HTMLDivElement;
    const svg = container.querySelector('[data-testid="chronicle-swimlane-svg"]') as SVGSVGElement;
    const stageEl = container.querySelector('[data-testid="chronicle-canvas-transform"]') as HTMLDivElement;

    expect(viewport).not.toBeNull();
    expect(svg).not.toBeNull();
    // Fixed-viewport SVG: NO world-sized width/height attributes, viewBox matches viewport (1000x640 fallback in jsdom)
    expect(svg.getAttribute('width')).toBeNull();
    expect(svg.getAttribute('height')).toBeNull();
    expect(svg.getAttribute('viewBox')).toBe('0 0 1000 640');

    // Reset counters after initial mount settles
    stageCommits = 0;
    planSpy.mockClear();
    setCameraSpy.mockClear();

    // 1. Dispatch 10 wheel pan ticks (8px each = 80px total, stays strictly inside same 128px world bucket!)
    vi.useFakeTimers();
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });

    for (let i = 0; i < 10; i += 1) {
      viewport.dispatchEvent(
        new WheelEvent('wheel', { deltaX: 8, deltaY: 0, bubbles: true, cancelable: true }),
      );
      const cb = rafCallbacks.shift();
      cb?.(16 * (i + 1));
    }

    // Zero React renders, zero regionPlan queries, zero store writes during wheel motion!
    expect(stageCommits).toBe(0);
    expect(planSpy).toHaveBeenCalledTimes(0);
    expect(setCameraSpy).toHaveBeenCalledTimes(0);
    // DOM transform updated directly in lockstep with SVG world <g>
    expect(stageEl.style.transform).toContain('translate(-110px, 0px) scale(1)');
    expect(svg.querySelector('.bl-ch-svg-world')?.getAttribute('transform')).toBe(
      'matrix(1 0 0 1 -110 0)',
    );
    expect(viewport.classList.contains('is-interacting')).toBe(true);

    // Advance 150ms idle -> exactly 1 trailing store write, zero ChronicleStage/subtree commits!
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(setCameraSpy).toHaveBeenCalledTimes(1);
    expect(planSpy).toHaveBeenCalledTimes(0);
    expect(stageCommits).toBe(0);
    expect(viewport.classList.contains('is-interacting')).toBe(false);

    // 2. Single-card drag updates ONLY active card transform + its incident SVG path/circle, zero Stage renders!
    const cards = Array.from(container.querySelectorAll('[data-chronicle-node-id]')) as HTMLElement[];
    const draggedCard = cards.find((el) => el.getAttribute('data-chronicle-node-id') === 'branch:feat-0')!;
    const otherCard = cards.find((el) => el.getAttribute('data-chronicle-node-id') !== 'branch:feat-0')!;
    expect(draggedCard).toBeDefined();
    expect(otherCard).toBeDefined();

    const incidentPath = svg.querySelector('[data-edge-id="f:0"] path') as SVGPathElement;
    const unrelatedPath = svg.querySelector('[data-edge-id="t:0->1"] path') as SVGPathElement | null;
    expect(incidentPath).not.toBeNull();
    const incidentOrigD = incidentPath.getAttribute('d');
    const unrelatedOrigD = unrelatedPath?.getAttribute('d') ?? null;

    draggedCard.dispatchEvent(
      makePointerEvent('pointerdown', { pointerId: 11, button: 0, clientX: 200, clientY: 200 }),
    );
    for (let step = 1; step <= 10; step += 1) {
      document.dispatchEvent(
        makePointerEvent('pointermove', {
          pointerId: 11,
          clientX: 200 + step * 8,
          clientY: 200 + step * 4,
        }),
      );
      const cb = rafCallbacks.shift();
      cb?.(200 + step * 16);
    }

    // During drag: ZERO Stage renders, dragged card transformed directly, incident path updated, unrelated card/path untouched!
    expect(stageCommits).toBe(0);
    expect(draggedCard.getAttribute('data-dragging')).toBe('true');
    expect(draggedCard.style.transform).toContain('translate(80px, 40px)');
    expect(otherCard.style.transform).toBe('');
    expect(incidentPath.getAttribute('d')).not.toBe(incidentOrigD);
    if (unrelatedPath) {
      expect(unrelatedPath.getAttribute('d')).toBe(unrelatedOrigD);
    }

    // Press Escape -> rolls back both card transform & incident edge path, zero localStorage write!
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(draggedCard.style.transform).toBe('');
    expect(draggedCard.getAttribute('data-dragging')).toBe('false');
    expect(incidentPath.getAttribute('d')).toBe(incidentOrigD);
    expect(window.localStorage.length).toBe(0);
  });

  it('REQ-014 Part A: 跨 0.550 / 0.549 阈值时立即切换远景短卡，且 AmbientBackdrop 静态模式不启动 rAF', async () => {
    const graph = build120x40Graph();
    vi.useFakeTimers();

    // Verify AmbientBackdrop staticMode=true spawns ZERO requestAnimationFrame loops
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    const bgBox = document.createElement('div');
    document.body.appendChild(bgBox);
    const bgRoot = createRoot(bgBox);
    await act(async () => {
      bgRoot.render(<AmbientBackdrop active staticMode />);
    });
    expect(rafSpy).toHaveBeenCalledTimes(0);
    expect(bgBox.querySelector('.bl-ambient-backdrop')?.getAttribute('data-static')).toBe('true');
    await act(async () => {
      bgRoot.unmount();
    });
    bgBox.remove();
    rafSpy.mockRestore();

    // Test instant LOD switch across 0.550 -> 0.549 via Ctrl+wheel (reduced motion -> immediate step)
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList);

    await act(async () => {
      root.render(
        <ChronicleSwimlaneGraph
          baseBranch="main"
          phases={graph.phases}
          nodes={graph.nodes}
          edges={graph.edges}
          selectedNodeId={null}
          trunkCollapseEnabled
          savedCamera={{ x: 0, y: 0, zoom: 0.56 }}
          cameraInitialized
          onSelectNode={() => {}}
        />,
      );
    });

    expect(container.querySelectorAll('[data-overview-card="false"]').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('[data-overview-card="true"]').length).toBe(0);

    const viewport = container.querySelector('[data-testid="chronicle-canvas-viewport"]') as HTMLDivElement;
    // Zoom out across 0.55 threshold in a single Ctrl+wheel -> immediately swaps to overview short cards (without waiting 90ms!)
    await act(async () => {
      viewport.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: 80,
          ctrlKey: true,
          clientX: 400,
          clientY: 300,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    expect(container.querySelectorAll('[data-overview-card="true"]').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('[data-overview-card="false"]').length).toBe(0);
    expect(viewport.getAttribute('data-overview')).toBe('true');
  });

  it('REQ-015 Part B: 停留历程页切仓丢弃晚到的旧仓响应、repo:update 跨窗切仓自动重置、加载失败不陷入无限重试', async () => {
    const repoAChronicle = makeSimpleChronicle('/tmp/repo-a', 'repo-a');
    const repoBChronicle = makeSimpleChronicle('/tmp/repo-b', 'repo-b');
    const repoBTree = makeRepoTree('/tmp/repo-b', 'hash-b', 'repo-b');

    // 1. Initial load failure MUST NOT trigger an infinite retry loop
    const failSpy = vi
      .spyOn(api, 'getProjectChronicle')
      .mockRejectedValue(new Error('模拟后端网络错误'));

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush(60);

    expect(failSpy).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('加载开发历程失败');
    expect(container.textContent).toContain('模拟后端网络错误');

    // Reset & load repo-a cleanly
    failSpy.mockReset();
    failSpy.mockResolvedValueOnce(repoAChronicle);
    act(() => {
      useChronicleStore.getState().resetChronicle();
    });
    await flush(40);
    expect(container.textContent).toContain('repo-a · PROJECT CHRONICLE');

    // 2. Staying on Chronicle while calling selectRepo('/tmp/repo-b'):
    //    - Must NOT fire a premature getProjectChronicle BEFORE api.selectRepo resolves!
    //    - Any stale in-flight response returning repo-a after repo switched to repo-b is discarded!
    let resolveSelectRepo!: (v: RepoTreeResponse) => void;
    vi.spyOn(api, 'selectRepo').mockImplementation(
      () =>
        new Promise<RepoTreeResponse>((resolve) => {
          resolveSelectRepo = resolve;
        }),
    );
    vi.spyOn(api, 'getConfig').mockResolvedValue({
      activeRepoPath: '/tmp/repo-b',
      recentRepos: [],
      ai: { provider: 'openai', model: '', apiKeyMasked: '', hasApiKey: false },
      repoConfig: {},
      agent: { defaultAgent: 'codex', maxConcurrentTasks: 1 },
    } as never);
    vi.spyOn(api, 'listTasks').mockResolvedValue([]);
    vi.spyOn(api, 'getAgentStatus').mockResolvedValue({ codex: { available: false } } as never);

    let resolveStaleChronicle!: (v: ProjectChronicle) => void;
    failSpy.mockImplementationOnce(
      () =>
        new Promise<ProjectChronicle>((resolve) => {
          resolveStaleChronicle = resolve;
        }),
    );
    failSpy.mockResolvedValue(repoBChronicle);

    // Start an in-flight chronicle refresh for repo-a right before switching repo
    let staleRefreshPromise!: Promise<ProjectChronicle | null>;
    await act(async () => {
      staleRefreshPromise = useChronicleStore.getState().loadChronicle(true);
    });
    const callsBeforeSelect = failSpy.mock.calls.length;

    let selectPromise!: Promise<void>;
    await act(async () => {
      selectPromise = useRepoStore.getState().selectRepo('/tmp/repo-b');
    });
    await flush(20);
    // Still awaiting selectRepo -> NO premature extra chronicle fetch triggered for old repo!
    expect(failSpy.mock.calls.length).toBe(callsBeforeSelect);

    // Finish selectRepo -> active repo is now repo-b, chronicle is reset
    await act(async () => {
      resolveSelectRepo(repoBTree);
      await selectPromise;
    });

    // Now the late repo-a response finally resolves -> MUST be discarded!
    await act(async () => {
      resolveStaleChronicle(repoAChronicle);
      await staleRefreshPromise;
    });
    await flush(30);

    // Even if a mismatched response somehow arrives with matching seq, activeRepoPath guard discards it
    failSpy.mockResolvedValueOnce(repoAChronicle);
    await act(async () => {
      const res = await useChronicleStore.getState().loadChronicle(false);
      expect(res).toBeNull();
    });
    expect(useChronicleStore.getState().chronicle?.repoPath).not.toBe('/tmp/repo-a');

    // Load repo-b chronicle cleanly
    failSpy.mockResolvedValueOnce(repoBChronicle);
    await act(async () => {
      await useChronicleStore.getState().loadChronicle(false);
    });
    expect(useChronicleStore.getState().chronicle?.repoPath).toBe('/tmp/repo-b');

    // 3. Cross-window SSE repo:update with different repoHash/repoPath resets chronicle automatically
    const repoCTree = makeRepoTree('/tmp/repo-c', 'hash-c', 'repo-c');
    let resolveRepoC!: (v: ProjectChronicle) => void;
    failSpy.mockImplementationOnce(
      () =>
        new Promise<ProjectChronicle>((resolve) => {
          resolveRepoC = resolve;
        }),
    );
    await act(async () => {
      dispatchServerEvent({ type: 'repo:update', data: repoCTree });
    });
    expect(useRepoStore.getState().repo?.repoPath).toBe('/tmp/repo-c');
    expect(useChronicleStore.getState().chronicle).toBeNull();
    await act(async () => {
      resolveRepoC(makeSimpleChronicle('/tmp/repo-c', 'repo-c'));
      await Promise.resolve();
    });
  });

  it('REQ-016 Part C: 前置(5提交)、同阶段中段、跨阶段中段(128提交)、尾置四类主干折叠胶囊几何零重叠且前置/尾置带主干虚线', async () => {
    const phases: ChroniclePhase[] = [
      { id: 'phase-1', order: 1, title: '阶段一：初始化与核心', goal: '基础', summary: '', nodeIds: [] },
      { id: 'phase-2', order: 2, title: '阶段二：跨阶段演进', goal: '扩展', summary: '', nodeIds: [] },
      { id: 'phase-3', order: 3, title: '阶段三：尾段收口', goal: '打磨', summary: '', nodeIds: [] },
    ];
    const nodes: ChronicleNode[] = [];
    const edges: ChronicleEdge[] = [];

    // 0..4: 5 plain leading commits in phase-1 -> LEADING pill "··· 5 个提交"
    // 5: milestone anchor in phase-1 (fork branch-a)
    // 6..9: 4 plain commits in phase-1 -> INTRA-PHASE MIDDLE pill "··· 4 个提交"
    // 10: milestone anchor in phase-1 (merge branch-a)
    // 11..138: 128 plain commits bridging phase-1 -> phase-2 -> CROSS-PHASE MIDDLE pill "··· 128 个提交"
    // 139: milestone anchor in phase-2 (tagged v1.0.0)
    // 140..145: 6 plain trailing commits in phase-3 -> TRAILING pill "··· 6 个提交"
    const totalTrunk = 146;
    for (let i = 0; i < totalTrunk; i += 1) {
      const phaseId = i <= 10 ? 'phase-1' : i <= 139 ? 'phase-2' : 'phase-3';
      const title =
        i === 139
          ? '正式发布主干基线（v1.0.0）'
          : `常规主干提交 #${i}`;
      const n = makeTrunkNode(i, phaseId, { title });
      nodes.push(n);
      phases.find((p) => p.id === phaseId)!.nodeIds.push(n.id);
      if (i > 0) {
        edges.push({ id: `t:${i - 1}->${i}`, fromId: `trunk:${i - 1}`, toId: `trunk:${i}`, kind: 'trunk' });
      }
    }

    const branchA = makeBranchNode('branch:feat/a', 'phase-1', 'feat/a', '2026-11-06T12:00:00.000Z');
    nodes.push(branchA);
    phases[0].nodeIds.push(branchA.id);
    edges.push({ id: 'f:a', fromId: 'trunk:5', toId: branchA.id, kind: 'fork' });
    edges.push({ id: 'm:a', fromId: branchA.id, toId: 'trunk:10', kind: 'merge' });

    const layout = computeSwimlaneLayout(phases, nodes, edges, 'main', {
      trunkCollapseEnabled: true,
    });

    // Must produce all 4 segments: leading(5), intra-phase middle(4), cross-phase middle(128), trailing(6)
    expect(layout.collapsedSegments.map((s) => ({ kind: s.kind, count: s.segment.count }))).toEqual([
      { kind: 'leading', count: 5 },
      { kind: 'middle', count: 4 },
      { kind: 'middle', count: 128 },
      { kind: 'trailing', count: 6 },
    ]);

    const PILL_HALF_W = 62; // Conservative 124px × 30px bounding box
    const PILL_HALF_H = 15;
    const MIN_CLEARANCE = 12;

    for (const seg of layout.collapsedSegments) {
      const pillLeft = seg.x - PILL_HALF_W;
      const pillRight = seg.x + PILL_HALF_W;
      const pillTop = seg.y - PILL_HALF_H;
      const pillBottom = seg.y + PILL_HALF_H;

      // Never overlaps left lane rail or right canvas edge
      expect(pillLeft).toBeGreaterThanOrEqual(SWIMLANE_LEFT_RAIL + 8);
      expect(pillRight).toBeLessThanOrEqual(layout.width - 8);

      // Zero overlap + >= 12px horizontal clearance with EVERY visible card
      for (const card of layout.nodes) {
        const cardLeft = card.x;
        const cardRight = card.x + SWIMLANE_NODE_W;
        const cardTop = card.y;
        const cardBottom = card.y + SWIMLANE_NODE_H;

        const verticalOverlap = pillBottom > cardTop && pillTop < cardBottom;
        if (!verticalOverlap) continue;

        const horizOverlap = pillRight > cardLeft && pillLeft < cardRight;
        expect(horizOverlap).toBe(false);

        const clearance =
          pillRight <= cardLeft ? cardLeft - pillRight : pillLeft - cardRight;
        expect(clearance).toBeGreaterThanOrEqual(MIN_CLEARANCE);
      }

      // Leading and trailing pills must sit inside their owning phaseBand horizontal interval and expose guide extents
      if (seg.kind === 'leading') {
        const toNode = layout.nodeById.get(seg.segment.toNodeId!)!;
        const band = layout.phaseBands.find((b) => b.phase.id === toNode.node.phaseId)!;
        expect(pillLeft).toBeGreaterThanOrEqual(band.x);
        expect(pillRight).toBeLessThanOrEqual(band.x + band.width);
        expect(seg.lineStartX).toBeDefined();
        expect(seg.lineEndX).toBe(toNode.x);
      } else if (seg.kind === 'trailing') {
        const fromNode = layout.nodeById.get(seg.segment.fromNodeId!)!;
        const band = layout.phaseBands.find((b) => b.phase.id === fromNode.node.phaseId)!;
        expect(pillLeft).toBeGreaterThanOrEqual(band.x);
        expect(pillRight).toBeLessThanOrEqual(band.x + band.width);
        expect(seg.lineStartX).toBe(fromNode.x + SWIMLANE_NODE_W);
        expect(seg.lineEndX).toBeDefined();
      }
    }

    // Verify rendered SVG includes leading & trailing dashed trunk guide lines
    await act(async () => {
      root.render(
        <ChronicleSwimlaneGraph
          baseBranch="main"
          phases={phases}
          nodes={nodes}
          edges={edges}
          selectedNodeId={null}
          trunkCollapseEnabled
          savedCamera={{ x: 0, y: 0, zoom: 0.4 }}
          cameraInitialized
          onSelectNode={() => {}}
        />,
      );
    });
    expect(container.querySelectorAll('[data-trunk-guide-kind="leading"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-trunk-guide-kind="trailing"]')).toHaveLength(1);
  });
});
