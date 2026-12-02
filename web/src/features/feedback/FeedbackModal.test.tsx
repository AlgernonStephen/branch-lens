// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRepoStore, useUiStore } from '../../stores';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import {
  GITHUB_ISSUES_NEW_URL,
  MAX_ISSUE_URL_LENGTH,
  buildGitHubIssueUrl,
  collectSanitizedEnvSummary,
} from './feedbackBuilder';
import { FeedbackModal } from './FeedbackModal';
import { DEFAULT_FEEDBACK_ENDPOINT, getFeedbackEndpoint } from './feedbackConfig';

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
    delete (window as unknown as { __BRANCHLENS_FEEDBACK_ENDPOINT__?: string })
      .__BRANCHLENS_FEEDBACK_ENDPOINT__;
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
        sessionSources: createDefaultSessionSources(),
        sessionSourceStatuses: createDefaultSessionSourceStatuses(),
        version: '0.5.0',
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
    delete (window as unknown as { __BRANCHLENS_FEEDBACK_ENDPOINT__?: string })
      .__BRANCHLENS_FEEDBACK_ENDPOINT__;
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

    expect(previewText).toContain('v0.5.0');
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
      expect(output).toContain('v0.5.0');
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
      version: '0.5.0',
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
      version: 'v0.5.0',
      host: 'dsh',
      hostLabel: 'DeepSeek Harness 插件 (dsh)',
      os: 'Windows',
      viewport: '800x900',
      moduleName: '引导页',
    });

    const desktopEnv = collectSanitizedEnvSummary({
      version: '0.5.0',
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

  it('REQ-047 点击选图（PNG）与选日志（.log）添加、预览、脱敏嵌入 Markdown 并可删除释放 ObjectURL', async () => {
    const createUrlMock = vi.fn(() => 'blob:mock-preview-1');
    const revokeUrlMock = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrlMock });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeUrlMock });

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    await act(async () => {
      root.render(<FeedbackModal />);
    });

    expect(container.querySelector('[data-testid="feedback-privacy-notice"]')?.textContent).toContain(
      '截图与附件将公开展示在 GitHub Issue 中',
    );

    const fileInput = container.querySelector(
      '[data-testid="feedback-file-input"]',
    ) as HTMLInputElement;

    const pngFile = new File([new Uint8Array(1024)], 'ui-glitch.png', { type: 'image/png' });
    const logFile = new File(
      [
        'Failed at /Users/demo-user/app/src/index.ts\nToken ghp_mock12345678\nKey sk-mockSecret999999',
      ],
      'error.log',
      { type: 'text/plain' },
    );

    Object.defineProperty(fileInput, 'files', {
      configurable: true,
      value: [pngFile, logFile],
    });

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 10));
    });

    const listEl = container.querySelector('[data-testid="feedback-attachment-list"]');
    expect(listEl).not.toBeNull();
    expect(listEl?.textContent).toContain('ui-glitch.png');
    expect(listEl?.textContent).toContain('error.log');
    expect(listEl?.textContent).toContain('已自动脱敏');
    expect(createUrlMock).toHaveBeenCalledTimes(1);

    // 验证复制 Markdown 包含脱敏后的 <details> 折叠日志块，绝不含原始路径或 Token
    const copyBtn = container.querySelector(
      '[data-testid="feedback-copy-md-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    const copiedMd = String(writeTextMock.mock.calls[0][0]);
    expect(copiedMd).toContain('<details>');
    expect(copiedMd).toContain('error.log');
    expect(copiedMd).toContain('/Users/<redacted>/app/src/index.ts');
    expect(copiedMd).toContain('[REDACTED_TOKEN]');
    expect(copiedMd).not.toContain('demo-user');
    expect(copiedMd).not.toContain('ghp_mock12345678');
    expect(copiedMd).not.toContain('sk-mockSecret999999');

    // 删除图片卡片时应释放 ObjectURL
    const removeBtns = container.querySelectorAll(
      '[data-testid="feedback-remove-attachment-btn"]',
    ) as NodeListOf<HTMLButtonElement>;
    expect(removeBtns).toHaveLength(2);
    await act(async () => {
      removeBtns[0].click();
    });
    expect(revokeUrlMock).toHaveBeenCalledWith('blob:mock-preview-1');
    expect(container.querySelector('[data-testid="feedback-attachment-list"]')?.textContent).not.toContain(
      'ui-glitch.png',
    );
  });

  it('REQ-047 拖拽文件进 dropzone 高亮并添加附件', async () => {
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:mock-drop-1'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });

    await act(async () => {
      root.render(<FeedbackModal />);
    });

    const dropzone = container.querySelector(
      '[data-testid="feedback-dropzone"]',
    ) as HTMLDivElement;
    const droppedPng = new File([new Uint8Array(512)], 'dropped.png', { type: 'image/png' });

    const dragEnterEvent = new Event('dragenter', { bubbles: true, cancelable: true });
    await act(async () => {
      dropzone.dispatchEvent(dragEnterEvent);
    });
    expect(dropzone.className).toContain('is-dragover');

    const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as Event & {
      dataTransfer?: { files: File[] };
    };
    Object.defineProperty(dropEvent, 'dataTransfer', {
      value: { files: [droppedPng] },
    });

    await act(async () => {
      dropzone.dispatchEvent(dropEvent);
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(dropEvent.defaultPrevented).toBe(true);
    expect(dropzone.className).not.toContain('is-dragover');
    expect(container.querySelector('[data-testid="feedback-attachment-list"]')?.textContent).toContain(
      'dropped.png',
    );
  });

  it('REQ-047 paste 事件粘贴截图生成 screenshot-1.png，粘贴纯文本绝不拦截', async () => {
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:mock-paste-1'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });

    await act(async () => {
      root.render(<FeedbackModal />);
    });

    // 1. 纯文本粘贴：绝不调用 preventDefault，也不新增附件
    const textPasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
      clipboardData?: unknown;
    };
    Object.defineProperty(textPasteEvent, 'clipboardData', {
      value: {
        items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }],
        files: [],
      },
    });
    await act(async () => {
      window.dispatchEvent(textPasteEvent);
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(textPasteEvent.defaultPrevented).toBe(false);
    expect(container.querySelector('[data-testid="feedback-attachment-list"]')).toBeNull();

    // 2. 粘贴图片：拦截默认行为并自动命名为 screenshot-1.png
    const pastedPng = new File([new Uint8Array(640)], 'image.png', { type: 'image/png' });
    const imgPasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
      clipboardData?: unknown;
    };
    Object.defineProperty(imgPasteEvent, 'clipboardData', {
      value: {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => pastedPng }],
        files: [pastedPng],
      },
    });
    await act(async () => {
      window.dispatchEvent(imgPasteEvent);
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(imgPasteEvent.defaultPrevented).toBe(true);
    expect(container.querySelector('[data-testid="feedback-attachment-list"]')?.textContent).toContain(
      'screenshot-1.png',
    );
    expect(container.querySelector('[data-testid="feedback-paste-status"]')?.textContent).toContain(
      'screenshot-1.png',
    );
  });

  it('REQ-047 拦截超数量（>4）、超体积（>4MB / >100KB 文本）和非法类型（.svg / .exe）', async () => {
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:mock-ok'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });

    await act(async () => {
      root.render(<FeedbackModal />);
    });

    const fileInput = container.querySelector(
      '[data-testid="feedback-file-input"]',
    ) as HTMLInputElement;

    const triggerSelect = async (files: File[]) => {
      Object.defineProperty(fileInput, 'files', { configurable: true, value: files });
      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 10));
      });
    };

    // 非法 .svg
    await triggerSelect([new File(['<svg></svg>'], 'icon.svg', { type: 'image/svg+xml' })]);
    expect(container.querySelector('[data-testid="feedback-attachment-error"]')?.textContent).toContain(
      'SVG',
    );

    // 非法 .exe
    await triggerSelect([new File([new Uint8Array(64)], 'app.exe', { type: 'application/octet-stream' })]);
    expect(container.querySelector('[data-testid="feedback-attachment-error"]')?.textContent).toContain(
      '不支持的文件类型',
    );

    // 超 4 MB 图片
    await triggerSelect([
      new File([new Uint8Array(4 * 1024 * 1024 + 10)], 'huge.png', { type: 'image/png' }),
    ]);
    expect(container.querySelector('[data-testid="feedback-attachment-error"]')?.textContent).toContain(
      '4 MB',
    );

    // 超 100 KB 文本日志
    await triggerSelect([
      new File(['a'.repeat(100 * 1024 + 5)], 'huge.log', { type: 'text/plain' }),
    ]);
    expect(container.querySelector('[data-testid="feedback-attachment-error"]')?.textContent).toContain(
      '100 KB',
    );

    // 一次选 5 个合法文件 -> 保留 4 个并报错提示
    const fiveFiles = Array.from({ length: 5 }, (_, idx) =>
      new File([new Uint8Array(256)], `shot-${idx + 1}.png`, { type: 'image/png' }),
    );
    await triggerSelect(fiveFiles);
    expect(
      container.querySelectorAll('[data-testid="feedback-remove-attachment-btn"]'),
    ).toHaveLength(4);
    expect(container.querySelector('[data-testid="feedback-attachment-error"]')?.textContent).toContain(
      '最多支持 4 个附件',
    );
  });

  it('REQ-047 直传模式（FEEDBACK_ENDPOINT 已配置）：校验 FormData 字段并展示 Issue #N 成功卡片', async () => {
    (
      window as unknown as { __BRANCHLENS_FEEDBACK_ENDPOINT__?: string }
    ).__BRANCHLENS_FEEDBACK_ENDPOINT__ = 'https://branchlens-feedback.example.workers.dev/api/feedback';

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:mock-upload'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          issueNumber: 123,
          issueUrl: 'https://github.com/AlgernonStephen/branch-lens/issues/123',
          uploadedImagesCount: 1,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await act(async () => {
      root.render(<FeedbackModal />);
    });

    // 选择体验优化（应映射为 polish）
    const uxBtn = container.querySelector('[data-feedback-kind="ux"]') as HTMLButtonElement;
    const titleInput = container.querySelector(
      '[data-testid="feedback-title-input"]',
    ) as HTMLInputElement;
    const descInput = container.querySelector(
      '[data-testid="feedback-desc-input"]',
    ) as HTMLTextAreaElement;
    const fileInput = container.querySelector(
      '[data-testid="feedback-file-input"]',
    ) as HTMLInputElement;

    const shot = new File([new Uint8Array(512)], 'layout.png', { type: 'image/png' });
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [shot] });

    await act(async () => {
      uxBtn.click();
      setFieldValue(titleInput, '800px 窄屏按钮排版优化');
      setFieldValue(descInput, '希望按钮间距在窄屏下再柔和一点。');
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 10));
    });

    const submitBtn = container.querySelector(
      '[data-testid="feedback-submit-btn"]',
    ) as HTMLButtonElement;
    expect(submitBtn).not.toBeNull();
    expect(submitBtn.textContent).toContain('直接提交反馈');

    await act(async () => {
      submitBtn.click();
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [endpointUrl, reqInit] = fetchSpy.mock.calls[0];
    expect(endpointUrl).toBe('https://branchlens-feedback.example.workers.dev/api/feedback');
    expect(reqInit?.method).toBe('POST');
    const fd = reqInit?.body as FormData;
    expect(fd.get('category')).toBe('polish');
    expect(fd.get('title')).toBe('800px 窄屏按钮排版优化');
    expect(fd.get('body')).toBe('希望按钮间距在窄屏下再柔和一点。');
    expect(String(fd.get('environment'))).toContain('v0.5.0');
    expect(fd.get('website')).toBe('');
    expect(fd.getAll('attachments')).toHaveLength(1);

    const successCard = container.querySelector('[data-testid="feedback-success-card"]');
    expect(successCard).not.toBeNull();
    expect(successCard?.textContent).toContain('反馈已收到，感谢支持！');
    expect(successCard?.textContent).toContain('1 张截图');
    const issueLink = container.querySelector(
      '[data-testid="feedback-success-issue-link"]',
    ) as HTMLAnchorElement;
    expect(issueLink.href).toBe('https://github.com/AlgernonStephen/branch-lens/issues/123');
    expect(issueLink.textContent).toContain('Issue #123');
  });

  it('REQ-047 直传遇到 429 限流或网络异常时保留用户输入与附件，并提供手动降级入口', async () => {
    (
      window as unknown as { __BRANCHLENS_FEEDBACK_ENDPOINT__?: string }
    ).__BRANCHLENS_FEEDBACK_ENDPOINT__ = 'https://branchlens-feedback.example.workers.dev/api/feedback';

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:mock-keep'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({ ok: false, error: '请求过于频繁，请 1 分钟后再试', code: 'RATE_LIMITED' }),
        { status: 429, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await act(async () => {
      root.render(<FeedbackModal />);
    });

    const titleInput = container.querySelector(
      '[data-testid="feedback-title-input"]',
    ) as HTMLInputElement;
    const descInput = container.querySelector(
      '[data-testid="feedback-desc-input"]',
    ) as HTMLTextAreaElement;
    const fileInput = container.querySelector(
      '[data-testid="feedback-file-input"]',
    ) as HTMLInputElement;

    Object.defineProperty(fileInput, 'files', {
      configurable: true,
      value: [new File([new Uint8Array(256)], 'keep-me.png', { type: 'image/png' })],
    });

    await act(async () => {
      setFieldValue(titleInput, '不能丢失的草稿标题');
      setFieldValue(descInput, '不能丢失的详细描述');
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 10));
    });

    const submitBtn = container.querySelector(
      '[data-testid="feedback-submit-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
      await new Promise((r) => setTimeout(r, 10));
    });

    const gwErr = container.querySelector('[data-testid="feedback-gateway-error"]');
    expect(gwErr).not.toBeNull();
    expect(gwErr?.textContent).toContain('请求过于频繁');
    expect(container.querySelector('[data-testid="feedback-fallback-github-btn"]')).not.toBeNull();

    // 确认草稿与附件完好无损
    expect(titleInput.value).toBe('不能丢失的草稿标题');
    expect(descInput.value).toBe('不能丢失的详细描述');
    expect(container.querySelector('[data-testid="feedback-attachment-list"]')?.textContent).toContain(
      'keep-me.png',
    );
  });

  it('REQ-047 默认启用正式匿名 Worker 网关：无覆写时主按钮直接显示「直接提交反馈 →」与次级「手动去 GitHub 提交」', async () => {
    const expectedEndpoint =
      'https://branchlens-feedback-worker.branchlens-relay.workers.dev/api/feedback';
    expect(DEFAULT_FEEDBACK_ENDPOINT).toBe(expectedEndpoint);
    expect(getFeedbackEndpoint()).toBe(expectedEndpoint);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          issueNumber: 88,
          issueUrl: 'https://github.com/AlgernonStephen/branch-lens/issues/88',
          uploadedImagesCount: 0,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await act(async () => {
      root.render(<FeedbackModal />);
    });

    const primarySubmitBtn = container.querySelector(
      '[data-testid="feedback-submit-btn"]',
    ) as HTMLButtonElement;
    const manualGithubBtn = container.querySelector(
      '[data-testid="feedback-submit-github-btn"]',
    ) as HTMLButtonElement;

    expect(primarySubmitBtn).not.toBeNull();
    expect(primarySubmitBtn.textContent?.trim()).toBe('直接提交反馈 →');
    expect(manualGithubBtn).not.toBeNull();
    expect(manualGithubBtn.textContent?.trim()).toBe('手动去 GitHub 提交');

    const titleInput = container.querySelector(
      '[data-testid="feedback-title-input"]',
    ) as HTMLInputElement;
    const descInput = container.querySelector(
      '[data-testid="feedback-desc-input"]',
    ) as HTMLTextAreaElement;
    await act(async () => {
      setFieldValue(titleInput, '默认直传模式冒烟测试');
      setFieldValue(descInput, '不配置任何 window 覆写时应默认请求正式匿名 Worker。');
    });

    await act(async () => {
      primarySubmitBtn.click();
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe(expectedEndpoint);
    expect(fetchSpy.mock.calls[0][1]?.method).toBe('POST');
    expect(container.querySelector('[data-testid="feedback-success-card"]')?.textContent).toContain(
      'Issue #88',
    );
  });

  it('REQ-047 降级模式（FEEDBACK_ENDPOINT 为空）：单图提交自动复制剪贴板 + 展示 ⌘+V 提示 + 打开 GitHub URL', async () => {
    (
      window as unknown as { __BRANCHLENS_FEEDBACK_ENDPOINT__?: string }
    ).__BRANCHLENS_FEEDBACK_ENDPOINT__ = '';
    expect(getFeedbackEndpoint()).toBe('');

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:mock-fallback'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });

    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const writeMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(), write: writeMock },
    });

    class MockClipboardItem {
      items: Record<string, Blob>;
      constructor(items: Record<string, Blob>) {
        this.items = items;
      }
    }
    const origClipboardItem = (globalThis as unknown as { ClipboardItem?: unknown }).ClipboardItem;
    (globalThis as unknown as { ClipboardItem?: unknown }).ClipboardItem = MockClipboardItem;

    try {
      await act(async () => {
        root.render(<FeedbackModal />);
      });

      expect(container.querySelector('[data-testid="feedback-submit-btn"]')).toBeNull();

      const titleInput = container.querySelector(
        '[data-testid="feedback-title-input"]',
      ) as HTMLInputElement;
      const descInput = container.querySelector(
        '[data-testid="feedback-desc-input"]',
      ) as HTMLTextAreaElement;
      const fileInput = container.querySelector(
        '[data-testid="feedback-file-input"]',
      ) as HTMLInputElement;

      Object.defineProperty(fileInput, 'files', {
        configurable: true,
        value: [new File([new Uint8Array(512)], 'single-shot.png', { type: 'image/png' })],
      });

      await act(async () => {
        setFieldValue(titleInput, '截图提交测试');
        setFieldValue(descInput, '附带一张截图验证自动复制。');
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 10));
      });

      const submitGithubBtn = container.querySelector(
        '[data-testid="feedback-submit-github-btn"]',
      ) as HTMLButtonElement;
      expect(submitGithubBtn.textContent).toContain('前往 GitHub 提交 Issue');

      await act(async () => {
        submitGithubBtn.click();
        await new Promise((r) => setTimeout(r, 10));
      });

      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(writeMock).toHaveBeenCalledTimes(1);
      const hintEl = container.querySelector('[data-testid="feedback-fallback-hint"]');
      expect(hintEl).not.toBeNull();
      expect(hintEl?.textContent).toContain('⌘+V');
    } finally {
      (globalThis as unknown as { ClipboardItem?: unknown }).ClipboardItem = origClipboardItem;
    }
  });
});
