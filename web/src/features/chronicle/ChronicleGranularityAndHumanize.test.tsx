// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { dispatchServerEvent } from '../../hooks/useServerEvents';
import {
  useChronicleStore,
  useRepoStore,
  useTaskStore,
  useUiStore,
} from '../../stores';
import { CHRONICLE_GRANULARITY_STORAGE_KEY } from '../../stores/chronicleStore';
import type { ChronicleGranularity, ProjectChronicle, RepoTreeResponse } from '../../types';
import { ChronicleStage } from './ChronicleStage';
import { chronicleCanvasKey, useChronicleViewStore } from './chronicleViewStore';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeRepoTree(): RepoTreeResponse {
  return {
    repoPath: '/tmp/req015-app',
    repoHash: 'hash-req015',
    repoName: 'req015-app',
    baseBranch: 'main',
    currentBranch: 'main',
    framework: 'vite',
    packageManager: 'npm',
    detectedDevCommand: 'npm run dev',
    branches: [],
    instances: {},
  };
}

function makeBranchChronicle(overrides: Partial<ProjectChronicle> = {}): ProjectChronicle {
  return {
    granularity: 'branch',
    repoPath: '/tmp/req015-app',
    repoName: 'req015-app',
    baseBranch: 'main',
    fingerprint: 'fp-branch-1',
    generatedAt: '2026-11-28T09:00:00.000Z',
    cached: false,
    sourceMode: 'agent-first',
    primaryOrigin: 'ai-synthesis',
    aiPowered: true,
    aiEnriching: false,
    aiPendingCount: 0,
    overview: '按分支聚合的项目开发历程总览。',
    stats: {
      totalPhases: 1,
      totalNodes: 2,
      mergedCount: 1,
      activeCount: 0,
      agentNativeCount: 0,
      branchLensTaskCount: 0,
      aiOrStaticCount: 2,
    },
    phases: [
      {
        id: 'p1',
        order: 1,
        title: '核心架构与界面优化',
        goal: '打通主干里程碑并优化画布体验',
        summary: '',
        nodeIds: ['trunk:ms-1', 'branch:feat/canvas'],
      },
    ],
    nodes: [
      {
        id: 'trunk:ms-1',
        phaseId: 'p1',
        ref: 'main',
        title: '初始化项目架构与画布底座',
        rawTitle: 'chore(init): bootstrap vite + react workspace & baseline v0.1.0',
        sha: '1111111aaaaaaa',
        shortSha: '1111111',
        parentRef: 'main',
        mergeBaseSha: '1111111aaaaaaa',
        status: 'trunk',
        timestamp: '2026-11-20T09:00:00.000Z',
        requirementOrigin: '原始需求尚未记录',
        hasRecordedRequirement: false,
        summary: '搭建前端工程骨架、路由框架与核心样式令牌，并合并了早期基础提交。',
        improvements: ['建立基础工程与样式系统'],
        impactCategory: 'config',
        origin: { kind: 'ai-synthesis', label: 'AI 综合整理' },
        evidence: {
          commitShas: ['1111111aaaaaaa', '1111110bbbbbbb'],
          commitMessages: ['chore: init', 'chore: tokens'],
          changedFilesCount: 12,
          changedFiles: ['package.json', 'web/src/main.tsx'],
        },
        branchMeta: {
          commitCount: 8,
          absorbedTrunkCommits: 6,
          isMilestone: true,
          tagNames: ['v0.1.0'],
        },
      },
      {
        id: 'branch:feat/canvas',
        phaseId: 'p1',
        ref: 'feat/canvas-60fps',
        title: '开发历程画布升级至 60fps 流畅交互',
        rawTitle: 'feat(chronicle): ref-driven camera & viewport svg',
        sha: '2222222ccccccc',
        shortSha: '2222222',
        parentRef: 'main',
        mergeBaseSha: '1111111aaaaaaa',
        mergedIntoRef: 'main',
        status: 'merged',
        timestamp: '2026-11-24T12:00:00.000Z',
        requirementOrigin: '原始需求尚未记录',
        hasRecordedRequirement: false,
        summary: '将镜头控制改为直接写入 DOM 与固定视口 SVG，消除拖拽和平移时的卡顿掉帧。',
        improvements: ['移除重型毛玻璃模糊', '实现单卡拖拽关联边增量更新'],
        impactCategory: 'frontend',
        origin: { kind: 'git-static', label: 'Git 记录' },
        evidence: {
          commitShas: ['2222222ccccccc', '2222221ddddddd', '2222220eeeeeee'],
          commitMessages: ['perf: camera ref', 'perf: svg', 'perf: css'],
          changedFilesCount: 9,
          changedFiles: ['web/src/features/chronicle/useCanvasCamera.ts'],
        },
        branchMeta: {
          commitCount: 3,
        },
      },
    ],
    edges: [{ id: 'fork:ms1->canvas', fromId: 'trunk:ms-1', toId: 'branch:feat/canvas', kind: 'fork' }],
    fullMarkdown: '# Branch Chronicle',
    ...overrides,
  };
}

