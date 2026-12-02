// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { useCompareStore, useRepoStore, useTaskStore, useUiStore } from '../../stores';
import type { AgentTask, TaskStatus } from '../../types';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import { TaskComposer } from './TaskComposer';
import { TaskPanel } from './TaskPanel';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

async function pickLiquidOption(
  container: HTMLElement,
  ariaLabel: string,
  value: string,
): Promise<void> {
  const trigger = container.querySelector(
    `[role="combobox"][aria-label="${ariaLabel}"]`,
  ) as HTMLButtonElement;
  expect(trigger).not.toBeNull();
  await act(async () => {
    trigger.click();
  });
  const option = document.body.querySelector(
    `[role="listbox"][aria-label="${ariaLabel}"] [role="option"][data-option-value="${value}"]`,
  ) as HTMLButtonElement;
  expect(option).not.toBeNull();
  await act(async () => {
    option.click();
  });
}

function makeTask(id: string, status: TaskStatus, overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id,
    repoHash: 'aabbccddeeff',
    kind: 'code-change',
    title: `优化缓存策略`,
    instruction: '重构缓存失效逻辑',
    sourceRef: 'main',
    taskBranch: status === 'done' ? `bl/task-${id}-fix` : '',
    worktreePath: null,
    context: {},
    mode: 'direct',
    agent: 'codex',
    status,
    processExitConfirmed: true,
    version: 2,
    createdAt: '2026-11-27T09:00:00.000Z',
    updatedAt: '2026-11-27T09:05:00.000Z',
    ...overrides,
  };
}

