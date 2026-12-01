// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import {
  VIEWPORT_PRESETS,
  useAnnotationStore,
  useTaskStore,
  useUiStore,
  type VisualDiffReportModalRequest,
} from '../../stores';
import type {
  AiPreloadStatusResponse,
  AnnotationResult,
  BranchNode,
  SpotlightBatchItemInput,
  VisualDiffReportResponse,
} from '../../types';
import { AiAnnotator } from '../annotate/AiAnnotator';
import { CompareStage } from '../compare/CompareStage';
import { ExportMenu } from './ExportMenu';
import {
  VisualDiffReportModal,
  VisualDiffReportModalHost,
  buildVisualDiffReportApiPayload,
  formatByteSize,
} from './VisualDiffReportModal';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeBranch(ref: string, isBase = false): BranchNode {
  return {
    ref,
    label: ref,
    sha: `${ref}-sha1234`,
    shortSha: '1234567',
    subject: `commit on ${ref}`,
    author: 'Tester',
    date: '2026-12-01T12:00:00Z',
    relativeDate: '刚刚',
    isWorkingTree: false,
    isCurrent: isBase,
    isBase,
    parentBranch: isBase ? null : 'main',
    mergeBaseSha: null,
    mergeBaseShortSha: null,
    ahead: isBase ? 0 : 2,
    behind: 0,
    aheadOfParent: isBase ? 0 : 2,
    lane: isBase ? 0 : 1,
    colorIndex: isBase ? 0 : 1,
    changedFilesCount: 4,
    changedFrontendFilesCount: 2,
    changedFiles: [],
    recentCommits: [],
  };
}

function makeSpots(count: number): SpotlightBatchItemInput[] {
  return Array.from({ length: count }, (_, idx) => ({
    spotId: idx + 1,
    kind: idx % 2 === 0 ? 'changed' : 'style',
    label: `差异点 #${idx + 1}`,
    elementA: { tag: 'button', text: `旧按钮 ${idx + 1}`, x: 12, y: 20 + idx * 30, w: 120, h: 36 },
    elementB: { tag: 'button', text: `新按钮 ${idx + 1}`, x: 12, y: 20 + idx * 30, w: 132, h: 36 },
  }));
}

function makePreloadStatus(
  overrides: Partial<AiPreloadStatusResponse> = {},
): AiPreloadStatusResponse {
  return {
    diffExplain: 'cached',
    spotlight: { total: 16, cached: 16, inFlight: false },
    aiConfigured: true,
    spotlightAiConfigured: true,
    autoPreloadAi: true,
    ...overrides,
  };
}

function makeReportResponse(
  overrides: Partial<VisualDiffReportResponse> = {},
): VisualDiffReportResponse {
  return {
    filename: 'branch-lens-diff-main-vs-feat-visual-20261201143000000Z.html',
    html: '<!doctype html><html><body><h1>BranchLens Report</h1></body></html>',
    byteLength: 438_272,
    generatedAt: '2026-12-01T14:30:00.000Z',
    meta: {
      repoName: 'demo-app',
      baseRef: 'main',
      targetRef: 'feat/visual-report',
      route: '/pricing',
      viewport: { width: 1280, height: 800 },
      spotCount: 16,
      aiExplainedSpotCount: 16,
      changedFilesCount: 5,
      hasScreenshots: true,
      hasPixelDiff: true,
      totalDiffRatio: 0.084,
    },
    ...overrides,
  };
}

