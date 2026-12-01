// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { VIEWPORT_PRESETS, useTaskStore, useUiStore } from '../../stores';
import type {
  AgentTask,
  AnnotationResult,
  BranchNode,
  PrDraftResult,
} from '../../types';
import { AiAnnotator } from '../annotate/AiAnnotator';
import { CompareStage } from '../compare/CompareStage';
import { PrDraftModalHost } from './PrDraftModal';
import { TaskPanel } from './TaskPanel';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  descriptor?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function makeBranch(ref: string, isBase = false): BranchNode {
  return {
    ref,
    label: ref,
    sha: `${ref}-sha`,
    shortSha: ref.slice(0, 7),
    subject: 'commit',
    author: 'dev',
    date: '2026-01-01T00:00:00Z',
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
    changedFilesCount: 2,
    changedFrontendFilesCount: 1,
    changedFiles: [],
    recentCommits: [],
  };
}

function makeAcceptedTask(): AgentTask {
  return {
    id: 'acc1',
    repoHash: 'aabbccddeeff',
    kind: 'visual-fix',
    title: '优化订单页头部按钮间距',
    instruction: '修复按钮换行问题',
    sourceRef: 'main',
    taskBranch: 'bl/task-acc1-header',
    worktreePath: null,
    context: { route: '/orders', viewport: { width: 1280, height: 800 } },
    mode: 'direct',
    agent: 'codex',
    status: 'accepted',
    processExitConfirmed: true,
    version: 5,
    resultSummary: '已调整顶部操作区间距并合入主分支',
    createdAt: '2026-11-27T08:00:00Z',
    updatedAt: '2026-11-27T08:10:00Z',
  };
}

function makeDraftResult(overrides: Partial<PrDraftResult> = {}): PrDraftResult {
  return {
    title: '优化订单页头部按钮间距',
    markdown: [
      '# 优化订单页头部按钮间距',
      '',
      '## 变更摘要',
      '',
      '- 源分支：main',
      '- 目标分支：bl/task-acc1-header',
      '',
      '已调整顶部操作区间距。',
    ].join('\n'),
    baseRef: 'main',
    targetRef: 'bl/task-acc1-header',
    taskId: 'acc1',
    changedFiles: [
      { path: 'web/src/Header.tsx', status: 'M', additions: 12, deletions: 4, isFrontend: true, category: 'frontend' },
      { path: 'server/orders.ts', status: 'M', additions: 6, deletions: 2, isFrontend: false, category: 'backend' },
    ],
    assets: [
      {
        label: '标注重框对比',
        kind: 'annotated',
        url: '/api/assets/abc123/0123456789abcdef/annotated.png',
        filePath: '/Users/test/.branch-lens/cache/abc123/0123456789abcdef/annotated.png',
      },
      {
        label: '改后新版',
        kind: 'target',
        url: 'data:image/png;base64,iVBORw0KGgo=',
      },
      {
        label: '恶意截图',
        kind: 'diff',
        url: 'javascript:alert(1)',
      },
    ],
    verificationSummary: '视觉验收通过\n像素变化率 1.25%',
    createdAt: '2026-11-27T09:30:00Z',
    ...overrides,
  };
}

function makeAnnotationResult(): AnnotationResult {
  return {
    cacheKey: '0123456789abcdef',
    cached: false,
    aiPowered: true,
    baseRef: 'main',
    baseSha: '1111111',
    targetRef: 'feat/pr-demo',
    targetSha: '2222222',
    route: '/orders',
    viewport: { width: 1280, height: 800 },
    imageSize: { width: 1280, height: 800 },
    baseImageUrl: '/api/assets/h/0123456789abcdef/base.png',
    targetImageUrl: '/api/assets/h/0123456789abcdef/target.png',
    diffImageUrl: '/api/assets/h/0123456789abcdef/diff.png',
    annotatedImageUrl: '/api/assets/h/0123456789abcdef/annotated.png',
    totalDiffRatio: 0.015,
    summary: '按钮间距对齐',
    highlights: ['按钮间距对齐'],
    regions: [],
    changedFiles: [],
    createdAt: '2026-11-27T09:00:00Z',
  };
}

