import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { isSameOrSubdirPath, normalizeFsPath } from '../hooks/useDshSwitchStyle';
import { dispatchServerEvent } from '../hooks/useServerEvents';
import { clearDiffCache } from './diffStore';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../ui/sessionSourcesMeta';
import {
  MAX_CHRONICLE_CACHE_ENTRIES,
  MAX_CHRONICLE_CACHE_REPOS,
  getCachedChronicle,
  getChronicleCacheStats,
  invalidateChronicleCache,
  setCachedChronicle,
} from './chronicleStore';
import {
  CODE_DIFF_MODE_STORAGE_KEY,
  MANUAL_REGIONS_STORAGE_KEY,
  MAX_PERSISTED_MANUAL_REGION_KEYS,
  STYLE_STORAGE_KEY,
  THEME_STORAGE_KEY,
  readStoredManualRegions,
  useAnalysisStore,
  useAnnotationStore,
  useChronicleStore,
  useCompareStore,
  useDiffStore,
  useRepoStore,
  useSnapshotStore,
  useTaskStore,
  useUiStore,
} from './index';
import type {
  AgentTask,
  AnnotationResult,
  AppConfigResponse,
  BranchNode,
  PreviewInstance,
  RepoTreeResponse,
} from '../types';

function makeBranch(overrides: Partial<BranchNode> = {}): BranchNode {
  return {
    ref: 'main',
    label: 'main',
    sha: 'aaa111',
    shortSha: 'aaa111',
    subject: 'init',
    author: 'dev',
    date: '2026-01-01T00:00:00Z',
    relativeDate: '刚刚',
    isWorkingTree: false,
    isCurrent: true,
    isBase: true,
    parentBranch: null,
    mergeBaseSha: null,
    mergeBaseShortSha: null,
    ahead: 0,
    behind: 0,
    aheadOfParent: 0,
    lane: 0,
    colorIndex: 0,
    changedFilesCount: 0,
    changedFrontendFilesCount: 0,
    changedFiles: [],
    recentCommits: [],
    ...overrides,
  };
}

