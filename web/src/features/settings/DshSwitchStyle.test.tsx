// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import {
  DEFAULT_DSH_SWITCH_STYLE,
  DSH_SWITCH_STYLE_KEY,
  useHarnessPageBridge,
} from '../../hooks/useDshSwitchStyle';
import { useRepoStore, useUiStore } from '../../stores';
import type { AppConfigResponse, BranchNode, HealthResponse, RepoTreeResponse } from '../../types';
import { AppearanceControls } from '../shell/AppearanceMenu';
import { BRAND_LOGO_BRANCH_PATH, BRAND_LOGO_TRUNK_PATH } from '../../ui/BrandMark';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import { AboutTab } from './AboutTab';
import { EnvTab } from './EnvTab';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeBranch(ref: string): BranchNode {
  return {
    ref,
    label: ref,
    isWorkingTree: false,
    isCurrent: ref === 'main',
    isBase: ref === 'main',
    sha: `sha-${ref}`,
    shortSha: 'abc1234',
    subject: `commit on ${ref}`,
    author: 'dev',
    date: '2026-11-28T10:00:00Z',
    relativeDate: '刚刚',
    parentBranch: ref === 'main' ? null : 'main',
    mergeBaseSha: ref === 'main' ? null : 'sha-main',
    mergeBaseShortSha: ref === 'main' ? null : 'abc0000',
    ahead: ref === 'main' ? 0 : 1,
    behind: 0,
    aheadOfParent: ref === 'main' ? 0 : 1,
    lane: ref === 'main' ? 0 : 1,
    colorIndex: 0,
    changedFilesCount: 1,
    changedFrontendFilesCount: 1,
    changedFiles: [],
    recentCommits: [],
  };
}

function makeRepo(branchNames: string[]): RepoTreeResponse {
  return {
    repoPath: '/tmp/dsh-demo',
    repoHash: 'dsh-demo-hash',
    repoName: 'dsh-demo',
    baseBranch: 'main',
    currentBranch: 'main',
    framework: 'vite',
    packageManager: 'npm',
    detectedDevCommand: 'npm run dev',
    branches: branchNames.map(makeBranch),
    instances: {},
  };
}

function makeConfig(overrides: Partial<AppConfigResponse> = {}): AppConfigResponse {
  return {
    sessionSources: createDefaultSessionSources(),
    sessionSourceStatuses: createDefaultSessionSourceStatuses(),
    activeRepoPath: '/tmp/dsh-demo',
    recentRepos: [],
    repoConfig: {
      devCommand: 'npm run dev -- --port {port}',
      baseBranch: 'main',
      maxConcurrentInstances: 4,
    },
    chromePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ai: {
      provider: 'openai',
      model: 'gpt-4o-mini',
      baseUrl: 'https://api.openai.com/v1',
      hasApiKey: false,
      apiKeyMasked: '',
      autoAnalyzeNewBranches: false,
      autoPreloadAi: false,
    },
    host: 'browser',
    ...overrides,
  };
}

const BridgeProbe: React.FC = () => {
  useHarnessPageBridge();
  return null;
};

async function flush(ms = 20): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

