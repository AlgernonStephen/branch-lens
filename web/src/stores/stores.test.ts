import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { dispatchServerEvent } from '../hooks/useServerEvents';
import {
  CODE_DIFF_MODE_STORAGE_KEY,
  STYLE_STORAGE_KEY,
  THEME_STORAGE_KEY,
  useAnalysisStore,
  useAnnotationStore,
  useChronicleStore,
  useCompareStore,
  useDiffStore,
  useRepoStore,
  useSnapshotStore,
  useUiStore,
} from './index';
import type { AppConfigResponse, BranchNode, PreviewInstance, RepoTreeResponse } from '../types';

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
    });
    useSnapshotStore.setState({
      batchSnapshotting: false,
      snapshottingRef: null,
      snapshotProgress: '',
    });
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

    useSnapshotStore.setState({ batchSnapshotting: true, snapshotProgress: 'working' });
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
    expect(useSnapshotStore.getState().batchSnapshotting).toBe(false);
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

  it('selectBase / selectTarget 在 await ensureStart 之前捕获另一侧 ref，等待期间修改另一侧不影响请求参数', async () => {
    let resolveBaseStart!: (inst: PreviewInstance) => void;
    let resolveTargetStart!: (inst: PreviewInstance) => void;
    const startSpy = vi
      .spyOn(api, 'startInstance')
      .mockImplementationOnce(
        () =>
          new Promise<PreviewInstance>((resolve) => {
            resolveBaseStart = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<PreviewInstance>((resolve) => {
            resolveTargetStart = resolve;
          }),
      );
    const targetsSpy = vi.spyOn(api, 'getCompareTargets').mockResolvedValue({
      baseRef: 'feat-a',
      targetRef: 'feat-old',
      recommendedRoute: '/a',
      targets: [],
      hasSavedSession: false,
    });

    // 1. selectBase：等待 ensureStart 期间另一侧 compareTargetRef 被改掉
    useCompareStore.setState({ compareBaseRef: 'main', compareTargetRef: 'feat-old' });
    const basePromise = useCompareStore.getState().selectBase('feat-a');
    expect(useCompareStore.getState().compareBaseRef).toBe('feat-a');

    useCompareStore.setState({ compareTargetRef: 'feat-changed-mid-flight' });
    resolveBaseStart({
      id: '1',
      ref: 'feat-a',
      sha: 'aaa',
      label: 'feat-a',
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
    await basePromise;
    expect(targetsSpy).toHaveBeenNthCalledWith(1, 'feat-a', 'feat-old');

    // 2. selectTarget：等待 ensureStart 期间另一侧 compareBaseRef 被改掉
    useCompareStore.setState({ compareBaseRef: 'base-old', compareTargetRef: 'feat-old' });
    const targetPromise = useCompareStore.getState().selectTarget('feat-b');
    expect(useCompareStore.getState().compareTargetRef).toBe('feat-b');

    useCompareStore.setState({ compareBaseRef: 'base-changed-mid-flight' });
    resolveTargetStart({
      id: '2',
      ref: 'feat-b',
      sha: 'bbb',
      label: 'feat-b',
      status: 'ready',
      statusMessage: '就绪',
      upstreamPort: 4412,
      proxyPort: 4413,
      previewUrl: 'http://127.0.0.1:4413',
      worktreePath: null,
      startedAt: 1,
      lastUsedAt: 1,
      logs: [],
    });
    await targetPromise;
    expect(targetsSpy).toHaveBeenNthCalledWith(2, 'base-old', 'feat-b');
    expect(startSpy).toHaveBeenCalledTimes(2);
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
});