function makeTree(branches: BranchNode[] = [makeBranch()]): RepoTreeResponse {
  return {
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
}

function makeConfig(overrides: Partial<AppConfigResponse> = {}): AppConfigResponse {
  return {
    sessionSources: createDefaultSessionSources(),
    sessionSourceStatuses: createDefaultSessionSourceStatuses(),
    activeRepoPath: '/tmp/demo',
    recentRepos: [],
    repoConfig: {},
    ai: {
      provider: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: 'gemini-2.5-flash',
      hasApiKey: false,
      apiKeyMasked: '',
      autoAnalyzeNewBranches: true,
      autoPreloadAi: true,
    },
    chromePath: null,
    ...overrides,
  };
}

describe('R2 domain stores & SSE dispatch', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useUiStore.setState({
      theme: 'light',
      visualStyle: 'glass',
      mode: 'tree',
      logOpen: false,
      settingsOpen: false,
      globalError: null,
      initRepoInput: '',
    });
    useRepoStore.setState({
      config: null,
      repo: null,
      booting: true,
      instances: {},
      instanceLogsByRef: {},
      refreshing: false,
      cleaning: false,
    });
    useCompareStore.setState({
      compareBaseRef: null,
      compareTargetRef: null,
      resolvedPairKey: null,
      route: '/',
      compareTargets: [],
      allRoutes: [],
      changeSummary: null,
      compareSurface: 'visual',
      codeDiffMode: 'plain',
      hasSavedSession: false,
      mockAuthEnabled: false,
      sessionSyncVersion: 0,
    });
    useAnnotationStore.setState({
      annotation: null,
      annotating: false,
      annotateProgress: '',
      annotateError: null,
      manualRegionsByKey: {},
    });
    useTaskStore.setState({
      tasks: [],
      selectedTaskId: null,
      eventsByTaskId: {},
      eventMapByTaskId: {},
      historyLoaded: {},
      truncatedByTaskId: {},
      loadingTasks: false,
      loadingEvents: {},
    });
    useSnapshotStore.getState().resetSnapshotState();
    useAnalysisStore.setState({
      batchAnalyzing: false,
      analyzingRefs: {},
      analysisProgress: '',
    });
    clearDiffCache();
    useDiffStore.setState({
      diffOpen: false,
      diffLoading: false,
      diffData: null,
      diffError: null,
      diffPair: null,
    });
  });

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it('theme 和 visualStyle 使用原 localStorage key 和原始字符串格式（非 JSON 包裹）', () => {
    const store = new Map<string, string>();
    (globalThis as unknown as { window: { localStorage: Storage } }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        clear: () => store.clear(),
        key: () => null,
        length: 0,
      },
    };

    useUiStore.getState().toggleTheme();
    useUiStore.getState().toggleStyle();

    expect(store.get(THEME_STORAGE_KEY)).toBe('dark');
    expect(store.get(STYLE_STORAGE_KEY)).toBe('sheet');
    expect(useUiStore.getState().theme).toBe('dark');
    expect(useUiStore.getState().visualStyle).toBe('sheet');
  });

  it('togglePick 保持原 A/B 选择与替换规则', () => {
    const { togglePick } = useCompareStore.getState();
    togglePick('main');
    expect(useCompareStore.getState().compareBaseRef).toBe('main');
    expect(useCompareStore.getState().compareTargetRef).toBeNull();

    togglePick('feat-a');
    expect(useCompareStore.getState().compareTargetRef).toBe('feat-a');

    togglePick('feat-b');
    expect(useCompareStore.getState().compareBaseRef).toBe('main');
    expect(useCompareStore.getState().compareTargetRef).toBe('feat-b');

    togglePick('main');
    expect(useCompareStore.getState().compareBaseRef).toBeNull();
  });

  it('selectRepo 重置关联 store 并严格按 selectRepo → getConfig 顺序执行', async () => {
    const order: string[] = [];
    const tree = makeTree([makeBranch(), makeBranch({ ref: 'feat-x', isBase: false })]);
    const cfg = makeConfig();
    vi.spyOn(api, 'selectRepo').mockImplementation(async () => {
      order.push('selectRepo');
      return tree;
    });
    vi.spyOn(api, 'getConfig').mockImplementation(async () => {
      order.push('getConfig');
      return cfg;
    });

    useSnapshotStore.setState({
      showThumbs: true,
      batchSnapshotting: true,
      snapshottingRef: 'feat-x',
      snapshotProgress: 'working',
      thumbnailVersions: { 'feat-x': 2 },
    });
    useAnalysisStore.setState({
      batchAnalyzing: true,
      analyzingRefs: { 'feat-x': true },
      analysisProgress: 'analyzing',
    });
    useCompareStore.setState({
      allRoutes: [
        {
          route: '/old',
          resolvedRoute: '/old',
          label: '旧页',
          sourceFile: 'src/Old.tsx',
          framework: 'react-router',
          noLogin: true,
          isParameterized: false,
          affected: false,
          changedFiles: [],
          score: 1,
        },
      ],
      mockAuthEnabled: true,
    });
    useUiStore.setState({ mode: 'compare', globalError: 'old error' });

    await useRepoStore.getState().selectRepo('/tmp/demo');

    expect(order).toEqual(['selectRepo', 'getConfig']);
    expect(useUiStore.getState().globalError).toBeNull();
    expect(useUiStore.getState().mode).toBe('tree');
    expect(useSnapshotStore.getState().showThumbs).toBe(false);
    expect(useSnapshotStore.getState().batchSnapshotting).toBe(false);
    expect(useSnapshotStore.getState().snapshottingRef).toBeNull();
    expect(useSnapshotStore.getState().thumbnailVersions).toEqual({});
    expect(useAnalysisStore.getState().analyzingRefs).toEqual({});
    expect(useCompareStore.getState().compareBaseRef).toBe('main');
    expect(useCompareStore.getState().compareTargetRef).toBeNull();
    expect(useCompareStore.getState().allRoutes).toEqual([]);
    expect(useCompareStore.getState().mockAuthEnabled).toBe(false);
    expect(useRepoStore.getState().config).toEqual(cfg);
  });

  it('diffStore.openFileDiff 失败时设置 diffError 并在 finally 中复位 diffLoading', async () => {
    vi.spyOn(api, 'getBranchDiff').mockRejectedValue(new Error('读取 diff 失败'));

    await useDiffStore.getState().openFileDiff('main', 'feat-a', 'src/App.tsx');

    const state = useDiffStore.getState();
    expect(state.diffOpen).toBe(true);
    expect(state.diffLoading).toBe(false);
    expect(state.diffError).toBe('读取 diff 失败');
    expect(state.diffPair).toEqual({ base: 'main', target: 'feat-a' });
  });

  it('dispatchServerEvent 正确分发所有 6 类 SSE 事件', () => {
    const tree = makeTree([makeBranch({ ref: 'main' }), makeBranch({ ref: 'feat-1', isBase: false })]);
    useRepoStore.setState({ repo: tree });

    const inst: PreviewInstance = {
      id: '1',
      ref: 'feat-1',
      sha: 'bbb',
      label: 'feat-1',
      status: 'ready',
      statusMessage: '就绪',
      upstreamPort: 4410,
      proxyPort: 4411,
      previewUrl: 'http://127.0.0.1:4411',
      worktreePath: null,
      startedAt: 1,
      lastUsedAt: 1,
      logs: Array.from({ length: 250 }, (_, i) => `line-${i}`),
    };
    dispatchServerEvent({ type: 'instance:update', data: inst });
    expect(useRepoStore.getState().instances['feat-1']).toEqual(inst);
    const instancesRefBeforeLog = useRepoStore.getState().instances;

    dispatchServerEvent({ type: 'instance:log', data: { ref: 'feat-1', line: 'line-250' } });
    // instance:log 独立写入 instanceLogsByRef，绝不重建 instances 引用
    expect(useRepoStore.getState().instances).toBe(instancesRefBeforeLog);
    const logs = useRepoStore.getState().instanceLogsByRef['feat-1'];
    expect(logs).toHaveLength(250);
    expect(logs[0]).toBe('line-1');
    expect(logs[249]).toBe('line-250');

    dispatchServerEvent({ type: 'ai:progress', data: { message: '正在生成批注…' } });
    expect(useAnnotationStore.getState().annotateProgress).toBe('正在生成批注…');

    dispatchServerEvent({
      type: 'snapshot:update',
      data: { ref: 'feat-1', thumbnailUrl: '/thumb.png', message: '完成 1/2' },
    });
    expect(useSnapshotStore.getState().snapshotProgress).toBe('完成 1/2');
    expect(useRepoStore.getState().repo?.branches.find((b) => b.ref === 'feat-1')?.thumbnailUrl).toBe(
      '/thumb.png',
    );

    dispatchServerEvent({
      type: 'analysis:update',
      data: { ref: 'feat-1', status: 'analyzing', message: '分析中' },
    });
    expect(useAnalysisStore.getState().analyzingRefs['feat-1']).toBe(true);
    expect(useAnalysisStore.getState().analysisProgress).toBe('分析中');

    dispatchServerEvent({
      type: 'analysis:update',
      data: {
        ref: 'feat-1',
        status: 'ok',
        message: '',
        analysis: {
          ref: 'feat-1',
          sha: 'bbb',
          comparedToRef: 'main',
          comparedToSha: 'aaa111',
          comparedToLabel: 'main',
          summary: '新增按钮',
          highlights: [],
          tags: [],
          aiPowered: true,
          usedScreenshots: false,
          createdAt: '2026-01-01T00:00:00Z',
        },
      },
    });
    expect(useAnalysisStore.getState().analyzingRefs['feat-1']).toBeUndefined();
    expect(useRepoStore.getState().repo?.branches.find((b) => b.ref === 'feat-1')?.aiSummary).toBe(
      '新增按钮',
    );

    const nextTree = makeTree([makeBranch({ ref: 'main', subject: 'updated' })]);
    dispatchServerEvent({ type: 'repo:update', data: nextTree });
    expect(useRepoStore.getState().repo?.branches[0].subject).toBe('updated');
  });

  it('BL-QA-22 & BL-QA-03: selectBase / selectTarget 先判定 changeSummary.mode，纯后端零 Vite 启动并自动切代码对比，中途切对丢弃过期响应', async () => {
    const makeReadyInst = (ref: string): PreviewInstance => ({
      id: ref,
      ref,
      sha: `${ref}-sha`,
      label: ref,
      status: 'ready',
      statusMessage: '就绪',
      upstreamPort: 4410,
      proxyPort: 4411,
      previewUrl: 'http://127.0.0.1:4411',
      worktreePath: null,
      startedAt: 1,
      lastUsedAt: 1,
      logs: [],
    });
    const startSpy = vi.spyOn(api, 'startInstance').mockImplementation(async ({ ref }) => makeReadyInst(ref));

    // 1. REQ-050: 仅选非纯后端 base（target 为空）进入 compare 时自动启动 main；已 ready 后重复选择不重拉
    useCompareStore.setState({ compareBaseRef: 'main', compareTargetRef: null, compareSurface: 'visual' });
    useCompareStore.getState().changeMode('compare');
    await vi.waitFor(() => {
      expect(startSpy).toHaveBeenCalledTimes(1);
    });
    expect(startSpy).toHaveBeenCalledWith(expect.objectContaining({ ref: 'main' }));
    await useCompareStore.getState().selectBase('main');
    expect(startSpy).toHaveBeenCalledTimes(1);
    startSpy.mockClear();

    // 2. 下拉选择纯后端分支 target：先查 getCompareTargets，判定 mode === 'code' 后自动切 code 舞台且不启动任何 Vite
    const targetsSpy = vi
      .spyOn(api, 'getCompareTargets')
      .mockResolvedValueOnce({
        baseRef: 'main',
        targetRef: 'feat/backend-only',
        recommendedRoute: '/',
        targets: [],
        allRoutes: [],
        hasSavedSession: false,
        changeSummary: {
          totalFiles: 2,
          frontendFiles: 0,
          backendFiles: 2,
          configOrTestFiles: 0,
          mode: 'code',
        },
      })
      .mockResolvedValueOnce({
        baseRef: 'feat-a',
        targetRef: 'feat-ui',
        recommendedRoute: '/ui',
        targets: [],
        allRoutes: [],
        hasSavedSession: false,
        changeSummary: {
          totalFiles: 2,
          frontendFiles: 2,
          backendFiles: 0,
          configOrTestFiles: 0,
          mode: 'visual',
        },
      });

    await useCompareStore.getState().selectTarget('feat/backend-only');
    expect(targetsSpy).toHaveBeenNthCalledWith(1, 'main', 'feat/backend-only');
    expect(useCompareStore.getState().compareSurface).toBe('code');
    expect(startSpy).not.toHaveBeenCalled();

    // 3. 切回 visual 并通过 selectBase 选择视觉分支：先查 targets 再拉起双端实例
    useCompareStore.setState({
      compareBaseRef: 'main',
      compareTargetRef: 'feat-ui',
      compareSurface: 'visual',
    });
    useRepoStore.setState({ instances: {} });
    await useCompareStore.getState().selectBase('feat-a');
    expect(targetsSpy).toHaveBeenNthCalledWith(2, 'feat-a', 'feat-ui');
    expect(useCompareStore.getState().compareSurface).toBe('visual');
    expect(useCompareStore.getState().route).toBe('/ui');
    expect(startSpy).toHaveBeenCalledTimes(2);

    // 4. 在途期间另一侧 ref 变更时，旧请求响应绝不覆盖新态也不启动旧实例
    startSpy.mockClear();
    let resolveStale!: (v: {
      baseRef: string;
      targetRef: string;
      recommendedRoute: string;
      targets: [];
      hasSavedSession: boolean;
    }) => void;
    targetsSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    useCompareStore.setState({
      compareBaseRef: 'main',
      compareTargetRef: 'feat-old',
      compareSurface: 'visual',
      route: '/before',
    });
    const stalePromise = useCompareStore.getState().selectBase('feat-stale');
    useCompareStore.setState({ compareTargetRef: 'feat-newer', route: '/newer' });
    resolveStale({
      baseRef: 'feat-stale',
      targetRef: 'feat-old',
      recommendedRoute: '/stale-route',
      targets: [],
      hasSavedSession: true,
    });
    await stalePromise;
    expect(useCompareStore.getState().route).toBe('/newer');
    expect(startSpy).not.toHaveBeenCalled();
  });

  it('resolveTargetsForPair 在 await 之前捕获 route，返回无推荐路由或异常时返回调用时的 route', async () => {
    let resolveTargets!: (v: {
      baseRef: string;
      targetRef: string;
      recommendedRoute: string;
      targets: [];
      hasSavedSession: boolean;
    }) => void;
    vi.spyOn(api, 'getCompareTargets').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTargets = resolve;
        }),
    );

    useCompareStore.setState({ route: '/initial' });
    const p = useCompareStore.getState().resolveTargetsForPair('main', 'feat-a', false);
    useCompareStore.setState({ route: '/mutated' });
    resolveTargets({
      baseRef: 'main',
      targetRef: 'feat-a',
      recommendedRoute: '/ignored-because-autoJump-false',
      targets: [],
      hasSavedSession: true,
    });
    expect(await p).toBe('/initial');
  });

  it('saveSettings 在 await 之前捕获 repo 是否存在', async () => {
    let resolveUpdate!: (cfg: AppConfigResponse) => void;
    vi.spyOn(api, 'updateConfig').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    const treeSpy = vi.spyOn(api, 'getRepoTree').mockResolvedValue(makeTree());

    useRepoStore.setState({ repo: null });
    const p = useRepoStore.getState().saveSettings({ ai: { provider: 'none' } });
    useRepoStore.setState({ repo: makeTree() });
    resolveUpdate(makeConfig());
    await p;

    expect(treeSpy).not.toHaveBeenCalled();
  });

  it('enterCompare 按 changeSummary.mode 智能分流：纯后端零预览启动、按需切回界面时拉起实例、混合模式默认界面并启动预览', async () => {
    const startSpy = vi.spyOn(api, 'startInstance').mockImplementation(async ({ ref }) => ({
      id: ref,
      ref,
      sha: `${ref}-sha`,
      label: ref,
      status: 'ready',
      statusMessage: '就绪',
      upstreamPort: 4410,
      proxyPort: 4411,
      previewUrl: `http://127.0.0.1:4411`,
      worktreePath: null,
      startedAt: 1,
      lastUsedAt: 1,
      logs: [],
    }));
    const targetsSpy = vi
      .spyOn(api, 'getCompareTargets')
      .mockResolvedValueOnce({
        baseRef: 'main',
        targetRef: 'feat-api',
        recommendedRoute: '/',
        targets: [],
        allRoutes: [],
        hasSavedSession: false,
        changeSummary: {
          totalFiles: 3,
          frontendFiles: 0,
          backendFiles: 3,
          configOrTestFiles: 0,
          mode: 'code',
        },
      })
      .mockResolvedValueOnce({
        baseRef: 'main',
        targetRef: 'feat-mixed',
        recommendedRoute: '/orders',
        targets: [],
        allRoutes: [],
        hasSavedSession: false,
        changeSummary: {
          totalFiles: 4,
          frontendFiles: 2,
          backendFiles: 2,
          configOrTestFiles: 0,
          mode: 'mixed',
        },
      });

    useRepoStore.setState({
      repo: makeTree([
        makeBranch({ ref: 'main' }),
        makeBranch({ ref: 'feat-api', isBase: false }),
        makeBranch({ ref: 'feat-mixed', isBase: false }),
      ]),
      instances: {},
    });

    // 1. 纯后端分支对：落入代码对比舞台且绝不调用 startInstance
    await useCompareStore.getState().enterCompare('main', 'feat-api');
    expect(targetsSpy).toHaveBeenNthCalledWith(1, 'main', 'feat-api');
    expect(useCompareStore.getState().compareSurface).toBe('code');
    expect(useCompareStore.getState().changeSummary?.mode).toBe('code');
    expect(startSpy).not.toHaveBeenCalled();

    // 1b. 切入响应式矩阵（matrix）同样不盲目自启预览实例
    useCompareStore.getState().setCompareSurface('matrix');
    expect(useCompareStore.getState().compareSurface).toBe('matrix');
    expect(startSpy).not.toHaveBeenCalled();

    // 2. 用户手动切回「界面对比」：按需拉起左右两个预览实例
    useCompareStore.getState().setCompareSurface('visual');
    await vi.waitFor(() => {
      expect(startSpy).toHaveBeenCalledTimes(2);
    });
    expect(startSpy).toHaveBeenCalledWith(expect.objectContaining({ ref: 'main' }));
    expect(startSpy).toHaveBeenCalledWith(expect.objectContaining({ ref: 'feat-api' }));

    // 3. 前后端混合分支对：默认着陆界面对比并启动两侧实例
    startSpy.mockClear();
    useRepoStore.setState({ instances: {} });
    await useCompareStore.getState().enterCompare('main', 'feat-mixed');
    expect(useCompareStore.getState().compareSurface).toBe('visual');
    expect(useCompareStore.getState().changeSummary?.mode).toBe('mixed');
    expect(useCompareStore.getState().route).toBe('/orders');
    expect(startSpy).toHaveBeenCalledTimes(2);
  });

  it('REQ-004 codeDiffMode 默认 plain、持久化到 localStorage，openBackendDiff 零预览启动直达后端差异舞台', () => {
    const store = new Map<string, string>();
    (globalThis as unknown as { window: { localStorage: Storage } }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        clear: () => store.clear(),
        key: () => null,
        length: 0,
      },
    };
    const startSpy = vi.spyOn(api, 'startInstance');

    expect(useCompareStore.getState().codeDiffMode).toBe('plain');

    useCompareStore.getState().setCodeDiffMode('code');
    expect(useCompareStore.getState().codeDiffMode).toBe('code');
    expect(store.get(CODE_DIFF_MODE_STORAGE_KEY)).toBe('code');

    useUiStore.setState({ mode: 'annotate' });
    useCompareStore.setState({
      compareBaseRef: 'main',
      compareTargetRef: 'feat-api',
      compareSurface: 'visual',
    });

    useCompareStore.getState().openBackendDiff('plain');
    expect(useUiStore.getState().mode).toBe('compare');
    expect(useCompareStore.getState().compareSurface).toBe('code');
    expect(useCompareStore.getState().codeDiffMode).toBe('plain');
    expect(store.get(CODE_DIFF_MODE_STORAGE_KEY)).toBe('plain');
    expect(startSpy).not.toHaveBeenCalled();

    useCompareStore.getState().openBackendDiff('code');
    expect(useCompareStore.getState().compareSurface).toBe('code');
    expect(useCompareStore.getState().codeDiffMode).toBe('code');
    expect(store.get(CODE_DIFF_MODE_STORAGE_KEY)).toBe('code');
    expect(startSpy).not.toHaveBeenCalled();
  });

  it('REQ-006 切换仓库时 resetCompareSelection 重置 route 与 compareTargets，并应用新仓库的 defaultRoute', async () => {
    const treeA = makeTree([makeBranch({ ref: 'main' })]);
    const treeB = makeTree([makeBranch({ ref: 'main' })]);
    vi.spyOn(api, 'selectRepo')
      .mockResolvedValueOnce({ ...treeA, repoPath: '/tmp/repo-a', repoName: 'repo-a' })
      .mockResolvedValueOnce({ ...treeB, repoPath: '/tmp/repo-b', repoName: 'repo-b' });
    vi.spyOn(api, 'getConfig')
      .mockResolvedValueOnce(makeConfig({ activeRepoPath: '/tmp/repo-a', repoConfig: {} }))
      .mockResolvedValueOnce(
        makeConfig({ activeRepoPath: '/tmp/repo-b', repoConfig: { defaultRoute: '/workspace' } }),
      );
    vi.spyOn(api, 'listTasks').mockResolvedValue([]);
    vi.spyOn(api, 'getAgentStatus').mockResolvedValue({
      codex: { installed: true, model: 'gpt-6.2-astra' },
    });

    useCompareStore.setState({
      route: '/stale-route',
      compareTargets: [
        { route: '/stale-route', label: '旧页', reason: '旧原因', noLogin: true, changedFiles: [], score: 10 },
      ],
    });

    await useRepoStore.getState().selectRepo('/tmp/repo-a');
    expect(useCompareStore.getState().route).toBe('/');
    expect(useCompareStore.getState().compareTargets).toEqual([]);

    useCompareStore.setState({ route: '/other-stale' });
    await useRepoStore.getState().selectRepo('/tmp/repo-b');
    expect(useCompareStore.getState().route).toBe('/workspace');
  });

  it('BL-P2-16: 跨仓库切换时若当前在 chronicle 模式则保持留在 chronicle 并清空旧历程数据', async () => {
    const treeB = makeTree([makeBranch({ ref: 'main' })]);
    vi.spyOn(api, 'selectRepo').mockResolvedValueOnce({
      ...treeB,
      repoPath: '/tmp/repo-b',
      repoHash: 'hash-b',
      repoName: 'repo-b',
    });
    vi.spyOn(api, 'getConfig').mockResolvedValueOnce(
      makeConfig({ activeRepoPath: '/tmp/repo-b', repoConfig: {} }),
    );
    vi.spyOn(api, 'listTasks').mockResolvedValue([]);
    vi.spyOn(api, 'getAgentStatus').mockResolvedValue({
      codex: { installed: true, model: 'gpt-6.2-astra' },
    });

    useUiStore.setState({ mode: 'chronicle' });
    useChronicleStore.setState({
      chronicle: {
        repoPath: '/tmp/repo-a',
        repoName: 'repo-a',
        baseBranch: 'main',
        fingerprint: 'fp-a',
        generatedAt: '2026-11-28T00:00:00Z',
        cached: false,
        sourceMode: 'agent-first',
        primaryOrigin: 'git-static',
        aiPowered: false,
        overview: 'old',
        stats: {
          totalPhases: 0,
          totalNodes: 0,
          mergedCount: 0,
          activeCount: 0,
          agentNativeCount: 0,
          branchLensTaskCount: 0,
          aiOrStaticCount: 0,
        },
        phases: [],
        nodes: [],
        edges: [],
        fullMarkdown: '',
      },
    });

    await useRepoStore.getState().selectRepo('/tmp/repo-b');

    expect(useUiStore.getState().mode).toBe('chronicle');
    expect(useRepoStore.getState().repo?.repoPath).toBe('/tmp/repo-b');
    expect(useChronicleStore.getState().chronicle).toBeNull();
  });

  it('BL-QA-03: 跨仓切换后在途旧仓 loadRepoTree 响应必须丢弃，绝不覆写新仓库状态', async () => {
    const treeA: RepoTreeResponse = {
      ...makeTree([makeBranch({ ref: 'main' }), makeBranch({ ref: 'feat/repo-a', isBase: false })]),
      repoPath: '/tmp/repo-a',
      repoHash: 'hash-a',
      repoName: 'repo-a',
    };
    const treeB: RepoTreeResponse = {
      ...makeTree([makeBranch({ ref: 'main' }), makeBranch({ ref: 'feat/repo-b', isBase: false })]),
      repoPath: '/tmp/repo-b',
      repoHash: 'hash-b',
      repoName: 'repo-b',
    };

    let resolveStaleTree!: (tree: RepoTreeResponse) => void;
    vi.spyOn(api, 'getRepoTree').mockImplementationOnce(
      () =>
        new Promise<RepoTreeResponse>((resolve) => {
          resolveStaleTree = resolve;
        }),
    );
    vi.spyOn(api, 'selectRepo').mockResolvedValueOnce(treeB);
    vi.spyOn(api, 'getConfig').mockResolvedValueOnce(
      makeConfig({ activeRepoPath: '/tmp/repo-b', repoConfig: {} }),
    );
    vi.spyOn(api, 'listTasks').mockResolvedValue([]);
    vi.spyOn(api, 'getAgentStatus').mockResolvedValue({
      codex: { installed: true, model: 'gpt-6.2-sol' },
    });

    useRepoStore.setState({ repo: treeA });
    const staleRefresh = useRepoStore.getState().loadRepoTree(true);
    await useRepoStore.getState().selectRepo('/tmp/repo-b');

    expect(useRepoStore.getState().repo?.repoPath).toBe('/tmp/repo-b');
    // 旧仓库的延迟响应此时才到达
    resolveStaleTree(treeA);
    await staleRefresh;

    expect(useRepoStore.getState().repo?.repoPath).toBe('/tmp/repo-b');
    expect(useRepoStore.getState().repo?.repoName).toBe('repo-b');
    expect(useRepoStore.getState().repo?.branches.some((b) => b.ref === 'feat/repo-b')).toBe(true);
    expect(useRepoStore.getState().repo?.branches.some((b) => b.ref === 'feat/repo-a')).toBe(false);
    expect(useRepoStore.getState().refreshing).toBe(false);
  });

  it('BL-QA-03: annotationStore 异步批注请求带序号与分支对守卫，旧响应绝不覆写新结果', async () => {
    const makeAnnotationRes = (cacheKey: string, targetRef: string): AnnotationResult => ({
      cacheKey,
      cached: false,
      aiPowered: false,
      baseRef: 'main',
      baseSha: '1111111',
      targetRef,
      targetSha: '2222222',
      route: '/',
      viewport: { width: 1280, height: 800 },
      imageSize: { width: 1280, height: 800 },
      baseImageUrl: '/b.png',
      targetImageUrl: '/t.png',
      diffImageUrl: '/d.png',
      annotatedImageUrl: '/a.png',
      totalDiffRatio: 0.05,
      summary: `summary-${targetRef}`,
      highlights: [],
      regions: [],
      changedFiles: [],
      createdAt: '2026-11-30T00:00:00Z',
    });

    let resolveFirst!: (res: AnnotationResult) => void;
    let resolveSecond!: (res: AnnotationResult) => void;
    vi.spyOn(api, 'runAnnotation')
      .mockImplementationOnce(
        () =>
          new Promise<AnnotationResult>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<AnnotationResult>((resolve) => {
            resolveSecond = resolve;
          }),
      );

    useRepoStore.setState({
      repo: makeTree([
        makeBranch({ ref: 'main' }),
        makeBranch({ ref: 'feat-1', isBase: false }),
        makeBranch({ ref: 'feat-2', isBase: false }),
      ]),
    });
    useCompareStore.setState({ compareBaseRef: 'main', compareTargetRef: 'feat-1' });
    const p1 = useAnnotationStore.getState().runAnnotationPair('main', 'feat-1');

    useCompareStore.setState({ compareBaseRef: 'main', compareTargetRef: 'feat-2' });
    const p2 = useAnnotationStore.getState().runAnnotationPair('main', 'feat-2');

    resolveSecond(makeAnnotationRes('key-2', 'feat-2'));
    await p2;
    expect(useAnnotationStore.getState().annotation?.cacheKey).toBe('key-2');
    expect(useAnnotationStore.getState().annotating).toBe(false);

    // 过期第一次请求随后返回，必须丢弃
    resolveFirst(makeAnnotationRes('key-1', 'feat-1'));
    await p1;
    expect(useAnnotationStore.getState().annotation?.cacheKey).toBe('key-2');
    expect(useAnnotationStore.getState().annotating).toBe(false);
  });

  it('BL-QA-04: syncSelectionWithTree 保留已删 --no-ff 合并分支的精确 Commit SHA，普通不存在分支名仍正常回退清除', () => {
    const baseSha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const targetSha = '9876543210fedcba9876543210fedcba98765432';
    const tree = makeTree([makeBranch({ ref: 'main' }), makeBranch({ ref: 'feat/live', isBase: false })]);

    useCompareStore.setState({
      compareBaseRef: baseSha,
      compareTargetRef: targetSha,
    });
    useCompareStore.getState().syncSelectionWithTree(tree);
    expect(useCompareStore.getState().compareBaseRef).toBe(baseSha);
    expect(useCompareStore.getState().compareTargetRef).toBe(targetSha);

    // 已删除的非 SHA 普通分支名仍正常回退到主干 / null
    useCompareStore.setState({
      compareBaseRef: 'deleted-branch-base',
      compareTargetRef: 'deleted-branch-target',
    });
    useCompareStore.getState().syncSelectionWithTree(tree);
    expect(useCompareStore.getState().compareBaseRef).toBe('main');
    expect(useCompareStore.getState().compareTargetRef).toBeNull();
  });

  it('BL-QA-10: manualRegionsByKey 持久化至 localStorage、支持重载恢复、过滤坏数据并限制 50 个 key 上限', () => {
    const store = new Map<string, string>();
    (globalThis as unknown as { window: { localStorage: Storage } }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        clear: () => store.clear(),
        key: () => null,
        length: 0,
      },
    };

    const makeManual = (id: number, title = `手动批注 #${id}`) => ({
      id,
      box: { x: 10, y: 20, width: 100, height: 60 },
      normBox: { x: 0.1, y: 0.2, width: 0.2, height: 0.1 },
      diffPixels: 6000,
      diffRatio: 0,
      category: '样式调整' as const,
      title,
      description: '调整按钮留白',
      relatedFiles: [],
      domHints: ['manual-box'],
      source: 'manual' as const,
    });

    useAnnotationStore.getState().addManualRegion('cache-key-1', makeManual(2));
    useAnnotationStore.getState().updateManualRegion('cache-key-1', 2, {
      title: '导航栏间距',
      description: '加大右侧间距到 16px',
    });

    // 模拟刷新页面后重新从 localStorage 反序列化
    expect(store.has(MANUAL_REGIONS_STORAGE_KEY)).toBe(true);
    const restored = readStoredManualRegions();
    expect(restored['cache-key-1']).toHaveLength(1);
    expect(restored['cache-key-1'][0]).toMatchObject({
      id: 2,
      title: '导航栏间距',
      description: '加大右侧间距到 16px',
      source: 'manual',
    });

    // 删除最后一条后该 key 被清理
    useAnnotationStore.getState().deleteManualRegion('cache-key-1', 2);
    expect(readStoredManualRegions()['cache-key-1']).toBeUndefined();

    // 写入超过 MAX_PERSISTED_MANUAL_REGION_KEYS 个 key 时保留最近 50 个
    for (let i = 1; i <= MAX_PERSISTED_MANUAL_REGION_KEYS + 5; i++) {
      useAnnotationStore.getState().addManualRegion(`k-${i}`, makeManual(i));
    }
    const capped = readStoredManualRegions();
    expect(Object.keys(capped)).toHaveLength(MAX_PERSISTED_MANUAL_REGION_KEYS);
    expect(capped['k-1']).toBeUndefined();
    expect(capped[`k-${MAX_PERSISTED_MANUAL_REGION_KEYS + 5}`]).toHaveLength(1);

    // 损坏 JSON 或非法字段条目会被安全过滤而不抛错
    store.set(
      MANUAL_REGIONS_STORAGE_KEY,
      JSON.stringify({
        validKey: [makeManual(1), { id: -1, bad: true }, 'not-object'],
        badKey: 'not-array',
      }),
    );
    const sanitized = readStoredManualRegions();
    expect(sanitized.validKey).toHaveLength(1);
    expect(sanitized.badKey).toBeUndefined();

    store.set(MANUAL_REGIONS_STORAGE_KEY, '{broken-json');
    expect(readStoredManualRegions()).toEqual({});
  });

  it('BL-QA-16 & Phase 1: saveSettings 仅在 baseBranch 变更时强制刷新分支树，非拓扑设置免刷树且 Mock 免登乐观更新与失败回滚', async () => {
    const tree = makeTree();
    const updatedCfg = makeConfig({ repoConfig: { auth: { mockAuthEnabled: false } } });
    const updatedBaseCfg = makeConfig({ repoConfig: { baseBranch: 'develop' } });
    const updateSpy = vi
      .spyOn(api, 'updateConfig')
      .mockResolvedValueOnce(updatedCfg)
      .mockResolvedValueOnce(updatedBaseCfg)
      .mockRejectedValueOnce(new Error('保存失败'));
    const treeSpy = vi.spyOn(api, 'getRepoTree').mockResolvedValue(tree);
    vi.spyOn(api, 'getAgentStatus').mockResolvedValue({
      codex: { installed: true, model: 'gpt-6.2-sol' },
    });

    useRepoStore.setState({ repo: tree, config: makeConfig({ repoConfig: { baseBranch: 'main' } }) });

    // 1. 仅改 devCommand / auth（兼容 autoLogin: null）：不重刷整仓 Git 分支树
    await useRepoStore.getState().saveSettings({
      repoConfig: {
        devCommand: '',
        auth: { mockAuthEnabled: false, autoLogin: null },
      },
    });
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(treeSpy).not.toHaveBeenCalled();

    // 2. 修改 baseBranch：立即触发 loadRepoTree(true)
    await useRepoStore.getState().saveSettings({
      repoConfig: { baseBranch: 'develop' },
    });
    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(treeSpy).toHaveBeenCalledTimes(1);
    expect(treeSpy).toHaveBeenCalledWith(true);

    // 3. Mock 免登切换：立即乐观置 true，失败时自动回滚为 false
    useCompareStore.setState({ mockAuthEnabled: false });
    const failPromise = useRepoStore.getState().saveSettings({
      repoConfig: { auth: { mockAuthEnabled: true } },
    });
    expect(useCompareStore.getState().mockAuthEnabled).toBe(true);
    await expect(failPromise).rejects.toThrow('保存失败');
    expect(useCompareStore.getState().mockAuthEnabled).toBe(false);
  });

  it('BL-QA-18: selectRepo 请求失败（400）时绝不提前清空当前仓库的任务/快照/分析状态', async () => {
    const existingTree = makeTree([makeBranch({ ref: 'main' })]);
    const existingTask: AgentTask = {
      id: 'task-qa-001',
      repoHash: 'abc123',
      title: '已有任务不应被失败切仓清空',
      instruction: '测试',
      kind: 'code-change',
      mode: 'direct',
      agent: 'codex',
      sourceRef: 'main',
      taskBranch: 'bl/task-qa-001',
      worktreePath: null,
      context: {},
      status: 'done',
      createdAt: '2026-11-29T10:00:00.000Z',
      updatedAt: '2026-11-29T10:05:00.000Z',
    };
    useRepoStore.setState({ repo: existingTree });
    useTaskStore.setState({ tasks: [existingTask], selectedTaskId: 'task-qa-001' });
    useSnapshotStore.setState({
      showThumbs: true,
      batchSnapshotting: true,
      snapshottingRef: 'feat-x',
      snapshotProgress: 'working',
      thumbnailVersions: { 'feat-x': 2 },
    });
    useAnalysisStore.setState({
      batchAnalyzing: true,
      analyzingRefs: { main: true },
      analysisProgress: 'analyzing',
    });

    vi.spyOn(api, 'selectRepo').mockRejectedValueOnce(new Error('仓库路径不存在'));

    await expect(useRepoStore.getState().selectRepo('/tmp/nonexistent-400')).rejects.toThrow(
      '仓库路径不存在',
    );

    expect(useRepoStore.getState().repo?.repoPath).toBe('/tmp/demo');
    expect(useTaskStore.getState().tasks).toHaveLength(1);
    expect(useTaskStore.getState().tasks[0].id).toBe('task-qa-001');
    expect(useSnapshotStore.getState().batchSnapshotting).toBe(true);
    expect(useAnalysisStore.getState().batchAnalyzing).toBe(true);
    expect(useAnalysisStore.getState().analyzingRefs).toEqual({ main: true });
  });

  it('REQ-039: snapshotStore 默认 showThumbs=false、batchSnapshot 一次性抓取全部节点并防重入、finally 清空 snapshottingRef 且防旧定时器误清进度', async () => {
    vi.useFakeTimers();
    try {
      expect(useSnapshotStore.getState().showThumbs).toBe(false);
      expect(useSnapshotStore.getState().thumbnailVersions).toEqual({});

      // 空仓库 / 0 分支时不发起请求
      const batchSpy = vi.spyOn(api, 'batchSnapshots');
      useRepoStore.setState({ repo: makeTree([]) });
      await useSnapshotStore.getState().batchSnapshot();
      expect(batchSpy).not.toHaveBeenCalled();

      // 全量节点（含 __working__、main、功能分支）一次传入 refs，且并发调用被防重入守卫拦截
      const tree = makeTree([
        makeBranch({ ref: '__working__', label: '当前工作区', isWorkingTree: true, isBase: false }),
        makeBranch({ ref: 'main', isBase: true }),
        makeBranch({ ref: 'feat/ui', isBase: false }),
      ]);
      useRepoStore.setState({ repo: tree });
      const loadTreeSpy = vi.spyOn(useRepoStore.getState(), 'loadRepoTree').mockResolvedValue(undefined);

      let resolveFirst!: (items: Array<{ ref: string; sha: string; status: 'ok' | 'error'; thumbnailUrl?: string }>) => void;
      batchSpy.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      );

      const firstRun = useSnapshotStore.getState().batchSnapshot();
      expect(useSnapshotStore.getState().batchSnapshotting).toBe(true);

      // 模拟 SSE 更新当前正在抓的分支
      useSnapshotStore.getState().setSnapshottingRef('feat/ui');

      // 并发二次调用立即返回，不重复发请求
      await useSnapshotStore.getState().batchSnapshot();
      expect(batchSpy).toHaveBeenCalledTimes(1);
      expect(batchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          refs: ['__working__', 'main', 'feat/ui'],
        }),
      );

      resolveFirst([
        {
          ref: 'feat/ui',
          sha: 'aaa111',
          status: 'ok',
          thumbnailUrl: '/api/assets/snapshots/abc123/feat-ui/thumbnail.png',
        },
      ]);
      await firstRun;

      // 抓图完成后局部同步缩略图与版本号，不再冗余全量重拉分支树
      expect(loadTreeSpy).not.toHaveBeenCalled();
      expect(
        useRepoStore.getState().repo?.branches.find((b) => b.ref === 'feat/ui')?.thumbnailUrl,
      ).toBe('/api/assets/snapshots/abc123/feat-ui/thumbnail.png');
      expect(useSnapshotStore.getState().thumbnailVersions['feat/ui']).toBe(1);
      expect(useSnapshotStore.getState().batchSnapshotting).toBe(false);
      expect(useSnapshotStore.getState().snapshottingRef).toBeNull();

      // resetSnapshotState 会清理上一批挂起的 3000ms 清空定时器，防止误清下一批进度
      useSnapshotStore.getState().resetSnapshotState();
      useSnapshotStore.getState().setSnapshotProgress('新一轮抓取进度');
      vi.advanceTimersByTime(3500);
      expect(useSnapshotStore.getState().snapshotProgress).toBe('新一轮抓取进度');
    } finally {
      vi.useRealTimers();
    }
  });

  it('Phase 1 compareStore: changeMode(compare) 保留现态不重跑、enterCompare 并行发车且跳过已运行 __working__ 实例', async () => {
    const workingInst: PreviewInstance = {
      id: 'w-1',
      ref: '__working__',
      sha: 'working-12345678',
      label: '当前工作区',
      status: 'ready',
      statusMessage: '就绪',
      upstreamPort: 4410,
      proxyPort: 4411,
      previewUrl: 'http://127.0.0.1:4411',
      worktreePath: null,
      startedAt: 100,
      lastUsedAt: 100,
      logs: [],
    };
    const startSpy = vi.spyOn(api, 'startInstance').mockImplementation(async ({ ref }) => ({
      ...workingInst,
      id: `inst-${ref}`,
      ref,
      label: ref,
    }));

    let resolveTargets!: (val: {
      baseRef: string;
      targetRef: string;
      recommendedRoute: string;
      targets: [];
      hasSavedSession: boolean;
      changeSummary: {
        totalFiles: 2;
        frontendFiles: 2;
        backendFiles: 0;
        configOrTestFiles: 0;
        mode: 'visual';
      };
    }) => void;
    const targetsSpy = vi.spyOn(api, 'getCompareTargets').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTargets = resolve;
        }),
    );

    useRepoStore.setState({
      repo: makeTree([
        makeBranch({ ref: 'main', isBase: true }),
        makeBranch({
          ref: '__working__',
          label: '当前工作区',
          isWorkingTree: true,
          isBase: false,
          changedFilesCount: 2,
          changedFrontendFilesCount: 2,
          changeKind: 'frontend',
        }),
      ]),
      instances: { __working__: workingInst },
    });

    // 1. enterCompare 对前端分支立即并行启动缺失的 main，且跳过已 ready 的 __working__（不误杀）
    const enterPromise = useCompareStore.getState().enterCompare('main', '__working__');
    expect(targetsSpy).toHaveBeenCalledTimes(1);
    // 尚未等待 compare-targets 返回，main 预览已并行发车；__working__ 因 ready 被跳过！
    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(startSpy).toHaveBeenCalledWith(expect.objectContaining({ ref: 'main' }));

    resolveTargets({
      baseRef: 'main',
      targetRef: '__working__',
      recommendedRoute: '/checkout',
      targets: [],
      hasSavedSession: false,
      changeSummary: {
        totalFiles: 2,
        frontendFiles: 2,
        backendFiles: 0,
        configOrTestFiles: 0,
        mode: 'visual',
      },
    });
    await enterPromise;
    expect(useCompareStore.getState().route).toBe('/checkout');

    // 2. 切去分支树再切回实时对比：零请求、保留当前路由与 changeSummary
    targetsSpy.mockClear();
    startSpy.mockClear();
    useCompareStore.getState().setRoute('/custom-page');
    useCompareStore.getState().changeMode('tree');
    expect(useUiStore.getState().mode).toBe('tree');

    useCompareStore.getState().changeMode('compare');
    expect(useUiStore.getState().mode).toBe('compare');
    expect(useCompareStore.getState().route).toBe('/custom-page');
    expect(useCompareStore.getState().changeSummary?.mode).toBe('visual');
    expect(targetsSpy).not.toHaveBeenCalled();
    expect(startSpy).not.toHaveBeenCalled();
  });

  it('Phase 1 annotationStore: enterAnnotate 立即切入批注态并呈现加载状态，不等 compare-targets 返回', async () => {
    let resolveTargets!: (val: {
      baseRef: string;
      targetRef: string;
      recommendedRoute: string;
      targets: [];
      hasSavedSession: boolean;
    }) => void;
    vi.spyOn(api, 'getCompareTargets').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTargets = resolve;
        }),
    );
    const annotateSpy = vi.spyOn(api, 'runAnnotation').mockResolvedValueOnce({
      cacheKey: 'ann-fast',
      cached: false,
      aiPowered: false,
      baseRef: 'main',
      baseSha: '111',
      targetRef: 'feat-ui',
      targetSha: '222',
      route: '/pricing',
      viewport: { width: 1280, height: 800 },
      imageSize: { width: 1280, height: 800 },
      baseImageUrl: '/b.png',
      targetImageUrl: '/t.png',
      diffImageUrl: '/d.png',
      annotatedImageUrl: '/a.png',
      totalDiffRatio: 0.01,
      summary: '摘要',
      highlights: [],
      regions: [],
      changedFiles: [],
      createdAt: '2026-12-01T00:00:00Z',
    });

    useRepoStore.setState({ repo: makeTree([makeBranch({ ref: 'main' }), makeBranch({ ref: 'feat-ui', isBase: false })]) });
    useUiStore.setState({ mode: 'tree' });

    const p = useAnnotationStore.getState().enterAnnotate('main', 'feat-ui');
    // 在 compare-targets 尚未返回前已立即切入 annotate 并显示 loading
    expect(useUiStore.getState().mode).toBe('annotate');
    expect(useAnnotationStore.getState().annotating).toBe(true);

    resolveTargets({
      baseRef: 'main',
      targetRef: 'feat-ui',
      recommendedRoute: '/pricing',
      targets: [],
      hasSavedSession: false,
    });
    await p;
    expect(annotateSpy).toHaveBeenCalledWith(expect.objectContaining({ route: '/pricing' }));
    expect(useAnnotationStore.getState().annotating).toBe(false);
    expect(useAnnotationStore.getState().annotation?.cacheKey).toBe('ann-fast');
  });

  it('Phase 1 diffStore: reqSeq 拦截乱序响应且 LRU 缓存实现切回已看文件 0ms 瞬开', async () => {
    const makeDiff = (file: string) => ({
      baseRef: 'main',
      targetRef: 'feat-a',
      baseSha: 'aaa',
      targetSha: 'bbb',
      files: [
        { path: 'src/A.tsx', status: 'M' as const, additions: 2, deletions: 1, isFrontend: true },
        { path: 'src/B.tsx', status: 'M' as const, additions: 3, deletions: 0, isFrontend: true },
      ],
      selectedFile: file,
      patch: `diff -- ${file}`,
      truncated: false,
    });

    useRepoStore.setState({
      repo: makeTree([makeBranch({ ref: 'main' }), makeBranch({ ref: 'feat-a', isBase: false, sha: 'bbb222' })]),
    });

    let resolveSlow!: (res: ReturnType<typeof makeDiff>) => void;
    let resolveFast!: (res: ReturnType<typeof makeDiff>) => void;
    const diffSpy = vi
      .spyOn(api, 'getBranchDiff')
      .mockImplementationOnce(() => new Promise((r) => { resolveSlow = r; }))
      .mockImplementationOnce(() => new Promise((r) => { resolveFast = r; }))
      .mockResolvedValueOnce(makeDiff('src/A.tsx'));

    // 1. 快速从 A 切到 B，B 先回、A 后回 -> A 不得覆盖 B 且不提前复位 loading
    const pSlow = useDiffStore.getState().openFileDiff('main', 'feat-a', 'src/A.tsx');
    const pFast = useDiffStore.getState().openFileDiff('main', 'feat-a', 'src/B.tsx');
    resolveFast(makeDiff('src/B.tsx'));
    await pFast;
    expect(useDiffStore.getState().diffData?.selectedFile).toBe('src/B.tsx');
    expect(useDiffStore.getState().diffLoading).toBe(false);

    resolveSlow(makeDiff('src/A.tsx'));
    await pSlow;
    expect(useDiffStore.getState().diffData?.selectedFile).toBe('src/B.tsx');

    // 2. 首次看 A 走接口，再切回 B 命中 LRU 缓存 0ms 瞬开（不额外发请求）
    await useDiffStore.getState().openFileDiff('main', 'feat-a', 'src/A.tsx');
    expect(diffSpy).toHaveBeenCalledTimes(3);
    expect(useDiffStore.getState().diffData?.selectedFile).toBe('src/A.tsx');

    await useDiffStore.getState().openFileDiff('main', 'feat-a', 'src/B.tsx');
    expect(diffSpy).toHaveBeenCalledTimes(3);
    expect(useDiffStore.getState().diffData?.selectedFile).toBe('src/B.tsx');
    expect(useDiffStore.getState().diffLoading).toBe(false);
  });

  it('Phase 1 taskStore: 顺序追加走 O(1) 快速路径复用 Map 并裁剪至 500 条，乱序时间/seq 自动重排', () => {
    useTaskStore.getState().appendTaskEvent('t-fast', {
      seq: 1,
      ts: '2026-12-01T00:00:01Z',
      kind: 'status',
      text: 'e1',
    });
    const mapRef = useTaskStore.getState().eventMapByTaskId['t-fast'];
    expect(mapRef).toBeDefined();

    // 顺序批量追加 510 条：复用同一 Map 引用，裁剪至 500 条
    const batch = Array.from({ length: 510 }, (_, idx) => ({
      seq: idx + 2,
      ts: '2026-12-01T00:00:02Z',
      kind: 'command' as const,
      text: `e${idx + 2}`,
    }));
    useTaskStore.getState().appendTaskEventsBatch({ 't-fast': batch });
    expect(useTaskStore.getState().eventMapByTaskId['t-fast']).toBe(mapRef);
    expect(useTaskStore.getState().eventsByTaskId['t-fast']).toHaveLength(500);
    expect(useTaskStore.getState().eventsByTaskId['t-fast'][0].seq).toBe(12);
    expect(useTaskStore.getState().eventsByTaskId['t-fast'][499].seq).toBe(511);
    expect(useTaskStore.getState().truncatedByTaskId['t-fast']).toBe(true);

    // 无 seq 但时间戳乱序时自动按时间戳排序
    useTaskStore.getState().appendTaskEvent('t-unseq', {
      ts: '2026-12-01T00:00:10Z',
      kind: 'message',
      text: 'later',
    });
    useTaskStore.getState().appendTaskEvent('t-unseq', {
      ts: '2026-12-01T00:00:05Z',
      kind: 'message',
      text: 'earlier',
    });
    expect(useTaskStore.getState().eventsByTaskId['t-unseq'].map((e) => e.text)).toEqual([
      'earlier',
      'later',
    ]);
  });

  it('Phase 1 BLIND-1: normalizeFsPath 与 isSameOrSubdirPath 正确识别同仓根目录与子目录并排除兄弟前缀碰撞', () => {
    expect(normalizeFsPath('/tmp/my-repo///')).toBe('/tmp/my-repo');
    expect(normalizeFsPath('C:\\work\\repo\\')).toBe('C:/work/repo');
    expect(isSameOrSubdirPath('/tmp/my-repo/', '/tmp/my-repo')).toBe(true);
    expect(isSameOrSubdirPath('/tmp/my-repo/packages/web', '/tmp/my-repo')).toBe(true);
    expect(isSameOrSubdirPath('C:\\work\\repo\\apps\\web', 'C:\\work\\repo')).toBe(true);
    expect(isSameOrSubdirPath('/tmp/my-repo-2', '/tmp/my-repo')).toBe(false);
    expect(isSameOrSubdirPath('/tmp/other', '/tmp/my-repo')).toBe(false);
  });

  it('Phase 2: 快速连点触发 repoStore/diffStore/compareStore/chronicleStore 时自动 abort 上一在途请求且静默不报错', async () => {
    const originalFetch = globalThis.fetch;
    interface PendingFetch {
      url: string;
      signal: AbortSignal | undefined;
      resolveJson: (payload: unknown) => void;
    }
    const pending: PendingFetch[] = [];
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const signal = init?.signal ?? undefined;
      return new Promise<Response>((resolve, reject) => {
        const entry: PendingFetch = {
          url,
          signal,
          resolveJson: (payload) =>
            resolve(
              new Response(JSON.stringify(payload), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            ),
        };
        pending.push(entry);
        signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    }) as unknown as typeof fetch;

    try {
      // 1. repoStore.loadRepoTree 快速连点 -> 第一条请求被 abort，不写 globalError，第二条正常落盘
      const tree1 = useRepoStore.getState().loadRepoTree(true);
      const tree2 = useRepoStore.getState().loadRepoTree(false);
      expect(pending).toHaveLength(2);
      expect(pending[0].signal?.aborted).toBe(true);
      expect(pending[1].signal?.aborted).toBe(false);

      const latestTree = makeTree([makeBranch({ ref: 'main', subject: 'latest-tree' })]);
      pending[1].resolveJson(latestTree);
      await Promise.all([tree1, tree2]);
      expect(useUiStore.getState().globalError).toBeNull();
      expect(useRepoStore.getState().repo?.branches[0].subject).toBe('latest-tree');
      expect(useRepoStore.getState().refreshing).toBe(false);

      // 2. diffStore.openFileDiff 快速切文件 -> 第一个文件请求被 abort，不设 diffError
      pending.length = 0;
      const d1 = useDiffStore.getState().openFileDiff('main', 'feat-a', 'src/A.tsx');
      const d2 = useDiffStore.getState().openFileDiff('main', 'feat-a', 'src/B.tsx');
      expect(pending).toHaveLength(2);
      expect(pending[0].signal?.aborted).toBe(true);
      expect(pending[1].signal?.aborted).toBe(false);

      pending[1].resolveJson({
        baseRef: 'main',
        targetRef: 'feat-a',
        baseSha: 'aaa',
        targetSha: 'bbb',
        files: [{ path: 'src/B.tsx', status: 'M', additions: 1, deletions: 0, isFrontend: true }],
        selectedFile: 'src/B.tsx',
        patch: 'diff -- src/B.tsx',
        truncated: false,
      });
      await Promise.all([d1, d2]);
      expect(useDiffStore.getState().diffError).toBeNull();
      expect(useDiffStore.getState().diffData?.selectedFile).toBe('src/B.tsx');
      expect(useDiffStore.getState().diffLoading).toBe(false);

      // closeDiff 同样立即 abort 在途 diff 请求且不报错
      pending.length = 0;
      const d3 = useDiffStore.getState().openFileDiff('main', 'feat-a', 'src/C.tsx');
      expect(pending).toHaveLength(1);
      useDiffStore.getState().closeDiff();
      expect(pending[0].signal?.aborted).toBe(true);
      await d3;
      expect(useDiffStore.getState().diffError).toBeNull();
      expect(useDiffStore.getState().diffOpen).toBe(false);

      // 3. compareStore.resolveTargetsForPair 快速切换对比对 -> 前一请求立即 abort
      pending.length = 0;
      useCompareStore.setState({ compareBaseRef: 'main', compareTargetRef: 'feat-1', route: '/' });
      const c1 = useCompareStore.getState().resolveTargetsForPair('main', 'feat-1', true);
      useCompareStore.setState({ compareTargetRef: 'feat-2' });
      const c2 = useCompareStore.getState().resolveTargetsForPair('main', 'feat-2', true);
      expect(pending).toHaveLength(2);
      expect(pending[0].signal?.aborted).toBe(true);
      expect(pending[1].signal?.aborted).toBe(false);
      pending[1].resolveJson({
        baseRef: 'main',
        targetRef: 'feat-2',
        recommendedRoute: '/v2',
        targets: [],
        allRoutes: [],
        hasSavedSession: false,
      });
      const [r1, r2] = await Promise.all([c1, c2]);
      expect(r1).toBe('/');
      expect(r2).toBe('/v2');
      expect(useCompareStore.getState().route).toBe('/v2');

      // 4. chronicleStore.loadChronicle 快速切粒度 -> 前一粒度请求立即 abort 且不写 error
      pending.length = 0;
      useChronicleStore.getState().resetChronicle();
      useChronicleStore.setState({ granularity: 'branch' });
      const ch1 = useChronicleStore.getState().loadChronicle(false, 'branch');
      useChronicleStore.setState({ granularity: 'requirement' });
      const ch2 = useChronicleStore.getState().loadChronicle(false, 'requirement');
      expect(pending).toHaveLength(2);
      expect(pending[0].signal?.aborted).toBe(true);
      expect(pending[1].signal?.aborted).toBe(false);
      expect(pending[1].url).toContain('omitMarkdown=1');

      pending[1].resolveJson({
        granularity: 'requirement',
        repoPath: '/tmp/demo',
        repoName: 'demo',
        baseBranch: 'main',
        fingerprint: 'fp-req',
        generatedAt: '2026-12-01T00:00:00Z',
        cached: false,
        sourceMode: 'agent-first',
        primaryOrigin: 'git-static',
        aiPowered: false,
        overview: '需求视角',
        stats: {
          totalPhases: 0,
          totalNodes: 0,
          mergedCount: 0,
          activeCount: 0,
          agentNativeCount: 0,
          branchLensTaskCount: 0,
          aiOrStaticCount: 0,
        },
        phases: [],
        nodes: [],
        edges: [],
        fullMarkdown: '',
      });
      await Promise.all([ch1, ch2]);
      expect(useChronicleStore.getState().error).toBeNull();
      expect(useChronicleStore.getState().chronicle?.granularity).toBe('requirement');
      expect(useChronicleStore.getState().loading).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('Phase 2: chronicleStore 内存缓存严格遵循 2 仓 × 3 粒度 LRU 上限，连续 12 轮跨仓切换零无限增长', () => {
    invalidateChronicleCache();
    expect(MAX_CHRONICLE_CACHE_REPOS).toBe(2);
    expect(MAX_CHRONICLE_CACHE_ENTRIES).toBe(6);

    const makeChronicle = (repoPath: string, granularity: 'branch' | 'requirement' | 'commit') => ({
      granularity,
      repoPath,
      repoName: repoPath.split('/').pop() || 'repo',
      baseBranch: 'main',
      fingerprint: `fp-${repoPath}-${granularity}`,
      generatedAt: '2026-12-01T00:00:00Z',
      cached: false,
      sourceMode: 'agent-first' as const,
      primaryOrigin: 'git-static' as const,
      aiPowered: false,
      overview: `${repoPath}:${granularity}`,
      stats: {
        totalPhases: 0,
        totalNodes: 0,
        mergedCount: 0,
        activeCount: 0,
        agentNativeCount: 0,
        branchLensTaskCount: 0,
        aiOrStaticCount: 0,
      },
      phases: [],
      nodes: [],
      edges: [],
      fullMarkdown: '',
    });

    // 写入 repo-1 与 repo-2 全部 3 粒度 -> 满额 2 仓 × 3 粒度 = 6 条
    for (const g of ['branch', 'requirement', 'commit'] as const) {
      setCachedChronicle('/tmp/repo-1', g, makeChronicle('/tmp/repo-1', g));
      setCachedChronicle('/tmp/repo-2', g, makeChronicle('/tmp/repo-2', g));
    }
    expect(getChronicleCacheStats()).toEqual({ repoCount: 2, entryCount: 6 });

    // 访问 repo-1 刷新其 LRU 活跃度 -> 随后写入 repo-3 应淘汰最久未用的 repo-2
    expect(getCachedChronicle('/tmp/repo-1', 'branch')?.overview).toBe('/tmp/repo-1:branch');
    setCachedChronicle('/tmp/repo-3', 'branch', makeChronicle('/tmp/repo-3', 'branch'));
    expect(getCachedChronicle('/tmp/repo-2', 'branch')).toBeNull();
    expect(getCachedChronicle('/tmp/repo-1', 'commit')?.overview).toBe('/tmp/repo-1:commit');
    expect(getCachedChronicle('/tmp/repo-3', 'branch')?.overview).toBe('/tmp/repo-3:branch');

    // 模拟 12 轮跨仓全粒度切换：始终严守 <= 2 仓 & <= 6 条
    for (let i = 4; i <= 15; i += 1) {
      const repoPath = `/tmp/repo-${i}`;
      for (const g of ['branch', 'requirement', 'commit'] as const) {
        setCachedChronicle(repoPath, g, makeChronicle(repoPath, g));
      }
      const stats = getChronicleCacheStats();
      expect(stats.repoCount).toBeLessThanOrEqual(MAX_CHRONICLE_CACHE_REPOS);
      expect(stats.entryCount).toBeLessThanOrEqual(MAX_CHRONICLE_CACHE_ENTRIES);
    }

    expect(getCachedChronicle('/tmp/repo-14', 'branch')).not.toBeNull();
    expect(getCachedChronicle('/tmp/repo-15', 'commit')).not.toBeNull();
    expect(getCachedChronicle('/tmp/repo-13', 'branch')).toBeNull();

    invalidateChronicleCache();
    expect(getChronicleCacheStats()).toEqual({ repoCount: 0, entryCount: 0 });
  });

  it('REQ-050: 默认仅选单侧进入 compare 自动启动非后端分支，纯后端跳过且 error/ready/starting 不重复拉起', async () => {
    const makeInst = (ref: string, status: PreviewInstance['status']): PreviewInstance => ({
      id: `inst-${ref}`,
      ref,
      sha: `${ref}-sha`,
      label: ref,
      status,
      statusMessage: status,
      upstreamPort: status === 'ready' ? 4410 : null,
      proxyPort: status === 'ready' ? 4411 : null,
      previewUrl: status === 'ready' ? 'http://127.0.0.1:4411' : null,
      worktreePath: null,
      startedAt: 1,
      lastUsedAt: 1,
      logs: [],
    });
    const startSpy = vi
      .spyOn(api, 'startInstance')
      .mockImplementation(async ({ ref }) => makeInst(ref, 'ready'));

    useRepoStore.setState({
      repo: makeTree([
        makeBranch({ ref: 'main', isBase: true }),
        makeBranch({
          ref: 'feat/backend-only',
          isBase: false,
          changeKind: 'backend',
          changedFilesCount: 3,
          changedFrontendFilesCount: 0,
        }),
      ]),
      instances: {},
    });

    // 1. 仅默认选中 main 时切入实时对比 -> 自动启动 main
    useCompareStore.setState({ compareBaseRef: 'main', compareTargetRef: null, compareSurface: 'visual' });
    useCompareStore.getState().changeMode('compare');
    expect(useUiStore.getState().mode).toBe('compare');
    expect(useUiStore.getState().userSelectedMode).toBe(true);
    await vi.waitFor(() => {
      expect(startSpy).toHaveBeenCalledTimes(1);
    });
    expect(startSpy).toHaveBeenCalledWith(expect.objectContaining({ ref: 'main' }));

    // 2. 纯后端单分支 -> 跳过自动启动
    startSpy.mockClear();
    useRepoStore.setState({ instances: {} });
    useCompareStore.setState({
      compareBaseRef: 'feat/backend-only',
      compareTargetRef: null,
      compareSurface: 'visual',
    });
    useCompareStore.getState().changeMode('compare');
    await Promise.resolve();
    expect(startSpy).not.toHaveBeenCalled();

    // 3. 实例已处于 error / ready / starting 时不重复启动、不死循环重试
    for (const status of ['error', 'ready', 'starting'] as const) {
      startSpy.mockClear();
      useRepoStore.setState({ instances: { main: makeInst('main', status) } });
      useCompareStore.setState({ compareBaseRef: 'main', compareTargetRef: null, compareSurface: 'visual' });
      useCompareStore.getState().changeMode('compare');
      await Promise.resolve();
      expect(startSpy).not.toHaveBeenCalled();
    }
  });

  it('REQ-050: 分支树 togglePick 双选前端 A & B 后点顶栏 changeMode(compare) 自动拉起 targets + 预览，往返分支树保持 0 额外请求与现态不变', async () => {
    const makeReadyInst = (ref: string): PreviewInstance => ({
      id: `inst-${ref}`,
      ref,
      sha: `${ref}-sha`,
      label: ref,
      status: 'ready',
      statusMessage: '就绪',
      upstreamPort: 4410,
      proxyPort: 4411,
      previewUrl: 'http://127.0.0.1:4411',
      worktreePath: null,
      startedAt: 1,
      lastUsedAt: 1,
      logs: [],
    });
    const startSpy = vi
      .spyOn(api, 'startInstance')
      .mockImplementation(async ({ ref }) => makeReadyInst(ref));
    const targetsSpy = vi.spyOn(api, 'getCompareTargets').mockResolvedValue({
      baseRef: 'main',
      targetRef: 'feat/ui-hero',
      recommendedRoute: '/hero',
      targets: [],
      allRoutes: [],
      hasSavedSession: false,
      changeSummary: {
        totalFiles: 2,
        frontendFiles: 2,
        backendFiles: 0,
        configOrTestFiles: 0,
        mode: 'visual',
      },
    });

    useRepoStore.setState({
      repo: makeTree([
        makeBranch({ ref: 'main', isBase: true }),
        makeBranch({
          ref: 'feat/ui-hero',
          isBase: false,
          changeKind: 'frontend',
          changedFilesCount: 2,
          changedFrontendFilesCount: 2,
        }),
      ]),
      instances: {},
    });

    // 在分支树 togglePick 选中 A & B
    useCompareStore.getState().togglePick('main');
    useCompareStore.getState().togglePick('feat/ui-hero');
    expect(useCompareStore.getState().resolvedPairKey).toBeNull();

    // 直接点顶栏「实时对比」
    useCompareStore.getState().changeMode('compare');
    expect(useUiStore.getState().mode).toBe('compare');
    expect(useUiStore.getState().userSelectedMode).toBe(true);
    await vi.waitFor(() => {
      expect(targetsSpy).toHaveBeenCalledTimes(1);
      expect(startSpy).toHaveBeenCalledTimes(2);
    });
    expect(targetsSpy).toHaveBeenCalledWith('main', 'feat/ui-hero');
    expect(useCompareStore.getState().resolvedPairKey).toBe('/tmp/demo::main::feat/ui-hero');

    // 已启动对比对往返分支树：0 额外请求且保留自定义路由与 changeSummary
    targetsSpy.mockClear();
    startSpy.mockClear();
    useCompareStore.getState().setRoute('/custom-keep');
    useCompareStore.getState().changeMode('tree');
    expect(useUiStore.getState().mode).toBe('tree');

    useCompareStore.getState().changeMode('compare');
    await Promise.resolve();
    expect(useUiStore.getState().mode).toBe('compare');
    expect(useCompareStore.getState().route).toBe('/custom-keep');
    expect(useCompareStore.getState().changeSummary?.mode).toBe('visual');
    expect(targetsSpy).not.toHaveBeenCalled();
    expect(startSpy).not.toHaveBeenCalled();
  });

  it('REQ-050: 分支树 togglePick 双选纯后端分支对后点顶栏 changeMode(compare) 严守 0 Vite 启动并自动切 code 舞台', async () => {
    const startSpy = vi.spyOn(api, 'startInstance');
    const targetsSpy = vi.spyOn(api, 'getCompareTargets').mockResolvedValue({
      baseRef: 'main',
      targetRef: 'feat/api-only',
      recommendedRoute: '/',
      targets: [],
      allRoutes: [],
      hasSavedSession: false,
      changeSummary: {
        totalFiles: 3,
        frontendFiles: 0,
        backendFiles: 3,
        configOrTestFiles: 0,
        mode: 'code',
      },
    });

    useRepoStore.setState({
      repo: makeTree([
        makeBranch({ ref: 'main', isBase: true }),
        makeBranch({
          ref: 'feat/api-only',
          isBase: false,
          changeKind: 'backend',
          changedFilesCount: 3,
          changedFrontendFilesCount: 0,
        }),
      ]),
      instances: {},
    });

    useCompareStore.getState().togglePick('main');
    useCompareStore.getState().togglePick('feat/api-only');
    useCompareStore.getState().changeMode('compare');

    await vi.waitFor(() => {
      expect(useCompareStore.getState().compareSurface).toBe('code');
    });
    expect(targetsSpy).toHaveBeenCalledTimes(1);
    expect(startSpy).not.toHaveBeenCalled();

    // code 舞台往返分支树同样 0 额外请求与 0 Vite 启动
    targetsSpy.mockClear();
    useCompareStore.getState().changeMode('tree');
    useCompareStore.getState().changeMode('compare');
    await Promise.resolve();
    expect(targetsSpy).not.toHaveBeenCalled();
    expect(startSpy).not.toHaveBeenCalled();
  });

  it('REQ-050: 单选 selectBase / selectTarget（另一侧为空）在 visual 态自动启动非后端分支，纯后端与非 visual 态跳过', async () => {
    const startSpy = vi.spyOn(api, 'startInstance').mockImplementation(async ({ ref }) => ({
      id: `inst-${ref}`,
      ref,
      sha: `${ref}-sha`,
      label: ref,
      status: 'ready',
      statusMessage: '就绪',
      upstreamPort: 4410,
      proxyPort: 4411,
      previewUrl: 'http://127.0.0.1:4411',
      worktreePath: null,
      startedAt: 1,
      lastUsedAt: 1,
      logs: [],
    }));

    useRepoStore.setState({
      repo: makeTree([
        makeBranch({ ref: 'main', isBase: true }),
        makeBranch({ ref: 'feat/ui-a', isBase: false, changeKind: 'frontend' }),
        makeBranch({ ref: 'feat/ui-b', isBase: false, changeKind: 'frontend' }),
        makeBranch({ ref: 'feat/api', isBase: false, changeKind: 'backend' }),
      ]),
      instances: {},
    });

    // 1. selectBase（target 为空）-> 自动启动 feat/ui-a
    useCompareStore.setState({ compareBaseRef: null, compareTargetRef: null, compareSurface: 'visual' });
    await useCompareStore.getState().selectBase('feat/ui-a');
    await vi.waitFor(() => {
      expect(startSpy).toHaveBeenCalledWith(expect.objectContaining({ ref: 'feat/ui-a' }));
    });
    expect(useCompareStore.getState().resolvedPairKey).toBeNull();

    // 2. selectTarget（base 为空）-> 自动启动 feat/ui-b
    startSpy.mockClear();
    useCompareStore.setState({ compareBaseRef: null, compareTargetRef: null, compareSurface: 'visual' });
    await useCompareStore.getState().selectTarget('feat/ui-b');
    await vi.waitFor(() => {
      expect(startSpy).toHaveBeenCalledWith(expect.objectContaining({ ref: 'feat/ui-b' }));
    });

    // 3. 纯后端单选 & code 态单选均不启动预览
    startSpy.mockClear();
    useRepoStore.setState({ instances: {} });
    useCompareStore.setState({ compareBaseRef: null, compareTargetRef: null, compareSurface: 'visual' });
    await useCompareStore.getState().selectBase('feat/api');
    await Promise.resolve();
    expect(startSpy).not.toHaveBeenCalled();

    useCompareStore.setState({ compareBaseRef: null, compareTargetRef: null, compareSurface: 'code' });
    await useCompareStore.getState().selectTarget('feat/ui-b');
    await Promise.resolve();
    expect(startSpy).not.toHaveBeenCalled();
  });
});
