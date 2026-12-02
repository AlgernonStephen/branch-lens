// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAnnotationStore, useRepoStore } from '../../stores';
import type { AnnotatedRegion, AnnotationResult, BranchNode, CompareTarget } from '../../types';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import { AiAnnotator } from './AiAnnotator';
import { ANNOTATE_ROUTE_BAR_COLLAPSED_KEY } from './AnnotateRouteBar';
import type { VerificationOverlayConfig } from './RegionOverlay';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
    changedFilesCount: 3,
    changedFrontendFilesCount: 3,
    changedFiles: [],
    recentCommits: [],
  };
}

function makeRegion(id: number, title: string): AnnotatedRegion {
  return {
    id,
    box: { x: 80 * id, y: 60 * id, width: 180, height: 64 },
    normBox: { x: 0.08 * id, y: 0.1 * id, width: 0.18, height: 0.1 },
    diffPixels: 420 * id,
    diffRatio: 0.03,
    category: '样式调整',
    title,
    description: `${title} 详细说明`,
    relatedFiles: [`web/src/Component${id}.tsx`],
    domHints: [`.region-${id}`],
  };
}

function makeAnnotation(overrides: Partial<AnnotationResult> = {}): AnnotationResult {
  return {
    cacheKey: 'req029-test-key',
    cached: false,
    aiPowered: true,
    aiProvider: 'openai',
    baseRef: 'main',
    baseSha: '1111111',
    targetRef: 'feat/req029',
    targetSha: '2222222',
    route: '/apps/web-admin/',
    viewport: { width: 1280, height: 800 },
    imageSize: { width: 1280, height: 800 },
    baseImageUrl: '/api/assets/h/k/base.png',
    targetImageUrl: '/api/assets/h/k/target.png',
    diffImageUrl: '/api/assets/h/k/diff.png',
    annotatedImageUrl: '/api/assets/h/k/annotated.png',
    totalDiffRatio: 0.095,
    summary:
      '本次改动把首屏从单页宣传落地页升级为品牌字标加功能卖点加账号登录的双栏入口，左上角改为新字标及副标题，右上角保留进入工作台按钮，主区域新增扫码与登录面板并补充完整能力说明。',
    highlights: ['首屏布局升级'],
    regions: [
      makeRegion(1, '左上角品牌区改为新字标'),
      makeRegion(2, '右上角进入工作台入口样式微调'),
      makeRegion(3, '主区底部按钮文案更新'),
    ],
    changedFiles: Array.from({ length: 440 }, (_, idx) => ({
      path: `web/src/file-${idx + 1}.tsx`,
      status: 'M' as const,
      additions: 2,
      deletions: 1,
      isFrontend: true,
    })),
    createdAt: '2026-11-29T00:00:00Z',
    ...overrides,
  };
}

