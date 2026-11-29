// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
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
import type { ChronicleNode, ProjectChronicle } from '../../types';
import { ChronicleStage } from './ChronicleStage';
import { ChronicleSwimlaneGraph } from './ChronicleSwimlaneGraph';
import { chronicleCanvasKey, useChronicleViewStore } from './chronicleViewStore';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function flush(ms = 20): Promise<void> {
  return act(async () => {
    await new Promise((r) => setTimeout(r, ms));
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

function makeBenchmarkChronicle(overrides: Partial<ProjectChronicle> = {}): ProjectChronicle {
  const nodes: ChronicleNode[] = [
    {
      id: 'trunk:t0',
      phaseId: 'p1',
      title: '初始化项目骨架与开发脚手架',
      rawTitle: 'chore(init): bootstrap project workspace',
      ref: 'main',
      parentRef: 'main',
      sha: '1000000aaaaaaa',
      shortSha: '1000000',
      mergeBaseSha: '1000000aaaaaaa',
      timestamp: '2026-11-01T10:00:00Z',
      status: 'trunk',
      impactCategory: 'config',
      requirementOrigin: '',
      summary: '搭建前后端基础工程结构、构建流水线与本地启动命令。',
      improvements: ['配置 TypeScript 严格模式', '打通 Vite 与服务端联调入口'],
      origin: { kind: 'git-static', label: 'Git 记录' },
      evidence: {
        changedFilesCount: 8,
        changedFiles: ['package.json', 'tsconfig.json', 'server/index.ts'],
        commitShas: ['1000000aaaaaaa'],
        commitMessages: ['chore(init): bootstrap project workspace'],
      },
    },
    {
      id: 'trunk:t1',
      phaseId: 'p1',
      title: '补充常规样式变量与排版规范',
      rawTitle: 'style: adjust base css tokens',
      ref: 'main',
      parentRef: 'main',
      sha: '1111111bbbbbbb',
      shortSha: '1111111',
      mergeBaseSha: '1000000aaaaaaa',
      timestamp: '2026-11-02T10:00:00Z',
      status: 'trunk',
      impactCategory: 'frontend',
      requirementOrigin: '',
      summary: '整理常规主题变量与字体间距。',
      improvements: ['统一玻璃与图纸主题色彩 token'],
      origin: { kind: 'git-static', label: 'Git 记录' },
      evidence: {
        changedFilesCount: 2,
        changedFiles: ['web/src/styles/tokens.css'],
        commitShas: ['1111111bbbbbbb'],
        commitMessages: ['style: adjust base css tokens'],
      },
    },
    {
      id: 'trunk:t2',
      phaseId: 'p1',
      title: '隐藏主干提交：修复构建缓存键',
      rawTitle: 'fix(build): normalize cache key hash',
      ref: 'main',
      parentRef: 'main',
      sha: '2222222ccccccc',
      shortSha: '2222222',
      mergeBaseSha: '1111111bbbbbbb',
      timestamp: '2026-11-03T10:00:00Z',
      status: 'trunk',
      impactCategory: 'config',
      requirementOrigin: '',
      summary: '修复增量构建缓存路径哈希不一致问题。',
      improvements: ['规范跨平台路径分隔符'],
      origin: { kind: 'git-static', label: 'Git 记录' },
      evidence: {
        changedFilesCount: 1,
        changedFiles: ['scripts/build.mjs'],
        commitShas: ['2222222ccccccc'],
        commitMessages: ['fix(build): normalize cache key hash'],
      },
    },
    {
      id: 'trunk:t3',
      phaseId: 'p2',
      title: '完成画布性能重构与虚拟化主线',
      rawTitle: 'feat(REQ-014): 60fps canvas virtualization',
      ref: 'main',
      parentRef: 'main',
      sha: '3333333ddddddd',
      shortSha: '3333333',
      mergeBaseSha: '2222222ccccccc',
      timestamp: '2026-11-05T10:00:00Z',
      status: 'trunk',
      impactCategory: 'frontend',
      requirementOrigin: 'REQ-014 要求画布平移缩放保持 60fps 且消除高频重渲染。',
      summary: '引入 ref 驱动相机热路径与固定视口 SVG 同步变换。',
      improvements: ['零高频 React 状态更新', '分区域虚拟化裁剪'],
      origin: { kind: 'agent-chronicle', label: 'Claude Code', agentName: 'Claude Code' },
      evidence: {
        changedFilesCount: 6,
        changedFiles: ['web/src/features/chronicle/useCanvasCamera.ts'],
        commitShas: ['3333333ddddddd'],
        commitMessages: ['feat(REQ-014): 60fps canvas virtualization'],
        comparePair: { baseRef: '2222222ccccccc', targetRef: 'main' },
      },
    },
    {
      id: 'branch:feat/search-parent',
      phaseId: 'p2',
      title: '构建工作台顶部控制栏重构方案',
      rawTitle: 'feat(REQ-018): slim header layout',
      ref: 'feat/search-parent',
      parentRef: 'main',
      sha: '4444444eeeeeee',
      shortSha: '4444444',
      mergeBaseSha: '3333333ddddddd',
      timestamp: '2026-11-06T10:00:00Z',
      status: 'active',
      impactCategory: 'frontend',
      requirementOrigin: '',
      summary: '将原三层顶栏重构为双行紧凑结构，并把低频操作收敛进更多菜单。',
      improvements: ['释放主画布首屏垂直空间', '统一工具栏与筛选器行高'],
      origin: { kind: 'git-static', label: 'Git 记录' },
      evidence: {
        changedFilesCount: 5,
        changedFiles: ['web/src/features/chronicle/ChronicleStage.tsx', 'web/src/styles/features/chronicle.css'],
        commitShas: ['4444444eeeeeee', '4444445eeeeeee'],
        commitMessages: ['feat(REQ-018): slim header layout', 'style: tighten toolbar spacing'],
        comparePair: { baseRef: '3333333ddddddd', targetRef: 'feat/search-parent' },
        taskId: 'task-18',
        taskStatus: 'done',
      },
    },
    {
      id: 'branch:feat/search-leaf',
      phaseId: 'p2',
      title: '实现节点搜索定位与快捷键浮层',
      rawTitle: 'feat(REQ-018-leaf): quick node search & shortcuts',
      ref: 'feat/search-leaf',
      parentRef: 'feat/search-parent',
      sha: '5555555fffffff',
      shortSha: '5555555',
      mergeBaseSha: '4444444eeeeeee',
      timestamp: '2026-11-07T10:00:00Z',
      status: 'active',
      impactCategory: 'frontend',
      requirementOrigin: 'REQ-018 支持在大型演进图中快速搜索并定位被折叠分支内的节点。',
      summary: '新增 / 快速搜索框、自动展开折叠祖先与右下角快捷键浮层。',
      improvements: ['Enter 自动展开遮蔽分支并居中', 'Esc 恢复搜索前相机'],
      origin: { kind: 'branch-lens-task', label: 'BranchLens 任务' },
      evidence: {
        changedFilesCount: 3,
        changedFiles: ['web/src/features/chronicle/ChronicleStage.tsx'],
        commitShas: ['5555555fffffff'],
        commitMessages: ['feat(REQ-018-leaf): quick node search & shortcuts'],
        comparePair: { baseRef: '4444444eeeeeee', targetRef: 'feat/search-leaf' },
      },
    },
  ];

  return {
    repoPath: '/tmp/bench-repo',
    repoName: 'bench-repo',
    baseBranch: 'main',
    fingerprint: 'bench-fp-18',
    cached: false,
    granularity: 'branch',
    generatedAt: '2026-11-28T12:00:00Z',
    sourceMode: 'agent-first',
    aiPowered: false,
    primaryOrigin: 'git-static',
    agentChronicleSource: 'http',
    overview: 'bench-repo 演进历程总览：从骨架搭建到 60fps 画布与交互升级。',
    stats: {
      totalPhases: 2,
      totalNodes: nodes.length,
      mergedCount: 0,
      activeCount: 2,
      agentNativeCount: 1,
      branchLensTaskCount: 1,
      aiOrStaticCount: 4,
    },
    phases: [
      {
        id: 'p1',
        order: 1,
        title: '阶段一：工程奠基',
        goal: '搭建基础脚手架与样式系统',
        summary: '完成起步基础设施',
        nodeIds: ['trunk:t0', 'trunk:t1', 'trunk:t2'],
      },
      {
        id: 'p2',
        order: 2,
        title: '阶段二：画布与体验升级',
        goal: '对齐标杆交互并降低视觉噪声',
        summary: '完成虚拟化、抽屉避让与快速搜索',
        nodeIds: ['trunk:t3', 'branch:feat/search-parent', 'branch:feat/search-leaf'],
      },
    ],
    nodes,
    edges: [
      { id: 'e0', fromId: 'trunk:t0', toId: 'trunk:t1', kind: 'trunk' },
      { id: 'e1', fromId: 'trunk:t1', toId: 'trunk:t2', kind: 'trunk' },
      { id: 'e2', fromId: 'trunk:t2', toId: 'trunk:t3', kind: 'trunk' },
      { id: 'e3', fromId: 'trunk:t3', toId: 'branch:feat/search-parent', kind: 'fork' },
      {
        id: 'e4',
        fromId: 'branch:feat/search-parent',
        toId: 'branch:feat/search-leaf',
        kind: 'fork',
      },
    ],
    fullMarkdown: '# bench-repo Chronicle\n\n- Benchmark upgrade export',
    ...overrides,
  };
}

describe('REQ-018 Stage 2 Benchmark Upgrades (P0-2 & P1-3 ~ P1-6)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({
      mode: 'chronicle',
      taskPanelOpen: false,
    });
    useRepoStore.setState({
      repo: {
        repoPath: '/tmp/bench-repo',
        repoHash: 'bench-hash-18',
        repoName: 'bench-repo',
        baseBranch: 'main',
        currentBranch: 'main',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: [],
        instances: {},
      },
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
    window.localStorage.clear();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('P0-2: 抽屉打开时遮挡卡执行最小水平平移且 zoom 严格不变；未遮挡卡零位移；关抽屉按是否手动平移决定恢复', async () => {
    const fixture = makeBenchmarkChronicle();
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(fixture);

    // Preset camera at zoom=1, x=-80, y=0 so leftmost node (x≈134 -> screen 54..286) is fully inside [24, 956]
    // and branch:feat/search-parent sits inside 1440px viewport when drawer is closed, then occluded when 460px drawer opens!
    const branchKey = chronicleCanvasKey('bench-hash-18', 'branch');
    useChronicleViewStore.getState().ensureRepo(branchKey, 'swimlane');
    useChronicleViewStore.getState().setCamera(branchKey, { x: -80, y: 0, zoom: 1 }, true);

    // Mock viewport geometry before mount so initial region virtualization spans 1440px
    const origGetBCR = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute('data-testid') === 'chronicle-canvas-viewport') {
        const hasDrawer = Boolean(container.querySelector('.bl-ch-drawer'));
        const width = hasDrawer ? 980 : 1440;
        return {
          left: 0,
          top: 140,
          right: width,
          bottom: 900,
          width,
          height: 760,
          x: 0,
          y: 140,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return origGetBCR.call(this);
    });

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    const transformEl = container.querySelector(
      '[data-testid="chronicle-canvas-transform"]',
    ) as HTMLElement;

    // 1. Leftmost card (trunk:t0) is already completely visible inside [24, 956] -> ZERO pan!
    const camBeforeLeft = parseTransformCamera(transformEl.style.transform);
    expect(camBeforeLeft).toEqual({ x: -80, y: 0, zoom: 1 });

    await act(async () => {
      (container.querySelector('[data-chronicle-node-id="trunk:t0"]') as HTMLElement).click();
    });
    await flush();
    expect(container.querySelector('[data-testid="chronicle-detail-drawer"]')).not.toBeNull();
    const camAfterLeft = parseTransformCamera(transformEl.style.transform);
    expect(camAfterLeft.x).toBeCloseTo(camBeforeLeft.x, 4);
    expect(camAfterLeft.y).toBeCloseTo(camBeforeLeft.y, 4);
    expect(camAfterLeft.zoom).toBeCloseTo(1, 6);

    // Close drawer
    await act(async () => {
      (container.querySelector('button[aria-label="关闭溯源详情"]') as HTMLButtonElement).click();
    });
    await flush();
    expect(container.querySelector('[data-testid="chronicle-detail-drawer"]')).toBeNull();

    // 2. Right-side branch card sits inside 1440px viewport but beyond 956px drawer boundary -> minimum horizontal pan, zoom strictly unchanged!
    const rightCard = container.querySelector(
      '[data-chronicle-node-id="branch:feat/search-parent"]',
    ) as HTMLElement;
    expect(rightCard).not.toBeNull();
    const cardWorldX = Number.parseFloat(rightCard.style.left);
    const cardWorldW = Number.parseFloat(rightCard.style.width);
    expect(camBeforeLeft.x + cardWorldX + cardWorldW).toBeGreaterThan(956);

    await act(async () => {
      rightCard.click();
    });
    await flush();

    const camAfterRight = parseTransformCamera(transformEl.style.transform);
    expect(camAfterRight.zoom).toBeCloseTo(1, 6);
    expect(camAfterRight.x).toBeLessThan(camBeforeLeft.x);
    // Card right edge sits cleanly at safeRight = 980 - 24 = 956 (minimum necessary pan)
    const rightCardScreenRight = camAfterRight.x + cardWorldX + cardWorldW;
    expect(rightCardScreenRight).toBeCloseTo(956, 1);

    // Switch A -> B while drawer stays open: preDrawerCamera stays {-80, 0, 1}
    await act(async () => {
      (container.querySelector('[data-chronicle-node-id="trunk:t3"]') as HTMLElement).click();
    });
    await flush();

    // Close drawer without manual canvas movement -> gracefully restores original {-80, 0, 1}!
    await act(async () => {
      (container.querySelector('button[aria-label="关闭溯源详情"]') as HTMLButtonElement).click();
    });
    await flush();
    const camRestored = parseTransformCamera(transformEl.style.transform);
    expect(camRestored.x).toBeCloseTo(-80, 4);
    expect(camRestored.y).toBeCloseTo(0, 4);
    expect(camRestored.zoom).toBeCloseTo(1, 6);

    // 3. Re-open right-side card, then manually zoom in while drawer is open -> closing drawer preserves user camera!
    await act(async () => {
      (
        container.querySelector('[data-chronicle-node-id="branch:feat/search-parent"]') as HTMLElement
      ).click();
    });
    await flush();

    await act(async () => {
      (container.querySelector('[data-testid="chronicle-zoom-in"]') as HTMLButtonElement).click();
    });
    await flush();
    const camAfterManualMove = parseTransformCamera(transformEl.style.transform);
    expect(camAfterManualMove.zoom).toBeCloseTo(1.2, 4);

    await act(async () => {
      (container.querySelector('button[aria-label="关闭溯源详情"]') as HTMLButtonElement).click();
    });
    await flush();
    const camAfterCloseMoved = parseTransformCamera(transformEl.style.transform);
    expect(camAfterCloseMoved.x).toBeCloseTo(camAfterManualMove.x, 3);
    expect(camAfterCloseMoved.y).toBeCloseTo(camAfterManualMove.y, 3);
    expect(camAfterCloseMoved.zoom).toBeCloseTo(camAfterManualMove.zoom, 4);
  });

  it('P1-3: ⋯ 更多菜单承载低频操作，支持点击外部与 Esc 关闭', async () => {
    const fixture = makeBenchmarkChronicle({ agentChronicleSource: 'http' });
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(fixture);

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    // Closed by default
    expect(container.querySelector('[data-testid="chronicle-more-menu"]')).toBeNull();

    // Open menu and verify all moved items exist
    const moreBtn = container.querySelector(
      '[data-testid="chronicle-more-menu-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      moreBtn.click();
    });
    const menu = container.querySelector('[data-testid="chronicle-more-menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.querySelector('[data-testid="chronicle-auto-arrange-btn"]')).not.toBeNull();
    expect(menu.querySelector('[data-testid="chronicle-refresh-btn"]')).not.toBeNull();
    expect(menu.querySelector('[data-testid="chronicle-copy-md-btn"]')).not.toBeNull();
    expect(menu.querySelector('[data-testid="chronicle-download-md-btn"]')).not.toBeNull();
    expect(menu.querySelector('[data-testid="chronicle-toggle-submit-btn"]')).not.toBeNull();
    expect(menu.querySelector('[data-testid="chronicle-toolbar-clear-btn"]')).not.toBeNull();

    // Escape closes menu
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="chronicle-more-menu"]')).toBeNull();

    // Reopen then click outside closes menu
    await act(async () => {
      moreBtn.click();
    });
    expect(container.querySelector('[data-testid="chronicle-more-menu"]')).not.toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="chronicle-more-menu"]')).toBeNull();
  });

  it('P1-4: 纯 Git 无记录需求抽屉阅读优先（结论在前、注脚置后、rawTitle 直显、技术明细按需展开、紧凑底栏保留全部 testid）', async () => {
    const fixture = makeBenchmarkChronicle();
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(fixture);
    vi.spyOn(api, 'getCompareTargets').mockResolvedValue({
      baseRef: '3333333ddddddd',
      targetRef: 'feat/search-parent',
      recommendedRoute: '/',
      targets: [],
      hasSavedSession: false,
    });

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    // Open unrecorded pure-Git node with rawTitle, comparePair, taskId, commits & changedFiles
    await act(async () => {
      (
        container.querySelector('[data-chronicle-node-id="branch:feat/search-parent"]') as HTMLElement
      ).click();
    });
    await flush();

    const drawer = container.querySelector('[data-testid="chronicle-detail-drawer"]') as HTMLElement;
    expect(drawer).not.toBeNull();

    // 1. REQ-026: rawTitle moved out of slim drawer header into collapsible tech details panel
    expect(drawer.querySelector('[data-testid="chronicle-raw-title"]')).toBeNull();

    // 2. Core summary renders BEFORE the secondary unrecorded footnote (which lives at the bottom of core summary)
    const coreSummary = drawer.querySelector(
      '[data-testid="chronicle-drawer-core-summary"]',
    ) as HTMLElement;
    const unrecordedHint = drawer.querySelector(
      '[data-testid="chronicle-unrecorded-requirement-hint"]',
    ) as HTMLElement;
    expect(coreSummary).not.toBeNull();
    expect(unrecordedHint).not.toBeNull();
    expect(unrecordedHint.className).toContain('bl-ch-unrecorded-footnote');
    const summaryParagraph = coreSummary.querySelector('p') as HTMLElement;
    expect(
      Boolean(summaryParagraph.compareDocumentPosition(unrecordedHint) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    // 3. Tech details collapsed by default with 1-line summary, expands on click to reveal rawTitle & commits
    const techToggle = drawer.querySelector(
      '[data-testid="chronicle-tech-details-toggle"]',
    ) as HTMLButtonElement;
    expect(techToggle).not.toBeNull();
    expect(techToggle.getAttribute('aria-expanded')).toBe('false');
    expect(techToggle.textContent).toContain('3333333');
    expect(techToggle.textContent).toContain('4444444');
    expect(drawer.querySelector('[data-testid="chronicle-tech-details-panel"]')).toBeNull();

    await act(async () => {
      techToggle.click();
    });
    expect(techToggle.getAttribute('aria-expanded')).toBe('true');
    const techPanel = drawer.querySelector(
      '[data-testid="chronicle-tech-details-panel"]',
    ) as HTMLElement;
    expect(techPanel).not.toBeNull();
    const rawTitleEl = techPanel.querySelector('[data-testid="chronicle-raw-title"]') as HTMLElement;
    expect(rawTitleEl).not.toBeNull();
    expect(rawTitleEl.textContent).toContain('feat(REQ-018): slim header layout');
    expect(techPanel.textContent).toContain('web/src/features/chronicle/ChronicleStage.tsx');
    expect(techPanel.textContent).toContain('style: tighten toolbar spacing');

    // 4. Compact footer retains all 5 action testids and triggers actions
    const foot = drawer.querySelector('[data-testid="chronicle-drawer-foot"]') as HTMLElement;
    expect(foot).not.toBeNull();
    expect(foot.querySelector('[data-testid="chronicle-launch-task-btn"]')).not.toBeNull();
    expect(foot.querySelector('[data-testid="chronicle-fork-task-btn"]')).not.toBeNull();
    expect(foot.querySelector('[data-testid="chronicle-goto-plain-diff"]')).not.toBeNull();
    expect(foot.querySelector('[data-testid="chronicle-goto-code-diff"]')).not.toBeNull();
    expect(foot.querySelector('[data-testid="chronicle-goto-task"]')).not.toBeNull();

    await act(async () => {
      (foot.querySelector('[data-testid="chronicle-goto-plain-diff"]') as HTMLButtonElement).click();
    });
    expect(useCompareStore.getState().compareTargetRef).toBe('feat/search-parent');
    expect(useCompareStore.getState().codeDiffMode).toBe('plain');
  });

  it('P1-5: 低倍率概览态（zoom < 0.55）极简清晰，高倍率阅读态（zoom >= 0.55）呈现完整三层结构', async () => {
    const fixture = makeBenchmarkChronicle();

    // Render low-zoom overview state (0.42 < 0.55)
    await act(async () => {
      root.render(
        <ChronicleSwimlaneGraph
          repoKey="lod-overview"
          baseBranch="main"
          phases={fixture.phases}
          nodes={fixture.nodes}
          edges={fixture.edges}
          selectedNodeId={null}
          savedCamera={{ x: 20, y: 20, zoom: 0.42 }}
          cameraInitialized={true}
          onSelectNode={() => {}}
        />,
      );
    });
    await flush();

    const overviewCard = container.querySelector(
      '[data-chronicle-node-id="branch:feat/search-parent"]',
    ) as HTMLElement;
    expect(overviewCard).not.toBeNull();
    expect(overviewCard.getAttribute('data-overview-card')).toBe('true');
    expect(overviewCard.querySelector('.bl-ch-overview-dot')).not.toBeNull();
    expect(overviewCard.querySelector('.bl-ch-node-title')?.textContent).toBe(
      '构建工作台顶部控制栏重构方案',
    );
    expect(overviewCard.querySelector('.bl-ch-node-ref')?.textContent).toBe('feat/search-parent');
    // Clutter elements omitted in overview mode
    expect(overviewCard.querySelector('.bl-ch-node-origin')).toBeNull();
    expect(overviewCard.querySelector('.bl-ch-impact')).toBeNull();
    expect(overviewCard.querySelector('.bl-ch-card-mini-btn')).toBeNull();

    // Render high-zoom reading state (1.0 >= 0.55) positioned to include branch:feat/search-parent in viewport
    await act(async () => {
      root.render(
        <ChronicleSwimlaneGraph
          repoKey="lod-reading"
          baseBranch="main"
          phases={fixture.phases}
          nodes={fixture.nodes}
          edges={fixture.edges}
          selectedNodeId={null}
          savedCamera={{ x: -800, y: 20, zoom: 1 }}
          cameraInitialized={true}
          onSelectNode={() => {}}
          onToggleCollapseBranch={() => {}}
          onFocusNode={() => {}}
        />,
      );
    });
    await flush();

    const readingCard = container.querySelector(
      '[data-chronicle-node-id="branch:feat/search-parent"]',
    ) as HTMLElement;
    expect(readingCard).not.toBeNull();
    expect(readingCard.getAttribute('data-overview-card')).toBe('false');
    expect(readingCard.querySelector('.bl-ch-node-title')?.textContent).toBe(
      '构建工作台顶部控制栏重构方案',
    );
    expect(readingCard.querySelector('.bl-ch-node-origin')?.textContent).toContain(
      '将原三层顶栏重构为双行紧凑结构',
    );
    expect(readingCard.querySelector('.bl-ch-impact')).not.toBeNull();
    expect(readingCard.querySelector('[data-card-action="collapse"]')).not.toBeNull();
    expect(readingCard.querySelector('[data-card-action="focus"]')).not.toBeNull();
  });

  it('P1-6: 快速搜索匹配多字段、Enter 自动展开折叠主干/祖先分支并居中、Esc 恢复相机、输入聚焦隔离画布快捷键、? 快捷键浮层可开关', async () => {
    const commitFixture = makeBenchmarkChronicle({ granularity: 'commit' });
    vi.spyOn(api, 'getProjectChronicle').mockImplementation(async (_refresh, gran) =>
      makeBenchmarkChronicle({ granularity: gran ?? 'branch' }),
    );

    // Start in commit granularity so trunk milestones t1/t2 collapse by default
    useChronicleStore.setState({ granularity: 'commit' });
    const commitKey = chronicleCanvasKey('bench-hash-18', 'commit');
    useChronicleViewStore.getState().ensureRepo(commitKey, 'swimlane');
    useChronicleViewStore.getState().setCamera(commitKey, { x: 40, y: 30, zoom: 1 }, true);
    // Also collapse branch:feat/search-parent so branch:feat/search-leaf is hidden under a folded branch!
    useChronicleViewStore.getState().toggleCollapseBranch(commitKey, 'branch:feat/search-parent');

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    // Confirm both trunk:t2 (folded trunk segment) and branch:feat/search-leaf (folded branch) are hidden initially
    expect(container.querySelector('[data-chronicle-node-id="trunk:t2"]')).toBeNull();
    expect(
      container.querySelector('[data-chronicle-node-id="branch:feat/search-leaf"]'),
    ).toBeNull();

    const searchInput = container.querySelector(
      '[data-testid="chronicle-search-input"]',
    ) as HTMLInputElement;
    const transformEl = container.querySelector(
      '[data-testid="chronicle-canvas-transform"]',
    ) as HTMLElement;
    expect(searchInput).not.toBeNull();

    // 1. Global "/" focuses search input
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }));
    });
    expect(document.activeElement).toBe(searchInput);

    // 2. Typing canvas shortcut keys ('0', '+', '-') while search input focused does NOT change zoom!
    const zoomBefore = container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent;
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true }));
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent).toBe(
      zoomBefore,
    );

    // 3. Search by rawTitle/shortSha inside collapsed trunk segment ('2222222') -> Enter expands trunk segment & selects trunk:t2!
    const preSearchCam = parseTransformCamera(transformEl.style.transform);
    await act(async () => {
      setInputValue(searchInput, '2222222');
    });
    expect(container.querySelector('[data-testid="chronicle-search-count"]')?.textContent).toBe(
      '1/1',
    );
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush();

    expect(container.querySelector('[data-chronicle-node-id="trunk:t2"]')).not.toBeNull();
    expect(
      container.querySelector('[data-chronicle-node-id="trunk:t2"]')?.getAttribute('data-selected'),
    ).toBe('true');

    // 4. Esc clears search and restores pre-search camera snapshot!
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flush();
    expect(searchInput.value).toBe('');
    const restoredCam = parseTransformCamera(transformEl.style.transform);
    expect(restoredCam.x).toBeCloseTo(preSearchCam.x, 3);
    expect(restoredCam.y).toBeCloseTo(preSearchCam.y, 3);
    expect(restoredCam.zoom).toBeCloseTo(preSearchCam.zoom, 4);

    // 5. Search by REQ-018-leaf (rawTitle) inside collapsed ancestor branch -> Enter expands ancestor & selects leaf!
    expect(
      container.querySelector('[data-chronicle-node-id="branch:feat/search-leaf"]'),
    ).toBeNull();
    await act(async () => {
      setInputValue(searchInput, 'REQ-018-leaf');
    });
    expect(container.querySelector('[data-testid="chronicle-search-count"]')?.textContent).toBe(
      '1/1',
    );
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush();
    expect(
      container.querySelector('[data-chronicle-node-id="branch:feat/search-leaf"]'),
    ).not.toBeNull();
    expect(
      container
        .querySelector('[data-chronicle-node-id="branch:feat/search-leaf"]')
        ?.getAttribute('data-selected'),
    ).toBe('true');

    // 6. "?" shortcuts help popover opens, lists keybindings, and closes on Escape & outside click
    const helpBtn = container.querySelector(
      '[data-testid="chronicle-shortcuts-btn"]',
    ) as HTMLButtonElement;
    expect(helpBtn).not.toBeNull();
    expect(container.querySelector('[data-testid="chronicle-shortcuts-popover"]')).toBeNull();

    await act(async () => {
      helpBtn.click();
    });
    const popover = container.querySelector(
      '[data-testid="chronicle-shortcuts-popover"]',
    ) as HTMLElement;
    expect(popover).not.toBeNull();
    expect(popover.textContent).toContain('快速搜索定位');
    expect(popover.textContent).toContain('Shift+1');

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="chronicle-shortcuts-popover"]')).toBeNull();

    await act(async () => {
      helpBtn.click();
    });
    expect(container.querySelector('[data-testid="chronicle-shortcuts-popover"]')).not.toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="chronicle-shortcuts-popover"]')).toBeNull();
    expect(commitFixture.nodes.length).toBeGreaterThan(0);
  });
});
