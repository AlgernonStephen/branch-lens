// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readStoredManualRegions, useAnnotationStore, useRepoStore, useUiStore } from '../../stores';
import type { AnnotatedRegion, AnnotationResult, BranchNode } from '../../types';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import { AiAnnotator } from './AiAnnotator';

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
    changedFilesCount: 1,
    changedFrontendFilesCount: 1,
    changedFiles: [],
    recentCommits: [],
  };
}

function makeAutoRegion(id = 1): AnnotatedRegion {
  return {
    id,
    box: { x: 100, y: 80, width: 200, height: 60 },
    normBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
    diffPixels: 600,
    diffRatio: 0.02,
    category: '样式调整',
    title: '主按钮圆角变化',
    description: '按钮圆角由 8px 调整为 16px',
    relatedFiles: ['web/src/Button.tsx'],
    domHints: ['button.primary'],
  };
}

function makeAnnotation(regions: AnnotatedRegion[] = [makeAutoRegion(1)]): AnnotationResult {
  return {
    cacheKey: 'manual-box-test-key',
    cached: false,
    aiPowered: true,
    aiProvider: 'gemini',
    baseRef: 'main',
    baseSha: '1111111',
    targetRef: 'feat/ui',
    targetSha: '2222222',
    route: '/dashboard',
    viewport: { width: 1280, height: 800 },
    imageSize: { width: 1280, height: 800 },
    baseImageUrl: '/api/assets/h/k/base.png',
    targetImageUrl: '/api/assets/h/k/target.png',
    diffImageUrl: '/api/assets/h/k/diff.png',
    annotatedImageUrl: '/api/assets/h/k/annotated.png',
    totalDiffRatio: 0.02,
    summary: '检测到 1 处样式变动',
    highlights: ['按钮圆角变化'],
    regions,
    changedFiles: [{ path: 'web/src/Button.tsx', status: 'M', additions: 4, deletions: 2, isFrontend: true }],
    createdAt: '2026-11-28T00:00:00Z',
  };
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('BL-P1-04 & BL-P2-10 红框批注手动拉框 CRUD、勾选态文案与缺 Chrome 引导', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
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
          provider: 'gemini',
          baseUrl: '',
          model: 'gemini-2.5-flash',
          hasApiKey: true,
          apiKeyMasked: 'AIza***',
          autoAnalyzeNewBranches: true,
          autoPreloadAi: true,
        },
        chromePath: '/Applications/Google Chrome.app',
      },
    });
    useUiStore.setState({ settingsOpen: false, settingsTab: 'ai' });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    useAnnotationStore.getState().clearManualRegions();
    vi.restoreAllMocks();
  });

  it('支持手动拉框创建、过滤 < 8px 微拖、内联编辑不误触 Space 闪回、删除、切卷帘暂退以及勾选态文案与派发 Codex', async () => {
    const onDispatchToCodex = vi.fn();
    const branches = [makeBranch('main', true), makeBranch('feat/ui')];
    const result = makeAnnotation([makeAutoRegion(1)]);

    await act(async () => {
      root.render(
        <AiAnnotator
          branches={branches}
          baseRef="main"
          targetRef="feat/ui"
          route="/dashboard"
          onRouteChange={vi.fn()}
          compareTargets={[]}
          result={result}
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
          onDispatchToCodex={onDispatchToCodex}
        />,
      );
    });

    // 1. BL-P2-10: 尚未勾选复选框但默认选中 #01 时，按钮应清晰显示「交给 Codex（当前 #01）」而非「已选 1 处」
    const dispatchBtn = container.querySelector('[data-testid="annotate-dispatch-codex"]') as HTMLButtonElement;
    expect(dispatchBtn).not.toBeNull();
    expect(dispatchBtn.textContent).toContain('交给 Codex（当前 #01）');
    expect(dispatchBtn.textContent).not.toContain('已选 1 处');

    // 2. 开启「手动拉框」模式：高亮、画布光标 crosshair
    const drawToggle = container.querySelector('[data-testid="annotate-manual-draw-toggle"]') as HTMLButtonElement;
    expect(drawToggle).not.toBeNull();
    await act(async () => {
      drawToggle.click();
    });
    expect(drawToggle.getAttribute('aria-pressed')).toBe('true');

    const stage = container.querySelector('[data-testid="annotator-stage"]') as HTMLDivElement;
    expect(stage.getAttribute('data-draw-mode')).toBe('true');
    expect(stage.style.cursor).toBe('crosshair');

    // 模拟画布尺寸 1000 × 500
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 500,
      right: 1000,
      bottom: 500,
      x: 0,
      y: 0,
      toJSON: () => {},
    });

    // 3. 过滤 < 8px 误触微拖：不生成新框
    await act(async () => {
      stage.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 50, clientY: 50, bubbles: true }));
    });
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 54, clientY: 53, bubbles: true }));
      window.dispatchEvent(new MouseEvent('mouseup', { clientX: 54, clientY: 53, bubbles: true }));
    });
    expect(container.querySelectorAll('[data-region-source="manual"]')).toHaveLength(0);

    // 4. 正常拖拽（100, 100 → 350, 250）：归一化并映射到 1280×800，自动选中并加入 checkedIds
    await act(async () => {
      stage.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true }));
    });
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 350, clientY: 250, bubbles: true }));
    });
    expect(container.querySelector('[data-testid="manual-draw-preview"]')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup', { clientX: 350, clientY: 250, bubbles: true }));
    });

    // 画布叠层与右侧列表均出现编号 #02 的手动批注，主按钮文案变为「交给 Codex（已选 1 处）」
    const manualOverlay = stage.querySelector('[data-region-id="2"][data-region-source="manual"]');
    expect(manualOverlay).not.toBeNull();
    expect(manualOverlay?.textContent).toContain('手动 02');
    expect(dispatchBtn.textContent).toContain('交给 Codex（已选 1 处）');

    // 5. 内联编辑手动批注标题与修改意见，且输入框按 Space 不触发闪看原版
    const titleInput = container.querySelector('input[aria-label="编辑批注 02 标题"]') as HTMLInputElement;
    const descInput = container.querySelector('textarea[aria-label="编辑批注 02 修改意见"]') as HTMLTextAreaElement;
    expect(titleInput).not.toBeNull();
    expect(descInput).not.toBeNull();

    await act(async () => {
      setInputValue(titleInput, '导航右侧间距偏窄');
      setInputValue(descInput, '把右侧图标组的 gap 从 8px 增大到 16px');
    });

    await act(async () => {
      descInput.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
    });
    expect(container.textContent).not.toContain('■ 正在看原版');

    // 6. 同时勾选自动红框 #01，点击「交给 Codex（已选 2 处）」一并派发自动+手动批注
    const autoCheckbox = container.querySelector('input[aria-label*="选择区域 1"]') as HTMLInputElement;
    await act(async () => {
      autoCheckbox.click();
    });
    expect(dispatchBtn.textContent).toContain('交给 Codex（已选 2 处）');

    await act(async () => {
      dispatchBtn.click();
    });
    expect(onDispatchToCodex).toHaveBeenCalledTimes(1);
    const [pickedRegions, dispatchedResult] = onDispatchToCodex.mock.calls[0];
    expect(pickedRegions).toHaveLength(2);
    expect(pickedRegions[0].id).toBe(1);
    expect(pickedRegions[1]).toMatchObject({
      id: 2,
      title: '导航右侧间距偏窄',
      description: '把右侧图标组的 gap 从 8px 增大到 16px',
      box: { x: 128, y: 160, width: 320, height: 240 },
    });
    expect(dispatchedResult.regions).toHaveLength(2);

    // 7. 切到卷帘模式自动暂退手动拉框并禁用按钮
    const sliderBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '卷帘',
    ) as HTMLButtonElement;
    await act(async () => {
      sliderBtn.click();
    });
    expect(drawToggle.getAttribute('aria-pressed')).toBe('false');
    expect(drawToggle.disabled).toBe(true);

    // 8. 删除手动批注 #02
    const deleteBtn = container.querySelector('button[aria-label="删除手动批注 02"]') as HTMLButtonElement;
    expect(deleteBtn).not.toBeNull();
    await act(async () => {
      deleteBtn.click();
    });
    expect(container.querySelector('[data-region-id="2"]')).toBeNull();
    expect(container.querySelector('[data-region-item="2"]')).toBeNull();
  });

  it('缺 Chrome 时禁用「开始红框批注 →」并提供「查看本机 Chrome 配置 →」直达本机环境设置', async () => {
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

    await act(async () => {
      root.render(
        <AiAnnotator
          branches={[makeBranch('main', true), makeBranch('feat/ui')]}
          baseRef="main"
          targetRef="feat/ui"
          route="/"
          onRouteChange={vi.fn()}
          compareTargets={[]}
          result={null}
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
        />,
      );
    });

    const startBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '开始红框批注 →',
    ) as HTMLButtonElement;
    expect(startBtn).toBeDefined();
    expect(startBtn.disabled).toBe(true);

    const guideBtn = container.querySelector('[data-testid="annotate-open-chrome-guide"]') as HTMLButtonElement;
    expect(guideBtn).not.toBeNull();
    expect(guideBtn.textContent).toContain('查看本机 Chrome 配置 →');
    await act(async () => {
      guideBtn.click();
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('env');
  });

  it('BL-QA-27 & BL-QA-10: 清空手动批注标题回退「未命名批注 #N」、悬浮气泡带描边与阴影，且刷新重载后保留手动框', async () => {
    const branches = [makeBranch('main', true), makeBranch('feat/ui')];
    const result = makeAnnotation([makeAutoRegion(1)]);

    await act(async () => {
      root.render(
        <AiAnnotator
          branches={branches}
          baseRef="main"
          targetRef="feat/ui"
          route="/dashboard"
          onRouteChange={vi.fn()}
          compareTargets={[]}
          result={result}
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
          onDispatchToCodex={vi.fn()}
        />,
      );
    });

    // 开启拉框并绘制一个手动批注 #02
    const drawToggle = container.querySelector('[data-testid="annotate-manual-draw-toggle"]') as HTMLButtonElement;
    await act(async () => {
      drawToggle.click();
    });
    const stage = container.querySelector('[data-testid="annotator-stage"]') as HTMLDivElement;
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 500,
      right: 1000,
      bottom: 500,
      x: 0,
      y: 0,
      toJSON: () => {},
    });
    await act(async () => {
      stage.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true }));
    });
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 220, bubbles: true }));
      window.dispatchEvent(new MouseEvent('mouseup', { clientX: 300, clientY: 220, bubbles: true }));
    });

    // 将标题清空为纯空白，列表与悬浮气泡均回退为「未命名批注 #2」
    const titleInput = container.querySelector('input[aria-label="编辑批注 02 标题"]') as HTMLInputElement;
    const descInput = container.querySelector('textarea[aria-label="编辑批注 02 修改意见"]') as HTMLTextAreaElement;
    await act(async () => {
      setInputValue(titleInput, '   ');
      setInputValue(descInput, '刷新后应仍保留此意见');
    });

    const listItem = container.querySelector('[data-region-item="2"]') as HTMLElement;
    expect(listItem.textContent).toContain('未命名批注 #2');
    const checkbox = listItem.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox.getAttribute('aria-label')).toBe('选择区域 2：未命名批注 #2');

    // RegionOverlay 悬浮标题气泡带描边和阴影，避免深色模式叠加白底截图融合
    const tooltip = container.querySelector('[data-testid="region-tooltip-2"]') as HTMLElement;
    expect(tooltip).not.toBeNull();
    expect(tooltip.textContent).toContain('未命名批注 #2');
    expect(tooltip.style.border).not.toBe('');
    expect(tooltip.style.boxShadow).not.toBe('');

    // 模拟刷新页面：重新从 localStorage 读回并重挂载 AiAnnotator
    const persisted = readStoredManualRegions();
    expect(persisted[result.cacheKey]).toHaveLength(1);
    expect(persisted[result.cacheKey][0].description).toBe('刷新后应仍保留此意见');

    await act(async () => {
      root.unmount();
    });
    useAnnotationStore.setState({ manualRegionsByKey: readStoredManualRegions() });
    root = createRoot(container);
    await act(async () => {
      root.render(
        <AiAnnotator
          branches={branches}
          baseRef="main"
          targetRef="feat/ui"
          route="/dashboard"
          onRouteChange={vi.fn()}
          compareTargets={[]}
          result={result}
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
          onDispatchToCodex={vi.fn()}
        />,
      );
    });
    expect(container.querySelector('[data-region-item="2"][data-region-source="manual"]')).not.toBeNull();
    expect(container.querySelector('[data-region-id="2"][data-region-source="manual"]')).not.toBeNull();
  });
});
