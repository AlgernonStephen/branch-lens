// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { useDesktopBridge } from '../../hooks/useDesktopBridge';
import { useRepoStore, useUiStore } from '../../stores';
import type {
  AppConfigResponse,
  DesktopInfoResponse,
  DesktopUpdateCheckResponse,
  DesktopUpdateStatus,
} from '../../types';
import { TopBar } from '../shell/TopBar';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import { DESKTOP_UPDATE_POLL_INTERVAL_MS } from './AboutTab';
import { SettingsModal } from './SettingsModal';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeDesktopConfig(): AppConfigResponse {
  return {
    sessionSources: createDefaultSessionSources(),
    sessionSourceStatuses: createDefaultSessionSourceStatuses(),
    activeRepoPath: '/Users/dev/demo',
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
    chromePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    host: 'desktop',
    version: '0.3.8',
    dataHome: '/Users/dev/.branch-lens',
    port: 4950,
  };
}

function makeDesktopInfo(overrides: Partial<DesktopInfoResponse> = {}): DesktopInfoResponse {
  return {
    platform: 'darwin',
    arch: 'arm64',
    shellType: 'macos-chrome-shell',
    appVersion: '0.3.8',
    coreVersion: '0.3.8',
    nodeVersion: '22.14.0',
    appBundlePath: '/Applications/BranchLens.app',
    packaged: true,
    canAutoInstall: true,
    dataHome: '/Users/dev/.branch-lens',
    ...overrides,
  };
}

function makeAvailableCheck(
  overrides: Partial<DesktopUpdateCheckResponse> = {},
): DesktopUpdateCheckResponse {
  return {
    status: 'available',
    currentVersion: '0.3.8',
    latestVersion: '0.4.0',
    tag: 'v0.4.0',
    publishedAt: '2026-12-01T12:00:00Z',
    releaseNotes: '• 桌面端瘦身至 6.7 MB 原生轻壳\n• 支持应用内一键远程更新与 SHA-256 校验',
    releaseUrl: 'https://github.com/AlgernonStephen/branch-lens/releases/tag/v0.4.0',
    downloadUrl:
      'https://github.com/AlgernonStephen/branch-lens/releases/download/v0.4.0/BranchLens-0.4.0-arm64.dmg',
    sha256: 'a'.repeat(64),
    assetSize: 7_025_459,
    canAutoInstall: true,
    message: '发现新版枝镜',
    ...overrides,
  };
}

