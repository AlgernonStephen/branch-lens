// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { useRepoStore, useUiStore } from '../../stores';
import type { AppConfigResponse, BranchNode, DoctorResponse, RepoTreeResponse } from '../../types';
import { AiAnnotator } from '../annotate/AiAnnotator';
import { ResponsiveMatrixStage } from '../compare/ResponsiveMatrixStage';
import { BranchTree } from '../tree/BranchTree';
import { WelcomeDoctorView } from './WelcomeDoctorView';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeDoctorReport(overrides: Partial<DoctorResponse> = {}): DoctorResponse {
  return {
    platform: 'darwin',
    version: '0.2.0',
    cwd: '/Users/dev/demo-app',
    cwdIsGitRepo: true,
    cwdRepoPath: '/Users/dev/demo-app',
    activeRepoPath: null,
    checks: [
      { id: 'node', status: 'ok', detail: 'Node.js 22.14.0' },
      { id: 'git', status: 'ok', detail: 'git version 2.47.0' },
      {
        id: 'packageManager',
        status: 'missing',
        detail: '无法运行 pnpm，请安装后重试分支预览。',
        fixCommand: 'npm i -g pnpm',
        docsUrl: 'https://pnpm.io/installation',
      },
      {
        id: 'chrome',
        status: 'warn',
        detail: '未找到 Chrome 或 Chromium。代码差异、AI 总结、开发历程和双预览仍可使用。',
        fixCommand: 'brew install --cask google-chrome',
        docsUrl: 'https://www.google.com/chrome/',
      },
      {
        id: 'codex',
        status: 'warn',
        detail: '未找到 Codex CLI。安装后可使用 Codex 任务及 Codex 分析。',
        fixCommand: 'npm i -g @openai/codex',
        docsUrl: 'javascript:alert(1)',
      },
      {
        id: 'ai',
        status: 'warn',
        detail: '未配置可用的 AI。可使用静态图谱，或在设置中配置 API Key 或可用的 Codex。',
      },
      {
        id: 'repo',
        status: 'ok',
        detail: '启动目录位于 Git 仓库 /Users/dev/demo-app',
      },
    ],
    ...overrides,
  };
}

function makeConfig(overrides: Partial<AppConfigResponse> = {}): AppConfigResponse {
  return {
    activeRepoPath: null,
    recentRepos: [
      { path: '/repo/1', name: 'repo-one', lastOpenedAt: '2026-11-28T01:00:00Z' },
      { path: '/repo/2', name: 'repo-two', lastOpenedAt: '2026-11-28T00:50:00Z' },
      { path: '/repo/3', name: 'repo-three', lastOpenedAt: '2026-11-28T00:40:00Z' },
      { path: '/repo/4', name: 'repo-four', lastOpenedAt: '2026-11-28T00:30:00Z' },
      { path: '/repo/5', name: 'repo-five', lastOpenedAt: '2026-11-28T00:20:00Z' },
      { path: '/repo/6', name: 'repo-six-hidden', lastOpenedAt: '2026-11-28T00:10:00Z' },
    ],
    repoConfig: {},
    ai: {
      provider: 'none',
      baseUrl: '',
      model: '',
      hasApiKey: false,
      apiKeyMasked: '',
      autoAnalyzeNewBranches: false,
    },
    chromePath: null,
    version: '0.2.0',
    dataHome: '/tmp/bl-home',
    port: 4950,
    host: 'browser',
    ...overrides,
  };
}

