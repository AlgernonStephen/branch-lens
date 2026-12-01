// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import {
  VIEWPORT_PRESETS,
  useAnnotationStore,
  useRepoStore,
  useTaskStore,
} from '../../stores';
import type {
  AnnotatedRegion,
  AnnotationResult,
  BranchNode,
  CompareTarget,
  DiscoveredPageRoute,
  PreviewInstance,
  ResponsiveMatrixResult,
} from '../../types';
import { CompareStage } from './CompareStage';
import { ResponsiveMatrixStage } from './ResponsiveMatrixStage';
import { clearStageCaches } from './lib/stageCache';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeBranch(ref: string, isBase = false, isWorkingTree = false): BranchNode {
  return {
    ref,
    label: ref,
    sha: `${ref}-sha`,
    shortSha: ref.slice(0, 7),
    subject: 'commit',
    author: 'dev',
    date: '2026-01-01T00:00:00Z',
    relativeDate: '刚刚',
    isWorkingTree,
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

function makeInstance(ref: string, previewUrl: string): PreviewInstance {
  return {
    id: ref,
    ref,
    sha: `${ref}-sha`,
    label: ref,
    status: 'ready',
    statusMessage: '就绪',
    upstreamPort: 4410,
    proxyPort: 4411,
    previewUrl,
    worktreePath: null,
    startedAt: 1,
    lastUsedAt: 1,
    logs: [],
  };
}

function makeRegion(id: number): AnnotatedRegion {
  return {
    id,
    box: { x: 10, y: 20, width: 120, height: 40 },
    normBox: { x: 0.02, y: 0.02, width: 0.3, height: 0.05 },
    diffPixels: 280,
    diffRatio: 0.032,
    category: '布局移动',
    title: '移动端导航换行',
    description: '375px 下按钮被挤到第二行',
    relatedFiles: ['src/Header.tsx'],
    domHints: ['header > nav'],
  };
}

function makeAnnotation(route: string, width: number, height: number): AnnotationResult {
  const slug = `${route.replace(/\W+/g, '_')}_${width}`;
  return {
    cacheKey: `cache-${slug}`,
    cached: width === 1440,
    aiPowered: true,
    baseRef: 'main',
    baseSha: '1111111',
    targetRef: 'feat-resp',
    targetSha: '2222222',
    route,
    viewport: { width, height },
    imageSize: { width, height },
    baseImageUrl: `/img/${slug}/base.png`,
    targetImageUrl: `/img/${slug}/target.png`,
    diffImageUrl: `/img/${slug}/diff.png`,
    annotatedImageUrl: `/img/${slug}/annotated.png`,
    totalDiffRatio: width === 375 ? 0.045 : 0,
    summary: width === 375 ? '移动端头部按钮换行溢出' : '画面完全一致',
    highlights: [],
    regions: width === 375 ? [makeRegion(1)] : [],
    changedFiles: [],
    createdAt: '2026-11-27T09:00:00Z',
  };
}

const ROUTES_LIST: DiscoveredPageRoute[] = [
  {
    route: '/dashboard',
    resolvedRoute: '/dashboard',
    label: '控制台',
    sourceFile: 'src/Dashboard.tsx',
    framework: 'react-router',
    noLogin: true,
    isParameterized: false,
    affected: true,
    changedFiles: ['src/Dashboard.tsx'],
    score: 90,
  },
  {
    route: '/orders',
    resolvedRoute: '/orders',
    label: '订单页',
    sourceFile: 'src/Orders.tsx',
    framework: 'react-router',
    noLogin: true,
    isParameterized: false,
    affected: true,
    changedFiles: ['src/Orders.tsx'],
    score: 80,
  },
  {
    route: '/pricing',
    resolvedRoute: '/pricing',
    label: '定价页',
    sourceFile: 'src/Pricing.tsx',
    framework: 'react-router',
    noLogin: true,
    isParameterized: false,
    affected: false,
    changedFiles: [],
    score: 20,
  },
  {
    route: '/settings',
    resolvedRoute: '/settings',
    label: '设置页',
    sourceFile: 'src/Settings.tsx',
    framework: 'react-router',
    noLogin: true,
    isParameterized: false,
    affected: false,
    changedFiles: [],
    score: 10,
  },
];

const TARGETS_LIST: CompareTarget[] = [
  {
    route: '/orders',
    label: '订单页',
    reason: '直接改动',
    noLogin: true,
    changedFiles: ['src/Orders.tsx'],
    score: 85,
  },
];

describe('M4-2 响应式矩阵比较舞台与断点直达/派单', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useTaskStore.getState().resetTaskState();
    useAnnotationStore.setState({ annotateProgress: '' });
    useRepoStore.setState({ repo: null });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    clearStageCaches();
  });

  it('默认勾选手机/平板/桌面 3 视口、遵守 <=12 格护栏、渲染成功与单格失败隔离，并支持图面实时切换', async () => {
    const matrixResult: ResponsiveMatrixResult = {
      baseRef: 'main',
      targetRef: 'feat-resp',
      routes: ['/dashboard', '/orders'],
      viewports: [
        { id: 'mobile', label: '手机', width: 375, height: 812 },
        { id: 'tablet', label: '平板', width: 768, height: 1024 },
        { id: 'desktop', label: '桌面', width: 1440, height: 900 },
      ],
      cells: [
        {
          route: '/dashboard',
          viewport: { id: 'mobile', label: '手机', width: 375, height: 812 },
          status: 'ok',
          annotation: makeAnnotation('/dashboard', 375, 812),
        },
        {
          route: '/dashboard',
          viewport: { id: 'tablet', label: '平板', width: 768, height: 1024 },
          status: 'error',
          error: '页面超时：<script>alert(1)</script>',
        },
        {
          route: '/dashboard',
          viewport: { id: 'desktop', label: '桌面', width: 1440, height: 900 },
          status: 'ok',
          annotation: makeAnnotation('/dashboard', 1440, 900),
        },
        {
          route: '/orders',
          viewport: { id: 'mobile', label: '手机', width: 375, height: 812 },
          status: 'ok',
          annotation: makeAnnotation('/orders', 375, 812),
        },
        {
          route: '/orders',
          viewport: { id: 'tablet', label: '平板', width: 768, height: 1024 },
          status: 'ok',
          annotation: makeAnnotation('/orders', 768, 1024),
        },
        {
          route: '/orders',
          viewport: { id: 'desktop', label: '桌面', width: 1440, height: 900 },
          status: 'ok',
          annotation: makeAnnotation('/orders', 1440, 900),
        },
      ],
      createdAt: '2026-11-27T09:10:00Z',
    };
    const matrixSpy = vi.spyOn(api, 'runResponsiveMatrix').mockResolvedValue(matrixResult);

    await act(async () => {
      root.render(
        <ResponsiveMatrixStage
          branches={[makeBranch('main', true), makeBranch('feat-resp')]}
          baseRef="main"
          targetRef="feat-resp"
          route="/dashboard"
          compareTargets={TARGETS_LIST}
          allRoutes={ROUTES_LIST}
          onJumpToViewport={vi.fn()}
        />,
      );
    });

    // 1. 默认勾选 mobile / tablet / desktop，laptop 未选，且当前路由 + 首个改动目标默认勾选（2 × 3 = 6/12）
    expect(
      container.querySelector('[data-matrix-viewport="mobile"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      container.querySelector('[data-matrix-viewport="tablet"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      container.querySelector('[data-matrix-viewport="desktop"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      container.querySelector('[data-matrix-viewport="laptop"]')?.getAttribute('aria-pressed'),
    ).toBe('false');
    expect(container.textContent).toContain('2 路由 × 3 视口 = 6/12 格');

    // 2. 勾选剩余 2 路由 + laptop 视口（4 × 4 = 16 > 12）→ 禁用生成按钮且不发请求
    await act(async () => {
      (container.querySelector('[data-matrix-route="/pricing"]') as HTMLButtonElement).click();
      (container.querySelector('[data-matrix-route="/settings"]') as HTMLButtonElement).click();
      (container.querySelector('[data-matrix-viewport="laptop"]') as HTMLButtonElement).click();
    });
    const runBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('生成响应式矩阵'),
    ) as HTMLButtonElement;
    expect(runBtn.disabled).toBe(true);
    expect(container.textContent).toContain('16/12 格');
    await act(async () => {
      runBtn.click();
    });
    expect(matrixSpy).not.toHaveBeenCalled();

    // 恢复为 2 路由 × 3 视口，点击「生成响应式矩阵」
    await act(async () => {
      (container.querySelector('[data-matrix-route="/pricing"]') as HTMLButtonElement).click();
      (container.querySelector('[data-matrix-route="/settings"]') as HTMLButtonElement).click();
      (container.querySelector('[data-matrix-viewport="laptop"]') as HTMLButtonElement).click();
    });
    expect(runBtn.disabled).toBe(false);
    await act(async () => {
      runBtn.click();
      await Promise.resolve();
    });

    expect(matrixSpy).toHaveBeenCalledWith({
      baseRef: 'main',
      targetRef: 'feat-resp',
      routes: ['/dashboard', '/orders'],
      viewports: [
        { id: 'mobile', label: '手机', width: 375, height: 812 },
        { id: 'tablet', label: '平板', width: 768, height: 1024 },
        { id: 'desktop', label: '桌面', width: 1440, height: 900 },
      ],
      forceRefresh: false,
    });

    // 3. 验证正常格、差异徽标、缓存标记与单格错误隔离（纯文本渲染零 XSS）
    const okMobileCell = container.querySelector('[data-matrix-cell="/dashboard::mobile"]')!;
    expect(okMobileCell.getAttribute('data-cell-status')).toBe('ok');
    expect(okMobileCell.textContent).toContain('4.50%');
    expect(okMobileCell.textContent).toContain('1 处变化');
    expect(okMobileCell.querySelector('img')?.getAttribute('src')).toBe(
      '/img/_dashboard_375/annotated.png',
    );

    const errCell = container.querySelector('[data-matrix-cell="/dashboard::tablet"]')!;
    expect(errCell.getAttribute('data-cell-status')).toBe('error');
    expect(errCell.textContent).toContain('页面超时：<script>alert(1)</script>');
    expect(container.querySelectorAll('script')).toHaveLength(0);

    const cachedDesktopCell = container.querySelector('[data-matrix-cell="/dashboard::desktop"]')!;
    expect(cachedDesktopCell.textContent).toContain('缓存');
    expect(cachedDesktopCell.textContent).toContain('画面一致');

    // 4. 切换图面（像素差异 / 改后新版 / 改前原版）实时切换图片 src
    await act(async () => {
      (container.querySelector('[data-matrix-layer="diff"]') as HTMLButtonElement).click();
    });
    expect(okMobileCell.querySelector('img')?.getAttribute('src')).toBe(
      '/img/_dashboard_375/diff.png',
    );
    await act(async () => {
      (container.querySelector('[data-matrix-layer="target"]') as HTMLButtonElement).click();
    });
    expect(okMobileCell.querySelector('img')?.getAttribute('src')).toBe(
      '/img/_dashboard_375/target.png',
    );
    await act(async () => {
      (container.querySelector('[data-matrix-layer="base"]') as HTMLButtonElement).click();
    });
    expect(okMobileCell.querySelector('img')?.getAttribute('src')).toBe(
      '/img/_dashboard_375/base.png',
    );
  });

  it('CompareStage 渲染「响应式矩阵」Tab，单格「切到该视口」与「交给 Codex」正确更新断点并携带上下文（含 detached HEAD 校验）', async () => {
    const mobileAnn = makeAnnotation('/orders', 375, 812);
    vi.spyOn(api, 'runResponsiveMatrix').mockResolvedValue({
      baseRef: 'main',
      targetRef: 'feat-resp',
      routes: ['/orders'],
      viewports: [{ id: 'mobile', label: '手机', width: 375, height: 812 }],
      cells: [
        {
          route: '/orders',
          viewport: { id: 'mobile', label: '手机', width: 375, height: 812 },
          status: 'ok',
          annotation: mobileAnn,
        },
      ],
      createdAt: '2026-11-27T09:12:00Z',
    });

    const onRouteChange = vi.fn();
    const onViewportChange = vi.fn();
    const onCompareSurfaceChange = vi.fn();

    const props = {
      branches: [makeBranch('main', true), makeBranch('feat-resp')],
      instances: {
        main: makeInstance('main', 'http://127.0.0.1:4411'),
        'feat-resp': makeInstance('feat-resp', 'http://127.0.0.1:4412'),
      },
      baseRef: 'main',
      targetRef: 'feat-resp',
      compareSurface: 'visual' as const,
      onCompareSurfaceChange,
      route: '/orders',
      onRouteChange,
      compareTargets: TARGETS_LIST,
      allRoutes: ROUTES_LIST,
      hasSavedSession: false,
      onSessionSaved: vi.fn(),
      onClearSession: vi.fn(),
      viewport: VIEWPORT_PRESETS[0],
      onViewportChange,
      onBaseChange: vi.fn(),
      onTargetChange: vi.fn(),
      onSwap: vi.fn(),
      onRetryStart: vi.fn(),
      onGoAnnotate: vi.fn(),
      onBackToTree: vi.fn(),
      onOpenLogs: vi.fn(),
    };

    await act(async () => {
      root.render(<CompareStage {...props} />);
    });

    // 1. 顶栏展示「响应式矩阵」Tab，点击触发切换到 matrix
    const matrixTab = Array.from(container.querySelectorAll('[role="tab"]')).find(
      (b) => b.textContent?.trim() === '响应式矩阵',
    ) as HTMLButtonElement;
    expect(matrixTab).toBeTruthy();
    await act(async () => {
      matrixTab.click();
    });
    expect(onCompareSurfaceChange).toHaveBeenCalledWith('matrix');

    const initialIframes = Array.from(container.querySelectorAll('iframe'));
    expect(initialIframes).toHaveLength(2);

    // 2. 切入 matrix 舞台：一级保活隐藏视觉舞台（双 iframe DOM 引用保持且全部惰性），生成矩阵后操作单格
    await act(async () => {
      await import('./ResponsiveMatrixStage');
      root.render(<CompareStage {...props} compareSurface="matrix" />);
    });
    const visualStage = container.querySelector('[data-testid="compare-visual-stage"]');
    expect(visualStage?.className).toContain('hidden');
    expect(visualStage?.getAttribute('data-stage-active')).toBe('false');
    const keptIframes = Array.from(container.querySelectorAll('iframe'));
    expect(keptIframes).toHaveLength(2);
    expect(keptIframes[0]).toBe(initialIframes[0]);
    expect(keptIframes[1]).toBe(initialIframes[1]);
    expect(container.querySelectorAll('iframe:not([aria-hidden="true"])')).toHaveLength(0);

    const runBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('生成响应式矩阵'),
    ) as HTMLButtonElement;
    await act(async () => {
      runBtn.click();
      await Promise.resolve();
    });

    const cell = container.querySelector('[data-matrix-cell="/orders::mobile"]')!;
    const jumpBtn = Array.from(cell.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('切到该视口'),
    ) as HTMLButtonElement;
    const codexBtn = Array.from(cell.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('交给 Codex'),
    ) as HTMLButtonElement;

    // 3. 点击「切到该视口」：同步 route、匹配 VIEWPORT_PRESETS mobile 并切回 visual
    await act(async () => {
      jumpBtn.click();
    });
    expect(onRouteChange).toHaveBeenCalledWith('/orders');
    expect(onViewportChange).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'mobile', width: 375, height: 812 }),
    );
    expect(onCompareSurfaceChange).toHaveBeenLastCalledWith('visual');

    // 4. 点击「交给 Codex」：携带 route / viewport / annotationCacheKey / regions
    await act(async () => {
      codexBtn.click();
    });
    expect(useTaskStore.getState().composerDraft).toEqual(
      expect.objectContaining({
        sourceRef: 'feat-resp',
        annotationCacheKey: mobileAnn.cacheKey,
        regions: mobileAnn.regions,
        route: '/orders',
        viewport: { width: 375, height: 812 },
        compareWith: 'main',
        defaultTitle: '修复响应式问题（/orders · 手机）',
      }),
    );

    // 5. detached HEAD 且 targetRef === '__working__' 时强制显式选择源分支
    const detachedBranches = [
      { ...makeBranch('main', true), isCurrent: false },
      makeBranch('__working__', false, true),
    ];
    await act(async () => {
      useTaskStore.getState().closeComposer();
      root.render(
        <ResponsiveMatrixStage
          branches={detachedBranches}
          baseRef="main"
          targetRef="__working__"
          route="/orders"
          compareTargets={TARGETS_LIST}
          onJumpToViewport={vi.fn()}
        />,
      );
    });
    const runDetachedBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('生成响应式矩阵'),
    ) as HTMLButtonElement;
    await act(async () => {
      runDetachedBtn.click();
      await Promise.resolve();
    });
    const codexDetachedBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('交给 Codex'),
    ) as HTMLButtonElement;
    await act(async () => {
      codexDetachedBtn.click();
    });
    expect(useTaskStore.getState().composerDraft?.sourceRef).toBe('');
    expect(useTaskStore.getState().composerDraft?.requireExplicitSourceRef).toBe(true);
  });

  it('Phase 2 子舞台缓存: ResponsiveMatrixStage 卸载重建直接复用同 repoHash 矩阵结果，切仓隔离不串台', async () => {
    const mobileAnn = makeAnnotation('/orders', 375, 812);
    const matrixSpy = vi.spyOn(api, 'runResponsiveMatrix').mockResolvedValue({
      baseRef: 'main',
      targetRef: 'feat-resp',
      routes: ['/orders'],
      viewports: [{ id: 'mobile', label: '手机', width: 375, height: 812 }],
      cells: [
        {
          route: '/orders',
          viewport: { id: 'mobile', label: '手机', width: 375, height: 812 },
          status: 'ok',
          annotation: mobileAnn,
        },
      ],
      createdAt: '2026-12-01T09:00:00Z',
    });

    const branches = [makeBranch('main', true), makeBranch('feat-resp')];
    useRepoStore.setState({
      repo: {
        repoPath: '/repo-m1',
        repoHash: 'matrix-repo-1',
        repoName: 'repo-m1',
        baseBranch: 'main',
        currentBranch: 'feat-resp',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches,
        instances: {},
      },
    });

    await act(async () => {
      root.render(
        <ResponsiveMatrixStage
          branches={branches}
          baseRef="main"
          targetRef="feat-resp"
          route="/orders"
          compareTargets={TARGETS_LIST}
          allRoutes={ROUTES_LIST}
          onJumpToViewport={vi.fn()}
        />,
      );
    });
    const runBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('生成响应式矩阵'),
    ) as HTMLButtonElement;
    await act(async () => {
      runBtn.click();
      await Promise.resolve();
    });
    expect(matrixSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-matrix-cell="/orders::mobile"]')).not.toBeNull();

    // 卸载重建同 repoHash：立即复用已生成矩阵结果，无需重新抓取
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        <ResponsiveMatrixStage
          branches={branches}
          baseRef="main"
          targetRef="feat-resp"
          route="/orders"
          compareTargets={TARGETS_LIST}
          allRoutes={ROUTES_LIST}
          onJumpToViewport={vi.fn()}
        />,
      );
    });
    expect(matrixSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-matrix-cell="/orders::mobile"]')).not.toBeNull();

    // 切换 repoHash 后必须清空旧仓矩阵结果
    await act(async () => {
      useRepoStore.setState({
        repo: {
          ...useRepoStore.getState().repo!,
          repoPath: '/repo-m2',
          repoHash: 'matrix-repo-2',
          repoName: 'repo-m2',
        },
      });
      root.render(
        <ResponsiveMatrixStage
          branches={branches}
          baseRef="main"
          targetRef="feat-resp"
          route="/orders"
          compareTargets={TARGETS_LIST}
          allRoutes={ROUTES_LIST}
          onJumpToViewport={vi.fn()}
        />,
      );
    });
    expect(container.querySelector('[data-matrix-cell="/orders::mobile"]')).toBeNull();
  });
});