describe('REQ-049 桌面轻壳端到端远程更新 UI（下载进度 / 校验 / 替换重启 / manual-dmg / error 降级 / 深链与顶栏微蓝点）', () => {
  let container: HTMLDivElement;
  let root: Root;
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    vi.restoreAllMocks();
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
    delete window.branchLensDesktop;
    window.history.replaceState({}, '', '/?host=desktop');

    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ok: true,
      name: 'branch-lens',
      version: '0.3.8',
      pid: 12345,
      port: 4950,
      startedAt: '2026-12-01T00:00:00Z',
      dataHome: '/Users/dev/.branch-lens',
      activeRepoPath: '/Users/dev/demo',
      apiLevel: 1,
      host: 'desktop',
    });
    vi.spyOn(api, 'getDoctor').mockResolvedValue({
      platform: 'darwin',
      version: '0.3.8',
      checks: [],
    });
    vi.spyOn(api, 'getCodexSessions').mockResolvedValue({
      available: false,
      codexHome: '',
      repoPath: '',
      matchedProjects: [],
      allProjects: [],
      sessions: [],
    });

    useRepoStore.setState({
      config: makeDesktopConfig(),
      repo: null,
      booting: false,
      instances: {},
    });
    useUiStore.setState({
      mode: 'tree',
      theme: 'light',
      visualStyle: 'glass',
      settingsOpen: true,
      settingsTab: 'about',
      desktopUpdateCheckSeq: 0,
      desktopUpdateAvailable: false,
      latestDesktopUpdate: null,
      toasts: [],
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => {
      root.unmount();
    });
    container.remove();
    delete window.branchLensDesktop;
    window.history.replaceState({}, '', '/');
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it('完整端到端更新流程：展示原生 Chrome 轻壳 + 新版本卡片（6.7 MB）→ 一键下载 → 300ms 轮询下载/校验/安装/重启/完成并清除顶栏微蓝点', async () => {
    vi.useFakeTimers();
    const infoSpy = vi.spyOn(api, 'getDesktopInfo').mockResolvedValue(makeDesktopInfo());
    const available = makeAvailableCheck();
    const checkSpy = vi.spyOn(api, 'checkDesktopUpdate').mockResolvedValue(available);

    const statusSequence: DesktopUpdateStatus[] = [
      {
        phase: 'downloading',
        targetVersion: '0.4.0',
        downloadedBytes: 3_565_158,
        totalBytes: 7_025_459,
        percent: 51,
        message: '正在下载安装包…',
        releaseUrl: available.releaseUrl,
        updatedAt: '2026-12-01T12:00:01Z',
      },
      {
        phase: 'verifying',
        targetVersion: '0.4.0',
        downloadedBytes: 7_025_459,
        totalBytes: 7_025_459,
        percent: 100,
        message: '正在校验安装包…',
        releaseUrl: available.releaseUrl,
        updatedAt: '2026-12-01T12:00:02Z',
      },
      {
        phase: 'installing',
        targetVersion: '0.4.0',
        downloadedBytes: 7_025_459,
        totalBytes: 7_025_459,
        percent: 100,
        message: '正在替换枝镜应用…',
        releaseUrl: available.releaseUrl,
        updatedAt: '2026-12-01T12:00:03Z',
      },
      {
        phase: 'restarting',
        targetVersion: '0.4.0',
        downloadedBytes: 7_025_459,
        totalBytes: 7_025_459,
        percent: 100,
        message: '枝镜即将重启以完成更新…',
        releaseUrl: available.releaseUrl,
        updatedAt: '2026-12-01T12:00:04Z',
      },
      {
        phase: 'completed',
        targetVersion: '0.4.0',
        downloadedBytes: 7_025_459,
        totalBytes: 7_025_459,
        percent: 100,
        message: '枝镜更新已完成',
        releaseUrl: available.releaseUrl,
        updatedAt: '2026-12-01T12:00:05Z',
      },
    ];

    const installSpy = vi.spyOn(api, 'installDesktopUpdate').mockResolvedValue({
      phase: 'downloading',
      targetVersion: '0.4.0',
      downloadedBytes: 0,
      totalBytes: 7_025_459,
      percent: 0,
      message: '正在下载安装包…',
      releaseUrl: available.releaseUrl,
      updatedAt: '2026-12-01T12:00:00Z',
    });
    const statusSpy = vi.spyOn(api, 'getDesktopUpdateStatus');
    for (const s of statusSequence) {
      statusSpy.mockResolvedValueOnce(s);
    }

    // 预填充静默检查缓存，验证顶栏微蓝点与「设置 → 关于」秒显新版本卡片
    useUiStore.getState().setLatestDesktopUpdate(available);

    await act(async () => {
      root.render(
        <>
          <TopBar />
          <SettingsModal />
        </>,
      );
      await Promise.resolve();
    });

    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(checkSpy).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="topbar-update-dot"]')).not.toBeNull();
    expect(container.textContent).toContain('macOS 原生 Chrome 轻壳 · 本机 Chrome 内核');
    expect(container.textContent).not.toContain('Electron');

    const updateCard = container.querySelector('[data-testid="desktop-update-card"]');
    expect(updateCard).not.toBeNull();
    expect(updateCard?.textContent).toContain('v0.4.0');
    expect(updateCard?.textContent).toContain('6.7 MB');
    expect(updateCard?.textContent).toContain('桌面端瘦身至 6.7 MB 原生轻壳');

    const releaseLink = container.querySelector(
      '[data-testid="desktop-update-release-link"]',
    ) as HTMLAnchorElement;
    expect(releaseLink.getAttribute('href')).toBe(available.releaseUrl);
    expect(releaseLink.getAttribute('rel')).toBe('noopener noreferrer');

    // 点击「立即下载并更新」
    const installBtn = container.querySelector(
      '[data-testid="desktop-update-install-btn"]',
    ) as HTMLButtonElement;
    expect(installBtn.textContent).toContain('立即下载并更新');

    await act(async () => {
      installBtn.click();
      await Promise.resolve();
    });

    expect(installSpy).toHaveBeenCalledWith({
      downloadUrl: available.downloadUrl,
      sha256: available.sha256,
      latestVersion: '0.4.0',
      releaseUrl: available.releaseUrl,
    });

    // 1. downloading 51%
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DESKTOP_UPDATE_POLL_INTERVAL_MS);
    });
    const progressEl = container.querySelector('[data-testid="desktop-update-progress"]');
    expect(progressEl).not.toBeNull();
    expect(progressEl?.getAttribute('aria-valuenow')).toBe('51');
    expect(container.textContent).toContain('3.4 MB / 6.7 MB · 51%');

    // 2. verifying
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DESKTOP_UPDATE_POLL_INTERVAL_MS);
    });
    expect(container.textContent).toContain('正在校验 SHA-256 完整性与签名身份');

    // 3. installing
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DESKTOP_UPDATE_POLL_INTERVAL_MS);
    });
    expect(container.textContent).toContain('正在安全替换应用文件（失败将自动回滚）');

    // 4. restarting
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DESKTOP_UPDATE_POLL_INTERVAL_MS);
    });
    expect(container.textContent).toContain('更新完成！正在重启枝镜');

    // 5. completed -> 停止轮询并清除顶栏微蓝点
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DESKTOP_UPDATE_POLL_INTERVAL_MS);
    });
    expect(container.textContent).toContain('已成功升级至新版本 v0.4.0');
    expect(container.querySelector('[data-testid="topbar-update-dot"]')).toBeNull();
    expect(statusSpy).toHaveBeenCalledTimes(5);

    // 确认终态后不再继续轮询
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DESKTOP_UPDATE_POLL_INTERVAL_MS * 3);
    });
    expect(statusSpy).toHaveBeenCalledTimes(5);
  });

  it('manual-dmg 降级态（!canAutoInstall）：按钮提示「下载并打开安装包」，挂载后展示访达拖入指引与 .dmg 路径复制', async () => {
    vi.useFakeTimers();
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    vi.spyOn(api, 'getDesktopInfo').mockResolvedValue(makeDesktopInfo({ canAutoInstall: false }));
    const available = makeAvailableCheck({ canAutoInstall: false });
    useUiStore.getState().setLatestDesktopUpdate(available);

    vi.spyOn(api, 'installDesktopUpdate').mockResolvedValue({
      phase: 'downloading',
      targetVersion: '0.4.0',
      downloadedBytes: 1_048_576,
      totalBytes: 7_025_459,
      percent: 15,
      message: '正在下载安装包…',
      releaseUrl: available.releaseUrl,
      updatedAt: '2026-12-01T12:00:00Z',
    });
    vi.spyOn(api, 'getDesktopUpdateStatus').mockResolvedValueOnce({
      phase: 'manual-dmg',
      targetVersion: '0.4.0',
      downloadedBytes: 7_025_459,
      totalBytes: 7_025_459,
      percent: 100,
      message: '请将 BranchLens.app 拖入「应用程序」并选择替换',
      releaseUrl: available.releaseUrl,
      dmgPath: '/Users/dev/.branch-lens/updates/BranchLens-0.4.0-arm64.dmg',
      updatedAt: '2026-12-01T12:00:02Z',
    });

    await act(async () => {
      root.render(<SettingsModal />);
      await Promise.resolve();
    });

    const installBtn = container.querySelector(
      '[data-testid="desktop-update-install-btn"]',
    ) as HTMLButtonElement;
    expect(installBtn.textContent).toContain('下载并打开安装包');

    await act(async () => {
      installBtn.click();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DESKTOP_UPDATE_POLL_INTERVAL_MS);
    });

    const statusBox = container.querySelector('[data-testid="about-update-status"]');
    expect(statusBox?.getAttribute('data-desktop-update-phase')).toBe('manual-dmg');
    expect(statusBox?.textContent).toContain('请在 Finder 窗口中将 BranchLens.app 拖入「应用程序」完成覆盖');
    expect(statusBox?.textContent).toContain('/Users/dev/.branch-lens/updates/BranchLens-0.4.0-arm64.dmg');

    const copyBtn = container.querySelector(
      '[data-testid="desktop-update-copy-dmg-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledWith(
      '/Users/dev/.branch-lens/updates/BranchLens-0.4.0-arm64.dmg',
    );
  });

  it('error 安全降级态（如 SHA-256 校验失败）：展示人话报错 + 重试按钮 + GitHub Releases 手动下载外链', async () => {
    vi.useFakeTimers();
    vi.spyOn(api, 'getDesktopInfo').mockResolvedValue(makeDesktopInfo());
    const available = makeAvailableCheck();
    useUiStore.getState().setLatestDesktopUpdate(available);

    const installSpy = vi
      .spyOn(api, 'installDesktopUpdate')
      .mockResolvedValueOnce({
        phase: 'downloading',
        targetVersion: '0.4.0',
        downloadedBytes: 0,
        totalBytes: 7_025_459,
        percent: 0,
        message: '正在下载安装包…',
        releaseUrl: available.releaseUrl,
        updatedAt: '2026-12-01T12:00:00Z',
      })
      .mockResolvedValueOnce({
        phase: 'completed',
        targetVersion: '0.4.0',
        downloadedBytes: 7_025_459,
        totalBytes: 7_025_459,
        percent: 100,
        message: '枝镜更新已完成',
        releaseUrl: available.releaseUrl,
        updatedAt: '2026-12-01T12:00:05Z',
      });

    vi.spyOn(api, 'getDesktopUpdateStatus').mockResolvedValueOnce({
      phase: 'error',
      targetVersion: '0.4.0',
      downloadedBytes: 7_025_459,
      totalBytes: 7_025_459,
      percent: 100,
      message: '安装包 SHA-256 完整性校验失败，已中止安装',
      error: '安装包 SHA-256 完整性校验失败，已中止安装',
      releaseUrl: available.releaseUrl,
      updatedAt: '2026-12-01T12:00:01Z',
    });

    await act(async () => {
      root.render(<SettingsModal />);
      await Promise.resolve();
    });

    await act(async () => {
      (container.querySelector('[data-testid="desktop-update-install-btn"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DESKTOP_UPDATE_POLL_INTERVAL_MS);
    });

    const statusBox = container.querySelector('[data-testid="about-update-status"]');
    expect(statusBox?.getAttribute('data-desktop-update-phase')).toBe('error');
    expect(statusBox?.textContent).toContain('安装包 SHA-256 完整性校验失败，已中止安装');

    const manualLink = container.querySelector(
      '[data-testid="desktop-update-manual-link"]',
    ) as HTMLAnchorElement;
    expect(manualLink).not.toBeNull();
    expect(manualLink.getAttribute('href')).toBe(available.releaseUrl);
    expect(manualLink.getAttribute('rel')).toBe('noopener noreferrer');

    // 点击重试重新发起安装
    const retryBtn = container.querySelector(
      '[data-testid="desktop-update-retry-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      retryBtn.click();
      await Promise.resolve();
    });
    expect(installSpy).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('已成功升级至新版本 v0.4.0');
  });

  it('菜单栏深链 ?host=desktop&action=check-updates 联动：自动打开设置→关于、发起检查更新、清理 URL 参数并点亮顶栏微蓝点', async () => {
    vi.spyOn(api, 'getDesktopInfo').mockResolvedValue(makeDesktopInfo());
    const available = makeAvailableCheck();
    const checkSpy = vi.spyOn(api, 'checkDesktopUpdate').mockResolvedValue(available);

    useUiStore.setState({
      settingsOpen: false,
      settingsTab: 'ai',
      desktopUpdateCheckSeq: 0,
      desktopUpdateAvailable: false,
      latestDesktopUpdate: null,
    });
    window.history.replaceState({}, '', '/?host=desktop&action=check-updates');

    const ShellProbe: React.FC = () => {
      useDesktopBridge();
      return (
        <>
          <TopBar />
          <SettingsModal />
        </>
      );
    };

    await act(async () => {
      root.render(<ShellProbe />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(window.location.search).toBe('?host=desktop');
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('about');
    expect(checkSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="desktop-update-card"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="topbar-update-dot"]')).not.toBeNull();
  });
});
