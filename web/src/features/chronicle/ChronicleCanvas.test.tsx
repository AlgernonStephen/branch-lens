// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { dispatchServerEvent } from '../../hooks/useServerEvents';
import {
  useChronicleStore,
  useCompareStore,
  useRepoStore,
  useTaskStore,
  useUiStore,
} from '../../stores';
import type { ChronicleEdge, ChronicleNode, ChroniclePhase, ProjectChronicle } from '../../types';
import { TaskComposer } from '../tasks/TaskComposer';
import { ChronicleStage } from './ChronicleStage';
import { CHRONICLE_MARKDOWN_PLACEHOLDER } from './ChronicleSubmitForm';
import { ChronicleSwimlaneGraph } from './ChronicleSwimlaneGraph';
import {
  SWIMLANE_NODE_H,
  SWIMLANE_ROW_GAP,
  computeSwimlaneLayout,
  type ChronicleFilters,
} from './chronicleMeta';
import {
  chronicleCanvasKey,
  chroniclePositionsStorageKey,
  useChronicleViewStore,
} from './chronicleViewStore';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makePointerEvent(
  type: string,
  opts: { pointerId: number; clientX: number; clientY: number; button?: number },
): Event {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: opts.button ?? 0,
    clientX: opts.clientX,
    clientY: opts.clientY,
  });
  Object.defineProperty(ev, 'pointerId', { value: opts.pointerId });
  Object.defineProperty(ev, 'isPrimary', { value: true });
  return ev;
}

async function flush(ms = 25): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function makeRichChronicle(overrides: Partial<ProjectChronicle> = {}): ProjectChronicle {
  const nodes: ChronicleNode[] = [
    {
      id: 'trunk:100',
      phaseId: 'p1',
      ref: 'main',
      title: 'chore: init baseline（v0.1.0）',
      sha: '1000000aaaaaaa',
      shortSha: '1000000',
      parentRef: 'main',
      mergeBaseSha: '1000000aaaaaaa',
      status: 'trunk',
      timestamp: '2026-11-20T09:00:00.000Z',
      requirementOrigin: '建立工程主干基线',
      summary: '初始化工程骨架与主干基线。',
      improvements: ['初始化配置'],
      impactCategory: 'config',
      origin: { kind: 'git-static', label: 'Git 记录' },
      evidence: {
        commitShas: ['1000000aaaaaaa'],
        commitMessages: ['chore: init baseline'],
        changedFilesCount: 4,
      },
    },
    {
      id: 'trunk:101',
      phaseId: 'p1',
      ref: 'main',
      title: 'chore: plain trunk commit 1',
      sha: '1010000aaaaaaa',
      shortSha: '1010000',
      parentRef: 'main',
      mergeBaseSha: '1000000aaaaaaa',
      status: 'trunk',
      timestamp: '2026-11-20T12:00:00.000Z',
      requirementOrigin: '常规主干维护',
      summary: '补充 ESLint 规则。',
      improvements: ['补充 lint'],
      impactCategory: 'config',
      origin: { kind: 'git-static', label: 'Git 记录' },
      evidence: {
        commitShas: ['1010000aaaaaaa'],
        commitMessages: ['chore: plain trunk commit 1'],
        changedFilesCount: 1,
      },
    },
    {
      id: 'trunk:102',
      phaseId: 'p1',
      ref: 'main',
      title: 'chore: plain trunk commit 2',
      sha: '1020000aaaaaaa',
      shortSha: '1020000',
      parentRef: 'main',
      mergeBaseSha: '1010000aaaaaaa',
      status: 'trunk',
      timestamp: '2026-11-20T15:00:00.000Z',
      requirementOrigin: '常规主干维护',
      summary: '优化脚本构建。',
      improvements: ['优化脚本'],
      impactCategory: 'config',
      origin: { kind: 'git-static', label: 'Git 记录' },
      evidence: {
        commitShas: ['1020000aaaaaaa'],
        commitMessages: ['chore: plain trunk commit 2'],
        changedFilesCount: 1,
      },
    },
    {
      id: 'trunk:200',
      phaseId: 'p1',
      ref: 'main',
      title: 'merge: integrate auth（v0.2.0）',
      sha: '2000000bbbbbbb',
      shortSha: '2000000',
      parentRef: 'main',
      mergeBaseSha: '1020000aaaaaaa',
      status: 'trunk',
      timestamp: '2026-11-22T18:00:00.000Z',
      requirementOrigin: '主干合入认证分支',
      summary: '合入免登能力并发布 v0.2.0。',
      improvements: ['合入 feat/auth'],
      impactCategory: 'backend',
      origin: { kind: 'agent-report', label: '开发 Agent 说明', agentName: 'Codex' },
      evidence: {
        commitShas: ['2000000bbbbbbb'],
        commitMessages: ['merge: integrate auth'],
        changedFilesCount: 5,
      },
    },
    {
      id: 'branch:feat/auth',
      phaseId: 'p1',
      ref: 'feat/auth',
      title: '本地免登与会话同步',
      sha: 'aaaa222bbbbbbb',
      shortSha: 'aaaa222',
      parentRef: 'main',
      mergeBaseSha: '1000000aaaaaaa',
      mergedIntoRef: 'main',
      status: 'merged',
      timestamp: '2026-11-21T14:00:00.000Z',
      requirementOrigin: '解决受保护页面多分支对比频繁跳转登录页的痛点',
      summary: '实现本地测试会话注入与跨 iframe 同步。',
      improvements: ['支持 Mock 免登开关', '自动注入测试 Cookie'],
      impactCategory: 'fullstack',
      origin: { kind: 'agent-chronicle', label: '开发 Agent 历程', agentName: 'Claude Code' },
      evidence: {
        reportMarkdown: '### 实现要点\n\n通过本地会话代理完成双侧同步，支持一键回放。',
        commitShas: ['aaaa222bbbbbbb'],
        commitMessages: ['feat(auth): sync session'],
        changedFilesCount: 4,
        route: '/orders/42',
      },
    },
    {
      id: 'branch:feat/auth-sub',
      phaseId: 'p1',
      ref: 'feat/auth-sub',
      title: '免登弹窗视觉微调',
      sha: 'bbbb333ccccccc',
      shortSha: 'bbbb333',
      parentRef: 'feat/auth',
      mergeBaseSha: 'aaaa222bbbbbbb',
      status: 'active',
      timestamp: '2026-11-21T19:00:00.000Z',
      requirementOrigin: '在 feat/auth 基础上细化弹窗间距与无障碍焦点',
      summary: '微调免登设置弹窗样式。',
      improvements: ['增加键盘焦点样式'],
      impactCategory: 'frontend',
      origin: { kind: 'branch-lens-task', label: 'BranchLens 任务' },
      evidence: {
        commitShas: ['bbbb333ccccccc'],
        commitMessages: ['style(auth): polish modal'],
        changedFilesCount: 2,
      },
    },
  ];
  const edges: ChronicleEdge[] = [
    { id: 't:100->101', fromId: 'trunk:100', toId: 'trunk:101', kind: 'trunk' },
    { id: 't:101->102', fromId: 'trunk:101', toId: 'trunk:102', kind: 'trunk' },
    { id: 't:102->200', fromId: 'trunk:102', toId: 'trunk:200', kind: 'trunk' },
    { id: 'f:100->auth', fromId: 'trunk:100', toId: 'branch:feat/auth', kind: 'fork' },
    { id: 'f:auth->sub', fromId: 'branch:feat/auth', toId: 'branch:feat/auth-sub', kind: 'fork' },
    { id: 'm:auth->200', fromId: 'branch:feat/auth', toId: 'trunk:200', kind: 'merge' },
  ];

  return {
    repoPath: '/tmp/rich-app',
    repoName: 'rich-app',
    baseBranch: 'main',
    fingerprint: 'fp-rich',
    generatedAt: '2026-11-28T06:00:00.000Z',
    cached: false,
    sourceMode: 'agent-first',
    primaryOrigin: 'agent-chronicle',
    agentChronicleSource: 'mcp',
    aiPowered: false,
    overview: '多阶段多分支开发演进画布。',
    stats: {
      totalPhases: 1,
      totalNodes: nodes.length,
      mergedCount: 1,
      activeCount: 1,
      agentNativeCount: 2,
      branchLensTaskCount: 1,
      aiOrStaticCount: 3,
    },
    phases: [
      {
        id: 'p1',
        order: 1,
        title: '核心认证与主干演进',
        goal: '建立认证闭环',
        summary: '',
        nodeIds: nodes.map((n) => n.id),
      },
    ],
    nodes,
    edges,
    fullMarkdown: '# rich-app',
    ...overrides,
  };
}

