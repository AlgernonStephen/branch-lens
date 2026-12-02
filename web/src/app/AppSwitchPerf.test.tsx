// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BranchNode, RepoTreeResponse } from '../types';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let compareImportGate: { promise: Promise<void>; resolve: () => void } | null = null;
let compareMountCount = 0;

function resetCompareGate(blocked: boolean): void {
  if (!blocked) {
    compareImportGate = null;
    return;
  }
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  compareImportGate = { promise, resolve };
}

vi.mock('./useBootstrap', () => ({
  useBootstrap: () => {},
}));
vi.mock('../hooks/useServerEvents', () => ({
  useServerEvents: () => {},
}));
vi.mock('../hooks/useDesktopBridge', () => ({
  useDesktopBridge: () => ({ dropActive: false }),
}));
vi.mock('../hooks/useDshSwitchStyle', () => ({
  useHarnessPageBridge: () => {},
}));
vi.mock('../features/compare/CompareStage', async () => {
  if (compareImportGate) {
    await compareImportGate.promise;
  }
  const MockCompareStage: React.FC<{ active?: boolean }> = ({ active }) => {
    React.useEffect(() => {
      compareMountCount += 1;
    }, []);
    return React.createElement(
      'div',
      { 'data-testid': 'mock-compare-stage', 'data-stage-active': active ? 'true' : 'false' },
      'MockCompareStage',
    );
  };
  return { CompareStage: MockCompareStage };
});

function makeBranch(ref: string, isBase = false): BranchNode {
  return {
    ref,
    label: ref,
    sha: `${ref}-sha`,
    shortSha: ref.slice(0, 7),
    subject: 'init',
    author: 'dev',
    date: '2026-12-01T00:00:00Z',
    relativeDate: '刚刚',
    isWorkingTree: false,
    isCurrent: isBase,
    isBase,
    parentBranch: isBase ? null : 'main',
    mergeBaseSha: null,
    mergeBaseShortSha: null,
    ahead: isBase ? 0 : 1,
    behind: 0,
    aheadOfParent: isBase ? 0 : 1,
    lane: isBase ? 0 : 1,
    colorIndex: isBase ? 0 : 1,
    changedFilesCount: 1,
    changedFrontendFilesCount: 1,
    changedFiles: [],
    recentCommits: [],
  };
}

function makeRepo(repoHash: string, repoName: string): RepoTreeResponse {
  return {
    repoPath: `/tmp/${repoName}`,
    repoHash,
    repoName,
    baseBranch: 'main',
    currentBranch: 'main',
    framework: 'vite',
    packageManager: 'npm',
    detectedDevCommand: 'npm run dev',
    branches: [makeBranch('main', true), makeBranch('feat/ui')],
    instances: {},
  };
}

