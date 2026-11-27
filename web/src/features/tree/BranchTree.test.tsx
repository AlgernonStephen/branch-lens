// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTask, BranchNode } from '../../types';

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
import { SHOW_THUMBS_STORAGE_KEY } from './TreeToolbar';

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

  it('缩略图开关保持 branch-lens-show-thumbs key，刷新快照时自动开启并写入 true', async () => {
    const onBatchSnapshot = vi.fn();
    const base = makeBranch({ ref: 'main', isBase: true, parentBranch: null, mergeBaseSha: null });
    const feat = makeBranch({ ref: 'feat/a', label: 'feat/a' });

    const props: BranchTreeProps = {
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
    };

    await act(async () => {
      root.render(<BranchTree {...props} />);
    });

    const toggleBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('缩略图：开'),
    )!;
    expect(toggleBtn).toBeDefined();

    await act(async () => {
      toggleBtn.click();
    });
    expect(localStorage.getItem(SHOW_THUMBS_STORAGE_KEY)).toBe('false');
    expect(container.textContent).toContain('缩略图：关');

    const refreshBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '刷新快照',
    )!;
    await act(async () => {
      refreshBtn.click();
    });
    expect(localStorage.getItem(SHOW_THUMBS_STORAGE_KEY)).toBe('true');
    expect(container.textContent).toContain('缩略图：开');
    expect(onBatchSnapshot).toHaveBeenCalledTimes(1);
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

    expect(container.textContent).toContain('Codex');
    const compareSourceBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '和源分支对比',
    ) as HTMLButtonElement;
    expect(compareSourceBtn).toBeDefined();
    await act(async () => {
      compareSourceBtn.click();
    });
    expect(onComparePair).toHaveBeenCalledWith('feat/hero', 'bl/task-a1b2-fix-btn');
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
});
