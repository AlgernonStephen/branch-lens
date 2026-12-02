// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../../api';
import { useRepoStore, useTaskStore, useUiStore } from '../../stores';
import type {
  AgentTask,
  AnnotatedRegion,
  AnnotationResult,
  TaskPlan,
  TaskStatus,
  TaskVerification,
} from '../../types';
import { PlanCard } from './PlanCard';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import { TaskActionBar } from './TaskActionBar';
import { TaskPanel } from './TaskPanel';
import { VerificationSummaryCard, VerificationView } from './VerificationView';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeRegion(
  id: number,
  x: number,
  y: number,
  width: number,
  height: number,
  title: string,
): AnnotatedRegion {
  return {
    id,
    box: { x, y, width, height },
    normBox: { x: x / 1000, y: y / 600, width: width / 1000, height: height / 600 },
    diffPixels: 400,
    diffRatio: 0.04,
    category: '样式调整',
    title,
    description: `${title} 视觉变动说明`,
    relatedFiles: ['src/App.tsx'],
    domHints: ['button.primary'],
  };
}

function makeAnnotation(regions: AnnotatedRegion[]): AnnotationResult {
  return {
    cacheKey: '0123456789abcdef',
    cached: false,
    aiPowered: true,
    aiProvider: 'gemini',
    baseRef: 'feat/source',
    baseSha: '1111111',
    targetRef: 'bl/task-v1-fix',
    targetSha: '2222222',
    route: '/dashboard',
    viewport: { width: 1000, height: 600 },
    imageSize: { width: 1000, height: 600 },
    baseImageUrl: 'data:image/png;base64,iVBORw0KGgo=',
    targetImageUrl: 'data:image/png;base64,iVBORw0KGgo=',
    diffImageUrl: 'data:image/png;base64,iVBORw0KGgo=',
    annotatedImageUrl: 'data:image/png;base64,iVBORw0KGgo=',
    totalDiffRatio: 0.018,
    summary: '检测到目标区命中与 1 处区域外副作用',
    highlights: ['主按钮间距已修正'],
    regions,
    changedFiles: [
      { path: 'src/Hero.tsx', status: 'M', additions: 8, deletions: 3, isFrontend: true },
    ],
    createdAt: '2026-11-27T03:00:00.000Z',
  };
}

function makeTask(status: TaskStatus, overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: 'm2task1',
    repoHash: 'aabbccddeeff',
    kind: 'visual-fix',
    title: '优化首屏按钮与卡片间距',
    instruction: '调整首屏主按钮间距并保持导航栏不变',
    sourceRef: 'feat/source',
    taskBranch: 'bl/task-m2task1-hero',
    worktreePath: null,
    context: {
      route: '/dashboard',
      viewport: { width: 1000, height: 600 },
      regions: [
        makeRegion(1, 80, 120, 260, 80, '主按钮组'),
        makeRegion(2, 400, 120, 240, 80, '副标题排版'),
      ],
    },
    mode: 'plan-first',
    agent: 'codex',
    status,
    processExitConfirmed: true,
    version: 3,
    createdAt: '2026-11-27T02:00:00.000Z',
    updatedAt: '2026-11-27T02:05:00.000Z',
    ...overrides,
  };
}

