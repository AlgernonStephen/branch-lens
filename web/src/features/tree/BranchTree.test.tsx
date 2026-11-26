// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BranchNode } from '../../types';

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
});
