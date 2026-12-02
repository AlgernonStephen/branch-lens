// @vitest-environment jsdom
import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { VIEWPORT_PRESETS, useRepoStore } from '../../stores';
import type {
  AppConfigResponse,
  BranchNode,
  DepsPrewarmStatus,
  PreviewInstance,
  RepoTreeResponse,
} from '../../types';
import { formatDepsCacheBytes } from '../settings/RepoSettingsTab';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import {
  FramePlaceholder,
  extractRecentProgressLogs,
  stripAnsiAndCleanLine,
} from './views/FramePlaceholder';
import { StageCanvas } from './views/StageCanvas';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeBranch(ref: string, isBase = false): BranchNode {
  return {
    ref,
    label: ref,
    sha: `${ref}-sha`,
    shortSha: ref.slice(0, 7),
    subject: 'commit',
    author: 'dev',
    date: '2026-12-01T00:00:00Z',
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

function makeTree(overrides: Partial<RepoTreeResponse> = {}): RepoTreeResponse {
  return {
    repoPath: '/tmp/sample-repo',
    repoHash: 'hash-a',
    repoName: 'sample-repo',
    baseBranch: 'main',
    currentBranch: 'main',
    framework: 'vite',
    packageManager: 'pnpm',
    detectedDevCommand: 'pnpm dev',
    branches: [makeBranch('main', true), makeBranch('feat/ui')],
    instances: {},
    ...overrides,
  };
}

function makeConfig(overrides: Partial<AppConfigResponse> = {}): AppConfigResponse {
  return {
    sessionSources: createDefaultSessionSources(),
    sessionSourceStatuses: createDefaultSessionSourceStatuses(),
    activeRepoPath: '/tmp/sample-repo',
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

describe('REQ-045 对比等待态细粒度进度、实时日志合并与 repoStore 预热状态管理', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useRepoStore.setState({
      config: null,
      repo: null,
      booting: false,
      instances: {},
      instanceLogsByRef: {},
      depsPrewarmStatus: null,
      clearingDepsCache: false,
      refreshing: false,
      cleaning: false,
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  it('FramePlaceholder 在 installing 阶段透出后端细粒度 statusMessage、实时每秒递增已耗时（退 busy 自动清理定时器）与去 ANSI 清洗日志', async () => {
    vi.useFakeTimers();
    const baseNow = new Date('2026-12-01T10:00:10.000Z').getTime();
    vi.setSystemTime(baseNow);
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');

    const installingInst: PreviewInstance = {
      id: 'inst-1',
      ref: 'feat/ui',
      sha: 'abc1234',
      label: 'feat/ui',
      status: 'installing',
      statusMessage: '正在基于现有依赖增量安装…',
      upstreamPort: null,
      proxyPort: null,
      previewUrl: null,
      worktreePath: '/tmp/wt-feat-ui',
      startedAt: baseNow - 3000,
      lastUsedAt: baseNow,
      logs: [
        '   ',
        '\u001b[32mPackages: +12 -2\u001b[0m',
        'old progress\r\u001b[36mProgress: resolved 240, reused 238, downloaded 2\u001b[0m',
        '\u001b[1mDone in 2.4s\u001b[0m',
        '\u001b[33mBuilding native addons…\u001b[0m',
      ],
    };

    const commonProps = {
      role: '对比分支 B',
      branchRef: 'feat/ui',
      isTargetSlot: true,
      branches: [makeBranch('main', true), makeBranch('feat/ui')],
      baseRef: 'main',
      targetRef: 'feat/ui',
      onBaseChange: vi.fn(),
      onTargetChange: vi.fn(),
      onRetryStart: vi.fn(),
      onBackToTree: vi.fn(),
      onOpenLogs: vi.fn(),
    };

    await act(async () => {
      root.render(<FramePlaceholder {...commonProps} inst={installingInst} />);
    });

    // 1. 透出细粒度主文案与初始耗时（3s）
    expect(container.querySelector('[data-testid="frame-status-message"]')?.textContent).toBe(
      '正在基于现有依赖增量安装…',
    );
    expect(container.querySelector('[data-testid="frame-elapsed-time"]')?.textContent).toBe(
      '已耗时 3s',
    );

    // 2. 展示最新 3 行非空清洗日志（去 ANSI 转义码 + \r 覆盖），最后一行高亮标记 data-latest="true"
    const logBox = container.querySelector('[data-testid="frame-progress-logs"]')!;
    expect(logBox).not.toBeNull();
    const logLines = Array.from(logBox.children).map((el) => el.textContent);
    expect(logLines).toEqual([
      'Progress: resolved 240, reused 238, downloaded 2',
      'Done in 2.4s',
      'Building native addons…',
    ]);
    expect(logBox.textContent).not.toContain('\u001b');
    expect(logBox.children[2].getAttribute('data-latest')).toBe('true');

    // 3. 推进 2 秒，实时已耗时递增到 5s
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.querySelector('[data-testid="frame-elapsed-time"]')?.textContent).toBe(
      '已耗时 5s',
    );

    // 4. 更新 statusMessage 为接管后台预热，实时更新主文案
    await act(async () => {
      root.render(
        <FramePlaceholder
          {...commonProps}
          inst={{ ...installingInst, statusMessage: '正在接管后台依赖预热…' }}
        />,
      );
    });
    expect(container.querySelector('[data-testid="frame-status-message"]')?.textContent).toBe(
      '正在接管后台依赖预热…',
    );

    // 5. 退出 busy（stopped）时清理定时器
    clearIntervalSpy.mockClear();
    await act(async () => {
      root.render(
        <FramePlaceholder
          {...commonProps}
          inst={{ ...installingInst, status: 'stopped', statusMessage: '已停止' }}
        />,
      );
    });
    expect(clearIntervalSpy).toHaveBeenCalled();
    expect(container.querySelector('[data-testid="frame-elapsed-time"]')).toBeNull();
  });

  it('StageCanvas 优先合并 useRepoStore.instanceLogsByRef 实时日志传入 FramePlaceholder，并兼容仅传 inst.logs', async () => {
    const baseInst: PreviewInstance = {
      id: 'base-1',
      ref: 'main',
      sha: 'aaa',
      label: 'main',
      status: 'installing',
      statusMessage: '正在零拷贝复用依赖…',
      upstreamPort: null,
      proxyPort: null,
      previewUrl: null,
      worktreePath: null,
      startedAt: Date.now(),
      lastUsedAt: Date.now(),
      logs: ['inst-fallback-line'],
    };
    const targetInst: PreviewInstance = {
      id: 'target-1',
      ref: 'feat/ui',
      sha: 'bbb',
      label: 'feat/ui',
      status: 'installing',
      statusMessage: '正在安装依赖…',
      upstreamPort: null,
      proxyPort: null,
      previewUrl: null,
      worktreePath: null,
      startedAt: Date.now(),
      lastUsedAt: Date.now(),
      logs: ['old-target-log'],
    };

    useRepoStore.setState({
      instances: { main: baseInst, 'feat/ui': targetInst },
      instanceLogsByRef: {
        'feat/ui': [
          '\u001b[32madded 88 packages in 1s\u001b[0m',
          '\u001b[34mstarting vite dev server\u001b[0m',
        ],
      },
    });

    await act(async () => {
      root.render(
        <StageCanvas
          viewMode="split"
          holdingOriginal={false}
          sliderPos={50}
          opacity={50}
          draggingSlider={false}
          viewport={VIEWPORT_PRESETS[0]}
          branches={[makeBranch('main', true), makeBranch('feat/ui')]}
          baseRef="main"
          targetRef="feat/ui"
          baseLabel="main"
          targetLabel="feat/ui"
          baseUrl={null}
          targetUrl={null}
          baseInst={baseInst}
          targetInst={targetInst}
          sliderContainerRef={createRef<HTMLDivElement>()}
          iframeARef={createRef<HTMLIFrameElement>()}
          iframeBRef={createRef<HTMLIFrameElement>()}
          onDragStart={vi.fn()}
          onBaseChange={vi.fn()}
          onTargetChange={vi.fn()}
          onRetryStart={vi.fn()}
          onBackToTree={vi.fn()}
          onOpenLogs={vi.fn()}
        />,
      );
    });

    // A 侧 instanceLogsByRef 为空，兼容回退展示 inst.logs
    // B 侧优先展示 instanceLogsByRef 实时清洗后的最新日志
    const logBoxes = Array.from(container.querySelectorAll('[data-testid="frame-progress-logs"]'));
    expect(logBoxes).toHaveLength(2);
    expect(logBoxes[0].textContent).toContain('inst-fallback-line');
    expect(logBoxes[1].textContent).toContain('added 88 packages in 1s');
    expect(logBoxes[1].textContent).toContain('starting vite dev server');
    expect(logBoxes[1].textContent).not.toContain('old-target-log');

    // 追加实时日志流，FramePlaceholder 即刻刷新显示最新行
    await act(async () => {
      useRepoStore.getState().appendInstanceLogsBatch({
        'feat/ui': ['\u001b[32mready on http://127.0.0.1:5173\u001b[0m'],
      });
    });
    const updatedBLogs = container.querySelectorAll('[data-testid="frame-progress-logs"]')[1];
    expect(updatedBLogs.textContent).toContain('ready on http://127.0.0.1:5173');
  });

  it('repoStore.selectRepo 单参/透传选项、切仓重置旧仓预热状态、clearDepsCache 同步与工具函数边界正确', async () => {
    const staleStatus: DepsPrewarmStatus = {
      repoHash: 'hash-old',
      enabled: true,
      running: true,
      totalLocks: 4,
      readyLocks: 2,
      currentBranch: 'old-branch',
      currentPhase: 'installing',
      cacheEntries: 2,
      cacheBytes: 1024 * 1024,
    };
    const nextStatus: DepsPrewarmStatus = {
      repoHash: 'hash-new',
      enabled: true,
      running: true,
      totalLocks: 2,
      readyLocks: 0,
      currentBranch: 'main',
      currentPhase: 'scanning',
      cacheEntries: 0,
      cacheBytes: 0,
    };

    const selectRepoApiSpy = vi
      .spyOn(api, 'selectRepo')
      .mockResolvedValueOnce(makeTree({ repoPath: '/tmp/repo-one', repoHash: 'hash-one' }))
      .mockResolvedValueOnce(makeTree({ repoPath: '/tmp/repo-new', repoHash: 'hash-new' }));
    vi.spyOn(api, 'getConfig').mockResolvedValue(makeConfig());
    vi.spyOn(api, 'listTasks').mockResolvedValue([]);
    vi.spyOn(api, 'getAgentStatus').mockResolvedValue({
      codex: { installed: true, model: 'gpt-6.2-sol' },
    });
    vi.spyOn(api, 'getDepsPrewarmStatus').mockResolvedValue(nextStatus);
    const clearSpy = vi.spyOn(api, 'clearDepsCache').mockResolvedValue({
      ok: true,
      removedEntries: 1,
      freedBytes: 12 * 1024 * 1024,
      status: { ...nextStatus, running: false, currentPhase: 'idle', cacheEntries: 0, cacheBytes: 0 },
    });

    // 1. 不带 options 调用 selectRepo → 严格单参转发给 api.selectRepo
    useRepoStore.setState({ depsPrewarmStatus: staleStatus });
    await useRepoStore.getState().selectRepo('/tmp/repo-one');
    expect(selectRepoApiSpy.mock.calls[0]).toEqual(['/tmp/repo-one']);

    // 2. 带 { prewarmAllBranches: true } 调用 selectRepo → 透传并加载新仓状态
    await useRepoStore.getState().selectRepo('/tmp/repo-new', { prewarmAllBranches: true });
    expect(selectRepoApiSpy.mock.calls[1]).toEqual(['/tmp/repo-new', { prewarmAllBranches: true }]);
    await vi.waitFor(() => {
      expect(useRepoStore.getState().depsPrewarmStatus?.repoHash).toBe('hash-new');
    });

    // 3. clearDepsCache 同步更新 store 状态并复位 clearingDepsCache
    const cleared = await useRepoStore.getState().clearDepsCache();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(cleared.removedEntries).toBe(1);
    expect(useRepoStore.getState().clearingDepsCache).toBe(false);
    expect(useRepoStore.getState().depsPrewarmStatus?.running).toBe(false);

    // 4. 体积格式化与 ANSI 清洗边界
    expect(formatDepsCacheBytes(0)).toBe('0 B');
    expect(formatDepsCacheBytes(512)).toBe('512 B');
    expect(formatDepsCacheBytes(12.4 * 1024)).toBe('12.4 KB');
    expect(formatDepsCacheBytes(480 * 1024 * 1024)).toBe('480 MB');
    expect(formatDepsCacheBytes(1.2 * 1024 * 1024 * 1024)).toBe('1.2 GB');
    expect(stripAnsiAndCleanLine('\u001b]0;title\u0007\u001b[32mOK\u001b[0m')).toBe('OK');
    expect(extractRecentProgressLogs(['a\nb', '  ', '\u001b[31mc\u001b[0m', 'd'], 3)).toEqual([
      'b',
      'c',
      'd',
    ]);
  });
});
