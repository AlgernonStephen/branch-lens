import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, subscribeEvents } from '../api';
import {
  useAnalysisStore,
  useAnnotationStore,
  useChronicleStore,
  useCompareStore,
  useRepoStore,
  useSnapshotStore,
  useTaskStore,
  useUiStore,
} from '../stores';
import type {
  AgentTask,
  BranchNode,
  PreviewInstance,
  ProjectChronicle,
  RepoTreeResponse,
} from '../types';

let capturedCleanup: (() => void) | void;

vi.mock('react', () => ({
  useEffect: (effect: () => void | (() => void)) => {
    capturedCleanup = effect();
  },
}));

import { SSE_LOG_BATCH_MS, useServerEvents } from './useServerEvents';

type Listener = (ev: { data: string }) => void;

class MockEventSource {
  static instances: MockEventSource[] = [];
  readonly url: string;
  closed = false;
  onmessage: Listener | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Listener[]>();

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  emitNamed(type: string, payload: unknown): void {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    for (const fn of this.listeners.get(type) ?? []) {
      fn({ data });
    }
  }

  emitMessage(payload: unknown): void {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    this.onmessage?.({ data });
  }

  triggerError(): void {
    this.onerror?.();
  }

  close(): void {
    this.closed = true;
  }
}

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