describe('REQ-050 App 首切加速、空闲预取、startTransition 冷切防节流与 BranchTree 同仓轻保活', () => {
  let container: HTMLDivElement;
  let root: Root;
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    vi.resetModules();
    compareMountCount = 0;
    resetCompareGate(false);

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
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    globalThis.ResizeObserver = originalResizeObserver;
    vi.restoreAllMocks();
  });

  it('首屏稳态后通过 requestIdleCallback 静默预取 compare，预取就绪后同步直出 CompareStage（零 Suspense Spinner）并保持 BranchTree 同仓 DOM 轻保活', async () => {
    const idleCallbacks: IdleRequestCallback[] = [];
    const cancelIdleSpy = vi.fn();
    const win = window as Window & {
      requestIdleCallback?: (cb: IdleRequestCallback, options?: IdleRequestOptions) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const origRic = win.requestIdleCallback;
    const origCic = win.cancelIdleCallback;
    win.requestIdleCallback = vi.fn((cb: IdleRequestCallback) => {
      idleCallbacks.push(cb);
      return idleCallbacks.length;
    });
    win.cancelIdleCallback = cancelIdleSpy;

    try {
      const [{ default: App }, stores, loaders] = await Promise.all([
        import('./App'),
        import('../stores'),
        import('./workspaceLoaders'),
      ]);

      stores.useUiStore.setState({
        mode: 'tree',
        onboardingOpen: false,
        logOpen: false,
        settingsOpen: false,
        feedbackOpen: false,
        taskPanelOpen: false,
        globalError: null,
      });
      stores.useRepoStore.setState({
        booting: false,
        repo: makeRepo('hash-a', 'repo-a'),
        config: null,
        instances: {},
      });
      stores.useCompareStore.setState({
        compareBaseRef: 'main',
        compareTargetRef: 'feat/ui',
        resolvedPairKey: null,
      });

      await act(async () => {
        root.render(<App />);
      });

      // 1. 首屏稳态注册了一次 requestIdleCallback 预取 compare
      expect(win.requestIdleCallback).toHaveBeenCalledTimes(1);
      expect(loaders.isWorkspaceModeReady('compare')).toBe(false);

      const treeHost = container.querySelector('[data-testid="tree-keepalive-host"]') as HTMLElement;
      expect(treeHost).not.toBeNull();
      expect(treeHost.getAttribute('data-active')).toBe('true');
      expect(treeHost.classList.contains('hidden')).toBe(false);
      const treeMainInitial = treeHost.querySelector('main');
      expect(treeMainInitial).not.toBeNull();

      // 2. 触发空闲预取并等待 chunk 解析完成
      await act(async () => {
        idleCallbacks[0]?.({ didTimeout: false, timeRemaining: () => 50 } as IdleDeadline);
        await loaders.loadCompareStage();
      });
      expect(loaders.isWorkspaceModeReady('compare')).toBe(true);

      // 3. 切到 compare：同步直出 MockCompareStage（不经过 Suspense Spinner），且 BranchTree 轻保活隐藏
      await act(async () => {
        stores.useUiStore.getState().setMode('compare', { userInitiated: true });
      });
      expect(container.textContent).not.toContain('正在加载实时对比视图…');
      expect(container.querySelector('[data-testid="mock-compare-stage"]')).not.toBeNull();
      expect(treeHost.classList.contains('hidden')).toBe(true);
      expect(treeHost.getAttribute('aria-hidden')).toBe('true');
      expect(treeHost.getAttribute('data-active')).toBe('false');
      expect(treeHost.querySelector('main')).toBe(treeMainInitial);

      // 4. 往返切回 tree：BranchTree 复用同一 DOM 节点（零整树拆建）
      await act(async () => {
        stores.useUiStore.getState().setMode('tree', { userInitiated: true });
      });
      expect(treeHost.classList.contains('hidden')).toBe(false);
      expect(treeHost.getAttribute('aria-hidden')).toBeNull();
      expect(treeHost.querySelector('main')).toBe(treeMainInitial);

      // 5. 切换仓库（repoHash 变更）：卸载旧 BranchTree 并挂载新仓 BranchTree
      await act(async () => {
        stores.useRepoStore.setState({ repo: makeRepo('hash-b', 'repo-b') });
      });
      const nextTreeHost = container.querySelector('[data-testid="tree-keepalive-host"]') as HTMLElement;
      expect(nextTreeHost).not.toBe(treeHost);
      expect(nextTreeHost.querySelector('main')).not.toBe(treeMainInitial);

      // 6. 进入引导页或 booting 时卸载 BranchTree
      await act(async () => {
        stores.useUiStore.setState({ onboardingOpen: true });
      });
      expect(container.querySelector('[data-testid="tree-keepalive-host"]')).toBeNull();

      await act(async () => {
        stores.useUiStore.setState({ onboardingOpen: false });
        stores.useRepoStore.setState({ booting: true });
      });
      expect(container.querySelector('[data-testid="tree-keepalive-host"]')).toBeNull();
    } finally {
      win.requestIdleCallback = origRic;
      win.cancelIdleCallback = origCic;
    }
  });

  it('极速冷切（抢在空闲预取前点击 compare）通过 startTransition 保持 BranchTree 不闪白屏 Spinner，chunk 就绪即落位且后续重渲染不重挂载', async () => {
    resetCompareGate(true);
    vi.doMock('../features/compare/CompareStage', async () => {
      if (compareImportGate) {
        await compareImportGate.promise;
      }
      const MockCompareStage: React.FC<{ active?: boolean }> = ({ active }) => {
        React.useEffect(() => {
          compareMountCount += 1;
        }, []);
        return React.createElement(
          'div',
          { 'data-testid': 'mock-compare-stage', 'data-stage-active': active ? 'true' : 'false' },
          'MockCompareStage',
        );
      };
      return { CompareStage: MockCompareStage };
    });

    const win = window as Window & {
      requestIdleCallback?: (cb: IdleRequestCallback, options?: IdleRequestOptions) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const origRic = win.requestIdleCallback;
    const origCic = win.cancelIdleCallback;
    // 挂起空闲回调，模拟用户在首屏 < 120ms 抢先点击
    win.requestIdleCallback = vi.fn(() => 1);
    win.cancelIdleCallback = vi.fn();

    try {
      const [{ default: App }, stores, loaders] = await Promise.all([
        import('./App'),
        import('../stores'),
        import('./workspaceLoaders'),
      ]);

      stores.useUiStore.setState({
        mode: 'tree',
        onboardingOpen: false,
        logOpen: false,
        settingsOpen: false,
        feedbackOpen: false,
        taskPanelOpen: false,
        globalError: null,
      });
      stores.useRepoStore.setState({
        booting: false,
        repo: makeRepo('hash-cold', 'repo-cold'),
        config: null,
        instances: {},
      });
      stores.useCompareStore.setState({
        compareBaseRef: 'main',
        compareTargetRef: 'feat/ui',
        resolvedPairKey: null,
      });

      await act(async () => {
        root.render(<App />);
      });
      expect(loaders.isWorkspaceModeReady('compare')).toBe(false);

      // 抢在预取完成前立即切到 compare
      await act(async () => {
        stores.useUiStore.getState().setMode('compare', { userInitiated: true });
      });

      // uiStore.mode 同步为 compare，但舞台不闪现 Suspense 白屏 Spinner，BranchTree 仍保持可见
      expect(stores.useUiStore.getState().mode).toBe('compare');
      expect(container.textContent).not.toContain('正在加载实时对比视图…');
      const treeHostBefore = container.querySelector('[data-testid="tree-keepalive-host"]') as HTMLElement;
      expect(treeHostBefore.classList.contains('hidden')).toBe(false);

      // chunk 返回后立即完成过渡并渲染 CompareStage
      await act(async () => {
        compareImportGate?.resolve();
        await loaders.loadCompareStage();
      });

      expect(loaders.isWorkspaceModeReady('compare')).toBe(true);
      expect(container.querySelector('[data-testid="mock-compare-stage"]')).not.toBeNull();
      expect(treeHostBefore.classList.contains('hidden')).toBe(true);
      expect(compareMountCount).toBe(1);

      // 后续 store 更新触发 CompareStageContainer 重渲染时，绝不因 resolvedCompareStage 变化导致 CompareStage 重挂载
      await act(async () => {
        stores.useCompareStore.getState().setRoute('/after-load');
      });
      expect(compareMountCount).toBe(1);
    } finally {
      win.requestIdleCallback = origRic;
      win.cancelIdleCallback = origCic;
    }
  });
});
