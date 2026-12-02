// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { Profiler, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { useCompareStore, useRepoStore, useTaskStore, useUiStore } from '../../stores';
import { LiveDiffPanel } from '../compare/LiveDiffPanel';
import { LogDrawer } from '../../components/LogDrawer';
import { BRAND_LOGO_BRANCH_PATH, BRAND_LOGO_TRUNK_PATH } from '../../ui/BrandMark';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import { ModeTabs } from './ModeTabs';
import { TopBar } from './TopBar';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('REQ-006 瘦身顶栏、CodexStatusPill、AppearanceMenu 与下沉 RouteBar', () => {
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
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({
      mode: 'tree',
      theme: 'light',
      visualStyle: 'glass',
      logOpen: false,
      taskPanelOpen: false,
      settingsOpen: false,
      settingsTab: 'ai',
      desktopUpdateAvailable: false,
      latestDesktopUpdate: null,
    });
    useCompareStore.setState({ route: '/' });
    useRepoStore.setState({
      repo: {
        repoPath: '/tmp/demo',
        repoHash: 'aabbccddeeff',
        repoName: 'demo',
        baseBranch: 'main',
        currentBranch: 'main',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: [],
        instances: {},
      },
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
        agent: {
          codexModel: 'gpt-6.2-astra',
          codexReasoningEffort: 'xhigh',
          maxConcurrentTasks: 2,
          timeoutMinutes: 20,
        },
        chromePath: null,
      },
      instances: {},
    });
    useTaskStore.getState().resetTaskState();
    useTaskStore.setState({
      agentStatus: {
        codex: {
          installed: true,
          version: 'codex-cli 0.172.0',
          model: 'gpt-6.2-astra',
          reasoningEffort: 'xhigh',
        },
      },
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    window.history.replaceState({}, '', '/');
    delete window.branchLensDesktop;
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it('TopBar 在 tree / compare / annotate / chronicle 四种模式下均不再渲染同步路由输入框与平铺风格按钮，且切至开发历程不启动预览实例', async () => {
    const startInstanceSpy = vi.spyOn(api, 'startInstance').mockResolvedValue({} as never);

    for (const mode of ['tree', 'compare', 'annotate', 'chronicle'] as const) {
      await act(async () => {
        useUiStore.setState({ mode });
        root.render(<TopBar />);
      });
      expect(container.querySelector('input[aria-label="同步路由路径"]')).toBeNull();
      expect(container.textContent).not.toContain('切换图纸风');
      expect(container.textContent).not.toContain('切换液态玻璃');
    }

    await act(async () => {
      useUiStore.setState({ mode: 'tree' });
      useCompareStore.setState({ compareBaseRef: 'main', compareTargetRef: 'feat/demo' });
      root.render(<TopBar />);
    });

    const chronicleTab = Array.from(container.querySelectorAll('[role="tab"]')).find((btn) =>
      btn.textContent?.includes('开发历程'),
    ) as HTMLButtonElement;
    expect(chronicleTab).toBeDefined();

    await act(async () => {
      chronicleTab.click();
    });

    expect(useUiStore.getState().mode).toBe('chronicle');
    expect(startInstanceSpy).not.toHaveBeenCalled();
  });

  it('CodexStatusPill 默认保持紧凑，点击展开详情显示版本/模型/推理强度并支持跳转 Agent 设置及 Escape 关闭', async () => {
    await act(async () => {
      root.render(<TopBar />);
    });

    const pill = container.querySelector('[data-codex-state="ready"]') as HTMLButtonElement;
    expect(pill).not.toBeNull();
    expect(pill.textContent?.trim()).toBe('Codex');
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => {
      pill.click();
    });

    const dialog = container.querySelector('[role="dialog"][aria-label="编程助手状态详情"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('0.172.0');
    expect(dialog?.textContent).toContain('gpt-6.2-astra');
    expect(dialog?.textContent).toContain('推理强度');
    expect(dialog?.textContent).toContain('xhigh');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => {
      pill.click();
    });
    const goSettingsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Agent 设置'),
    );
    expect(goSettingsBtn).toBeDefined();
    await act(async () => {
      goSettingsBtn!.click();
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('agent');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('CodexStatusPill 未配置模型时默认兜底为 gpt-6.2-astra 与 high 推理强度', async () => {
    useRepoStore.setState({ config: null });
    useTaskStore.setState({
      agentStatus: {
        codex: { installed: true, version: 'codex-cli 0.172.0', model: '' },
      },
    });
    await act(async () => {
      root.render(<TopBar />);
    });
    const pill = container.querySelector('[data-codex-state="ready"]') as HTMLButtonElement;
    await act(async () => {
      pill.click();
    });
    const dialog = container.querySelector('[role="dialog"][aria-label="编程助手状态详情"]');
    expect(dialog?.textContent).toContain('gpt-6.2-astra');
    expect(dialog?.textContent).toContain('high');
  });

  it('AppearanceMenu 合并视觉风格与明暗模式 4 套主题切换并支持 Escape 关闭', async () => {
    await act(async () => {
      root.render(<TopBar />);
    });

    const trigger = container.querySelector('[data-testid="appearance-trigger"]') as HTMLButtonElement;
    expect(trigger).not.toBeNull();

    await act(async () => {
      trigger.click();
    });

    const menu = container.querySelector('[role="menu"][aria-label="外观与主题设置"]');
    expect(menu).not.toBeNull();

    const findOpt = (label: string) =>
      Array.from(menu!.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(label),
      ) as HTMLButtonElement;

    await act(async () => {
      findOpt('图纸纸墨').click();
      findOpt('深色').click();
    });
    expect(useUiStore.getState().visualStyle).toBe('sheet');
    expect(useUiStore.getState().theme).toBe('dark');

    await act(async () => {
      findOpt('液态玻璃').click();
      findOpt('浅色').click();
    });
    expect(useUiStore.getState().visualStyle).toBe('glass');
    expect(useUiStore.getState().theme).toBe('light');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it('LiveDiffPanel 即使在无自动推荐改动页面时也始终展示 RouteBar，并可提交规范化路由', async () => {
    const onRouteChange = vi.fn();

    await act(async () => {
      root.render(
        <LiveDiffPanel
          route="/"
          onRouteChange={onRouteChange}
          compareTargets={[]}
          liveDiffs={[]}
          activeDiffIdx={0}
          baseUrl={null}
          targetUrl={null}
          spotlightEnabled={true}
          syncEnabled={true}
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

    const input = container.querySelector('input[aria-label="同步路由路径"]') as HTMLInputElement;
    expect(input).not.toBeNull();

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(input, 'design-review/room');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const form = input.closest('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onRouteChange).toHaveBeenCalledWith('/design-review/room');
  });

  it('REQ-009 harness-panel 紧凑模式隐藏品牌字样并将日志与外观收敛至更多菜单，同时保留完整 ModeTabs', async () => {
    window.history.replaceState({}, '', '/?host=harness-panel');
    await act(async () => {
      root.render(<TopBar />);
    });

    const header = container.querySelector('header');
    expect(header?.getAttribute('data-host')).toBe('harness-panel');
    expect(header?.getAttribute('data-compact')).toBe('true');
    expect(container.querySelector('[data-testid="topbar-brand"]')).toBeNull();
    expect(container.textContent).not.toContain('BRANCHLENS');
    expect(container.querySelector('[data-testid="appearance-trigger"]')).toBeNull();

    // ModeTabs 4 个核心模式依然清晰完整展示
    const tabs = Array.from(container.querySelectorAll('[role="tab"]')).map((t) => t.textContent?.trim());
    expect(tabs).toEqual(['分支树', '实时对比', '红框批注', '开发历程']);

    // 日志与外观收进更多菜单
    const moreBtn = container.querySelector('[data-testid="compact-more-trigger"]') as HTMLButtonElement;
    expect(moreBtn).not.toBeNull();
    await act(async () => {
      moreBtn.click();
    });

    const menu = container.querySelector('[role="menu"][aria-label="更多工具与外观设置"]')!;
    expect(menu).not.toBeNull();
    const sheetOpt = Array.from(menu.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('图纸纸墨'),
    ) as HTMLButtonElement;
    await act(async () => {
      sheetOpt.click();
    });
    expect(useUiStore.getState().visualStyle).toBe('sheet');

    const logBtn = Array.from(menu.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('运行日志'),
    ) as HTMLButtonElement;
    await act(async () => {
      logBtn.click();
    });
    expect(useUiStore.getState().logOpen).toBe(true);
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it('REQ-013 harness-page 宿主保留完整宽屏顶栏（含品牌、日志与外观菜单，不触发紧凑折叠）并标记 data-host="harness-page"', async () => {
    window.history.replaceState({}, '', '/branch-lens/?host=harness-page');
    await act(async () => {
      root.render(<TopBar />);
    });

    const header = container.querySelector('header');
    expect(header?.getAttribute('data-host')).toBe('harness-page');
    expect(header?.getAttribute('data-compact')).toBeNull();
    expect(container.querySelector('[data-testid="topbar-brand"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="appearance-trigger"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="compact-more-trigger"]')).toBeNull();
    expect(container.textContent).toContain('日志');

    const tabs = Array.from(container.querySelectorAll('[role="tab"]')).map((t) =>
      t.textContent?.trim(),
    );
    expect(tabs).toEqual(['分支树', '实时对比', '红框批注', '开发历程']);
  });

  it('REQ-009 & REQ-011 desktop 宿主标记 macOS 红绿灯避让状态并在 RepoSwitcher 展示原生选择文件夹按钮', async () => {
    const pickFolder = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('/Users/dev/picked-from-switcher');
    const selectRepoSpy = vi.spyOn(useRepoStore.getState(), 'selectRepo').mockResolvedValue(undefined);

    try {
      // 1. 浏览器模式下 RepoSwitcher 不显示「选择文件夹…」
      window.history.replaceState({}, '', '/?host=browser');
      delete window.branchLensDesktop;
      await act(async () => {
        root.render(<TopBar />);
      });
      const switcherBtnBrowser = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('demo'),
      ) as HTMLButtonElement;
      await act(async () => {
        switcherBtnBrowser.click();
      });
      expect(container.querySelector('[data-testid="repo-switcher-pick-folder"]')).toBeNull();

      // 2. macOS desktop 宿主：data-macos-inset="true" + data-desktop-platform="darwin" + 原生选目录
      window.history.replaceState({}, '', '/?host=desktop');
      window.branchLensDesktop = {
        platform: 'darwin',
        isMac: true,
        pickFolder,
        resolveDroppedPath: vi.fn().mockReturnValue(null),
        notify: vi.fn().mockResolvedValue(true),
        getVersions: vi.fn(),
        checkForUpdates: vi.fn(),
        openDataDir: vi.fn(),
        onAction: vi.fn().mockReturnValue(() => {}),
      };
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await act(async () => {
        root.render(<TopBar />);
      });

      const header = container.querySelector('header');
      expect(header?.getAttribute('data-host')).toBe('desktop');
      expect(header?.getAttribute('data-compact')).toBeNull();
      expect(header?.getAttribute('data-desktop-bridge')).toBe('ready');
      expect(header?.getAttribute('data-macos-inset')).toBe('true');
      expect(header?.getAttribute('data-desktop-platform')).toBe('darwin');
      expect(container.querySelector('[data-testid="topbar-brand"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="appearance-trigger"]')).not.toBeNull();

      const switcherBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('demo'),
      ) as HTMLButtonElement;
      await act(async () => {
        switcherBtn.click();
      });
      const pickBtn = container.querySelector(
        '[data-testid="repo-switcher-pick-folder"]',
      ) as HTMLButtonElement;
      expect(pickBtn).not.toBeNull();

      // 取消选择保持弹窗打开不切仓
      await act(async () => {
        pickBtn.click();
        await Promise.resolve();
      });
      expect(pickFolder).toHaveBeenCalledTimes(1);
      expect(selectRepoSpy).not.toHaveBeenCalled();

      // 选中目录调用 selectRepo
      await act(async () => {
        pickBtn.click();
        await Promise.resolve();
      });
      expect(pickFolder).toHaveBeenCalledTimes(2);
      expect(selectRepoSpy).toHaveBeenCalledWith('/Users/dev/picked-from-switcher');
    } finally {
      delete window.branchLensDesktop;
      window.history.replaceState({}, '', '/');
    }
  });

  it('REQ-049 原生 Chrome 轻壳（?host=desktop 无 Electron preload）不留多余 macOS 红绿灯留白、RepoSwitcher 走 /api/desktop/pick-folder，且顶栏静默新版本微蓝点可控', async () => {
    const pickDesktopSpy = vi
      .spyOn(api, 'pickDesktopFolder')
      .mockResolvedValueOnce({ ok: true, path: null })
      .mockResolvedValueOnce({ ok: true, path: '/Users/dev/light-shell-picked' });
    const selectRepoSpy = vi.spyOn(useRepoStore.getState(), 'selectRepo').mockResolvedValue(undefined);

    try {
      delete window.branchLensDesktop;
      window.history.replaceState({}, '', '/?host=desktop');

      await act(async () => {
        root.render(<TopBar />);
      });

      const header = container.querySelector('header');
      expect(header?.getAttribute('data-host')).toBe('desktop');
      expect(header?.getAttribute('data-desktop-bridge')).toBe('ready');
      // 新版 Chrome --app 窗口使用系统原生标题栏，绝不标记 data-macos-inset 留死白
      expect(header?.getAttribute('data-macos-inset')).toBeNull();
      // 尚未发现新版本时不显示微蓝点
      expect(container.querySelector('[data-testid="topbar-update-dot"]')).toBeNull();

      // 启动静默查更新发现新版本后，设置按钮右上角展示冰川蓝微蓝点
      await act(async () => {
        useUiStore.getState().setLatestDesktopUpdate({
          status: 'available',
          currentVersion: '0.3.8',
          latestVersion: '0.4.0',
          canAutoInstall: true,
          message: '发现新版枝镜',
        });
      });

      const dot = container.querySelector('[data-testid="topbar-update-dot"]');
      expect(dot).not.toBeNull();
      expect(dot?.getAttribute('aria-label')).toBe('发现新版本 v0.4.0');

      // RepoSwitcher 无 Electron preload 也可直接通过 POST /api/desktop/pick-folder 选目录
      const switcherBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('demo'),
      ) as HTMLButtonElement;
      await act(async () => {
        switcherBtn.click();
      });

      const pickBtn = container.querySelector(
        '[data-testid="repo-switcher-pick-folder"]',
      ) as HTMLButtonElement;
      expect(pickBtn).not.toBeNull();

      await act(async () => {
        pickBtn.click();
        await Promise.resolve();
      });
      expect(pickDesktopSpy).toHaveBeenCalledTimes(1);
      expect(selectRepoSpy).not.toHaveBeenCalled();

      await act(async () => {
        pickBtn.click();
        await Promise.resolve();
      });
      expect(pickDesktopSpy).toHaveBeenCalledTimes(2);
      expect(selectRepoSpy).toHaveBeenCalledWith('/Users/dev/light-shell-picked');

      // 清除更新状态后微蓝点消失
      await act(async () => {
        useUiStore.getState().setLatestDesktopUpdate(null);
      });
      expect(container.querySelector('[data-testid="topbar-update-dot"]')).toBeNull();
    } finally {
      delete window.branchLensDesktop;
      window.history.replaceState({}, '', '/');
    }
  });

  it('BL-P2-07 & UX Top 5: TopBar 任务/日志按钮改用 data-active 交由样式表控色，Codex 未安装弹层支持一键复制安装命令', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    useUiStore.setState({ taskPanelOpen: true, logOpen: true, visualStyle: 'sheet', theme: 'light' });
    useTaskStore.setState({
      agentStatus: { codex: { installed: false, model: 'gpt-6.2-astra' } },
    });

    await act(async () => {
      root.render(<TopBar />);
    });

    const taskBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('任务'),
    ) as HTMLButtonElement;
    const logBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('日志'),
    ) as HTMLButtonElement;

    expect(taskBtn.getAttribute('data-active')).toBe('true');
    expect(logBtn.getAttribute('data-active')).toBe('true');
    expect(taskBtn.style.color).toBe('');
    expect(logBtn.style.color).toBe('');

    // 全部 5 个 Agent CLI 均未安装时显示温和琥珀点「未检测到 Agent CLI」，点击直达「设置 → 编程助手」
    const missingPill = container.querySelector('[data-codex-state="missing"]') as HTMLButtonElement;
    expect(missingPill).not.toBeNull();
    expect(missingPill.textContent).toContain('未检测到 Agent CLI');
    await act(async () => {
      missingPill.click();
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('agent');
    expect(writeTextMock).not.toHaveBeenCalled();
  });

  it('REQ-052 AgentStatusPill 动态展示多 Agent 就绪数量与默认 Agent，并在弹层列出 5 大官方 CLI', async () => {
    useTaskStore.setState({
      agentStatus: {
        defaultAgent: 'opencode',
        codex: { installed: true, version: '0.172.0', model: 'gpt-6.2-astra', reasoningEffort: 'high' },
        agents: {
          codex: {
            id: 'codex',
            label: 'Codex CLI',
            installed: true,
            version: '0.172.0',
            model: 'gpt-6.2-astra',
            reasoningEffort: 'high',
            docsUrl: 'https://github.com/openai/codex',
            capabilities: {
              planReadOnly: true, structuredSchema: true, streamEvents: true,
              resumeSession: true, forkSession: true, imageAttachments: true,
              mcpInjection: true, modelOverride: true, reasoningEffort: true,
            },
          },
          antigravity: {
            id: 'antigravity',
            label: 'Antigravity CLI',
            installed: false,
            docsUrl: 'https://antigravity.google/docs/cli/headless',
            capabilities: {
              planReadOnly: true, structuredSchema: true, streamEvents: true,
              resumeSession: true, forkSession: false, imageAttachments: false,
              mcpInjection: false, modelOverride: true, reasoningEffort: true,
            },
          },
          'gemini-cli': {
            id: 'gemini-cli',
            label: 'Gemini CLI',
            installed: false,
            docsUrl: 'https://geminicli.com/docs/cli/headless/',
            capabilities: {
              planReadOnly: true, structuredSchema: false, streamEvents: true,
              resumeSession: true, forkSession: false, imageAttachments: false,
              mcpInjection: false, modelOverride: true, reasoningEffort: false,
            },
          },
          opencode: {
            id: 'opencode',
            label: 'OpenCode CLI',
            installed: true,
            version: '1.2.4',
            model: 'opencode/big-pickle',
            docsUrl: 'https://opencode.ai/docs/cli/',
            capabilities: {
              planReadOnly: true, structuredSchema: false, streamEvents: true,
              resumeSession: true, forkSession: true, imageAttachments: true,
              mcpInjection: false, modelOverride: true, reasoningEffort: true,
            },
          },
          'claude-code': {
            id: 'claude-code',
            label: 'Claude Code',
            installed: true,
            version: '2.0.1',
            docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/cli-reference',
            capabilities: {
              planReadOnly: true, structuredSchema: true, streamEvents: true,
              resumeSession: true, forkSession: true, imageAttachments: false,
              mcpInjection: false, modelOverride: true, reasoningEffort: false,
            },
          },
        },
      },
    });
    useRepoStore.setState({ config: null });

    await act(async () => {
      root.render(<TopBar />);
    });

    const pill = container.querySelector('[data-agent-state="ready"]') as HTMLButtonElement;
    expect(pill).not.toBeNull();
    expect(pill.getAttribute('data-default-agent')).toBe('opencode');
    expect(pill.getAttribute('data-installed-count')).toBe('3');
    expect(pill.textContent?.trim()).toBe('OpenCode · 3 可用');
    expect(pill.getAttribute('title')).toContain('OpenCode CLI');
    expect(pill.getAttribute('title')).toContain('opencode/big-pickle');

    await act(async () => {
      pill.click();
    });
    const dialog = container.querySelector('[role="dialog"][aria-label="编程助手状态详情"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Codex CLI');
    expect(dialog?.textContent).toContain('OpenCode CLI');
    expect(dialog?.textContent).toContain('Claude Code');
    expect(dialog?.textContent).toContain('Antigravity CLI');
    expect(dialog?.textContent).toContain('Gemini CLI');
  });

  it('REQ-040: TopBar 品牌按钮渲染纯矢量「03 棱镜折枝」双 path 徽标（无旧圆点），跟随主题变量', async () => {
    await act(async () => {
      root.render(<TopBar />);
    });

    const brandBtn = container.querySelector('[data-testid="topbar-brand"]');
    expect(brandBtn).not.toBeNull();
    const mark = brandBtn?.querySelector('[data-testid="brand-mark"]');
    expect(mark).not.toBeNull();
    expect(mark?.getAttribute('viewBox')).toBe('0 0 64 64');
    expect(mark?.querySelectorAll('circle')).toHaveLength(0);
    const paths = Array.from(mark?.querySelectorAll('path') ?? []);
    expect(paths).toHaveLength(2);
    expect(paths[0].getAttribute('d')).toBe(BRAND_LOGO_TRUNK_PATH);
    expect(paths[1].getAttribute('d')).toBe(BRAND_LOGO_BRANCH_PATH);
    expect(paths[0].getAttribute('fill')).toContain('--bl-logo-trunk');
    expect(paths[1].getAttribute('fill')).toContain('--bl-logo-branch');
  });

  it('Phase 1 渲染隔离: 高频 instance:log 推送绝不触发 TopBar 重渲染，仅运行中实例数量变化时更新', async () => {
    useRepoStore.setState({
      instances: {
        'feat-a': {
          id: 'i1',
          ref: 'feat-a',
          sha: 'aaa',
          label: 'feat-a',
          status: 'starting',
          statusMessage: '启动中',
          upstreamPort: 4410,
          proxyPort: 4411,
          previewUrl: 'http://127.0.0.1:4411',
          worktreePath: null,
          startedAt: 1,
          lastUsedAt: 1,
          logs: ['boot'],
        },
      },
      instanceLogsByRef: { 'feat-a': ['boot'] },
    });

    const phases: string[] = [];
    await act(async () => {
      root.render(
        <Profiler
          id="topbar"
          onRender={(_id, phase) => {
            phases.push(phase);
          }}
        >
          <TopBar />
        </Profiler>,
      );
    });
    expect(phases).toEqual(['mount']);
    expect(container.querySelector('.bl-count-badge-accent')?.textContent).toBe('1');

    // 连续写入大量实例日志：TopBar 渲染次数必须保持为 1（零打穿）
    await act(async () => {
      useRepoStore.getState().appendInstanceLog('feat-a', 'vite building...');
      useRepoStore.getState().appendInstanceLogsBatch({
        'feat-a': ['chunk-1', 'chunk-2', 'ready in 120ms'],
      });
    });
    expect(phases).toEqual(['mount']);

    // 实例状态从 starting -> ready（runningCount 仍为 1）也不触发无谓重渲染
    await act(async () => {
      useRepoStore.getState().upsertInstance({
        ...useRepoStore.getState().instances['feat-a'],
        status: 'ready',
      });
    });
    expect(phases).toEqual(['mount']);

    // 实例停止（runningCount 1 -> 0）才正常触发更新并移除角标
    await act(async () => {
      useRepoStore.getState().upsertInstance({
        ...useRepoStore.getState().instances['feat-a'],
        status: 'stopped',
      });
    });
    expect(phases.length).toBeGreaterThan(1);
    expect(container.querySelector('.bl-count-badge-accent')).toBeNull();
  });

  it('Phase 1 LogDrawer: 优先从 instanceLogsByRef 展示实时日志并支持兜底 inst.logs', async () => {
    useUiStore.setState({ logOpen: true });
    useRepoStore.setState({
      instances: {
        'feat-log': {
          id: 'i-log',
          ref: 'feat-log',
          sha: 'aaa',
          label: 'feat-log',
          status: 'ready',
          statusMessage: '就绪',
          upstreamPort: 4410,
          proxyPort: 4411,
          previewUrl: 'http://127.0.0.1:4411',
          worktreePath: null,
          startedAt: 1,
          lastUsedAt: 100,
          logs: ['fallback-boot-line'],
        },
      },
      instanceLogsByRef: {},
    });

    await act(async () => {
      root.render(<LogDrawer />);
    });
    // 未写入 instanceLogsByRef 时兜底展示 inst.logs
    expect(container.textContent).toContain('fallback-boot-line');

    // 写入 instanceLogsByRef 后实时展示增量日志，且不改写 instances
    const instancesRef = useRepoStore.getState().instances;
    await act(async () => {
      useRepoStore.getState().appendInstanceLogsBatch({
        'feat-log': ['live-stream-line-1', 'live-stream-line-2'],
      });
    });
    expect(useRepoStore.getState().instances).toBe(instancesRef);
    expect(container.textContent).toContain('live-stream-line-1');
    expect(container.textContent).toContain('live-stream-line-2');
  });

  it('REQ-045 RepoSwitcher: 默认不勾选保持单参 selectRepo，勾选后透传 { prewarmAllBranches: true } 并在切仓成功后复位未勾选', async () => {
    const selectRepoSpy = vi.spyOn(useRepoStore.getState(), 'selectRepo').mockResolvedValue(undefined);
    useRepoStore.setState({
      config: {
        ...useRepoStore.getState().config!,
        recentRepos: [
          { path: '/tmp/repo-alpha', name: 'repo-alpha', lastOpenedAt: '2026-12-01T00:00:00Z' },
          { path: '/tmp/repo-beta', name: 'repo-beta', lastOpenedAt: '2026-12-01T00:00:00Z' },
        ],
      },
    });

    await act(async () => {
      root.render(<TopBar />);
    });

    const openSwitcher = async () => {
      const switcherBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('demo'),
      ) as HTMLButtonElement;
      await act(async () => {
        switcherBtn.click();
      });
    };

    // 1. 默认未勾选：点击最近仓库严格只传 1 个参数
    await openSwitcher();
    const checkbox1 = container.querySelector(
      '[data-testid="repo-switcher-prewarm-checkbox"]',
    ) as HTMLInputElement;
    expect(checkbox1).not.toBeNull();
    expect(checkbox1.checked).toBe(false);
    expect(container.textContent).toContain('后台预加载该项目所有分支依赖（对比任意分支基本秒开）');

    const alphaBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('repo-alpha'),
    ) as HTMLButtonElement;
    await act(async () => {
      alphaBtn.click();
      await Promise.resolve();
    });
    expect(selectRepoSpy).toHaveBeenCalledTimes(1);
    expect(selectRepoSpy.mock.calls[0]).toEqual(['/tmp/repo-alpha']);

    // 2. 重新打开弹窗并勾选复选框，提交手动路径 → 传 { prewarmAllBranches: true }
    await openSwitcher();
    const checkbox2 = container.querySelector(
      '[data-testid="repo-switcher-prewarm-checkbox"]',
    ) as HTMLInputElement;
    await act(async () => {
      checkbox2.click();
    });
    expect(checkbox2.checked).toBe(true);

    const pathInput = container.querySelector(
      'input[placeholder="/Users/.../my-vite-app"]',
    ) as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(pathInput, '/tmp/repo-gamma');
      pathInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const form = pathInput.closest('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(selectRepoSpy).toHaveBeenCalledTimes(2);
    expect(selectRepoSpy.mock.calls[1]).toEqual(['/tmp/repo-gamma', { prewarmAllBranches: true }]);

    // 3. 再次打开弹窗，复选框已复位为未勾选（避免误勾下一个大仓）
    await openSwitcher();
    const checkbox3 = container.querySelector(
      '[data-testid="repo-switcher-prewarm-checkbox"]',
    ) as HTMLInputElement;
    expect(checkbox3.checked).toBe(false);
  });

  it('REQ-046 反馈入口：宽屏渲染顶栏反馈胶囊，800px 窄屏与 harness-panel 收敛进更多菜单且点击可打开反馈弹窗', async () => {
    const originalInnerWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    try {
      // 1. 宽屏（1440px）：顶栏直接展示「反馈」按钮
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
      window.history.replaceState({}, '', '/?host=browser');
      useUiStore.setState({ feedbackOpen: false, settingsOpen: true });

      await act(async () => {
        root.render(<TopBar />);
      });

      const topbarFeedbackBtn = container.querySelector(
        '[data-testid="topbar-feedback-btn"]',
      ) as HTMLButtonElement;
      expect(topbarFeedbackBtn).not.toBeNull();
      expect(topbarFeedbackBtn.textContent).toContain('反馈');

      await act(async () => {
        topbarFeedbackBtn.click();
      });
      expect(useUiStore.getState().feedbackOpen).toBe(true);
      expect(useUiStore.getState().settingsOpen).toBe(false);

      // 2. 800px 窄屏（DSH 分屏态）：顶栏隐藏裸露反馈按钮，收进 CompactMoreMenu
      useUiStore.setState({ feedbackOpen: false });
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
      await act(async () => {
        window.dispatchEvent(new Event('resize'));
      });

      expect(container.querySelector('[data-testid="topbar-feedback-btn"]')).toBeNull();
      const moreTrigger = container.querySelector(
        '[data-testid="compact-more-trigger"]',
      ) as HTMLButtonElement;
      expect(moreTrigger).not.toBeNull();

      await act(async () => {
        moreTrigger.click();
      });

      const compactFeedbackBtn = container.querySelector(
        '[data-testid="compact-more-feedback-btn"]',
      ) as HTMLButtonElement;
      expect(compactFeedbackBtn).not.toBeNull();
      await act(async () => {
        compactFeedbackBtn.click();
      });
      expect(useUiStore.getState().feedbackOpen).toBe(true);
      expect(container.querySelector('[role="menu"]')).toBeNull();
    } finally {
      if (originalInnerWidth) {
        Object.defineProperty(window, 'innerWidth', originalInnerWidth);
      }
    }
  });

  it('REQ-050 ModeTabs: 切 Tab 零 ResizeObserver 重建、零同步 offsetLeft/offsetWidth 读取（0 Forced Reflow），且胶囊走 translate3d + width（无 left 布局过渡）', async () => {
    let roCreateCount = 0;
    let roDisconnectCount = 0;
    globalThis.ResizeObserver = class {
      constructor() {
        roCreateCount += 1;
      }
      observe() {}
      unobserve() {}
      disconnect() {
        roDisconnectCount += 1;
      }
    } as unknown as typeof ResizeObserver;

    const origOffsetLeft = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetLeft');
    const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    const metricsByLabel: Record<string, { left: number; width: number }> = {
      分支树: { left: 4, width: 92 },
      实时对比: { left: 98, width: 84 },
      红框批注: { left: 184, width: 84 },
      开发历程: { left: 270, width: 84 },
    };
    let layoutReadCount = 0;
    const resolveMetric = (el: HTMLElement) => {
      const text = el.textContent?.trim() ?? '';
      for (const [label, metric] of Object.entries(metricsByLabel)) {
        if (text.startsWith(label)) return metric;
      }
      return { left: 0, width: 0 };
    };

    Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
      configurable: true,
      get() {
        layoutReadCount += 1;
        return resolveMetric(this as HTMLElement).left;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        layoutReadCount += 1;
        return resolveMetric(this as HTMLElement).width;
      },
    });

    const onModeChange = vi.fn();
    try {
      await act(async () => {
        root.render(
          <ModeTabs
            mode="tree"
            visualStyle="glass"
            branchTotal={5}
            annotationCount={0}
            onModeChange={onModeChange}
          />,
        );
      });

      expect(roCreateCount).toBe(1);
      expect(roDisconnectCount).toBe(0);
      expect(layoutReadCount).toBeGreaterThan(0);

      const glider = container.querySelector('.bl-nav-glider') as HTMLDivElement;
      expect(glider).not.toBeNull();
      expect(glider.style.left).toBe('');
      expect(glider.style.transform).toBe('translate3d(4px, 0, 0)');
      expect(glider.style.width).toBe('92px');
      expect(glider.style.opacity).toBe('1');

      // 连续切换全部 4 个模式：0 ResizeObserver 重建、0 disconnect、0 同步布局读写（Forced Reflow = 0）
      layoutReadCount = 0;
      const sequence: Array<{ mode: 'tree' | 'compare' | 'annotate' | 'chronicle'; left: number; width: number }> = [
        { mode: 'compare', left: 98, width: 84 },
        { mode: 'annotate', left: 184, width: 84 },
        { mode: 'chronicle', left: 270, width: 84 },
        { mode: 'tree', left: 4, width: 92 },
      ];
      for (const step of sequence) {
        await act(async () => {
          root.render(
            <ModeTabs
              mode={step.mode}
              visualStyle="glass"
              branchTotal={5}
              annotationCount={0}
              onModeChange={onModeChange}
            />,
          );
        });
        expect(roCreateCount).toBe(1);
        expect(roDisconnectCount).toBe(0);
        expect(layoutReadCount).toBe(0);
        expect(glider.style.left).toBe('');
        expect(glider.style.transform).toBe(`translate3d(${step.left}px, 0, 0)`);
        expect(glider.style.width).toBe(`${step.width}px`);
      }

      // 静态 CSS 契约：.bl-nav-glider 锚定 left: 0，仅过渡 transform/width/opacity，严禁 left 布局过渡与 scaleX
      const cssPath = path.resolve(__dirname, '../../styles/features/shell.css');
      const cssText = fs.readFileSync(cssPath, 'utf8');
      const gliderBlock = cssText.match(/\[data-style="glass"\]\s+\.bl-nav-glider\s*\{[^}]*\}/)?.[0] ?? '';
      expect(gliderBlock).toContain('left: 0;');
      expect(gliderBlock).toContain('transform 0.4s var(--spring)');
      expect(gliderBlock).toContain('width 0.4s var(--spring)');
      expect(gliderBlock).not.toMatch(/left\s+0\.\d+s/);
      expect(gliderBlock).not.toContain('scaleX');
    } finally {
      if (origOffsetLeft) {
        Object.defineProperty(HTMLElement.prototype, 'offsetLeft', origOffsetLeft);
      } else {
        delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetLeft;
      }
      if (origOffsetWidth) {
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetWidth);
      } else {
        delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetWidth;
      }
    }
  });

  it('REQ-054: TopBar AI 指示点在免密 custom（Ollama）与已配 DeepSeek 下点亮，在 none 或缺 Base URL 时熄灭', async () => {
    const baseCfg = useRepoStore.getState().config!;

    // 1. 默认 none -> 不亮点
    await act(async () => {
      root.render(<TopBar />);
    });
    expect(container.querySelector('[data-testid="topbar-ai-dot"]')).toBeNull();

    // 2. 免密 custom（Ollama，hasApiKey: false, requiresApiKey: false, authHeader: 'none'）-> 点亮指示点
    await act(async () => {
      useRepoStore.setState({
        config: {
          ...baseCfg,
          ai: {
            provider: 'custom',
            baseUrl: 'http://127.0.0.1:11434/v1',
            model: 'qwen2.5:7b',
            apiProtocol: 'openai-chat',
            authHeader: 'none',
            requiresApiKey: false,
            hasApiKey: false,
            apiKeyMasked: '',
            autoAnalyzeNewBranches: true,
            autoPreloadAi: true,
          },
        },
      });
    });
    expect(container.querySelector('[data-testid="topbar-ai-dot"]')).not.toBeNull();

    // 3. 免密 custom 但未填 baseUrl -> 熄灭
    await act(async () => {
      useRepoStore.setState({
        config: {
          ...baseCfg,
          ai: {
            provider: 'custom',
            baseUrl: '',
            model: 'qwen2.5:7b',
            apiProtocol: 'openai-chat',
            authHeader: 'none',
            requiresApiKey: false,
            hasApiKey: false,
            apiKeyMasked: '',
            autoAnalyzeNewBranches: true,
            autoPreloadAi: true,
          },
        },
      });
    });
    expect(container.querySelector('[data-testid="topbar-ai-dot"]')).toBeNull();

    // 4. 独立 DeepSeek 有 Key -> 点亮
    await act(async () => {
      useRepoStore.setState({
        config: {
          ...baseCfg,
          ai: {
            provider: 'deepseek',
            baseUrl: 'https://api.deepseek.com/v1',
            model: 'deepseek-flash',
            hasApiKey: true,
            apiKeyMasked: 'sk-****9999',
            requiresApiKey: true,
            autoAnalyzeNewBranches: true,
            autoPreloadAi: true,
          },
        },
      });
    });
    expect(container.querySelector('[data-testid="topbar-ai-dot"]')).not.toBeNull();
  });

  it('REQ-055 & REQ-056: DSH 嵌入态区分左右分屏（62px 顶栏 + 14px/8px 顶部呼吸感，无 56px 旧顶距）与全屏覆盖（保留 48px 避让）并同步收紧开发历程与执行轨迹工具栏', async () => {
    // 1. 验证 harness-page 在 split 与 fullscreen 两种 data-dsh-layout 下均严守 REQ-013（不折叠紧凑模式）
    try {
      window.history.replaceState({}, '', '/branch-lens/?host=harness-page');
      for (const layout of ['split', 'fullscreen'] as const) {
        document.documentElement.dataset.dshLayout = layout;
        await act(async () => {
          root.render(<TopBar />);
        });
        const header = container.querySelector('header');
        expect(header?.getAttribute('data-host')).toBe('harness-page');
        expect(header?.getAttribute('data-compact')).toBeNull();
        expect(container.querySelector('[data-testid="topbar-brand"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="appearance-trigger"]')).not.toBeNull();
        expect(container.textContent).toContain('日志');
      }
    } finally {
      document.documentElement.removeAttribute('data-dsh-layout');
      window.history.replaceState({}, '', '/');
    }

    // 2. shell.css 契约（REQ-056 微调）：非全屏 harness-page 顶栏为 62px + 14px/8px 内边距，彻底去除旧 56px 顶距 / 108px 最小高度
    const shellCss = fs.readFileSync(
      path.resolve(__dirname, '../../styles/features/shell.css'),
      'utf8',
    );
    expect(shellCss).not.toContain('padding-top: 56px');
    expect(shellCss).not.toContain('min-height: 108px');

    const splitTopbarBlock =
      shellCss.match(
        /\[data-host="harness-page"\]:not\(\[data-dsh-layout="fullscreen"\]\)\s+\.bl-topbar[\s\S]*?\{[^}]*\}/,
      )?.[0] ?? '';
    expect(splitTopbarBlock).toContain('height: 62px;');
    expect(splitTopbarBlock).toContain('min-height: 62px;');
    expect(splitTopbarBlock).toContain('padding-top: 14px;');
    expect(splitTopbarBlock).toContain('padding-bottom: 8px;');

    const splitMidTopbarBlock =
      shellCss.match(
        /@media\s*\(max-width:\s*980px\)\s+and\s+\(min-width:\s*721px\)\s*\{\s*\[data-host="harness-page"\]:not\(\[data-dsh-layout="fullscreen"\]\)\s+\.bl-topbar[\s\S]*?\{[^}]*\}/,
      )?.[0] ?? '';
    expect(splitMidTopbarBlock).toContain('height: 62px;');
    expect(splitMidTopbarBlock).toContain('min-height: 62px;');
    expect(splitMidTopbarBlock).toContain('padding: 14px 12px 8px;');

    const splitNarrowTopbarBlock =
      shellCss.match(
        /@media\s*\(max-width:\s*720px\)\s*\{\s*\[data-host="harness-page"\]:not\(\[data-dsh-layout="fullscreen"\]\)\s+\.bl-topbar[\s\S]*?\{[^}]*\}/,
      )?.[0] ?? '';
    expect(splitNarrowTopbarBlock).toContain('height: auto;');
    expect(splitNarrowTopbarBlock).toContain('min-height: 60px;');
    expect(splitNarrowTopbarBlock).toContain('padding: 14px 12px 8px;');

    // 内部品牌、导航胶囊、按钮均同步微调垂直比例
    expect(shellCss).toMatch(
      /\[data-host="harness-page"\]:not\(\[data-dsh-layout="fullscreen"\]\)\s+\.bl-topbar\s+\.bl-brand-title[\s\S]*?font-size:\s*17px;/,
    );
    expect(shellCss).toMatch(
      /\[data-style="glass"\]\[data-host="harness-page"\]:not\(\[data-dsh-layout="fullscreen"\]\)\s+\.bl-topbar\s+\.bl-nav-tabs[\s\S]*?padding:\s*3px;/,
    );
    expect(shellCss).toMatch(
      /\[data-style="glass"\]\[data-host="harness-page"\]:not\(\[data-dsh-layout="fullscreen"\]\)\s+\.bl-topbar\s+\.bl-nav-tabs\s+\.sheet-tab[\s\S]*?padding:\s*4px\s+12px;[\s\S]*?font-size:\s*13px;/,
    );
    expect(shellCss).toMatch(
      /\[data-host="harness-page"\]:not\(\[data-dsh-layout="fullscreen"\]\)\s+\.bl-topbar\s+\.bl-pill-action[\s\S]*?height:\s*30px;/,
    );

    // 全屏覆盖态仅在 [data-dsh-layout="fullscreen"] 保留顶部避让（宽屏 & <=980px）
    const fullscreenTopbarBlock =
      shellCss.match(
        /\[data-host="harness-page"\]\[data-dsh-layout="fullscreen"\]\s+\.bl-topbar[\s\S]*?\{[^}]*\}/,
      )?.[0] ?? '';
    expect(fullscreenTopbarBlock).toContain('height: auto;');
    expect(fullscreenTopbarBlock).toContain('min-height: 92px;');
    expect(fullscreenTopbarBlock).toContain('padding-top: 48px;');
    expect(fullscreenTopbarBlock).toContain('padding-bottom: 6px;');

    const fullscreenNarrowBlock =
      shellCss.match(
        /@media\s*\(max-width:\s*980px\)\s*\{\s*\[data-host="harness-page"\]\[data-dsh-layout="fullscreen"\][\s\S]*?\}\s*\}/,
      )?.[0] ?? '';
    expect(fullscreenNarrowBlock).toContain('min-height: 88px;');
    expect(fullscreenNarrowBlock).toContain('padding: 48px 12px 6px;');

    // 3. chronicle.css 与 trace.css 的 harness-page 紧凑收紧规则存在
    const chronicleCss = fs.readFileSync(
      path.resolve(__dirname, '../../styles/features/chronicle.css'),
      'utf8',
    );
    const chHeaderBlock =
      chronicleCss.match(/\[data-host="harness-page"\]\s+\.bl-ch-header\s*\{[^}]*\}/)?.[0] ?? '';
    expect(chHeaderBlock).toContain('padding: 6px 16px;');
    expect(chHeaderBlock).toContain('gap: 4px;');
    const chRow1Block =
      chronicleCss.match(/\[data-host="harness-page"\]\s+\.bl-ch-header-row1\s*\{[^}]*\}/)?.[0] ??
      '';
    expect(chRow1Block).toContain('min-height: 24px;');

    const traceCss = fs.readFileSync(
      path.resolve(__dirname, '../../styles/features/trace.css'),
      'utf8',
    );
    const trTopBlock =
      traceCss.match(/\[data-host="harness-page"\]\s+\.bl-tr-top\s*\{[^}]*\}/)?.[0] ?? '';
    expect(trTopBlock).toContain('padding: 6px 14px;');
    expect(trTopBlock).toContain('gap: 6px;');
  });
});
