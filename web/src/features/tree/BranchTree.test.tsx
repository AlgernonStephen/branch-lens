// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRepoStore, useSnapshotStore, useUiStore } from '../../stores';
import * as workspaceLoaders from '../../app/workspaceLoaders';
import type { AgentTask, BranchNode } from '../../types';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';

const tiltRenderCounts = new Map<string, number>();

vi.mock('../../ui/TiltGlass', () => ({
  TiltGlass: ({ children, className, ...rest }: React.HTMLAttributes<HTMLDivElement> & { enabled?: boolean; maxTilt?: number }) => {
    // Track per-card renders by reading branch label text from children when rendered inside BranchNodeCard
    const key = (rest as Record<string, unknown>)['data-card-ref'] as string | undefined;
    if (key) {
      tiltRenderCounts.set(key, (tiltRenderCounts.get(key) ?? 0) + 1);
    }
    return <div className={className}>{children}</div>;
  },
}));

import { BranchTree, type BranchTreeProps } from './BranchTree';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeBranch(overrides: Partial<BranchNode> = {}): BranchNode {
  return {
    ref: 'main',
    label: 'main',
    sha: 'aaa11111111',
    shortSha: 'aaa1111',
    subject: 'initial',
    author: 'dev',
    date: '2026-01-01T00:00:00Z',
    relativeDate: '刚刚',
    isWorkingTree: false,
    isCurrent: false,
    isBase: false,
    parentBranch: 'main',
    mergeBaseSha: 'aaa11111111',
    mergeBaseShortSha: 'aaa1111',
    ahead: 1,
    behind: 0,
    aheadOfParent: 1,
    lane: 1,
    colorIndex: 1,
    changedFilesCount: 2,
    changedFrontendFilesCount: 1,
    changedFiles: [],
    recentCommits: [],
    ...overrides,
  };
}