function setTextareaValue(el: HTMLTextAreaElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  descriptor?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('M2-F1 前端闭环：方案卡片 / 验收视图 / 结果操作栏', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({
      taskPanelOpen: true,
      theme: 'light',
      visualStyle: 'glass',
      mode: 'tree',
      toasts: [],
    });
    useRepoStore.setState({
      repo: null,
      config: {
        sessionSources: createDefaultSessionSources(),
        sessionSourceStatuses: createDefaultSessionSourceStatuses(),
        activeRepoPath: '/tmp/demo',
        recentRepos: [],
        repoConfig: {},
        ai: {
          provider: 'gemini',
          baseUrl: '',
          model: 'gemini-2.5-flash',
          hasApiKey: true,
          apiKeyMasked: 'AIza***',
          autoAnalyzeNewBranches: true,
          autoPreloadAi: true,
        },
        chromePath: null,
        agent: {
          codexModel: 'gpt-6.1-terra',
          maxConcurrentTasks: 2,
          timeoutMinutes: 20,
          maxFollowUps: 5,
          verify: { sideEffectRatio: 0.005 },
        },
      },
    });
    useTaskStore.getState().resetTaskState();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    delete (window as unknown as { __xss?: unknown }).__xss;
  });

  it('方案卡片 Markdown XSS 消毒：<img onerror>、<script>、javascript: 链接绝不执行或渲染为危险节点，并结构化展示疑问/步骤/文件/风险', async () => {
    const planStructured: TaskPlan = {
      summary: '收紧主按钮间距并补充响应式断点',
      steps: [
        { regionId: 1, action: '调整主按钮 padding', detail: '将水平内边距从 24px 改为 16px' },
      ],
      files: [{ path: 'src/Hero.tsx', change: 'modify' }],
      risks: ['可能影响窄屏下按钮换行'],
      questions: ['主按钮圆角是否保持 12px 不变？'],
      confidence: 'high',
    };
    const maliciousMarkdown = [
      '## 方案说明',
      '<img src="x" onerror="window.__xss=1" />',
      '<script>window.__xss=2</script>',
      '[点击触发脚本](javascript:window.__xss=3)',
      '![恶意图片](javascript:window.__xss=4)',
      '[安全参考文档](https://example.com/design-spec)',
    ].join('\n\n');

    const task = makeTask('awaiting', {
      plan: maliciousMarkdown,
      planStructured,
    });

    await act(async () => {
      // 在 act 内预热并渲染 React.lazy 懒加载模块，消除未包裹 act 的挂起告警
      await import('./SafeMarkdownBody');
      root.render(
        <PlanCard
          task={task}
          onApprove={vi.fn(async () => {})}
          onRejectPlan={vi.fn(async () => {})}
        />,
      );
    });
    // Phase 2 惰性挂载：折叠态 <details> 未展开时不挂载 SafeMarkdown（避免提前触发 120KB Markdown chunk）
    expect(container.querySelector('[data-markdown-ready="true"]')).toBeNull();
    const summaryEl = container.querySelector('details > summary') as HTMLElement;
    expect(summaryEl).not.toBeNull();
    await act(async () => {
      summaryEl.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-markdown-ready="true"]')).not.toBeNull();

    // 1. 严格 XSS 防护断言：绝无 <img>、<script>、javascript: 链接，也绝不执行脚本
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    const links = Array.from(container.querySelectorAll('a'));
    for (const a of links) {
      expect((a.getAttribute('href') || '').toLowerCase()).not.toContain('javascript:');
    }
    expect((window as unknown as { __xss?: unknown }).__xss).toBeUndefined();

    // 合法 https 链接保留并附加安全 rel
    const safeLink = links.find((a) => a.getAttribute('href') === 'https://example.com/design-spec');
    expect(safeLink).toBeDefined();
    expect(safeLink?.getAttribute('rel')).toContain('noopener');

    // 2. 结构化内容与疑问醒目提示
    expect(container.textContent).toContain('Codex 有疑问，建议先回答再执行');
    expect(container.textContent).toContain('主按钮圆角是否保持 12px 不变？');
    expect(container.textContent).toContain('调整主按钮 padding');
    expect(container.textContent).toContain('src/Hero.tsx');
    expect(container.textContent).toContain('可能影响窄屏下按钮换行');

    // 3. 点击“填入反馈回答 →”将问题预填进打回重写输入框
    const prefillBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('填入反馈回答'),
    ) as HTMLButtonElement;
    expect(prefillBtn).toBeDefined();
    await act(async () => {
      prefillBtn.click();
    });
    const feedbackBox = container.querySelector(
      'textarea[aria-label="打回重写反馈"]',
    ) as HTMLTextAreaElement;
    expect(feedbackBox).not.toBeNull();
    expect(feedbackBox.value).toContain('主按钮圆角是否保持 12px 不变？');
  });

  it('方案卡片三按钮（确认执行 / 修改后执行 / 打回重写）仅在 awaiting 状态可点击，其他状态全部置灰', async () => {
    const onApprove = vi.fn(async () => {});
    const onRejectPlan = vi.fn(async () => {});

    const awaitingTask = makeTask('awaiting', {
      plan: '## 原始方案\n1. 修改按钮间距',
    });

    await act(async () => {
      root.render(
        <PlanCard task={awaitingTask} onApprove={onApprove} onRejectPlan={onRejectPlan} />,
      );
    });

    const getBtn = (label: string) =>
      Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(label),
      ) as HTMLButtonElement;

    expect(getBtn('确认执行').disabled).toBe(false);
    expect(getBtn('修改后执行').disabled).toBe(false);
    expect(getBtn('打回重写').disabled).toBe(false);

    // 确认执行
    await act(async () => {
      getBtn('确认执行').click();
    });
    expect(onApprove).toHaveBeenCalledWith('m2task1');

    // 修改后执行：编辑文本并提交 editedPlan
    await act(async () => {
      getBtn('修改后执行').click();
    });
    const editArea = container.querySelector(
      'textarea[aria-label="编辑修改方案"]',
    ) as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(editArea, '## 修改版方案\n仅改动 padding，不改圆角');
    });
    await act(async () => {
      getBtn('提交修改并执行').click();
    });
    expect(onApprove).toHaveBeenCalledWith('m2task1', '## 修改版方案\n仅改动 padding，不改圆角');

    // 打回重写：提交 feedback
    await act(async () => {
      getBtn('打回重写').click();
    });
    const rejectArea = container.querySelector(
      'textarea[aria-label="打回重写反馈"]',
    ) as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(rejectArea, '圆角保持 12px，另外保持移动端单列布局');
    });
    await act(async () => {
      getBtn('提交反馈并重新规划').click();
    });
    expect(onRejectPlan).toHaveBeenCalledWith('m2task1', '圆角保持 12px，另外保持移动端单列布局');

    // 非 awaiting 状态：三按钮全部置灰
    const lockedStatuses: TaskStatus[] = [
      'planning',
      'running',
      'committing',
      'verifying',
      'done',
      'accepting',
      'accepted',
      'rejecting',
      'rejected',
      'failed',
      'cancelled',
    ];
    for (const st of lockedStatuses) {
      await act(async () => {
        root.render(
          <PlanCard
            task={makeTask(st, { plan: '## 已锁定方案' })}
            onApprove={onApprove}
            onRejectPlan={onRejectPlan}
          />,
        );
      });
      expect(getBtn('确认执行').disabled, `${st} 下确认执行必须置灰`).toBe(true);
      expect(getBtn('修改后执行').disabled, `${st} 下修改后执行必须置灰`).toBe(true);
      expect(getBtn('打回重写').disabled, `${st} 下打回重写必须置灰`).toBe(true);
    }
  });

  it('验收视图：命中原批注绿色实线、未命中实线、副作用红色虚线、insideChanged/outsideChanged 与受影响其他路由，以及 skipped / legacy 展示', async () => {
    const primarySideEffect = makeRegion(10, 700, 360, 220, 140, '页脚版权区意外位移');
    const otherRouteSideEffect = makeRegion(11, 20, 20, 120, 60, '[/pricing] 价格卡片宽度变化');
    const verification: TaskVerification = {
      passed: false,
      hitRate: 0.32,
      insideChanged: 640,
      outsideChanged: 1200,
      outsideRatio: 0.012,
      hitRegions: [1],
      sideEffects: [primarySideEffect, otherRouteSideEffect],
      otherRouteEffects: [
        {
          route: '/pricing',
          label: '定价页',
          totalDiffRatio: 0.024,
          regionsCount: 1,
        },
      ],
      annotation: makeAnnotation([primarySideEffect]),
      note: '命中 1/2 个目标区域，存在区域外副作用与关联路由波及',
      verifiedAt: '2026-11-27T03:05:00.000Z',
    };

    const task = makeTask('done', { verification });

    await act(async () => {
      root.render(<VerificationView task={task} onClose={vi.fn()} />);
    });

    // 原批注区域 1 命中（绿色实线框），区域 2 未命中（实线框），副作用区域 10（红色虚线框）
    const hitBox = container.querySelector('[data-verify-box="hit"]') as HTMLElement;
    const missedBox = container.querySelector('[data-verify-box="missed"]') as HTMLElement;
    const sideEffectBoxes = container.querySelectorAll('[data-verify-box="side-effect"]');
    expect(hitBox).not.toBeNull();
    expect(hitBox.getAttribute('data-border-style')).toBe('solid');
    expect(hitBox.style.borderStyle).toBe('solid');
    expect(missedBox).not.toBeNull();
    expect(missedBox.getAttribute('data-border-style')).toBe('solid');
    // 主路由画布只绘制主路由副作用（不把 [/pricing] 叠到主路由画布上）
    expect(sideEffectBoxes.length).toBe(1);
    expect((sideEffectBoxes[0] as HTMLElement).style.borderStyle).toBe('dashed');

    // 像素统计与受影响其他路由
    expect(container.textContent).toContain('640 px');
    expect(container.textContent).toContain('1200 px');
    expect(container.textContent).toContain('/pricing');
    expect(container.textContent).toContain('定价页');

    // skipped 验收展示
    const skippedTask = makeTask('done', {
      context: {},
      verification: {
        skipped: true,
        reason: '任务未关联视觉批注区域（纯代码任务），已跳过自动视觉验收',
        passed: true,
        hitRegions: [],
        sideEffects: [],
        note: '任务未关联视觉批注区域（纯代码任务），已跳过自动视觉验收',
      },
    });
    await act(async () => {
      root.render(
        <>
          <VerificationSummaryCard task={skippedTask} onOpenFullView={vi.fn()} />
          <VerificationView task={skippedTask} onClose={vi.fn()} />
        </>,
      );
    });
    expect(container.textContent).toContain('视觉验收已跳过');
    expect(container.textContent).toContain('纯代码任务');

    // legacy 旧格式 AnnotationResult 经 normalizeVerification 后展示为“历史数据，无法判定”
    const legacyTask = makeTask('done', {
      verification: makeAnnotation([primarySideEffect]),
    });
    await act(async () => {
      root.render(
        <>
          <VerificationSummaryCard task={legacyTask} onOpenFullView={vi.fn()} />
          <VerificationView task={legacyTask} onClose={vi.fn()} />
        </>,
      );
    });
    expect(container.textContent).toContain('历史数据，无法判定');
  });

  it('结果操作栏：accepting/rejecting/running 置灰并提示原因；采纳 squash 弹窗；409 已检出建议命令可复制与 409 冲突文件列表；追问与重试清理', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    // 1. accepting / rejecting / running 状态下采纳、拒绝、追问按钮全部置灰并给出中文原因
    for (const busyStatus of ['accepting', 'rejecting', 'running'] as TaskStatus[]) {
      await act(async () => {
        root.render(
          <TaskActionBar
            task={makeTask(busyStatus)}
            maxFollowUps={5}
            onAccept={vi.fn()}
            onReject={vi.fn()}
            onFollowUp={vi.fn()}
          />,
        );
      });
      const buttons = Array.from(container.querySelectorAll('button'));
      const acceptBtn = buttons.find((b) => b.textContent?.includes('采纳')) as HTMLButtonElement;
      const rejectBtn = buttons.find((b) => b.textContent?.includes('拒绝')) as HTMLButtonElement;
      const followUpBtn = buttons.find((b) => b.textContent?.includes('发送追问')) as HTMLButtonElement;
      expect(acceptBtn.disabled, `${busyStatus} 采纳按钮应置灰`).toBe(true);
      expect(rejectBtn.disabled, `${busyStatus} 拒绝按钮应置灰`).toBe(true);
      expect(followUpBtn.disabled, `${busyStatus} 追问按钮应置灰`).toBe(true);
      expect(container.querySelector('[data-action-disabled-reason="true"]')?.textContent).toBeTruthy();
    }

    // 2. done 状态：测试 409（源分支当前已检出）与 409（合并冲突文件列表）
    const onAccept = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError('源分支「feat/source」是主仓库当前检出的分支，无法在后台直接移动指针。', 409, {
          sourceRef: 'feat/source',
          taskBranch: 'bl/task-m2task1-hero',
          suggestedCommand: 'git merge --squash bl/task-m2task1-hero && git commit -m "优化首屏按钮"',
        }),
      )
      .mockRejectedValueOnce(
        new ApiError('采纳失败：合并存在 2 个冲突文件', 409, {
          conflicts: ['src/Hero.tsx', 'src/styles/hero.css'],
          suggestedCommand: 'git checkout feat/source && git merge --squash bl/task-m2task1-hero',
        }),
      );
    const onReject = vi.fn(async () => makeTask('rejected'));
    const onFollowUp = vi.fn(async () => makeTask('running'));

    const doneTask = makeTask('done', {
      followUpCount: 2,
      verification: {
        passed: false,
        hitRate: 0.4,
        insideChanged: 200,
        outsideChanged: 500,
        outsideRatio: 0.008,
        hitRegions: [1],
        sideEffects: [],
        annotation: makeAnnotation([]),
        note: '存在轻微副作用',
      },
    });

    await act(async () => {
      root.render(
        <TaskActionBar
          task={doneTask}
          maxFollowUps={5}
          onAccept={onAccept}
          onReject={onReject}
          onFollowUp={onFollowUp}
        />,
      );
    });

    expect(container.textContent).toContain('剩余追问次数：3/5');

    // 点击采纳 → 弹出确认弹窗包含“将以 squash 方式合并到 feat/source”
    const findBtn = (label: string) =>
      Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(label),
      ) as HTMLButtonElement;

    await act(async () => {
      findBtn('采纳修改').click();
    });
    expect(container.textContent).toContain('将以 squash 方式合并到 feat/source');

    // 第 1 次确认：触发 409 源分支已检出
    await act(async () => {
      findBtn('确认 squash 采纳').click();
    });
    const checkedOutBox = container.querySelector('[data-accept-conflict="checked-out"]');
    expect(checkedOutBox).not.toBeNull();
    expect(checkedOutBox?.textContent).toContain('git merge --squash bl/task-m2task1-hero');

    // 点击“复制命令”
    await act(async () => {
      findBtn('复制命令').click();
    });
    expect(writeText).toHaveBeenCalledWith(
      'git merge --squash bl/task-m2task1-hero && git commit -m "优化首屏按钮"',
    );

    // 第 2 次确认：触发 409 合并冲突
    await act(async () => {
      findBtn('采纳修改').click();
    });
    await act(async () => {
      findBtn('确认 squash 采纳').click();
    });
    const conflictBox = container.querySelector('[data-accept-conflict="merge-conflict"]');
    expect(conflictBox).not.toBeNull();
    expect(conflictBox?.textContent).toContain('src/Hero.tsx');
    expect(conflictBox?.textContent).toContain('src/styles/hero.css');

    // 追问：默认勾选“附上验收截图”，提交追问
    const followUpInput = container.querySelector(
      'textarea[aria-label="追问内容"]',
    ) as HTMLTextAreaElement;
    const attachCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(attachCheckbox.checked).toBe(true);
    await act(async () => {
      setTextareaValue(followUpInput, '请修复页脚偏移');
    });
    await act(async () => {
      findBtn('发送追问').click();
    });
    expect(onFollowUp).toHaveBeenCalledWith('m2task1', '请修复页脚偏移', true);

    // 3. accepted 且带有 cleanupError：在 TaskPanel 中显示“重试清理”按钮并调用 cleanupTask
    const cleanupSpy = vi.spyOn(api, 'cleanupTask').mockResolvedValue(
      makeTask('accepted', { cleanupError: null, worktreePath: null, version: 5 }),
    );
    const acceptedResidual = makeTask('accepted', {
      worktreePath: '/tmp/wt/m2task1',
      cleanupError: '清理任务分支「bl/task-m2task1-hero」失败：EIO',
      version: 4,
    });
    useTaskStore.setState({
      tasks: [acceptedResidual],
      selectedTaskId: acceptedResidual.id,
      eventsByTaskId: { [acceptedResidual.id]: [] },
      historyLoaded: { [acceptedResidual.id]: true },
    });

    await act(async () => {
      root.render(<TaskPanel />);
    });

    const retryCleanupBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重试清理'),
    ) as HTMLButtonElement;
    expect(retryCleanupBtn).toBeDefined();
    await act(async () => {
      retryCleanupBtn.click();
    });
    expect(cleanupSpy).toHaveBeenCalledWith('m2task1', { force: false });

    // 4. 拒绝任务返回带有 cleanupError 时，Toast 提示“已拒绝，但清理残留失败：<原因>”并引导“重试清理”
    const rejectWithErrTask = makeTask('done', { id: 'm2rejerr', version: 2 });
    vi.spyOn(api, 'rejectTask').mockResolvedValue(
      makeTask('rejected', {
        id: 'm2rejerr',
        version: 3,
        cleanupError: '目录被占用',
      }),
    );
    await act(async () => {
      useUiStore.setState({ toasts: [] });
      useTaskStore.setState({
        tasks: [rejectWithErrTask],
        selectedTaskId: 'm2rejerr',
        eventsByTaskId: { m2rejerr: [] },
        historyLoaded: { m2rejerr: true },
      });
    });
    const rejTrigger = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('拒绝任务'),
    ) as HTMLButtonElement;
    await act(async () => {
      rejTrigger.click();
    });
    const rejConfirm = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确认拒绝并删除'),
    ) as HTMLButtonElement;
    await act(async () => {
      rejConfirm.click();
    });
    const toasts = useUiStore.getState().toasts;
    const warnToast = toasts.find((t) => t.title.includes('已拒绝，但清理残留失败：目录被占用'));
    expect(warnToast).toBeDefined();
    expect(warnToast?.detail).toContain('重试清理');
  });
});
