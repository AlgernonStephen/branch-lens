// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { useBootstrap } from '../app/useBootstrap';
import { useRepoStore } from '../stores';
import type { AppConfigResponse } from '../types';
import { resolveHost, useHost, type BranchLensDesktopBridge, type HostState } from './useHost';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeDesktopBridge(overrides: Partial<BranchLensDesktopBridge> = {}): BranchLensDesktopBridge {
  return {
    platform: 'darwin',
    isMac: true,
    pickFolder: vi.fn().mockResolvedValue(null),
    resolveDroppedPath: vi.fn().mockReturnValue(null),
    notify: vi.fn().mockResolvedValue(true),
    getVersions: vi.fn().mockResolvedValue({
      appVersion: '0.2.0',
      coreVersion: '0.2.0',
      electronVersion: '35.0.0',
      chromeVersion: '134.0.0',
      nodeVersion: '22.14.0',
      platform: 'darwin',
      arch: 'arm64',
      packaged: true,
    }),
    checkForUpdates: vi.fn().mockResolvedValue({ status: 'up-to-date', message: '已是最新' }),
    openDataDir: vi.fn().mockResolvedValue(true),
    onAction: vi.fn().mockReturnValue(() => {}),
    ...overrides,
  };
}

function makeBaseConfig(overrides: Partial<AppConfigResponse> = {}): AppConfigResponse {
  return {
    activeRepoPath: null,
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
    ...overrides,
  };
}

describe('REQ-009 useHost 宿主解析、桌面桥接检测与 useBootstrap data-host 同步', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, '', '/');
    delete window.branchLensDesktop;
    delete document.documentElement.dataset.host;
    useRepoStore.setState({ config: null, repo: null, booting: false });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    window.history.replaceState({}, '', '/');
    delete window.branchLensDesktop;
    delete document.documentElement.dataset.host;
  });

  it('resolveHost 遵循白名单优先级：URL ?host= > config.host > 默认 browser', () => {
    expect(resolveHost('?host=harness-panel', 'desktop')).toBe('harness-panel');
    expect(resolveHost('?host=harness-page', 'harness-panel')).toBe('harness-page');
    expect(resolveHost('?host=desktop', 'browser')).toBe('desktop');
    expect(resolveHost('?host=browser', 'harness-panel')).toBe('browser');
    expect(resolveHost('?host=evil-host', 'desktop')).toBe('desktop');
    expect(resolveHost('?host=<script>', undefined)).toBe('browser');
    expect(resolveHost('', 'harness-panel')).toBe('harness-panel');
    expect(resolveHost('', 'harness-page')).toBe('harness-page');
    expect(resolveHost('', 'unknown')).toBe('browser');
    expect(resolveHost(undefined, undefined)).toBe('browser');
  });

  it('useHost 响应 ?host=、config.host 与 window.branchLensDesktop 桥接对象', async () => {
    let latest: HostState | null = null;
    const Probe: React.FC = () => {
      latest = useHost();
      return React.createElement('div', { 'data-probe-host': latest.host }, latest.label);
    };

    // 1. 默认 browser，无桌面桥接
    await act(async () => {
      root.render(React.createElement(Probe));
    });
    expect(latest!.host).toBe('browser');
    expect(latest!.isBrowser).toBe(true);
    expect(latest!.isCompact).toBe(false);
    expect(latest!.isDesktopBridgeAvailable).toBe(false);

    // 2. config.host = desktop + 注入 window.branchLensDesktop
    window.branchLensDesktop = makeDesktopBridge({ platform: 'darwin', isMac: true });
    await act(async () => {
      useRepoStore.setState({ config: makeBaseConfig({ host: 'desktop' }) });
    });
    expect(latest!.host).toBe('desktop');
    expect(latest!.isDesktop).toBe(true);
    expect(latest!.isMacDesktop).toBe(true);
    expect(latest!.desktopPlatform).toBe('darwin');
    expect(latest!.isDesktopBridgeAvailable).toBe(true);

    // 3. URL ?host=harness-panel 优先级高于 config.host，并响应 popstate
    await act(async () => {
      window.history.replaceState({}, '', '/?host=harness-panel');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(latest!.host).toBe('harness-panel');
    expect(latest!.isHarnessPanel).toBe(true);
    expect(latest!.isHarnessPage).toBe(false);
    expect(latest!.isCompact).toBe(true);

    // 4. REQ-013: ?host=harness-page 区分宽屏工作台（isHarnessPage=true, isHarnessPanel=false, isCompact=false）
    await act(async () => {
      window.history.replaceState({}, '', '/branch-lens/?host=harness-page');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(latest!.host).toBe('harness-page');
    expect(latest!.label).toBe('Harness 全屏工作台');
    expect(latest!.isHarnessPage).toBe(true);
    expect(latest!.isHarnessPanel).toBe(false);
    expect(latest!.isCompact).toBe(false);
  });

  it('useBootstrap 通过 useLayoutEffect 将 host 同步到 document.documentElement.dataset.host', async () => {
    vi.spyOn(api, 'getConfig').mockResolvedValue(makeBaseConfig({ host: 'harness-panel' }));

    const BootstrapProbe: React.FC = () => {
      useBootstrap();
      return null;
    };

    window.branchLensDesktop = makeDesktopBridge({ platform: 'darwin', isMac: true });
    window.history.replaceState({}, '', '/?host=desktop');
    await act(async () => {
      root.render(React.createElement(BootstrapProbe));
    });
    expect(document.documentElement.dataset.host).toBe('desktop');
    expect(document.documentElement.dataset.desktopPlatform).toBe('darwin');

    await act(async () => {
      window.history.replaceState({}, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(document.documentElement.dataset.host).toBe('harness-panel');
    expect(document.documentElement.dataset.desktopPlatform).toBeUndefined();
  });
});
