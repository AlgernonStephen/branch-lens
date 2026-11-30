import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { dispatchServerEvent } from '../hooks/useServerEvents';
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
      refreshing: false,
      cleaning: false,
    });
    useCompareStore.setState({
      compareBaseRef: null,
      compareTargetRef: null,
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

    dispatchServerEvent({ type: 'instance:log', data: { ref: 'feat-1', line: 'line-250' } });
    const logs = useRepoStore.getState().instances['feat-1'].logs;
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

    // 1. 仅选 base（target 为空）时及切到 compare 模式时不盲目拉起 Vite
    useCompareStore.setState({ compareBaseRef: 'main', compareTargetRef: null, compareSurface: 'visual' });
    useCompareStore.getState().changeMode('compare');
    await useCompareStore.getState().selectBase('main');
    expect(startSpy).not.toHaveBeenCalled();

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

  it('BL-QA-16: saveSettings 保存配置后以 forceRefresh=true 强制刷新分支树并兼容 autoLogin: null', async () => {
    const tree = makeTree();
    const updatedCfg = makeConfig();
    const updateSpy = vi.spyOn(api, 'updateConfig').mockResolvedValueOnce(updatedCfg);
    const treeSpy = vi.spyOn(api, 'getRepoTree').mockResolvedValueOnce(tree);
    vi.spyOn(api, 'getAgentStatus').mockResolvedValue({
      codex: { installed: true, model: 'gpt-6.2-sol' },
    });

    useRepoStore.setState({ repo: tree });
    await useRepoStore.getState().saveSettings({
      repoConfig: {
        devCommand: '',
        auth: { mockAuthEnabled: false, autoLogin: null },
      },
    });

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(treeSpy).toHaveBeenCalledWith(true);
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

      let resolveFirst!: (items: []) => void;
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

      resolveFirst([]);
      await firstRun;

      expect(loadTreeSpy).toHaveBeenCalledTimes(1);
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
});
