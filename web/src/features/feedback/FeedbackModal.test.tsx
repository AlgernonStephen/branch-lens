// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRepoStore, useUiStore } from '../../stores';
import {
  GITHUB_ISSUES_NEW_URL,
  MAX_ISSUE_URL_LENGTH,
  buildGitHubIssueUrl,
  collectSanitizedEnvSummary,
} from './feedbackBuilder';
import { FeedbackModal } from './FeedbackModal';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('REQ-046 FeedbackModal 与脱敏环境构造器', () => {
  let container: HTMLDivElement;
  let root: Root;
  let originalPlatform: PropertyDescriptor | undefined;
  let originalUserAgent: PropertyDescriptor | undefined;
  let originalInnerWidth: PropertyDescriptor | undefined;
  let originalInnerHeight: PropertyDescriptor | undefined;

  beforeEach(() => {
    vi.restoreAllMocks();
    originalPlatform = Object.getOwnPropertyDescriptor(window.navigator, 'platform');
    originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent');
    originalInnerWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');

    Object.defineProperty(window.navigator, 'platform', {
      configurable: true,
      value: 'MacIntel',
    });
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });

    window.history.replaceState({}, '', '/?host=browser');

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({
      mode: 'compare',
      feedbackOpen: true,
      settingsOpen: false,
      onboardingOpen: false,
      toasts: [],
    });

    // 故意在 store 中塞入敏感仓库路径、仓库名、隐私分支、邮箱与脱敏 API Key，验证零泄露
    useRepoStore.setState({
      repo: {
        repoPath: '/Users/alice/private-app',
        repoHash: 'secret-hash-123',
        repoName: 'private-app',
        baseBranch: 'main',
        currentBranch: 'feat/secret-billing',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: [
          {
            ref: 'feat/secret-billing',
            label: 'feat/secret-billing',
            isWorkingTree: false,
            isCurrent: true,
            isBase: false,
            sha: 'deadbeef01',
            shortSha: 'deadbee',
            subject: 'feat: private billing flow by alice@example.com',
            author: 'alice@example.com',
            date: '2026-12-01T10:00:00Z',
            relativeDate: '刚刚',
            parentBranch: 'main',
            mergeBaseSha: '0000000',
            mergeBaseShortSha: '0000000',
            ahead: 1,
            behind: 0,
            aheadOfParent: 1,
            lane: 1,
            colorIndex: 0,
            changedFilesCount: 2,
            changedFrontendFilesCount: 2,
            changedFiles: [],
            recentCommits: [],
          },
        ],
        instances: {},
      },
      config: {
        version: '0.3.5',
        host: 'browser',
        dataHome: '/Users/alice/.branch-lens',
        activeRepoPath: '/Users/alice/private-app',
        recentRepos: [
          {
            path: '/Users/alice/private-app',
            name: 'private-app',
            lastOpenedAt: '2026-12-01T00:00:00Z',
          },
        ],
        repoConfig: {},
        ai: {
          provider: 'openai',
          baseUrl: 'https://private.internal.example/v1',
          model: 'secret-model',
          hasApiKey: true,
          apiKeyMasked: 'sk-live-****9999',
          autoAnalyzeNewBranches: false,
          autoPreloadAi: false,
        },
        chromePath: '/Users/alice/Applications/Chrome',
      },
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    window.history.replaceState({}, '', '/');
    if (originalPlatform) Object.defineProperty(window.navigator, 'platform', originalPlatform);
    if (originalUserAgent) Object.defineProperty(window.navigator, 'userAgent', originalUserAgent);
    if (originalInnerWidth) Object.defineProperty(window, 'innerWidth', originalInnerWidth);
    if (originalInnerHeight) Object.defineProperty(window, 'innerHeight', originalInnerHeight);
  });

  it('严格隐私脱敏：环境预览、GitHub Issue URL 与复制 Markdown 绝不含本地路径、仓库名、分支名、邮箱或 API Key', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    await act(async () => {
      root.render(<FeedbackModal />);
    });

    // 严禁出现任何原生 <select>
    expect(container.querySelectorAll('select')).toHaveLength(0);

    // 展开环境预览
    const previewToggle = container.querySelector(
      '[data-testid="feedback-env-preview-toggle"]',
    ) as HTMLButtonElement;
    expect(container.querySelector('[data-testid="feedback-env-preview"]')).toBeNull();
    await act(async () => {
      previewToggle.click();
    });
    const previewEl = container.querySelector('[data-testid="feedback-env-preview"]')!;
    expect(previewEl).not.toBeNull();
    const previewText = previewEl.textContent ?? '';

    expect(previewText).toContain('v0.3.5');
    expect(previewText).toContain('浏览器工作台 (browser)');
    expect(previewText).toContain('macOS');
    expect(previewText).toContain('1440x900');
    expect(previewText).toContain('实时对比');

    // 输入普通反馈内容并分别测试“复制 Markdown”和“前往 GitHub 提交 Issue”
    const titleInput = container.querySelector(
      '[data-testid="feedback-title-input"]',
    ) as HTMLInputElement;
    const descInput = container.querySelector(
      '[data-testid="feedback-desc-input"]',
    ) as HTMLTextAreaElement;
    await act(async () => {
      setFieldValue(titleInput, '卷帘拖动时偶尔卡顿');
      setFieldValue(descInput, '在对比页面快速拖动卷帘分隔线时偶发掉帧。');
    });

    const copyBtn = container.querySelector(
      '[data-testid="feedback-copy-md-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledTimes(1);
    const copiedMd = String(writeTextMock.mock.calls[0][0]);
    expect(copyBtn.textContent).toContain('已复制');

    const submitBtn = container.querySelector(
      '[data-testid="feedback-submit-github-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });
    expect(openSpy).toHaveBeenCalledTimes(1);
    const [openedUrl, target, features] = openSpy.mock.calls[0];
    expect(target).toBe('_blank');
    expect(features).toBe('noopener,noreferrer');

    const decodedUrl = decodeURIComponent(String(openedUrl));
    const sensitiveTokens = [
      '/Users/',
      'private-app',
      'secret-billing',
      'alice@example.com',
      'sk-live',
      '9999',
      '.branch-lens',
      'private.internal.example',
    ];
    for (const output of [previewText, copiedMd, String(openedUrl), decodedUrl]) {
      for (const token of sensitiveTokens) {
        expect(output).not.toContain(token);
      }
    }
    for (const output of [previewText, copiedMd, decodedUrl]) {
      expect(output).toContain('v0.3.5');
      expect(output).toContain('macOS');
      expect(output).toContain('1440x900');
      expect(output).toContain('实时对比');
    }
  });

  it('切换 Bug / 功能建议 / 体验优化胶囊生成准确 GitHub Issue 链接，取消勾选脱敏环境时不附带环境块', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    await act(async () => {
      root.render(<FeedbackModal />);
    });

    // 标题与描述皆为空时给轻提示且不打开新窗口
    const submitBtn = container.querySelector(
      '[data-testid="feedback-submit-github-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });
    expect(openSpy).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="feedback-validation-hint"]')).not.toBeNull();

    const titleInput = container.querySelector(
      '[data-testid="feedback-title-input"]',
    ) as HTMLInputElement;
    const descInput = container.querySelector(
      '[data-testid="feedback-desc-input"]',
    ) as HTMLTextAreaElement;
    await act(async () => {
      setFieldValue(titleInput, '支持快捷切换视口');
      setFieldValue(descInput, '希望加一个快捷键一键切换 1440 / 375。');
    });

    // 1. Bug 反馈
    await act(async () => {
      submitBtn.click();
    });
    const bugUrl = new URL(String(openSpy.mock.calls[0][0]));
    expect(`${bugUrl.origin}${bugUrl.pathname}`).toBe(GITHUB_ISSUES_NEW_URL);
    expect(bugUrl.searchParams.get('labels')).toBe('bug,triage');
    expect(bugUrl.searchParams.get('title')).toBe('[Bug] 支持快捷切换视口');
    expect(bugUrl.searchParams.get('body')).toContain('## 脱敏运行环境');

    // 2. 功能建议
    const featureBtn = container.querySelector('[data-feedback-kind="feature"]') as HTMLButtonElement;
    await act(async () => {
      featureBtn.click();
    });
    await act(async () => {
      submitBtn.click();
    });
    const featureUrl = new URL(String(openSpy.mock.calls[1][0]));
    expect(featureUrl.searchParams.get('labels')).toBe('enhancement,triage');
    expect(featureUrl.searchParams.get('title')).toBe('[建议] 支持快捷切换视口');

    // 3. 体验优化 + 取消勾选脱敏运行环境
    const uxBtn = container.querySelector('[data-feedback-kind="ux"]') as HTMLButtonElement;
    const envCheckbox = container.querySelector(
      '[data-testid="feedback-include-env-checkbox"]',
    ) as HTMLInputElement;
    await act(async () => {
      uxBtn.click();
      envCheckbox.click();
    });
    expect(envCheckbox.checked).toBe(false);

    await act(async () => {
      submitBtn.click();
    });
    const uxUrl = new URL(String(openSpy.mock.calls[2][0]));
    expect(uxUrl.searchParams.get('labels')).toBe('enhancement,triage');
    expect(uxUrl.searchParams.get('title')).toBe('[体验] 支持快捷切换视口');
    expect(uxUrl.searchParams.get('body')).not.toContain('## 脱敏运行环境');

    const copyBtn = container.querySelector(
      '[data-testid="feedback-copy-md-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    expect(String(writeTextMock.mock.calls[0][0])).not.toContain('## 脱敏运行环境');
  });

  it('超长描述自动触发 URL 长度截断保护（总长 <= 6000）并保留截断提示与脱敏环境，同时正确归一宿主与引导页模块', () => {
    const dshEnv = collectSanitizedEnvSummary({
      version: '0.3.5',
      host: 'harness-page',
      platform: 'Win32',
      userAgent: 'Windows NT 10.0',
      viewportWidth: 800,
      viewportHeight: 900,
      mode: 'tree',
      hasRepo: false,
      onboardingOpen: true,
    });
    expect(dshEnv).toEqual({
      version: 'v0.3.5',
      host: 'dsh',
      hostLabel: 'DeepSeek Harness 插件 (dsh)',
      os: 'Windows',
      viewport: '800x900',
      moduleName: '引导页',
    });

    const desktopEnv = collectSanitizedEnvSummary({
      version: '0.3.5',
      host: 'desktop',
      platform: 'Linux x86_64',
      viewportWidth: 1280,
      viewportHeight: 800,
      mode: 'chronicle',
      hasRepo: true,
      onboardingOpen: false,
    });
    expect(desktopEnv.host).toBe('desktop');
    expect(desktopEnv.os).toBe('Linux');
    expect(desktopEnv.moduleName).toBe('开发历程');

    const hugeDescription = '复现步骤说明：点击按钮后发生异常。'.repeat(600);
    const url = buildGitHubIssueUrl({
      kind: 'bug',
      title: '超长日志截断保护测试',
      description: hugeDescription,
      includeEnv: true,
      env: dshEnv,
    });

    expect(url.startsWith(GITHUB_ISSUES_NEW_URL)).toBe(true);
    expect(url.length).toBeLessThanOrEqual(MAX_ISSUE_URL_LENGTH);
    const parsed = new URL(url);
    const body = parsed.searchParams.get('body') ?? '';
    expect(body).toContain('复制 Markdown');
    expect(body).toContain('## 脱敏运行环境');
    expect(body).toContain('DeepSeek Harness 插件 (dsh)');
  });

  it('支持 Escape 键与遮罩点击关闭 FeedbackModal', async () => {
    await act(async () => {
      root.render(<FeedbackModal />);
    });
    expect(container.querySelector('[role="dialog"][aria-label="提交反馈"]')).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(useUiStore.getState().feedbackOpen).toBe(false);

    await act(async () => {
      useUiStore.setState({ feedbackOpen: true });
    });
    const backdrop = container.querySelector(
      '[data-testid="feedback-modal-backdrop"]',
    ) as HTMLDivElement;
    await act(async () => {
      backdrop.click();
    });
    expect(useUiStore.getState().feedbackOpen).toBe(false);
  });
});
