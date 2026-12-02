// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { BranchTreeContainer, CompareStageContainer } from '../../app/WorkspaceViews';
import { useBootstrap } from '../../app/useBootstrap';
import { useHarnessPageBridge } from '../../hooks/useDshSwitchStyle';
import {
  useChronicleStore,
  useCompareStore,
  useRepoStore,
  useTaskStore,
  useUiStore,
} from '../../stores';
import type {
  AgentTask,
  AppConfigResponse,
  ExecutionTraceResponse,
  ProjectChronicle,
  RepoTreeResponse,
} from '../../types';
import { ChronicleStage } from '../chronicle/ChronicleStage';
import { ChronicleSwimlaneGraph } from '../chronicle/ChronicleSwimlaneGraph';
import { useChronicleViewStore } from '../chronicle/chronicleViewStore';
import { TopBar } from '../shell/TopBar';
import { TaskPanel } from '../tasks/TaskPanel';
import { ExecutionTraceView } from './ExecutionTraceView';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

async function flush(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function makeRepo(overrides: Partial<RepoTreeResponse> = {}): RepoTreeResponse {
  return {
    repoPath: '/tmp/req027-repo',
    repoHash: 'repo-hash-027',
    repoName: 'req027-repo',
    baseBranch: 'main',
    currentBranch: 'main',
    framework: 'vite',
    packageManager: 'npm',
    detectedDevCommand: 'npm run dev',
    branches: [],
    instances: {},
    ...overrides,
  };
}

function makeConfig(overrides: Partial<AppConfigResponse> = {}): AppConfigResponse {
  return {
    sessionSources: createDefaultSessionSources(),
    sessionSourceStatuses: createDefaultSessionSourceStatuses(),
    activeRepoPath: '/tmp/req027-repo',
    recentRepos: [],
    repoConfig: {},
    chromePath: null,
    ai: {
      provider: 'none',
      model: '',
      baseUrl: '',
      hasApiKey: false,
      apiKeyMasked: '',
      autoAnalyzeNewBranches: false,
      autoPreloadAi: false,
    },
    host: 'browser',
    ...overrides,
  };
}

function makeMultiTurnTraceResponse(
  overrides: Partial<ExecutionTraceResponse> = {},
): ExecutionTraceResponse {
  return {
    repoPath: '/tmp/req027-repo',
    focusTurnIndex: 1,
    sessions: [
      {
        id: 'sess-dsh-1',
        source: 'dsh',
        title: 'DSH 视觉精修会话',
        turnCount: 2,
        model: 'deepseek-reasoner',
      },
      {
        id: 'sess-codex-2',
        source: 'codex',
        title: 'Codex 后端契约会话',
        turnCount: 1,
        model: 'gpt-6.2-sol',
      },
    ],
    trace: {
      id: 'trace-dsh-1',
      source: 'dsh',
      title: 'DSH 视觉精修会话',
      sessionId: 'sess-dsh-1',
      model: 'deepseek-reasoner',
      summary: {
        turnCount: 2,
        stepCount: 5,
        callCount: 3,
        toolCallCount: 2,
        errorCount: 1,
        totalDurationMs: 4200,
        tokens: {
          inputTokens: 1200,
          outputTokens: 640,
          totalTokens: 1840,
        },
      },
      steps: [
        {
          id: 'step-sys',
          turnIndex: 1,
          stepIndex: 0,
          lane: 'input',
          kind: 'system',
          title: '系统提示词初始化',
          offsetMs: 0,
          status: 'ok',
          summary: '加载仓库上下文与操作规则',
        },
        {
          id: 'step-user',
          turnIndex: 1,
          stepIndex: 1,
          lane: 'input',
          kind: 'user',
          title: '请新增原生执行轨迹检查器',
          offsetMs: 100,
          durationMs: 50,
          status: 'ok',
          previewText: '请在开发历程中增加三轨瀑布图检查器。',
        },
        {
          id: 'step-model',
          turnIndex: 1,
          stepIndex: 2,
          lane: 'model',
          kind: 'assistant',
          title: '规划三段式轨迹架构',
          startedAt: '2026-11-29T05:00:01.000Z',
          offsetMs: 200,
          durationMs: 1820,
          ttftMs: 420,
          generationMs: 1400,
          tps: 68.4,
          status: 'ok',
          model: 'deepseek-reasoner',
          tokens: {
            inputTokens: 800,
            outputTokens: 420,
            reasoningTokens: 210,
            totalTokens: 1430,
          },
          thinkingText: '先拆分懒加载 chunk，避免影响 500kB 主包体门禁。',
          previewText: '### 执行计划\n\n已完成三段式视图拆包。\n\n<script>window.__traceXss=true</script>',
          rawPayload: '{"type":"assistant","model":"deepseek-reasoner","ok":true}',
        },
        {
          id: 'step-tool-ok',
          turnIndex: 2,
          stepIndex: 3,
          lane: 'tool',
          kind: 'tool_call',
          title: 'run_command: npm run test:web',
          offsetMs: 2100,
          durationMs: 1100,
          status: 'ok',
          toolName: 'run_command',
          toolArgs: '{"cmd":"npm run test:web"}',
          toolOutput: '48 passed (48)',
          exitCode: 0,
          rawPayload: '{"tool":"run_command","exitCode":0}',
        },
        {
          id: 'step-tool-err',
          turnIndex: 2,
          stepIndex: 4,
          lane: 'tool',
          kind: 'tool_result',
          title: 'run_command: eslint check',
          offsetMs: 3300,
          durationMs: 900,
          status: 'error',
          toolName: 'run_command',
          toolOutput: 'Error: missing semicolon',
          exitCode: 1,
        },
      ],
    },
    ...overrides,
  };
}

function makeChronicle(overrides: Partial<ProjectChronicle> = {}): ProjectChronicle {
  return {
    granularity: 'requirement',
    repoPath: '/tmp/req027-repo',
    repoName: 'req027-repo',
    baseBranch: 'main',
    fingerprint: 'fp-027',
    generatedAt: '2026-11-29T05:00:00.000Z',
    cached: false,
    sourceMode: 'agent-first',
    primaryOrigin: 'ai-synthesis',
    aiPowered: false,
    overview: '按对话需求梳理 66 轮，其中 24 轮来自对话、任务或开发 Agent',
    stats: {
      totalPhases: 1,
      totalNodes: 2,
      mergedCount: 1,
      activeCount: 1,
      agentNativeCount: 2,
      branchLensTaskCount: 0,
      aiOrStaticCount: 0,
    },
    phases: [
      {
        id: 'phase-1',
        order: 1,
        title: '轨迹与分屏升级',
        goal: '实现原生执行轨迹与分屏适配',
        summary: '',
        nodeIds: ['req:1', 'req:2'],
      },
    ],
    nodes: [
      {
        id: 'req:1',
        phaseId: 'phase-1',
        ref: 'main',
        title: '会话 A 最新节点',
        sha: '1111111aaaaaaa',
        shortSha: '1111111',
        parentRef: 'main',
        mergeBaseSha: '1111111aaaaaaa',
        status: 'trunk',
        timestamp: '2026-11-29T04:00:00.000Z',
        requirementOrigin: '来自当前活跃 DSH 会话的需求',
        hasRecordedRequirement: true,
        summary: '完成会话 A 迭代。',
        improvements: [],
        impactCategory: 'frontend',
        origin: { kind: 'agent-chronicle', label: 'DSH 对话', conversationSource: 'dsh' },
        evidence: { changedFilesCount: 3, commitShas: ['1111111aaaaaaa'] },
        requirementMeta: {
          turnIndex: 3,
          conversationSource: 'dsh',
          sessionId: 'sess-dsh-active',
          sessionTitle: '活跃 DSH 会话',
          userPrompt: '来自当前活跃 DSH 会话的需求',
          linkedCommitCount: 1,
          linkedRefs: ['main'],
        },
      },
      {
        id: 'req:2',
        phaseId: 'phase-1',
        ref: 'main',
        title: '其他会话更新节点',
        sha: '2222222bbbbbbb',
        shortSha: '2222222',
        parentRef: 'main',
        mergeBaseSha: '1111111aaaaaaa',
        status: 'trunk',
        timestamp: '2026-11-29T05:00:00.000Z',
        requirementOrigin: '来自另一会话的需求',
        hasRecordedRequirement: true,
        summary: '完成其他会话迭代。',
        improvements: [],
        impactCategory: 'backend',
        origin: { kind: 'agent-chronicle', label: 'Codex 对话', conversationSource: 'codex' },
        evidence: { changedFilesCount: 2, commitShas: ['2222222bbbbbbb'] },
        requirementMeta: {
          turnIndex: 4,
          conversationSource: 'codex',
          sessionId: 'sess-other',
          sessionTitle: '其他会话',
          userPrompt: '来自另一会话的需求',
          linkedCommitCount: 1,
          linkedRefs: ['main'],
        },
      },
    ],
    edges: [{ id: 'e-1', fromId: 'req:1', toId: 'req:2', kind: 'trunk' }],
    fullMarkdown: '# chronicle',
    ...overrides,
  };
}

describe('REQ-027-WEB: 顶栏冗余清理 + 原生执行轨迹检查器 + 分屏适配 + DSH 智能上下文落点', () => {
  let container: HTMLDivElement;
  let root: Root;
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalInnerWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');

  beforeEach(() => {
    vi.restoreAllMocks();
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    window.localStorage.clear();
    window.history.replaceState({}, '', '/');

    useUiStore.setState({
      mode: 'tree',
      userSelectedMode: false,
      theme: 'light',
      visualStyle: 'glass',
      logOpen: false,
      taskPanelOpen: false,
      settingsOpen: false,
      globalError: null,
    });
    useRepoStore.setState({
      repo: makeRepo(),
      config: makeConfig(),
      booting: false,
      instances: {},
      dshContext: null,
      dshLayoutMode: null,
    });
    useChronicleStore.getState().resetChronicle();
    useChronicleViewStore.getState().resetAll();
    useTaskStore.getState().resetTaskState();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    window.history.replaceState({}, '', '/');
    window.localStorage.clear();
    globalThis.ResizeObserver = originalResizeObserver;
    if (originalInnerWidth) {
      Object.defineProperty(window, 'innerWidth', originalInnerWidth);
    }
    vi.restoreAllMocks();
  });

  it('B1: ExecutionTraceView 三轨瀑布联动、时长/轮次/调用切换、搜索过滤、三 Tab 与真实计时（绝不编造假 0）', async () => {
    vi.spyOn(api, 'getChronicleTrace').mockResolvedValue(makeMultiTurnTraceResponse());

    await act(async () => {
      root.render(<ExecutionTraceView mode="chronicle" repoKey="repo-027" />);
    });
    await flush();

    // 1. Waterfall renders 3 lanes & clicking model block selects step-model
    const waterfall = container.querySelector('[data-testid="trace-waterfall"]') as HTMLElement;
    expect(waterfall).not.toBeNull();
    expect(waterfall.querySelectorAll('.bl-tr-lane-row').length).toBe(3);

    const modelBlock = container.querySelector(
      '[data-testid="trace-waterfall-block-step-model"]',
    ) as HTMLButtonElement;
    expect(modelBlock).not.toBeNull();
    await act(async () => {
      modelBlock.click();
    });

    const modelStepRow = container.querySelector(
      '[data-testid="trace-step-item-step-model"]',
    ) as HTMLButtonElement;
    expect(modelStepRow.getAttribute('data-selected')).toBe('true');

    // 2. Overview tab shows collapsible thinking card + real tokens + real timing (1.82 s, 420 ms, 68.4 tok/s)
    const inspector = container.querySelector('[data-testid="trace-inspector"]') as HTMLElement;
    expect(inspector.querySelector('[data-testid="trace-thinking-body"]')).toBeNull();
    await act(async () => {
      (inspector.querySelector('[data-testid="trace-thinking-toggle"]') as HTMLButtonElement).click();
    });
    expect(inspector.querySelector('[data-testid="trace-thinking-body"]')?.textContent).toContain(
      '先拆分懒加载 chunk',
    );
    const timingSection = inspector.querySelector('[data-testid="trace-timing-section"]') as HTMLElement;
    expect(timingSection.textContent).toContain('1.82 s');
    expect(timingSection.textContent).toContain('420 ms');
    expect(timingSection.textContent).toContain('68.4 tok/s');

    // 3. Switch to Preview tab (SafeMarkdown blocks script) & Raw tab (pretty JSON)
    await act(async () => {
      (inspector.querySelector('[data-testid="trace-tab-preview"]') as HTMLButtonElement).click();
    });
    await flush();
    expect(inspector.querySelector('[data-testid="trace-panel-preview"] script')).toBeNull();

    await act(async () => {
      (inspector.querySelector('[data-testid="trace-tab-raw"]') as HTMLButtonElement).click();
    });
    const rawPanel = inspector.querySelector('[data-testid="trace-panel-raw"]') as HTMLElement;
    expect(rawPanel.textContent).toContain('"deepseek-reasoner"');

    // 4. Step with NO timing/tokens (step-sys) MUST NOT fabricate 0 ms or fake timing/token sections!
    await act(async () => {
      (inspector.querySelector('[data-testid="trace-tab-overview"]') as HTMLButtonElement).click();
      (container.querySelector('[data-testid="trace-step-item-step-sys"]') as HTMLButtonElement).click();
    });
    expect(inspector.querySelector('[data-testid="trace-timing-section"]')).toBeNull();
    expect(inspector.querySelector('[data-testid="trace-token-section"]')).toBeNull();

    // 5. Switch to 'call' mode -> filters out pure 'system' step; switch to 'turn' -> renders turn slots
    await act(async () => {
      (container.querySelector('[data-testid="trace-mode-call"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="trace-step-item-step-sys"]')).toBeNull();
    expect(container.querySelector('[data-testid="trace-step-item-step-tool-err"]')).not.toBeNull();

    await act(async () => {
      (container.querySelector('[data-testid="trace-mode-turn"]') as HTMLButtonElement).click();
    });
    expect(waterfall.getAttribute('data-timeline-mode')).toBe('turn');

    // 6. Keyword search filters left step list & dims non-matching waterfall blocks
    const searchInput = container.querySelector('[data-testid="trace-search-input"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(searchInput, 'eslint');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="trace-step-item-step-tool-err"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="trace-step-item-step-model"]')).toBeNull();
    expect(
      container
        .querySelector('[data-testid="trace-waterfall-block-step-model"]')
        ?.getAttribute('data-dimmed'),
    ).toBe('true');
  });

  it('B2: 纯 Git 节点 emptyReason 温和兜底展示时间轴，不报错不编造指标', async () => {
    vi.spyOn(api, 'getChronicleTrace').mockResolvedValue({
      repoPath: '/tmp/req027-repo',
      sessions: [],
      trace: {
        id: 'git:abc1234',
        source: 'git',
        title: '纯 Git 提交记录',
        emptyReason: '该节点暂无本地 Agent 会话日志，已回退展示关联 Git 提交时间轴。',
        summary: {
          turnCount: 1,
          stepCount: 1,
          callCount: 0,
          toolCallCount: 0,
          errorCount: 0,
        },
        steps: [
          {
            id: 'commit-1',
            turnIndex: 1,
            stepIndex: 0,
            lane: 'tool',
            kind: 'commit',
            title: 'feat: initial commit',
            offsetMs: 0,
            status: 'ok',
            summary: '首次提交代码',
          },
        ],
      },
    });

    await act(async () => {
      root.render(<ExecutionTraceView mode="chronicle" target={{ source: 'git', nodeId: 'trunk:1' }} />);
    });
    await flush();

    expect(container.querySelector('[data-testid="trace-empty-reason-banner"]')?.textContent).toContain(
      '暂无本地 Agent 会话日志',
    );
    expect(container.querySelector('[data-testid="trace-step-item-commit-1"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="trace-duration-degraded-hint"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="trace-timing-section"]')).toBeNull();
  });

  it('A + B3: ChronicleStage 清理自动统计冗余句、保留手写 Agent 概述，支持切「轨迹」与抽屉「查看执行轨迹」一键直达', async () => {
    const traceSpy = vi
      .spyOn(api, 'getChronicleTrace')
      .mockResolvedValue(makeMultiTurnTraceResponse());
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(makeChronicle());

    useChronicleStore.setState({ granularity: 'requirement' });
    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    // Sub-item A: redundant auto overview hidden
    expect(container.querySelector('[data-testid="chronicle-overview-inline"]')).toBeNull();
    expect(container.querySelector('.bl-ch-stats-inline')).not.toBeNull();

    // Open node drawer -> click「查看执行轨迹」-> jumps straight to Trace view with sessionId/nodeId/turnIndex
    await act(async () => {
      (container.querySelector('[data-chronicle-node-id="req:1"]') as HTMLElement).click();
    });
    await flush();

    const openTraceBtn = container.querySelector(
      '[data-testid="chronicle-open-trace-btn"]',
    ) as HTMLButtonElement;
    expect(openTraceBtn).not.toBeNull();
    await act(async () => {
      openTraceBtn.click();
    });
    await flush(8);

    expect(container.querySelector('[data-testid="chronicle-view-trace"]')?.getAttribute('data-active')).toBe(
      'true',
    );
    expect(traceSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'dsh',
        sessionId: 'sess-dsh-active',
        nodeId: 'req:1',
        turnIndex: 3,
      }),
    );
    expect(container.querySelector('[data-testid="execution-trace-view"]')).not.toBeNull();

    // Verify genuine agent-authored overview IS preserved
    await act(async () => {
      useChronicleStore.setState({
        chronicle: makeChronicle({
          primaryOrigin: 'agent-chronicle',
          overview: '由原开发 Agent 撰写的项目架构演进概述。',
        }),
      });
    });
    await flush();
    expect(container.querySelector('[data-testid="chronicle-overview-inline"]')?.textContent).toBe(
      '由原开发 Agent 撰写的项目架构演进概述。',
    );
  });

  it('B4: TaskPanel 切换「执行轨迹」子 Tab 懒加载 ExecutionTraceView 并调用 getTaskTrace', async () => {
    const taskTraceSpy = vi
      .spyOn(api, 'getTaskTrace')
      .mockResolvedValue(
        makeMultiTurnTraceResponse({
          trace: {
            ...makeMultiTurnTraceResponse().trace!,
            id: 'task-trace-1',
            source: 'branch-lens-task',
            taskId: 't-trace-1',
          },
        }),
      );

    const task: AgentTask = {
      id: 't-trace-1',
      repoHash: 'repo-hash-027',
      kind: 'code-change',
      title: '实现执行轨迹接口',
      instruction: '实现 /api/tasks/:id/trace',
      sourceRef: 'main',
      taskBranch: 'bl/task-t-trace-1',
      worktreePath: null,
      context: {},
      mode: 'direct',
      agent: 'codex',
      status: 'done',
      createdAt: '2026-11-29T05:00:00.000Z',
      updatedAt: '2026-11-29T05:01:00.000Z',
    };

    useUiStore.setState({ taskPanelOpen: true });
    useTaskStore.setState({ tasks: [task], selectedTaskId: task.id });

    await act(async () => {
      root.render(<TaskPanel />);
    });
    await flush();

    const traceTab = container.querySelector('[data-testid="task-view-trace-tab"]') as HTMLButtonElement;
    expect(traceTab).not.toBeNull();
    await act(async () => {
      traceTab.click();
    });
    await flush(8);

    expect(taskTraceSpy).toHaveBeenCalledWith('t-trace-1');
    expect(container.querySelector('[data-testid="execution-trace-view"]')).not.toBeNull();
  });

  it('C: 800px 分屏宽度下 TopBar 自动收纳次级工具至更多菜单并保持核心 Tab 与 Codex/任务/设置清爽可见', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });

    await act(async () => {
      root.render(<TopBar />);
    });

    expect(container.querySelector('[data-testid="compact-more-trigger"]')).not.toBeNull();
    const tabs = Array.from(container.querySelectorAll('[role="tab"]')).map((el) => el.textContent);
    expect(tabs.some((t) => t?.includes('分支树'))).toBe(true);
    expect(tabs.some((t) => t?.includes('实时对比'))).toBe(true);
    expect(tabs.some((t) => t?.includes('红框批注'))).toBe(true);
    expect(tabs.some((t) => t?.includes('开发历程'))).toBe(true);
    expect(container.textContent).toContain('任务');
    expect(container.textContent).toContain('设置');
  });

  it('D: 无 Git 提交工作区自动落到开发历程/按对话需求、Git 视图温和引导不报错；activeDshSessionId 优先聚焦且不抢用户手动切 Tab', async () => {
    // 1. hasGitCommits === false -> auto land on chronicle + requirement via useBootstrap
    vi.spyOn(api, 'getConfig').mockResolvedValue(makeConfig({ host: 'harness-page' }));
    vi.spyOn(api, 'getRepoTree').mockResolvedValue(
      makeRepo({
        repoPath: '/tmp/dsh-default-workspace',
        repoName: 'default-workspace',
        dshWorkspaceTitle: 'DSH 默认工作区',
        isGitRepo: false,
        hasGitCommits: false,
        activeDshSessionId: 'sess-dsh-active',
      }),
    );
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(
      makeChronicle({ repoPath: '/tmp/dsh-default-workspace' }),
    );
    vi.spyOn(api, 'listTasks').mockResolvedValue([]);
    vi.spyOn(api, 'getAgentStatus').mockResolvedValue({
      codex: { installed: true, model: 'gpt-6.2-sol' },
    });

    const BootstrapProbe: React.FC = () => {
      useBootstrap();
      useHarnessPageBridge();
      return null;
    };

    window.history.replaceState({}, '', '/branch-lens/?host=harness-page');
    useRepoStore.setState({ booting: true, repo: null, config: null });

    await act(async () => {
      root.render(<BootstrapProbe />);
    });
    await flush(6);

    expect(useUiStore.getState().mode).toBe('chronicle');
    expect(useChronicleStore.getState().granularity).toBe('requirement');
    expect(useUiStore.getState().globalError).toBeNull();

    // 2. Manual switch to Git-only view renders calm NoGitCommitsNotice (NOT red error!) and respects user choice
    await act(async () => {
      useCompareStore.getState().changeMode('tree');
    });
    expect(useUiStore.getState().mode).toBe('tree');
    expect(useUiStore.getState().userSelectedMode).toBe(true);

    await act(async () => {
      root.render(
        <>
          <BranchTreeContainer />
          <CompareStageContainer />
        </>,
      );
    });
    const notices = container.querySelectorAll('[data-testid="no-git-commits-notice"]');
    expect(notices.length).toBe(2);
    expect(notices[0].textContent).toContain('当前工作区尚未产生 Git 提交');

    // Clicking "查看对话历程" returns to chronicle/requirement
    await act(async () => {
      (container.querySelector('[data-testid="no-git-go-chronicle-btn"]') as HTMLButtonElement).click();
    });
    expect(useUiStore.getState().mode).toBe('chronicle');
    expect(useChronicleStore.getState().granularity).toBe('requirement');

    // 3. ChronicleSwimlaneGraph prioritizes activeDshSessionId node ('req:1') over newer node in another session ('req:2')
    const fixture = makeChronicle();
    await act(async () => {
      root.render(
        <ChronicleSwimlaneGraph
          repoKey="dsh-focus-test"
          baseBranch="main"
          phases={fixture.phases}
          nodes={fixture.nodes}
          edges={fixture.edges}
          selectedNodeId={null}
          activeDshSessionId="sess-dsh-active"
          onSelectNode={() => {}}
        />,
      );
    });
    const activeSessionCard = container.querySelector(
      '[data-chronicle-node-id="req:1"]',
    ) as HTMLElement;
    const otherSessionCard = container.querySelector(
      '[data-chronicle-node-id="req:2"]',
    ) as HTMLElement;
    expect(activeSessionCard.getAttribute('data-latest-node')).toBe('true');
    expect(otherSessionCard.getAttribute('data-latest-node')).toBe('false');

    // 4. Same-origin bl:dsh-context & bl:layout-mode messages update store cleanly
    await act(async () => {
      root.render(<BootstrapProbe />);
    });
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            source: 'branch-lens-dsh',
            type: 'bl:layout-mode',
            mode: 'split',
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            source: 'branch-lens-dsh',
            type: 'bl:dsh-context',
            context: {
              sessionId: 'sess-dsh-999',
              sessionTitle: '新切换的 DSH 会话',
              workspaceTitle: 'Synapse 主仓',
            },
          },
        }),
      );
    });
    expect(useRepoStore.getState().dshLayoutMode).toBe('split');
    expect(useRepoStore.getState().dshContext?.sessionId).toBe('sess-dsh-999');
    expect(useRepoStore.getState().repo?.activeDshSessionId).toBe('sess-dsh-999');
  });

  it('Phase 2 性能优化: formatRawPayload 仅在切到 raw Tab 时惰性解析 JSON，200 步步骤列表自动启用窗口虚拟滚动与延迟搜索', async () => {
    const manySteps = Array.from({ length: 200 }, (_, idx) => ({
      id: `bulk-step-${idx + 1}`,
      turnIndex: Math.floor(idx / 10) + 1,
      stepIndex: idx,
      lane: (idx % 3 === 0 ? 'input' : idx % 3 === 1 ? 'model' : 'tool') as 'input' | 'model' | 'tool',
      kind: (idx % 3 === 0 ? 'user' : idx % 3 === 1 ? 'assistant' : 'tool_call') as
        | 'user'
        | 'assistant'
        | 'tool_call',
      title: `批量执行步骤 #${idx + 1}`,
      offsetMs: idx * 50,
      durationMs: 40,
      status: 'ok' as const,
      summary: `步骤 ${idx + 1} 摘要`,
      rawPayload: JSON.stringify({ stepIndex: idx + 1, tag: `payload-${idx + 1}` }),
    }));

    vi.spyOn(api, 'getChronicleTrace').mockResolvedValue({
      repoPath: '/tmp/req027-repo',
      sessions: [],
      trace: {
        id: 'trace-bulk-200',
        source: 'codex',
        title: '200 步长轨迹会话',
        summary: {
          turnCount: 20,
          stepCount: 200,
          callCount: 133,
          toolCallCount: 66,
          errorCount: 0,
          totalDurationMs: 10000,
        },
        steps: manySteps,
      },
    });

    const jsonParseSpy = vi.spyOn(JSON, 'parse');

    await act(async () => {
      root.render(<ExecutionTraceView mode="chronicle" repoKey="repo-bulk" />);
    });
    await flush();

    // 1. 默认「概述」Tab 绝不执行 rawPayload 的 JSON.parse 重解析
    const parsedRawInOverview = jsonParseSpy.mock.calls.some(
      ([arg]) => typeof arg === 'string' && arg.includes('payload-1'),
    );
    expect(parsedRawInOverview).toBe(false);

    // 2. 步骤列表（200 > 80 步）启用虚拟滚动，首屏常驻渲染步数远少于 200
    const stepList = container.querySelector('[data-testid="trace-step-list"]') as HTMLDivElement;
    expect(stepList.getAttribute('data-virtualized')).toBe('true');
    const mountedStepItems = stepList.querySelectorAll('.bl-tr-step-item');
    expect(mountedStepItems.length).toBeGreaterThan(10);
    expect(mountedStepItems.length).toBeLessThan(80);
    expect(stepList.querySelector('[data-testid="trace-step-item-bulk-step-1"]')).not.toBeNull();
    expect(stepList.querySelector('[data-testid="trace-step-item-bulk-step-180"]')).toBeNull();

    // 滚动到后段后渲染目标步骤
    await act(async () => {
      stepList.scrollTop = 6400;
      stepList.dispatchEvent(new Event('scroll'));
    });
    expect(stepList.querySelector('[data-virtual-spacer="top"]')).not.toBeNull();
    expect(stepList.querySelector('[data-testid="trace-step-item-bulk-step-180"]')).not.toBeNull();

    // 3. 切至「原始内容」Tab 后才惰性触发 formatRawPayload 格式化 JSON
    await act(async () => {
      (container.querySelector('[data-testid="trace-tab-raw"]') as HTMLButtonElement).click();
    });
    const parsedRawAfterSwitch = jsonParseSpy.mock.calls.some(
      ([arg]) => typeof arg === 'string' && arg.includes('payload-1'),
    );
    expect(parsedRawAfterSwitch).toBe(true);
    expect(container.querySelector('[data-testid="trace-panel-raw"]')?.textContent).toContain(
      '"payload-1"',
    );

    // 4. 延迟搜索（useDeferredValue）准确筛选到 #180 步骤
    const searchInput = container.querySelector('[data-testid="trace-search-input"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(searchInput, '步骤 #180');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(stepList.querySelector('[data-testid="trace-step-item-bulk-step-180"]')).not.toBeNull();
    expect(stepList.querySelectorAll('.bl-tr-step-item')).toHaveLength(1);
  });

  it('REQ-051: 多工具会话（Antigravity + Codex + Claude Code + OpenCode）动态来源筛选条展示、切换过滤与徽标准确映射', async () => {
    const multiSessions = [
      {
        id: 'sess-ag-1',
        source: 'antigravity' as const,
        title: 'Antigravity 前端联调',
        turnCount: 3,
        model: 'gemini-3-pro',
      },
      {
        id: 'sess-cx-1',
        source: 'codex' as const,
        title: 'Codex 适配器实现',
        turnCount: 2,
        model: 'gpt-6.2-sol',
      },
      {
        id: 'sess-cc-1',
        source: 'claude-code' as const,
        title: 'Claude Code 重构评审',
        turnCount: 4,
        model: 'claude-sonnet-4',
      },
      {
        id: 'sess-oc-1',
        source: 'opencode' as const,
        title: 'OpenCode CLI 会话',
        turnCount: 1,
        model: 'deepseek-v3',
      },
    ];

    const traceSpy = vi.spyOn(api, 'getChronicleTrace').mockImplementation(async (params) => {
      const targetSrc = params?.source ?? 'antigravity';
      const targetSess = multiSessions.find((s) => s.source === targetSrc) ?? multiSessions[0];
      return {
        repoPath: '/tmp/req051-repo',
        sessions: multiSessions,
        trace: {
          id: `trace-${targetSess.id}`,
          source: targetSess.source,
          title: targetSess.title,
          sessionId: targetSess.id,
          model: targetSess.model,
          summary: {
            turnCount: targetSess.turnCount,
            stepCount: 1,
            callCount: 1,
            toolCallCount: 0,
            errorCount: 0,
            totalDurationMs: 600,
          },
          steps: [
            {
              id: `step-${targetSess.id}`,
              turnIndex: 1,
              stepIndex: 0,
              lane: 'model',
              kind: 'assistant',
              title: `${targetSess.title} 主步骤`,
              offsetMs: 0,
              durationMs: 600,
              status: 'ok',
              summary: '执行完成',
            },
          ],
        },
      };
    });

    await act(async () => {
      root.render(<ExecutionTraceView mode="chronicle" repoKey="repo-051" />);
    });
    await flush();

    // 1. Dynamic filter bar shows ONLY the 4 present sources + All (4), zero native <select>
    expect(container.querySelectorAll('select')).toHaveLength(0);
    const filterBar = container.querySelector('[data-testid="trace-source-filter-bar"]') as HTMLElement;
    expect(filterBar).not.toBeNull();
    expect(filterBar.querySelector('[data-testid="trace-source-filter-all"]')?.textContent).toContain('(4)');
    expect(filterBar.querySelector('[data-testid="trace-source-filter-antigravity"]')?.textContent).toContain('Antigravity');
    expect(filterBar.querySelector('[data-testid="trace-source-filter-codex"]')?.textContent).toContain('Codex');
    expect(filterBar.querySelector('[data-testid="trace-source-filter-claude-code"]')?.textContent).toContain('Claude Code');
    expect(filterBar.querySelector('[data-testid="trace-source-filter-opencode"]')?.textContent).toContain('OpenCode');
    // Unpresent sources must NOT appear in the filter bar
    expect(filterBar.querySelector('[data-testid="trace-source-filter-dsh"]')).toBeNull();
    expect(filterBar.querySelector('[data-testid="trace-source-filter-cursor"]')).toBeNull();
    expect(filterBar.querySelector('[data-testid="trace-source-filter-orca"]')).toBeNull();

    // 2. Active source badge and overview inspector label accurately map Antigravity (never mislabeled as Codex)
    expect(container.querySelector('[data-testid="trace-active-source-badge"]')?.textContent).toBe(
      'Antigravity',
    );
    expect(container.querySelector('[data-testid="trace-inspector-source"]')?.textContent).toContain(
      'Antigravity 对话',
    );

    // 3. Click Claude Code filter pill -> filters dropdown options & auto-switches active trace to Claude Code
    const claudePill = filterBar.querySelector(
      '[data-testid="trace-source-filter-claude-code"]',
    ) as HTMLButtonElement;
    await act(async () => {
      claudePill.click();
    });
    await flush();

    expect(claudePill.getAttribute('aria-pressed')).toBe('true');
    expect(traceSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source: 'claude-code',
        sessionId: 'sess-cc-1',
      }),
    );
    expect(container.querySelector('[data-testid="trace-active-source-badge"]')?.textContent).toBe(
      'Claude Code',
    );
    expect(container.querySelector('[data-testid="trace-inspector-source"]')?.textContent).toContain(
      'Claude Code 会话',
    );

    // Dropdown only lists Claude Code session
    const selectTrigger = container.querySelector(
      '[data-testid="trace-session-select"]',
    ) as HTMLButtonElement;
    await act(async () => {
      selectTrigger.click();
    });
    const menuOptions = Array.from(
      document.body.querySelectorAll('[data-testid="trace-session-select-menu"] [role="option"]'),
    );
    expect(menuOptions).toHaveLength(1);
    expect(menuOptions[0].textContent).toContain('[Claude Code] Claude Code 重构评审');

    // Close menu and switch to OpenCode pill -> verifies OpenCode badge
    await act(async () => {
      (filterBar.querySelector('[data-testid="trace-source-filter-opencode"]') as HTMLButtonElement).click();
    });
    await flush();
    expect(container.querySelector('[data-testid="trace-active-source-badge"]')?.textContent).toBe(
      'OpenCode',
    );
    expect(container.querySelector('[data-testid="trace-inspector-source"]')?.textContent).toContain(
      'OpenCode 会话',
    );
  });

  it('REQ-051: 仅单来源会话时隐藏执行轨迹动态来源筛选条', async () => {
    vi.spyOn(api, 'getChronicleTrace').mockResolvedValue({
      repoPath: '/tmp/single-source',
      sessions: [
        {
          id: 'sess-orca-1',
          source: 'orca',
          title: 'Orca 独立会话',
          turnCount: 1,
        },
      ],
      trace: {
        id: 'trace-orca-1',
        source: 'orca',
        title: 'Orca 独立会话',
        sessionId: 'sess-orca-1',
        summary: { turnCount: 1, stepCount: 1, callCount: 1, toolCallCount: 0, errorCount: 0 },
        steps: [
          {
            id: 'orca-step-1',
            turnIndex: 1,
            stepIndex: 0,
            lane: 'model',
            kind: 'assistant',
            title: 'Orca 回复',
            offsetMs: 0,
            status: 'ok',
          },
        ],
      },
    });

    await act(async () => {
      root.render(<ExecutionTraceView mode="chronicle" repoKey="repo-orca" />);
    });
    await flush();

    expect(container.querySelector('[data-testid="trace-source-filter-bar"]')).toBeNull();
    expect(container.querySelector('[data-testid="trace-active-source-badge"]')?.textContent).toBe(
      'Orca',
    );
  });
});
