// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import {
  useAnnotationStore,
  useCompareStore,
  useRepoStore,
  useTaskStore,
  useUiStore,
} from '../stores';
import type { AppConfigResponse, RepoTreeResponse } from '../types';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../ui/sessionSourcesMeta';
import { DESKTOP_SILENT_UPDATE_CHECK_DELAY_MS, useDesktopBridge } from './useDesktopBridge';
import type { BranchLensDesktopBridge, DesktopMenuAction } from './useHost';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeMockConfig(activeRepoPath = '/Users/dev/opened-from-menu'): AppConfigResponse {
  return {
    sessionSources: createDefaultSessionSources(),
    sessionSourceStatuses: createDefaultSessionSourceStatuses(),
    activeRepoPath,
    recentRepos: [],
    repoConfig: { defaultRoute: '/dashboard' },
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
    host: 'desktop',
  };
}

function makeMockTree(repoPath = '/Users/dev/opened-from-menu'): RepoTreeResponse {
  return {
    repoPath,
    repoHash: `hash-${repoPath.split('/').pop() || 'repo'}`,
    repoName: repoPath.split('/').pop() || 'repo',
    baseBranch: 'main',
    currentBranch: 'main',
    framework: 'vite',
    packageManager: 'npm',
    detectedDevCommand: 'npm run dev',
    branches: [],
    instances: {},
  };
}