function makeRequirementChronicle(overrides: Partial<ProjectChronicle> = {}): ProjectChronicle {
  return {
    granularity: 'requirement',
    repoPath: '/tmp/req015-app',
    repoName: 'req015-app',
    baseBranch: 'main',
    fingerprint: 'fp-req-1',
    generatedAt: '2026-11-28T09:05:00.000Z',
    cached: false,
    sourceMode: 'agent-first',
    primaryOrigin: 'agent-chronicle',
    aiPowered: true,
    overview: '按对话需求聚合的开发历程。',
    stats: {
      totalPhases: 1,
      totalNodes: 3,
      mergedCount: 2,
      activeCount: 1,
      agentNativeCount: 2,
      branchLensTaskCount: 0,
      aiOrStaticCount: 1,
    },
    phases: [
      {
        id: 'req-p1',
        order: 1,
        title: '需求迭代主线',
        goal: '完整追溯多来源需求对话与代码落地',
        summary: '',
        nodeIds: ['req:1', 'req:2', 'req:3'],
      },
    ],
    nodes: [
      {
        id: 'req:1',
        phaseId: 'req-p1',
        ref: 'feat/dsh-sync',
        title: '打通 DSH 对话历史只读聚合',
        sha: 'aaaa111bbbbbbb',
        shortSha: 'aaaa111',
        parentRef: 'main',
        mergeBaseSha: '00000001111111',
        status: 'merged',
        timestamp: '2026-11-25T10:00:00.000Z',
        requirementOrigin: '请把 DSH 对话中的需求轮次也汇总进开发历程，别只看 Git 提交。',
        hasRecordedRequirement: true,
        summary: '只读解析 DSH 对话轮次并与同时间窗口分支自动关联。',
        improvements: ['新增 DSH 对话只读扫描器'],
        impactCategory: 'backend',
        origin: {
          kind: 'agent-chronicle',
          conversationSource: 'dsh',
          label: 'DSH 对话',
        },
        evidence: { commitShas: ['aaaa111bbbbbbb'], changedFilesCount: 5 },
        requirementMeta: {
          turnIndex: 1,
          conversationSource: 'dsh',
          sessionId: 'dsh-sess-1',
          sessionTitle: 'BranchLens 演进规划会话',
          userPrompt: '请把 DSH 对话中的需求轮次也汇总进开发历程，别只看 Git 提交。',
          outcomeSummary: '已完成 DSH 对话轮次提取，并自动映射到对应分支提交。',
          linkedRefs: ['feat/dsh-sync', 'main'],
          linkedCommitCount: 4,
        },
      },
      {
        id: 'req:2',
        phaseId: 'req-p1',
        ref: 'dev/agent-integration',
        title: '新增三粒度切换器并默认按分支展示',
        sha: 'bbbb222ccccccc',
        shortSha: 'bbbb222',
        parentRef: 'main',
        mergeBaseSha: 'aaaa111bbbbbbb',
        status: 'active',
        timestamp: '2026-11-26T14:00:00.000Z',
        requirementOrigin: '默认别展示太多零散提交，默认按分支看，需要时能切到按对话需求和完整提交。',
        hasRecordedRequirement: true,
        summary: '提供按分支、按对话需求、完整提交三态切换并记住用户选择。',
        improvements: ['三粒度切换器持久化'],
        impactCategory: 'frontend',
        origin: {
          kind: 'agent-chronicle',
          conversationSource: 'codex',
          label: 'Codex 对话',
        },
        evidence: { commitShas: ['bbbb222ccccccc'], changedFilesCount: 7 },
        requirementMeta: {
          turnIndex: 2,
          conversationSource: 'codex',
          sessionId: 'codex-sess-2',
          sessionTitle: '前端三粒度交互设计',
          userPrompt: '默认别展示太多零散提交，默认按分支看，需要时能切到按对话需求和完整提交。',
          linkedRefs: ['dev/agent-integration'],
          linkedCommitCount: 2,
        },
      },
      {
        id: 'req:3',
        phaseId: 'req-p1',
        ref: 'main',
        title: '修复历史脚本路径兼容问题',
        rawTitle: 'fix(scripts): normalize win32 path separator',
        sha: 'cccc333ddddddd',
        shortSha: 'cccc333',
        parentRef: 'main',
        mergeBaseSha: 'bbbb222ccccccc',
        status: 'trunk',
        timestamp: '2026-11-27T16:00:00.000Z',
        requirementOrigin: '原始需求尚未记录',
        hasRecordedRequirement: false,
        summary: '统一脚本路径分隔符，避免跨平台执行异常。',
        improvements: [],
        impactCategory: 'config',
        origin: {
          kind: 'git-static',
          conversationSource: 'git-inferred',
          label: 'Git 归纳',
        },
        evidence: { commitShas: ['cccc333ddddddd'], changedFilesCount: 2 },
        requirementMeta: {
          turnIndex: 3,
          conversationSource: 'git-inferred',
          userPrompt: '',
          linkedRefs: ['main'],
          linkedCommitCount: 1,
        },
      },
    ],
    edges: [
      { id: 't:req1->req2', fromId: 'req:1', toId: 'req:2', kind: 'trunk' },
      { id: 't:req2->req3', fromId: 'req:2', toId: 'req:3', kind: 'trunk' },
    ],
    fullMarkdown: '# Requirement Chronicle',
    ...overrides,
  };
}

