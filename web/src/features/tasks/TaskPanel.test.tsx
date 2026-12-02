// @vitest-environment jsdom
import React, { Profiler, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../../api';
import { dispatchServerEvent } from '../../hooks/useServerEvents';
import { MAX_TASK_EVENTS, useRepoStore, useTaskStore, useUiStore } from '../../stores';
import { normalizeVerification, type AgentEventBrief, type AgentTask, type AnnotationResult, type TaskStatus } from '../../types';
import { TopBar } from '../shell/TopBar';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import { TaskComposer } from './TaskComposer';
import { TaskPanel } from './TaskPanel';
import { VerificationSummaryCard } from './VerificationSummaryCard';
import { VerificationModal } from './VerificationView';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeTask(id: string, status: TaskStatus | 'queued', overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id,
    repoHash: 'aabbccddeeff',
    kind: 'visual-fix',
    title: `任务 ${id}`,
    instruction: '修复按钮间距',
    sourceRef: 'main',
    taskBranch: status === 'done' ? `bl/task-${id}-fix` : '',
    worktreePath: null,
    context: {},
    mode: 'direct',
    agent: 'codex',
    status: status as TaskStatus,
    processExitConfirmed: true,
    version: 1,
    createdAt: '2026-11-27T01:00:00.000Z',
    updatedAt: '2026-11-27T01:00:00.000Z',
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('TaskPanel、TaskComposer、taskStore 一致性与 TopBar Codex 状态', () => {
  let container: HTMLDivElement;
  let root: Root;
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'getCodexSessions').mockResolvedValue({
      available: true,
      codexHome: '/tmp/.codex',
      repoPath: '/tmp/demo',
      matchedProjects: [{ id: 'proj-1', name: 'branch-lens', roots: ['/tmp/demo'], matchedCurrentRepo: true }],
      allProjects: [{ id: 'proj-1', name: 'branch-lens', roots: ['/tmp/demo'], matchedCurrentRepo: true }],
      sessions: [
        {
          id: 'sess-base-01',
          title: '原始功能开发对话',
          cwd: '/tmp/demo',
          projectId: 'proj-1',
          projectName: 'branch-lens',
          gitBranch: 'main',
          updatedAt: '2026-11-27T06:00:00.000Z',
          matchedCurrentRepo: true,
        },
      ],
    });
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({
      taskPanelOpen: true,
      settingsOpen: false,
      settingsTab: 'ai',
      logOpen: false,
      theme: 'light',
      visualStyle: 'glass',
      mode: 'tree',
      toasts: [],
    });
    useTaskStore.getState().resetTaskState();
    useTaskStore.setState({
      agentStatus: { codex: { installed: true, version: 'codex-cli 0.165.0', model: 'gpt-6.1-terra' } },
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    globalThis.ResizeObserver = originalResizeObserver;
    delete (window as unknown as { __xss?: unknown }).__xss;
  });

  it('渲染全部任务状态徽标（draft/queued/running/committing/done/failed/cancelled/interrupted）', async () => {
    const statuses: Array<{ status: TaskStatus | 'queued'; label: string }> = [
      { status: 'draft', label: '草稿' },
      { status: 'queued', label: '排队中' },
      { status: 'running', label: '执行中' },
      { status: 'committing', label: '提交中' },
      { status: 'done', label: '已完成' },
      { status: 'failed', label: '失败' },
      { status: 'cancelled', label: '已取消' },
      { status: 'interrupted', label: '已中断' },
    ];
    const tasks = statuses.map((s, i) => makeTask(`t${i}`, s.status));
    useTaskStore.setState({
      tasks,
      selectedTaskId: tasks[0].id,
      eventsByTaskId: Object.fromEntries(tasks.map((t) => [t.id, []])),
      historyLoaded: Object.fromEntries(tasks.map((t) => [t.id, true])),
    });

    await act(async () => {
      root.render(<TaskPanel />);
    });

    for (const { status, label } of statuses) {
      const badge = container.querySelector(`[data-task-status="${status}"]`);
      expect(badge, `状态 ${status} 徽标应存在`).not.toBeNull();
      expect(badge?.textContent?.trim()).toBe(label);
    }
  });

  it('committing 状态下“取消任务”按钮置灰并提示原因，点击不调用 cancelTask', async () => {
    const cancelSpy = vi.spyOn(api, 'cancelTask').mockResolvedValue(makeTask('tc1', 'cancelled', { version: 2 }));
    const committingTask = makeTask('tc1', 'committing', { version: 2 });
    useTaskStore.setState({
      tasks: [committingTask],
      selectedTaskId: 'tc1',
      eventsByTaskId: { tc1: [] },
      historyLoaded: { tc1: true },
    });

    await act(async () => {
      root.render(<TaskPanel />);
    });

    const cancelBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('取消任务'),
    ) as HTMLButtonElement;
    expect(cancelBtn).toBeDefined();
    expect(cancelBtn.disabled).toBe(true);
    expect(cancelBtn.title).toContain('任务正在提交结果，无法取消');
    expect(container.textContent).toContain('任务正在提交结果，无法取消');

    await act(async () => {
      cancelBtn.click();
    });
    expect(cancelSpy).not.toHaveBeenCalled();
  });

  it('事件流 XSS 安全：恶意 HTML/script 仅作为纯文本展示不被执行，且最多保留最近 500 条', async () => {
    const t = makeTask('txss', 'running');
    useTaskStore.setState({
      tasks: [t],
      selectedTaskId: 'txss',
      eventsByTaskId: { txss: [] },
      historyLoaded: { txss: true },
    });

    await act(async () => {
      root.render(<TaskPanel />);
    });

    const xssImg = '<img src="x" onerror="window.__xss=1" />';
    const xssScript = '<script>window.__xss=2</script><b>加粗注入</b>';

    await act(async () => {
      dispatchServerEvent({
        type: 'task:log',
        data: { taskId: 'txss', event: { seq: 1, ts: '2026-11-27T01:01:00Z', kind: 'command', text: xssImg } },
      });
      dispatchServerEvent({
        type: 'task:log',
        data: { taskId: 'txss', event: { seq: 2, ts: '2026-11-27T01:01:01Z', kind: 'message', text: xssScript } },
      });
    });

    // 绝不创建 <img> / <script> / <b> 元素，且全局未被 XSS 执行
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect((window as unknown as { __xss?: unknown }).__xss).toBeUndefined();
    expect(container.textContent).toContain(xssImg);
    expect(container.textContent).toContain(xssScript);

    // 推送超过 500 条事件，仅保留最近 500 条
    await act(async () => {
      for (let i = 0; i < MAX_TASK_EVENTS + 25; i++) {
        dispatchServerEvent({
          type: 'task:log',
          data: {
            taskId: 'txss',
            event: { seq: 3 + i, ts: '2026-11-27T01:02:00Z', kind: 'status', text: `line-${i}` },
          },
        });
      }
    });

    expect(useTaskStore.getState().eventsByTaskId.txss.length).toBe(MAX_TASK_EVENTS);
    expect(container.textContent).toContain(`仅保留最近 ${MAX_TASK_EVENTS} 条`);
  });

  it('残留 worktree 清理遇到 409 时展示原因，二次确认后调用 force=1 强制清理', async () => {
    const residualTask = makeTask('tclean', 'interrupted', {
      worktreePath: '/tmp/wt/tclean',
      processExitConfirmed: false,
      cleanupError: '服务重启，残留工作区待清理',
      version: 2,
    });
    useTaskStore.setState({
      tasks: [residualTask],
      selectedTaskId: 'tclean',
      eventsByTaskId: { tclean: [] },
      historyLoaded: { tclean: true },
    });

    const cleanupSpy = vi
      .spyOn(api, 'cleanupTask')
      .mockRejectedValueOnce(
        new ApiError('无法确认进程状态（未记录 PID），请确认 Codex 进程已经退出后，使用强制清理', 409),
      )
      .mockResolvedValueOnce({
        ...residualTask,
        worktreePath: null,
        cleanupError: null,
        processExitConfirmed: false,
        version: 3,
      });

    await act(async () => {
      root.render(<TaskPanel />);
    });

    const cleanBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '清理残留',
    ) as HTMLButtonElement;
    await act(async () => {
      cleanBtn.click();
    });

    expect(cleanupSpy).toHaveBeenNthCalledWith(1, 'tclean', { force: false });
    expect(container.textContent).toContain('请确认 Codex 进程已经退出后，使用强制清理');

    // 点击“强制清理…”弹出二次确认对话框
    const forceTrigger = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '强制清理…',
    ) as HTMLButtonElement;
    expect(forceTrigger).toBeDefined();
    await act(async () => {
      forceTrigger.click();
    });

    expect(container.textContent).toContain('确认强制清理残留工作区');
    const confirmForceBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('我已确认退出，强制清理'),
    ) as HTMLButtonElement;
    await act(async () => {
      confirmForceBtn.click();
    });

    expect(cleanupSpy).toHaveBeenNthCalledWith(2, 'tclean', { force: true });
    expect(useTaskStore.getState().tasks[0].worktreePath).toBeNull();
  });

  it('事件流一致性 (a)：打开面板前已收到 SSE 日志，打开后仍拉取完整历史并按 seq 补全排序去重', async () => {
    const task = makeTask('tpre', 'running', { version: 2 });
    const getEventsSpy = vi.spyOn(api, 'getTaskEvents').mockResolvedValue([
      { seq: 1, ts: '2026-11-27T01:00:01Z', kind: 'status', text: 'hist-1' },
      { seq: 2, ts: '2026-11-27T01:00:02Z', kind: 'thinking', text: 'hist-2' },
      { seq: 3, ts: '2026-11-27T01:00:03Z', kind: 'command', text: 'hist-3' },
      { seq: 4, ts: '2026-11-27T01:00:04Z', kind: 'message', text: 'live-4' },
    ]);

    // 面板关闭状态下先收到实时 SSE（seq 4、5）
    useUiStore.setState({ taskPanelOpen: false });
    useTaskStore.setState({ tasks: [task], selectedTaskId: 'tpre' });
    dispatchServerEvent({
      type: 'task:log',
      data: { taskId: 'tpre', event: { seq: 4, ts: '2026-11-27T01:00:04Z', kind: 'message', text: 'live-4' } },
    });
    dispatchServerEvent({
      type: 'task:log',
      data: { taskId: 'tpre', event: { seq: 5, ts: '2026-11-27T01:00:05Z', kind: 'message', text: 'live-5' } },
    });
    expect(useTaskStore.getState().historyLoaded.tpre).toBeFalsy();
    expect(useTaskStore.getState().eventsByTaskId.tpre.map((e) => e.seq)).toEqual([4, 5]);

    await act(async () => {
      root.render(<TaskPanel />);
    });
    expect(getEventsSpy).not.toHaveBeenCalled();

    // 打开面板：尽管 eventsByTaskId['tpre'] 已有 SSE 日志，仍必须拉取历史
    await act(async () => {
      useUiStore.getState().setTaskPanelOpen(true);
    });

    expect(getEventsSpy).toHaveBeenCalledTimes(1);
    expect(getEventsSpy).toHaveBeenCalledWith('tpre');
    expect(useTaskStore.getState().historyLoaded.tpre).toBe(true);
    expect(useTaskStore.getState().eventsByTaskId.tpre.map((e) => e.text)).toEqual([
      'hist-1',
      'hist-2',
      'hist-3',
      'live-4',
      'live-5',
    ]);
    expect(container.textContent).toContain('hist-1');
    expect(container.textContent).toContain('live-5');
  });

  it('事件流一致性 (b)：拉取历史请求进行中收到重叠 SSE 事件，结果不重复且严格按 seq 排序', async () => {
    const task = makeTask('tinflight', 'running', { version: 2 });
    const historyReq = deferred<AgentEventBrief[]>();
    vi.spyOn(api, 'getTaskEvents').mockReturnValue(historyReq.promise);
    useTaskStore.setState({ tasks: [task], selectedTaskId: 'tinflight' });

    // 开始拉取历史（尚未返回）
    const selectPromise = useTaskStore.getState().selectTask('tinflight');

    // 请求进行中连续收到重叠 + 新增 SSE 事件（含乱序 seq 5 -> seq 3 -> seq 4）
    dispatchServerEvent({
      type: 'task:log',
      data: { taskId: 'tinflight', event: { seq: 5, ts: '2026-11-27T01:00:05Z', kind: 'message', text: 'ev-5' } },
    });
    dispatchServerEvent({
      type: 'task:log',
      data: { taskId: 'tinflight', event: { seq: 3, ts: '2026-11-27T01:00:03Z', kind: 'command', text: 'ev-3' } },
    });
    dispatchServerEvent({
      type: 'task:log',
      data: { taskId: 'tinflight', event: { seq: 4, ts: '2026-11-27T01:00:04Z', kind: 'file_change', text: 'ev-4' } },
    });

    // 历史响应返回 seq 1..4（与 SSE 的 3、4 重叠）
    historyReq.resolve([
      { seq: 1, ts: '2026-11-27T01:00:01Z', kind: 'status', text: 'ev-1' },
      { seq: 2, ts: '2026-11-27T01:00:02Z', kind: 'thinking', text: 'ev-2' },
      { seq: 3, ts: '2026-11-27T01:00:03Z', kind: 'command', text: 'ev-3' },
      { seq: 4, ts: '2026-11-27T01:00:04Z', kind: 'file_change', text: 'ev-4' },
    ]);
    await selectPromise;

    const merged = useTaskStore.getState().eventsByTaskId.tinflight;
    expect(merged.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(merged.map((e) => e.text)).toEqual(['ev-1', 'ev-2', 'ev-3', 'ev-4', 'ev-5']);
    expect(useTaskStore.getState().historyLoaded.tinflight).toBe(true);
  });

  it('版本号一致性 (c)：先收到 version=5 的 SSE，后返回 version=3 的列表或操作响应时，状态仍保持 version=5', async () => {
    const staleListReq = deferred<AgentTask[]>();
    vi.spyOn(api, 'listTasks').mockReturnValue(staleListReq.promise);
    vi.spyOn(api, 'cancelTask').mockResolvedValue(
      makeTask('tver', 'running', { version: 3, resultSummary: '旧响应 v3' }),
    );
    vi.spyOn(api, 'cleanupTask').mockResolvedValue(
      makeTask('tver', 'running', { version: 4, resultSummary: '旧清理响应 v4' }),
    );

    // 发起较慢的 loadTasks 请求
    const loadPromise = useTaskStore.getState().loadTasks();

    // 在列表返回之前，SSE 先推送了 version=5 的终态，并推送了一个新创建的任务 tnew
    dispatchServerEvent({
      type: 'task:update',
      data: makeTask('tver', 'done', {
        version: 5,
        taskBranch: 'bl/task-tver-ok',
        resultSummary: '最新完成状态 v5',
      }),
    });
    dispatchServerEvent({
      type: 'task:update',
      data: makeTask('tnew', 'running', { version: 1, title: '请求期间新建任务' }),
    });

    // 较旧的 listTasks 响应返回 version=3 的 tver（且尚未包含 tnew）
    staleListReq.resolve([
      makeTask('tver', 'running', { version: 3, taskBranch: '', resultSummary: '过期列表 v3' }),
    ]);
    await loadPromise;

    const afterLoad = useTaskStore.getState().tasks.find((t) => t.id === 'tver');
    expect(afterLoad?.version).toBe(5);
    expect(afterLoad?.status).toBe('done');
    expect(afterLoad?.resultSummary).toBe('最新完成状态 v5');
    // 请求期间通过 SSE 新到的任务不被过期列表误删
    expect(useTaskStore.getState().tasks.some((t) => t.id === 'tnew')).toBe(true);

    // 较旧的操作响应（cancelTask v3 / cleanupTask v4）同样不得回滚 version=5
    await useTaskStore.getState().cancelTask('tver');
    await useTaskStore.getState().cleanupTask('tver');
    const afterOps = useTaskStore.getState().tasks.find((t) => t.id === 'tver');
    expect(afterOps?.version).toBe(5);
    expect(afterOps?.status).toBe('done');
    expect(afterOps?.resultSummary).toBe('最新完成状态 v5');

    // 更高版本 version=6 才允许覆盖
    dispatchServerEvent({
      type: 'task:update',
      data: makeTask('tver', 'accepted', { version: 6, resultSummary: '已合入 v6' }),
    });
    const afterV6 = useTaskStore.getState().tasks.find((t) => t.id === 'tver');
    expect(afterV6?.version).toBe(6);
    expect(afterV6?.status).toBe('accepted');
  });

  it('TopBar 正确展示 Codex 未安装、已安装（含版本和模型）及模型不可用（跳转 Agent 设置），TaskComposer 预填区域并派发任务', async () => {
    useRepoStore.setState({
      repo: {
        repoPath: '/tmp/demo',
        repoHash: 'aabbccddeeff',
        repoName: 'demo',
        baseBranch: 'main',
        currentBranch: 'main',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: [
          {
            ref: 'main',
            label: 'main',
            sha: '1111111',
            shortSha: '1111111',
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
          },
        ],
        instances: {},
      },
    });

    // 1. 全部 5 个 Agent CLI 未安装
    useTaskStore.setState({
      agentStatus: { codex: { installed: false, model: 'gpt-6.1-terra' } },
      tasks: [],
    });
    await act(async () => {
      root.render(<TopBar />);
    });
    expect(container.textContent).toContain('未检测到 Agent CLI');

    // 2. 已安装且正常（顶栏保持紧凑 Codex 胶囊，悬停 title 与点击弹层展示版本、模型与推理强度）
    await act(async () => {
      useTaskStore.setState({
        agentStatus: {
          codex: {
            installed: true,
            version: 'codex-cli 0.165.0',
            model: 'gpt-6.2-astra',
            reasoningEffort: 'high',
          },
        },
        tasks: [],
      });
    });
    const readyBtn = container.querySelector('[data-codex-state="ready"]') as HTMLButtonElement;
    expect(readyBtn).not.toBeNull();
    expect(readyBtn.textContent?.trim()).toBe('Codex');
    expect(readyBtn.getAttribute('title')).toContain('0.165.0');
    expect(readyBtn.getAttribute('title')).toContain('gpt-6.2-astra');
    await act(async () => {
      readyBtn.click();
    });
    expect(container.textContent).toContain('0.165.0');
    expect(container.textContent).toContain('gpt-6.2-astra');
    expect(container.textContent).toContain('high');

    // 3. 最近失败任务报错含 "not supported" → 提示模型不可用，点击跳转 Agent 设置页
    await act(async () => {
      useTaskStore.setState({
        tasks: [makeTask('tmodel', 'failed', { error: 'Model is not supported for this account' })],
      });
    });
    const modelErrBtn = container.querySelector('[data-codex-state="model-error"]') as HTMLButtonElement;
    expect(modelErrBtn).not.toBeNull();
    await act(async () => {
      modelErrBtn.click();
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('agent');

    // 4. TaskComposer 预填区域并派发
    const createSpy = vi.spyOn(api, 'createTask').mockResolvedValue(makeTask('tnew', 'draft', { version: 1 }));
    await act(async () => {
      useTaskStore.getState().openComposer({
        sourceRef: 'main',
        annotationCacheKey: '0123456789abcdef',
        route: '/dashboard',
        viewport: { width: 1280, height: 800 },
        regions: [
          {
            id: 1,
            box: { x: 10, y: 10, width: 80, height: 40 },
            normBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
            diffPixels: 100,
            diffRatio: 0.02,
            category: '样式调整',
            title: '顶部导航按钮',
            description: '按钮间距偏窄',
            relatedFiles: ['src/Nav.tsx'],
            domHints: ['button.nav'],
          },
        ],
      });
      root.render(<TaskComposer />);
    });
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea.value).toContain('顶部导航按钮');
    expect(textarea.value).toContain('按钮间距偏窄');

    const submitBtn = Array.from(container.querySelectorAll('button[type="submit"]'))[0] as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'visual-fix',
        sourceRef: 'main',
        mode: 'direct',
        annotationCacheKey: '0123456789abcdef',
      }),
    );
  });

  it('旧格式任务（verification 为 AnnotationResult）经 normalizeVerification 正常加载、列出和展示，accepting/rejecting 状态徽标与置灰正常', async () => {
    const legacyAnnotation: AnnotationResult = {
      cacheKey: 'abcdef0123456789',
      cached: false,
      aiPowered: true,
      baseRef: 'main',
      baseSha: '1111111',
      targetRef: 'bl/task-leg1-fix',
      targetSha: '2222222',
      route: '/',
      viewport: { width: 1280, height: 800 },
      imageSize: { width: 1280, height: 800 },
      baseImageUrl: '/base.png',
      targetImageUrl: '/target.png',
      diffImageUrl: '/diff.png',
      annotatedImageUrl: '/annotated.png',
      totalDiffRatio: 0.02,
      summary: '旧版批注摘要：修复卡片阴影层次',
      highlights: ['阴影优化'],
      regions: [],
      changedFiles: [],
      createdAt: '2026-11-20T00:00:00.000Z',
    };
    const legacyTask = makeTask('leg1', 'done', {
      verification: legacyAnnotation,
    });
    const acceptingTask = makeTask('acc1', 'accepting', { version: 2 });

    vi.spyOn(api, 'listTasks').mockResolvedValue([legacyTask, acceptingTask]);
    vi.spyOn(api, 'getTaskEvents').mockResolvedValue([]);

    await act(async () => {
      await useTaskStore.getState().loadTasks();
      useTaskStore.setState({ selectedTaskId: 'leg1', historyLoaded: { leg1: true, acc1: true } });
      root.render(<TaskPanel />);
    });

    // store 已通过 normalizeVerification 统一转为 TaskVerification
    const stored = useTaskStore.getState().tasks.find((t) => t.id === 'leg1');
    const norm = normalizeVerification(stored?.verification);
    expect(norm?.passed).toBeNull();
    expect(norm?.legacy).toBe(true);
    expect(norm?.annotation?.cacheKey).toBe('abcdef0123456789');

    // TaskPanel 正常渲染旧版批注记录（历史数据，无法判定）与 accepting 徽标
    expect(container.textContent).toContain('历史数据，无法判定');
    expect(container.textContent).toContain('旧版批注摘要：修复卡片阴影层次');
    expect(container.querySelector('[data-task-status="accepting"]')?.textContent?.trim()).toBe('采纳中');

    // 切换到 accepting 任务，取消按钮置灰并提示原因
    await act(async () => {
      useTaskStore.setState({ selectedTaskId: 'acc1' });
    });
    const cancelBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('取消任务'),
    ) as HTMLButtonElement;
    expect(cancelBtn.disabled).toBe(true);
    expect(container.textContent).toContain('任务正在采纳合入，无法取消');
  });

  it('REQ-006 TaskComposer 继承仓库默认会话、支持切换 new/fork/resume 与赛马 resume→fork 隔离提示，TaskPanel 展示绑定状态并复用剪贴板复制 codex resume', async () => {
    useRepoStore.setState({
      config: {
        sessionSources: createDefaultSessionSources(),
        sessionSourceStatuses: createDefaultSessionSourceStatuses(),
        activeRepoPath: '/tmp/demo',
        recentRepos: [],
        repoConfig: {
          codexProjectId: 'proj-1',
          codexSessionMode: 'fork',
          codexSessionId: 'sess-base-01',
          codexSessionTitle: '原始功能开发对话',
        },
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
      },
    });
    const createSpy = vi.spyOn(api, 'createTask').mockResolvedValue(
      makeTask('tlink', 'done', {
        sessionMode: 'resume',
        baseSessionId: 'sess-base-01',
        baseSessionTitle: '原始功能开发对话',
        usedSessionMode: 'resume',
        codexSessionId: 'sess-base-01',
        version: 2,
      }),
    );
    const createRaceSpy = vi.spyOn(api, 'createRace').mockResolvedValue({
      raceId: 'race-session',
      tasks: [
        makeTask('tr1', 'running', { raceId: 'race-session', raceIndex: 0, raceTotal: 2 }),
        makeTask('tr2', 'running', { raceId: 'race-session', raceIndex: 1, raceTotal: 2 }),
      ],
    });

    await act(async () => {
      useTaskStore.getState().openComposer({
        sourceRef: 'main',
        regions: [],
        defaultTitle: '延续修改样式',
        defaultInstruction: '将按钮圆角统一为 999px',
      });
      root.render(<TaskComposer />);
    });

    const findBtn = (text: string) =>
      Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(text),
      ) as HTMLButtonElement;

    // 1. 默认继承仓库分叉配置
    expect(findBtn('分叉继承').getAttribute('data-active')).toBe('true');

    // 2. 切为「直接续接」并切到「多方案赛马」：弹出赛马将自动改为分叉继承的提示，提交 createRace 以 fork 隔离
    await act(async () => {
      findBtn('直接续接').click();
      findBtn('多方案赛马').click();
    });
    expect(container.querySelector('[data-race-resume-notice="true"]')).not.toBeNull();
    expect(container.textContent).toContain('自动改为「分叉继承」');

    await act(async () => {
      (container.querySelector('button[type="submit"]') as HTMLButtonElement).click();
    });
    expect(createRaceSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionMode: 'fork',
        baseSessionId: 'sess-base-01',
        baseSessionTitle: '原始功能开发对话',
      }),
    );

    // 3. 重新打开派发弹窗：单方案下切为「直接续接」提交
    await act(async () => {
      useTaskStore.getState().openComposer({
        sourceRef: 'main',
        regions: [],
        defaultTitle: '单方案续接',
        defaultInstruction: '调整标题字重',
      });
    });
    await act(async () => {
      findBtn('直接续接').click();
    });
    await act(async () => {
      (container.querySelector('button[type="submit"]') as HTMLButtonElement).click();
    });
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionMode: 'resume',
        baseSessionId: 'sess-base-01',
        baseSessionTitle: '原始功能开发对话',
      }),
    );

    // 4. TaskPanel 展示分叉继承状态条，复制 codex resume 成功与失败均正确反馈
    const writeTextMock = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const forkedTask = makeTask('tfork', 'done', {
      sessionMode: 'fork',
      baseSessionId: 'sess-base-01',
      baseSessionTitle: '原始功能开发对话',
      usedSessionMode: 'fork',
      codexSessionId: 'sess-child-99',
      version: 3,
    });
    await act(async () => {
      useTaskStore.setState({
        tasks: [forkedTask],
        selectedTaskId: 'tfork',
        historyLoaded: { tfork: true },
      });
      root.render(<TaskPanel />);
    });

    expect(container.textContent).toContain('分叉继承');
    expect(container.textContent).toContain('原始功能开发对话');

    const copyBtn = findBtn('复制 codex resume');
    await act(async () => {
      copyBtn.click();
    });
    expect(writeTextMock).toHaveBeenCalledWith('codex resume sess-child-99');
    expect(container.textContent).toContain('已复制');

    // 第二次触发剪贴板拒绝（且 jsdom 无 execCommand 降级）→ 反馈「复制失败」
    await act(async () => {
      copyBtn.click();
    });
    expect(container.textContent).toContain('复制失败');
  });

  it('UX Top 2 & BL-P2-06 & BL-P2-10: TaskComposer 首屏指令直达与高级折叠、Esc 仅关验收弹窗、过滤零差异路由与隐藏空续接冒号', async () => {
    const createSpy = vi.spyOn(api, 'createTask').mockResolvedValue(makeTask('tquick', 'draft'));
    useRepoStore.setState({
      config: {
        sessionSources: createDefaultSessionSources(),
        sessionSourceStatuses: createDefaultSessionSourceStatuses(),
        activeRepoPath: '/tmp/demo',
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
      },
    });

    // 1. TaskComposer 默认指令框在高级选项之前、折叠高级选项摘要、无内部 RPC 术语，支持 Ctrl+Enter 直接提交
    await act(async () => {
      useTaskStore.getState().openComposer({
        sourceRef: 'main',
        regions: [],
        defaultInstruction: '收紧导航内边距',
      });
      root.render(<TaskComposer />);
    });

    const advDetails = container.querySelector('[data-testid="task-composer-advanced"]') as HTMLDetailsElement;
    expect(advDetails).not.toBeNull();
    expect(advDetails.open).toBe(false);
    expect(advDetails.textContent).toContain('单方案 · 直接执行 · 独立新会话');
    expect(container.textContent).not.toContain('codex app-server thread/start');
    expect(container.textContent).toContain('每次新建干净会话，不继承外部历史对话上下文');

    const textarea = container.querySelector('#bl-task-instruction') as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    expect(textarea.compareDocumentPosition(advDetails) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 点击摘要条可展开高级执行选项
    const summary = advDetails.querySelector('summary') as HTMLElement;
    await act(async () => {
      summary.click();
    });
    expect(advDetails.open).toBe(true);

    // 快捷键 Ctrl+Enter 直接提交
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    });
    expect(createSpy).toHaveBeenCalledTimes(1);

    // 2. BL-P2-06: 打开 VerificationModal 时按 Esc 只关验收弹窗，不连带关掉 TaskPanel
    const verifiedTask = makeTask('tveresc', 'done', {
      sessionMode: 'resume',
      usedSessionMode: 'resume',
      baseSessionTitle: '',
      baseSessionId: '',
      codexSessionId: '',
      verification: {
        passed: false,
        insideChanged: 120,
        outsideChanged: 300,
        outsideRatio: 0.01,
        hitRegions: [],
        sideEffects: [],
        otherRouteEffects: [
          { route: '/unchanged', label: '无差异页', totalDiffRatio: 0, regionsCount: 0 },
          { route: '/tiny-noise', label: '极微噪点', totalDiffRatio: 0.00001, regionsCount: 0 },
          { route: '/pricing', label: '定价页', totalDiffRatio: 0.032, regionsCount: 1 },
        ],
        note: '部分受影响',
      },
    });
    useUiStore.setState({ taskPanelOpen: true });
    useTaskStore.setState({
      tasks: [verifiedTask],
      selectedTaskId: 'tveresc',
      verificationTaskId: 'tveresc',
      eventsByTaskId: { tveresc: [] },
      historyLoaded: { tveresc: true },
    });

    await act(async () => {
      root.render(
        <>
          <TaskPanel />
          <VerificationModal />
          <VerificationSummaryCard task={verifiedTask} onOpenFullView={vi.fn()} />
        </>,
      );
    });

    // BL-P2-10: 零差异路由不被标红；空续接标题不出现孤立冒号「直接续接：」
    expect(container.textContent).not.toContain('/unchanged');
    expect(container.textContent).not.toContain('/tiny-noise');
    expect(container.textContent).toContain('/pricing');
    const bindingEl = container.querySelector('[data-task-session-binding="true"]');
    expect(bindingEl?.textContent).toContain('直接续接');
    expect(bindingEl?.textContent).not.toContain('直接续接：');

    // 按 Escape：仅关闭 VerificationModal，TaskPanel 仍保持打开
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(useTaskStore.getState().verificationTaskId).toBeNull();
    expect(useUiStore.getState().taskPanelOpen).toBe(true);
  });

  it('Phase 1 渲染隔离: 后台非当前选中任务的 task:log 流不触发 TaskPanel 重渲染', async () => {
    const t1 = makeTask('t-active', 'running');
    const t2 = makeTask('t-bg', 'running');
    useUiStore.setState({ taskPanelOpen: true });
    useTaskStore.setState({
      tasks: [t1, t2],
      selectedTaskId: 't-active',
      eventsByTaskId: { 't-active': [], 't-bg': [] },
      historyLoaded: { 't-active': true, 't-bg': true },
    });

    const phases: string[] = [];
    await act(async () => {
      root.render(
        <Profiler
          id="task-panel"
          onRender={(_id, phase) => {
            phases.push(phase);
          }}
        >
          <TaskPanel />
        </Profiler>,
      );
    });
    const baseline = phases.length;
    expect(baseline).toBe(1);

    // 后台任务 t-bg 收到高频事件流：TaskPanel 仅订阅当前任务，绝不重渲染
    await act(async () => {
      useTaskStore.getState().appendTaskEventsBatch({
        't-bg': [
          { seq: 1, ts: '2026-12-01T00:00:01Z', kind: 'command', text: 'bg-1' },
          { seq: 2, ts: '2026-12-01T00:00:02Z', kind: 'command', text: 'bg-2' },
        ],
      });
    });
    expect(phases.length).toBe(baseline);

    // 当前选中任务 t-active 收到事件才正常更新渲染
    await act(async () => {
      useTaskStore.getState().appendTaskEvent('t-active', {
        seq: 1,
        ts: '2026-12-01T00:00:03Z',
        kind: 'message',
        text: 'active-msg',
      });
    });
    expect(phases.length).toBeGreaterThan(baseline);
    expect(container.textContent).toContain('active-msg');
  });

  it('REQ-052 TaskPanel 展示「Agent 任务」面板、单任务 Agent 徽标与模型，并按 5 大官方 CLI 生成对应终端续接命令', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const cases = [
      { id: 'ta-codex', agent: 'codex' as const, sessionId: 'sess-cx-1', expectedCmd: 'codex resume sess-cx-1', expectedLabel: 'Codex CLI', expectedPrefix: 'codex resume' },
      { id: 'ta-agy', agent: 'antigravity' as const, sessionId: 'conv-agy-2', expectedCmd: 'agy --conversation conv-agy-2', expectedLabel: 'Antigravity CLI', expectedPrefix: 'agy --conversation' },
      { id: 'ta-gemini', agent: 'gemini-cli' as const, sessionId: 'gem-3', expectedCmd: 'gemini --resume gem-3', expectedLabel: 'Gemini CLI', expectedPrefix: 'gemini --resume' },
      { id: 'ta-oc', agent: 'opencode' as const, sessionId: 'oc-4', expectedCmd: 'opencode -s oc-4', expectedLabel: 'OpenCode CLI', expectedPrefix: 'opencode -s' },
      { id: 'ta-claude', agent: 'claude-code' as const, sessionId: 'cc-5', expectedCmd: 'claude --resume cc-5', expectedLabel: 'Claude Code', expectedPrefix: 'claude --resume' },
    ];

    const tasks = cases.map((c) =>
      makeTask(c.id, 'done', {
        agent: c.agent,
        title: `任务 ${c.agent}`,
        agentSessionId: c.sessionId,
        modelOverride: `${c.agent}-model`,
      }),
    );

    useUiStore.setState({ taskPanelOpen: true });
    useTaskStore.setState({
      tasks,
      selectedTaskId: 'ta-codex',
      eventsByTaskId: Object.fromEntries(tasks.map((t) => [t.id, []])),
      historyLoaded: Object.fromEntries(tasks.map((t) => [t.id, true])),
    });

    await act(async () => {
      root.render(<TaskPanel />);
    });

    const drawer = container.querySelector('aside[aria-label="Agent 任务面板"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.textContent).toContain('Agent 任务');

    for (const c of cases) {
      await act(async () => {
        useTaskStore.setState({ selectedTaskId: c.id });
      });
      const detailBadge = container.querySelector('[data-testid="task-detail-agent-badge"]');
      expect(detailBadge?.getAttribute('data-task-agent')).toBe(c.agent);
      expect(detailBadge?.textContent).toContain(c.expectedLabel);
      expect(container.querySelector('[data-testid="task-detail-model-tag"]')?.textContent).toContain(
        `${c.agent}-model`,
      );

      const copyBtn = container.querySelector('[data-testid="task-copy-resume-btn"]') as HTMLButtonElement;
      expect(copyBtn).not.toBeNull();
      expect(copyBtn.textContent).toContain(c.expectedPrefix);
      await act(async () => {
        copyBtn.click();
        await Promise.resolve();
      });
      expect(writeTextMock).toHaveBeenLastCalledWith(c.expectedCmd);
    }

    // 模型报错跳转按钮已去 Codex 硬编码
    await act(async () => {
      useTaskStore.setState({
        tasks: [
          makeTask('ta-err', 'failed', {
            agent: 'opencode',
            error: 'Model is not supported for this account',
          }),
        ],
        selectedTaskId: 'ta-err',
        eventsByTaskId: { 'ta-err': [] },
        historyLoaded: { 'ta-err': true },
      });
    });
    const modelErrBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('前往设置调整 Agent 模型'),
    ) as HTMLButtonElement;
    expect(modelErrBtn).toBeDefined();
    await act(async () => {
      modelErrBtn.click();
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('agent');
  });
});
