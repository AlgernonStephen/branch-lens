// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import {
  useChronicleStore,
  useRepoStore,
  useTaskStore,
  useUiStore,
} from '../../stores';
import type {
  ChronicleEdge,
  ChronicleNode,
  ChroniclePhase,
  ProjectChronicle,
  RepoTreeResponse,
} from '../../types';
import { ChronicleDetailDrawer } from './ChronicleDetailDrawer';
import { ChronicleStage } from './ChronicleStage';
import { ChronicleSwimlaneGraph, type ChronicleCanvasHandle } from './ChronicleSwimlaneGraph';
import { ChronicleTimelineView } from './ChronicleTimelineView';
import {
  SWIMLANE_NODE_H,
  SWIMLANE_PHASE_HEADER_H,
  SWIMLANE_PHASE_HEADER_SUMMARY_H,
  SWIMLANE_ROW_GAP,
  SWIMLANE_STICKY_PILL_GUTTER_OFFSET,
  SWIMLANE_STICKY_PILL_H,
  computeSwimlaneLayout,
} from './chronicleMeta';
import {
  SHOW_PHASE_SUMMARY_KEY,
  useChronicleViewStore,
} from './chronicleViewStore';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeRepoTree(): RepoTreeResponse {
  return {
    repoPath: '/tmp/branch-lens-req036',
    repoHash: 'repo-req036',
    repoName: 'horizon-demo',
    baseBranch: 'main',
    currentBranch: 'main',
    framework: 'vite',
    packageManager: 'npm',
    detectedDevCommand: 'npm run dev',
    branches: [
      {
        ref: 'main',
        label: 'main',
        sha: 'aaaa111bbbbbbb',
        shortSha: 'aaaa111',
        subject: 'feat: prompt title & phase summary',
        author: 'dev',
        date: '2026-11-29T10:00:00.000Z',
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
      },
    ],
    instances: {},
  };
}

function makePromptNode(overrides: Partial<ChronicleNode> = {}): ChronicleNode {
  const fullPrompt =
    '我希望开发历程里的对话节点直接显示我当时说的原话作为主标题，下面再配一行副标题写具体做了什么改动。';
  return {
    id: 'req:dsh-1',
    phaseId: 'date:2026-11-29',
    ref: 'feat/chronicle-upgrade',
    title: fullPrompt,
    subtitle: '升级对话节点主副标题与阶段总结',
    sha: '1111aaaa2222bbbb',
    shortSha: '1111aaa',
    parentRef: 'main',
    mergeBaseSha: '0000aaaa1111bbbb',
    status: 'merged',
    timestamp: '2026-11-29T10:15:00.000Z',
    requirementOrigin: fullPrompt,
    hasRecordedRequirement: true,
    summary: '把清洗后的用户原话提升为两行主标题，并新增副标题展示提炼后的核心改动。',
    improvements: ['对话节点支持两行主标题', '副标题标注具体做的事'],
    impactCategory: 'frontend',
    origin: {
      kind: 'agent-chronicle',
      conversationSource: 'dsh',
      label: 'DSH 对话',
    },
    evidence: {
      commitShas: ['1111aaaa2222bbbb'],
      changedFilesCount: 6,
    },
    requirementMeta: {
      turnIndex: 1,
      conversationSource: 'dsh',
      sessionId: 'dsh-sess-36',
      sessionTitle: '开发历程易读性升级',
      userPrompt: fullPrompt,
      outcomeSummary: '已完成对话节点主副标题重排与阶段人话总结。',
      linkedRefs: ['feat/chronicle-upgrade', 'main'],
      linkedCommitCount: 2,
    },
    ...overrides,
  };
}

function makePureGitNode(overrides: Partial<ChronicleNode> = {}): ChronicleNode {
  return {
    id: 'git:inferred-2',
    phaseId: 'date:2026-11-29',
    ref: 'main',
    title: '晴空浅色视觉规范',
    sha: '2222bbbb3333cccc',
    shortSha: '2222bbb',
    parentRef: 'main',
    mergeBaseSha: '1111aaaa2222bbbb',
    status: 'trunk',
    timestamp: '2026-11-29T12:00:00.000Z',
    requirementOrigin: '',
    hasRecordedRequirement: false,
    summary: '引入浅色视觉令牌与层次配色，统一界面观感。',
    improvements: [],
    impactCategory: 'frontend',
    origin: {
      kind: 'ai-synthesis',
      conversationSource: 'git-inferred',
      label: 'Git 归纳',
    },
    evidence: {
      commitShas: ['2222bbbb3333cccc'],
      changedFilesCount: 2,
    },
    requirementMeta: {
      turnIndex: 2,
      conversationSource: 'git-inferred',
      userPrompt: '',
      linkedRefs: ['main'],
      linkedCommitCount: 1,
    },
    ...overrides,
  };
}