function makeCommitChronicle(): ProjectChronicle {
  return {
    ...makeBranchChronicle({
      granularity: 'commit',
      fingerprint: 'fp-commit-1',
      overview: '完整提交粒度视图。',
    }),
  };
}

async function flush(ms = 30): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

describe('REQ-015-WEB + REQ-017-WEB 三粒度切换、卡片人话展示、抽屉溯源与 SSE 原地润色', () => {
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
    useChronicleViewStore.getState().resetAll();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    window.localStorage.clear();
  });

  it('默认进入按分支粒度、持久化切换三粒度、竞态丢弃晚到的旧粒度响应，且仅完整提交显示主干精简开关', async () => {
    let resolveSlowReq!: (val: ProjectChronicle) => void;
    const slowReqPromise = new Promise<ProjectChronicle>((resolve) => {
      resolveSlowReq = resolve;
    });

    const getSpy = vi
      .spyOn(api, 'getProjectChronicle')
      .mockImplementation(async (_refresh?: boolean, g: ChronicleGranularity = 'branch') => {
        if (g === 'branch') return makeBranchChronicle();
        if (g === 'requirement') return slowReqPromise;
        return makeCommitChronicle();
      });

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    // 1. Default granularity is 'branch', trunk collapse button hidden in branch mode
    expect(useChronicleStore.getState().granularity).toBe('branch');
    expect(getSpy).toHaveBeenCalledWith(false, 'branch');
    expect(
      container.querySelector('[data-testid="chronicle-granularity-branch"]')?.getAttribute('aria-checked'),
    ).toBe('true');
    expect(container.querySelector('[data-testid="chronicle-trunk-collapse-toggle"]')).toBeNull();

    // 2. Rapid switch: branch -> requirement (slow) -> commit (fast)
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-granularity-requirement"]') as HTMLButtonElement).click();
    });
    expect(window.localStorage.getItem(CHRONICLE_GRANULARITY_STORAGE_KEY)).toBe('requirement');
    // Shows clean loading placeholder instead of flashing branch cards while switching granularity
    expect(container.querySelector('[data-testid="chronicle-granularity-loading"]')).not.toBeNull();

    await act(async () => {
      (container.querySelector('[data-testid="chronicle-granularity-commit"]') as HTMLButtonElement).click();
    });
    await flush();

    expect(window.localStorage.getItem(CHRONICLE_GRANULARITY_STORAGE_KEY)).toBe('commit');
    expect(useChronicleStore.getState().chronicle?.granularity).toBe('commit');
    expect(container.querySelector('[data-testid="chronicle-trunk-collapse-toggle"]')).not.toBeNull();

    // 3. Late 'requirement' response arrives AFTER 'commit' -> MUST be discarded!
    await act(async () => {
      resolveSlowReq(makeRequirementChronicle());
      await slowReqPromise;
    });
    await flush();
    expect(useChronicleStore.getState().granularity).toBe('commit');
    expect(useChronicleStore.getState().chronicle?.granularity).toBe('commit');
    expect(container.querySelector('[data-testid="chronicle-trunk-collapse-toggle"]')).not.toBeNull();
    // REQ-027 Sub-item A: redundant auto-generated overview sentence is not rendered in header
    expect(container.querySelector('[data-testid="chronicle-overview-inline"]')).toBeNull();
  });

  it('按分支展示聚合提交数与吸收历史提交；按对话需求展示 #turnIndex、多来源徽标、关联提交与抽屉完整需求原文', async () => {
    vi.spyOn(api, 'getProjectChronicle').mockImplementation(
      async (_refresh?: boolean, g: ChronicleGranularity = 'branch') => {
        if (g === 'requirement') return makeRequirementChronicle();
        return makeBranchChronicle();
      },
    );

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    // Branch granularity card metadata (REQ-026 merged single-line git coord + commit count)
    const milestoneCard = container.querySelector('[data-chronicle-node-id="trunk:ms-1"]') as HTMLElement;
    expect(milestoneCard.querySelector('[data-testid="chronicle-branch-commits"]')?.textContent).toBe(
      '8 提交',
    );
    expect(milestoneCard.textContent).toContain('含 6 历史提交');

    // Switch to requirement granularity
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-granularity-requirement"]') as HTMLButtonElement).click();
    });
    await flush();

    const dshCard = container.querySelector('[data-chronicle-node-id="req:1"]') as HTMLElement;
    const codexCard = container.querySelector('[data-chronicle-node-id="req:2"]') as HTMLElement;
    const gitCard = container.querySelector('[data-chronicle-node-id="req:3"]') as HTMLElement;
    expect(dshCard.textContent).toContain('#1');
    expect(dshCard.textContent).toContain('✦ DSH 对话');
    expect(dshCard.querySelector('[data-testid="chronicle-req-commits"]')?.textContent).toBe('4 提交');
    expect(codexCard.textContent).toContain('#2');
    expect(codexCard.textContent).toContain('✦ Codex 对话');
    expect(gitCard.textContent).toContain('#3');
    expect(gitCard.textContent).toContain('Git 归纳');
    // Pure Git-inferred requirement node MUST NOT display '原始需求尚未记录'
    expect(gitCard.textContent).not.toContain('原始需求尚未记录');

    // Open drawer for DSH turn #1 -> full userPrompt & outcomeSummary upfront; sessionTitle & linkedRefs inside tech panel (REQ-026)
    await act(async () => {
      dshCard.click();
    });
    await flush();

    const drawer = container.querySelector('[data-testid="chronicle-detail-drawer"]') as HTMLElement;
    expect(drawer).not.toBeNull();
    expect(drawer.querySelector('[data-testid="chronicle-drawer-turn-badge"]')?.textContent).toBe('#1');
    expect(drawer.querySelector('[data-testid="chronicle-drawer-requirement-text"]')?.textContent).toContain(
      '请把 DSH 对话中的需求轮次也汇总进开发历程',
    );
    expect(drawer.textContent).toContain('已完成 DSH 对话轮次提取');
    expect(drawer.querySelector('[data-testid="chronicle-drawer-session-title"]')).toBeNull();
    expect(drawer.querySelector('[data-testid="chronicle-drawer-linked-refs"]')).toBeNull();

    await act(async () => {
      (drawer.querySelector('[data-testid="chronicle-tech-details-toggle"]') as HTMLButtonElement).click();
    });
    expect(drawer.querySelector('[data-testid="chronicle-drawer-session-title"]')?.textContent).toContain(
      'BranchLens 演进规划会话',
    );
    expect(drawer.querySelector('[data-testid="chronicle-drawer-linked-refs"]')?.textContent).toContain(
      'feat/dsh-sync',
    );
  });

  it('REQ-017: 纯 Git 节点在画布与编年视图展示人话 summary 且零出现「原始需求尚未记录」，抽屉保留 rawTitle 溯源、诚实提示与任务指令回退', async () => {
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(makeBranchChronicle());

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    // Swimlane canvas cards: ZERO '原始需求尚未记录', show AI 解读 / 改动 + summary
    const stageText = container.textContent ?? '';
    expect(stageText).not.toContain('原始需求尚未记录');

    const aiCard = container.querySelector('[data-chronicle-node-id="trunk:ms-1"]') as HTMLElement;
    const gitCard = container.querySelector('[data-chronicle-node-id="branch:feat/canvas"]') as HTMLElement;
    expect(aiCard.textContent).toContain('AI 解读');
    expect(aiCard.textContent).toContain('搭建前端工程骨架');
    expect(gitCard.textContent).toContain('改动');
    expect(gitCard.textContent).toContain('消除拖拽和平移时的卡顿掉帧');

    // Open drawer on pure Git card -> rawTitle traceability inside tech details (REQ-026) + calm honest hint + task launch uses summary
    await act(async () => {
      gitCard.click();
    });
    await flush();

    const drawer = container.querySelector('[data-testid="chronicle-detail-drawer"]') as HTMLElement;
    expect(drawer.querySelector('[data-testid="chronicle-raw-title"]')).toBeNull();
    await act(async () => {
      (drawer.querySelector('[data-testid="chronicle-tech-details-toggle"]') as HTMLButtonElement).click();
    });
    expect(drawer.querySelector('[data-testid="chronicle-raw-title"]')?.textContent).toContain(
      'feat(chronicle): ref-driven camera & viewport svg',
    );
    expect(drawer.querySelector('[data-testid="chronicle-unrecorded-requirement-hint"]')?.textContent).toContain(
      '原始需求未记录；上方标题与说明由系统结合提交记录与改动文件自动整理',
    );
    expect(drawer.textContent).not.toContain('原始需求尚未记录');

    // Launch task from unrecorded Git node -> instruction uses summary instead of placeholder
    await act(async () => {
      (drawer.querySelector('[data-testid="chronicle-launch-task-btn"]') as HTMLButtonElement).click();
    });
    const draft = useTaskStore.getState().composerDraft;
    expect(draft?.defaultInstruction).toContain('消除拖拽和平移时的卡顿掉帧');
    expect(draft?.defaultInstruction).not.toContain('原始需求尚未记录');

    // Switch to timeline view -> also ZERO '原始需求尚未记录'
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-tab-timeline"]') as HTMLButtonElement).click();
    });
    const tlView = container.querySelector('[data-testid="chronicle-timeline-view"]') as HTMLElement;
    expect(tlView).not.toBeNull();
    expect(tlView.textContent).not.toContain('原始需求尚未记录');
    expect(tlView.textContent).toContain('搭建前端工程骨架');
  });

  it('REQ-017: aiEnriching 展示顶栏润色胶囊，忽略异粒度 SSE，同粒度 SSE 原地静默更新文案且不重置镜头与抽屉', async () => {
    const initial = makeBranchChronicle({
      aiEnriching: true,
      aiPendingCount: 5,
    });
    const enriched = makeBranchChronicle({
      aiEnriching: false,
      aiPendingCount: 0,
      nodes: [
        {
          ...initial.nodes[0],
          title: '润色后：项目工程底座与样式基线就绪',
          summary: '润色后摘要：完整搭建前端工程底座并统一主题设计令牌。',
        },
        initial.nodes[1],
      ],
    });

    const getSpy = vi
      .spyOn(api, 'getProjectChronicle')
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(enriched);

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    // 1. aiEnriching pill visible with remaining count
    const pill = container.querySelector('[data-testid="chronicle-ai-enriching-pill"]');
    expect(pill).not.toBeNull();
    expect(pill?.textContent).toContain('AI 正在通俗润色节点');
    expect(pill?.textContent).toContain('剩余 5');

    // 2. Customize camera zoom to 120% & open detail drawer for trunk:ms-1
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-zoom-pct"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="chronicle-zoom-in"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent).toBe('120%');
    await act(async () => {
      (container.querySelector('[data-chronicle-node-id="trunk:ms-1"]') as HTMLElement).click();
    });
    await flush();
    expect(container.querySelector('[data-testid="chronicle-detail-drawer"]')).not.toBeNull();
    // P0-2 drawer auto-pan preserves zoom (120%); snapshot post-open transform to verify SSE preserves camera
    expect(container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent).toBe('120%');
    const transformBefore = (
      container.querySelector('[data-testid="chronicle-canvas-transform"]') as HTMLDivElement
    ).style.transform;

    // 3. Receive SSE chronicle:update for DIFFERENT granularity ('requirement') -> MUST be ignored!
    await act(async () => {
      dispatchServerEvent({
        type: 'chronicle:update',
        data: { repoHash: 'hash-req015', granularity: 'requirement' },
      });
    });
    await flush();
    expect(getSpy).toHaveBeenCalledTimes(1);

    // 4. Receive SSE chronicle:update for MATCHING granularity ('branch') -> silent in-place update!
    await act(async () => {
      dispatchServerEvent({
        type: 'chronicle:update',
        data: { repoHash: 'hash-req015', granularity: 'branch' },
      });
    });
    await flush(50);

    expect(getSpy).toHaveBeenCalledTimes(2);
    // Pill cleared, card & drawer seamlessly reflect enriched text
    expect(container.querySelector('[data-testid="chronicle-ai-enriching-pill"]')).toBeNull();
    expect(container.querySelector('[data-chronicle-node-id="trunk:ms-1"]')?.textContent).toContain(
      '润色后：项目工程底座与样式基线就绪',
    );
    expect(container.querySelector('[data-testid="chronicle-detail-drawer"]')?.textContent).toContain(
      '润色后：项目工程底座与样式基线就绪',
    );
    // Canvas camera & zoom 100% preserved, drawer stayed open!
    expect(container.querySelector('[data-testid="chronicle-zoom-pct"]')?.textContent).toBe('120%');
    expect(
      (container.querySelector('[data-testid="chronicle-canvas-transform"]') as HTMLDivElement).style
        .transform,
    ).toBe(transformBefore);
    expect(
      useChronicleViewStore.getState().byRepo[chronicleCanvasKey('hash-req015', 'branch')]
        ?.selectedNodeId,
    ).toBe('trunk:ms-1');
  });
});