function makeBranch(ref: string, isBase = false): BranchNode {
  return {
    ref,
    label: ref,
    sha: `${ref}-sha`,
    shortSha: ref.slice(0, 7),
    subject: 'commit',
    author: 'dev',
    date: '2026-11-28T00:00:00Z',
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

describe('REQ-009 WelcomeDoctorView、DoctorChecklist 与缺 Chrome 非阻塞降级提示', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({
      settingsOpen: false,
      settingsTab: 'ai',
      initRepoInput: '',
      globalError: null,
    });
    useRepoStore.setState({
      config: makeConfig(),
      repo: null,
      booting: false,
      instances: {},
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('完整渲染 7 项环境检查、降级概况、一键复制命令、设置快捷入口、安全 https 外链与重新检测', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const doctorSpy = vi
      .spyOn(api, 'getDoctor')
      .mockResolvedValueOnce(makeDoctorReport())
      .mockResolvedValueOnce(
        makeDoctorReport({
          checks: makeDoctorReport().checks.map((c) =>
            c.id === 'chrome'
              ? { id: 'chrome', status: 'ok', detail: '已找到浏览器，路径为 /Applications/Chrome' }
              : c,
          ),
        }),
      );

    await act(async () => {
      root.render(<WelcomeDoctorView />);
      await Promise.resolve();
    });

    // 1. 全部 7 项检查均渲染
    const ids = ['node', 'git', 'packageManager', 'chrome', 'codex', 'ai', 'repo'] as const;
    for (const id of ids) {
      expect(container.querySelector(`[data-doctor-check="${id}"]`), `检查项 ${id} 应渲染`).not.toBeNull();
    }
    expect(
      container.querySelector('[data-doctor-check="packageManager"]')?.getAttribute('data-doctor-status'),
    ).toBe('missing');
    expect(
      container.querySelector('[data-doctor-check="chrome"]')?.getAttribute('data-doctor-status'),
    ).toBe('warn');
    expect(
      container.querySelector('[data-doctor-check="node"]')?.getAttribute('data-doctor-status'),
    ).toBe('ok');

    // 2. 缺失 Chrome / Codex / AI 时明确告知可直接体验哪些功能
    const guideText = container.querySelector('[data-testid="welcome-degraded-guide"]')?.textContent ?? '';
    expect(guideText).toContain('Chrome');
    expect(guideText).toContain('分支图谱');
    expect(guideText).toContain('实时双预览');

    // 3. 复制命令按钮使用 copyTextToClipboard 并展示「已复制」反馈
    const copyChromeBtn = container.querySelector('[data-copy-command="chrome"]') as HTMLButtonElement;
    expect(copyChromeBtn).not.toBeNull();
    await act(async () => {
      copyChromeBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledWith('brew install --cask google-chrome');
    expect(copyChromeBtn.textContent).toContain('已复制');

    // 4. 安全 https 外链保留 noopener noreferrer，恶意 javascript: 外链被过滤不渲染
    const chromeDocs = container.querySelector('[data-doctor-docs="chrome"]') as HTMLAnchorElement;
    expect(chromeDocs).not.toBeNull();
    expect(chromeDocs.getAttribute('href')).toBe('https://www.google.com/chrome/');
    expect(chromeDocs.getAttribute('target')).toBe('_blank');
    expect(chromeDocs.getAttribute('rel')).toBe('noopener noreferrer');
    expect(container.querySelector('[data-doctor-docs="codex"]')).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();

    // 5. 设置快捷入口（codex → agent、ai → ai、chrome → env）
    for (const [selector, expectedTab] of [
      ['[data-doctor-check="codex"] [data-doctor-settings="agent"]', 'agent'],
      ['[data-doctor-check="ai"] [data-doctor-settings="ai"]', 'ai'],
      ['[data-doctor-check="chrome"] [data-doctor-settings="env"]', 'env'],
    ] as const) {
      const btn = container.querySelector(selector) as HTMLButtonElement;
      expect(btn, `快捷入口 ${selector} 应存在`).not.toBeNull();
      await act(async () => {
        btn.click();
      });
      expect(useUiStore.getState().settingsOpen).toBe(true);
      expect(useUiStore.getState().settingsTab).toBe(expectedTab);
    }

    // 6. 点击「重新检测」刷新状态
    const refreshBtn = container.querySelector('[data-testid="doctor-refresh-btn"]') as HTMLButtonElement;
    await act(async () => {
      refreshBtn.click();
      await Promise.resolve();
    });
    expect(doctorSpy).toHaveBeenCalledTimes(2);
    expect(
      container.querySelector('[data-doctor-check="chrome"]')?.getAttribute('data-doctor-status'),
    ).toBe('ok');
  });

  it('高亮展示当前目录仓库一键打开按钮、支持手动路径表单与最多 5 项最近打开列表', async () => {
    vi.spyOn(api, 'getDoctor').mockResolvedValue(makeDoctorReport());
    const selectRepoSpy = vi.spyOn(useRepoStore.getState(), 'selectRepo').mockResolvedValue(undefined);

    await act(async () => {
      root.render(<WelcomeDoctorView />);
      await Promise.resolve();
    });

    // 1. 当前目录高亮卡与一键打开
    const cwdCard = container.querySelector('[data-testid="welcome-cwd-repo-card"]');
    expect(cwdCard).not.toBeNull();
    expect(cwdCard?.textContent).toContain('/Users/dev/demo-app');

    const cwdBtn = container.querySelector('[data-testid="open-cwd-repo-btn"]') as HTMLButtonElement;
    await act(async () => {
      cwdBtn.click();
      await Promise.resolve();
    });
    expect(selectRepoSpy).toHaveBeenCalledWith('/Users/dev/demo-app');

    // 2. 最近打开最多显示 5 项（第 6 项不渲染）
    expect(container.textContent).toContain('repo-five');
    expect(container.textContent).not.toContain('repo-six-hidden');

    // 3. 手动输入绝对路径提交
    const pathInput = container.querySelector('#bl-welcome-repo-input') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(pathInput, '/Users/dev/manual-repo');
      pathInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const form = pathInput.closest('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(selectRepoSpy).toHaveBeenCalledWith('/Users/dev/manual-repo');
  });

  it('config.chromePath === null 时在 AiAnnotator、ResponsiveMatrixStage 与 BranchTree 均显示非阻塞降级提示并可跳转本机环境设置', async () => {
    const branches = [makeBranch('main', true), makeBranch('feat/ui')];
    const mockRepo: RepoTreeResponse = {
      repoPath: '/tmp/demo',
      repoHash: 'abc123',
      repoName: 'demo',
      baseBranch: 'main',
      currentBranch: 'main',
      framework: 'vite',
      packageManager: 'npm',
      detectedDevCommand: 'npm run dev',
      branches,
      instances: {},
    };
    useRepoStore.setState({ config: makeConfig({ chromePath: null }), repo: mockRepo });

    // A. AiAnnotator
    await act(async () => {
      root.render(
        <AiAnnotator
          branches={branches}
          baseRef="main"
          targetRef="feat/ui"
          route="/"
          onRouteChange={vi.fn()}
          compareTargets={[]}
          result={null}
          loading={false}
          progressText=""
          error={null}
          onBaseChange={vi.fn()}
          onTargetChange={vi.fn()}
          onRunAnnotate={vi.fn()}
          onOpenSettings={vi.fn()}
          onOpenFileDiff={vi.fn()}
          onBackToLiveCompare={vi.fn()}
          onBackToTree={vi.fn()}
        />,
      );
    });
    const annHint = container.querySelector('[data-chrome-hint-context="annotate"]');
    expect(annHint).not.toBeNull();
    expect(annHint?.textContent).toContain('前往本机环境查看安装指引');

    await act(async () => {
      (annHint!.querySelector('[data-testid="chrome-missing-open-env"]') as HTMLButtonElement).click();
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('env');

    // B. ResponsiveMatrixStage
    useUiStore.setState({ settingsOpen: false, settingsTab: 'ai' });
    await act(async () => {
      root.render(
        <ResponsiveMatrixStage
          branches={branches}
          baseRef="main"
          targetRef="feat/ui"
          route="/"
          compareTargets={[]}
          onJumpToViewport={vi.fn()}
        />,
      );
    });
    const matrixHint = container.querySelector('[data-chrome-hint-context="matrix"]');
    expect(matrixHint).not.toBeNull();
    await act(async () => {
      (matrixHint!.querySelector('[data-testid="chrome-missing-open-env"]') as HTMLButtonElement).click();
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('env');

    // C. BranchTree
    useUiStore.setState({ settingsOpen: false, settingsTab: 'ai' });
    await act(async () => {
      root.render(
        <BranchTree
          repoName="demo"
          visualStyle="glass"
          branches={branches}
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
    const treeHint = container.querySelector('[data-chrome-hint-context="tree"]');
    expect(treeHint).not.toBeNull();
    await act(async () => {
      (treeHint!.querySelector('[data-testid="chrome-missing-open-env"]') as HTMLButtonElement).click();
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('env');

    // D. 当 chromePath 存在时不显示降级提示
    await act(async () => {
      useRepoStore.setState({
        config: makeConfig({ chromePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }),
      });
    });
    expect(container.querySelector('[data-testid="chrome-missing-hint"]')).toBeNull();
  });

  it('REQ-011: 桌面桥接就绪时 WelcomeDoctorView 展示原生「选择文件夹…」并调用 pickFolder()，浏览器模式隐藏', async () => {
    vi.spyOn(api, 'getDoctor').mockResolvedValue(makeDoctorReport());
    const selectRepoSpy = vi.spyOn(useRepoStore.getState(), 'selectRepo').mockResolvedValue(undefined);
    const pickFolder = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('/Users/dev/picked-repo');

    try {
      // 1. 浏览器模式不显示原生选目录按钮
      window.history.replaceState({}, '', '/?host=browser');
      delete window.branchLensDesktop;
      await act(async () => {
        root.render(<WelcomeDoctorView />);
        await Promise.resolve();
      });
      expect(container.querySelector('[data-testid="welcome-pick-folder-btn"]')).toBeNull();

      // 2. 注入桌面桥接并切换为 desktop 宿主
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
      window.history.replaceState({}, '', '/?host=desktop');
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await act(async () => {
        root.render(<WelcomeDoctorView />);
        await Promise.resolve();
      });

      const pickBtn = container.querySelector(
        '[data-testid="welcome-pick-folder-btn"]',
      ) as HTMLButtonElement;
      expect(pickBtn).not.toBeNull();

      // 取消选择（null）不调用 selectRepo
      await act(async () => {
        pickBtn.click();
        await Promise.resolve();
      });
      expect(pickFolder).toHaveBeenCalledTimes(1);
      expect(selectRepoSpy).not.toHaveBeenCalled();

      // 确认选择后打开仓库
      await act(async () => {
        pickBtn.click();
        await Promise.resolve();
      });
      expect(pickFolder).toHaveBeenCalledTimes(2);
      expect(selectRepoSpy).toHaveBeenCalledWith('/Users/dev/picked-repo');
    } finally {
      delete window.branchLensDesktop;
      window.history.replaceState({}, '', '/');
    }
  });
});