function makeChronicleData(): ProjectChronicle {
  const n1 = makePromptNode();
  const n2 = makePureGitNode();
  const phases: ChroniclePhase[] = [
    {
      id: 'date:2026-11-29',
      order: 1,
      title: '2026-11-29',
      goal: '',
      summary: '这一天页面这边主要忙了「升级对话节点主副标题与阶段总结」和「晴空浅色视觉规范」。',
      startAt: '2026-11-29T10:15:00.000Z',
      endAt: '2026-11-29T12:00:00.000Z',
      nodeIds: [n1.id, n2.id],
    },
  ];
  const edges: ChronicleEdge[] = [
    { id: 'e:n2->n1', fromId: n2.id, toId: n1.id, kind: 'fork' },
  ];
  return {
    repoPath: '/tmp/branch-lens-req036',
    repoName: 'horizon-demo',
    baseBranch: 'main',
    granularity: 'requirement',
    generatedAt: '2026-11-29T12:10:00.000Z',
    cached: false,
    fingerprint: 'fp-req036',
    sourceMode: 'agent-first',
    primaryOrigin: 'agent-chronicle',
    aiPowered: true,
    aiProvider: 'openai',
    overview: '',
    stats: {
      totalPhases: 1,
      totalNodes: 2,
      mergedCount: 1,
      activeCount: 0,
      agentNativeCount: 1,
      branchLensTaskCount: 0,
      aiOrStaticCount: 1,
    },
    phases,
    nodes: [n1, n2],
    edges,
    fullMarkdown: '# Chronicle',
  };
}

async function flush(ms = 30): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