describe('REQ-011 useDesktopBridge 原生动作订阅与窗口拖拽打开目录', () => {
  let container: HTMLDivElement;
  let root: Root;
  let latestDropActive = false;

  const Probe: React.FC = () => {
    const { dropActive } = useDesktopBridge();
    latestDropActive = dropActive;
    return React.createElement('div', { 'data-drop-active': dropActive ? 'true' : 'false' });
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    latestDropActive = false;
    window.history.replaceState({}, '', '/?host=desktop');
    delete window.branchLensDesktop;

    useUiStore.setState({
      mode: 'tree',
      theme: 'light',
      settingsOpen: false,
      settingsTab: 'ai',
      taskPanelOpen: false,
      desktopUpdateCheckSeq: 0,
      desktopUpdateAvailable: false,
      latestDesktopUpdate: null,
      toasts: [],
      globalError: null,
    });
    useCompareStore.setState({
      compareBaseRef: null,
      compareTargetRef: null,
      route: '/',
    });
    useRepoStore.setState({
      config: makeMockConfig(),
      repo: makeMockTree(),
      booting: false,
      instances: {},
    });
    useTaskStore.getState().resetTaskState();

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    delete window.branchLensDesktop;
    window.history.replaceState({}, '', '/');
  });

  it('响应全部 6 种原生桌面动作并在组件卸载时清理 onAction 订阅', async () => {
    let emitAction: ((action: DesktopMenuAction) => void) | null = null;
    const unsubscribeSpy = vi.fn();

    const bridge: BranchLensDesktopBridge = {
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
      onAction: vi.fn((listener) => {
        emitAction = listener;
        return unsubscribeSpy;
      }),
    };
    window.branchLensDesktop = bridge;

    const getConfigSpy = vi.spyOn(api, 'getConfig').mockResolvedValue(makeMockConfig());
    const getTreeSpy = vi.spyOn(api, 'getRepoTree').mockResolvedValue(makeMockTree());
    const listTasksSpy = vi.spyOn(api, 'listTasks').mockResolvedValue([
      {
        id: 'task-42',
        repoHash: 'aabbccddeeff',
        kind: 'visual-fix',
        title: '来自通知的任务',
        instruction: '检查详情',
        sourceRef: 'main',
        taskBranch: 'bl/task-42',
        worktreePath: null,
        context: {},
        mode: 'direct',
        agent: 'codex',
        status: 'done',
        createdAt: '2026-11-28T00:00:00Z',
        updatedAt: '2026-11-28T00:01:00Z',
      },
    ]);
    const getTaskEventsSpy = vi.spyOn(api, 'getTaskEvents').mockResolvedValue([]);
    const getAgentStatusSpy = vi.spyOn(api, 'getAgentStatus').mockResolvedValue({
      codex: { installed: true, model: 'gpt-6.2-astra' },
    });
    const enterAnnotateSpy = vi
      .spyOn(useAnnotationStore.getState(), 'enterAnnotate')
      .mockResolvedValue(undefined);

    await act(async () => {
      root.render(React.createElement(Probe));
    });

    expect(bridge.onAction).toHaveBeenCalledTimes(1);
    expect(emitAction).not.toBeNull();

    // 1. open-repo：切换至新仓库且 SSE 尚未送达时，前端同步最新 config 与树并回到 tree
    useRepoStore.setState({
      config: makeMockConfig('/Users/dev/previous-repo'),
      repo: makeMockTree('/Users/dev/previous-repo'),
    });
    await act(async () => {
      emitAction!({ type: 'open-repo', repoPath: '/Users/dev/opened-from-menu' });
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(getConfigSpy).toHaveBeenCalledTimes(1);
    expect(getTreeSpy).toHaveBeenCalledTimes(1);
    expect(getAgentStatusSpy).toHaveBeenCalled();
    expect(useCompareStore.getState().route).toBe('/dashboard');
    expect(useUiStore.getState().mode).toBe('tree');

    // 2. navigate-mode：chronicle 正常直达；compare 未选分支时温和退回 tree；选中后可进入 annotate
    await act(async () => {
      emitAction!({ type: 'navigate-mode', mode: 'chronicle' });
    });
    expect(useUiStore.getState().mode).toBe('chronicle');

    await act(async () => {
      emitAction!({ type: 'navigate-mode', mode: 'compare' });
    });
    expect(useUiStore.getState().mode).toBe('tree');

    useCompareStore.setState({ compareBaseRef: 'main', compareTargetRef: 'feat/ui' });
    await act(async () => {
      emitAction!({ type: 'navigate-mode', mode: 'annotate' });
    });
    expect(enterAnnotateSpy).toHaveBeenCalledWith('main', 'feat/ui', undefined);

    // 3. open-settings（指定 tab 与默认 ai）
    await act(async () => {
      emitAction!({ type: 'open-settings', tab: 'agent' });
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('agent');

    await act(async () => {
      emitAction!({ type: 'open-settings' });
    });
    expect(useUiStore.getState().settingsTab).toBe('ai');

    // 4. open-task：打开任务抽屉、按需先拉取列表再选中目标任务（防竞态覆盖）
    await act(async () => {
      emitAction!({ type: 'open-task', taskId: 'task-42' });
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(useUiStore.getState().taskPanelOpen).toBe(true);
    expect(useTaskStore.getState().selectedTaskId).toBe('task-42');
    expect(listTasksSpy).toHaveBeenCalled();
    expect(getTaskEventsSpy).toHaveBeenCalledWith('task-42');

    // 5. toggle-theme
    await act(async () => {
      emitAction!({ type: 'toggle-theme' });
    });
    expect(useUiStore.getState().theme).toBe('dark');

    // 6. check-updates：切至关于 Tab 并递增触发信号
    const beforeSeq = useUiStore.getState().desktopUpdateCheckSeq;
    await act(async () => {
      emitAction!({ type: 'check-updates' });
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('about');
    expect(useUiStore.getState().desktopUpdateCheckSeq).toBe(beforeSeq + 1);

    // 卸载时清理 onAction 监听
    await act(async () => {
      root.unmount();
    });
    expect(unsubscribeSpy).toHaveBeenCalledTimes(1);
    root = createRoot(container);
  });

  it('窗口拖拽本地目录触发浮层，松手调用 resolveDroppedPath 并打开仓库；无效拖入弹出温和提示', async () => {
    const resolveDroppedPath = vi
      .fn()
      .mockReturnValueOnce('/Users/dev/dropped-repo')
      .mockReturnValueOnce(null);
    const selectRepoSpy = vi
      .spyOn(useRepoStore.getState(), 'selectRepo')
      .mockResolvedValue(undefined);

    window.branchLensDesktop = {
      platform: 'darwin',
      isMac: true,
      pickFolder: vi.fn().mockResolvedValue(null),
      resolveDroppedPath,
      notify: vi.fn().mockResolvedValue(true),
      getVersions: vi.fn(),
      checkForUpdates: vi.fn(),
      openDataDir: vi.fn(),
      onAction: vi.fn().mockReturnValue(() => {}),
    };

    await act(async () => {
      root.render(React.createElement(Probe));
    });
    expect(latestDropActive).toBe(false);

    // dragenter 含 Files 激活浮层
    const dragEnterEv = new Event('dragenter', { cancelable: true }) as DragEvent;
    Object.defineProperty(dragEnterEv, 'dataTransfer', {
      value: { types: ['Files'] },
    });
    await act(async () => {
      window.dispatchEvent(dragEnterEv);
    });
    expect(latestDropActive).toBe(true);

    // drop 有效目录 -> resolveDroppedPath + selectRepo + 关闭浮层
    const fakeFile = new File([''], 'dropped-repo');
    const dropEv = new Event('drop', { cancelable: true }) as DragEvent;
    Object.defineProperty(dropEv, 'dataTransfer', {
      value: { types: ['Files'], files: [fakeFile] },
    });
    await act(async () => {
      window.dispatchEvent(dropEv);
    });
    expect(latestDropActive).toBe(false);
    expect(resolveDroppedPath).toHaveBeenCalledWith(fakeFile);
    expect(selectRepoSpy).toHaveBeenCalledWith('/Users/dev/dropped-repo');

    // drop 无法识别路径 -> 弹出温和 warning toast，不抛错
    const badDropEv = new Event('drop', { cancelable: true }) as DragEvent;
    Object.defineProperty(badDropEv, 'dataTransfer', {
      value: { types: ['Files'], files: [fakeFile] },
    });
    await act(async () => {
      window.dispatchEvent(badDropEv);
    });
    expect(useUiStore.getState().toasts.some((t) => t.title.includes('未识别到本地文件夹路径'))).toBe(
      true,
    );
  });

  it('浏览器模式下不订阅 onAction 也不响应桌面拖拽', async () => {
    window.history.replaceState({}, '', '/?host=browser');
    const onActionSpy = vi.fn().mockReturnValue(() => {});
    window.branchLensDesktop = {
      platform: 'darwin',
      isMac: true,
      pickFolder: vi.fn().mockResolvedValue(null),
      resolveDroppedPath: vi.fn().mockReturnValue('/should/not/open'),
      notify: vi.fn().mockResolvedValue(true),
      getVersions: vi.fn(),
      checkForUpdates: vi.fn(),
      openDataDir: vi.fn(),
      onAction: onActionSpy,
    };

    await act(async () => {
      root.render(React.createElement(Probe));
    });
    expect(onActionSpy).not.toHaveBeenCalled();

    const dragEnterEv = new Event('dragenter', { cancelable: true }) as DragEvent;
    Object.defineProperty(dragEnterEv, 'dataTransfer', { value: { types: ['Files'] } });
    await act(async () => {
      window.dispatchEvent(dragEnterEv);
    });
    expect(latestDropActive).toBe(false);
  });

  it('Phase 3.4 消除双重树水合：repoStore 已处同仓或 getConfig 期间由 SSE 送达同仓快照时跳过重复拉树，仅路径确实不同才拉树', async () => {
    let emitAction: ((action: DesktopMenuAction) => void) | null = null;
    window.branchLensDesktop = {
      platform: 'darwin',
      isMac: true,
      pickFolder: vi.fn().mockResolvedValue(null),
      resolveDroppedPath: vi.fn().mockReturnValue(null),
      notify: vi.fn().mockResolvedValue(true),
      getVersions: vi.fn(),
      checkForUpdates: vi.fn(),
      openDataDir: vi.fn(),
      onAction: vi.fn((listener) => {
        emitAction = listener;
        return () => {};
      }),
    };

    const getConfigSpy = vi.spyOn(api, 'getConfig').mockResolvedValue(makeMockConfig('/Users/dev/opened-from-menu'));
    const getTreeSpy = vi.spyOn(api, 'getRepoTree').mockResolvedValue(makeMockTree('/Users/dev/another-repo'));
    vi.spyOn(api, 'listTasks').mockResolvedValue([]);
    vi.spyOn(api, 'getAgentStatus').mockResolvedValue({ codex: { installed: true, model: 'gpt-6.2-sol' } });

    await act(async () => {
      root.render(React.createElement(Probe));
    });

    // 场景 1：repoStore 已处于同一 repoPath（如主进程 POST /api/repo/select 后 SSE 已提前水合），允许末尾斜杠差异 -> 仅刷新 config，零次 getRepoTree
    useUiStore.setState({ mode: 'chronicle' });
    useRepoStore.setState({
      repo: makeMockTree('/Users/dev/opened-from-menu'),
    });
    await act(async () => {
      emitAction!({ type: 'open-repo', repoPath: '/Users/dev/opened-from-menu/' });
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(getConfigSpy).toHaveBeenCalledTimes(1);
    expect(getTreeSpy).not.toHaveBeenCalled();
    expect(useCompareStore.getState().route).toBe('/dashboard');
    expect(useUiStore.getState().mode).toBe('tree');

    // 场景 2：收到 open-repo 时尚未切仓，但在 await getConfig() 期间 SSE repo:update 送达了同仓树 -> 依然跳过 getRepoTree
    getConfigSpy.mockClear();
    getTreeSpy.mockClear();
    useRepoStore.setState({ repo: makeMockTree('/Users/dev/previous-repo') });
    let resolveConfig: ((cfg: AppConfigResponse) => void) | null = null;
    getConfigSpy.mockImplementationOnce(
      () =>
        new Promise<AppConfigResponse>((resolve) => {
          resolveConfig = resolve;
        }),
    );

    await act(async () => {
      emitAction!({ type: 'open-repo', repoPath: '/Users/dev/sse-hydrated' });
      await new Promise((r) => setTimeout(r, 5));
      // 模拟 SSE repo:update 在 getConfig 完成前抵达
      useRepoStore.getState().applyRepoTreeSnapshot(makeMockTree('/Users/dev/sse-hydrated'));
      resolveConfig!(makeMockConfig('/Users/dev/sse-hydrated'));
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(getConfigSpy).toHaveBeenCalledTimes(1);
    expect(getTreeSpy).not.toHaveBeenCalled();

    // 场景 3：目标路径与当前 repoStore 不同且无 SSE 送达 -> 兜底调用一次 getRepoTree
    getConfigSpy.mockClear();
    getTreeSpy.mockClear();
    getConfigSpy.mockResolvedValueOnce(makeMockConfig('/Users/dev/another-repo'));
    useRepoStore.setState({ repo: makeMockTree('/Users/dev/previous-repo') });
    await act(async () => {
      emitAction!({ type: 'open-repo', repoPath: '/Users/dev/another-repo' });
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(getConfigSpy).toHaveBeenCalledTimes(1);
    expect(getTreeSpy).toHaveBeenCalledTimes(1);
  });

  it('REQ-049 深链 ?host=desktop&action=check-updates 自动打开设置→关于、触发检查更新并清理 URL 中的 action 参数', async () => {
    window.history.replaceState({}, '', '/?host=desktop&action=check-updates&mode=tree');
    const silentCheckSpy = vi.spyOn(api, 'checkDesktopUpdate').mockResolvedValue({
      status: 'up-to-date',
      currentVersion: '0.4.0',
      canAutoInstall: true,
      message: '当前已是最新版本',
    });

    await act(async () => {
      root.render(React.createElement(Probe));
    });

    const ui = useUiStore.getState();
    expect(ui.settingsOpen).toBe(true);
    expect(ui.settingsTab).toBe('about');
    expect(ui.desktopUpdateCheckSeq).toBe(1);
    // 已清除 action 参数，保留 host=desktop 与 mode=tree，刷新页面不会重复触发
    expect(window.location.search).toBe('?host=desktop&mode=tree');
    expect(silentCheckSpy).not.toHaveBeenCalled();
  });

  it('REQ-049 桌面轻壳启动延迟静默查更新：发现新版本时缓存到 uiStore 供顶栏微蓝点与关于页秒显，失败时完全静默不打扰', async () => {
    vi.useFakeTimers();
    try {
      delete window.branchLensDesktop;
      window.history.replaceState({}, '', '/?host=desktop');

      const updatePayload = {
        status: 'available' as const,
        currentVersion: '0.3.8',
        latestVersion: '0.4.0',
        assetSize: 7_025_459,
        releaseNotes: '原生 Swift 6 轻壳瘦身 94.6%',
        releaseUrl: 'https://github.com/AlgernonStephen/branch-lens/releases/tag/v0.4.0',
        downloadUrl:
          'https://github.com/AlgernonStephen/branch-lens/releases/download/v0.4.0/BranchLens-0.4.0-arm64.dmg',
        sha256: 'a'.repeat(64),
        canAutoInstall: true,
        message: '发现新版枝镜',
      };
      const checkSpy = vi.spyOn(api, 'checkDesktopUpdate').mockResolvedValueOnce(updatePayload);

      await act(async () => {
        root.render(React.createElement(Probe));
      });
      // 首屏立刻渲染不阻塞、未立即发请求
      expect(checkSpy).not.toHaveBeenCalled();
      expect(useUiStore.getState().desktopUpdateAvailable).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(DESKTOP_SILENT_UPDATE_CHECK_DELAY_MS + 20);
      });

      expect(checkSpy).toHaveBeenCalledTimes(1);
      expect(useUiStore.getState().desktopUpdateAvailable).toBe(true);
      expect(useUiStore.getState().latestDesktopUpdate).toEqual(updatePayload);
      expect(useUiStore.getState().toasts).toHaveLength(0);
      expect(useUiStore.getState().globalError).toBeNull();

      // Chrome 轻壳不拦截窗口内拖入文件事件（保护反馈附件拖拽等正常交互）
      const dragEnterEv = new Event('dragenter', { cancelable: true }) as DragEvent;
      Object.defineProperty(dragEnterEv, 'dataTransfer', { value: { types: ['Files'] } });
      await act(async () => {
        window.dispatchEvent(dragEnterEv);
      });
      expect(latestDropActive).toBe(false);

      // 静默查更新网络失败时绝不弹窗、不写 globalError
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      useUiStore.setState({
        desktopUpdateAvailable: false,
        latestDesktopUpdate: null,
        desktopUpdateCheckSeq: 0,
        toasts: [],
        globalError: null,
      });
      checkSpy.mockRejectedValueOnce(new Error('network offline'));

      await act(async () => {
        root.render(React.createElement(Probe));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(DESKTOP_SILENT_UPDATE_CHECK_DELAY_MS + 20);
      });
      expect(checkSpy).toHaveBeenCalledTimes(2);
      expect(useUiStore.getState().desktopUpdateAvailable).toBe(false);
      expect(useUiStore.getState().toasts).toHaveLength(0);
      expect(useUiStore.getState().globalError).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