describe('M4-1 多方案赛马 UI（TaskComposer + TaskPanel + RaceComparisonStrip + TaskActionBar）', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'getCodexSessions').mockResolvedValue({
      available: true,
      codexHome: '/tmp/.codex',
      repoPath: '/tmp/demo',
      matchedProjects: [],
      allProjects: [],
      sessions: [],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({
      taskPanelOpen: true,
      settingsOpen: false,
      theme: 'light',
      visualStyle: 'glass',
      mode: 'tree',
      toasts: [],
    });
    useRepoStore.setState({
      config: {
        sessionSources: createDefaultSessionSources(),
        sessionSourceStatuses: createDefaultSessionSourceStatuses(),
        activeRepoPath: '/tmp/demo',
        recentRepos: [],
        repoConfig: {},
        ai: {
          provider: 'gemini',
          baseUrl: '',
          model: 'gemini-2.5-flash',
          hasApiKey: true,
          apiKeyMasked: 'AIza***',
          autoAnalyzeNewBranches: true,
          autoPreloadAi: true,
        },
        chromePath: null,
        agent: {
          codexModel: 'gpt-6.2-astra',
          codexReasoningEffort: 'high',
          maxConcurrentTasks: 3,
          timeoutMinutes: 20,
        },
      },
      repo: {
        repoPath: '/tmp/demo',
        repoHash: 'aabbccddeeff',
        repoName: 'demo',
        baseBranch: 'main',
        currentBranch: 'main',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: [
          {
            ref: 'main',
            label: 'main',
            sha: '1111111',
            shortSha: '1111111',
            subject: 'init',
            author: 'dev',
            date: '2026-01-01T00:00:00Z',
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
      },
    });
    useTaskStore.getState().resetTaskState();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('TaskComposer 支持单方案模型/推理强度覆盖、review 禁用赛马，以及 3 路赛马提交 POST /api/tasks/race', async () => {
    const createTaskSpy = vi.spyOn(api, 'createTask').mockResolvedValue(makeTask('s1', 'draft'));
    const createRaceSpy = vi.spyOn(api, 'createRace').mockResolvedValue({
      raceId: 'race-01',
      tasks: [
        makeTask('r1', 'running', { raceId: 'race-01', raceIndex: 0, raceTotal: 3, raceLabel: '保守修复' }),
        makeTask('r2', 'running', { raceId: 'race-01', raceIndex: 1, raceTotal: 3, raceLabel: '重构版' }),
        makeTask('r3', 'running', { raceId: 'race-01', raceIndex: 2, raceTotal: 3, raceLabel: '方案 C' }),
      ],
    });

    // 1. 单方案模式：填写模型与推理强度覆盖
    await act(async () => {
      useTaskStore.getState().openComposer({
        sourceRef: 'main',
        regions: [],
        defaultInstruction: '修复订单状态竞态',
      });
      root.render(<TaskComposer />);
    });

    const singleModel = container.querySelector('input[aria-label="本次模型覆盖"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(singleModel, 'gpt-6.2-astra');
    });
    await pickLiquidOption(container, '本次推理强度覆盖', 'max');

    const submitSingle = container.querySelector('button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      submitSingle.click();
    });

    expect(createTaskSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceRef: 'main',
        model: 'gpt-6.2-astra',
        reasoningEffort: 'max',
      }),
    );

    // 2. 重新打开弹窗，切到多方案赛马 → 切到「只读审查」应自动回退并禁用赛马
    await act(async () => {
      useTaskStore.getState().openComposer({
        sourceRef: 'main',
        regions: [],
        defaultTitle: '重构缓存层',
        defaultInstruction: '优化缓存失效策略',
      });
    });

    const findBtn = (text: string) =>
      Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(text),
      ) as HTMLButtonElement;

    await act(async () => {
      findBtn('多方案赛马').click();
    });
    expect(container.textContent).toContain('并行启动 2 路赛马');

    await act(async () => {
      findBtn('只读审查').click();
    });
    expect(findBtn('多方案赛马').disabled).toBe(true);
    expect(container.textContent).toContain('只读审查不支持多方案赛马');
    expect(container.textContent).toContain('交给 Codex 执行');

    // 3. 切回「代码改动」并选择 3 路赛马，填写每路参数后提交
    await act(async () => {
      findBtn('代码改动').click();
    });
    await act(async () => {
      findBtn('多方案赛马').click();
    });
    await act(async () => {
      const threeWayBtn = Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === '3 路',
      ) as HTMLButtonElement;
      threeWayBtn.click();
    });

    await act(async () => {
      setInputValue(container.querySelector('input[aria-label="方案 1 名称"]') as HTMLInputElement, '保守修复');
      setInputValue(container.querySelector('input[aria-label="方案 1 模型覆盖"]') as HTMLInputElement, 'gpt-6.2-astra');
      setInputValue(
        container.querySelector('input[aria-label="方案 1 方向补充"]') as HTMLInputElement,
        '最小改动不改公开接口',
      );
      setInputValue(container.querySelector('input[aria-label="方案 2 名称"]') as HTMLInputElement, '重构版');
      setInputValue(
        container.querySelector('input[aria-label="方案 2 方向补充"]') as HTMLInputElement,
        '拆分子模块并补充测试',
      );
    });
    await pickLiquidOption(container, '方案 1 推理强度覆盖', 'xhigh');
    await pickLiquidOption(container, '方案 2 推理强度覆盖', 'max');

    await act(async () => {
      (container.querySelector('button[type="submit"]') as HTMLButtonElement).click();
    });

    expect(createRaceSpy).toHaveBeenCalledTimes(1);
    expect(createRaceSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: 'codex',
        kind: 'code-change',
        title: '重构缓存层',
        instruction: '优化缓存失效策略',
        sourceRef: 'main',
        attempts: [
          {
            agent: 'codex',
            label: '保守修复',
            model: 'gpt-6.2-astra',
            reasoningEffort: 'xhigh',
            instructionSuffix: '最小改动不改公开接口',
          },
          {
            agent: 'codex',
            label: '重构版',
            reasoningEffort: 'max',
            instructionSuffix: '拆分子模块并补充测试',
          },
          {
            agent: 'codex',
            label: '方案 C',
          },
        ],
      }),
    );
    expect(useTaskStore.getState().tasks).toHaveLength(4);
    expect(useTaskStore.getState().selectedTaskId).toBe('r1');
    expect(useTaskStore.getState().composerDraft).toBeNull();
  });

  it('TaskPanel 按 raceId 聚合列表、切换同组候选、一键「对比两方案」调用 enterCompare，且采纳优胜方案默认清理同组候选并展示告警', async () => {
    const enterCompareSpy = vi.fn(async () => {});
    useCompareStore.setState({ enterCompare: enterCompareSpy });

    const attemptA = makeTask('ra1', 'done', {
      raceId: 'race-99',
      raceIndex: 0,
      raceTotal: 3,
      raceLabel: '方案 A',
      title: '重构缓存 · 方案 A',
      taskBranch: 'bl/task-ra1-a',
      modelOverride: 'gpt-6.2-astra',
      reasoningEffortOverride: 'xhigh',
      changedFiles: [
        { path: 'server/cache.ts', status: 'M', additions: 20, deletions: 5, isFrontend: false },
      ],
      verification: {
        passed: true,
        hitRegions: [1],
        sideEffects: [],
        note: '通过',
      },
    });
    const attemptB = makeTask('ra2', 'done', {
      raceId: 'race-99',
      raceIndex: 1,
      raceTotal: 3,
      raceLabel: '方案 B',
      title: '重构缓存 · 方案 B',
      taskBranch: 'bl/task-ra2-b',
      modelOverride: 'gpt-6.2-astra',
      reasoningEffortOverride: 'max',
      changedFiles: [
        { path: 'server/cache.ts', status: 'M', additions: 42, deletions: 18, isFrontend: false },
        { path: 'server/cache.test.ts', status: 'A', additions: 60, deletions: 0, isFrontend: false },
      ],
      verification: {
        passed: false,
        hitRegions: [],
        sideEffects: [],
        note: '存在轻微副作用',
      },
    });
    const attemptC = makeTask('ra3', 'running', {
      raceId: 'race-99',
      raceIndex: 2,
      raceTotal: 3,
      raceLabel: '方案 C',
      title: '重构缓存 · 方案 C',
      taskBranch: '',
    });
    const singleTask = makeTask('solo1', 'done', {
      title: '独立任务',
      taskBranch: 'bl/task-solo1',
    });

    const acceptSpy = vi.spyOn(api, 'acceptTask').mockResolvedValue({
      task: { ...attemptA, status: 'accepted', version: 3 },
      sourceRef: 'main',
      commitSha: 'abcdef123456',
      rejectedSiblingIds: ['ra2', 'ra3'],
      warnings: ['清理候选 ra3 工作区时目录被占用'],
    });
    const listTasksSpy = vi.spyOn(api, 'listTasks').mockResolvedValue([
      { ...attemptA, status: 'accepted', version: 3 },
      { ...attemptB, status: 'rejected', version: 3 },
      { ...attemptC, status: 'cancelled', version: 3 },
      singleTask,
    ]);

    useTaskStore.setState({
      tasks: [attemptA, attemptB, attemptC, singleTask],
      selectedTaskId: 'ra1',
      eventsByTaskId: { ra1: [], ra2: [], ra3: [], solo1: [] },
      historyLoaded: { ra1: true, ra2: true, ra3: true, solo1: true },
    });

    await act(async () => {
      root.render(<TaskPanel />);
    });

    // 1. 列表按 raceId 聚合为 1 个赛马组卡，显示「3 路赛马」与 3 个芯片
    const raceGroup = container.querySelector('[data-race-group="race-99"]');
    expect(raceGroup).not.toBeNull();
    expect(raceGroup?.textContent).toContain('3 路赛马');
    expect(container.querySelectorAll('[data-race-chip]')).toHaveLength(3);

    // 2. 详情顶部展示 RaceComparisonStrip，点击方案 B 卡片切换当前选中候选
    const strip = container.querySelector('[data-race-strip="race-99"]');
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain('验收通过');
    expect(strip?.textContent).toContain('2 文件');

    const cardB = container.querySelector('[data-race-compare-card="ra2"]') as HTMLButtonElement;
    await act(async () => {
      cardB.click();
    });
    expect(useTaskStore.getState().selectedTaskId).toBe('ra2');

    // 切回方案 A，点击一键「对比两方案」调用 enterCompare(branchA, branchB)
    const cardA = container.querySelector('[data-race-compare-card="ra1"]') as HTMLButtonElement;
    await act(async () => {
      cardA.click();
    });
    const compareBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('对比两方案'),
    ) as HTMLButtonElement;
    expect(compareBtn).toBeTruthy();
    await act(async () => {
      compareBtn.click();
    });
    expect(enterCompareSpy).toHaveBeenCalledWith('bl/task-ra1-a', 'bl/task-ra2-b');

    // 3. 采纳方案 A：二次确认弹窗默认勾选「采纳后自动清理同组其余 2 个候选方案」，透传 rejectOtherAttempts: true 并展示清理统计与告警
    const acceptBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('采纳修改'),
    ) as HTMLButtonElement;
    await act(async () => {
      acceptBtn.click();
    });

    expect(container.textContent).toContain('采纳后自动清理同组其余 2 个候选方案');
    const dialog = container.querySelector('[role="dialog"]')!;
    const cleanupCheckbox = dialog.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(cleanupCheckbox.checked).toBe(true);

    const confirmBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确认 squash 采纳'),
    ) as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
      await Promise.resolve();
    });

    expect(acceptSpy).toHaveBeenCalledWith('ra1', {
      strategy: 'squash',
      rejectOtherAttempts: true,
    });
    expect(listTasksSpy).toHaveBeenCalled();

    const toasts = useUiStore.getState().toasts;
    const warnToast = toasts.find((t) => t.tone === 'warning' && t.title.includes('已采纳并合入 main'));
    expect(warnToast).toBeDefined();
    expect(warnToast?.detail).toContain('已同步清理同组 2 个候选方案');
    expect(warnToast?.detail).toContain('清理候选 ra3 工作区时目录被占用');
  });

  it('REQ-052 跨 Agent 赛马对比条展示不同 Agent 徽标（Codex / OpenCode / Claude Code）并支持并排对比', async () => {
    const enterCompareSpy = vi.fn(async () => {});
    useCompareStore.setState({ enterCompare: enterCompareSpy });

    const attemptCodex = makeTask('xr1', 'done', {
      agent: 'codex',
      raceId: 'xrace-1',
      raceIndex: 0,
      raceTotal: 3,
      raceLabel: '方案 A',
      title: '跨 Agent 布局优化 · 方案 A',
      taskBranch: 'bl/task-xr1-codex',
      modelOverride: 'gpt-6.2-sol',
    });
    const attemptOpenCode = makeTask('xr2', 'done', {
      agent: 'opencode',
      raceId: 'xrace-1',
      raceIndex: 1,
      raceTotal: 3,
      raceLabel: '方案 B',
      title: '跨 Agent 布局优化 · 方案 B',
      taskBranch: 'bl/task-xr2-opencode',
      modelOverride: 'opencode/big-pickle',
    });
    const attemptClaude = makeTask('xr3', 'done', {
      agent: 'claude-code',
      raceId: 'xrace-1',
      raceIndex: 2,
      raceTotal: 3,
      raceLabel: '方案 C',
      title: '跨 Agent 布局优化 · 方案 C',
      taskBranch: 'bl/task-xr3-claude',
      modelOverride: 'claude-sonnet-4-5',
    });

    useTaskStore.setState({
      tasks: [attemptCodex, attemptOpenCode, attemptClaude],
      selectedTaskId: 'xr1',
      eventsByTaskId: { xr1: [], xr2: [], xr3: [] },
      historyLoaded: { xr1: true, xr2: true, xr3: true },
    });

    await act(async () => {
      root.render(<TaskPanel />);
    });

    const strip = container.querySelector('[data-race-strip="xrace-1"]')!;
    expect(strip).not.toBeNull();
    expect(strip.textContent).toContain('跨 Agent 赛马对比');
    expect(strip.querySelector('[data-race-agent-badge="codex"]')?.textContent).toContain('Codex');
    expect(strip.querySelector('[data-race-agent-badge="opencode"]')?.textContent).toContain('OpenCode');
    expect(strip.querySelector('[data-race-agent-badge="claude-code"]')?.textContent).toContain('Claude Code');

    // 上方赛马芯片同样展示各 Agent 短标
    expect(container.querySelector('[data-race-chip="xr2"]')?.textContent).toContain('OpenCode');
    expect(container.querySelector('[data-race-chip="xr3"]')?.textContent).toContain('Claude Code');

    // 严格 0 原生 select
    expect(container.querySelectorAll('select')).toHaveLength(0);
  });
});