describe('REQ-020-WEB: DSH 顶栏入口双样式联动、bl:branch-count 同步与 AboutTab v0.5.0 兜底', () => {
  let container: HTMLDivElement;
  let root: Root;
  let originalParentDescriptor: PropertyDescriptor | undefined;
  let parentPostMessage: ReturnType<typeof vi.fn>;

  const attachMockParent = () => {
    parentPostMessage = vi.fn();
    const fakeParent = { postMessage: parentPostMessage } as unknown as Window;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      get: () => fakeParent,
    });
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    originalParentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent');
    window.localStorage.clear();
    window.history.replaceState({}, '', '/');

    useUiStore.setState({ theme: 'light', visualStyle: 'glass' });
    useRepoStore.setState({
      booting: false,
      repo: makeRepo(['main', 'feat/a', 'feat/b']),
      config: makeConfig(),
    });

    vi.spyOn(api, 'getDoctor').mockResolvedValue({
      platform: 'darwin',
      version: '0.3.0',
      cwd: '/tmp/dsh-demo',
      cwdIsGitRepo: true,
      cwdRepoPath: '/tmp/dsh-demo',
      activeRepoPath: '/tmp/dsh-demo',
      checks: [],
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    if (originalParentDescriptor) {
      Object.defineProperty(window, 'parent', originalParentDescriptor);
    }
    window.history.replaceState({}, '', '/');
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('非 harness-page 宿主（browser / desktop / harness-panel）不渲染 DSH 顶栏样式卡片且不向 window.parent 发送 bl:branch-count', async () => {
    attachMockParent();

    for (const host of ['browser', 'desktop', 'harness-panel'] as const) {
      window.history.replaceState({}, '', `/?host=${host}`);
      await act(async () => {
        useRepoStore.setState({ config: makeConfig({ host }), booting: false, repo: makeRepo(['main', 'feat/x']) });
        root.render(
          <>
            <BridgeProbe />
            <EnvTab hidden={false} config={makeConfig({ host })} onCleanWorktrees={async () => {}} />
            <AppearanceControls />
          </>,
        );
      });
      await flush();

      expect(container.querySelector('[data-testid="dsh-switch-style-section"]')).toBeNull();
      expect(container.querySelector('[data-testid="dsh-switch-style-compact-badge"]')).toBeNull();
      expect(container.querySelector('[data-testid="dsh-switch-style-recessed-segmented"]')).toBeNull();
      expect(container.querySelector('[data-testid="appearance-dsh-switch-section"]')).toBeNull();
    }

    expect(parentPostMessage).not.toHaveBeenCalled();
  });

  it('harness-page 宿主渲染双样式预览卡片（默认 compact-badge），点击切换写入 localStorage 并同源 postMessage，反向 message/storage 双向同步且拒收跨源消息', async () => {
    attachMockParent();
    window.history.replaceState({}, '', '/branch-lens/?host=harness-page');
    useRepoStore.setState({
      config: makeConfig({ host: 'harness-page' }),
      repo: makeRepo(['main', 'feat/a', 'feat/b', 'feat/c']),
    });

    await act(async () => {
      root.render(
        <>
          <EnvTab
            hidden={false}
            config={makeConfig({ host: 'harness-page' })}
            onCleanWorktrees={async () => {}}
          />
          <AppearanceControls />
        </>,
      );
    });
    await flush();

    const compactCard = container.querySelector(
      '[data-testid="dsh-switch-style-compact-badge"]',
    ) as HTMLButtonElement;
    const recessedCard = container.querySelector(
      '[data-testid="dsh-switch-style-recessed-segmented"]',
    ) as HTMLButtonElement;
    const appearanceRecessed = container.querySelector(
      '[data-testid="appearance-dsh-switch-recessed-segmented"]',
    ) as HTMLButtonElement;

    expect(compactCard).not.toBeNull();
    expect(recessedCard).not.toBeNull();
    expect(appearanceRecessed).not.toBeNull();

    // 默认选中 compact-badge，且内凹白键卡片实时显示 4 个分支角标
    expect(compactCard.getAttribute('aria-checked')).toBe('true');
    expect(recessedCard.getAttribute('aria-checked')).toBe('false');
    expect(container.querySelector('[data-testid="dsh-preview-branch-count"]')?.textContent).toBe('4');

    // REQ-040: 两张 DSH 顶栏预览卡均采用纯矢量「03 棱镜折枝」新徽标（无旧三点圆圈）
    for (const card of [compactCard, recessedCard]) {
      const previewMark = card.querySelector('[data-testid="brand-mark"]');
      expect(previewMark).not.toBeNull();
      expect(previewMark?.getAttribute('viewBox')).toBe('0 0 64 64');
      expect(previewMark?.querySelectorAll('circle')).toHaveLength(0);
      expect(Array.from(previewMark?.querySelectorAll('path') ?? []).map((p) => p.getAttribute('d'))).toEqual([
        BRAND_LOGO_TRUNK_PATH,
        BRAND_LOGO_BRANCH_PATH,
      ]);
    }

    // 点击「内凹白键」-> 写 localStorage + 同源 postMessage + AppearanceControls 同步选中
    await act(async () => {
      recessedCard.click();
    });

    expect(window.localStorage.getItem(DSH_SWITCH_STYLE_KEY)).toBe('recessed-segmented');
    expect(recessedCard.getAttribute('aria-checked')).toBe('true');
    expect(compactCard.getAttribute('aria-checked')).toBe('false');
    expect(appearanceRecessed.getAttribute('aria-checked')).toBe('true');
    expect(parentPostMessage).toHaveBeenCalledWith(
      {
        source: 'branch-lens-web',
        type: 'bl:switch-style',
        style: 'recessed-segmented',
      },
      window.location.origin,
    );

    // 跨源伪造消息必须被忽略
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://evil.example.com',
          data: {
            source: 'branch-lens-dsh',
            type: 'bl:switch-style',
            style: 'compact-badge',
          },
        }),
      );
    });
    expect(recessedCard.getAttribute('aria-checked')).toBe('true');

    // 同源来自 branch-lens-dsh 的反向切换消息实时同步回 compact-badge（且不回声刷 parent）
    parentPostMessage.mockClear();
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            source: 'branch-lens-dsh',
            type: 'bl:switch-style',
            style: DEFAULT_DSH_SWITCH_STYLE,
          },
        }),
      );
    });
    expect(compactCard.getAttribute('aria-checked')).toBe('true');
    expect(recessedCard.getAttribute('aria-checked')).toBe('false');
    expect(parentPostMessage).not.toHaveBeenCalled();

    // window storage 事件触发反向同步
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: DSH_SWITCH_STYLE_KEY,
          newValue: 'recessed-segmented',
        }),
      );
    });
    expect(recessedCard.getAttribute('aria-checked')).toBe('true');
    expect(compactCard.getAttribute('aria-checked')).toBe('false');
  });

  it('useHarnessPageBridge 在 booting 阶段不提前发 0，就绪及分支变更后同源推送 bl:branch-count 且同值去重', async () => {
    attachMockParent();
    window.history.replaceState({}, '', '/branch-lens/?host=harness-page');
    useRepoStore.setState({
      booting: true,
      repo: null,
      config: makeConfig({ host: 'harness-page' }),
    });

    await act(async () => {
      root.render(<BridgeProbe />);
    });
    expect(parentPostMessage).not.toHaveBeenCalled();

    // 启动完成且载入 3 个分支 -> 推送 3
    await act(async () => {
      useRepoStore.setState({
        booting: false,
        repo: makeRepo(['main', 'feat/1', 'feat/2']),
      });
    });
    expect(parentPostMessage).toHaveBeenCalledTimes(1);
    expect(parentPostMessage).toHaveBeenLastCalledWith(
      { source: 'branch-lens-web', type: 'bl:branch-count', count: 3 },
      window.location.origin,
    );

    // 相同分支数刷新 -> 去重不重复发送
    await act(async () => {
      useRepoStore.setState({
        repo: makeRepo(['main', 'feat/a', 'feat/b']),
      });
    });
    expect(parentPostMessage).toHaveBeenCalledTimes(1);

    // 分支数变化为 5 -> 推送 5
    await act(async () => {
      useRepoStore.setState({
        repo: makeRepo(['main', 'feat/a', 'feat/b', 'feat/c', 'feat/d']),
      });
    });
    expect(parentPostMessage).toHaveBeenCalledTimes(2);
    expect(parentPostMessage).toHaveBeenLastCalledWith(
      { source: 'branch-lens-web', type: 'bl:branch-count', count: 5 },
      window.location.origin,
    );

    // 非 booting 且无仓库 -> 推送 0
    await act(async () => {
      useRepoStore.setState({
        booting: false,
        repo: null,
      });
    });
    expect(parentPostMessage).toHaveBeenCalledTimes(3);
    expect(parentPostMessage).toHaveBeenLastCalledWith(
      { source: 'branch-lens-web', type: 'bl:branch-count', count: 0 },
      window.location.origin,
    );
  });

  it('AboutTab 在 health 与 config 均缺少 version 时兜底展示 v0.5.0', async () => {
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ok: true,
      name: 'branch-lens',
      version: '',
      pid: 12345,
      port: 4950,
      startedAt: '2026-11-28T10:00:00Z',
      dataHome: '~/.branch-lens',
      activeRepoPath: '/tmp/dsh-demo',
      apiLevel: 1,
      host: 'browser',
    } as HealthResponse);

    await act(async () => {
      root.render(<AboutTab hidden={false} config={makeConfig({ version: undefined })} />);
    });
    await flush();

    expect(container.querySelector('[data-testid="about-field-version"]')?.textContent).toContain(
      'v0.5.0',
    );
  });
});