describe('M4-3 PR 产物预览/编辑/导出弹窗与双入口', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useTaskStore.getState().resetTaskState();
    useUiStore.setState({
      taskPanelOpen: true,
      toasts: [],
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    delete (window as unknown as { __prXss?: unknown }).__prXss;
  });

  it('TaskPanel 已采纳任务触发「生成 PR 产物」、校验安全预览防 XSS，并完成复制/保存本地/下载 .md', async () => {
    const task = makeAcceptedTask();
    const initialDraft = makeDraftResult();
    const savedDraft = makeDraftResult({
      savedPath: '/Users/test/.branch-lens/projects/aabb/pr-drafts/acc1-demo.md',
    });

    const draftSpy = vi
      .spyOn(api, 'generatePrDraft')
      .mockResolvedValueOnce(initialDraft)
      .mockResolvedValueOnce(savedDraft);

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    useTaskStore.setState({
      tasks: [task],
      selectedTaskId: task.id,
      eventsByTaskId: { [task.id]: [] },
      historyLoaded: { [task.id]: true },
    });

    await act(async () => {
      root.render(
        <>
          <TaskPanel />
          <PrDraftModalHost />
        </>,
      );
    });

    // 1. accepted 任务（即使分支已清理）展示并可点击「生成 PR 产物」
    const triggerBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('生成 PR 产物'),
    ) as HTMLButtonElement;
    expect(triggerBtn).toBeDefined();
    expect(triggerBtn.disabled).toBe(false);

    await act(async () => {
      triggerBtn.click();
      await Promise.resolve();
    });

    expect(draftSpy).toHaveBeenNthCalledWith(1, {
      taskId: 'acc1',
      includeDiffExplain: true,
      saveArtifact: false,
    });

    // 2. 验证标题、Markdown、改动文件计数、verificationSummary 与截图资产（含不安全 URL 拦截）
    const titleInput = container.querySelector('input[aria-label="PR 标题"]') as HTMLInputElement;
    const mdTextarea = container.querySelector(
      'textarea[aria-label="PR Markdown 内容"]',
    ) as HTMLTextAreaElement;
    expect(titleInput.value).toBe('优化订单页头部按钮间距');
    expect(mdTextarea.value).toContain('## 变更摘要');
    expect(container.textContent).toContain('2 个文件');
    expect(container.textContent).toContain('视觉验收通过');
    expect(container.textContent).toContain('像素变化率 1.25%');

    const annotatedAsset = container.querySelector('[data-pr-asset-kind="annotated"]')!;
    expect(annotatedAsset.querySelector('img')?.getAttribute('src')).toBe(
      '/api/assets/abc123/0123456789abcdef/annotated.png',
    );
    expect(annotatedAsset.textContent).toContain(
      '/Users/test/.branch-lens/cache/abc123/0123456789abcdef/annotated.png',
    );

    const targetAsset = container.querySelector('[data-pr-asset-kind="target"]')!;
    expect(targetAsset.querySelector('img')?.getAttribute('src')).toBe(
      'data:image/png;base64,iVBORw0KGgo=',
    );

    const evilAsset = container.querySelector('[data-pr-asset-kind="diff"]')!;
    expect(evilAsset.querySelector('img')).toBeNull();
    expect(evilAsset.querySelector('a')).toBeNull();
    expect(evilAsset.textContent).toContain('不可信截图地址已拦截');

    // 3. 修改标题并注入恶意 Markdown 载荷，切到「安全预览」验证 SafeMarkdown 消毒防 XSS
    const maliciousMd = [
      '# 优化订单页头部按钮间距',
      '',
      '<script>window.__prXss=1</script>',
      '[危险跳转](javascript:alert(1))',
      '<img src="x" onerror="window.__prXss=2" />',
      '',
      '安全正文内容',
    ].join('\n');

    await act(async () => {
      setInputValue(mdTextarea, maliciousMd);
      setInputValue(titleInput, '重构后的 PR 标题');
    });
    expect(mdTextarea.value.startsWith('# 重构后的 PR 标题')).toBe(true);

    const previewTab = Array.from(container.querySelectorAll('[role="tab"]')).find(
      (b) => b.textContent?.includes('安全预览'),
    ) as HTMLButtonElement;
    await act(async () => {
      await import('./SafeMarkdownBody');
      previewTab.click();
      await Promise.resolve();
    });

    const previewPane = container.querySelector('[data-pr-markdown-preview="true"]')!;
    expect(previewPane.querySelector('[data-markdown-ready="true"]')).not.toBeNull();
    expect(previewPane.querySelector('script')).toBeNull();
    expect(previewPane.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(previewPane.querySelector('img[onerror]')).toBeNull();
    expect((window as unknown as { __prXss?: unknown }).__prXss).toBeUndefined();
    expect(previewPane.textContent).toContain('重构后的 PR 标题');
    expect(previewPane.textContent).toContain('安全正文内容');

    // 4. 复制 Markdown
    const copyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('复制 Markdown'),
    ) as HTMLButtonElement;
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledTimes(1);
    expect(writeTextMock.mock.calls[0][0]).toContain('# 重构后的 PR 标题');
    expect(useUiStore.getState().toasts.some((t) => t.title.includes('已复制 PR Markdown'))).toBe(true);

    // 5. 保存为本地 .md（二次调用 saveArtifact: true 并展示 savedPath）
    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保存为本地 .md'),
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
      await Promise.resolve();
    });
    expect(draftSpy).toHaveBeenNthCalledWith(2, {
      taskId: 'acc1',
      includeDiffExplain: true,
      saveArtifact: true,
    });
    expect(container.textContent).toContain(
      '已保存至：/Users/test/.branch-lens/projects/aabb/pr-drafts/acc1-demo.md',
    );

    // 6. 下载 .md（拦截 createObjectURL / <a download>）
    const createObjUrlSpy = vi.fn().mockReturnValue('blob:pr-draft-test');
    const revokeObjUrlSpy = vi.fn();
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = createObjUrlSpy;
    URL.revokeObjectURL = revokeObjUrlSpy;

    let clickedDownload = '';
    let clickedHref = '';
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        clickedDownload = this.download;
        clickedHref = this.href;
      });

    try {
      const downloadBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('下载 .md'),
      ) as HTMLButtonElement;
      await act(async () => {
        downloadBtn.click();
      });
      expect(createObjUrlSpy).toHaveBeenCalledTimes(1);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      expect(clickedDownload).toBe('pr-draft-acc1.md');
      expect(clickedHref).toContain('blob:pr-draft-test');
      expect(revokeObjUrlSpy).toHaveBeenCalledWith('blob:pr-draft-test');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('对比舞台与红框批注入口通过「导出 ▾ → 生成 PR 描述」携带 baseRef / targetRef / annotationCacheKey 打开弹窗', async () => {
    const draftSpy = vi.spyOn(api, 'generatePrDraft').mockResolvedValue(
      makeDraftResult({
        taskId: undefined,
        baseRef: 'main',
        targetRef: 'feat/pr-demo',
      }),
    );

    const branches = [makeBranch('main', true), makeBranch('feat/pr-demo')];

    // 1. CompareStage（在 code 模式下同样可见并可通过「导出 ▾」打开 PR 描述）
    await act(async () => {
      root.render(
        <>
          <CompareStage
            branches={branches}
            instances={{}}
            baseRef="main"
            targetRef="feat/pr-demo"
            compareSurface="code"
            onCompareSurfaceChange={vi.fn()}
            route="/orders"
            onRouteChange={vi.fn()}
            compareTargets={[]}
            hasSavedSession={false}
            onSessionSaved={vi.fn()}
            onClearSession={vi.fn()}
            viewport={VIEWPORT_PRESETS[0]}
            onViewportChange={vi.fn()}
            onBaseChange={vi.fn()}
            onTargetChange={vi.fn()}
            onSwap={vi.fn()}
            onRetryStart={vi.fn()}
            onGoAnnotate={vi.fn()}
            onOpenPrDraft={() =>
              useTaskStore.getState().openPrDraft({
                baseRef: 'main',
                targetRef: 'feat/pr-demo',
              })
            }
            onBackToTree={vi.fn()}
            onOpenLogs={vi.fn()}
          />
          <PrDraftModalHost />
        </>,
      );
    });

    const compareExportBtn = container.querySelector(
      '[data-testid="export-menu-trigger"]',
    ) as HTMLButtonElement;
    expect(compareExportBtn).not.toBeNull();
    expect(compareExportBtn.disabled).toBe(false);

    await act(async () => {
      compareExportBtn.click();
    });

    const comparePrMenuItem = document.body.querySelector(
      '[data-testid="export-menu-pr-draft"]',
    ) as HTMLButtonElement;
    expect(comparePrMenuItem).not.toBeNull();
    expect(comparePrMenuItem.textContent).toContain('生成 PR 描述');

    await act(async () => {
      comparePrMenuItem.click();
      await Promise.resolve();
    });

    expect(draftSpy).toHaveBeenNthCalledWith(1, {
      baseRef: 'main',
      targetRef: 'feat/pr-demo',
      includeDiffExplain: true,
      saveArtifact: false,
    });

    // 关闭弹窗，再测 AiAnnotator 入口携带 annotationCacheKey
    await act(async () => {
      useTaskStore.getState().closePrDraft();
    });

    const ann = makeAnnotationResult();
    await act(async () => {
      root.render(
        <>
          <AiAnnotator
            branches={branches}
            baseRef="main"
            targetRef="feat/pr-demo"
            route="/orders"
            onRouteChange={vi.fn()}
            compareTargets={[]}
            result={ann}
            loading={false}
            progressText=""
            error={null}
            onBaseChange={vi.fn()}
            onTargetChange={vi.fn()}
            onRunAnnotate={vi.fn()}
            onOpenSettings={vi.fn()}
            onOpenFileDiff={vi.fn()}
            onBackToLiveCompare={vi.fn()}
            onBackToTree={vi.fn()}
            onOpenPrDraft={(req) => useTaskStore.getState().openPrDraft(req)}
          />
          <PrDraftModalHost />
        </>,
      );
    });

    const annExportBtn = container.querySelector(
      '[data-testid="export-menu-trigger"]',
    ) as HTMLButtonElement;
    expect(annExportBtn).not.toBeNull();

    await act(async () => {
      annExportBtn.click();
    });

    const annPrMenuItem = document.body.querySelector(
      '[data-testid="export-menu-pr-draft"]',
    ) as HTMLButtonElement;
    expect(annPrMenuItem).not.toBeNull();

    await act(async () => {
      annPrMenuItem.click();
      await Promise.resolve();
    });

    expect(draftSpy).toHaveBeenNthCalledWith(2, {
      baseRef: 'main',
      targetRef: 'feat/pr-demo',
      annotationCacheKey: '0123456789abcdef',
      includeDiffExplain: true,
      saveArtifact: false,
    });
  });

  it('REQ-042 非阻塞 PR 草稿：aiPending=true 时立即可见基础草稿与操作按钮，后台流式补齐 AI 摘要后自动刷新', async () => {
    const baseDraft = makeDraftResult({
      taskId: undefined,
      baseRef: 'main',
      targetRef: 'feat/stream-pr',
      title: 'feat/stream-pr → main',
      markdown: '# feat/stream-pr → main\n\n## 变更摘要\n\n共改动 2 个文件。',
      aiExplainStatus: 'pending',
      aiPending: true,
    });
    const enrichedDraft = makeDraftResult({
      taskId: undefined,
      baseRef: 'main',
      targetRef: 'feat/stream-pr',
      title: '支持实时流式 AI 讲解与后台预热',
      markdown:
        '# 支持实时流式 AI 讲解与后台预热\n\n## 变更摘要\n\n接入 SSE 流式消费并在后台低优先级预热讲解缓存。',
      aiExplainStatus: 'ready',
      aiPending: false,
    });

    const draftSpy = vi
      .spyOn(api, 'generatePrDraft')
      .mockResolvedValueOnce(baseDraft)
      .mockResolvedValueOnce(enrichedDraft);

    let streamHandlers: Parameters<typeof api.streamBranchDiffExplain>[1] | undefined;
    let resolveStream!: (res: import('../../types').DiffExplanationResult) => void;
    const streamSpy = vi
      .spyOn(api, 'streamBranchDiffExplain')
      .mockImplementation((_payload, handlers) => {
        streamHandlers = handlers;
        return new Promise((resolve) => {
          resolveStream = resolve;
        });
      });

    useTaskStore.getState().openPrDraft({ baseRef: 'main', targetRef: 'feat/stream-pr' });

    await act(async () => {
      root.render(<PrDraftModalHost />);
      await Promise.resolve();
    });

    // 1. 立即展示基础 PR 草稿与可用复制按钮，同时顶部显示非阻塞补齐提示条
    const titleInput = container.querySelector('input[aria-label="PR 标题"]') as HTMLInputElement;
    const mdTextarea = container.querySelector(
      'textarea[aria-label="PR Markdown 内容"]',
    ) as HTMLTextAreaElement;
    const copyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('复制 Markdown'),
    ) as HTMLButtonElement;
    expect(titleInput.value).toBe('feat/stream-pr → main');
    expect(mdTextarea.value).toContain('共改动 2 个文件');
    expect(copyBtn.disabled).toBe(false);
    expect(streamSpy).toHaveBeenCalledTimes(1);

    const banner = container.querySelector('[data-testid="pr-draft-ai-pending-banner"]');
    expect(banner?.getAttribute('data-ai-state')).toBe('enriching');
    expect(banner?.textContent).toContain('基础 PR 描述已就绪');

    // 2. 流式接收 delta 预览片段
    await act(async () => {
      streamHandlers?.onDelta?.('{"overview":"接入 SSE 流式消费与后台预热"}');
    });
    expect(container.querySelector('[data-testid="pr-draft-ai-stream-preview"]')?.textContent).toContain(
      '接入 SSE 流式消费与后台预热',
    );

    // 3. 流完成 -> 自动刷新并替换为完整 AI 摘要草稿
    await act(async () => {
      resolveStream({
        cacheKey: 'k-stream',
        cached: false,
        aiPowered: true,
        baseRef: 'main',
        baseSha: 'a1',
        targetRef: 'feat/stream-pr',
        targetSha: 'b2',
        overview: '接入 SSE 流式消费并在后台低优先级预热讲解缓存。',
        contractChanges: [],
        risks: [],
        files: [],
        createdAt: '2026-12-01T00:00:00Z',
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(draftSpy).toHaveBeenCalledTimes(2);
    expect(titleInput.value).toBe('支持实时流式 AI 讲解与后台预热');
    expect(mdTextarea.value).toContain('接入 SSE 流式消费并在后台低优先级预热讲解缓存');
    expect(
      container.querySelector('[data-testid="pr-draft-ai-pending-banner"]')?.getAttribute('data-ai-state'),
    ).toBe('completed');
  });
});