describe('REQ-036: 对话节点主/副标题重排 & 每阶段/每天「说人话 AI 总结」与开关', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({ mode: 'chronicle', theme: 'light', visualStyle: 'glass' });
    useRepoStore.setState({ repo: makeRepoTree() });
    useTaskStore.getState().resetTaskState();
    useChronicleStore.getState().resetChronicle();
    useChronicleStore.setState({ granularity: 'requirement' });
    useChronicleViewStore.getState().resetAll();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    window.localStorage.clear();
  });

  it('1. computeSwimlaneLayout 动态 phaseHeaderHeight：有总结且开启时扩高防压卡，关闭或无总结时回紧凑高度', () => {
    const data = makeChronicleData();

    // 开启且存在非空 phase.summary -> 扩展高度，所有首行卡片严格位于 phaseHeaderHeight + 20 及以下
    const expanded = computeSwimlaneLayout(data.phases, data.nodes, data.edges, 'main', {
      showPhaseSummary: true,
      // 即便有历史锁定坐标 y=80，也会被 minY 推到 phaseHeaderHeight + 20 之下，绝不被阶段横幅遮挡
      lockedPositions: { 'req:dsh-1': { x: 160, y: 80 } },
    });
    expect(expanded.phaseHeaderHeight).toBe(SWIMLANE_PHASE_HEADER_SUMMARY_H);
    for (const ln of expanded.nodes) {
      expect(ln.y).toBeGreaterThanOrEqual(expanded.phaseHeaderHeight + 20);
    }

    // 关闭阶段总结 -> 恢复紧凑高度 70px
    const collapsed = computeSwimlaneLayout(data.phases, data.nodes, data.edges, 'main', {
      showPhaseSummary: false,
    });
    expect(collapsed.phaseHeaderHeight).toBe(SWIMLANE_PHASE_HEADER_H);
    expect(Math.min(...collapsed.nodes.map((n) => n.y))).toBe(SWIMLANE_PHASE_HEADER_H + 20);

    // 所有阶段 summary 为空 -> 即便 showPhaseSummary=true 也保持紧凑高度 70px，零多余留白
    const emptySummaryPhases = data.phases.map((p) => ({ ...p, summary: '   ' }));
    const noSummary = computeSwimlaneLayout(emptySummaryPhases, data.nodes, data.edges, 'main', {
      showPhaseSummary: true,
    });
    expect(noSummary.phaseHeaderHeight).toBe(SWIMLANE_PHASE_HEADER_H);
  });

  it('2. 泳道卡片、详情抽屉与编年视图正确呈现「用户原话主标题 + 做了 · 副标题 + 不重复原话」，纯 Git 节点与远景卡不留空副标题', () => {
    const promptNode = makePromptNode();
    const gitNode = makePureGitNode();
    const data = makeChronicleData();

    // A. 泳道详卡（zoom = 1）
    act(() => {
      root.render(
        <ChronicleSwimlaneGraph
          repoKey="req036-cards"
          baseBranch="main"
          phases={data.phases}
          nodes={data.nodes}
          edges={data.edges}
          selectedNodeId={null}
          showPhaseSummary={true}
          savedCamera={{ x: -240, y: 20, zoom: 1 }}
          cameraInitialized={true}
          onSelectNode={() => {}}
        />,
      );
    });

    const promptCard = container.querySelector('[data-chronicle-node-id="req:dsh-1"]') as HTMLElement;
    expect(promptCard).not.toBeNull();
    const promptTitleEl = promptCard.querySelector('.bl-ch-node-title-prompt') as HTMLElement;
    expect(promptTitleEl).not.toBeNull();
    expect(promptTitleEl.textContent).toContain('直接显示我当时说的原话作为主标题');
    expect(promptTitleEl.getAttribute('title')).toBe(promptNode.requirementMeta!.userPrompt);

    const cardSubtitle = promptCard.querySelector('[data-testid="chronicle-node-subtitle"]') as HTMLElement;
    expect(cardSubtitle).not.toBeNull();
    expect(cardSubtitle.textContent).toBe('做了 · 升级对话节点主副标题与阶段总结');

    // 下方摘要区展示 node.summary 且单行截断，绝不再重复展示 userPrompt
    const cardDesc = promptCard.querySelector('.bl-ch-node-origin') as HTMLElement;
    expect(cardDesc.getAttribute('data-single-line')).toBe('true');
    expect(cardDesc.textContent).toContain('把清洗后的用户原话提升为两行主标题');
    expect(cardDesc.textContent).not.toContain('我希望开发历程里的对话节点直接显示');

    // 纯 Git 归纳节点无 subtitle -> 不渲染空副标题行，保持普通单行标题
    const gitCard = container.querySelector('[data-chronicle-node-id="git:inferred-2"]') as HTMLElement;
    expect(gitCard.querySelector('[data-testid="chronicle-node-subtitle"]')).toBeNull();
    expect(gitCard.querySelector('.bl-ch-node-title-prompt')).toBeNull();

    // 左侧粘性轨签停靠在各泳道上方留白带，与扩展后的 phaseHeaderHeight 严格对齐且不遮挡卡片
    const stickyPills = Array.from(
      container.querySelectorAll<HTMLElement>('[data-testid="chronicle-sticky-lane-rail"] .bl-ch-sticky-lane-pill'),
    );
    expect(stickyPills.length).toBe(2);
    const expectedExpandedY0 = Math.round(
      20 +
        (SWIMLANE_PHASE_HEADER_SUMMARY_H + 20 - SWIMLANE_STICKY_PILL_GUTTER_OFFSET) * 1 -
        SWIMLANE_STICKY_PILL_H / 2,
    );
    const expectedExpandedY1 = Math.round(
      20 +
        (SWIMLANE_PHASE_HEADER_SUMMARY_H +
          20 +
          (SWIMLANE_NODE_H + SWIMLANE_ROW_GAP) -
          SWIMLANE_STICKY_PILL_GUTTER_OFFSET) *
          1 -
        SWIMLANE_STICKY_PILL_H / 2,
    );
    expect(stickyPills[0].style.transform).toBe(`translate3d(0, ${expectedExpandedY0}px, 0)`);
    expect(stickyPills[1].style.transform).toBe(`translate3d(0, ${expectedExpandedY1}px, 0)`);
    expect(expectedExpandedY0 + SWIMLANE_STICKY_PILL_H).toBeLessThanOrEqual(
      20 + SWIMLANE_PHASE_HEADER_SUMMARY_H + 20,
    );
    expect(expectedExpandedY1 + SWIMLANE_STICKY_PILL_H).toBeLessThanOrEqual(
      20 + SWIMLANE_PHASE_HEADER_SUMMARY_H + 20 + SWIMLANE_NODE_H + SWIMLANE_ROW_GAP,
    );

    // B. 远景短卡（zoom < 0.55）不渲染副标题
    act(() => {
      root.render(
        <ChronicleSwimlaneGraph
          repoKey="req036-overview"
          baseBranch="main"
          phases={data.phases}
          nodes={data.nodes}
          edges={data.edges}
          selectedNodeId={null}
          showPhaseSummary={true}
          savedCamera={{ x: 20, y: 20, zoom: 0.4 }}
          cameraInitialized={true}
          onSelectNode={() => {}}
        />,
      );
    });
    expect(container.querySelector('[data-testid="chronicle-node-subtitle"]')).toBeNull();

    // C. 详情抽屉展示副标题 + 完整原文
    act(() => {
      root.render(
        <ChronicleDetailDrawer
          node={promptNode}
          baseBranch="main"
          phase={data.phases[0]}
          onClose={() => {}}
        />,
      );
    });
    expect(
      container.querySelector('[data-testid="chronicle-drawer-subtitle"]')?.textContent,
    ).toBe('做了 · 升级对话节点主副标题与阶段总结');
    expect(
      container.querySelector('[data-testid="chronicle-drawer-requirement-text"]')?.textContent,
    ).toContain(promptNode.requirementMeta!.userPrompt);

    // 切到纯 Git 节点 -> 抽屉不渲染副标题
    act(() => {
      root.render(
        <ChronicleDetailDrawer
          node={gitNode}
          baseBranch="main"
          phase={data.phases[0]}
          onClose={() => {}}
        />,
      );
    });
    expect(container.querySelector('[data-testid="chronicle-drawer-subtitle"]')).toBeNull();

    // D. 编年汇报视图展示副标题、不重复原话框、受控显隐阶段总结
    act(() => {
      root.render(
        <ChronicleTimelineView
          phases={data.phases}
          nodes={data.nodes}
          selectedNodeId={null}
          showPhaseSummary={true}
          onSelectNode={() => {}}
        />,
      );
    });
    const promptArticle = container.querySelector('[data-timeline-node-id="req:dsh-1"]') as HTMLElement;
    expect(promptArticle.querySelector('[data-testid="chronicle-timeline-subtitle"]')?.textContent).toBe(
      '做了 · 升级对话节点主副标题与阶段总结',
    );
    expect(promptArticle.querySelector('.bl-ch-tl-origin')).toBeNull();
    expect(promptArticle.textContent).toContain('把清洗后的用户原话提升为两行主标题');
    expect(container.querySelector('[data-testid="chronicle-phase-summary"]')?.textContent).toContain(
      '这一天页面这边主要忙了',
    );
  });

  it('3. 顶栏「✦ 阶段总结」直达开关在泳道与编年视图联动显隐、收紧阶段头高度，并持久化到 localStorage', async () => {
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(makeChronicleData());

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    // 按钮直接在顶栏可见（不藏进「⋯ 更多」菜单）
    const toggleBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="chronicle-phase-summary-toggle"]',
    );
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(toggleBtn?.getAttribute('data-active')).toBe('true');

    // 泳道视图默认展示阶段总结且阶段头高度为扩展态 (108 - 6 = 102px)
    const phaseHead = container.querySelector<HTMLElement>('.bl-ch-phase-head')!;
    expect(phaseHead.style.height).toBe(`${SWIMLANE_PHASE_HEADER_SUMMARY_H - 6}px`);
    expect(container.querySelector('[data-testid="chronicle-phase-summary"]')?.textContent).toContain(
      '这一天页面这边主要忙了',
    );

    // 点击关闭 -> 持久化 localStorage，隐藏总结，阶段头回落至紧凑态 (70 - 6 = 64px)
    await act(async () => {
      toggleBtn!.click();
    });
    expect(toggleBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(window.localStorage.getItem(SHOW_PHASE_SUMMARY_KEY)).toBe('false');
    expect(container.querySelector('[data-testid="chronicle-phase-summary"]')).toBeNull();
    expect(container.querySelector<HTMLElement>('.bl-ch-phase-head')!.style.height).toBe(
      `${SWIMLANE_PHASE_HEADER_H - 6}px`,
    );

    // 切换到编年视图 -> 同样保持隐藏态
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-tab-timeline"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="chronicle-phase-summary"]')).toBeNull();

    // 编年视图内点击再次开启 -> 立即展示阶段总结并写回 localStorage
    await act(async () => {
      toggleBtn!.click();
    });
    expect(toggleBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(window.localStorage.getItem(SHOW_PHASE_SUMMARY_KEY)).toBe('true');
    expect(container.querySelector('[data-testid="chronicle-phase-summary"]')?.textContent).toContain(
      '这一天页面这边主要忙了',
    );

    // 搜索框也能按副标题关键词匹配节点
    const searchInput = container.querySelector<HTMLInputElement>('[data-testid="chronicle-search-input"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(searchInput, '主副标题');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="chronicle-search-count"]')?.textContent).toBe('1/1');

    // 验证 localStorage 持久化恢复
    window.localStorage.setItem(SHOW_PHASE_SUMMARY_KEY, 'false');
    await act(async () => {
      useChronicleViewStore.getState().resetAll();
    });
    expect(useChronicleViewStore.getState().showPhaseSummary).toBe(false);
  });

  it('4. 超宽阶段横幅（width > 2000px）镜头右移聚焦最新节点时，[data-phase-sticky-inner] 水平跟随且严格夹紧在阶段右边界内', () => {
    const nodes: ChronicleNode[] = Array.from({ length: 10 }, (_, idx) =>
      makePromptNode({
        id: `req:wide-${idx + 1}`,
        ref: 'main',
        status: 'trunk',
        timestamp: `2026-11-29T10:${String(idx * 5).padStart(2, '0')}:00.000Z`,
        title: `第 ${idx + 1} 轮需求原话：优化画布长阶段阅读体验`,
        subtitle: `完成第 ${idx + 1} 项交付`,
        requirementMeta: {
          turnIndex: idx + 1,
          conversationSource: 'dsh',
          sessionId: 'dsh-wide',
          userPrompt: `第 ${idx + 1} 轮需求原话：优化画布长阶段阅读体验`,
          linkedRefs: ['main'],
          linkedCommitCount: 1,
        },
      }),
    );
    const edges: ChronicleEdge[] = nodes.slice(1).map((n, i) => ({
      id: `e:wide-${i}`,
      fromId: nodes[i].id,
      toId: n.id,
      kind: 'trunk',
    }));
    const phases: ChroniclePhase[] = [
      {
        id: 'date:2026-11-29',
        order: 5,
        title: '2026-11-29',
        goal: '',
        summary: '这一天持续迭代了十轮对话需求，集中打磨实时对比 AI 讲解与开发历程阅读体验。',
        nodeIds: nodes.map((n) => n.id),
      },
    ];
    const handleRef = React.createRef<ChronicleCanvasHandle>();

    // 镜头右移至右侧最新节点（cam.x = -2100，默认视口 1000x640）
    act(() => {
      root.render(
        <ChronicleSwimlaneGraph
          repoKey="req036-wide-sticky"
          baseBranch="main"
          phases={phases}
          nodes={nodes}
          edges={edges}
          selectedNodeId={null}
          showPhaseSummary={true}
          savedCamera={{ x: -2100, y: 20, zoom: 1 }}
          cameraInitialized={true}
          canvasHandleRef={handleRef}
          onSelectNode={() => {}}
        />,
      );
    });

    const inner = container.querySelector<HTMLElement>('[data-phase-sticky-inner="true"]')!;
    expect(inner).not.toBeNull();
    const bandW = Number(inner.getAttribute('data-band-w'));
    expect(bandW).toBeGreaterThan(2000);

    const parseDx = (transform: string): number => {
      const m = /translate3d\(([-\d.]+)px,\s*0(?:px)?,\s*0(?:px)?\)/.exec(transform);
      return m ? Number(m[1]) : Number.NaN;
    };
    const innerW = parseFloat(inner.style.width);
    expect(innerW).toBeGreaterThan(200);
    expect(innerW).toBeLessThanOrEqual(720);

    const dxMid = parseDx(inner.style.transform);
    expect(dxMid).toBeGreaterThan(1800);
    expect(dxMid + innerW).toBeLessThanOrEqual(bandW - 28);

    // 镜头右移接近阶段末尾（band 仍在视口内但已超过 maxDx）-> dx 严格夹紧在 bandW - 28 - innerW，绝不越界
    act(() => {
      handleRef.current?.restoreCamera({ x: -2900, y: 20, zoom: 1 });
    });
    const innerAfterClamp = container.querySelector<HTMLElement>('[data-phase-sticky-inner="true"]')!;
    expect(innerAfterClamp).not.toBeNull();
    const clampedW = parseFloat(innerAfterClamp.style.width);
    const dxClamped = parseDx(innerAfterClamp.style.transform);
    expect(dxClamped).toBe(Math.round(bandW - 28 - clampedW));
    expect(dxClamped + clampedW).toBeLessThanOrEqual(bandW - 28);

    // 完全移出视口再重新进入 -> 新挂载阶段头在 useLayoutEffect 立即同步跟随偏移，不闪回 0px
    act(() => {
      handleRef.current?.restoreCamera({ x: -5200, y: 20, zoom: 1 });
    });
    expect(container.querySelector('[data-phase-sticky-inner="true"]')).toBeNull();
    act(() => {
      handleRef.current?.restoreCamera({ x: -2100, y: 20, zoom: 1 });
    });
    const remounted = container.querySelector<HTMLElement>('[data-phase-sticky-inner="true"]')!;
    expect(remounted).not.toBeNull();
    expect(parseDx(remounted.style.transform)).toBeGreaterThan(1800);

    // 滚回最左侧原点 -> dx 回到 0px
    act(() => {
      handleRef.current?.restoreCamera({ x: 24, y: 20, zoom: 1 });
    });
    const innerAtOrigin = container.querySelector<HTMLElement>('[data-phase-sticky-inner="true"]')!;
    expect(parseDx(innerAtOrigin.style.transform)).toBe(0);
  });

  it('5. BL-QA-26: 卡片摘要已以「改动」开头时不再重复拼接「改动 · 」前缀', () => {
    const doublePrefixNode = makePromptNode({
      id: 'req:double-prefix',
      summary: '改动涉及 web/src/App.tsx 与 chronicle.css 等 2 个文件',
      origin: { kind: 'agent-chronicle', conversationSource: 'dsh', label: 'DSH 对话' },
    });
    const normalSummaryNode = makePromptNode({
      id: 'req:normal-summary',
      summary: '补充了输入框校验与错误提示样式',
      origin: { kind: 'agent-chronicle', conversationSource: 'dsh', label: 'DSH 对话' },
    });
    const phases: ChroniclePhase[] = [
      {
        id: 'date:2026-11-29',
        order: 1,
        title: '2026-11-29',
        goal: '',
        summary: '',
        nodeIds: [doublePrefixNode.id, normalSummaryNode.id],
      },
    ];
    act(() => {
      root.render(
        <ChronicleSwimlaneGraph
          repoKey="req036-double-prefix"
          baseBranch="main"
          phases={phases}
          nodes={[doublePrefixNode, normalSummaryNode]}
          edges={[]}
          selectedNodeId={null}
          savedCamera={{ x: 24, y: 20, zoom: 1 }}
          cameraInitialized={true}
          onSelectNode={() => {}}
        />,
      );
    });

    const cardWithChange = container.querySelector('[data-chronicle-node-id="req:double-prefix"]') as HTMLElement;
    const descWithChange = cardWithChange.querySelector('.bl-ch-node-origin') as HTMLElement;
    expect(descWithChange.textContent).toBe('改动涉及 web/src/App.tsx 与 chronicle.css 等 2 个文件');
    expect(descWithChange.textContent).not.toContain('改动 · 改动');
    expect(descWithChange.querySelector('.bl-ch-origin-prefix-inline')).toBeNull();

    const cardNormal = container.querySelector('[data-chronicle-node-id="req:normal-summary"]') as HTMLElement;
    const descNormal = cardNormal.querySelector('.bl-ch-node-origin') as HTMLElement;
    expect(descNormal.textContent).toBe('改动 · 补充了输入框校验与错误提示样式');
  });
});
