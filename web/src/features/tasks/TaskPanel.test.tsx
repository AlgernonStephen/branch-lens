// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../../api';
import { dispatchServerEvent } from '../../hooks/useServerEvents';
import { MAX_TASK_EVENTS, useRepoStore, useTaskStore, useUiStore } from '../../stores';
import type { AgentTask, TaskStatus } from '../../types';
import { TopBar } from '../shell/TopBar';
import { TaskComposer } from './TaskComposer';
import { TaskPanel } from './TaskPanel';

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
    createdAt: '2026-11-27T01:00:00.000Z',
    updatedAt: '2026-11-27T01:00:00.000Z',
    ...overrides,
  };
}

describe('TaskPanel、TaskComposer 与 TopBar Codex 状态', () => {
  let container: HTMLDivElement;
  let root: Root;
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    vi.restoreAllMocks();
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
    useTaskStore.setState({
      tasks: [],
      selectedTaskId: null,
      eventsByTaskId: {},
      truncatedByTaskId: {},
      loadingTasks: false,
      loadingEvents: {},
      agentStatus: { codex: { installed: true, version: 'codex-cli 0.165.0', model: 'gpt-6.1-terra' } },
      composerDraft: null,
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
    const cancelSpy = vi.spyOn(api, 'cancelTask').mockResolvedValue(makeTask('tc1', 'cancelled'));
    const committingTask = makeTask('tc1', 'committing');
    useTaskStore.setState({
      tasks: [committingTask],
      selectedTaskId: 'tc1',
      eventsByTaskId: { tc1: [] },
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
    });

    await act(async () => {
      root.render(<TaskPanel />);
    });

    const xssImg = '<img src="x" onerror="window.__xss=1" />';
    const xssScript = '<script>window.__xss=2</script><b>加粗注入</b>';

    await act(async () => {
      dispatchServerEvent({
        type: 'task:log',
        data: { taskId: 'txss', event: { ts: '2026-11-27T01:01:00Z', kind: 'command', text: xssImg } },
      });
      dispatchServerEvent({
        type: 'task:log',
        data: { taskId: 'txss', event: { ts: '2026-11-27T01:01:01Z', kind: 'message', text: xssScript } },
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
            event: { ts: '2026-11-27T01:02:00Z', kind: 'status', text: `line-${i}` },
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
    });
    useTaskStore.setState({
      tasks: [residualTask],
      selectedTaskId: 'tclean',
      eventsByTaskId: { tclean: [] },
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
        processExitConfirmed: true,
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

  it('TopBar 正确展示 Codex 未安装、已安装及模型不可用（跳转 Agent 设置），TaskComposer 预填区域并派发任务', async () => {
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

    // 1. Codex 未安装
    useTaskStore.setState({
      agentStatus: { codex: { installed: false, model: 'gpt-6.1-terra' } },
      tasks: [],
    });
    await act(async () => {
      root.render(<TopBar />);
    });
    expect(container.textContent).toContain('Codex 未安装');

    // 2. 已安装且正常（同时显示版本与模型）
    useTaskStore.setState({
      agentStatus: { codex: { installed: true, version: 'codex-cli 0.165.0', model: 'gpt-6.1-terra' } },
      tasks: [],
    });
    await act(async () => {
      root.render(<TopBar />);
    });
    expect(container.textContent).toContain('Codex 0.165.0 · gpt-6.1-terra');

    // 3. 最近失败任务报错含 "not supported" → 提示模型不可用，点击跳转 Agent 设置页
    useTaskStore.setState({
      tasks: [makeTask('tmodel', 'failed', { error: 'Model is not supported for this account' })],
    });
    await act(async () => {
      root.render(<TopBar />);
    });
    const modelErrBtn = container.querySelector('[data-codex-state="model-error"]') as HTMLButtonElement;
    expect(modelErrBtn).not.toBeNull();
    await act(async () => {
      modelErrBtn.click();
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('agent');

    // 4. TaskComposer 预填区域并派发
    const createSpy = vi.spyOn(api, 'createTask').mockResolvedValue(makeTask('tnew', 'draft'));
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
    await act(async () => {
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
});
