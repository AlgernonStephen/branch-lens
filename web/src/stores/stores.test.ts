import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { dispatchServerEvent } from '../hooks/useServerEvents';
import {
  STYLE_STORAGE_KEY,
  THEME_STORAGE_KEY,
  useAnalysisStore,
  useAnnotationStore,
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
      hasSavedSession: false,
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
    useUiStore.setState({ mode: 'compare', globalError: 'old error' });

    await useRepoStore.getState().selectRepo('/tmp/demo');

    expect(order).toEqual(['selectRepo', 'getConfig']);
    expect(useUiStore.getState().globalError).toBeNull();
    expect(useUiStore.getState().mode).toBe('tree');
    expect(useSnapshotStore.getState().batchSnapshotting).toBe(false);
    expect(useAnalysisStore.getState().analyzingRefs).toEqual({});
    expect(useCompareStore.getState().compareBaseRef).toBe('main');
    expect(useCompareStore.getState().compareTargetRef).toBeNull();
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
});