describe('BranchTree 交互与 BranchNodeCard React.memo', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    tiltRenderCounts.clear();
    useSnapshotStore.getState().resetSnapshotState();
    useRepoStore.setState({ config: null });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('REQ-039: 默认进入为缩略图关（忽略旧 localStorage）、开启即批量抓取全量缩略图、防重入、切页保态不重抓、切仓复位关、缺 Chrome 不触发抓图', async () => {
    // 即使旧版本在 localStorage 残留 true，首次进入也严格默认为关
    localStorage.setItem('branch-lens-show-thumbs', 'true');

    const onBatchSnapshot = vi.fn();
    const base = makeBranch({ ref: 'main', isBase: true, parentBranch: null, mergeBaseSha: null });
    const feat = makeBranch({ ref: 'feat/a', label: 'feat/a' });

    const makeProps = (overrides: Partial<BranchTreeProps> = {}): BranchTreeProps => ({
      repoName: 'demo',
      visualStyle: 'glass',
      branches: [base, feat],
      baseBranch: 'main',
      instances: {},
      selectedA: 'main',
      selectedB: null,
      onTogglePick: vi.fn(),
      onClearSelection: vi.fn(),
      onSwapSelection: vi.fn(),
      onEnterCompare: vi.fn(),
      onEnterAnnotate: vi.fn(),
      onQuickCompareWithBase: vi.fn(),
      onComparePair: vi.fn(),
      onOpenFileDiff: vi.fn(),
      onBatchSnapshot,
      onSnapshotSingle: vi.fn(),
      snapshottingRef: null,
      batchSnapshotting: false,
      snapshotProgress: '',
      aiHasKey: false,
      aiModel: 'gemini-2.5-flash',
      autoAnalyze: true,
      onToggleAutoAnalyze: vi.fn(),
      analyzingRefs: {},
      batchAnalyzing: false,
      analysisProgress: '',
      onAnalyzeBranch: vi.fn(),
      onAnalyzeAll: vi.fn(),
      onCleanWorktrees: vi.fn(),
      cleaning: false,
      ...overrides,
    });

    await act(async () => {
      root.render(<BranchTree {...makeProps()} />);
    });

    // 1. 默认进入一律为「缩略图：关」，无空白缩略图占位
    const toggleBtn = container.querySelector('[data-testid="toggle-thumbs-btn"]') as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn.textContent).toContain('缩略图：关');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');
    expect(container.textContent).not.toContain('尚未抓取页面缩略图');
    expect(onBatchSnapshot).not.toHaveBeenCalled();

    // 2. 点击「缩略图：关」→「开」立即触发一次全量批量抓图
    await act(async () => {
      toggleBtn.click();
    });
    expect(useSnapshotStore.getState().showThumbs).toBe(true);
    expect(toggleBtn.textContent).toContain('缩略图：开');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');
    expect(onBatchSnapshot).toHaveBeenCalledTimes(1);

    // 3. 同一会话卸载再重挂（模拟切到实时对比/开发历程再切回分支树）：保留开启且不重复触发抓图
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(<BranchTree {...makeProps()} />);
    });
    const remountToggleBtn = container.querySelector('[data-testid="toggle-thumbs-btn"]') as HTMLButtonElement;
    expect(remountToggleBtn.textContent).toContain('缩略图：开');
    expect(remountToggleBtn.getAttribute('aria-pressed')).toBe('true');
    expect(onBatchSnapshot).toHaveBeenCalledTimes(1);

    // 4. 点击「缩略图：开」→「关」仅隐藏，不触发抓图
    await act(async () => {
      remountToggleBtn.click();
    });
    expect(useSnapshotStore.getState().showThumbs).toBe(false);
    expect(remountToggleBtn.textContent).toContain('缩略图：关');
    expect(onBatchSnapshot).toHaveBeenCalledTimes(1);

    // 5. 正在批量抓图（batchSnapshotting === true）时开启开关不重复触发抓图
    await act(async () => {
      root.render(<BranchTree {...makeProps({ batchSnapshotting: true })} />);
    });
    await act(async () => {
      remountToggleBtn.click();
    });
    expect(useSnapshotStore.getState().showThumbs).toBe(true);
    expect(onBatchSnapshot).toHaveBeenCalledTimes(1);

    // 6. 切换仓库（resetSnapshotState）自动复位为「缩略图：关」
    await act(async () => {
      useSnapshotStore.getState().resetSnapshotState();
      root.render(<BranchTree {...makeProps({ batchSnapshotting: false })} />);
    });
    expect(useSnapshotStore.getState().showThumbs).toBe(false);
    expect(remountToggleBtn.textContent).toContain('缩略图：关');

    // 7. 点击「刷新快照」保持自动开启缩略图并触发批量抓图
    const refreshBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '刷新快照',
    ) as HTMLButtonElement;
    await act(async () => {
      refreshBtn.click();
    });
    expect(useSnapshotStore.getState().showThumbs).toBe(true);
    expect(onBatchSnapshot).toHaveBeenCalledTimes(2);

    // 8. 缺 Chrome 时点击「缩略图：关」→「开」仅开启开关，不触发抓图请求
    await act(async () => {
      useSnapshotStore.getState().resetSnapshotState();
      useRepoStore.setState({
        config: {
          sessionSources: createDefaultSessionSources(),
          sessionSourceStatuses: createDefaultSessionSourceStatuses(),
          activeRepoPath: '/tmp/demo',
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
        },
      });
    });
    await act(async () => {
      remountToggleBtn.click();
    });
    expect(useSnapshotStore.getState().showThumbs).toBe(true);
    expect(onBatchSnapshot).toHaveBeenCalledTimes(2);
  });

  it('REQ-039: 批量抓取中展示当前抓图 spinner、其余未抓节点显示「排队抓取中…」、已有图节点叠显「正在更新快照…」并用 ?v=N 破除旧图缓存', async () => {
    const base = makeBranch({ ref: 'main', isBase: true, parentBranch: null, mergeBaseSha: null });
    const capturingBranch = makeBranch({ ref: 'feat/capturing', label: 'feat/capturing' });
    const queuedBranch = makeBranch({ ref: 'feat/queued', label: 'feat/queued' });
    const updatingBranch = makeBranch({
      ref: 'feat/existing',
      label: 'feat/existing',
      thumbnailUrl: '/api/assets/snapshots/demo/existing.png',
    });

    useSnapshotStore.setState({ showThumbs: true, thumbnailVersions: {} });

    await act(async () => {
      root.render(
        <BranchTree
          repoName="demo"
          visualStyle="glass"
          branches={[base, capturingBranch, queuedBranch, updatingBranch]}
          baseBranch="main"
          instances={{}}
          selectedA="main"
          selectedB={null}
          onTogglePick={vi.fn()}
          onClearSelection={vi.fn()}
          onSwapSelection={vi.fn()}
          onEnterCompare={vi.fn()}
          onEnterAnnotate={vi.fn()}
          onQuickCompareWithBase={vi.fn()}
          onComparePair={vi.fn()}
          onOpenFileDiff={vi.fn()}
          onBatchSnapshot={vi.fn()}
          onSnapshotSingle={vi.fn()}
          snapshottingRef="feat/capturing"
          batchSnapshotting={true}
          snapshotProgress="正在抓取 (1/3)：feat/capturing"
          aiHasKey={false}
          aiModel="gemini-2.5-flash"
          autoAnalyze={true}
          onToggleAutoAnalyze={vi.fn()}
          analyzingRefs={{}}
          batchAnalyzing={false}
          analysisProgress=""
          onAnalyzeBranch={vi.fn()}
          onAnalyzeAll={vi.fn()}
          onCleanWorktrees={vi.fn()}
          cleaning={false}
        />,
      );
    });

    // 1. 当前节点显示 spinner + 「正在抓取此分支快照…」，排队节点显示「排队抓取中…」且不显示「点击单独抓图 →」
    const capturingCard = container.querySelector('[data-thumb-state="capturing"]');
    const queuedCard = container.querySelector('[data-thumb-state="queued"]');
    expect(capturingCard?.textContent).toContain('正在抓取此分支快照…');
    expect(queuedCard?.textContent).toContain('排队抓取中…');
    expect(container.textContent).not.toContain('点击单独抓图 →');

    // 2. 已有图节点初始 version === 0 保持原始 URL，不带 ?v=
    const img = container.querySelector('img[alt="feat/existing"]') as HTMLImageElement;
    expect(img).not.toBeNull();
    expect(img.getAttribute('src')).toBe('/api/assets/snapshots/demo/existing.png');

    // 3. 切到刷新已有图节点时显示「正在更新快照…」，完成后 bumpThumbnailVersion 追加 ?v=1
    await act(async () => {
      root.render(
        <BranchTree
          repoName="demo"
          visualStyle="glass"
          branches={[base, capturingBranch, queuedBranch, updatingBranch]}
          baseBranch="main"
          instances={{}}
          selectedA="main"
          selectedB={null}
          onTogglePick={vi.fn()}
          onClearSelection={vi.fn()}
          onSwapSelection={vi.fn()}
          onEnterCompare={vi.fn()}
          onEnterAnnotate={vi.fn()}
          onQuickCompareWithBase={vi.fn()}
          onComparePair={vi.fn()}
          onOpenFileDiff={vi.fn()}
          onBatchSnapshot={vi.fn()}
          onSnapshotSingle={vi.fn()}
          snapshottingRef="feat/existing"
          batchSnapshotting={true}
          snapshotProgress="正在抓取 (3/3)：feat/existing"
          aiHasKey={false}
          aiModel="gemini-2.5-flash"
          autoAnalyze={true}
          onToggleAutoAnalyze={vi.fn()}
          analyzingRefs={{}}
          batchAnalyzing={false}
          analysisProgress=""
          onAnalyzeBranch={vi.fn()}
          onAnalyzeAll={vi.fn()}
          onCleanWorktrees={vi.fn()}
          cleaning={false}
        />,
      );
    });
    expect(container.querySelector('[data-testid="thumb-updating-overlay"]')?.textContent).toContain(
      '正在更新快照…',
    );

    await act(async () => {
      useSnapshotStore.getState().bumpThumbnailVersion('feat/existing');
    });
    expect(
      (container.querySelector('img[alt="feat/existing"]') as HTMLImageElement).getAttribute('src'),
    ).toBe('/api/assets/snapshots/demo/existing.png?v=1');
  });

  it('在真实 BranchTree 链路中，仅改变选中分支 B 时 React.memo 跳过未变化卡片重渲染，且点击解读触发分析', async () => {
    const onAnalyzeBranch = vi.fn();
    const base = makeBranch({ ref: 'main', isBase: true, parentBranch: null, mergeBaseSha: null });
    const featA = makeBranch({ ref: 'feat/alpha', label: 'feat/alpha', subject: '按钮样式' });
    const featB = makeBranch({ ref: 'feat/beta', label: 'feat/beta', subject: '表单校验' });
    const branches = [base, featA, featB];
    const instances = {};
    const analyzingRefs = {};

    const stableProps: BranchTreeProps = {
      repoName: 'demo',
      visualStyle: 'glass',
      branches,
      baseBranch: 'main',
      instances,
      selectedA: 'main',
      selectedB: null,
      onTogglePick: vi.fn(),
      onClearSelection: vi.fn(),
      onSwapSelection: vi.fn(),
      onEnterCompare: vi.fn(),
      onEnterAnnotate: vi.fn(),
      onQuickCompareWithBase: vi.fn(),
      onComparePair: vi.fn(),
      onOpenFileDiff: vi.fn(),
      onBatchSnapshot: vi.fn(),
      onSnapshotSingle: vi.fn(),
      snapshottingRef: null,
      batchSnapshotting: false,
      snapshotProgress: '',
      aiHasKey: false,
      aiModel: 'gemini-2.5-flash',
      autoAnalyze: true,
      onToggleAutoAnalyze: vi.fn(),
      analyzingRefs,
      batchAnalyzing: false,
      analysisProgress: '',
      onAnalyzeBranch,
      onAnalyzeAll: vi.fn(),
      onCleanWorktrees: vi.fn(),
      cleaning: false,
    };

    await act(async () => {
      root.render(<BranchTree {...stableProps} />);
    });
    expect(tiltRenderCounts.get('feat/alpha')).toBe(1);
    expect(tiltRenderCounts.get('feat/beta')).toBe(1);

    // 仅切换 selectedB 到 feat/beta：未受影响的 feat/alpha 卡片不重渲染
    await act(async () => {
      root.render(<BranchTree {...stableProps} selectedB="feat/beta" />);
    });
    expect(tiltRenderCounts.get('feat/alpha')).toBe(1);
    expect(tiltRenderCounts.get('feat/beta')).toBe(2);

    // 点击 feat/alpha 上的「✦ 解读」触发 onAnalyzeBranch('feat/alpha', false)
    const analyzeBtns = Array.from(container.querySelectorAll('[role="button"]')).filter((el) =>
      el.textContent?.includes('✦ 解读'),
    );
    await act(async () => {
      (analyzeBtns[0] as HTMLElement).click();
    });
    expect(onAnalyzeBranch).toHaveBeenCalledWith('feat/alpha', false);
  });

  it('bl/task-* 任务分支展示 Codex 徽标，点击“和源分支对比”调用 onComparePair(sourceRef, taskBranch)', async () => {
    const onComparePair = vi.fn();
    const base = makeBranch({ ref: 'main', isBase: true, parentBranch: null, mergeBaseSha: null });
    const feat = makeBranch({ ref: 'feat/hero', label: 'feat/hero' });
    const taskBranch = makeBranch({
      ref: 'bl/task-a1b2-fix-btn',
      label: 'bl/task-a1b2-fix-btn',
      subject: 'bl: 修复按钮间距',
    });

    await act(async () => {
      root.render(
        <BranchTree
          repoName="demo"
          visualStyle="glass"
          branches={[base, feat, taskBranch]}
          baseBranch="main"
          instances={{}}
          selectedA="main"
          selectedB={null}
          onTogglePick={vi.fn()}
          onClearSelection={vi.fn()}
          onSwapSelection={vi.fn()}
          onEnterCompare={vi.fn()}
          onEnterAnnotate={vi.fn()}
          onQuickCompareWithBase={vi.fn()}
          onComparePair={onComparePair}
          onOpenFileDiff={vi.fn()}
          onBatchSnapshot={vi.fn()}
          onSnapshotSingle={vi.fn()}
          snapshottingRef={null}
          batchSnapshotting={false}
          snapshotProgress=""
          aiHasKey={false}
          aiModel="gemini-2.5-flash"
          autoAnalyze={true}
          onToggleAutoAnalyze={vi.fn()}
          analyzingRefs={{}}
          batchAnalyzing={false}
          analysisProgress=""
          onAnalyzeBranch={vi.fn()}
          onAnalyzeAll={vi.fn()}
          onCleanWorktrees={vi.fn()}
          cleaning={false}
          taskSourceByBranch={{ 'bl/task-a1b2-fix-btn': 'feat/hero' }}
        />,
      );
    });

    expect(container.textContent).toContain('Agent');
    const compareSourceBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '和源分支对比',
    ) as HTMLButtonElement;
    expect(compareSourceBtn).toBeDefined();
    await act(async () => {
      compareSourceBtn.click();
    });
    expect(onComparePair).toHaveBeenCalledWith('feat/hero', 'bl/task-a1b2-fix-btn');

    // 当传入 tasksByBranch 时，动态显示对应 Agent 短标（如 OpenCode / Claude Code）而非写死 Codex
    const opencodeTask: AgentTask = {
      id: 't-oc-1',
      repoHash: 'aabbccddeeff',
      agent: 'opencode',
      kind: 'visual-fix',
      title: '修复按钮间距',
      instruction: '调整间距',
      sourceRef: 'feat/hero',
      taskBranch: 'bl/task-a1b2-fix-btn',
      worktreePath: '/tmp/wt-oc-1',
      context: { regions: [] },
      mode: 'direct',
      status: 'done',
      version: 1,
      followUpCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await act(async () => {
      root.render(
        <BranchTree
          repoName="demo"
          visualStyle="glass"
          branches={[base, feat, taskBranch]}
          baseBranch="main"
          instances={{}}
          selectedA="main"
          selectedB={null}
          onTogglePick={vi.fn()}
          onClearSelection={vi.fn()}
          onSwapSelection={vi.fn()}
          onEnterCompare={vi.fn()}
          onEnterAnnotate={vi.fn()}
          onQuickCompareWithBase={vi.fn()}
          onComparePair={onComparePair}
          onOpenFileDiff={vi.fn()}
          onBatchSnapshot={vi.fn()}
          onSnapshotSingle={vi.fn()}
          snapshottingRef={null}
          batchSnapshotting={false}
          snapshotProgress=""
          aiHasKey={false}
          aiModel="gemini-2.5-flash"
          autoAnalyze={true}
          onToggleAutoAnalyze={vi.fn()}
          analyzingRefs={{}}
          batchAnalyzing={false}
          analysisProgress=""
          onAnalyzeBranch={vi.fn()}
          onAnalyzeAll={vi.fn()}
          onCleanWorktrees={vi.fn()}
          cleaning={false}
          taskSourceByBranch={{ 'bl/task-a1b2-fix-btn': 'feat/hero' }}
          tasksByBranch={{ 'bl/task-a1b2-fix-btn': [opencodeTask] }}
        />,
      );
    });
    expect(container.textContent).toContain('OpenCode');
  });

  it('分支卡片显示关联任务数，点击展开任务时间线（创建→方案→执行→验收→已采纳）且不误触分支选点', async () => {
    const onTogglePick = vi.fn();
    const onOpenTask = vi.fn();
    const base = makeBranch({ ref: 'main', isBase: true, parentBranch: null, mergeBaseSha: null });
    const feat = makeBranch({ ref: 'feat/hero', label: 'feat/hero', subject: '首屏优化' });

    const completedTask: AgentTask = {
      id: 'tm2-1',
      repoHash: 'aabbccddeeff',
      kind: 'visual-fix',
      title: '优化首屏按钮间距',
      instruction: '加大按钮内边距',
      sourceRef: 'feat/hero',
      taskBranch: 'bl/task-tm2-1-hero',
      worktreePath: null,
      context: {},
      mode: 'plan-first',
      agent: 'codex',
      status: 'accepted',
      timeline: [
        { ts: '2026-11-27T02:00:00.000Z', status: 'draft', message: '任务已创建' },
        { ts: '2026-11-27T02:00:05.000Z', status: 'planning', message: '只读规划方案' },
        { ts: '2026-11-27T02:00:30.000Z', status: 'awaiting', message: '等待确认方案' },
        { ts: '2026-11-27T02:01:00.000Z', status: 'running', message: '按方案执行修改' },
        { ts: '2026-11-27T02:01:40.000Z', status: 'verifying', message: '执行自动视觉验收' },
        { ts: '2026-11-27T02:02:00.000Z', status: 'done', message: '视觉验收通过' },
        { ts: '2026-11-27T02:02:20.000Z', status: 'accepting', message: '开始 squash 采纳' },
        { ts: '2026-11-27T02:02:25.000Z', status: 'accepted', message: '已合入 feat/hero' },
      ],
      version: 8,
      createdAt: '2026-11-27T02:00:00.000Z',
      updatedAt: '2026-11-27T02:02:25.000Z',
    };

    await act(async () => {
      root.render(
        <BranchTree
          repoName="demo"
          visualStyle="glass"
          branches={[base, feat]}
          baseBranch="main"
          instances={{}}
          selectedA="main"
          selectedB={null}
          onTogglePick={onTogglePick}
          onClearSelection={vi.fn()}
          onSwapSelection={vi.fn()}
          onEnterCompare={vi.fn()}
          onEnterAnnotate={vi.fn()}
          onQuickCompareWithBase={vi.fn()}
          onComparePair={vi.fn()}
          onOpenFileDiff={vi.fn()}
          onBatchSnapshot={vi.fn()}
          onSnapshotSingle={vi.fn()}
          snapshottingRef={null}
          batchSnapshotting={false}
          snapshotProgress=""
          aiHasKey={false}
          aiModel="gemini-2.5-flash"
          autoAnalyze={true}
          onToggleAutoAnalyze={vi.fn()}
          analyzingRefs={{}}
          batchAnalyzing={false}
          analysisProgress=""
          onAnalyzeBranch={vi.fn()}
          onAnalyzeAll={vi.fn()}
          onCleanWorktrees={vi.fn()}
          cleaning={false}
          tasksByBranch={{ 'feat/hero': [completedTask] }}
          onOpenTask={onOpenTask}
        />,
      );
    });

    const toggleBtn = container.querySelector(
      '[data-branch-tasks-toggle="feat/hero"]',
    ) as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn.textContent).toContain('任务 1');

    // 点击展开时间线：不触发分支卡片选点
    await act(async () => {
      toggleBtn.click();
    });
    expect(onTogglePick).not.toHaveBeenCalled();

    const timelineEl = container.querySelector('[data-branch-task-timeline="true"]');
    expect(timelineEl).not.toBeNull();
    expect(timelineEl?.textContent).toContain('优化首屏按钮间距');
    expect(timelineEl?.textContent).toContain('创建');
    expect(timelineEl?.textContent).toContain('方案');
    expect(timelineEl?.textContent).toContain('执行');
    expect(timelineEl?.textContent).toContain('验收');
    expect(timelineEl?.textContent).toContain('已采纳');
    expect(timelineEl?.textContent).toContain('已合入 feat/hero');

    const openBtn = Array.from(timelineEl!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('查看任务'),
    ) as HTMLButtonElement;
    expect(openBtn).toBeDefined();
    await act(async () => {
      openBtn.click();
    });
    expect(onOpenTask).toHaveBeenCalledWith('tm2-1');
  });

  it('纯后端分支展示「纯后端」标识与后端文件数，非前端回退与混合分支清晰呈现前后端改动统计', async () => {
    const base = makeBranch({ ref: 'main', isBase: true, parentBranch: null, mergeBaseSha: null });
    const pureBackend = makeBranch({
      ref: 'feat/api-cache',
      label: 'feat/api-cache',
      subject: '新增后端缓存层',
      changedFilesCount: 3,
      changedFrontendFilesCount: 0,
      changedBackendFilesCount: 3,
      changeKind: 'backend',
    });
    const nonFrontendFallback = makeBranch({
      ref: 'chore/ci',
      label: 'chore/ci',
      subject: '更新构建配置',
      changedFilesCount: 2,
      changedFrontendFilesCount: 0,
    });
    const mixedBranch = makeBranch({
      ref: 'feat/full-stack',
      label: 'feat/full-stack',
      subject: '订单全栈改造',
      changedFilesCount: 5,
      changedFrontendFilesCount: 2,
      changedBackendFilesCount: 3,
      changeKind: 'mixed',
    });

    await act(async () => {
      root.render(
        <BranchTree
          repoName="demo"
          visualStyle="glass"
          branches={[base, pureBackend, nonFrontendFallback, mixedBranch]}
          baseBranch="main"
          instances={{}}
          selectedA="main"
          selectedB={null}
          onTogglePick={vi.fn()}
          onClearSelection={vi.fn()}
          onSwapSelection={vi.fn()}
          onEnterCompare={vi.fn()}
          onEnterAnnotate={vi.fn()}
          onQuickCompareWithBase={vi.fn()}
          onComparePair={vi.fn()}
          onOpenFileDiff={vi.fn()}
          onBatchSnapshot={vi.fn()}
          onSnapshotSingle={vi.fn()}
          snapshottingRef={null}
          batchSnapshotting={false}
          snapshotProgress=""
          aiHasKey={false}
          aiModel="gemini-2.5-flash"
          autoAnalyze={true}
          onToggleAutoAnalyze={vi.fn()}
          analyzingRefs={{}}
          batchAnalyzing={false}
          analysisProgress=""
          onAnalyzeBranch={vi.fn()}
          onAnalyzeAll={vi.fn()}
          onCleanWorktrees={vi.fn()}
          cleaning={false}
        />,
      );
    });

    expect(container.textContent).toContain('纯后端');
    expect(container.textContent).toContain('3 后端');
    expect(container.textContent).toContain('非前端改动');
    expect(container.textContent).toContain('2 文件');
    expect(container.textContent).toContain('前后端');
    expect(container.textContent).toContain('2 前端 · 3 后端');
  });

  it('REQ-005 展示 branch.agentReport 新鲜/过期状态徽标，BranchAnalysisPanel 显示来源、旧提交提醒并经 SafeMarkdown 安全展开文档', async () => {
    const base = makeBranch({ ref: 'main', isBase: true, parentBranch: null, mergeBaseSha: null });
    const freshBranch = makeBranch({
      ref: 'feat/fresh-report',
      label: 'feat/fresh-report',
      agentReport: {
        agentName: 'Claude Code',
        source: 'mcp',
        headSha: '1122334455',
        stale: false,
        headline: '新增订单导出异步队列',
        createdAt: '2026-11-27T11:00:00Z',
      },
      aiAnalysis: {
        ref: 'feat/fresh-report',
        sha: '1122334455',
        comparedToRef: 'main',
        comparedToSha: 'aaa11111111',
        comparedToLabel: 'main',
        summary: '新增订单导出异步队列',
        highlights: ['大数据导出不再阻塞页面'],
        tags: ['后端'],
        aiPowered: true,
        usedScreenshots: false,
        sourceKind: 'external-agent',
        agentName: 'Claude Code',
        reportSource: 'mcp',
        reportStale: true,
        reportSha: 'deadbeef1234',
        reportMarkdown:
          '## 详尽文档\n\n<script>window.__treeXss=1</script>\n[危险](javascript:alert(1))\n\n导出任务现走后台队列。',
        createdAt: '2026-11-27T11:00:00Z',
      },
    });
    const staleBranch = makeBranch({
      ref: 'feat/stale-report',
      label: 'feat/stale-report',
      agentReport: {
        agentName: 'Codex',
        source: 'cli',
        headSha: 'deadbeef1234',
        stale: true,
        headline: '旧版说明',
        createdAt: '2026-11-27T10:00:00Z',
      },
    });

    await act(async () => {
      await import('../tasks/SafeMarkdownBody');
      root.render(
        <BranchTree
          repoName="demo"
          visualStyle="glass"
          branches={[base, freshBranch, staleBranch]}
          baseBranch="main"
          instances={{}}
          selectedA="main"
          selectedB={null}
          onTogglePick={vi.fn()}
          onClearSelection={vi.fn()}
          onSwapSelection={vi.fn()}
          onEnterCompare={vi.fn()}
          onEnterAnnotate={vi.fn()}
          onQuickCompareWithBase={vi.fn()}
          onComparePair={vi.fn()}
          onOpenFileDiff={vi.fn()}
          onBatchSnapshot={vi.fn()}
          onSnapshotSingle={vi.fn()}
          snapshottingRef={null}
          batchSnapshotting={false}
          snapshotProgress=""
          aiHasKey={true}
          aiModel="Codex Agent (gpt-6.2-astra)"
          autoAnalyze={true}
          onToggleAutoAnalyze={vi.fn()}
          analyzingRefs={{}}
          batchAnalyzing={false}
          analysisProgress=""
          onAnalyzeBranch={vi.fn()}
          onAnalyzeAll={vi.fn()}
          onCleanWorktrees={vi.fn()}
          cleaning={false}
        />,
      );
    });

    // 1. 卡片头部展示新鲜与过期 agentReport 胶囊
    const freshBadge = container.querySelector('[data-agent-report-badge="fresh"]');
    const staleBadge = container.querySelector('[data-agent-report-badge="stale"]');
    expect(freshBadge?.textContent).toContain('✦ Claude Code');
    expect(staleBadge?.textContent).toContain('旧说明 deadbee');

    // 2. 点击「✦ 解读」展开 BranchAnalysisPanel
    const analyzeBtns = Array.from(container.querySelectorAll('[role="button"]')).filter((el) =>
      el.textContent?.includes('✦ 解读'),
    );
    await act(async () => {
      (analyzeBtns[0] as HTMLElement).click();
    });

    expect(
      container.querySelector('[data-analysis-source-badge="external-agent"]')?.textContent,
    ).toContain('✦ 开发 Agent 说明 · Claude Code');
    expect(container.querySelector('[data-analysis-stale="true"]')?.textContent).toContain(
      '此说明基于旧提交 deadbee',
    );

    // 3. 点击「查看详尽说明文档」经 SafeMarkdown 安全渲染，防 XSS
    const toggleDocBtn = container.querySelector(
      '[data-toggle-report-markdown="true"]',
    ) as HTMLButtonElement;
    expect(toggleDocBtn).not.toBeNull();
    await act(async () => {
      toggleDocBtn.click();
      await Promise.resolve();
    });

    const docEl = container.querySelector('[data-analysis-report-markdown="true"]')!;
    expect(docEl).not.toBeNull();
    expect(docEl.querySelector('[data-markdown-ready="true"]')).not.toBeNull();
    expect(docEl.querySelector('script')).toBeNull();
    expect(docEl.querySelector('a[href^="javascript:"]')).toBeNull();
    expect((window as unknown as { __treeXss?: unknown }).__treeXss).toBeUndefined();
    expect(docEl.textContent).toContain('导出任务现走后台队列');
  });

  it('UX Top 5 & BL-P2-11: 纯后端隐藏空缩略图框并突出看代码入口、工作区置顶、无 AI Key 显式弹配置 Toast 且不误选卡片、缺 Chrome 隐藏抓图入口', async () => {
    useUiStore.setState({ toasts: [], settingsOpen: false, settingsTab: 'repo' });
    useRepoStore.setState({
      config: {
        sessionSources: createDefaultSessionSources(),
        sessionSourceStatuses: createDefaultSessionSourceStatuses(),
        activeRepoPath: '/tmp/demo',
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
      },
    });

    const onTogglePick = vi.fn();
    const onAnalyzeBranch = vi.fn();
    const onAnalyzeAll = vi.fn();

    const base = makeBranch({ ref: 'main', isBase: true, parentBranch: null, mergeBaseSha: null });
    const working = makeBranch({
      ref: '__working__',
      label: '当前工作区',
      isWorkingTree: true,
      parentBranch: 'main',
    });
    const pureBackend = makeBranch({
      ref: 'feat/backend-only',
      label: 'feat/backend-only',
      changeKind: 'backend',
      changedFilesCount: 4,
      changedFrontendFilesCount: 0,
      changedBackendFilesCount: 4,
    });
    const uiBranch = makeBranch({
      ref: 'feat/ui-card',
      label: 'feat/ui-card',
      changeKind: 'frontend',
      changedFilesCount: 2,
      changedFrontendFilesCount: 2,
    });

    await act(async () => {
      root.render(
        <BranchTree
          repoName="demo"
          visualStyle="glass"
          branches={[base, pureBackend, uiBranch, working]}
          baseBranch="main"
          instances={{}}
          selectedA="main"
          selectedB={null}
          onTogglePick={onTogglePick}
          onClearSelection={vi.fn()}
          onSwapSelection={vi.fn()}
          onEnterCompare={vi.fn()}
          onEnterAnnotate={vi.fn()}
          onQuickCompareWithBase={vi.fn()}
          onComparePair={vi.fn()}
          onOpenFileDiff={vi.fn()}
          onBatchSnapshot={vi.fn()}
          onSnapshotSingle={vi.fn()}
          snapshottingRef={null}
          batchSnapshotting={false}
          snapshotProgress=""
          aiHasKey={false}
          aiModel="gemini-2.5-flash"
          autoAnalyze={true}
          onToggleAutoAnalyze={vi.fn()}
          analyzingRefs={{}}
          batchAnalyzing={false}
          analysisProgress=""
          onAnalyzeBranch={onAnalyzeBranch}
          onAnalyzeAll={onAnalyzeAll}
          onCleanWorktrees={vi.fn()}
          cleaning={false}
        />,
      );
    });

    // 1. 当前工作区排在主干卡片之前（首屏置顶）
    const workingCard = Array.from(container.querySelectorAll('.bl-branch-node')).find((el) =>
      el.textContent?.includes('当前工作区'),
    )!;
    const trunkNode = container.querySelector('.bl-trunk-node')!;
    expect(workingCard).toBeDefined();
    expect(trunkNode).not.toBeNull();
    expect(workingCard.compareDocumentPosition(trunkNode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 2. 纯后端卡主按钮突出为「看代码与 AI 解读 →」，且缺 Chrome 与纯后端下均不显示「点击单独抓图 →」
    expect(container.textContent).toContain('看代码与 AI 解读 →');
    expect(container.textContent).not.toContain('点击单独抓图 →');
    const refreshBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '刷新快照',
    ) as HTMLButtonElement;
    expect(refreshBtn.disabled).toBe(true);

    // 3. 无 AI Key 点击卡片「✦ 解读」：不误选卡片且弹出带「去配置 AI →」的 Toast
    const cardAnalyzeBtn = Array.from(container.querySelectorAll('[role="button"]')).find((el) =>
      el.textContent?.includes('✦ 解读'),
    ) as HTMLElement;
    await act(async () => {
      cardAnalyzeBtn.click();
    });
    expect(onTogglePick).not.toHaveBeenCalled();
    expect(onAnalyzeBranch).toHaveBeenCalledTimes(1);
    const aiToast = useUiStore.getState().toasts.find((t) => t.actionLabel === '去配置 AI →');
    expect(aiToast).toBeDefined();
    await act(async () => {
      await aiToast!.onAction!();
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('ai');

    // 4. 点击顶栏「✦ AI 分析全部分支」同样弹出本地摘要引导 Toast
    useUiStore.setState({ toasts: [] });
    const allBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('AI 分析全部分支'),
    ) as HTMLButtonElement;
    await act(async () => {
      allBtn.click();
    });
    expect(onAnalyzeAll).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().toasts.some((t) => t.actionLabel === '去配置 AI →')).toBe(true);
  });

  it('REQ-045: TreeToolbar 在后台预热运行中展示轻感知胶囊（支持 scanning/installing/paused 及跳转设置），running 结束后自动隐藏', async () => {
    const base = makeBranch({ ref: 'main', isBase: true, parentBranch: null, mergeBaseSha: null });
    useUiStore.setState({ settingsOpen: false, settingsTab: 'ai' });
    useRepoStore.setState({ depsPrewarmStatus: null });

    await act(async () => {
      root.render(
        <BranchTree
          repoName="demo"
          visualStyle="glass"
          branches={[base]}
          baseBranch="main"
          instances={{}}
          selectedA="main"
          selectedB={null}
          onTogglePick={vi.fn()}
          onClearSelection={vi.fn()}
          onSwapSelection={vi.fn()}
          onEnterCompare={vi.fn()}
          onEnterAnnotate={vi.fn()}
          onQuickCompareWithBase={vi.fn()}
          onComparePair={vi.fn()}
          onOpenFileDiff={vi.fn()}
          onBatchSnapshot={vi.fn()}
          onSnapshotSingle={vi.fn()}
          snapshottingRef={null}
          batchSnapshotting={false}
          snapshotProgress=""
          aiHasKey={false}
          aiModel="gemini-2.5-flash"
          autoAnalyze={true}
          onToggleAutoAnalyze={vi.fn()}
          analyzingRefs={{}}
          batchAnalyzing={false}
          analysisProgress=""
          onAnalyzeBranch={vi.fn()}
          onAnalyzeAll={vi.fn()}
          onCleanWorktrees={vi.fn()}
          cleaning={false}
        />,
      );
    });

    // 初始无状态不渲染胶囊
    expect(container.querySelector('[data-testid="deps-prewarm-pill"]')).toBeNull();

    // 1. scanning 阶段
    await act(async () => {
      useRepoStore.setState({
        depsPrewarmStatus: {
          repoHash: 'hash-1',
          enabled: true,
          running: true,
          totalLocks: 0,
          readyLocks: 0,
          currentBranch: null,
          currentPhase: 'scanning',
          cacheEntries: 0,
          cacheBytes: 0,
        },
      });
    });
    expect(container.querySelector('[data-testid="deps-prewarm-pill"]')?.textContent).toContain(
      '扫描分支依赖…',
    );

    // 2. installing 阶段：显示进度 1/2 且点击直达设置页项目启动参数 Tab
    await act(async () => {
      useRepoStore.setState({
        depsPrewarmStatus: {
          repoHash: 'hash-1',
          enabled: true,
          running: true,
          totalLocks: 2,
          readyLocks: 1,
          currentBranch: 'feat/checkout',
          currentPhase: 'installing',
          cacheEntries: 1,
          cacheBytes: 2048,
        },
      });
    });
    const pill = container.querySelector('[data-testid="deps-prewarm-pill"]') as HTMLButtonElement;
    expect(pill).not.toBeNull();
    expect(pill.textContent).toContain('预热分支依赖 1/2…');
    expect(pill.title).toContain('feat/checkout');

    await act(async () => {
      pill.click();
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('repo');

    // 3. paused 阶段
    await act(async () => {
      useRepoStore.setState({
        depsPrewarmStatus: {
          repoHash: 'hash-1',
          enabled: true,
          running: true,
          totalLocks: 2,
          readyLocks: 1,
          currentBranch: 'feat/checkout',
          currentPhase: 'paused',
          cacheEntries: 1,
          cacheBytes: 2048,
        },
      });
    });
    expect(container.querySelector('[data-testid="deps-prewarm-pill"]')?.textContent).toContain(
      '预热已暂停 1/2',
    );

    // 4. running 变为 false 后自动隐藏
    await act(async () => {
      useRepoStore.setState({
        depsPrewarmStatus: {
          repoHash: 'hash-1',
          enabled: true,
          running: false,
          totalLocks: 2,
          readyLocks: 2,
          currentBranch: null,
          currentPhase: 'done',
          cacheEntries: 2,
          cacheBytes: 4096,
        },
      });
    });
    expect(container.querySelector('[data-testid="deps-prewarm-pill"]')).toBeNull();
  });

  it('REQ-050: BranchTree 失活（active=false）自动收起卡片悬浮菜单，且「对比/批注」入口悬停与聚焦触发对应预取', async () => {
    const prefetchSpy = vi
      .spyOn(workspaceLoaders, 'prefetchWorkspaceMode')
      .mockImplementation(() => {});
    const base = makeBranch({ ref: 'main', isBase: true, parentBranch: null, mergeBaseSha: null });
    const feat = makeBranch({ ref: 'feat/ui-polish', label: 'feat/ui-polish', isCurrent: false });

    const treeProps: BranchTreeProps = {
      active: true,
      repoName: 'demo',
      visualStyle: 'glass',
      branches: [base, feat],
      baseBranch: 'main',
      instances: {},
      selectedA: 'main',
      selectedB: 'feat/ui-polish',
      onTogglePick: vi.fn(),
      onClearSelection: vi.fn(),
      onSwapSelection: vi.fn(),
      onEnterCompare: vi.fn(),
      onEnterAnnotate: vi.fn(),
      onQuickCompareWithBase: vi.fn(),
      onComparePair: vi.fn(),
      onOpenFileDiff: vi.fn(),
      onBatchSnapshot: vi.fn(),
      onSnapshotSingle: vi.fn(),
      snapshottingRef: null,
      batchSnapshotting: false,
      snapshotProgress: '',
      aiHasKey: false,
      aiModel: 'gemini-2.5-flash',
      autoAnalyze: true,
      onToggleAutoAnalyze: vi.fn(),
      analyzingRefs: {},
      batchAnalyzing: false,
      analysisProgress: '',
      onAnalyzeBranch: vi.fn(),
      onAnalyzeAll: vi.fn(),
      onCleanWorktrees: vi.fn(),
      cleaning: false,
    };

    await act(async () => {
      root.render(<BranchTree {...treeProps} />);
    });

    // 1. 卡片与底部 Dock 按钮悬停/聚焦预取 compare 与 annotate
    const cardCompareBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '对比 →',
    ) as HTMLButtonElement;
    const cardAnnotateBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '批注',
    ) as HTMLButtonElement;
    const dockCompareBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '开启实时对比 →',
    ) as HTMLButtonElement;
    const dockAnnotateBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '开启红框批注 →',
    ) as HTMLButtonElement;

    await act(async () => {
      cardCompareBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      cardAnnotateBtn.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
      dockCompareBtn.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
      dockAnnotateBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(prefetchSpy).toHaveBeenCalledWith('compare');
    expect(prefetchSpy).toHaveBeenCalledWith('annotate');

    // 2. 打开分支卡片「更多操作」菜单后切为非激活态（active=false）立刻卸载 Portal 并复位，切回 active=true 不自动重弹
    const moreBtn = container.querySelector(
      'button[aria-label="更多操作：feat/ui-polish"]',
    ) as HTMLButtonElement;
    expect(moreBtn).not.toBeNull();
    await act(async () => {
      moreBtn.click();
    });
    expect(document.body.querySelector('[data-testid="branch-card-more-menu"]')).not.toBeNull();

    await act(async () => {
      root.render(<BranchTree {...treeProps} active={false} />);
    });
    expect(document.body.querySelector('[data-testid="branch-card-more-menu"]')).toBeNull();

    await act(async () => {
      root.render(<BranchTree {...treeProps} active={true} />);
    });
    expect(document.body.querySelector('[data-testid="branch-card-more-menu"]')).toBeNull();
  });
});