function buildSynthetic120x40(): {
  phases: ChroniclePhase[];
  nodes: ChronicleNode[];
  edges: ChronicleEdge[];
} {
  const phases: ChroniclePhase[] = [
    { id: 'p1', order: 1, title: '阶段一：核心架构', goal: '基础骨架', summary: '', nodeIds: [] },
    { id: 'p2', order: 2, title: '阶段二：功能扩展', goal: '多端协同', summary: '', nodeIds: [] },
    { id: 'p3', order: 3, title: '阶段三：性能优化', goal: '稳定交付', summary: '', nodeIds: [] },
  ];
  const nodes: ChronicleNode[] = [];
  const edges: ChronicleEdge[] = [];
  const baseTs = Date.parse('2026-01-01T00:00:00.000Z');

  for (let i = 0; i < 120; i += 1) {
    const sha = `${String(i + 1).padStart(7, '0')}abcdef0123456789`.slice(0, 14);
    const id = `trunk:${sha}`;
    const phaseId = i < 40 ? 'p1' : i < 80 ? 'p2' : 'p3';
    const hasTag = i === 0 || i === 39 || i === 79 || i === 119;
    const tagLabel = hasTag ? `（v0.${Math.floor(i / 40) + 1}.0）` : '';
    nodes.push({
      id,
      phaseId,
      ref: 'main',
      title: `主干提交 #${i + 1}${tagLabel}`,
      sha,
      shortSha: sha.slice(0, 7),
      parentRef: 'main',
      mergeBaseSha: sha,
      status: 'trunk',
      timestamp: new Date(baseTs + i * 3600_000).toISOString(),
      requirementOrigin: `阶段需求演进记录 #${i + 1}`,
      summary: `主干演进摘要 #${i + 1}`,
      improvements: [`主干改进项 #${i + 1}`],
      impactCategory: i % 2 === 0 ? 'frontend' : 'backend',
      origin: { kind: 'git-static', label: 'Git 记录' },
      evidence: {
        commitShas: [sha],
        commitMessages: [`chore: trunk commit ${i + 1}`],
        changedFilesCount: 3,
        changedFiles: [`src/file-${i}.ts`],
      },
    });
    if (i > 0) {
      const prevId = nodes[i - 1].id;
      edges.push({ id: `trunk:${prevId}->${id}`, fromId: prevId, toId: id, kind: 'trunk' });
    }
  }

  for (let b = 0; b < 40; b += 1) {
    const forkIdx = Math.min(115, 2 + b * 3);
    const mergeIdx = b % 3 !== 0 ? Math.min(119, forkIdx + 2) : -1;
    const forkTrunk = nodes[forkIdx];
    const mergeTrunk = mergeIdx >= 0 ? nodes[mergeIdx] : undefined;
    const sha = `b${String(b + 1).padStart(6, '0')}feedface1234`.slice(0, 14);
    const id = `branch:feat/item-${b + 1}`;
    nodes.push({
      id,
      phaseId: forkTrunk.phaseId,
      ref: `feat/item-${b + 1}`,
      title: `特性分支 #${b + 1}`,
      sha,
      shortSha: sha.slice(0, 7),
      parentRef: 'main',
      mergeBaseSha: forkTrunk.sha,
      mergedIntoRef: mergeTrunk ? 'main' : undefined,
      status: mergeTrunk ? 'merged' : 'active',
      timestamp: new Date(Date.parse(forkTrunk.timestamp) + 1800_000).toISOString(),
      requirementOrigin: `分支需求来源 #${b + 1}`,
      summary: `分支功能交付摘要 #${b + 1}`,
      improvements: [`分支改进 A-${b + 1}`, `分支改进 B-${b + 1}`],
      impactCategory: b % 3 === 0 ? 'fullstack' : 'frontend',
      origin: { kind: 'agent-report', label: '开发 Agent 说明', agentName: 'Codex' },
      evidence: {
        commitShas: [sha],
        commitMessages: [`feat: item ${b + 1}`],
        changedFilesCount: 5,
        changedFiles: [`web/src/item-${b}.tsx`],
      },
    });
    edges.push({ id: `fork:${forkTrunk.id}->${id}`, fromId: forkTrunk.id, toId: id, kind: 'fork' });
    if (mergeTrunk) {
      edges.push({ id: `merge:${id}->${mergeTrunk.id}`, fromId: id, toId: mergeTrunk.id, kind: 'merge' });
    }
  }

  return { phases, nodes, edges };
}