describe('subscribeEvents & useServerEvents SSE 链路', () => {
  const originalEventSource = globalThis.EventSource;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.restoreAllMocks();
    MockEventSource.instances = [];
    capturedCleanup = undefined;
    (globalThis as unknown as { EventSource: typeof MockEventSource }).EventSource = MockEventSource;

    useRepoStore.setState({
      config: null,
      repo: makeTree([makeBranch({ ref: 'main' }), makeBranch({ ref: 'feat-1', isBase: false })]),
      booting: false,
      instances: {},
      instanceLogsByRef: {},
      refreshing: false,
      cleaning: false,
    });
    useAnnotationStore.setState({
      annotation: null,
      annotating: false,
      annotateProgress: '',
      annotateError: null,
    });
    useSnapshotStore.getState().resetSnapshotState();
    useAnalysisStore.setState({
      batchAnalyzing: false,
      analyzingRefs: {},
      analysisProgress: '',
    });
    useCompareStore.setState({
      hasSavedSession: false,
      sessionSyncVersion: 0,
    });
    useUiStore.setState({ mode: 'tree' });
    useChronicleStore.getState().resetChronicle();
    useTaskStore.getState().resetTaskState();
  });

  afterEach(() => {
    if (capturedCleanup) {
      capturedCleanup();
      capturedCleanup = undefined;
    }
    vi.useRealTimers();
    globalThis.EventSource = originalEventSource;
  });

  it('useServerEvents 建立订阅并将事件经 subscribeEvents 分发到对应 store，包含 repo:update 无树数据重拉分支', async () => {
    const reloadedTree = makeTree([makeBranch({ ref: 'main', subject: 'reloaded-via-api' })]);
    const getTreeSpy = vi.spyOn(api, 'getRepoTree').mockResolvedValue(reloadedTree);

    useServerEvents();

    expect(MockEventSource.instances).toHaveLength(1);
    const es = MockEventSource.instances[0];
    expect(es.url).toBe('/api/events');

    const inst: PreviewInstance = {
      id: 'i1',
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
      logs: ['boot'],
    };
    es.emitNamed('instance:update', inst);
    expect(useRepoStore.getState().instances['feat-1']).toEqual(inst);
    const instancesRefBeforeLog = useRepoStore.getState().instances;

    es.emitNamed('instance:log', { ref: 'feat-1', line: 'ready on 4410' });
    // 80ms 批处理窗口内尚未落库，到期后批量写入 instanceLogsByRef 且不重建 instances 引用
    expect(useRepoStore.getState().instanceLogsByRef['feat-1']).toEqual(['boot']);
    vi.advanceTimersByTime(SSE_LOG_BATCH_MS);
    expect(useRepoStore.getState().instances).toBe(instancesRefBeforeLog);
    expect(useRepoStore.getState().instanceLogsByRef['feat-1']).toEqual(['boot', 'ready on 4410']);

    es.emitNamed('ai:progress', { message: '正在截图…' });
    expect(useAnnotationStore.getState().annotateProgress).toBe('正在截图…');

    es.emitNamed('snapshot:update', {
      ref: 'feat-1',
      thumbnailUrl: '/api/assets/snapshots/demo/thumb.png',
      message: '已完成 feat-1',
    });
    expect(useSnapshotStore.getState().snapshotProgress).toBe('已完成 feat-1');
    expect(useRepoStore.getState().repo?.branches.find((b) => b.ref === 'feat-1')?.thumbnailUrl).toBe(
      '/api/assets/snapshots/demo/thumb.png',
    );

    es.emitNamed('analysis:update', { ref: 'feat-1', status: 'analyzing', message: '分析 feat-1 中' });
    expect(useAnalysisStore.getState().analyzingRefs['feat-1']).toBe(true);
    expect(useAnalysisStore.getState().analysisProgress).toBe('分析 feat-1 中');

    // task:update 与 task:log 通过 EventSource 具名事件实时同步到 taskStore
    const taskObj: AgentTask = {
      id: 't-sse-1',
      repoHash: 'abc123',
      kind: 'visual-fix',
      title: 'SSE 任务',
      instruction: '修复样式',
      sourceRef: 'main',
      taskBranch: 'bl/task-t-sse-1-fix',
      worktreePath: null,
      context: {},
      mode: 'direct',
      agent: 'codex',
      status: 'running',
      processExitConfirmed: false,
      createdAt: '2026-11-27T01:00:00Z',
      updatedAt: '2026-11-27T01:00:00Z',
    };
    es.emitNamed('task:update', taskObj);
    expect(useTaskStore.getState().tasks[0]?.id).toBe('t-sse-1');
    es.emitNamed('task:log', {
      taskId: 't-sse-1',
      event: { ts: '2026-11-27T01:00:02Z', kind: 'command', text: 'npm run typecheck' },
    });
    vi.advanceTimersByTime(SSE_LOG_BATCH_MS);
    expect(useTaskStore.getState().eventsByTaskId['t-sse-1']).toHaveLength(1);
    expect(useTaskStore.getState().eventsByTaskId['t-sse-1'][0].text).toBe('npm run typecheck');

    // session:update 实时同步登录态并递增 sessionSyncVersion
    es.emitNamed('session:update', { repoHash: 'abc123', hasSession: true, cookieNames: ['sid'] });
    expect(useCompareStore.getState().hasSavedSession).toBe(true);
    expect(useCompareStore.getState().sessionSyncVersion).toBe(1);

    // 无效 JSON 与心跳消息应被安全忽略
    es.emitNamed('ai:progress', 'not-valid-json');
    es.emitMessage(': heartbeat');
    expect(useAnnotationStore.getState().annotateProgress).toBe('正在截图…');

    // repo:update 不含 branches 时应触发 loadRepoTree 重新拉取
    es.emitNamed('repo:update', { reason: 'external-change' });
    await vi.waitFor(() => {
      expect(getTreeSpy).toHaveBeenCalledWith(false);
    });
    expect(useRepoStore.getState().repo?.branches[0].subject).toBe('reloaded-via-api');

    // chronicle:update 在非 chronicle 模式下仅标记 staleVersion 递增，不立即发起拉取
    const fakeChronicle: ProjectChronicle = {
      repoPath: '/tmp/demo',
      repoName: 'demo',
      baseBranch: 'main',
      fingerprint: 'fp-sse',
      generatedAt: '2026-11-28T01:10:00Z',
      cached: false,
      sourceMode: 'agent-first',
      primaryOrigin: 'agent-chronicle',
      aiPowered: false,
      overview: 'SSE 刷新后的开发历程',
      stats: {
        totalPhases: 1,
        totalNodes: 1,
        mergedCount: 0,
        activeCount: 0,
        agentNativeCount: 1,
        branchLensTaskCount: 0,
        aiOrStaticCount: 0,
      },
      phases: [],
      nodes: [],
      edges: [],
      fullMarkdown: '# demo',
    };
    const getChronicleSpy = vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(fakeChronicle);

    useUiStore.setState({ mode: 'tree' });
    es.emitNamed('chronicle:update', { repoHash: 'abc123', updatedAt: '2026-11-28T01:10:00Z' });
    expect(useChronicleStore.getState().staleVersion).toBe(1);
    expect(getChronicleSpy).not.toHaveBeenCalled();

    // 处于 chronicle 模式时收到 chronicle:update 立即刷新最新历程并清零 staleVersion
    useUiStore.setState({ mode: 'chronicle' });
    es.emitNamed('chronicle:update', { repoHash: 'abc123', updatedAt: '2026-11-28T01:11:00Z' });
    await vi.waitFor(() => {
      expect(getChronicleSpy).toHaveBeenCalledWith(false, 'branch');
    });
    expect(useChronicleStore.getState().chronicle?.overview).toBe('SSE 刷新后的开发历程');
    expect(useChronicleStore.getState().staleVersion).toBe(0);
  });

  it('onerror 后立即关闭当前连接并在 2500ms 后重连，新连接继续正常分发事件', () => {
    useServerEvents();

    expect(MockEventSource.instances).toHaveLength(1);
    const first = MockEventSource.instances[0];
    expect(first.closed).toBe(false);

    first.triggerError();
    expect(first.closed).toBe(true);

    // 2500ms 到期前不重连
    vi.advanceTimersByTime(2499);
    expect(MockEventSource.instances).toHaveLength(1);

    // 满 2500ms 后建立新连接
    vi.advanceTimersByTime(1);
    expect(MockEventSource.instances).toHaveLength(2);
    const second = MockEventSource.instances[1];
    expect(second.closed).toBe(false);

    second.emitMessage({ type: 'ai:progress', data: { message: '重连后收到进度' } });
    expect(useAnnotationStore.getState().annotateProgress).toBe('重连后收到进度');
  });

  it('组件卸载（cleanup）与 subscribeEvents 取消订阅时关闭 EventSource 并取消待重连定时器', () => {
    // 场景 A：useServerEvents 卸载时处于 onerror 等待重连状态
    useServerEvents();
    const first = MockEventSource.instances[0];
    first.triggerError();
    expect(first.closed).toBe(true);

    // 卸载取消待重连 timer
    capturedCleanup?.();
    capturedCleanup = undefined;

    vi.advanceTimersByTime(10000);
    expect(MockEventSource.instances).toHaveLength(1);

    // 场景 B：subscribeEvents 连接中直接取消订阅，关闭连接且不再重连
    const received: unknown[] = [];
    const unsubscribe = subscribeEvents((ev) => received.push(ev));
    expect(MockEventSource.instances).toHaveLength(2);
    const second = MockEventSource.instances[1];

    unsubscribe();
    expect(second.closed).toBe(true);

    // 取消后再触发 onerror 也不应排程重连
    second.triggerError();
    vi.advanceTimersByTime(10000);
    expect(MockEventSource.instances).toHaveLength(2);
    expect(received).toHaveLength(0);
  });

  it('REQ-039: snapshot:update 同步当前 snapshottingRef、完成/失败清空并递增 thumbnailVersions 破除缓存，切仓 repo:update 复位 showThumbs', () => {
    useSnapshotStore.setState({ showThumbs: true, batchSnapshotting: true });
    useServerEvents();
    const es = MockEventSource.instances[0];

    // 1. 开始抓图事件（无 status）：写入进度并置当前 snapshottingRef
    es.emitNamed('snapshot:update', {
      ref: 'feat-1',
      message: '正在抓取 (1/2)：feat-1',
    });
    expect(useSnapshotStore.getState().snapshotProgress).toBe('正在抓取 (1/2)：feat-1');
    expect(useSnapshotStore.getState().snapshottingRef).toBe('feat-1');

    // 2. 完成事件（status: 'ok' + thumbnailUrl）：清空 snapshottingRef、更新分支缩略图并递增版本
    es.emitNamed('snapshot:update', {
      ref: 'feat-1',
      sha: 'bbb',
      status: 'ok',
      thumbnailUrl: '/api/assets/snapshots/demo/feat-1.png',
      message: '已完成 (1/2)：feat-1',
    });
    expect(useSnapshotStore.getState().snapshottingRef).toBeNull();
    expect(useSnapshotStore.getState().thumbnailVersions['feat-1']).toBe(1);
    expect(useRepoStore.getState().repo?.branches.find((b) => b.ref === 'feat-1')?.thumbnailUrl).toBe(
      '/api/assets/snapshots/demo/feat-1.png',
    );

    // 3. 下一分支开始 → 失败（status: 'error'）：清空 snapshottingRef 且不递增版本号
    es.emitNamed('snapshot:update', {
      ref: 'main',
      message: '正在抓取 (2/2)：main',
    });
    expect(useSnapshotStore.getState().snapshottingRef).toBe('main');

    es.emitNamed('snapshot:update', {
      ref: 'main',
      sha: 'aaa111',
      status: 'error',
      error: '启动超时',
      message: '已完成 (2/2)：main',
    });
    expect(useSnapshotStore.getState().snapshottingRef).toBeNull();
    expect(useSnapshotStore.getState().thumbnailVersions['main']).toBeUndefined();

    // 4. 切换不同仓库的 repo:update 自动复位 showThumbs = false 与 thumbnailVersions = {}
    es.emitNamed('repo:update', {
      ...makeTree([makeBranch({ ref: 'main' })]),
      repoPath: '/tmp/other-repo',
      repoHash: 'other999',
      repoName: 'other-repo',
    });
    expect(useSnapshotStore.getState().showThumbs).toBe(false);
    expect(useSnapshotStore.getState().thumbnailVersions).toEqual({});
  });

  it('Phase 1 SSE 80ms 批处理：高频 instance:log / task:log 合帧提交、遇关键状态事件或卸载立即 flush 且保持顺序完整', () => {
    useServerEvents();
    const es = MockEventSource.instances[0];

    const inst: PreviewInstance = {
      id: 'i-batch',
      ref: 'feat-1',
      sha: 'bbb',
      label: 'feat-1',
      status: 'starting',
      statusMessage: '启动中',
      upstreamPort: 4410,
      proxyPort: 4411,
      previewUrl: 'http://127.0.0.1:4411',
      worktreePath: null,
      startedAt: 10,
      lastUsedAt: 10,
      logs: ['boot'],
    };
    es.emitNamed('instance:update', inst);
    const instancesBeforeBurst = useRepoStore.getState().instances;

    let repoNotifications = 0;
    let taskNotifications = 0;
    const unsubRepo = useRepoStore.subscribe(() => {
      repoNotifications += 1;
    });
    const unsubTask = useTaskStore.subscribe(() => {
      taskNotifications += 1;
    });

    try {
      // 1. 80ms 窗口内连发 30 条 instance:log 与 30 条 task:log -> 仅触发各 1 次 store 更新
      for (let i = 0; i < 30; i++) {
        es.emitNamed('instance:log', { ref: 'feat-1', line: `log-${i}` });
        es.emitNamed('task:log', {
          taskId: 't-batch',
          event: { seq: i + 1, ts: '2026-12-01T00:00:01Z', kind: 'command', text: `ev-${i}` },
        });
      }
      expect(repoNotifications).toBe(0);
      expect(taskNotifications).toBe(0);

      vi.advanceTimersByTime(SSE_LOG_BATCH_MS - 1);
      expect(repoNotifications).toBe(0);
      expect(taskNotifications).toBe(0);

      vi.advanceTimersByTime(1);
      expect(repoNotifications).toBe(1);
      expect(taskNotifications).toBe(1);
      expect(useRepoStore.getState().instances).toBe(instancesBeforeBurst);
      expect(useRepoStore.getState().instanceLogsByRef['feat-1']).toHaveLength(31);
      expect(useRepoStore.getState().instanceLogsByRef['feat-1'][30]).toBe('log-29');
      expect(useTaskStore.getState().eventsByTaskId['t-batch']).toHaveLength(30);
      expect(useTaskStore.getState().eventsByTaskId['t-batch'][29].text).toBe('ev-29');

      // 2. 收到 task:update / instance:update 时立刻 flush 挂起日志，不等 80ms
      es.emitNamed('task:log', {
        taskId: 't-batch',
        event: { seq: 31, ts: '2026-12-01T00:00:02Z', kind: 'status', text: 'final-step' },
      });
      expect(useTaskStore.getState().eventsByTaskId['t-batch']).toHaveLength(30);
      es.emitNamed('task:update', {
        id: 't-batch',
        repoHash: 'abc123',
        kind: 'visual-fix',
        title: '批处理任务',
        instruction: '测试',
        sourceRef: 'main',
        taskBranch: 'bl/task-batch',
        worktreePath: null,
        context: {},
        mode: 'direct',
        agent: 'codex',
        status: 'done',
        processExitConfirmed: true,
        version: 2,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:02Z',
      } satisfies AgentTask);
      expect(useTaskStore.getState().eventsByTaskId['t-batch']).toHaveLength(31);
      expect(useTaskStore.getState().eventsByTaskId['t-batch'][30].text).toBe('final-step');
      expect(useTaskStore.getState().tasks[0]?.status).toBe('done');

      // 3. 收到 instance:log 后未满 80ms 即卸载：cleanup 立刻 flush 不丢日志
      es.emitNamed('instance:log', { ref: 'feat-1', line: 'before-unmount' });
      expect(useRepoStore.getState().instanceLogsByRef['feat-1']).toHaveLength(31);
      capturedCleanup?.();
      capturedCleanup = undefined;
      expect(useRepoStore.getState().instanceLogsByRef['feat-1']).toHaveLength(32);
      expect(useRepoStore.getState().instanceLogsByRef['feat-1'][31]).toBe('before-unmount');
    } finally {
      unsubRepo();
      unsubTask();
    }
  });

  it('REQ-045: SSE deps-prewarm:update 实时更新当前仓库 depsPrewarmStatus，并严格丢弃不匹配 repoHash 的旧仓事件', () => {
    useRepoStore.setState({ depsPrewarmStatus: null });
    useServerEvents();
    const es = MockEventSource.instances[0];

    // 1. 当前仓库 repoHash 匹配（abc123）→ 实时写入 store
    es.emitNamed('deps-prewarm:update', {
      repoHash: 'abc123',
      enabled: true,
      running: true,
      totalLocks: 2,
      readyLocks: 1,
      currentBranch: 'feat-1',
      currentPhase: 'installing',
      cacheEntries: 1,
      cacheBytes: 1024 * 1024,
    });
    expect(useRepoStore.getState().depsPrewarmStatus).toEqual({
      repoHash: 'abc123',
      enabled: true,
      running: true,
      totalLocks: 2,
      readyLocks: 1,
      currentBranch: 'feat-1',
      currentPhase: 'installing',
      cacheEntries: 1,
      cacheBytes: 1024 * 1024,
    });

    // 2. 不匹配当前仓库 repoHash 的旧仓事件 → 静默忽略防串台
    es.emitNamed('deps-prewarm:update', {
      repoHash: 'stale-other-repo',
      enabled: true,
      running: true,
      totalLocks: 9,
      readyLocks: 0,
      currentBranch: 'other-branch',
      currentPhase: 'scanning',
      cacheEntries: 0,
      cacheBytes: 0,
    });
    expect(useRepoStore.getState().depsPrewarmStatus?.repoHash).toBe('abc123');
    expect(useRepoStore.getState().depsPrewarmStatus?.readyLocks).toBe(1);
  });
});
