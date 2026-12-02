// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import {
  useChronicleStore,
  useCompareStore,
  useRepoStore,
  useTaskStore,
  useUiStore,
} from '../../stores';
import type {
  BranchNode,
  ChronicleEdge,
  ChronicleGranularity,
  ChronicleNode,
  ChroniclePhase,
  ProjectChronicle,
  RepoTreeResponse,
} from '../../types';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import { SettingsModal } from '../settings/SettingsModal';
import { Modal } from '../../ui/Modal';
import { ChronicleDetailDrawer, stripChronicleSectionHeaders } from './ChronicleDetailDrawer';
import { ChronicleStage } from './ChronicleStage';
import { ChronicleSwimlaneGraph } from './ChronicleSwimlaneGraph';
import { chronicleCanvasKey, useChronicleViewStore } from './chronicleViewStore';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function flush(ms = 25): Promise<void> {
  return act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function parseTransformCamera(transform: string): { x: number; y: number; zoom: number } {
  const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(transform);
  if (!m) {
    throw new Error(`Unexpected camera transform: "${transform}"`);
  }
  return {
    x: Number.parseFloat(m[1]),
    y: Number.parseFloat(m[2]),
    zoom: Number.parseFloat(m[3]),
  };
}

function makeBranch(overrides: Partial<BranchNode> = {}): BranchNode {
  return {
    ref: 'main',
    label: 'main',
    sha: '1111111aaaaaaa',
    shortSha: '1111111',
    subject: 'init',
    author: 'dev',
    date: '2026-11-28T00:00:00.000Z',
    relativeDate: '刚刚',
    isWorkingTree: false,
    isCurrent: true,
    isBase: true,
    parentBranch: null,
    mergeBaseSha: null,
    mergeBaseShortSha: null,
    ahead: 0,
    behind: 0,
    aheadOfParent: 0,
    lane: 0,
    colorIndex: 0,
    changedFilesCount: 0,
    changedFrontendFilesCount: 0,
    changedFiles: [],
    recentCommits: [],
    ...overrides,
  };
}

function makeRepoTree(overrides: Partial<RepoTreeResponse> = {}): RepoTreeResponse {
  return {
    repoPath: '/tmp/v030-repo',
    repoHash: 'hash-v030',
    repoName: 'v030-repo',
    baseBranch: 'main',
    currentBranch: 'main',
    framework: 'vite',
    packageManager: 'npm',
    detectedDevCommand: 'npm run dev',
    branches: [makeBranch()],
    instances: {},
    ...overrides,
  };
}

function makeLargeCommitChronicle(trunkCount = 120, branchCount = 26): ProjectChronicle {
  const phases: ChroniclePhase[] = [
    { id: 'p1', order: 1, title: '阶段一', goal: '基础建设', summary: '', nodeIds: [] },
    { id: 'p2', order: 2, title: '阶段二', goal: '核心功能', summary: '', nodeIds: [] },
    { id: 'p3', order: 3, title: '阶段三', goal: '打磨发布', summary: '', nodeIds: [] },
  ];
  const nodes: ChronicleNode[] = [];
  const edges: ChronicleEdge[] = [];
  const baseTs = Date.parse('2026-06-01T00:00:00.000Z');

  for (let i = 0; i < trunkCount; i += 1) {
    const phaseIdx = i < 40 ? 0 : i < 80 ? 1 : 2;
    const sha = `${String(i + 1).padStart(7, '0')}abcdef1234567`.slice(0, 14);
    const id = `trunk:${i}`;
    nodes.push({
      id,
      phaseId: phases[phaseIdx].id,
      ref: 'main',
      title: `主干节点 #${i + 1}${i === 0 || i === trunkCount - 1 ? '（v0.3.0）' : ''}`,
      sha,
      shortSha: sha.slice(0, 7),
      parentRef: 'main',
      mergeBaseSha: sha,
      status: 'trunk',
      timestamp: new Date(baseTs + i * 3600_000).toISOString(),
      requirementOrigin: `主干需求 #${i + 1}`,
      summary: `主干摘要 #${i + 1}`,
      improvements: [],
      impactCategory: 'backend',
      origin: { kind: 'git-static', label: 'Git 记录' },
      evidence: { commitShas: [sha], changedFilesCount: 2 },
    });
    phases[phaseIdx].nodeIds.push(id);
    if (i > 0) {
      edges.push({ id: `t:${i - 1}->${i}`, fromId: `trunk:${i - 1}`, toId: id, kind: 'trunk' });
    }
  }

  for (let b = 0; b < branchCount; b += 1) {
    const forkIdx = Math.min(trunkCount - 2, 2 + b * 4);
    const phaseIdx = forkIdx < 40 ? 0 : forkIdx < 80 ? 1 : 2;
    const sha = `b${String(b + 1).padStart(6, '0')}cafe123456`.slice(0, 14);
    const id = `branch:feat/b-${b + 1}`;
    nodes.push({
      id,
      phaseId: phases[phaseIdx].id,
      ref: `feat/b-${b + 1}`,
      title: `特性分支 #${b + 1}`,
      sha,
      shortSha: sha.slice(0, 7),
      parentRef: 'main',
      mergeBaseSha: nodes[forkIdx].sha,
      status: 'active',
      timestamp: new Date(baseTs + forkIdx * 3600_000 + 1800_000).toISOString(),
      requirementOrigin: `分支需求 #${b + 1}`,
      summary: `分支摘要 #${b + 1}`,
      improvements: [],
      impactCategory: 'frontend',
      origin: { kind: 'agent-chronicle', label: '开发 Agent 历程', agentName: 'Codex' },
      evidence: { commitShas: [sha], changedFilesCount: 3 },
    });
    phases[phaseIdx].nodeIds.push(id);
    edges.push({ id: `f:${b}`, fromId: `trunk:${forkIdx}`, toId: id, kind: 'fork' });
  }

  return {
    granularity: 'commit',
    repoPath: '/tmp/v030-repo',
    repoName: 'v030-repo',
    baseBranch: 'main',
    fingerprint: 'fp-large-146',
    generatedAt: '2026-11-28T10:00:00.000Z',
    cached: false,
    sourceMode: 'agent-first',
    primaryOrigin: 'agent-chronicle',
    aiPowered: false,
    overview: '146 节点大仓库完整提交拓扑。',
    stats: {
      totalPhases: phases.length,
      totalNodes: nodes.length,
      mergedCount: 0,
      activeCount: branchCount,
      agentNativeCount: branchCount,
      branchLensTaskCount: 0,
      aiOrStaticCount: trunkCount,
    },
    phases,
    nodes,
    edges,
    fullMarkdown: '# large',
  };
}

function makeSimpleChronicle(
  granularity: ChronicleGranularity,
  overrides: Partial<ProjectChronicle> = {},
): ProjectChronicle {
  const nodes: ChronicleNode[] = [
    {
      id: `${granularity}:n1`,
      phaseId: 'p1',
      ref: 'main',
      title: `${granularity} 初始节点`,
      sha: 'aaa1111bbbbbbb',
      shortSha: 'aaa1111',
      parentRef: 'main',
      mergeBaseSha: 'aaa1111bbbbbbb',
      status: 'trunk',
      timestamp: '2026-11-20T10:00:00.000Z',
      requirementOrigin: '原始需求：打通基础主干能力',
      hasRecordedRequirement: true,
      summary: `${granularity} 粒度摘要内容`,
      improvements: ['基线初始化'],
      impactCategory: 'fullstack',
      origin: { kind: 'agent-chronicle', label: '开发 Agent 历程', agentName: 'Codex' },
      evidence: { commitShas: ['aaa1111bbbbbbb'], changedFilesCount: 4 },
    },
    {
      id: `${granularity}:n2`,
      phaseId: 'p1',
      ref: 'feat/live-branch',
      title: `${granularity} 迭代节点`,
      sha: 'bbb2222ccccccc',
      shortSha: 'bbb2222',
      parentRef: 'main',
      mergeBaseSha: 'aaa1111bbbbbbb',
      status: 'active',
      timestamp: '2026-11-22T10:00:00.000Z',
      requirementOrigin: '迭代需求：完善交互细节',
      hasRecordedRequirement: true,
      summary: `${granularity} 迭代结论`,
      improvements: ['交互细节完善'],
      impactCategory: 'frontend',
      origin: { kind: 'agent-report', label: '开发 Agent 说明', agentName: 'Claude Code' },
      evidence: {
        commitShas: ['bbb2222ccccccc'],
        changedFilesCount: 3,
        comparePair: { baseRef: 'main', targetRef: 'feat/live-branch' },
      },
    },
  ];
  return {
    granularity,
    repoPath: '/tmp/v030-repo',
    repoName: 'v030-repo',
    baseBranch: 'main',
    fingerprint: `fp-${granularity}`,
    generatedAt: '2026-11-28T10:00:00.000Z',
    cached: false,
    sourceMode: 'agent-first',
    primaryOrigin: 'agent-chronicle',
    aiPowered: false,
    overview: `${granularity} 粒度总览`,
    stats: {
      totalPhases: 1,
      totalNodes: nodes.length,
      mergedCount: 0,
      activeCount: 1,
      agentNativeCount: 2,
      branchLensTaskCount: 0,
      aiOrStaticCount: 0,
    },
    phases: [
      {
        id: 'p1',
        order: 1,
        title: `${granularity} 阶段`,
        goal: '验证粒度切换',
        summary: '',
        nodeIds: nodes.map((n) => n.id),
      },
    ],
    nodes,
    edges: [{ id: `f:${granularity}`, fromId: nodes[0].id, toId: nodes[1].id, kind: 'fork' }],
    fullMarkdown: `# ${granularity}`,
    ...overrides,
  };
}

describe('BranchLens v0.3.0 Chronicle 精修回归（BL-P1-07/08/10 & BL-P2-13/16/17/18）', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({
      mode: 'chronicle',
      theme: 'light',
      visualStyle: 'glass',
      taskPanelOpen: false,
    });
    useRepoStore.setState({
      repo: makeRepoTree(),
    });
    useCompareStore.setState({
      compareBaseRef: null,
      compareTargetRef: null,
      route: '/',
      compareSurface: 'visual',
      codeDiffMode: 'plain',
    });
    useTaskStore.getState().resetTaskState();
    useChronicleStore.getState().resetChronicle();
    useChronicleViewStore.getState().resetAll();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    window.localStorage.clear();
  });

  it('BL-P1-07: 详情抽屉选区条停靠底栏上方（正文零位移）、拖动延迟至抬手提交、放宽选区并自动剥离章节标头', async () => {
    // 1. Pure section header stripping tests
    expect(
      stripChronicleSectionHeaders('01 · 本轮用户需求原文\n请优化大画布默认缩放与划选交互'),
    ).toBe('请优化大画布默认缩放与划选交互');
    expect(
      stripChronicleSectionHeaders('01 · 本轮用户需求原文请优化大画布默认缩放与划选交互'),
    ).toBe('请优化大画布默认缩放与划选交互');
    expect(
      stripChronicleSectionHeaders(
        '01 · 本轮用户需求原文\n需求一\n\n02 · AI 改进结论与说明\n结论一',
      ),
    ).toBe('需求一\n\n结论一');
    expect(stripChronicleSectionHeaders('01 · 本轮用户需求原文')).toBe('');
    expect(stripChronicleSectionHeaders('01 · 修复登录页白屏')).toBe('01 · 修复登录页白屏');

    const reqNode: ChronicleNode = {
      id: 'req:sel-1',
      phaseId: 'p1',
      ref: 'feat/sel',
      title: '优化划选体验',
      sha: 'aaa1111bbbbbbb',
      shortSha: 'aaa1111',
      parentRef: 'main',
      mergeBaseSha: '00000001111111',
      status: 'active',
      timestamp: '2026-11-28T10:00:00.000Z',
      requirementOrigin: '请优化大画布默认缩放与划选交互，避免选区跳动中断。',
      hasRecordedRequirement: true,
      summary: '已将选区条移至底栏正上方并延迟至抬手提交。',
      improvements: ['正文零位移', '自动剥离章节标题'],
      impactCategory: 'frontend',
      origin: { kind: 'agent-chronicle', conversationSource: 'dsh', label: 'DSH 对话' },
      evidence: { commitShas: ['aaa1111bbbbbbb'], changedFilesCount: 2 },
      requirementMeta: {
        turnIndex: 1,
        conversationSource: 'dsh',
        userPrompt: '请优化大画布默认缩放与划选交互，避免选区跳动中断。',
        outcomeSummary: '已将选区条移至底栏正上方并延迟至抬手提交。',
        linkedRefs: ['feat/sel'],
        linkedCommitCount: 1,
      },
    };

    await act(async () => {
      root.render(
        <ChronicleDetailDrawer node={reqNode} baseBranch="main" onClose={() => {}} />,
      );
    });

    const drawer = container.querySelector('[data-testid="chronicle-detail-drawer"]') as HTMLElement;
    const head = drawer.querySelector('.bl-ch-drawer-head') as HTMLElement;
    const body = drawer.querySelector('.bl-ch-drawer-body') as HTMLElement;
    const foot = drawer.querySelector('[data-testid="chronicle-drawer-foot"]') as HTMLElement;
    const headingEl = body.querySelector('.caps') as HTMLElement;
    const reqTextEl = body.querySelector(
      '[data-testid="chronicle-drawer-requirement-text"]',
    ) as HTMLElement;
    expect(headingEl.textContent).toContain('01 · 本轮用户需求原文');

    // Mock selection starting on the "01 · 本轮用户需求原文" heading and ending inside selectable callout
    vi.spyOn(window, 'getSelection').mockReturnValue({
      rangeCount: 1,
      isCollapsed: false,
      toString: () => '01 · 本轮用户需求原文\n请优化大画布默认缩放与划选交互',
      getRangeAt: () =>
        ({
          startContainer: headingEl.firstChild!,
          endContainer: reqTextEl.firstChild!,
          commonAncestorContainer: body,
        }) as unknown as Range,
      removeAllRanges: vi.fn(),
    } as unknown as Selection);

    // 2. While dragging (pointerdown inside body, before pointerup): selectionchange MUST NOT render bar!
    await act(async () => {
      body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(drawer.querySelector('[data-testid="chronicle-selection-bar"]')).toBeNull();

    // 3. On mouseup/pointerup: commits selection, strips chapter heading, and docks bar BELOW body (0px body top shift)
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    const selBar = drawer.querySelector('[data-testid="chronicle-selection-bar"]') as HTMLElement;
    expect(selBar).not.toBeNull();
    expect(selBar.textContent).toContain('请优化大画布默认缩放与划选交互');
    expect(selBar.textContent).not.toContain('01 · 本轮用户需求原文');

    // Verify exact DOM order: head -> body -> selection-bar -> foot (strictly 0px displacement on body top!)
    const children = Array.from(drawer.children);
    expect(children[0]).toBe(head);
    expect(children[1]).toBe(body);
    expect(children[2]).toBe(selBar);
    expect(children[3]).toBe(foot);

    // 4. Clicking outside body & selection bar clears selection bar
    await act(async () => {
      head.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(drawer.querySelector('[data-testid="chronicle-selection-bar"]')).toBeNull();
  });

  it('BL-P1-08: 键盘按 ? / Shift+/ 打开并切换快捷键浮层，输入态隔离，按 Esc 关闭并归还焦点且不误关详情抽屉', async () => {
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(makeSimpleChronicle('branch'));

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    // Select a node so detail drawer is open (to ensure Esc on popover does not close drawer!)
    await act(async () => {
      (container.querySelector('[data-chronicle-node-id="branch:n1"]') as HTMLElement).click();
    });
    await flush();
    expect(container.querySelector('[data-testid="chronicle-detail-drawer"]')).not.toBeNull();

    const viewport = container.querySelector(
      '[data-testid="chronicle-canvas-viewport"]',
    ) as HTMLElement;
    viewport.focus();
    expect(document.activeElement).toBe(viewport);

    // 1. Press "?" -> opens shortcuts popover
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: '?', shiftKey: true, code: 'Slash', bubbles: true }),
      );
    });
    expect(container.querySelector('[data-testid="chronicle-shortcuts-popover"]')).not.toBeNull();

    // 2. Press Esc -> closes popover, restores focus to viewport, and keeps detail drawer open!
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="chronicle-shortcuts-popover"]')).toBeNull();
    expect(document.activeElement).toBe(viewport);
    expect(container.querySelector('[data-testid="chronicle-detail-drawer"]')).not.toBeNull();

    // 3. Press "?" while search input is focused -> MUST NOT open popover
    const searchInput = container.querySelector(
      '[data-testid="chronicle-search-input"]',
    ) as HTMLInputElement;
    searchInput.focus();
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="chronicle-shortcuts-popover"]')).toBeNull();

    // 4. Press Shift+/ (key='/', code='Slash') outside input -> opens popover; pressing "?" again closes it
    searchInput.blur();
    viewport.focus();
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: '/', shiftKey: true, code: 'Slash', bubbles: true }),
      );
    });
    expect(container.querySelector('[data-testid="chronicle-shortcuts-popover"]')).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="chronicle-shortcuts-popover"]')).toBeNull();
  });

  it('BL-P1-10 + BL-P2-13 + BL-P2-17: 146节点默认80%聚焦活跃区、fitAll保留左轨、fitSelected<=115%、centerCurrent与/搜索可读区间、100%防白屏、120主干提示与远景data-locked', async () => {
    const large = makeLargeCommitChronicle(120, 26);
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(large);
    useChronicleStore.setState({ granularity: 'commit' });

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush(50);

    // BL-P2-13: commit granularity with >= 120 trunk nodes shows gentle topbar hint
    const limitHint = container.querySelector('[data-testid="chronicle-trunk-limit-hint"]');
    expect(limitHint).not.toBeNull();
    expect(limitHint?.textContent).toContain('仅展示最近 120 条主干提交');

    const transformEl = container.querySelector(
      '[data-testid="chronicle-canvas-transform"]',
    ) as HTMLElement;

    // REQ-024: Initial landing on 146-node graph is strictly 100% zoom focused on latest node (NOT 20% overview!)
    const initialCam = parseTransformCamera(transformEl.style.transform);
    expect(initialCam.zoom).toBeCloseTo(1, 2);
    expect(container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent).toBe('100%');
    expect(container.querySelectorAll('[data-chronicle-node-id]').length).toBeGreaterThan(0);

    // Clicking "适配全部" zooms out to full overview
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-fit-all"]') as HTMLButtonElement).click();
    });
    await flush();
    const fitAllCam = parseTransformCamera(transformEl.style.transform);
    expect(fitAllCam.zoom).toBeLessThan(0.45);

    // BL-P1-10 (3): Clicking "100%" from low-zoom overview NEVER lands on a 0-card blank screen
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-zoom-pct"]') as HTMLButtonElement).click();
    });
    await flush();
    const zoom100Cam = parseTransformCamera(transformEl.style.transform);
    expect(zoom100Cam.zoom).toBeCloseTo(1, 3);
    expect(container.querySelectorAll('[data-chronicle-node-id]').length).toBeGreaterThan(0);

    // BL-P1-10 (2): From 20% overview, clicking "定位当前" lifts zoom into readable [0.85, 1.15] (95%)
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-fit-all"]') as HTMLButtonElement).click();
    });
    await flush();
    expect(parseTransformCamera(transformEl.style.transform).zoom).toBeLessThan(0.45);
    await act(async () => {
      (
        container.querySelector('[data-testid="chronicle-center-current"]') as HTMLButtonElement
      ).click();
    });
    await flush();
    const centeredCam = parseTransformCamera(transformEl.style.transform);
    expect(centeredCam.zoom).toBeCloseTo(0.95, 2);

    // BL-P1-10 (1): Selecting a single card and clicking "适配选中" caps zoom at <= 115% (never 330%!)
    const visibleCard = container.querySelector('[data-chronicle-node-id]') as HTMLElement;
    await act(async () => {
      visibleCard.click();
    });
    await flush();
    await act(async () => {
      (
        container.querySelector('[data-testid="chronicle-fit-selected"]') as HTMLButtonElement
      ).click();
    });
    await flush();
    const fitSelCam = parseTransformCamera(transformEl.style.transform);
    expect(fitSelCam.zoom).toBeLessThanOrEqual(1.15);
    expect(fitSelCam.zoom).toBeGreaterThanOrEqual(0.75);

    // BL-P1-10 (2): Searching via "/" from 20% overview brings zoom cleanly into [0.85, 1.15]
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-fit-all"]') as HTMLButtonElement).click();
    });
    await flush();
    const searchInput = container.querySelector(
      '[data-testid="chronicle-search-input"]',
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput, '特性分支 #1');
    });
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush();
    const searchCam = parseTransformCamera(transformEl.style.transform);
    expect(searchCam.zoom).toBeGreaterThanOrEqual(0.85);
    expect(searchCam.zoom).toBeLessThanOrEqual(1.15);

    // BL-P2-17: fitAll includes SWIMLANE_LEFT_RAIL (x=0..114) so left rail labels are NEVER clipped (< 0px)
    const railBox = document.createElement('div');
    document.body.appendChild(railBox);
    const railRoot = createRoot(railBox);
    const mediumGraph = makeLargeCommitChronicle(6, 2);
    await act(async () => {
      railRoot.render(
        <ChronicleSwimlaneGraph
          repoKey="fit-left-rail-check"
          baseBranch="main"
          phases={mediumGraph.phases}
          nodes={mediumGraph.nodes}
          edges={mediumGraph.edges}
          selectedNodeId={null}
          trunkCollapseEnabled={false}
          onSelectNode={() => {}}
        />,
      );
    });
    await act(async () => {
      (railBox.querySelector('[data-testid="chronicle-fit-all"]') as HTMLButtonElement).click();
    });
    const railFitCam = parseTransformCamera(
      (railBox.querySelector('[data-testid="chronicle-canvas-transform"]') as HTMLElement).style
        .transform,
    );
    expect(railFitCam.zoom).toBeGreaterThan(0.2);
    expect(railFitCam.zoom).toBeLessThan(1);
    // World x=0 (left edge of lane rail `main`/`01`/`02`) maps to screen x = railFitCam.x >= 40px (unclipped!)
    expect(railFitCam.x).toBeGreaterThanOrEqual(40);
    await act(async () => {
      railRoot.unmount();
    });
    railBox.remove();

    // BL-P2-17: Overview short card emits consistent data-locked="true"/"false"
    const ovBox = document.createElement('div');
    document.body.appendChild(ovBox);
    const ovRoot = createRoot(ovBox);
    const simple = makeSimpleChronicle('branch');
    await act(async () => {
      ovRoot.render(
        <ChronicleSwimlaneGraph
          repoKey="ov-lock-check"
          baseBranch="main"
          phases={simple.phases}
          nodes={simple.nodes}
          edges={simple.edges}
          selectedNodeId={null}
          lockedPositions={{ 'branch:n1': { x: 200, y: 120 } }}
          savedCamera={{ x: 0, y: 0, zoom: 0.4 }}
          cameraInitialized
          onSelectNode={() => {}}
        />,
      );
    });
    const lockedOv = ovBox.querySelector('[data-chronicle-node-id="branch:n1"]') as HTMLElement;
    const unlockedOv = ovBox.querySelector('[data-chronicle-node-id="branch:n2"]') as HTMLElement;
    expect(lockedOv.getAttribute('data-overview-card')).toBe('true');
    expect(lockedOv.getAttribute('data-locked')).toBe('true');
    expect(unlockedOv.getAttribute('data-overview-card')).toBe('true');
    expect(unlockedOv.getAttribute('data-locked')).toBe('false');
    await act(async () => {
      ovRoot.unmount();
    });
    ovBox.remove();
  });

  it('BL-P2-16: 切仓留在 chronicle 自动清旧态并重拉新仓；三粒度切换保留旧画布加轻量顶部 loading 且命中内存缓存瞬切', async () => {
    let resolveSlowReq!: (val: ProjectChronicle) => void;
    let resolveSlowBranchRevalidate!: (val: ProjectChronicle) => void;
    let branchCalls = 0;

    const getSpy = vi
      .spyOn(api, 'getProjectChronicle')
      .mockImplementation(async (_refresh?: boolean, g: ChronicleGranularity = 'branch') => {
        if (useRepoStore.getState().repo?.repoPath === '/tmp/v030-repo-2') {
          return makeSimpleChronicle(g, {
            repoPath: '/tmp/v030-repo-2',
            repoName: 'v030-repo-2',
            overview: '新仓库历程已就绪',
          });
        }
        if (g === 'branch') {
          branchCalls += 1;
          if (branchCalls === 1) return makeSimpleChronicle('branch');
          return new Promise<ProjectChronicle>((resolve) => {
            resolveSlowBranchRevalidate = resolve;
          });
        }
        if (g === 'requirement') {
          return new Promise<ProjectChronicle>((resolve) => {
            resolveSlowReq = resolve;
          });
        }
        return makeSimpleChronicle('commit');
      });

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    // Branch loaded & cached
    expect(container.querySelector('[data-chronicle-node-id="branch:n1"]')).not.toBeNull();

    // 1. Switch branch -> requirement (cache miss, slow request):
    //    Old branch canvas MUST remain visible (no blank screen!) + top loading bar shown!
    await act(async () => {
      (
        container.querySelector('[data-testid="chronicle-granularity-requirement"]') as HTMLButtonElement
      ).click();
    });
    expect(container.querySelector('[data-testid="chronicle-granularity-loading"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="chronicle-swimlane-view"]')).not.toBeNull();
    expect(container.querySelector('[data-chronicle-node-id="branch:n1"]')).not.toBeNull();

    // Resolve requirement -> requirement cards appear
    await act(async () => {
      resolveSlowReq(makeSimpleChronicle('requirement'));
    });
    await flush();
    expect(container.querySelector('[data-chronicle-node-id="requirement:n1"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="chronicle-granularity-loading"]')).toBeNull();

    // 2. Switch requirement -> branch (cache HIT, even while background revalidate is pending!):
    //    Branch cards render IMMEDIATELY from memory cache with zero blank flash!
    await act(async () => {
      (
        container.querySelector('[data-testid="chronicle-granularity-branch"]') as HTMLButtonElement
      ).click();
    });
    expect(container.querySelector('[data-chronicle-node-id="branch:n1"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="chronicle-granularity-loading"]')).not.toBeNull();

    // Finish background revalidation cleanly
    await act(async () => {
      resolveSlowBranchRevalidate(makeSimpleChronicle('branch'));
    });
    await flush();
    expect(container.querySelector('[data-testid="chronicle-granularity-loading"]')).toBeNull();

    // 3. Open detail drawer on repo 1, then switch to repo 2 while staying in chronicle mode!
    await act(async () => {
      (container.querySelector('[data-chronicle-node-id="branch:n1"]') as HTMLElement).click();
    });
    await flush();
    expect(container.querySelector('[data-testid="chronicle-detail-drawer"]')).not.toBeNull();

    vi.spyOn(api, 'selectRepo').mockResolvedValueOnce(
      makeRepoTree({
        repoPath: '/tmp/v030-repo-2',
        repoHash: 'hash-v030-2',
        repoName: 'v030-repo-2',
      }),
    );
    vi.spyOn(api, 'getConfig').mockResolvedValueOnce({
      sessionSources: createDefaultSessionSources(),
      sessionSourceStatuses: createDefaultSessionSourceStatuses(),
      activeRepoPath: '/tmp/v030-repo-2',
      recentRepos: [],
      repoConfig: {},
      ai: {
        provider: 'none',
        baseUrl: '',
        model: '',
        hasApiKey: false,
        apiKeyMasked: '',
        autoAnalyzeNewBranches: false,
        autoPreloadAi: false,
      },
      chromePath: null,
    });
    vi.spyOn(api, 'listTasks').mockResolvedValue([]);
    vi.spyOn(api, 'getAgentStatus').mockResolvedValue({ codex: { installed: false } } as never);

    await act(async () => {
      await useRepoStore.getState().selectRepo('/tmp/v030-repo-2');
    });
    await flush(50);

    // Stayed in chronicle mode, cleared old drawer selection, and fetched repo 2 chronicle!
    expect(useUiStore.getState().mode).toBe('chronicle');
    expect(container.querySelector('[data-testid="chronicle-detail-drawer"]')).toBeNull();
    expect(container.textContent).toContain('v030-repo-2 · PROJECT CHRONICLE');
    expect(container.textContent).toContain('新仓库历程已就绪');
    expect(getSpy).toHaveBeenCalled();
  });

  it('BL-P2-18: 对话节点无独立 SHA 但关联分支仍有效时，不展示「历史分支与提交已不可用」并支持直达代码差异/AI对比', async () => {
    useRepoStore.setState({
      repo: makeRepoTree({
        branches: [
          makeBranch({ ref: 'main', isBase: true, sha: '1111111aaaaaaa', shortSha: '1111111' }),
          makeBranch({
            ref: 'feat/live-conv',
            label: 'feat/live-conv',
            isBase: false,
            isCurrent: false,
            parentBranch: 'main',
            sha: 'eee9999fffffff',
            shortSha: 'eee9999',
          }),
        ],
      }),
    });
    const targetsSpy = vi.spyOn(api, 'getCompareTargets').mockResolvedValue({
      baseRef: 'main',
      targetRef: 'feat/live-conv',
      recommendedRoute: '/',
      targets: [],
      hasSavedSession: false,
    });

    const liveBranchConvNode: ChronicleNode = {
      id: 'req:live-1',
      phaseId: 'p1',
      ref: 'feat/live-conv',
      title: '重构搜索与快捷键体验',
      sha: '',
      shortSha: '',
      parentRef: 'main',
      mergeBaseSha: '',
      status: 'active',
      timestamp: '2026-11-28T08:00:00.000Z',
      requirementOrigin: '请优化快捷键与搜索跳转缩放。',
      hasRecordedRequirement: true,
      summary: '在 feat/live-conv 分支上持续推进，尚未归档独立提交锚点。',
      improvements: ['补充 ? 快捷键'],
      impactCategory: 'frontend',
      origin: { kind: 'agent-chronicle', conversationSource: 'dsh', label: 'DSH 对话' },
      evidence: { commitShas: [], changedFilesCount: 0 },
      requirementMeta: {
        turnIndex: 1,
        conversationSource: 'dsh',
        userPrompt: '请优化快捷键与搜索跳转缩放。',
        linkedRefs: ['feat/live-conv'],
        linkedCommitCount: 0,
      },
    };

    await act(async () => {
      root.render(
        <ChronicleDetailDrawer node={liveBranchConvNode} baseBranch="main" onClose={() => {}} />,
      );
    });

    const drawer = container.querySelector('[data-testid="chronicle-detail-drawer"]') as HTMLElement;
    expect(drawer.textContent).not.toContain('历史分支与提交已不可用');

    // Expand tech details -> still never shows unavailable error, shows live branch coordinate card!
    const techToggle = drawer.querySelector(
      '[data-testid="chronicle-tech-details-toggle"]',
    ) as HTMLButtonElement;
    if (techToggle.getAttribute('aria-expanded') === 'false') {
      await act(async () => {
        techToggle.click();
      });
    }
    expect(drawer.textContent).not.toContain('历史分支与提交已不可用');
    const liveCoord = drawer.querySelector('[data-testid="chronicle-live-branch-coord"]');
    expect(liveCoord).not.toBeNull();
    expect(liveCoord?.textContent).toContain('feat/live-conv');
    expect(liveCoord?.textContent).toContain('eee9999');

    // Footer exposes both "代码差异" and "AI 对比" wired to main -> feat/live-conv
    const codeDiffBtn = drawer.querySelector(
      '[data-testid="chronicle-goto-code-diff"]',
    ) as HTMLButtonElement;
    const plainDiffBtn = drawer.querySelector(
      '[data-testid="chronicle-goto-plain-diff"]',
    ) as HTMLButtonElement;
    expect(codeDiffBtn).not.toBeNull();
    expect(plainDiffBtn).not.toBeNull();

    await act(async () => {
      codeDiffBtn.click();
    });
    expect(useCompareStore.getState().compareBaseRef).toBe('main');
    expect(useCompareStore.getState().compareTargetRef).toBe('feat/live-conv');
    expect(useCompareStore.getState().codeDiffMode).toBe('code');
    expect(useUiStore.getState().mode).toBe('compare');
    expect(targetsSpy).toHaveBeenCalledWith('main', 'feat/live-conv');

    await act(async () => {
      plainDiffBtn.click();
    });
    expect(useCompareStore.getState().codeDiffMode).toBe('plain');

    // Contrast: when linked branch no longer exists in repo.branches, still honestly shows unavailable
    const deletedBranchConvNode: ChronicleNode = {
      ...liveBranchConvNode,
      id: 'req:gone-2',
      ref: 'feat/deleted-branch',
      requirementMeta: {
        ...liveBranchConvNode.requirementMeta!,
        linkedRefs: ['feat/deleted-branch'],
      },
    };
    await act(async () => {
      root.render(
        <ChronicleDetailDrawer
          key="req:gone-2"
          node={deletedBranchConvNode}
          baseBranch="main"
          onClose={() => {}}
        />,
      );
    });
    expect(container.textContent).toContain('历史分支与提交已不可用');
    expect(container.querySelector('[data-testid="chronicle-goto-code-diff"]')).toBeNull();
  });

  it('BL-QA-19 & BL-QA-20: 上层模态框（SettingsModal / Modal）打开时阻断 / 与 ? 快捷键，且单次 Esc 仅关弹窗不关底层详情抽屉', async () => {
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(makeSimpleChronicle('branch'));
    vi.spyOn(api, 'getDoctor').mockResolvedValue({
      platform: 'darwin',
      version: '0.3.0',
      cwd: '/tmp/v030-repo',
      cwdIsGitRepo: true,
      cwdRepoPath: '/tmp/v030-repo',
      activeRepoPath: '/tmp/v030-repo',
      checks: [],
    });
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ok: true,
      name: 'branch-lens',
      version: '0.3.0',
      pid: 1,
      port: 4950,
      startedAt: '2026-11-28T00:00:00Z',
      dataHome: '/tmp/.branch-lens',
      activeRepoPath: '/tmp/v030-repo',
      apiLevel: 1,
      host: 'browser',
    });
    vi.spyOn(api, 'getCodexSessions').mockResolvedValue({
      available: true,
      codexHome: '/tmp/.codex',
      repoPath: '/tmp/v030-repo',
      matchedProjects: [],
      allProjects: [],
      sessions: [],
    });
    useRepoStore.setState({
      config: {
        sessionSources: createDefaultSessionSources(),
        sessionSourceStatuses: createDefaultSessionSourceStatuses(),
        activeRepoPath: '/tmp/v030-repo',
        recentRepos: [],
        repoConfig: {},
        ai: {
          provider: 'gemini',
          baseUrl: 'https://generativelanguage.googleapis.com',
          model: 'gemini-2.5-flash',
          hasApiKey: false,
          apiKeyMasked: '',
          autoAnalyzeNewBranches: true,
          autoPreloadAi: true,
        },
        chromePath: null,
      },
    });
    useUiStore.setState({ settingsOpen: false, settingsTab: 'env' });

    let modalOpen = false;
    const rerenderWithModal = async (openModal: boolean) => {
      modalOpen = openModal;
      await act(async () => {
        root.render(
          <>
            <ChronicleStage />
            <SettingsModal />
            <Modal
              open={modalOpen}
              title="派发任务测试弹窗"
              onClose={() => {
                void rerenderWithModal(false);
              }}
            >
              <div>弹窗内容</div>
            </Modal>
          </>,
        );
      });
    };

    await rerenderWithModal(false);
    await flush();

    // 1. 打开底层详情抽屉
    await act(async () => {
      (container.querySelector('[data-chronicle-node-id="branch:n1"]') as HTMLElement).click();
    });
    await flush();
    expect(container.querySelector('[data-testid="chronicle-detail-drawer"]')).not.toBeNull();

    // 2. 打开 SettingsModal -> 按 ? 和 / 绝不能穿透打开快捷键浮层或抢焦搜索框
    await act(async () => {
      useUiStore.setState({ settingsOpen: true, settingsTab: 'env' });
    });
    await flush();
    expect(container.querySelector('.bl-modal[role="dialog"][aria-modal="true"]')).not.toBeNull();

    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: '?', shiftKey: true, code: 'Slash', bubbles: true, cancelable: true }),
      );
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: '/', code: 'Slash', bubbles: true, cancelable: true }),
      );
    });
    expect(container.querySelector('[data-testid="chronicle-shortcuts-popover"]')).toBeNull();
    expect(document.activeElement).not.toBe(
      container.querySelector('[data-testid="chronicle-search-input"]'),
    );

    // 3. 单次 Esc -> 仅关闭 SettingsModal，底层 ChronicleDetailDrawer 保持打开！
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await flush();
    expect(useUiStore.getState().settingsOpen).toBe(false);
    expect(container.querySelector('[data-testid="chronicle-detail-drawer"]')).not.toBeNull();

    // 4. 打开通用 Modal -> 按 / 与 ? 同样被阻断，单次 Esc 仅关 Modal 不关底层详情抽屉
    await rerenderWithModal(true);
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: '?', shiftKey: true, code: 'Slash', bubbles: true, cancelable: true }),
      );
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: '/', code: 'Slash', bubbles: true, cancelable: true }),
      );
    });
    expect(container.querySelector('[data-testid="chronicle-shortcuts-popover"]')).toBeNull();
    expect(document.activeElement).not.toBe(
      container.querySelector('[data-testid="chronicle-search-input"]'),
    );

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await flush();
    expect(modalOpen).toBe(false);
    expect(container.querySelector('[data-testid="chronicle-detail-drawer"]')).not.toBeNull();

    // 5. 此时无上层弹窗，再次按 Esc 正常关闭详情抽屉
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await flush();
    expect(container.querySelector('[data-testid="chronicle-detail-drawer"]')).toBeNull();
  });

  it('BL-QA-30: 复制 Markdown 提示定时器在重复触发与组件卸载时正确清理', async () => {
    vi.useFakeTimers();
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(makeSimpleChronicle('branch'));

    try {
      await act(async () => {
        root.render(<ChronicleStage />);
        await Promise.resolve();
      });

      const moreBtn = container.querySelector('[data-testid="chronicle-more-menu-btn"]') as HTMLButtonElement;
      await act(async () => {
        moreBtn.click();
      });
      const copyBtn = container.querySelector('[data-testid="chronicle-copy-md-btn"]') as HTMLButtonElement;

      // 连续两次点击复制：第二次应先清理第一次未到期的定时器
      await act(async () => {
        copyBtn.click();
        await Promise.resolve();
      });
      expect(container.querySelector('[data-testid="chronicle-copy-toast"]')?.textContent).toContain('已复制');

      const clearsBeforeRepeat = clearTimeoutSpy.mock.calls.length;
      await act(async () => {
        copyBtn.click();
        await Promise.resolve();
      });
      expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(clearsBeforeRepeat);

      // 卸载组件应清理仍在等待中的复制反馈定时器，推进计时不报卸载后更新告警
      const clearsBeforeUnmount = clearTimeoutSpy.mock.calls.length;
      await act(async () => {
        root.unmount();
      });
      expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(clearsBeforeUnmount);

      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      // Re-create root so afterEach unmount stays clean
      root = createRoot(container);
    } finally {
      vi.useRealTimers();
    }
  });
});