function makeCompareTargets(): CompareTarget[] {
  const base = { changedFiles: ['web/src/App.tsx'], score: 10 };
  return [
    { ...base, route: '/apps/web-admin/', label: '管理后台', reason: '修改首屏入口', noLogin: true },
    {
      ...base,
      route: '/apps/web-admin/design-review/budget-visualization-review.html',
      label: '预算可视化审阅',
      reason: '图表布局调整',
      noLogin: true,
    },
    {
      ...base,
      route: '/apps/web-admin/mini-program-review.html',
      label: '小程序审阅',
      reason: '卡片圆角更新',
      noLogin: false,
    },
    {
      ...base,
      route: '/apps/web-admin/mobile-workbench-review.html',
      label: '移动工作台',
      reason: '底栏图标替换',
      noLogin: false,
    },
    { ...base, route: '/dashboard/BudgetVisualization', label: '预算看板', reason: '指标条紧凑化', noLogin: false },
    { ...base, route: '/dashboard/dashboard', label: '总览工作台', reason: '侧栏间距收敛', noLogin: false },
    { ...base, route: '/settings/billing', label: '账单设置', reason: '第 7 条不再截断', noLogin: false },
    { ...base, route: '/settings/security', label: '安全中心', reason: '第 8 条完整可见', noLogin: false },
  ];
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

describe('REQ-029 红框批注界面重构：单行可收起路由栏 + 全幅画布 + 可拖拽可收起悬浮批注检查器', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.localStorage.removeItem(ANNOTATE_ROUTE_BAR_COLLAPSED_KEY);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useAnnotationStore.getState().clearManualRegions();
    useRepoStore.setState({
      config: {
        sessionSources: createDefaultSessionSources(),
        sessionSourceStatuses: createDefaultSessionSourceStatuses(),
        activeRepoPath: '/tmp/demo',
        recentRepos: [],
        repoConfig: {},
        ai: {
          provider: 'openai',
          baseUrl: '',
          model: 'gpt-4o',
          hasApiKey: true,
          apiKeyMasked: 'sk-***',
          autoAnalyzeNewBranches: true,
          autoPreloadAi: true,
        },
        chromePath: '/Applications/Google Chrome.app',
      },
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    window.localStorage.removeItem(ANNOTATE_ROUTE_BAR_COLLAPSED_KEY);
    useAnnotationStore.getState().clearManualRegions();
    vi.restoreAllMocks();
  });

  function makeBaseProps(overrides: Partial<React.ComponentProps<typeof AiAnnotator>> = {}) {
    return {
      branches: [makeBranch('main', true), makeBranch('feat/req029')],
      baseRef: 'main',
      targetRef: 'feat/req029',
      route: '/apps/web-admin/',
      onRouteChange: vi.fn(),
      compareTargets: makeCompareTargets(),
      result: makeAnnotation(),
      loading: false,
      progressText: '',
      error: null,
      onBaseChange: vi.fn(),
      onTargetChange: vi.fn(),
      onRunAnnotate: vi.fn(),
      onOpenSettings: vi.fn(),
      onOpenFileDiff: vi.fn(),
      onBackToLiveCompare: vi.fn(),
      onBackToTree: vi.fn(),
      onDispatchToCodex: vi.fn(),
      ...overrides,
    };
  }

  it('顶部路由与改动页面栏默认严格单行、下拉展示全部改动页（不截断 6 条）、支持 Esc/点击外部关闭、800px 不溢出及收起持久化', async () => {
    const props = makeBaseProps();
    await act(async () => {
      root.render(<AiAnnotator {...props} />);
    });

    const routeBar = container.querySelector('[data-testid="annotate-route-bar"]') as HTMLDivElement;
    expect(routeBar).not.toBeNull();
    expect(routeBar.className).toContain('flex-nowrap');
    expect(routeBar.querySelector('input[aria-label="同步路由路径"]')).not.toBeNull();

    // 模拟 800px 窄宽（DSH 62% 分屏）
    const origInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });

    const toggle = container.querySelector(
      '[data-testid="annotate-changed-pages-toggle"]',
    ) as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('改动页面（8）');
    expect(toggle.textContent).toContain('管理后台');

    vi.spyOn(routeBar, 'getBoundingClientRect').mockReturnValue(makeRect(0, 64, 800, 40));
    vi.spyOn(toggle, 'getBoundingClientRect').mockReturnValue(makeRect(520, 70, 180, 28));

    // 点击展开全部 8 条改动页（Portal 固定锚定在触发按钮正下方 6px 且不溢出 800px 视口）
    await act(async () => {
      toggle.click();
    });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    const popover = document.body.querySelector(
      '[data-testid="annotate-changed-pages-popover"]',
    ) as HTMLDivElement;
    expect(popover).not.toBeNull();
    const popLeft = parseFloat(popover.style.left);
    const popTop = parseFloat(popover.style.top);
    const popWidth = parseFloat(popover.style.width);
    expect(popLeft).toBeGreaterThanOrEqual(10);
    expect(popLeft + popWidth).toBeLessThanOrEqual(800 - 10);
    expect(popTop).toBe(104); // bottom 98 + 6px gap
    expect(popover.getAttribute('data-placement')).toBe('bottom');

    const options = Array.from(
      popover.querySelectorAll('[data-testid="annotate-changed-page-option"]'),
    ) as HTMLButtonElement[];
    expect(options).toHaveLength(8);
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    // 只有匹配 /design-review/ 且 noLogin=true 的项显示「免登录」徽章
    expect(options[0].textContent).not.toContain('免登录');
    expect(options[1].textContent).toContain('免登录');
    expect(options[7].textContent).toContain('/settings/security');
    expect(options[7].textContent).toContain('第 8 条完整可见');

    // 点击第 8 项触发切换并关闭浮层
    await act(async () => {
      options[7].click();
    });
    expect(props.onRouteChange).toHaveBeenCalledWith('/settings/security');
    expect(document.body.querySelector('[data-testid="annotate-changed-pages-popover"]')).toBeNull();

    // 重新展开后按 Escape 关闭
    await act(async () => {
      toggle.click();
    });
    expect(document.body.querySelector('[data-testid="annotate-changed-pages-popover"]')).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('[data-testid="annotate-changed-pages-popover"]')).toBeNull();

    // 再次展开后点击外部区域关闭
    await act(async () => {
      toggle.click();
    });
    expect(document.body.querySelector('[data-testid="annotate-changed-pages-popover"]')).not.toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(document.body.querySelector('[data-testid="annotate-changed-pages-popover"]')).toBeNull();

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth });

    // 点击「收起」隐藏路由栏，写入 localStorage，并在 .bl-subbar 内显示展开胶囊
    const collapseBtn = container.querySelector(
      '[data-testid="annotate-route-bar-collapse"]',
    ) as HTMLButtonElement;
    await act(async () => {
      collapseBtn.click();
    });
    expect(container.querySelector('[data-testid="annotate-route-bar"]')).toBeNull();
    expect(window.localStorage.getItem(ANNOTATE_ROUTE_BAR_COLLAPSED_KEY)).toBe('1');

    const expandPill = container.querySelector(
      '[data-testid="annotate-route-bar-expand"]',
    ) as HTMLButtonElement;
    expect(expandPill).not.toBeNull();
    expect(expandPill.closest('.bl-subbar')).not.toBeNull();
    expect(expandPill.textContent).toContain('/apps/web-admin/');
    expect(expandPill.textContent).toContain('8 页');
    expect(expandPill.title).toContain('/apps/web-admin/');

    // 重新挂载仍保持收起态（持久化验证）
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(<AiAnnotator {...props} />);
    });
    expect(container.querySelector('[data-testid="annotate-route-bar"]')).toBeNull();
    const persistedExpandPill = container.querySelector(
      '[data-testid="annotate-route-bar-expand"]',
    ) as HTMLButtonElement;
    expect(persistedExpandPill).not.toBeNull();

    // 点击展开胶囊恢复路由栏并回写持久化状态
    await act(async () => {
      persistedExpandPill.click();
    });
    expect(container.querySelector('[data-testid="annotate-route-bar"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="annotate-route-bar-expand"]')).toBeNull();
    expect(window.localStorage.getItem(ANNOTATE_ROUTE_BAR_COLLAPSED_KEY)).toBe('0');
  });

  it('空态 / 加载态 / 错误态不渲染悬浮批注检查器，避免遮挡居中卡片', async () => {
    const emptyProps = makeBaseProps({ result: null });
    await act(async () => {
      root.render(<AiAnnotator {...emptyProps} />);
    });
    expect(container.querySelector('[data-testid="annotate-inspector-panel"]')).toBeNull();
    expect(container.querySelector('[data-testid="annotate-inspector-pill"]')).toBeNull();

    await act(async () => {
      root.render(<AiAnnotator {...makeBaseProps({ loading: true })} />);
    });
    expect(container.querySelector('[data-testid="annotate-inspector-panel"]')).toBeNull();

    await act(async () => {
      root.render(<AiAnnotator {...makeBaseProps({ error: '截图超时' })} />);
    });
    expect(container.querySelector('[data-testid="annotate-inspector-panel"]')).toBeNull();
  });

  it('悬浮批注浮窗呈现单行指标条、2 行默认折叠摘要、吸底派单按钮，并支持自由拖拽、边界 clamp、resize 重钳位与双击复位', async () => {
    const props = makeBaseProps();
    await act(async () => {
      root.render(<AiAnnotator {...props} />);
    });

    const panel = container.querySelector('[data-testid="annotate-inspector-panel"]') as HTMLElement;
    expect(panel).not.toBeNull();
    expect(container.querySelector('.title-block')).toBeNull();

    // 单行高密度指标条
    const metrics = container.querySelector('[data-testid="annotate-inspector-metrics"]') as HTMLElement;
    expect(metrics.textContent).toContain('变动');
    expect(metrics.textContent).toContain('03');
    expect(metrics.textContent).toContain('9.5%');
    expect(metrics.textContent).toContain('440 文件');
    expect(metrics.textContent).toContain('openai');

    // AI 摘要默认 2 行折叠，点击可展开/收起
    const summaryText = container.querySelector('[data-testid="annotate-summary-text"]') as HTMLElement;
    const summaryToggle = container.querySelector(
      '[data-testid="annotate-summary-toggle"]',
    ) as HTMLButtonElement;
    expect(summaryText.getAttribute('data-expanded')).toBe('false');
    expect(summaryToggle.getAttribute('aria-expanded')).toBe('false');
    expect(summaryToggle.textContent).toBe('展开全部');

    await act(async () => {
      summaryToggle.click();
    });
    expect(summaryText.getAttribute('data-expanded')).toBe('true');
    expect(summaryToggle.getAttribute('aria-expanded')).toBe('true');
    expect(summaryToggle.textContent).toBe('收起');

    // 吸底行动栏保留精确 testid 与文案契约
    const dispatchBtn = container.querySelector(
      '[data-testid="annotate-dispatch-codex"]',
    ) as HTMLButtonElement;
    expect(dispatchBtn).not.toBeNull();
    expect(dispatchBtn.closest('.bl-inspector-footer')).not.toBeNull();
    expect(dispatchBtn.textContent).toContain('交给 Codex（当前 #01）');

    // 模拟画布视口 1000×600，浮窗 344×460，初始位于右上 (640, 14)
    const viewport = container.querySelector('[data-testid="annotator-viewport"]') as HTMLDivElement;
    let vpRect = makeRect(0, 0, 1000, 600);
    vi.spyOn(viewport, 'getBoundingClientRect').mockImplementation(() => vpRect);
    vi.spyOn(panel, 'getBoundingClientRect').mockImplementation(() => {
      const left = panel.style.left ? parseFloat(panel.style.left) : 640;
      const top = panel.style.top ? parseFloat(panel.style.top) : 14;
      return makeRect(left, top, 344, 460);
    });

    const handle = container.querySelector(
      '[data-testid="annotate-inspector-drag-handle"]',
    ) as HTMLDivElement;

    // 正常拖拽 (-240, +60) -> (400, 74)
    await act(async () => {
      handle.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 700, clientY: 30, bubbles: true }));
    });
    expect(panel.getAttribute('data-dragging')).toBe('true');
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 460, clientY: 90, bubbles: true }));
    });
    expect(panel.style.left).toBe('400px');
    expect(panel.style.top).toBe('74px');

    // 越界拖到左上角之外 -> clamp 到 8px 安全边距
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: -500, clientY: -400, bubbles: true }));
    });
    expect(panel.style.left).toBe('8px');
    expect(panel.style.top).toBe('8px');

    // 越界拖到右下角之外 -> clamp 到 (1000 - 344 - 8 = 648, 600 - 460 - 8 = 132)
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 2500, clientY: 2500, bubbles: true }));
    });
    expect(panel.style.left).toBe('648px');
    expect(panel.style.top).toBe('132px');

    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    expect(panel.getAttribute('data-dragging')).toBeNull();

    // 容器变窄（resize -> 700×500）自动重新 clamp 到 (348, 32)
    vpRect = makeRect(0, 0, 700, 500);
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(panel.style.left).toBe('348px');
    expect(panel.style.top).toBe('32px');

    // 双击顶栏抓手立即复位默认右上角位置
    await act(async () => {
      handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(panel.style.left).toBe('');
    expect(panel.style.top).toBe('');

    // 无 AI 时指标条展示「本地解析」
    await act(async () => {
      root.render(
        <AiAnnotator {...makeBaseProps({ result: makeAnnotation({ aiPowered: false, aiProvider: undefined }) })} />,
      );
    });
    expect(
      container.querySelector('[data-testid="annotate-inspector-metrics"]')?.textContent,
    ).toContain('本地解析');
  });

  it('浮窗支持一键收起为迷你胶囊、快捷派单不误触展开，以及点击画布红框或手动拉框自动展开', async () => {
    const onDispatchToCodex = vi.fn();
    const props = makeBaseProps({ onDispatchToCodex });
    await act(async () => {
      root.render(<AiAnnotator {...props} />);
    });

    // 收起为迷你悬浮胶囊
    const collapseBtn = container.querySelector(
      '[data-testid="annotate-inspector-collapse"]',
    ) as HTMLButtonElement;
    await act(async () => {
      collapseBtn.click();
    });
    expect(container.querySelector('[data-testid="annotate-inspector-panel"]')).toBeNull();

    const pill = container.querySelector('[data-testid="annotate-inspector-pill"]') as HTMLElement;
    expect(pill).not.toBeNull();
    expect(pill.textContent).toContain('批注 03 · 变化 9.5%');

    // 点击迷你胶囊上的快捷派单按钮：触发派单且不展开大浮窗
    const quickDispatch = container.querySelector(
      '[data-testid="annotate-inspector-pill-dispatch"]',
    ) as HTMLButtonElement;
    expect(quickDispatch).not.toBeNull();
    await act(async () => {
      quickDispatch.click();
    });
    expect(onDispatchToCodex).toHaveBeenCalledTimes(1);
    expect(onDispatchToCodex.mock.calls[0][0]).toHaveLength(1);
    expect(onDispatchToCodex.mock.calls[0][0][0].id).toBe(1);
    expect(container.querySelector('[data-testid="annotate-inspector-pill"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="annotate-inspector-panel"]')).toBeNull();

    // 点击胶囊主体展开大浮窗
    const expandBtn = container.querySelector(
      '[data-testid="annotate-inspector-expand"]',
    ) as HTMLButtonElement;
    await act(async () => {
      expandBtn.click();
    });
    expect(container.querySelector('[data-testid="annotate-inspector-panel"]')).not.toBeNull();

    // 再次收起，点击画布上 #02 红框自动展开浮窗并选中 #02
    await act(async () => {
      (
        container.querySelector('[data-testid="annotate-inspector-collapse"]') as HTMLButtonElement
      ).click();
    });
    expect(container.querySelector('[data-testid="annotate-inspector-pill"]')).not.toBeNull();

    const region2Box = container.querySelector('[data-region-id="2"]') as HTMLButtonElement;
    await act(async () => {
      region2Box.click();
    });
    expect(container.querySelector('[data-testid="annotate-inspector-panel"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="annotate-dispatch-codex"]')?.textContent,
    ).toContain('交给 Codex（当前 #02）');

    // 再次收起，开启手动拉框并在画布上拉出一个新红框 -> 自动展开浮窗并进入 #04 编辑态
    await act(async () => {
      (
        container.querySelector('[data-testid="annotate-inspector-collapse"]') as HTMLButtonElement
      ).click();
    });
    expect(container.querySelector('[data-testid="annotate-inspector-pill"]')).not.toBeNull();

    const drawToggle = container.querySelector(
      '[data-testid="annotate-manual-draw-toggle"]',
    ) as HTMLButtonElement;
    await act(async () => {
      drawToggle.click();
    });

    const stage = container.querySelector('[data-testid="annotator-stage"]') as HTMLDivElement;
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 1000, 500));
    await act(async () => {
      stage.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 120, clientY: 80, bubbles: true }));
    });
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 360, clientY: 220, bubbles: true }));
      window.dispatchEvent(new MouseEvent('mouseup', { clientX: 360, clientY: 220, bubbles: true }));
    });

    expect(container.querySelector('[data-testid="annotate-inspector-panel"]')).not.toBeNull();
    expect(container.querySelector('input[aria-label="编辑批注 04 标题"]')).not.toBeNull();
  });

  it('验收模式隐藏路由栏与折叠胶囊，悬浮浮窗完整保留像素统计与受影响其他路由契约', async () => {
    window.localStorage.setItem(ANNOTATE_ROUTE_BAR_COLLAPSED_KEY, '1');
    const verificationOverlay: VerificationOverlayConfig = {
      targetRegions: [makeRegion(1, '原目标区域')],
      hitRegions: [1],
      sideEffects: [makeRegion(10, '意外副作用')],
      otherRouteEffects: [
        { route: '/pricing', label: '定价页', totalDiffRatio: 0.024, regionsCount: 1 },
      ],
      insideChanged: 640,
      outsideChanged: 1200,
      outsideRatio: 0.015,
      hitRate: 0.5,
      passed: false,
      note: '存在区域外副作用与关联路由波及',
    };

    await act(async () => {
      root.render(
        <AiAnnotator
          {...makeBaseProps({
            onDispatchToCodex: undefined,
            verificationOverlay,
            verificationHeader: <span>验收顶栏</span>,
            result: makeAnnotation({ regions: [makeRegion(10, '意外副作用')] }),
          })}
        />,
      );
    });

    // 验收模式下既不渲染路由栏，也不渲染收起态路由胶囊
    expect(container.querySelector('[data-testid="annotate-route-bar"]')).toBeNull();
    expect(container.querySelector('[data-testid="annotate-route-bar-expand"]')).toBeNull();

    // 悬浮检查器完整保留验收统计卡与受影响其他路由
    const summaryCard = container.querySelector('[data-verify-sidebar-summary="true"]');
    expect(summaryCard).not.toBeNull();
    expect(summaryCard?.textContent).toContain('自动视觉验收');
    expect(summaryCard?.textContent).toContain('验收未通过');
    expect(summaryCard?.textContent).toContain('640 px');
    expect(summaryCard?.textContent).toContain('命中率 50.0%');
    expect(summaryCard?.textContent).toContain('1200 px');
    expect(summaryCard?.textContent).toContain('占比 1.50%');
    expect(summaryCard?.textContent).toContain('存在区域外副作用与关联路由波及');

    const otherRoutes = container.querySelector('[data-other-route-effects="true"]');
    expect(otherRoutes).not.toBeNull();
    expect(otherRoutes?.textContent).toContain('/pricing');
    expect(otherRoutes?.textContent).toContain('定价页');
    expect(otherRoutes?.textContent).toContain('2.40%');

    // 收起为验收态迷你胶囊
    await act(async () => {
      (
        container.querySelector('[data-testid="annotate-inspector-collapse"]') as HTMLButtonElement
      ).click();
    });
    const pill = container.querySelector('[data-testid="annotate-inspector-pill"]') as HTMLElement;
    expect(pill).not.toBeNull();
    expect(pill.textContent).toContain('验收未通过 · 01 项');
    expect(container.querySelector('[data-testid="annotate-inspector-pill-dispatch"]')).toBeNull();
  });
});
