// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VIEWPORT_PRESETS } from '../../stores';
import type { BranchNode, DiscoveredPageRoute, PreviewInstance } from '../../types';
import { CompareStage } from './CompareStage';
import { LiveDiffPanel } from './LiveDiffPanel';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeBranch(ref: string, isBase = false): BranchNode {
  return {
    ref,
    label: ref,
    sha: `${ref}-sha`,
    shortSha: ref.slice(0, 7),
    subject: 'commit',
    author: 'dev',
    date: '2026-01-01T00:00:00Z',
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
    changedFilesCount: 0,
    changedFrontendFilesCount: 0,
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

const SAMPLE_ROUTES: DiscoveredPageRoute[] = [
  {
    route: '/orders/:id',
    resolvedRoute: '/orders/1',
    label: '订单详情',
    componentName: 'OrderDetailPage',
    sourceFile: 'src/pages/OrderDetail.tsx',
    framework: 'react-router',
    noLogin: false,
    isParameterized: true,
    paramNames: ['id'],
    sampleParams: { id: '1' },
    affected: true,
    changedFiles: ['src/components/OrderCard.tsx', 'src/pages/OrderDetail.tsx'],
    dependencyDepth: 1,
    score: 95,
    reason: '通过组件依赖影响',
  },
  {
    route: '/settings',
    resolvedRoute: '/settings',
    label: '系统设置',
    componentName: 'SettingsPage',
    sourceFile: 'src/pages/Settings.tsx',
    framework: 'react-router',
    noLogin: false,
    isParameterized: false,
    affected: false,
    changedFiles: [],
    score: 10,
  },
];

describe('REQ-001 全仓页面目录、Mock 免登即时开关与一键测试登录', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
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

  it('全仓页面目录按波及页/全仓页分组、支持关键词搜索，并支持参数化路由行内保存与跳转', async () => {
    const onRouteChange = vi.fn();
    const onSaveRouteParams = vi.fn().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        <LiveDiffPanel
          route="/"
          onRouteChange={onRouteChange}
          compareTargets={[]}
          allRoutes={SAMPLE_ROUTES}
          onSaveRouteParams={onSaveRouteParams}
          liveDiffs={[]}
          activeDiffIdx={0}
          baseUrl="http://127.0.0.1:4411"
          targetUrl="http://127.0.0.1:4412"
          spotlightEnabled={false}
          syncEnabled
          hasSavedSession={false}
          isOnLoginScreen={false}
          onFocusDiffSpot={vi.fn()}
          onToggleSpotlight={vi.fn()}
          onTriggerRescan={vi.fn()}
          onToggleSync={vi.fn()}
          onClearSession={vi.fn()}
        />,
      );
    });

    const trigger = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('全仓页面目录 (2)'),
    )!;
    expect(trigger).toBeTruthy();

    await act(async () => {
      trigger.click();
    });

    expect(container.textContent).toContain('本次改动波及页面 (1)');
    expect(container.textContent).toContain('全仓前端页面 (1)');
    expect(container.textContent).toContain('依赖深度 1');
    expect(container.textContent).toContain('2 个改动文件');

    // 关键词搜索筛选
    const searchInput = container.querySelector('input[aria-label="搜索全仓页面"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput, 'settings');
    });
    expect(container.textContent).toContain('系统设置');
    expect(container.textContent).not.toContain('订单详情');

    // 清空搜索并编辑参数化路由 /orders/:id -> id=42 -> 保存并跳转
    await act(async () => {
      setInputValue(searchInput, '');
    });
    const configBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '配置参数',
    )!;
    await act(async () => {
      configBtn.click();
    });

    const idInput = container.querySelector('input[aria-label="参数 id"]') as HTMLInputElement;
    expect(idInput.value).toBe('1');
    await act(async () => {
      setInputValue(idInput, '42');
    });

    const saveJumpBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '保存并跳转',
    )!;
    await act(async () => {
      saveJumpBtn.click();
    });

    expect(onSaveRouteParams).toHaveBeenCalledWith({ id: '42' });
    expect(onRouteChange).toHaveBeenCalledWith('/orders/42');
  });

  it('CompareStage 中切换 Mock 免登开关与点击一键测试登录会调用回调并即时刷新预览 iframe', async () => {
    const onToggleMockAuth = vi.fn().mockResolvedValue(undefined);
    const onAutoLogin = vi.fn().mockResolvedValue(undefined);

    const commonProps = {
      branches: [makeBranch('main', true), makeBranch('feat-a')],
      instances: {
        main: makeInstance('main', 'http://127.0.0.1:4411'),
        'feat-a': makeInstance('feat-a', 'http://127.0.0.1:4412'),
      },
      baseRef: 'main',
      targetRef: 'feat-a',
      route: '/orders',
      onRouteChange: vi.fn(),
      compareTargets: [],
      allRoutes: SAMPLE_ROUTES,
      mockAuthEnabled: false,
      onToggleMockAuth,
      canAutoLogin: true,
      onAutoLogin,
      hasSavedSession: false,
      onSessionSaved: vi.fn(),
      onClearSession: vi.fn(),
      viewport: VIEWPORT_PRESETS[0],
      onViewportChange: vi.fn(),
      onBaseChange: vi.fn(),
      onTargetChange: vi.fn(),
      onSwap: vi.fn(),
      onRetryStart: vi.fn(),
      onGoAnnotate: vi.fn(),
      onBackToTree: vi.fn(),
      onOpenLogs: vi.fn(),
    };

    await act(async () => {
      root.render(<CompareStage {...commonProps} />);
    });

    const initialSrcA = container.querySelectorAll('iframe')[0].getAttribute('src');
    expect(initialSrcA).not.toContain('_bl=');

    // 点击 Mock 免登开关：调用 onToggleMockAuth(true) 并刷新 iframe
    const mockBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Mock 免登'),
    )!;
    expect(mockBtn.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      mockBtn.click();
    });
    expect(onToggleMockAuth).toHaveBeenCalledWith(true);
    expect(container.querySelectorAll('iframe')[0].getAttribute('src')).toContain('_bl=1');

    // 点击一键测试登录：调用 onAutoLogin 并再次刷新 iframe
    const autoLoginBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('一键测试登录'),
    )!;
    await act(async () => {
      autoLoginBtn.click();
    });
    expect(onAutoLogin).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll('iframe')[0].getAttribute('src')).toContain('_bl=2');

    // 开启 Mock 免登且已同步会话后，显著展示「Mock 免登模式」并隐藏「一键测试登录」
    await act(async () => {
      root.render(<CompareStage {...commonProps} mockAuthEnabled hasSavedSession />);
    });
    const activeMockBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Mock 免登模式'),
    )!;
    expect(activeMockBtn).toBeTruthy();
    expect(activeMockBtn.getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).not.toContain('一键测试登录');
  });
});