describe('REQ-012-WEB 开发历程画布化（PRE 缺陷修复 + 阶段 A–D 全链路验收）', () => {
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
      repo: {
        repoPath: '/tmp/rich-app',
        repoHash: 'repo-hash-rich',
        repoName: 'rich-app',
        baseBranch: 'main',
        currentBranch: 'main',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: [
          {
            ref: 'main',
            label: 'main',
            sha: '2000000bbbbbbb',
            shortSha: '2000000',
            subject: 'merge',
            author: 'dev',
            date: '2026-11-22T18:00:00.000Z',
            relativeDate: '1 天前',
            isWorkingTree: false,
            isBase: true,
            isCurrent: true,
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
            dirtyFilesCount: 0,
            recentCommits: [],
          },
          {
            ref: 'feat/auth',
            label: 'feat/auth',
            sha: 'aaaa222bbbbbbb',
            shortSha: 'aaaa222',
            subject: 'auth',
            author: 'dev',
            date: '2026-11-21T14:00:00.000Z',
            relativeDate: '2 天前',
            isWorkingTree: false,
            isBase: false,
            isCurrent: false,
            parentBranch: 'main',
            mergeBaseSha: '1000000aaaaaaa',
            mergeBaseShortSha: '1000000',
            ahead: 1,
            behind: 0,
            aheadOfParent: 1,
            lane: 1,
            colorIndex: 1,
            changedFilesCount: 0,
            changedFrontendFilesCount: 0,
            changedFiles: [],
            dirtyFilesCount: 0,
            recentCommits: [],
          },
        ],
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
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    window.localStorage.clear();
  });

  it('PRE #1 + #2 + #3：placeholder 匹配解析格式、repo-file 隐藏清除按钮、SSE chronicle:update 切回自动重拉', async () => {
    // 1. PRE #1: placeholder strictly uses `##` + `- 标题：内容` (no `###`), parses into `feat/auth` entry
    expect(CHRONICLE_MARKDOWN_PLACEHOLDER).toContain('## 阶段一');
    expect(CHRONICLE_MARKDOWN_PLACEHOLDER).not.toContain('### ');
    const bulletMatches = Array.from(
      CHRONICLE_MARKDOWN_PLACEHOLDER.matchAll(/^\s*[-*]\s+(.+?)[：:]\s*(.+)$/gm),
    ).map((m) => ({ title: m[1].trim(), content: m[2].trim() }));
    expect(bulletMatches.some((b) => b.title === 'feat/auth' && b.content.length > 0)).toBe(true);

    // 2. PRE #2: repo-file source MUST hide "清除私有提交" button and show read-only badge/hint
    const repoFileFixture = makeRichChronicle({ agentChronicleSource: 'repo-file' });
    const updatedFixture = makeRichChronicle({
      agentChronicleSource: 'http',
      overview: '已通过 SSE 增量更新的最新历程。',
    });
    const getSpy = vi
      .spyOn(api, 'getProjectChronicle')
      .mockResolvedValueOnce(repoFileFixture)
      .mockResolvedValueOnce(updatedFixture);
    const submitSpy = vi.spyOn(api, 'submitProjectChronicle').mockResolvedValue({
      ok: true,
      chronicle: {
        id: 'chr-ph',
        repoHash: 'repo-hash-rich',
        headSha: '2000000bbbbbbb',
        markdown: CHRONICLE_MARKDOWN_PLACEHOLDER,
        source: 'http',
        createdAt: '2026-11-28T06:10:00Z',
      },
    });

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    expect(container.querySelector('[data-testid="chronicle-repo-file-badge"]')).not.toBeNull();

    // Open "⋯ 更多" menu: verify clear button hidden for read-only repo-file source, then open submit form
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-more-menu-btn"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="chronicle-toolbar-clear-btn"]')).toBeNull();

    await act(async () => {
      (container.querySelector('[data-testid="chronicle-toggle-submit-btn"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="chronicle-clear-private-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="chronicle-repo-file-readonly-hint"]')).not.toBeNull();

    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea.placeholder).toBe(CHRONICLE_MARKDOWN_PLACEHOLDER);
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(textarea, textarea.placeholder);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const form = container.querySelector('[data-testid="chronicle-submit-form"]') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(submitSpy).toHaveBeenCalledWith(
      expect.objectContaining({ markdown: CHRONICLE_MARKDOWN_PLACEHOLDER }),
    );
    expect(getSpy).toHaveBeenCalledTimes(2);
    // Now source is 'http' -> clear button appears inside "⋯ 更多" menu!
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-more-menu-btn"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="chronicle-toolbar-clear-btn"]')).not.toBeNull();

    // 3. PRE #3: switch away from chronicle tab, receive SSE chronicle:update (markStale), switch back -> auto refetch!
    getSpy.mockResolvedValueOnce(makeRichChronicle({ overview: '切回 tab 后自动拉取的最新版' }));
    await act(async () => {
      root.unmount();
    });
    useUiStore.setState({ mode: 'tree' });
    dispatchServerEvent({
      type: 'chronicle:update',
      data: { repoHash: 'repo-hash-rich', updatedAt: '2026-11-28T06:20:00Z' },
    });
    expect(useChronicleStore.getState().staleVersion).toBe(1);

    useUiStore.setState({ mode: 'chronicle' });
    root = createRoot(container);
    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();
    expect(getSpy).toHaveBeenCalledTimes(3);
    expect(container.textContent).toContain('切回 tab 后自动拉取的最新版');
  });

  it('阶段 A + B：transform 镜头与快捷键 IME 防护、切 tab 保持镜头、先布局后过滤坐标零位移与虚线跨越边、拖拽持久化与 Esc 撤销', async () => {
    const fixture = makeRichChronicle();
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(fixture);

    // 1. Layout-first, filter-later coordinate invariance + spanning edge verification
    const baseLayout = computeSwimlaneLayout(fixture.phases, fixture.nodes, fixture.edges, 'main', {
      trunkCollapseEnabled: false,
    });
    const coordMap = new Map(baseLayout.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));

    const filterCases: ChronicleFilters[] = [
      { phaseId: 'all', originGroup: 'agent', conversationSource: 'all', statusGroup: 'all', impact: 'all' },
      { phaseId: 'all', originGroup: 'all', conversationSource: 'all', statusGroup: 'merged', impact: 'all' },
      { phaseId: 'all', originGroup: 'all', conversationSource: 'all', statusGroup: 'all', impact: 'frontend' },
      { phaseId: 'all', originGroup: 'all', conversationSource: 'all', statusGroup: 'trunk', impact: 'all' },
    ];
    for (const filters of filterCases) {
      const filteredLayout = computeSwimlaneLayout(
        fixture.phases,
        fixture.nodes,
        fixture.edges,
        'main',
        { filters, trunkCollapseEnabled: false },
      );
      const expectedYShift = filteredLayout.hasTrunkLane
        ? 0
        : -(SWIMLANE_NODE_H + SWIMLANE_ROW_GAP);
      if (!filteredLayout.hasTrunkLane) {
        expect(filteredLayout.laneLabels).not.toContain('主干 · main');
      }
      for (const ln of filteredLayout.nodes) {
        const basePos = coordMap.get(ln.id)!;
        expect(ln.x).toBe(basePos.x);
        expect(ln.y).toBe(basePos.y + expectedYShift);
      }
    }

    // Filter out intermediate trunk:101 & trunk:102 (keep only 'agent' / 'fullstack' / 'backend' or filter by impact='backend' + trunk:100)
    // Filter out branch:feat/auth by selecting impact='frontend' or originGroup='ai-git' -> trunk:100 -> trunk:200 via hidden trunk:101/102 or branch:feat/auth-sub
    const spanLayout = computeSwimlaneLayout(fixture.phases, fixture.nodes, fixture.edges, 'main', {
      filters: { phaseId: 'all', originGroup: 'all', conversationSource: 'all', statusGroup: 'all', impact: 'config' },
      trunkCollapseEnabled: false,
    });
    expect(spanLayout.nodes.map((n) => n.id)).toEqual(['trunk:100', 'trunk:101', 'trunk:102']);
    // When only trunk:100 and branch:feat/auth-sub are visible (hide feat/auth), spanning edge bridges trunk:100 -> branch:feat/auth-sub
    const spanFocus = computeSwimlaneLayout(fixture.phases, fixture.nodes, fixture.edges, 'main', {
      filters: { phaseId: 'all', originGroup: 'task', conversationSource: 'all', statusGroup: 'all', impact: 'all' },
      trunkCollapseEnabled: false,
    });
    expect(spanFocus.nodes.map((n) => n.id)).toEqual(['branch:feat/auth-sub']);
    // Hide intermediate branch:feat/auth while keeping trunk:100 (git) & trunk:200 (agent) via status=trunk
    const onlyTrunkSpan = computeSwimlaneLayout(fixture.phases, fixture.nodes, fixture.edges, 'main', {
      filters: { phaseId: 'all', originGroup: 'ai-git', conversationSource: 'all', statusGroup: 'all', impact: 'all' },
      trunkCollapseEnabled: true,
    });
    expect(onlyTrunkSpan.nodes.map((n) => n.id)).toEqual(['trunk:100']);
    // Direct test of spanning edge rendered in DOM when intermediate node is filtered out:
    const midHiddenNodes = fixture.nodes.map((n) =>
      n.id === 'trunk:101' || n.id === 'trunk:102' ? { ...n, impactCategory: 'docs' as const } : n,
    );
    const spanned = computeSwimlaneLayout(fixture.phases, midHiddenNodes, fixture.edges, 'main', {
      filters: { phaseId: 'all', originGroup: 'all', conversationSource: 'all', statusGroup: 'trunk', impact: 'all' },
      trunkCollapseEnabled: false,
    });
    expect(spanned.nodes.length).toBe(4);
    const spannedFiltered = computeSwimlaneLayout(fixture.phases, midHiddenNodes, fixture.edges, 'main', {
      filters: { phaseId: 'all', originGroup: 'all', conversationSource: 'all', statusGroup: 'all', impact: 'config' },
      trunkCollapseEnabled: false,
    });
    expect(spannedFiltered.nodes.map((n) => n.id)).toEqual(['trunk:100']);
    // Keep trunk:100 (config) & trunk:200 (config) while trunk:101/102 are docs -> dashed spanning edge trunk:100 -> trunk:200
    const bridgeNodes = midHiddenNodes.map((n) =>
      n.id === 'trunk:200' ? { ...n, impactCategory: 'config' as const } : n,
    );
    const bridgedLayout = computeSwimlaneLayout(fixture.phases, bridgeNodes, fixture.edges, 'main', {
      filters: { phaseId: 'all', originGroup: 'all', conversationSource: 'all', statusGroup: 'all', impact: 'config' },
      trunkCollapseEnabled: false,
    });
    expect(bridgedLayout.edges.some((e) => e.fromId === 'trunk:100' && e.toId === 'trunk:200' && e.spanning)).toBe(true);

    // 2. Mount ChronicleStage: verify transform layer, zoom buttons, IME guard, tab persistence
    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    const viewport = container.querySelector('[data-testid="chronicle-canvas-viewport"]') as HTMLDivElement;
    const transformLayer = container.querySelector('[data-testid="chronicle-canvas-transform"]') as HTMLDivElement;
    expect(viewport).not.toBeNull();
    expect(transformLayer.style.transformOrigin).toBe('0 0');
    expect(transformLayer.style.transform).toContain('scale(');

    // Reset to 100%, then zoom in via bottom bar -> 120%, and verify IME guard + tab persistence
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-zoom-pct"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent).toBe('100%');

    await act(async () => {
      (container.querySelector('[data-testid="chronicle-zoom-in"]') as HTMLButtonElement).click();
    });
    const zoomAfterIn = container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent;
    expect(zoomAfterIn).toBe('120%');

    // Keyboard shortcut ignored during IME composition
    viewport.focus();
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: '0', bubbles: true, isComposing: true }),
      );
    });
    expect(container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent).toBe('120%');

    // Non-IME '0' resets zoom to 100%, then '+' moves back to 120%
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent).toBe('100%');
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent).toBe('120%');

    // Unmount & remount (simulating switching tabs and coming back) -> camera zoom stays 120%!
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();
    expect(container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent).toBe('120%');

    // 3. Card drag >= 5px persists to localStorage; Esc cancels and restores original; 自动整理 clears storage
    const authCard = container.querySelector('[data-chronicle-node-id="branch:feat/auth"]') as HTMLElement;
    const origLeft = Number.parseFloat(authCard.style.left);
    const origTop = Number.parseFloat(authCard.style.top);

    const branchStorageKey = chroniclePositionsStorageKey(
      chronicleCanvasKey('repo-hash-rich', 'branch'),
    );

    // Start drag then press Escape -> must NOT save to localStorage and must keep original coords
    await act(async () => {
      authCard.dispatchEvent(
        makePointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 100, clientY: 100 }),
      );
      document.dispatchEvent(
        makePointerEvent('pointermove', { pointerId: 1, clientX: 160, clientY: 140 }),
      );
    });
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(window.localStorage.getItem(branchStorageKey)).toBeNull();
    expect(Number.parseFloat(authCard.style.left)).toBe(origLeft);

    // Drag >= 5px and release -> persists locked position in localStorage
    await act(async () => {
      authCard.dispatchEvent(
        makePointerEvent('pointerdown', { pointerId: 2, button: 0, clientX: 100, clientY: 100 }),
      );
      document.dispatchEvent(
        makePointerEvent('pointermove', { pointerId: 2, clientX: 220, clientY: 160 }),
      );
      document.dispatchEvent(
        makePointerEvent('pointerup', { pointerId: 2, clientX: 220, clientY: 160 }),
      );
    });
    await flush();

    const storedRaw = window.localStorage.getItem(branchStorageKey);
    expect(storedRaw).not.toBeNull();
    const stored = JSON.parse(storedRaw!) as Record<string, { x: number; y: number }>;
    expect(stored['branch:feat/auth']).toBeDefined();
    expect(stored['branch:feat/auth'].x).toBeGreaterThan(origLeft);

    // Drag another card and fire window blur -> commits current position instead of snapping back
    const subCard = container.querySelector('[data-chronicle-node-id="branch:feat/auth-sub"]') as HTMLElement;
    const subOrigLeft = Number.parseFloat(subCard.style.left);
    await act(async () => {
      subCard.dispatchEvent(
        makePointerEvent('pointerdown', { pointerId: 3, button: 0, clientX: 50, clientY: 50 }),
      );
      document.dispatchEvent(
        makePointerEvent('pointermove', { pointerId: 3, clientX: 110, clientY: 80 }),
      );
      window.dispatchEvent(new Event('blur'));
    });
    await flush();
    const storedAfterBlur = JSON.parse(
      window.localStorage.getItem(branchStorageKey)!,
    ) as Record<string, { x: number; y: number }>;
    expect(storedAfterBlur['branch:feat/auth-sub']?.x).toBeGreaterThan(subOrigLeft);

    // Click "自动整理" inside "⋯ 更多" menu -> clears stored positions!
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-more-menu-btn"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-auto-arrange-btn"]') as HTMLButtonElement).click();
    });
    await flush();
    expect(window.localStorage.getItem(branchStorageKey)).toBeNull();
    const afterArrangeCard = container.querySelector(
      '[data-chronicle-node-id="branch:feat/auth"]',
    ) as HTMLElement;
    expect(Number.parseFloat(afterArrangeCard.style.left)).toBe(origLeft);
    expect(Number.parseFloat(afterArrangeCard.style.top)).toBe(origTop);
  });

  it('阶段 C：聚焦/折叠不移动镜头、主干默认折叠单段展开、120 主干 + 40 分支虚拟化与远景短卡性能对比', async () => {
    const fixture = makeRichChronicle();
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(fixture);

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    // Switch to 「完整提交」 granularity where trunk milestone folding ("主干精简") applies
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-granularity-commit"]') as HTMLButtonElement).click();
    });
    await flush();

    // Default trunk folding ON in commit granularity: trunk:101 & trunk:102 collapsed into 1 segment pill ("2 个提交")
    const segPill = container.querySelector('[data-testid="chronicle-trunk-segment"]') as HTMLButtonElement;
    expect(segPill).not.toBeNull();
    expect(segPill.textContent).toContain('2 个提交');
    expect(container.querySelector('[data-chronicle-node-id="trunk:101"]')).toBeNull();

    // Record camera before folding & focusing
    const transformBefore = (
      container.querySelector('[data-testid="chronicle-canvas-transform"]') as HTMLDivElement
    ).style.transform;

    // Click segment pill -> expands trunk:101 & trunk:102 in-place without moving camera
    await act(async () => {
      segPill.click();
    });
    expect(container.querySelector('[data-chronicle-node-id="trunk:101"]')).not.toBeNull();
    expect(
      (container.querySelector('[data-testid="chronicle-canvas-transform"]') as HTMLDivElement).style
        .transform,
    ).toBe(transformBefore);

    // Fold branch:feat/auth subtree -> hides feat/auth-sub and shows +1 badge, camera unchanged
    const foldBtn = container.querySelector(
      '[data-testid="chronicle-collapse-btn-branch:feat/auth"]',
    ) as HTMLButtonElement;
    await act(async () => {
      foldBtn.click();
    });
    expect(container.querySelector('[data-chronicle-node-id="branch:feat/auth-sub"]')).toBeNull();
    expect(foldBtn.textContent).toContain('+1');
    expect(
      (container.querySelector('[data-testid="chronicle-canvas-transform"]') as HTMLDivElement).style
        .transform,
    ).toBe(transformBefore);

    // Unfold back
    await act(async () => {
      foldBtn.click();
    });
    expect(container.querySelector('[data-chronicle-node-id="branch:feat/auth-sub"]')).not.toBeNull();

    // Focus subtree on branch:feat/auth -> keeps only feat/auth & feat/auth-sub, camera unchanged
    const focusBtn = container.querySelector(
      '[data-testid="chronicle-focus-btn-branch:feat/auth"]',
    ) as HTMLButtonElement;
    await act(async () => {
      focusBtn.click();
    });
    expect(container.querySelector('[data-testid="chronicle-focus-banner"]')).not.toBeNull();
    expect(container.querySelector('[data-chronicle-node-id="trunk:200"]')).toBeNull();
    expect(container.querySelector('[data-chronicle-node-id="branch:feat/auth"]')).not.toBeNull();
    expect(container.querySelector('[data-chronicle-node-id="branch:feat/auth-sub"]')).not.toBeNull();
    expect(
      (container.querySelector('[data-testid="chronicle-canvas-transform"]') as HTMLDivElement).style
        .transform,
    ).toBe(transformBefore);

    // Exit focus -> camera unchanged
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-exit-focus-btn"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-chronicle-node-id="trunk:200"]')).not.toBeNull();
    expect(
      (container.querySelector('[data-testid="chronicle-canvas-transform"]') as HTMLDivElement).style
        .transform,
    ).toBe(transformBefore);

    // Synthetic 120 trunk + 40 branches virtualization + trunk column reduction + performance measurement
    const synth = buildSynthetic120x40();

    // Count exact expected milestones (trunk nodes with fork/merge anchor OR tag)
    const anchorIds = new Set<string>();
    for (const e of synth.edges) {
      if (e.kind === 'fork' || e.kind === 'merge') {
        if (e.fromId.startsWith('trunk:')) anchorIds.add(e.fromId);
        if (e.toId.startsWith('trunk:')) anchorIds.add(e.toId);
      }
    }
    const expectedMilestoneTrunkCount = synth.nodes.filter(
      (n) => n.status === 'trunk' && (anchorIds.has(n.id) || /（v0\.\d+\.0）/.test(n.title)),
    ).length;

    const collapsedLayout = computeSwimlaneLayout(synth.phases, synth.nodes, synth.edges, 'main', {
      trunkCollapseEnabled: true,
    });
    expect(collapsedLayout.keptTrunkColumns).toBe(expectedMilestoneTrunkCount);

    // Mount 120+40 with zoom=1 (detail mode) -> mountedCards <= 80, mountedEdges <= 640
    const mountRunsDetail: number[] = [];
    let detailMountedCards = 0;
    let detailMountedEdges = 0;
    let detailDomNodes = 0;
    for (let r = 0; r < 3; r += 1) {
      const box = document.createElement('div');
      document.body.appendChild(box);
      const rRoot = createRoot(box);
      const t0 = performance.now();
      await act(async () => {
        rRoot.render(
          <ChronicleSwimlaneGraph
            baseBranch="main"
            phases={synth.phases}
            nodes={synth.nodes}
            edges={synth.edges}
            selectedNodeId={null}
            trunkCollapseEnabled
            savedCamera={{ x: 0, y: 0, zoom: 1 }}
            cameraInitialized
            onSelectNode={() => {}}
          />,
        );
      });
      mountRunsDetail.push(performance.now() - t0);
      detailMountedCards = box.querySelectorAll('[data-chronicle-node-id]').length;
      detailMountedEdges = box.querySelectorAll('[data-edge-kind]').length;
      detailDomNodes = box.querySelectorAll('*').length;
      expect(detailMountedCards).toBeGreaterThan(0);
      expect(detailMountedCards).toBeLessThanOrEqual(80);
      expect(detailMountedEdges).toBeLessThanOrEqual(640);
      expect(box.querySelectorAll('[data-overview-card="false"]').length).toBe(detailMountedCards);
      await act(async () => {
        rRoot.unmount();
      });
      box.remove();
    }

    // Mount 120+40 with zoom=0.4 (overview mode) -> short cards <= 320, no .bl-ch-node-origin summary DOM
    const ovBox = document.createElement('div');
    document.body.appendChild(ovBox);
    const ovRoot = createRoot(ovBox);
    const tOv0 = performance.now();
    await act(async () => {
      ovRoot.render(
        <ChronicleSwimlaneGraph
          baseBranch="main"
          phases={synth.phases}
          nodes={synth.nodes}
          edges={synth.edges}
          selectedNodeId={null}
          trunkCollapseEnabled
          savedCamera={{ x: 0, y: 0, zoom: 0.4 }}
          cameraInitialized
          onSelectNode={() => {}}
        />,
      );
    });
    const ovMountMs = performance.now() - tOv0;
    const ovMountedCards = ovBox.querySelectorAll('[data-chronicle-node-id]').length;
    const ovMountedEdges = ovBox.querySelectorAll('[data-edge-kind]').length;
    expect(ovMountedCards).toBeGreaterThan(0);
    expect(ovMountedCards).toBeLessThanOrEqual(320);
    expect(ovMountedEdges).toBeLessThanOrEqual(640);
    expect(ovBox.querySelectorAll('[data-overview-card="true"]').length).toBe(ovMountedCards);
    expect(ovBox.querySelectorAll('.bl-ch-node-origin').length).toBe(0);
    await act(async () => {
      ovRoot.unmount();
    });
    ovBox.remove();

    const medianDetailMs = [...mountRunsDetail].sort((a, b) => a - b)[1];
    console.log(
      '[REQ-012-AFTER]',
      JSON.stringify({
        totalInputNodes: synth.nodes.length,
        keptTrunkColumns: collapsedLayout.keptTrunkColumns,
        collapsedTrunkHidden: collapsedLayout.hiddenTrunkCount,
        canvasWidthCollapsedPx: collapsedLayout.width,
        detailMountMedianMs: Number(medianDetailMs.toFixed(2)),
        detailMountedCards,
        detailMountedEdges,
        detailDomNodes,
        overviewMountMs: Number(ovMountMs.toFixed(2)),
        overviewMountedCards: ovMountedCards,
        overviewMountedEdges: ovMountedEdges,
      }),
    );
  });

  it('阶段 D：从节点发起任务 / fork 新分支透传 sourceSha，选区 1..4000 字弹出带入任务条与快捷补充词、>4000 字隐藏', async () => {
    const fixture = makeRichChronicle();
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(fixture);
    vi.spyOn(api, 'getCodexSessions').mockResolvedValue({
      available: false,
      codexHome: '/tmp/.codex',
      repoPath: '/tmp/rich-app',
      matchedProjects: [],
      allProjects: [],
      sessions: [],
    });
    const createTaskSpy = vi.spyOn(api, 'createTask').mockResolvedValue({
      id: 'task-from-node',
      repoHash: 'repo-hash-rich',
      kind: 'code-change',
      title: '派生任务',
      instruction: 'ok',
      sourceRef: 'feat/auth',
      sourceSha: 'aaaa222bbbbbbb',
      taskBranch: 'bl/task-from-node',
      worktreePath: null,
      context: { regions: [] },
      mode: 'direct',
      agent: 'codex',
      status: 'running',
      createdAt: '2026-11-28T06:30:00Z',
      updatedAt: '2026-11-28T06:30:00Z',
      version: 1,
    });

    await act(async () => {
      root.render(
        <>
          <ChronicleStage />
          <TaskComposer />
        </>,
      );
    });
    await flush();

    // Open drawer for feat/auth
    await act(async () => {
      (container.querySelector('[data-chronicle-node-id="branch:feat/auth"]') as HTMLElement).click();
    });
    await flush(60);

    // 1. Launch via "基于此节点发起任务" and submit -> POST /api/tasks carries exact sourceSha
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-launch-task-btn"]') as HTMLButtonElement).click();
    });
    await flush();

    expect(useTaskStore.getState().composerDraft?.sourceRef).toBe('feat/auth');
    expect(useTaskStore.getState().composerDraft?.sourceSha).toBe('aaaa222bbbbbbb');
    expect(useTaskStore.getState().composerDraft?.defaultInstruction).toContain(
      '解决受保护页面多分支对比频繁跳转登录页的痛点',
    );
    expect(container.querySelector('[data-testid="task-composer-source-sha"]')?.textContent).toContain(
      'aaaa222',
    );

    const composerForm = document.querySelector('#bl-task-composer-form') as HTMLFormElement;
    await act(async () => {
      composerForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(createTaskSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceRef: 'feat/auth',
        sourceSha: 'aaaa222bbbbbbb',
      }),
    );

    // 2. Launch via "从此节点 fork 新分支" -> prefilled with fork wording + sourceSha
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-fork-task-btn"]') as HTMLButtonElement).click();
    });
    expect(useTaskStore.getState().composerDraft?.sourceSha).toBe('aaaa222bbbbbbb');
    expect(useTaskStore.getState().composerDraft?.defaultInstruction).toContain('派生新分支');
    act(() => {
      useTaskStore.getState().closeComposer();
    });

    // 3. Drawer selection 1..4000 chars -> shows selection bar, editable quick phrase persists, brings quote into composer
    const selectableCallout = container.querySelector('[data-chronicle-selectable="true"]') as HTMLElement;
    const textNode = selectableCallout.firstChild!;
    const mockSelection = (text: string) => {
      vi.spyOn(window, 'getSelection').mockReturnValue({
        rangeCount: 1,
        isCollapsed: false,
        toString: () => text,
        getRangeAt: () =>
          ({
            startContainer: textNode,
            endContainer: textNode,
          }) as unknown as Range,
        removeAllRanges: vi.fn(),
      } as unknown as Selection);
    };

    // > 4000 chars must NOT show selection bar
    mockSelection('测'.repeat(4001));
    await act(async () => {
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(container.querySelector('[data-testid="chronicle-selection-bar"]')).toBeNull();

    // Valid selection (<= 4000 chars) shows selection bar with default quick phrases
    mockSelection('解决受保护页面多分支对比频繁跳转登录页');
    await act(async () => {
      document.dispatchEvent(new Event('selectionchange'));
    });
    const selBar = container.querySelector('[data-testid="chronicle-selection-bar"]') as HTMLElement;
    expect(selBar).not.toBeNull();
    expect(selBar.textContent).toContain('展开说明');
    expect(selBar.textContent).toContain('补测试');

    // Add a custom quick phrase and verify localStorage persistence
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-quick-phrases-edit-btn"]') as HTMLButtonElement).click();
    });
    const phraseInput = container.querySelector(
      '[data-testid="chronicle-quick-phrase-input"]',
    ) as HTMLInputElement;
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      inputSetter?.call(phraseInput, '补边界单测');
      phraseInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-quick-phrase-add-btn"]') as HTMLButtonElement).click();
    });
    expect(window.localStorage.getItem('branch-lens:chronicle-quick-phrases:v1')).toContain(
      '补边界单测',
    );

    // Click quick phrase "补测试" -> opens composer with quoted selection + quick phrase + sourceSha
    const phraseBtn = Array.from(selBar.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('补测试'),
    ) as HTMLButtonElement;
    await act(async () => {
      phraseBtn.click();
    });
    const draft = useTaskStore.getState().composerDraft;
    expect(draft?.sourceRef).toBe('feat/auth');
    expect(draft?.sourceSha).toBe('aaaa222bbbbbbb');
    expect(draft?.defaultInstruction).toContain('解决受保护页面多分支对比频繁跳转登录页');
    expect(draft?.defaultInstruction).toContain('补测试');
  });
});