function makeAnnotationResult(): AnnotationResult {
  return {
    cacheKey: '0123456789abcdef',
    cached: false,
    baseRef: 'main',
    baseSha: 'aaa1111',
    targetRef: 'feat/visual-report',
    targetSha: 'bbb2222',
    route: '/pricing',
    viewport: { width: 1280, height: 800 },
    imageSize: { width: 1280, height: 1800 },
    baseImageUrl: '/api/assets/0123456789abcdef/base.png',
    targetImageUrl: '/api/assets/0123456789abcdef/target.png',
    diffImageUrl: '/api/assets/0123456789abcdef/diff.png',
    annotatedImageUrl: '/api/assets/0123456789abcdef/annotated.png',
    totalDiffRatio: 0.06,
    aiPowered: true,
    summary: '价格页调整了套餐卡片与按钮层级。',
    highlights: ['主按钮配色升级', '月付文案更新'],
    regions: [
      {
        id: 1,
        box: { x: 10, y: 20, width: 200, height: 80 },
        normBox: { x: 0.01, y: 0.02, width: 0.2, height: 0.08 },
        diffPixels: 1200,
        diffRatio: 0.04,
        category: '样式调整',
        title: '主按钮配色升级',
        description: '按钮底色切换为品牌蓝色并增加圆角',
        relatedFiles: ['src/Pricing.tsx'],
        domHints: ['button.primary'],
      },
      {
        id: 2,
        box: { x: 240, y: 20, width: 260, height: 120 },
        normBox: { x: 0.2, y: 0.02, width: 0.2, height: 0.1 },
        diffPixels: 900,
        diffRatio: 0.02,
        category: '文案变更',
        title: '月付文案更新',
        description: '从免费试用改为立即体验',
        relatedFiles: ['src/Pricing.tsx'],
        domHints: ['h3.plan-title'],
      },
    ],
    changedFiles: [],
    createdAt: '2026-12-01T14:20:00Z',
  };
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

describe('REQ-043: ExportMenu & VisualDiffReportModal', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useTaskStore.getState().resetTaskState();
    useAnnotationStore.setState({ annotation: null });
    useUiStore.setState({ toasts: [] });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    useTaskStore.getState().resetTaskState();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('ExportMenu：展开 Portal 菜单、回调触发、Escape/外部点击/滚动关闭、键盘导航且 0 原生 <select>', async () => {
    const onVisual = vi.fn();
    const onPr = vi.fn();

    await act(async () => {
      root.render(
        <ExportMenu
          onExportVisualHtml={onVisual}
          onOpenPrDraft={onPr}
        />,
      );
    });

    expect(container.querySelector('select')).toBeNull();
    const trigger = container.querySelector('[data-testid="export-menu-trigger"]') as HTMLButtonElement;
    expect(trigger).not.toBeNull();
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.textContent).toContain('导出');

    // 模拟 800px DSH 窄屏右侧边缘触发器，校验右对齐且不溢出视口
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 700 });
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(makeRect(710, 48, 76, 28));

    await act(async () => {
      trigger.click();
    });

    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const menu = document.body.querySelector('[role="menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(document.body.querySelector('select')).toBeNull();

    const menuLeft = Number.parseFloat(menu.style.left);
    const menuWidth = Number.parseFloat(menu.style.width);
    expect(menuLeft).toBeGreaterThanOrEqual(10);
    expect(menuLeft + menuWidth).toBeLessThanOrEqual(800 - 10);

    // 菜单项 1：导出差异可视化 HTML
    const visualItem = document.body.querySelector(
      '[data-testid="export-menu-visual-html"]',
    ) as HTMLButtonElement;
    const prItem = document.body.querySelector(
      '[data-testid="export-menu-pr-draft"]',
    ) as HTMLButtonElement;
    expect(visualItem.getAttribute('role')).toBe('menuitem');
    expect(visualItem.textContent).toContain('导出差异可视化 HTML');
    expect(visualItem.textContent).toContain('离线报告');
    expect(prItem.getAttribute('role')).toBe('menuitem');
    expect(prItem.textContent).toContain('生成 PR 描述 (Markdown)');

    // 点击第 1 项触发回调并关闭
    await act(async () => {
      visualItem.click();
    });
    expect(onVisual).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();

    // 重新打开，用方向键 ArrowDown 切到第 2 项并按 Enter 触发
    await act(async () => {
      trigger.click();
    });
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onPr).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();

    // 重新打开，按 Escape 关闭
    await act(async () => {
      trigger.click();
    });
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();

    // 重新打开，点击外部关闭
    await act(async () => {
      trigger.click();
    });
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();

    // 重新打开，窗口缩放自动关闭
    await act(async () => {
      trigger.click();
    });
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();

    // disabled 时无法展开
    await act(async () => {
      root.render(
        <ExportMenu
          disabled
          onExportVisualHtml={onVisual}
          onOpenPrDraft={onPr}
        />,
      );
    });
    const disabledTrigger = container.querySelector('[data-testid="export-menu-trigger"]') as HTMLButtonElement;
    expect(disabledTrigger.disabled).toBe(true);
    await act(async () => {
      disabledTrigger.click();
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });

  it('VisualDiffReportModal：展示分支对/路由/视口与 4 种 AI 预热就绪状态（全部就绪、部分就绪含轮询、未配 AI、纯代码模式）', async () => {
    vi.useFakeTimers();

    // 1. 全部就绪（16/16）
    const statusSpy = vi
      .spyOn(api, 'getAiPreloadStatus')
      .mockResolvedValueOnce(makePreloadStatus());

    const reqAllReady: VisualDiffReportModalRequest = {
      baseRef: 'main',
      targetRef: 'feat/visual-report',
      route: '/pricing',
      viewport: { width: 1440, height: 900 },
      spots: makeSpots(16),
      source: 'compare',
    };

    await act(async () => {
      root.render(
        <VisualDiffReportModal open request={reqAllReady} onClose={vi.fn()} />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('select')).toBeNull();
    const ctxText = container.querySelector('[data-testid="visual-report-context"]')?.textContent ?? '';
    expect(ctxText).toContain('main');
    expect(ctxText).toContain('feat/visual-report');
    expect(ctxText).toContain('/pricing');
    expect(ctxText).toContain('1440 × 900');

    const readinessText = container.querySelector('[data-testid="visual-report-readiness"]')?.textContent ?? '';
    expect(readinessText).toContain('识别到 16 处视觉差异，其中 16 处 AI 解读已就绪');
    expect(container.textContent).toContain('全部 AI 解读已就绪，无需额外等待');

    // 2. 部分就绪（6/16 + inFlight: true）-> 2 秒后自动轮询更新为 16/16
    statusSpy
      .mockResolvedValueOnce(
        makePreloadStatus({
          diffExplain: 'in-flight',
          spotlight: { total: 16, cached: 6, inFlight: true },
        }),
      )
      .mockResolvedValueOnce(
        makePreloadStatus({
          diffExplain: 'cached',
          spotlight: { total: 16, cached: 16, inFlight: false },
        }),
      );

    await act(async () => {
      root.render(
        <VisualDiffReportModal
          open
          request={{ ...reqAllReady, route: '/checkout', viewport: undefined }}
          onClose={vi.fn()}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="visual-report-context"]')?.textContent).toContain(
      '1280 × 800（默认）',
    );
    expect(container.querySelector('[data-testid="visual-report-readiness"]')?.textContent).toContain(
      '6/16 处已就绪',
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2050);
    });
    expect(container.querySelector('[data-testid="visual-report-readiness"]')?.textContent).toContain(
      '其中 16 处 AI 解读已就绪',
    );

    // 3. 未配置 AI 模型
    statusSpy.mockResolvedValueOnce(
      makePreloadStatus({
        diffExplain: 'idle',
        spotlight: { total: 4, cached: 0, inFlight: false },
        aiConfigured: false,
        spotlightAiConfigured: false,
      }),
    );

    await act(async () => {
      root.render(
        <VisualDiffReportModal
          open
          request={{
            baseRef: 'main',
            targetRef: 'feat/no-ai',
            route: '/home',
            spots: makeSpots(4),
            source: 'compare',
          }}
          onClose={vi.fn()}
        />,
      );
      await Promise.resolve();
    });

    expect(container.textContent).toContain('未配置 AI 模型，将使用本地差异分析秒级导出');
    const disabledSwitch = container.querySelector(
      '[data-testid="visual-report-enrich-toggle"]',
    ) as HTMLButtonElement;
    expect(disabledSwitch.disabled).toBe(true);

    // 4. 纯代码模式
    statusSpy.mockResolvedValueOnce(
      makePreloadStatus({
        diffExplain: 'cached',
        spotlight: { total: 0, cached: 0, inFlight: false },
      }),
    );

    await act(async () => {
      root.render(
        <VisualDiffReportModal
          open
          request={{
            baseRef: 'main',
            targetRef: 'feat/backend-only',
            route: '/',
            isPureCode: true,
            source: 'compare',
          }}
          onClose={vi.fn()}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="visual-report-readiness"]')?.textContent).toContain(
      '当前分支偏代码改动，将自动折叠界面对比舞台并生成精简代码差异报告',
    );
  });

  it('VisualDiffReportModal：默认 enrichWithAi=false，开启后传 true 并清空旧缓存；支持下载、新标签页预览（延迟 revoke）、保存到本地与报错重试', async () => {
    vi.useFakeTimers();

    vi.spyOn(api, 'getAiPreloadStatus').mockResolvedValue(
      makePreloadStatus({
        diffExplain: 'idle',
        spotlight: { total: 3, cached: 1, inFlight: false },
      }),
    );

    const reportRes1 = makeReportResponse({
      meta: {
        ...makeReportResponse().meta,
        spotCount: 3,
        aiExplainedSpotCount: 1,
      },
    });
    const reportResSaved = makeReportResponse({
      savedPath: '/Users/demo/.branch-lens/projects/abc/visual-reports/report.html',
      meta: {
        ...makeReportResponse().meta,
        spotCount: 3,
        aiExplainedSpotCount: 1,
      },
    });
    const reportResEnriched = makeReportResponse({
      filename: 'branch-lens-diff-enriched.html',
      byteLength: 512_000,
      meta: {
        ...makeReportResponse().meta,
        spotCount: 3,
        aiExplainedSpotCount: 3,
      },
    });

    const exportSpy = vi
      .spyOn(api, 'exportVisualDiffHtml')
      .mockRejectedValueOnce(new Error('预览实例未就绪'))
      .mockResolvedValueOnce(reportRes1)
      .mockResolvedValueOnce(reportResSaved)
      .mockResolvedValueOnce(reportResEnriched);

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let blobSeq = 0;
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    URL.createObjectURL = vi.fn(() => {
      const u = `blob:visual-report-${++blobSeq}`;
      createdUrls.push(u);
      return u;
    });
    URL.revokeObjectURL = vi.fn((u: string) => {
      revokedUrls.push(u);
    });

    let clickedDownload = '';
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        clickedDownload = this.download;
      });
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);

    try {
      const req: VisualDiffReportModalRequest = {
        baseRef: 'main',
        targetRef: 'feat/visual-report',
        route: '/pricing',
        viewport: { width: 1280, height: 800 },
        spots: [
          {
            spotId: 1,
            kind: 'changed',
            label: '按钮文案变化',
            elementA: { tag: 'button', text: '旧', w: 0, h: -5 },
            elementB: { tag: 'button', text: '新', w: 120, h: 36 },
          },
        ],
        source: 'compare',
        isPureCode: false,
      };

      await act(async () => {
        root.render(<VisualDiffReportModal open request={req} onClose={vi.fn()} />);
        await Promise.resolve();
      });

      // 验证默认开关关闭
      const enrichToggle = container.querySelector(
        '[data-testid="visual-report-enrich-toggle"]',
      ) as HTMLButtonElement;
      expect(enrichToggle.getAttribute('aria-checked')).toBe('false');

      // 1. 首次点击「下载 .html」模拟失败 -> 显示错误条与「重试」按钮
      const downloadBtn = container.querySelector(
        '[data-testid="visual-report-download-btn"]',
      ) as HTMLButtonElement;
      await act(async () => {
        downloadBtn.click();
        await Promise.resolve();
      });

      expect(exportSpy).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          baseRef: 'main',
          targetRef: 'feat/visual-report',
          route: '/pricing',
          enrichWithAi: false,
          saveArtifact: false,
          spots: [
            {
              spotId: 1,
              kind: 'changed',
              label: '按钮文案变化',
              // w <= 0 与 h <= 0 已被自动剔除，满足后端校验
              elementA: { tag: 'button', text: '旧' },
              elementB: { tag: 'button', text: '新', w: 120, h: 36 },
            },
          ],
        }),
        expect.any(AbortSignal),
      );
      // 严禁泄漏 Modal UI 辅助字段到后端 strictObject
      const firstPayload = exportSpy.mock.calls[0][0] as unknown as Record<string, unknown>;
      expect(firstPayload.source).toBeUndefined();
      expect(firstPayload.isPureCode).toBeUndefined();

      const errorAlert = container.querySelector('[data-testid="visual-report-error"]');
      expect(errorAlert?.textContent).toContain('预览实例未就绪');

      // 2. 点击「重试」 -> 成功生成并自动触发下载，展示结果卡
      const retryBtn = container.querySelector(
        '[data-testid="visual-report-retry-btn"]',
      ) as HTMLButtonElement;
      await act(async () => {
        retryBtn.click();
        await Promise.resolve();
      });

      expect(exportSpy).toHaveBeenCalledTimes(2);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      expect(clickedDownload).toBe(reportRes1.filename);
      expect(revokedUrls).toContain('blob:visual-report-1');

      const resultCard = container.querySelector('[data-testid="visual-report-result"]');
      expect(resultCard?.textContent).toContain(reportRes1.filename);
      expect(resultCard?.textContent).toContain(formatByteSize(reportRes1.byteLength));
      expect(resultCard?.textContent).toContain('3 处差异 · 1 处 AI 解读');
      expect(resultCard?.textContent).toContain('含整页截图与热图');

      // 3. 点击「新标签页预览」 -> 零等待复用内存 HTML（不重复请求），不立刻 revoke，60s 后清理
      const previewBtn = container.querySelector(
        '[data-testid="visual-report-preview-btn"]',
      ) as HTMLButtonElement;
      await act(async () => {
        previewBtn.click();
      });

      expect(exportSpy).toHaveBeenCalledTimes(2);
      expect(openSpy).toHaveBeenCalledWith(
        'blob:visual-report-2',
        '_blank',
        'noopener,noreferrer',
      );
      expect(revokedUrls).not.toContain('blob:visual-report-2');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(revokedUrls).toContain('blob:visual-report-2');

      // 4. 点击「保存到本地」 -> 带 saveArtifact: true 请求落盘，展示 savedPath
      const saveBtn = container.querySelector(
        '[data-testid="visual-report-save-btn"]',
      ) as HTMLButtonElement;
      await act(async () => {
        saveBtn.click();
        await Promise.resolve();
      });

      expect(exportSpy).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
          enrichWithAi: false,
          saveArtifact: true,
        }),
        expect.any(AbortSignal),
      );
      expect(container.querySelector('[data-testid="visual-report-saved-path"]')?.textContent).toContain(
        '/Users/demo/.branch-lens/projects/abc/visual-reports/report.html',
      );

      // 5. 开启「导出前用 AI 补全尚未解读的红框」 -> 立刻清空旧结果卡，并传 enrichWithAi: true
      await act(async () => {
        enrichToggle.click();
      });
      expect(enrichToggle.getAttribute('aria-checked')).toBe('true');
      expect(container.querySelector('[data-testid="visual-report-result"]')).toBeNull();

      await act(async () => {
        downloadBtn.click();
        await Promise.resolve();
      });
      expect(exportSpy).toHaveBeenNthCalledWith(
        4,
        expect.objectContaining({
          enrichWithAi: true,
          saveArtifact: false,
        }),
        expect.any(AbortSignal),
      );
      expect(container.querySelector('[data-testid="visual-report-result"]')?.textContent).toContain(
        'branch-lens-diff-enriched.html',
      );
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('CompareStage 与 AiAnnotator 通过统一「导出 ▾ → 导出差异可视化 HTML」打开全局宿主弹窗并透传正确上下文', async () => {
    vi.spyOn(api, 'getAiPreloadStatus').mockResolvedValue(
      makePreloadStatus({
        diffExplain: 'cached',
        spotlight: { total: 0, cached: 0, inFlight: false },
      }),
    );

    const branches = [makeBranch('main', true), makeBranch('feat/visual-report')];
    const ann = makeAnnotationResult();
    useAnnotationStore.setState({ annotation: ann });

    // 1. CompareStage（在 matrix / code 舞台同样可见可用）
    await act(async () => {
      root.render(
        <>
          <CompareStage
            branches={branches}
            instances={{}}
            baseRef="main"
            targetRef="feat/visual-report"
            compareSurface="code"
            changeSummary={{
              totalFiles: 3,
              frontendFiles: 0,
              backendFiles: 3,
              configOrTestFiles: 0,
              mode: 'code',
            }}
            onCompareSurfaceChange={vi.fn()}
            route="/pricing"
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
            onOpenVisualReport={(req) => useTaskStore.getState().openVisualReport(req)}
            onOpenPrDraft={vi.fn()}
            onBackToTree={vi.fn()}
            onOpenLogs={vi.fn()}
          />
          <VisualDiffReportModalHost />
        </>,
      );
    });

    const compareExportBtn = container.querySelector(
      '[data-testid="export-menu-trigger"]',
    ) as HTMLButtonElement;
    expect(compareExportBtn).not.toBeNull();
    await act(async () => {
      compareExportBtn.click();
    });
    const visualItem = document.body.querySelector(
      '[data-testid="export-menu-visual-html"]',
    ) as HTMLButtonElement;
    await act(async () => {
      visualItem.click();
      await Promise.resolve();
    });

    const storedReq = useTaskStore.getState().visualReportRequest;
    expect(storedReq).toMatchObject({
      baseRef: 'main',
      targetRef: 'feat/visual-report',
      route: '/pricing',
      annotationCacheKey: '0123456789abcdef',
      isPureCode: true,
      source: 'compare',
    });
    expect(container.querySelector('[data-testid="visual-diff-report-modal"]')).not.toBeNull();

    // 关闭弹窗，再测 AiAnnotator 入口
    await act(async () => {
      useTaskStore.getState().closeVisualReport();
    });

    await act(async () => {
      root.render(
        <>
          <AiAnnotator
            branches={branches}
            baseRef="main"
            targetRef="feat/visual-report"
            route="/pricing"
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
            onOpenVisualReport={(req) => useTaskStore.getState().openVisualReport(req)}
            onOpenPrDraft={vi.fn()}
          />
          <VisualDiffReportModalHost />
        </>,
      );
    });

    const annExportBtn = container.querySelector(
      '[data-testid="export-menu-trigger"]',
    ) as HTMLButtonElement;
    await act(async () => {
      annExportBtn.click();
    });
    const annVisualItem = document.body.querySelector(
      '[data-testid="export-menu-visual-html"]',
    ) as HTMLButtonElement;
    await act(async () => {
      annVisualItem.click();
      await Promise.resolve();
    });

    expect(useTaskStore.getState().visualReportRequest).toMatchObject({
      baseRef: 'main',
      targetRef: 'feat/visual-report',
      route: '/pricing',
      viewport: { width: 1280, height: 800 },
      annotationCacheKey: '0123456789abcdef',
      regionCount: 2,
      regionAiReadyCount: 2,
      source: 'annotate',
    });
    expect(container.querySelector('[data-testid="visual-report-readiness"]')?.textContent).toContain(
      '已复用红框批注缓存（2 处区域），预计 1 秒内秒出',
    );
  });

  it('buildVisualDiffReportApiPayload 严格裁剪非法 viewport / domViewport / route 并去除 UI 辅助字段', () => {
    const payload = buildVisualDiffReportApiPayload(
      {
        baseRef: 'main',
        targetRef: 'feat/x',
        route: 'javascript:alert(1)',
        viewport: { width: 0, height: 0 },
        domViewport: { width: 80, height: 600, scrollHeight: -10 },
        source: 'compare',
        regionCount: 3,
        regionAiReadyCount: 2,
        isPureCode: true,
      },
      { enrichWithAi: false, saveArtifact: false },
    );

    expect(payload).toEqual({
      baseRef: 'main',
      targetRef: 'feat/x',
      enrichWithAi: false,
      saveArtifact: false,
    });
  });
});
