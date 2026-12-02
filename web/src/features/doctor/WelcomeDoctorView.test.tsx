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
import { DoctorChecklist } from './DoctorChecklist';
import { ONBOARDING_COMPLETED_STORAGE_KEY } from './onboardingStorage';
import { WelcomeDoctorView } from './WelcomeDoctorView';
import { BRAND_LOGO_BRANCH_PATH, BRAND_LOGO_TRUNK_PATH } from '../../ui/BrandMark';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeDoctorReport(overrides: Partial<DoctorResponse> = {}): DoctorResponse {
  return {
    platform: 'darwin',
    version: '0.3.0',
    cwd: '/Users/dev/demo-app',
    cwdIsGitRepo: true,
    cwdRepoPath: '/Users/dev/demo-app',
    cwdHasGitCommits: true,
    activeRepoPath: null,
    checks: [
      { id: 'node', status: 'ok', detail: 'Node.js 22.14.0' },
      { id: 'git', status: 'ok', detail: 'git version 2.47.0' },
      { id: 'packageManager', status: 'ok', detail: 'pnpm 9.12.0' },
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
    sessionSources: createDefaultSessionSources(),
    sessionSourceStatuses: createDefaultSessionSourceStatuses(),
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
      autoPreloadAi: false,
    },
    chromePath: null,
    version: '0.3.0',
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

describe('REQ-009 / REQ-011 / REQ-038 4 步引导向导、0-Commit 空仓库引导、DoctorChecklist 与降级提示', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.removeItem(ONBOARDING_COMPLETED_STORAGE_KEY);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({
      settingsOpen: false,
      settingsTab: 'ai',
      onboardingOpen: false,
      onboardingRunSeq: 0,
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
    window.localStorage.removeItem(ONBOARDING_COMPLETED_STORAGE_KEY);
  });

  it('REQ-038 Step 1: 首次进入渲染 4 步卡片向导，仅突出必需 3 项 + Chrome 可选轻提示 + 复制命令 + 重新检测', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const missingPmReport = makeDoctorReport({
      checks: makeDoctorReport().checks.map((c) =>
        c.id === 'packageManager'
          ? {
              id: 'packageManager',
              status: 'missing',
              detail: '无法运行 pnpm，请安装后重试分支预览。',
              fixCommand: 'npm i -g pnpm',
              docsUrl: 'https://pnpm.io/installation',
            }
          : c,
      ),
    });

    const allOkReport = makeDoctorReport({
      checks: makeDoctorReport().checks.map((c) =>
        c.id === 'chrome'
          ? { id: 'chrome', status: 'ok', detail: '已找到浏览器，路径为 /Applications/Chrome' }
          : c,
      ),
    });

    const doctorSpy = vi
      .spyOn(api, 'getDoctor')
      .mockResolvedValueOnce(missingPmReport)
      .mockResolvedValueOnce(allOkReport);

    await act(async () => {
      root.render(<WelcomeDoctorView />);
      await Promise.resolve();
    });

    // 1. 顶部 4 步进度条与「跳过引导」，并展示官方「03 棱镜折枝」品牌徽标
    for (const s of ['1', '2', '3', '4']) {
      expect(container.querySelector(`[data-wizard-step="${s}"]`)).not.toBeNull();
    }
    expect(container.querySelector('[data-testid="onboarding-skip-all-btn"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="onboarding-step-1"]')).not.toBeNull();
    const wizardMark = container.querySelector('[data-testid="brand-mark"]');
    expect(wizardMark).not.toBeNull();
    expect(wizardMark?.querySelectorAll('circle')).toHaveLength(0);
    expect(Array.from(wizardMark?.querySelectorAll('path') ?? []).map((p) => p.getAttribute('d'))).toEqual([
      BRAND_LOGO_TRUNK_PATH,
      BRAND_LOGO_BRANCH_PATH,
    ]);

    // 2. Step 1 仅突出展示必需 3 项（node / git / packageManager），不铺开 7 项清单
    const coreRows = container.querySelectorAll('[data-onboarding-core-check]');
    expect(coreRows).toHaveLength(3);
    expect(
      container.querySelector('[data-onboarding-core-check="packageManager"]')?.getAttribute('data-doctor-status'),
    ).toBe('missing');

    // 复制缺失必需项命令并校验安全 https 文档链接
    const copyPmBtn = container.querySelector('[data-copy-command="packageManager"]') as HTMLButtonElement;
    expect(copyPmBtn).not.toBeNull();
    await act(async () => {
      copyPmBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledWith('npm i -g pnpm');
    expect(copyPmBtn.textContent).toContain('已复制');

    const pmDocs = container.querySelector('[data-doctor-docs="packageManager"]') as HTMLAnchorElement;
    expect(pmDocs.getAttribute('href')).toBe('https://pnpm.io/installation');
    expect(pmDocs.getAttribute('rel')).toBe('noopener noreferrer');

    // 3. Chrome 温和可选轻提示（支持折叠/展开与复制命令）
    const chromeHint = container.querySelector('[data-testid="onboarding-chrome-hint"]')!;
    expect(chromeHint.textContent).toContain('未检测到 Chrome');
    expect(container.querySelector('[data-testid="onboarding-chrome-details"]')).toBeNull();

    const chromeToggle = container.querySelector('[data-testid="onboarding-chrome-toggle"]') as HTMLButtonElement;
    await act(async () => {
      chromeToggle.click();
    });
    expect(container.querySelector('[data-testid="onboarding-chrome-details"]')).not.toBeNull();

    const copyChromeBtn = container.querySelector('[data-copy-command="chrome"]') as HTMLButtonElement;
    await act(async () => {
      copyChromeBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledWith('brew install --cask google-chrome');

    // 4. 点击「重新检测」刷新为全部就绪，Chrome 变为一行轻提示，主按钮高亮「下一步：选择项目」
    const refreshBtn = container.querySelector('[data-testid="doctor-refresh-btn"]') as HTMLButtonElement;
    await act(async () => {
      refreshBtn.click();
      await Promise.resolve();
    });
    expect(doctorSpy).toHaveBeenCalledTimes(2);
    expect(
      container.querySelector('[data-onboarding-core-check="packageManager"]')?.getAttribute('data-doctor-status'),
    ).toBe('ok');
    expect(container.querySelector('[data-testid="onboarding-chrome-hint"]')?.textContent).toContain(
      'Chrome 截图与批注已就绪',
    );
    expect(container.querySelector('[data-testid="onboarding-next-btn"]')?.textContent).toContain(
      '下一步：选择项目',
    );
  });

  it('REQ-038 Step 2: 已有提交的当前目录仓库一键选用后锁定向导并平滑进入 Step 3，且支持回看已访问步骤', async () => {
    vi.spyOn(api, 'getDoctor').mockResolvedValue(makeDoctorReport({ cwdHasGitCommits: true }));
    const selectRepoSpy = vi.spyOn(useRepoStore.getState(), 'selectRepo').mockResolvedValue(undefined);

    await act(async () => {
      root.render(<WelcomeDoctorView />);
      await Promise.resolve();
    });

    // 进入 Step 2
    const nextBtn = container.querySelector('[data-testid="onboarding-next-btn"]') as HTMLButtonElement;
    await act(async () => {
      nextBtn.click();
    });
    expect(container.querySelector('[data-testid="onboarding-step-2"]')).not.toBeNull();

    // 高亮展示当前目录仓库卡，不展示空仓库提示卡
    const cwdCard = container.querySelector('[data-testid="welcome-cwd-repo-card"]');
    expect(cwdCard).not.toBeNull();
    expect(cwdCard?.textContent).toContain('/Users/dev/demo-app');
    expect(container.querySelector('[data-testid="welcome-empty-repo-card"]')).toBeNull();

    // 点击「选用当前目录并继续」
    const cwdBtn = container.querySelector('[data-testid="open-cwd-repo-btn"]') as HTMLButtonElement;
    await act(async () => {
      cwdBtn.click();
      await Promise.resolve();
    });

    expect(selectRepoSpy).toHaveBeenCalledWith('/Users/dev/demo-app');
    expect(useUiStore.getState().onboardingOpen).toBe(true);
    // 平滑进入 Step 3（而不是关闭向导）
    expect(container.querySelector('[data-testid="onboarding-step-3"]')).not.toBeNull();

    // 点击顶部进度条回看 Step 1
    const step1Nav = container.querySelector('[data-wizard-step="1"]') as HTMLButtonElement;
    await act(async () => {
      step1Nav.click();
    });
    expect(container.querySelector('[data-testid="onboarding-step-1"]')).not.toBeNull();
  });

  it('REQ-038 Step 2: 0-Commit 空仓库展示温柔引导卡、隐藏会报错的打开按钮、支持复制 init 命令并重新检测切换为可打开态', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const emptyRepoReport = makeDoctorReport({
      cwdIsGitRepo: true,
      cwdRepoPath: '/Users/dev/fresh-empty-repo',
      cwdHasGitCommits: false,
      checks: makeDoctorReport().checks.map((c) =>
        c.id === 'repo'
          ? {
              id: 'repo',
              status: 'warn',
              fixCommand: 'git add . && git commit -m "init"',
              detail: '启动目录 /Users/dev/fresh-empty-repo 刚初始化 Git，还没有第一条提交。',
            }
          : c,
      ),
    });

    const readyRepoReport = makeDoctorReport({
      cwdIsGitRepo: true,
      cwdRepoPath: '/Users/dev/fresh-empty-repo',
      cwdHasGitCommits: true,
    });

    const doctorSpy = vi
      .spyOn(api, 'getDoctor')
      .mockResolvedValueOnce(emptyRepoReport)
      .mockResolvedValueOnce(readyRepoReport);

    await act(async () => {
      root.render(<WelcomeDoctorView />);
      await Promise.resolve();
    });

    await act(async () => {
      (container.querySelector('[data-testid="onboarding-next-btn"]') as HTMLButtonElement).click();
    });

    // 绝不渲染点击会报红错的「打开当前目录仓库」按钮
    expect(container.querySelector('[data-testid="open-cwd-repo-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="welcome-cwd-repo-card"]')).toBeNull();

    // 渲染温柔空仓库引导卡
    const emptyCard = container.querySelector('[data-testid="welcome-empty-repo-card"]')!;
    expect(emptyCard).not.toBeNull();
    expect(emptyCard.textContent).toContain('还没有第一条提交记录');
    expect(emptyCard.textContent).toContain('git add . && git commit -m "init"');

    // 复制初始化提交命令
    const copyCmdBtn = container.querySelector(
      '[data-testid="copy-init-commit-cmd-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      copyCmdBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledWith('git add . && git commit -m "init"');
    expect(copyCmdBtn.textContent).toContain('已复制');

    // 点击「我提交好了，重新检测」→ 检测到 cwdHasGitCommits === true 自动变为可打开态
    const recheckBtn = container.querySelector(
      '[data-testid="recheck-empty-repo-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      recheckBtn.click();
      await Promise.resolve();
    });

    expect(doctorSpy).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[data-testid="welcome-empty-repo-card"]')).toBeNull();
    expect(container.querySelector('[data-testid="welcome-cwd-repo-card"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="open-cwd-repo-btn"]')).not.toBeNull();
  });

  it('REQ-038 + REQ-011 Step 2: 兼容桌面原生 pickFolder、手动路径（含 0-commit 报错柔和提示）、最近打开最多 5 项与跳过', async () => {
    vi.spyOn(api, 'getDoctor').mockResolvedValue(makeDoctorReport({ cwdIsGitRepo: false, cwdRepoPath: null }));
    const selectRepoSpy = vi
      .spyOn(useRepoStore.getState(), 'selectRepo')
      .mockRejectedValueOnce(
        new Error('该 Git 仓库刚初始化、尚无首次提交，请先执行 git add . && git commit -m "init"'),
      )
      .mockResolvedValueOnce(undefined);

    const pickFolder = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('/Users/dev/picked-repo');

    try {
      // 1. 浏览器模式隐藏桌面文件夹选择器
      window.history.replaceState({}, '', '/?host=browser');
      delete window.branchLensDesktop;

      await act(async () => {
        root.render(<WelcomeDoctorView />);
        await Promise.resolve();
      });
      await act(async () => {
        (container.querySelector('[data-testid="onboarding-next-btn"]') as HTMLButtonElement).click();
      });

      expect(container.querySelector('[data-testid="welcome-pick-folder-btn"]')).toBeNull();

      // 最近打开最多显示 5 项（第 6 项不渲染）
      expect(container.textContent).toContain('repo-five');
      expect(container.textContent).not.toContain('repo-six-hidden');

      // 手动输入 0-commit 仓库报错给出柔和提示及可复制 init 命令
      const pathInput = container.querySelector('#bl-welcome-repo-input') as HTMLInputElement;
      await act(async () => {
        setInputValue(pathInput, '/Users/dev/empty-manual');
      });
      const form = pathInput.closest('form')!;
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      const manualHint = container.querySelector('[data-testid="manual-empty-repo-hint"]');
      expect(manualHint).not.toBeNull();
      expect(manualHint?.textContent).toContain('git add . && git commit -m "init"');

      // 跳过 Step 2 可直接进入 Step 3
      await act(async () => {
        (container.querySelector('[data-testid="onboarding-step2-skip-btn"]') as HTMLButtonElement).click();
      });
      expect(container.querySelector('[data-testid="onboarding-step-3"]')).not.toBeNull();

      // 2. 注入桌面桥接并切换 desktop 宿主，验证原生 pickFolder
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
      await act(async () => {
        (container.querySelector('[data-testid="onboarding-next-btn"]') as HTMLButtonElement).click();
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
      expect(selectRepoSpy).toHaveBeenCalledTimes(1);

      // 确认选择后选中仓库并平滑进入 Step 3
      await act(async () => {
        pickBtn.click();
        await Promise.resolve();
      });
      expect(pickFolder).toHaveBeenCalledTimes(2);
      expect(selectRepoSpy).toHaveBeenLastCalledWith('/Users/dev/picked-repo');
      expect(container.querySelector('[data-testid="onboarding-step-3"]')).not.toBeNull();
    } finally {
      delete window.branchLensDesktop;
      window.history.replaceState({}, '', '/');
    }
  });

  it('REQ-038 Step 3: 醒目标示可选、LiquidSelect 切换预设（0 个原生 select）、测试连通性成功/失败与保存配置', async () => {
    vi.spyOn(api, 'getDoctor').mockResolvedValue(makeDoctorReport());
    const testAiSpy = vi
      .spyOn(api, 'testAi')
      .mockResolvedValueOnce({
        ok: true,
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        latencyMs: 112,
      })
      .mockRejectedValueOnce(new Error('API Key 无效或额度不足'));
    const saveSettingsSpy = vi
      .spyOn(useRepoStore.getState(), 'saveSettings')
      .mockResolvedValue(undefined);

    await act(async () => {
      root.render(<WelcomeDoctorView />);
      await Promise.resolve();
    });

    // Step 1 -> Step 2 -> Step 3
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-next-btn"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-step2-skip-btn"]') as HTMLButtonElement).click();
    });

    const step3 = container.querySelector('[data-testid="onboarding-step-3"]')!;
    expect(step3).not.toBeNull();
    expect(
      container.querySelector('[data-testid="onboarding-ai-optional-banner"]')?.textContent,
    ).toContain('可选 · 不配也能正常看分支树、代码差异和实时对比');

    // 严格 0 个原生 select 标签
    expect(container.querySelectorAll('select')).toHaveLength(0);
    expect(document.querySelectorAll('select')).toHaveLength(0);

    // 使用 LiquidSelect 切换为 Google Gemini 预设
    const presetTrigger = container.querySelector(
      '[data-testid="onboarding-ai-preset-select"]',
    ) as HTMLButtonElement;
    expect(presetTrigger).not.toBeNull();
    await act(async () => {
      presetTrigger.click();
    });
    const geminiOpt = document.body.querySelector(
      '[data-testid="onboarding-ai-preset-select-menu"] [data-option-value="gemini"]',
    ) as HTMLButtonElement;
    expect(geminiOpt).not.toBeNull();
    await act(async () => {
      geminiOpt.click();
    });

    const baseUrlInput = container.querySelector(
      '[data-testid="onboarding-ai-baseurl-input"]',
    ) as HTMLInputElement;
    const modelInput = container.querySelector(
      '[data-testid="onboarding-ai-model-input"]',
    ) as HTMLInputElement;
    const keyInput = container.querySelector(
      '[data-testid="onboarding-ai-key-input"]',
    ) as HTMLInputElement;

    expect(baseUrlInput.value).toBe('https://generativelanguage.googleapis.com');
    expect(modelInput.value).toBe('gemini-2.5-flash');

    // 输入 API Key 并测试连通性成功
    await act(async () => {
      setInputValue(keyInput, 'AIza-demo-test-key');
    });
    const testBtn = container.querySelector(
      '[data-testid="onboarding-ai-test-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      testBtn.click();
      await Promise.resolve();
    });
    expect(testAiSpy).toHaveBeenCalledWith({
      provider: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: 'gemini-2.5-flash',
      apiKey: 'AIza-demo-test-key',
    });
    expect(
      container.querySelector('[data-testid="onboarding-ai-test-result"]')?.textContent,
    ).toContain('✓ 连通成功 · gemini-2.5-flash (112ms)');

    // 再次测试连通性失败提示
    await act(async () => {
      testBtn.click();
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="onboarding-ai-test-result"]')?.textContent,
    ).toContain('API Key 无效或额度不足');

    // 点击「保存并继续」保存 AI 配置并平滑进入 Step 4
    const saveBtn = container.querySelector(
      '[data-testid="onboarding-ai-save-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
      await Promise.resolve();
    });

    expect(saveSettingsSpy).toHaveBeenCalledWith({
      ai: {
        provider: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        model: 'gemini-2.5-flash',
        apiKey: 'AIza-demo-test-key',
      },
    });
    expect(container.querySelector('[data-testid="onboarding-step-4"]')).not.toBeNull();
  });

  it('REQ-038 Step 3 & 跳过引导: 校验非法 Base URL、支持保留本机已配 AI，且点击「跳过引导」进入回访快速打开卡并识别 0-Commit 空仓库', async () => {
    vi.spyOn(api, 'getDoctor').mockResolvedValue(
      makeDoctorReport({
        cwdIsGitRepo: true,
        cwdRepoPath: '/Users/dev/fresh-repo',
        cwdHasGitCommits: false,
      }),
    );
    const saveSettingsSpy = vi
      .spyOn(useRepoStore.getState(), 'saveSettings')
      .mockResolvedValue(undefined);
    const testAiSpy = vi.spyOn(api, 'testAi');

    useRepoStore.setState({
      config: makeConfig({
        ai: {
          provider: 'openai',
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-flash',
          hasApiKey: true,
          apiKeyMasked: 'sk-****8888',
          autoAnalyzeNewBranches: true,
          autoPreloadAi: true,
        },
      }),
    });

    await act(async () => {
      root.render(<WelcomeDoctorView />);
      await Promise.resolve();
    });

    // Step 1 -> Step 2 (skip) -> Step 3
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-next-btn"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-step2-skip-btn"]') as HTMLButtonElement).click();
    });

    // 已配置状态回显 + 可直接保留进入 Step 4
    expect(
      container.querySelector('[data-testid="onboarding-ai-configured-status"]')?.textContent,
    ).toContain('sk-****8888');
    const saveBtn = container.querySelector(
      '[data-testid="onboarding-ai-save-btn"]',
    ) as HTMLButtonElement;
    expect(saveBtn.textContent).toContain('保留配置并继续');

    // 改为非法 Base URL 时阻断测试与保存
    const baseUrlInput = container.querySelector(
      '[data-testid="onboarding-ai-baseurl-input"]',
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(baseUrlInput, 'ftp://invalid-endpoint');
    });
    const testBtn = container.querySelector(
      '[data-testid="onboarding-ai-test-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      testBtn.click();
    });
    expect(testAiSpy).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="onboarding-ai-baseurl-error"]')).not.toBeNull();
    expect(saveSettingsSpy).not.toHaveBeenCalled();

    // 点击右上角「跳过引导」写入 localStorage 并切到快速打开卡（同样友好展示 0-Commit 空仓库）
    const skipAllBtn = container.querySelector(
      '[data-testid="onboarding-skip-all-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      skipAllBtn.click();
    });
    expect(window.localStorage.getItem(ONBOARDING_COMPLETED_STORAGE_KEY)).toBe('1');
    expect(container.querySelector('[data-testid="welcome-quick-open-view"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="welcome-empty-repo-card"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="open-cwd-repo-btn"]')).toBeNull();
  });

  it('REQ-038 Step 4 & 完成态持久化: 展示 Codex 未装复制/重检 -> 已装绿勾，完成后写入 localStorage 并进入回访快速打开视图', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const codexMissingReport = makeDoctorReport();
    const codexOkReport = makeDoctorReport({
      checks: makeDoctorReport().checks.map((c) =>
        c.id === 'codex'
          ? { id: 'codex', status: 'ok', detail: 'codex-cli 0.42.0' }
          : c,
      ),
    });

    vi.spyOn(api, 'getDoctor')
      .mockResolvedValueOnce(codexMissingReport)
      .mockResolvedValueOnce(codexOkReport)
      .mockResolvedValueOnce(codexOkReport);

    await act(async () => {
      root.render(<WelcomeDoctorView />);
      await Promise.resolve();
    });

    // Step 1 -> Step 2 (skip) -> Step 3 (skip) -> Step 4
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-next-btn"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-step2-skip-btn"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-ai-skip-btn"]') as HTMLButtonElement).click();
    });

    expect(container.querySelector('[data-testid="onboarding-step-4"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="onboarding-codex-missing"]')).not.toBeNull();
    // 恶意 javascript: 外链被过滤
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();

    // 一键复制 npm i -g @openai/codex
    const copyCodexBtn = container.querySelector(
      '[data-testid="copy-codex-cmd-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      copyCodexBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledWith('npm i -g @openai/codex');
    expect(copyCodexBtn.textContent).toContain('已复制');

    // 重新检测后变为已安装绿勾卡
    const recheckCodexBtn = container.querySelector(
      '[data-testid="recheck-codex-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      recheckCodexBtn.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="onboarding-codex-ready"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="onboarding-codex-ready"]')?.textContent).toContain(
      'codex-cli 0.42.0',
    );

    // 点击「完成并进入工作台」写入 localStorage 并关闭向导（无仓时切到轻量快速打开卡）
    const finishBtn = container.querySelector(
      '[data-testid="onboarding-finish-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      finishBtn.click();
    });
    expect(window.localStorage.getItem(ONBOARDING_COMPLETED_STORAGE_KEY)).toBe('1');
    expect(useUiStore.getState().onboardingOpen).toBe(false);
    const quickOpenView = container.querySelector('[data-testid="welcome-quick-open-view"]');
    expect(quickOpenView).not.toBeNull();
    const quickMark = quickOpenView?.querySelector('[data-testid="brand-mark"]');
    expect(quickMark).not.toBeNull();
    expect(quickMark?.querySelectorAll('circle')).toHaveLength(0);
    expect(Array.from(quickMark?.querySelectorAll('path') ?? []).map((p) => p.getAttribute('d'))).toEqual([
      BRAND_LOGO_TRUNK_PATH,
      BRAND_LOGO_BRANCH_PATH,
    ]);

    // 点击轻量快速打开卡上的「重新运行新手引导」立即回到 4 步向导 Step 1
    const rerunBtn = container.querySelector(
      '[data-testid="rerun-onboarding-btn"]',
    ) as HTMLButtonElement;
    expect(rerunBtn).not.toBeNull();
    await act(async () => {
      rerunBtn.click();
      await Promise.resolve();
    });
    expect(useUiStore.getState().onboardingOpen).toBe(true);
    expect(container.querySelector('[data-testid="onboarding-step-1"]')).not.toBeNull();
  });

  it('REQ-009 DoctorChecklist: 独立组件完整渲染 7 项自检、一键复制命令、安全 https 外链过滤、设置快捷入口与重新检测', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const initialReport = makeDoctorReport({
      checks: makeDoctorReport().checks.map((c) =>
        c.id === 'packageManager'
          ? {
              id: 'packageManager',
              status: 'missing',
              detail: '无法运行 pnpm，请安装后重试分支预览。',
              fixCommand: 'npm i -g pnpm',
              docsUrl: 'https://pnpm.io/installation',
            }
          : c,
      ),
    });

    const doctorSpy = vi
      .spyOn(api, 'getDoctor')
      .mockResolvedValueOnce(initialReport)
      .mockResolvedValueOnce(
        makeDoctorReport({
          checks: initialReport.checks.map((c) =>
            c.id === 'chrome'
              ? { id: 'chrome', status: 'ok', detail: '已找到浏览器，路径为 /Applications/Chrome' }
              : c,
          ),
        }),
      );

    await act(async () => {
      root.render(
        <DoctorChecklist
          onOpenSettingsTab={(tab) => useUiStore.getState().setSettingsOpen(true, tab)}
        />,
      );
      await Promise.resolve();
    });

    const ids = ['node', 'git', 'packageManager', 'chrome', 'codex', 'ai', 'repo'] as const;
    for (const id of ids) {
      expect(container.querySelector(`[data-doctor-check="${id}"]`)).not.toBeNull();
    }

    const copyChromeBtn = container.querySelector('[data-copy-command="chrome"]') as HTMLButtonElement;
    await act(async () => {
      copyChromeBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledWith('brew install --cask google-chrome');
    expect(copyChromeBtn.textContent).toContain('已复制');

    const chromeDocs = container.querySelector('[data-doctor-docs="chrome"]') as HTMLAnchorElement;
    expect(chromeDocs.getAttribute('href')).toBe('https://www.google.com/chrome/');
    expect(chromeDocs.getAttribute('rel')).toBe('noopener noreferrer');
    expect(container.querySelector('[data-doctor-docs="codex"]')).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();

    for (const [selector, expectedTab] of [
      ['[data-doctor-check="codex"] [data-doctor-settings="agent"]', 'agent'],
      ['[data-doctor-check="ai"] [data-doctor-settings="ai"]', 'ai'],
      ['[data-doctor-check="chrome"] [data-doctor-settings="env"]', 'env'],
    ] as const) {
      const btn = container.querySelector(selector) as HTMLButtonElement;
      await act(async () => {
        btn.click();
      });
      expect(useUiStore.getState().settingsOpen).toBe(true);
      expect(useUiStore.getState().settingsTab).toBe(expectedTab);
    }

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

  it('REQ-009: config.chromePath === null 时在 AiAnnotator、ResponsiveMatrixStage 与 BranchTree 均显示非阻塞降级提示并可跳转本机环境设置', async () => {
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

  it('REQ-045: 开箱引导与快速打开默认不勾选预加载（保持单参 selectRepo），勾选后透传 { prewarmAllBranches: true }', async () => {
    vi.spyOn(api, 'getDoctor').mockResolvedValue(
      makeDoctorReport({
        cwdIsGitRepo: true,
        cwdRepoPath: '/tmp/sample-app',
        cwdHasGitCommits: true,
      }),
    );
    const selectRepoSpy = vi.spyOn(useRepoStore.getState(), 'selectRepo').mockResolvedValue(undefined);

    // 1. 向导 Step 2：默认未勾选，打开仓库严格只传 1 个参数
    await act(async () => {
      root.render(<WelcomeDoctorView />);
      await Promise.resolve();
    });
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-next-btn"]') as HTMLButtonElement).click();
    });

    const wizardCheckbox = container.querySelector(
      '[data-testid="onboarding-prewarm-checkbox"]',
    ) as HTMLInputElement;
    expect(wizardCheckbox).not.toBeNull();
    expect(wizardCheckbox.checked).toBe(false);
    expect(container.textContent).toContain('后台预加载该项目所有分支依赖（对比任意分支基本秒开）');

    const cwdBtn = container.querySelector('[data-testid="open-cwd-repo-btn"]') as HTMLButtonElement;
    await act(async () => {
      cwdBtn.click();
      await Promise.resolve();
    });
    expect(selectRepoSpy).toHaveBeenCalledTimes(1);
    expect(selectRepoSpy.mock.calls[0]).toEqual(['/tmp/sample-app']);

    // 2. 回到 Step 2 并勾选复选框，再打开手动输入路径 → 透传 { prewarmAllBranches: true }
    const step2Nav = container.querySelector('[data-wizard-step="2"]') as HTMLButtonElement;
    await act(async () => {
      step2Nav.click();
    });
    const checkbox2 = container.querySelector(
      '[data-testid="onboarding-prewarm-checkbox"]',
    ) as HTMLInputElement;
    await act(async () => {
      checkbox2.click();
    });
    expect(checkbox2.checked).toBe(true);

    const pathInput = container.querySelector('#bl-welcome-repo-input') as HTMLInputElement;
    await act(async () => {
      setInputValue(pathInput, '/tmp/prewarm-target');
    });
    const form = pathInput.closest('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(selectRepoSpy).toHaveBeenCalledTimes(2);
    expect(selectRepoSpy.mock.calls[1]).toEqual(['/tmp/prewarm-target', { prewarmAllBranches: true }]);

    // 3. 回访快速打开视图：默认不勾选传单参，勾选后点击最近打开传 { prewarmAllBranches: true }
    window.localStorage.setItem(ONBOARDING_COMPLETED_STORAGE_KEY, '1');
    useUiStore.setState({ onboardingOpen: false });
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(<WelcomeDoctorView />);
      await Promise.resolve();
    });
    const quickCheckbox = container.querySelector(
      '[data-testid="onboarding-prewarm-checkbox"]',
    ) as HTMLInputElement;
    expect(quickCheckbox).not.toBeNull();
    expect(quickCheckbox.checked).toBe(false);

    await act(async () => {
      quickCheckbox.click();
    });
    expect(quickCheckbox.checked).toBe(true);
    const recentBtn = Array.from(container.querySelectorAll('.bl-onboard-recent-row')).find((b) =>
      b.textContent?.includes('repo-one'),
    ) as HTMLButtonElement;
    await act(async () => {
      recentBtn.click();
      await Promise.resolve();
    });
    expect(selectRepoSpy).toHaveBeenCalledTimes(3);
    expect(selectRepoSpy.mock.calls[2]).toEqual(['/repo/1', { prewarmAllBranches: true }]);
  });

  it('REQ-049 desktop 原生 Chrome 轻壳：Step 1 明确展示本机 Chrome 就绪态与缺失回退态（下载页 + brew 复制命令且不阻塞下一步），Step 2「选择文件夹…」直连 /api/desktop/pick-folder', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const chromeMissingReport = makeDoctorReport({
      cwdIsGitRepo: false,
      cwdRepoPath: null,
      checks: makeDoctorReport().checks.map((c) =>
        c.id === 'chrome'
          ? {
              id: 'chrome',
              status: 'warn',
              detail: '未检测到本机 Chrome / Edge / Brave / Arc',
              fixCommand: 'brew install --cask google-chrome',
              docsUrl: 'https://www.google.com/chrome/',
            }
          : c,
      ),
    });

    const chromeReadyReport = makeDoctorReport({
      cwdIsGitRepo: false,
      cwdRepoPath: null,
      checks: makeDoctorReport().checks.map((c) =>
        c.id === 'chrome'
          ? {
              id: 'chrome',
              status: 'ok',
              detail: 'Google Chrome (/Applications/Google Chrome.app/Contents/MacOS/Google Chrome)',
            }
          : c,
      ),
    });

    vi.spyOn(api, 'getDoctor')
      .mockResolvedValueOnce(chromeMissingReport)
      .mockResolvedValueOnce(chromeReadyReport);
    const pickFolderApiSpy = vi
      .spyOn(api, 'pickDesktopFolder')
      .mockResolvedValueOnce({ ok: true, path: '/Users/dev/picked-via-http' });
    const selectRepoSpy = vi.spyOn(useRepoStore.getState(), 'selectRepo').mockResolvedValue(undefined);

    try {
      delete window.branchLensDesktop;
      window.history.replaceState({}, '', '/?host=desktop');
      useRepoStore.setState({ config: makeConfig({ host: 'desktop' }), repo: null });

      await act(async () => {
        root.render(<WelcomeDoctorView />);
        await Promise.resolve();
      });

      // 1. 缺失 Chrome：直接醒目展示琥珀色卡片（不折叠隐藏），提供官方下载页和 brew 复制命令，且不阻塞点下一步
      const chromeCardMissing = container.querySelector('[data-testid="onboarding-chrome-check"]');
      expect(chromeCardMissing).not.toBeNull();
      expect(chromeCardMissing?.getAttribute('data-chrome-ready')).toBe('false');
      expect(chromeCardMissing?.textContent).toContain('未检测到本机 Chrome / Edge / Brave / Arc');
      expect(chromeCardMissing?.textContent).toContain('临时回退到系统默认浏览器');

      const downloadLink = container.querySelector(
        '[data-testid="onboarding-chrome-download-btn"]',
      ) as HTMLAnchorElement;
      expect(downloadLink).not.toBeNull();
      expect(downloadLink.getAttribute('href')).toBe('https://www.google.com/chrome/');
      expect(downloadLink.getAttribute('rel')).toBe('noopener noreferrer');

      const copyBrewBtn = container.querySelector(
        '[data-testid="onboarding-chrome-copy-btn"]',
      ) as HTMLButtonElement;
      expect(copyBrewBtn).not.toBeNull();
      await act(async () => {
        copyBrewBtn.click();
        await Promise.resolve();
      });
      expect(writeTextMock).toHaveBeenCalledWith('brew install --cask google-chrome');

      // 不阻塞点击下一步
      const nextBtnWhileMissing = container.querySelector(
        '[data-testid="onboarding-next-btn"]',
      ) as HTMLButtonElement;
      expect(nextBtnWhileMissing.disabled).toBe(false);

      // 2. 点击「重新检测」刷新为已检测到本机 Chrome，展示绿勾已就绪卡片与路径
      const refreshBtn = container.querySelector('[data-testid="doctor-refresh-btn"]') as HTMLButtonElement;
      await act(async () => {
        refreshBtn.click();
        await Promise.resolve();
      });

      const chromeCardReady = container.querySelector('[data-testid="onboarding-chrome-check"]');
      expect(chromeCardReady?.getAttribute('data-chrome-ready')).toBe('true');
      expect(chromeCardReady?.textContent).toContain('本机 Chrome / Chromium 内核');
      expect(chromeCardReady?.textContent).toContain('已就绪');
      expect(chromeCardReady?.textContent).toContain(
        '用于驱动桌面独立应用窗口、红框视觉批注与离线报告抓图',
      );
      expect(chromeCardReady?.textContent).toContain('/Applications/Google Chrome.app');

      // 3. 进入 Step 2，点击「选择文件夹…」走 POST /api/desktop/pick-folder（零 Electron preload）
      await act(async () => {
        (container.querySelector('[data-testid="onboarding-next-btn"]') as HTMLButtonElement).click();
      });
      const pickBtn = container.querySelector(
        '[data-testid="welcome-pick-folder-btn"]',
      ) as HTMLButtonElement;
      expect(pickBtn).not.toBeNull();

      await act(async () => {
        pickBtn.click();
        await Promise.resolve();
      });
      expect(pickFolderApiSpy).toHaveBeenCalledTimes(1);
      expect(selectRepoSpy).toHaveBeenCalledWith('/Users/dev/picked-via-http');
      expect(container.querySelector('[data-testid="onboarding-step-3"]')).not.toBeNull();
    } finally {
      delete window.branchLensDesktop;
      window.history.replaceState({}, '', '/');
    }
  });

  it('REQ-052 Step 4 展示 5 大官方编程助手 CLI 探测状态与复制安装命令，且跳过引导后底栏显示「编程助手设置」', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    vi.spyOn(api, 'getDoctor').mockResolvedValue(
      makeDoctorReport({
        agents: {
          codex: {
            id: 'codex',
            label: 'Codex CLI',
            installed: true,
            version: '0.172.0',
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
            installCommand: 'agy install',
            docsUrl: 'javascript:alert(1)',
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
            installCommand: 'npm i -g @google/gemini-cli',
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
            installed: false,
            installCommand: 'npm i -g @anthropic-ai/claude-code',
            docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/cli-reference',
            capabilities: {
              planReadOnly: true, structuredSchema: true, streamEvents: true,
              resumeSession: true, forkSession: true, imageAttachments: false,
              mcpInjection: false, modelOverride: true, reasoningEffort: false,
            },
          },
        },
      }),
    );

    await act(async () => {
      root.render(<WelcomeDoctorView />);
      await Promise.resolve();
    });

    // Step 1 -> Step 2 -> Step 3 -> Step 4
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-next-btn"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-step2-skip-btn"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-ai-skip-btn"]') as HTMLButtonElement).click();
    });

    const step4 = container.querySelector('[data-testid="onboarding-step-4"]')!;
    expect(step4).not.toBeNull();
    expect(step4.textContent).toContain('可选 · 编程助手 CLI（多 Agent）');
    expect(step4.textContent).toContain('已检测到 2 / 5 个官方编程助手 CLI');
    for (const id of ['codex', 'antigravity', 'gemini-cli', 'opencode', 'claude-code']) {
      expect(step4.querySelector(`[data-onboarding-agent="${id}"]`)).not.toBeNull();
    }

    // 不安全的 javascript: 文档链接被过滤
    const agyRow = step4.querySelector('[data-onboarding-agent="antigravity"]')!;
    expect(agyRow.querySelector('a')).toBeNull();

    // 未安装项支持复制安装命令
    const copyGeminiBtn = step4.querySelector(
      '[data-testid="copy-agent-cmd-gemini-cli"]',
    ) as HTMLButtonElement;
    expect(copyGeminiBtn).not.toBeNull();
    await act(async () => {
      copyGeminiBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledWith('npm i -g @google/gemini-cli');

    // 完成 Step 4 进入回访快捷页：底栏显示「编程助手设置」
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-finish-btn"]') as HTMLButtonElement).click();
    });
    expect(container.textContent).toContain('编程助手设置');
  });

  it('REQ-054 Step 3: 默认独立 DeepSeek 预设（deepseek-flash + Key 外链）与自定义 API（4 协议 LiquidSelect + Ollama 免密测试/保存/回显）', async () => {
    vi.spyOn(api, 'getDoctor').mockResolvedValue(makeDoctorReport());
    const testAiSpy = vi
      .spyOn(api, 'testAi')
      .mockResolvedValueOnce({
        ok: true,
        provider: 'deepseek',
        model: 'deepseek-flash',
        latencyMs: 96,
      })
      .mockResolvedValueOnce({
        ok: true,
        provider: 'custom',
        model: 'qwen2.5:7b',
        latencyMs: 38,
      });
    const saveSettingsSpy = vi
      .spyOn(useRepoStore.getState(), 'saveSettings')
      .mockResolvedValue(undefined);

    await act(async () => {
      root.render(<WelcomeDoctorView />);
      await Promise.resolve();
    });

    // 进入 Step 3
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-next-btn"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-step2-skip-btn"]') as HTMLButtonElement).click();
    });

    // 1. 默认首位为 DeepSeek（推荐），使用 provider: 'deepseek' 与 deepseek-flash
    const presetTrigger = container.querySelector(
      '[data-testid="onboarding-ai-preset-select"]',
    ) as HTMLButtonElement;
    expect(presetTrigger.getAttribute('data-value')).toBe('deepseek');
    expect(presetTrigger.textContent).toContain('DeepSeek（推荐）');

    const baseUrlInput = container.querySelector(
      '[data-testid="onboarding-ai-baseurl-input"]',
    ) as HTMLInputElement;
    const modelInput = container.querySelector(
      '[data-testid="onboarding-ai-model-input"]',
    ) as HTMLInputElement;
    const keyInput = container.querySelector(
      '[data-testid="onboarding-ai-key-input"]',
    ) as HTMLInputElement;
    expect(baseUrlInput.value).toBe('https://api.deepseek.com/v1');
    expect(modelInput.value).toBe('deepseek-flash');

    const dsLink = container.querySelector(
      '[data-testid="onboarding-deepseek-key-link"]',
    ) as HTMLAnchorElement;
    expect(dsLink).not.toBeNull();
    expect(dsLink.getAttribute('href')).toBe('https://platform.deepseek.com/api_keys');

    await act(async () => {
      setInputValue(keyInput, 'sk-ds-demo-key');
    });
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-ai-test-btn"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    expect(testAiSpy).toHaveBeenNthCalledWith(1, {
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-flash',
      apiKey: 'sk-ds-demo-key',
    });

    // 2. 通过 LiquidSelect 切换为「自定义 API（通用接入）」
    await act(async () => {
      presetTrigger.click();
    });
    const customOpt = document.body.querySelector(
      '[data-testid="onboarding-ai-preset-select-menu"] [data-option-value="custom"]',
    ) as HTMLButtonElement;
    expect(customOpt).not.toBeNull();
    await act(async () => {
      customOpt.click();
    });

    // 严格 0 原生 select，显示协议与鉴权 LiquidSelect
    expect(container.querySelectorAll('select')).toHaveLength(0);
    expect(document.querySelectorAll('select')).toHaveLength(0);
    const protocolTrigger = container.querySelector(
      '[data-testid="onboarding-ai-protocol-select"]',
    ) as HTMLButtonElement;
    const authTrigger = container.querySelector(
      '[data-testid="onboarding-ai-auth-select"]',
    ) as HTMLButtonElement;
    expect(protocolTrigger).not.toBeNull();
    expect(authTrigger).not.toBeNull();

    // 切换协议为 openai-responses、鉴权为 none（本地免密），清空 Key 仍可测试与保存
    await act(async () => {
      protocolTrigger.click();
    });
    await act(async () => {
      (
        document.body.querySelector(
          '[data-testid="onboarding-ai-protocol-select-menu"] [data-option-value="openai-responses"]',
        ) as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      authTrigger.click();
    });
    await act(async () => {
      (
        document.body.querySelector(
          '[data-testid="onboarding-ai-auth-select-menu"] [data-option-value="none"]',
        ) as HTMLButtonElement
      ).click();
    });

    expect(container.querySelector('[data-testid="onboarding-ai-nokey-badge"]')?.textContent).toContain(
      '可选 · 免密模式',
    );
    await act(async () => {
      setInputValue(keyInput, '');
      setInputValue(baseUrlInput, 'http://127.0.0.1:11434/v1');
      setInputValue(modelInput, 'qwen2.5:7b');
    });

    const testBtn = container.querySelector(
      '[data-testid="onboarding-ai-test-btn"]',
    ) as HTMLButtonElement;
    expect(testBtn.disabled).toBe(false);
    await act(async () => {
      testBtn.click();
      await Promise.resolve();
    });
    expect(testAiSpy).toHaveBeenNthCalledWith(2, {
      provider: 'custom',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:7b',
      apiProtocol: 'openai-responses',
      authHeader: 'none',
    });

    const saveBtn = container.querySelector(
      '[data-testid="onboarding-ai-save-btn"]',
    ) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
    await act(async () => {
      saveBtn.click();
      await Promise.resolve();
    });
    expect(saveSettingsSpy).toHaveBeenCalledWith({
      ai: {
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'qwen2.5:7b',
        apiProtocol: 'openai-responses',
        authHeader: 'none',
      },
    });
    // 保存后进入 Step 4，且就绪概况条标记 AI 解读已配置
    expect(container.querySelector('[data-testid="onboarding-step-4"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="onboarding-readiness-summary"]')?.textContent).toContain(
      'AI 解读：已配置',
    );
  });
});
