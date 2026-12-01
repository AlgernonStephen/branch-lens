// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { CODE_DIFF_MODE_STORAGE_KEY, VIEWPORT_PRESETS, useTaskStore } from '../../stores';
import type {
  AiPreloadStatusResponse,
  BranchNode,
  DiffExplanationResult,
  PrDraftResult,
  PreviewInstance,
  SpotlightExplainResponse,
  SpotlightPreloadStatus,
} from '../../types';
import { PrDraftModalHost } from '../tasks/PrDraftModal';
import { CodeDiffStage } from './CodeDiffStage';
import { CompareStage } from './CompareStage';
import { SpotlightExplainPopover } from './SpotlightExplainPopover';
import type { ActiveSpotlightExplain } from './hooks/useSpotlightExplain';
import { codeDiffStageCache } from './lib/stageCache';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeBranch(ref: string, isBase = false): BranchNode {
  return {
    ref,
    label: ref,
    sha: `${ref}-sha`,
    shortSha: ref.slice(0, 7),
    subject: 'commit',
    author: 'dev',
    date: '2026-12-01T00:00:00Z',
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
    changedFilesCount: 0,
    changedFrontendFilesCount: 0,
    changedFiles: [],
    recentCommits: [],
  };
}

function makeInstance(ref: string, previewUrl: string): PreviewInstance {
  return {
    id: ref,
    ref,
    sha: `${ref}-sha`,
    label: ref,
    status: 'ready',
    statusMessage: '就绪',
    upstreamPort: 4410,
    proxyPort: 4411,
    previewUrl,
    worktreePath: null,
    startedAt: 1,
    lastUsedAt: 1,
    logs: [],
  };
}

function makeStatusResponse(
  spotlight: Partial<SpotlightPreloadStatus>,
  overrides: Partial<AiPreloadStatusResponse> = {},
): AiPreloadStatusResponse {
  const totalCount = spotlight.totalCount ?? spotlight.total ?? 12;
  const readyCount = spotlight.readyCount ?? spotlight.cached ?? 0;
  const aiConfigured = spotlight.aiConfigured ?? overrides.spotlightAiConfigured ?? true;
  return {
    diffExplain: 'idle',
    aiConfigured,
    spotlightAiConfigured: overrides.spotlightAiConfigured ?? aiConfigured,
    autoPreloadAi: true,
    spotlight: {
      total: totalCount,
      cached: readyCount,
      totalCount,
      readyCount,
      inFlight: spotlight.inFlight ?? false,
      phase: spotlight.phase ?? 'idle',
      readySpotIds: spotlight.readySpotIds ?? [],
      ...(spotlight.activeSpotId !== undefined ? { activeSpotId: spotlight.activeSpotId } : {}),
      aiConfigured,
    },
    ...overrides,
  };
}

function makeExplainResponse(
  overrides: Partial<SpotlightExplainResponse> = {},
): SpotlightExplainResponse {
  return {
    spotId: 1,
    title: '卡片标题层级更新',
    summary: '标题字号增大并强化主色对比度。',
    beforeSummary: '旧版灰色小号标题。',
    afterSummary: '新版品牌色大号标题。',
    differences: ['字号由 14px 提升至 18px'],
    impact: '信息层次更突出。',
    relatedFiles: ['web/src/Card.tsx'],
    provider: 'openai',
    isFallback: false,
    cached: false,
    ...overrides,
  };
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

describe('REQ-044 红框「AI 讲解」按钮内嵌批量进度条、插队流式协同与思考阶段展示', () => {
  let container: HTMLDivElement;
  let root: Root;

  const originA = 'http://127.0.0.1:4411';
  const originB = 'http://127.0.0.1:4412';
  const instances: Record<string, PreviewInstance> = {
    main: makeInstance('main', originA),
    'feat/req044': makeInstance('feat/req044', originB),
    'feat/other': makeInstance('feat/other', 'http://127.0.0.1:4413'),
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    codeDiffStageCache.clear();
    useTaskStore.getState().resetTaskState();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function mountCompareWithSpots(
    count: number,
    extraProps: Partial<React.ComponentProps<typeof CompareStage>> = {},
  ) {
    const props: React.ComponentProps<typeof CompareStage> = {
      branches: [
        makeBranch('main', true),
        makeBranch('feat/req044'),
        makeBranch('feat/other'),
      ],
      instances,
      baseRef: 'main',
      targetRef: 'feat/req044',
      route: '/',
      autoPreloadAi: false,
      onRouteChange: vi.fn(),
      compareTargets: [],
      hasSavedSession: false,
      onSessionSaved: vi.fn(),
      onClearSession: vi.fn(),
      viewport: VIEWPORT_PRESETS[0],
      onViewportChange: vi.fn(),
      onBaseChange: vi.fn(),
      onTargetChange: vi.fn(),
      onSwap: vi.fn(),
      onRetryStart: vi.fn(),
      onGoAnnotate: vi.fn(),
      onBackToTree: vi.fn(),
      onOpenLogs: vi.fn(),
      ...extraProps,
    };

    await act(async () => {
      root.render(<CompareStage {...props} />);
    });

    const iframes = container.querySelectorAll('iframe');
    const winA = iframes[0].contentWindow!;
    const winB = iframes[1].contentWindow!;
    vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
    vi.spyOn(winB, 'postMessage').mockImplementation(() => {});

    const itemsA = Array.from({ length: count }, (_, i) => ({
      idx: i,
      tag: 'P',
      text: `原版文案 #${i + 1}`,
      x: 40,
      y: 40 + i * 80,
      w: 220,
      h: 32,
      bg: 'rgb(255, 255, 255)',
      color: 'rgb(30, 41, 59)',
    }));
    const itemsB = Array.from({ length: count }, (_, i) => ({
      idx: i,
      tag: 'P',
      text: `改版文案 #${i + 1}`,
      x: 40,
      y: 40 + i * 80,
      w: 220,
      h: 32,
      bg: 'rgb(255, 255, 255)',
      color: 'rgb(0, 113, 227)',
    }));

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: {
            __bl: true,
            slot: 'a',
            type: 'bl:dom-snapshot',
            route: props.route,
            isLoginLike: false,
            scrollHeight: 1600,
            items: itemsA,
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:dom-snapshot',
            route: props.route,
            isLoginLike: false,
            scrollHeight: 1600,
            items: itemsB,
          },
        }),
      );
    });

    return { props, winA, winB };
  }

  it('autoPreloadAi=false 下点击「AI 讲解」仍以 priority=foreground 启动，并完整走完 thinking → streaming → done → 2.8s 收敛（0 原生 select）', async () => {
    vi.useFakeTimers();

    const preloadSpy = vi.spyOn(api, 'preloadAi').mockResolvedValue({
      ok: true,
      status: 'started',
      totalCount: 12,
      cachedCount: 0,
    });
    const statusSpy = vi
      .spyOn(api, 'getAiPreloadStatus')
      .mockResolvedValueOnce(
        makeStatusResponse({
          phase: 'thinking',
          totalCount: 12,
          readyCount: 0,
          inFlight: true,
          readySpotIds: [],
          aiConfigured: true,
        }),
      )
      .mockResolvedValueOnce(
        makeStatusResponse({
          phase: 'streaming',
          totalCount: 12,
          readyCount: 4,
          inFlight: true,
          readySpotIds: [1, 2, 3, 4],
          activeSpotId: 5,
          aiConfigured: true,
        }),
      )
      .mockResolvedValueOnce(
        makeStatusResponse({
          phase: 'done',
          totalCount: 12,
          readyCount: 12,
          inFlight: false,
          readySpotIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
          aiConfigured: true,
        }),
      );

    await mountCompareWithSpots(12, { autoPreloadAi: false });

    // autoPreloadAi=false 时未点按钮绝不后台预热
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(preloadSpy).not.toHaveBeenCalled();

    // 1. 点击「AI 讲解」：传 priority: 'foreground' 并立即进入 thinking 阶段
    const aiBtn = container.querySelector<HTMLButtonElement>('[data-testid="live-diff-ai-explain-btn"]')!;
    expect(aiBtn).not.toBeNull();
    expect(container.querySelectorAll('select')).toHaveLength(0);

    await act(async () => {
      aiBtn.click();
      await flushMicrotasks();
    });

    expect(preloadSpy).toHaveBeenCalledTimes(1);
    expect(preloadSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'spotlight-batch',
        baseRef: 'main',
        targetRef: 'feat/req044',
        route: '/',
        priority: 'foreground',
      }),
    );
    expect(statusSpy).toHaveBeenCalledTimes(1);
    expect(aiBtn.getAttribute('data-batch-phase')).toBe('thinking');
    expect(aiBtn.textContent).toContain('AI 思考中…');

    const thinkingProgress = aiBtn.querySelector('[data-testid="live-diff-ai-progress"]')!;
    expect(thinkingProgress).not.toBeNull();
    expect(thinkingProgress.getAttribute('role')).toBe('progressbar');
    expect(thinkingProgress.getAttribute('data-indeterminate')).toBe('true');

    const guide = container.querySelector('[data-testid="spotlight-explain-guide"]')!;
    expect(guide.textContent).toContain('批量 AI 解读中 (0/12) · 点击任意红框可优先查看');

    // 2. 650ms 后轮询推进至 streaming (4/12, 33%)
    await act(async () => {
      vi.advanceTimersByTime(650);
      await flushMicrotasks();
    });

    expect(statusSpy).toHaveBeenCalledTimes(2);
    expect(aiBtn.getAttribute('data-batch-phase')).toBe('streaming');
    expect(aiBtn.textContent).toContain('AI 讲解 · 4/12');
    const streamingProgress = aiBtn.querySelector('[data-testid="live-diff-ai-progress"]')!;
    expect(streamingProgress.getAttribute('aria-valuenow')).toBe('4');
    expect(streamingProgress.getAttribute('aria-valuemax')).toBe('12');
    expect(streamingProgress.getAttribute('data-progress-pct')).toBe('33');
    const bar = aiBtn.querySelector<HTMLElement>('[data-testid="live-diff-ai-progress-bar"]')!;
    expect(bar.style.width).toBe('33%');
    expect(container.querySelector('[data-testid="spotlight-explain-guide"]')?.textContent).toContain(
      '批量 AI 解读中 (4/12) · 点击任意红框可优先查看',
    );

    // 3. 再次 650ms 轮询全部就绪 done (12/12)：立刻停止轮询，先显示「已就绪 12/12」
    await act(async () => {
      vi.advanceTimersByTime(650);
      await flushMicrotasks();
    });

    expect(statusSpy).toHaveBeenCalledTimes(3);
    expect(aiBtn.getAttribute('data-batch-phase')).toBe('done');
    expect(aiBtn.getAttribute('data-batch-settled')).toBeNull();
    expect(aiBtn.textContent).toContain('AI 讲解 · 已就绪 12/12');
    expect(
      aiBtn.querySelector<HTMLElement>('[data-testid="live-diff-ai-progress-bar"]')?.style.width,
    ).toBe('100%');
    expect(container.querySelector('[data-testid="spotlight-explain-guide"]')?.textContent).toContain(
      '悬停并点击任意红框查看 AI 对比讲解',
    );

    // 再推进 1400ms：已就绪期间绝不再发轮询，且未满 2.8s 保持「已就绪 12/12」
    await act(async () => {
      vi.advanceTimersByTime(1400);
      await flushMicrotasks();
    });
    expect(statusSpy).toHaveBeenCalledTimes(3);
    expect(aiBtn.getAttribute('data-batch-settled')).toBeNull();

    // 4. 满 2.8s 收敛为简洁「AI 讲解 · 点红框 ✓」，卸载内嵌进度条并保留完整 title
    await act(async () => {
      vi.advanceTimersByTime(1450);
      await flushMicrotasks();
    });
    expect(statusSpy).toHaveBeenCalledTimes(3);
    expect(aiBtn.getAttribute('data-batch-phase')).toBe('done');
    expect(aiBtn.getAttribute('data-batch-settled')).toBe('true');
    expect(aiBtn.textContent).toBe('AI 讲解 · 点红框 ✓');
    expect(aiBtn.querySelector('[data-testid="live-diff-ai-progress"]')).toBeNull();
    expect(aiBtn.getAttribute('title')).toContain('全部 12 处红框 AI 解读已就绪');
    expect(container.querySelectorAll('select')).toHaveLength(0);
  });

  it('未配置 AI 模型（spotlightAiConfigured=false 或 preload skipped: ai-not-configured）绝不渲染进度条且不轮询', async () => {
    vi.useFakeTimers();

    // 场景 A：getAiPreloadStatus 返回 spotlightAiConfigured: false
    const preloadSpy = vi.spyOn(api, 'preloadAi').mockResolvedValue({
      ok: true,
      status: 'started',
    });
    const statusSpy = vi.spyOn(api, 'getAiPreloadStatus').mockResolvedValue(
      makeStatusResponse(
        { phase: 'idle', totalCount: 3, readyCount: 0, inFlight: false, aiConfigured: false },
        { aiConfigured: false, spotlightAiConfigured: false },
      ),
    );

    await mountCompareWithSpots(3);
    const aiBtn = container.querySelector<HTMLButtonElement>('[data-testid="live-diff-ai-explain-btn"]')!;
    await act(async () => {
      aiBtn.click();
      await flushMicrotasks();
    });

    expect(aiBtn.getAttribute('aria-pressed')).toBe('true');
    expect(aiBtn.textContent).toBe('AI 讲解 · 点红框');
    expect(aiBtn.querySelector('[data-testid="live-diff-ai-progress"]')).toBeNull();
    expect(statusSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(3000);
      await flushMicrotasks();
    });
    expect(statusSpy).toHaveBeenCalledTimes(1);

    // 场景 B：退出后模拟 preloadAi 直接返回 skipped + ai-not-configured
    await act(async () => {
      aiBtn.click();
    });
    preloadSpy.mockResolvedValueOnce({
      ok: true,
      status: 'skipped',
      reason: 'ai-not-configured',
    });
    statusSpy.mockClear();

    await act(async () => {
      aiBtn.click();
      await flushMicrotasks();
    });

    expect(aiBtn.textContent).toBe('AI 讲解 · 点红框');
    expect(aiBtn.querySelector('[data-testid="live-diff-ai-progress"]')).toBeNull();
    expect(statusSpy).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(2000);
      await flushMicrotasks();
    });
    expect(statusSpy).not.toHaveBeenCalled();
  });

  it('进度未满时点击未就绪红框弹出「优先为你解读 #3…」并流式吐字且推进按钮计数、不中断批量轮询；点击已就绪红框秒开', async () => {
    vi.useFakeTimers();

    vi.spyOn(api, 'preloadAi').mockResolvedValue({
      ok: true,
      status: 'in-flight',
      totalCount: 4,
      cachedCount: 1,
    });
    const statusSpy = vi
      .spyOn(api, 'getAiPreloadStatus')
      .mockResolvedValueOnce(
        makeStatusResponse({
          phase: 'streaming',
          totalCount: 4,
          readyCount: 1,
          inFlight: true,
          readySpotIds: [1],
          activeSpotId: 2,
        }),
      )
      .mockResolvedValueOnce(
        makeStatusResponse({
          phase: 'streaming',
          totalCount: 4,
          readyCount: 3,
          inFlight: true,
          readySpotIds: [1, 2, 3],
          activeSpotId: 4,
        }),
      )
      .mockResolvedValueOnce(
        makeStatusResponse({
          phase: 'done',
          totalCount: 4,
          readyCount: 4,
          inFlight: false,
          readySpotIds: [1, 2, 3, 4],
        }),
      );

    let spot3Handlers: Parameters<typeof api.streamSpotlightExplain>[1] | undefined;
    let resolveSpot3!: (res: SpotlightExplainResponse) => void;
    const streamSpy = vi
      .spyOn(api, 'streamSpotlightExplain')
      .mockImplementation((payload, handlers) => {
        if (payload.spotId === 3) {
          spot3Handlers = handlers;
          return new Promise<SpotlightExplainResponse>((resolve) => {
            resolveSpot3 = resolve;
          });
        }
        const cachedResp = makeExplainResponse({
          spotId: payload.spotId,
          title: `红框 #${payload.spotId} 秒开解读`,
          summary: `已就绪缓存秒开 #${payload.spotId}`,
          cached: true,
        });
        handlers?.onDone?.(cachedResp, true);
        return Promise.resolve(cachedResp);
      });

    const { winB } = await mountCompareWithSpots(4);
    const aiBtn = container.querySelector<HTMLButtonElement>('[data-testid="live-diff-ai-explain-btn"]')!;
    await act(async () => {
      aiBtn.click();
      await flushMicrotasks();
    });
    expect(aiBtn.textContent).toContain('AI 讲解 · 1/4');

    // 1. 点击未就绪红框 #3 -> 展示「优先为你解读 #3…」高优插队态并流式吐字
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:spotlight-click',
            id: 3,
            rect: { left: 40, top: 200, width: 220, height: 32 },
            clientX: 100,
            clientY: 210,
          },
        }),
      );
    });

    await act(async () => {
      spot3Handlers?.onStatus?.('优先为你解读 #3…');
    });
    const statusBadge = document.body.querySelector('[data-testid="spotlight-stream-status"]')!;
    expect(statusBadge.textContent).toContain('优先为你解读 #3…');
    expect(statusBadge.getAttribute('data-stream-kind')).toBe('priority');
    expect(document.body.querySelector('[data-testid="spotlight-explain-loading"]')?.textContent).toContain(
      '优先解读',
    );

    await act(async () => {
      spot3Handlers?.onDelta?.('{"title":"插队红框 #3 标题","summary":"优先流式吐出文案');
    });
    expect(document.body.querySelector('[data-testid="spotlight-explain-streaming"]')?.textContent).toContain(
      '优先流式吐出文案',
    );

    const spot3Final = makeExplainResponse({
      spotId: 3,
      title: '插队红框 #3 标题',
      summary: '优先流式吐出文案完成',
    });
    await act(async () => {
      spot3Handlers?.onDone?.(spot3Final, false);
      resolveSpot3(spot3Final);
      await flushMicrotasks();
    });

    // 插队完成后按钮进度立刻由 1/4 推进到 2/4，且不中断后续批量轮询
    expect(aiBtn.textContent).toContain('AI 讲解 · 2/4');

    await act(async () => {
      vi.advanceTimersByTime(650);
      await flushMicrotasks();
    });
    expect(statusSpy).toHaveBeenCalledTimes(2);
    expect(aiBtn.textContent).toContain('AI 讲解 · 3/4');

    // 2. 点击已就绪红框 #1 -> 秒开并写入前端内存缓存，再次点击不再发网络请求
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:spotlight-click',
            id: 1,
            rect: { left: 40, top: 40, width: 220, height: 32 },
            clientX: 100,
            clientY: 50,
          },
        }),
      );
      await flushMicrotasks();
    });
    expect(document.body.querySelector('[data-testid="spotlight-explain-popover"]')?.textContent).toContain(
      '红框 #1 秒开解读',
    );
    expect(document.body.querySelector('[data-testid="spotlight-explain-popover"]')?.textContent).toContain(
      '已缓存',
    );
    expect(streamSpy).toHaveBeenCalledTimes(2);

    // 再次点击 #3 命中前端本地缓存，零新增请求
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:spotlight-click',
            id: 3,
            rect: { left: 40, top: 200, width: 220, height: 32 },
            clientX: 100,
            clientY: 210,
          },
        }),
      );
    });
    expect(streamSpy).toHaveBeenCalledTimes(2);
    expect(document.body.querySelector('[data-testid="spotlight-explain-popover"]')?.textContent).toContain(
      '优先流式吐出文案完成',
    );
  });

  it('切换路由或切换分支自动重置进度、停止轮询并携带 includeForeground: true 取消旧前台批量任务', async () => {
    vi.useFakeTimers();

    const preloadSpy = vi.spyOn(api, 'preloadAi').mockResolvedValue({
      ok: true,
      status: 'started',
      totalCount: 5,
      cachedCount: 0,
    });
    const statusSpy = vi.spyOn(api, 'getAiPreloadStatus').mockResolvedValue(
      makeStatusResponse({
        phase: 'streaming',
        totalCount: 5,
        readyCount: 2,
        inFlight: true,
        readySpotIds: [1, 2],
      }),
    );

    const { props } = await mountCompareWithSpots(5);
    const aiBtn = container.querySelector<HTMLButtonElement>('[data-testid="live-diff-ai-explain-btn"]')!;
    await act(async () => {
      aiBtn.click();
      await flushMicrotasks();
    });

    expect(aiBtn.textContent).toContain('AI 讲解 · 2/5');
    expect(statusSpy).toHaveBeenCalledTimes(1);
    const startedScope = (preloadSpy.mock.calls[0][0] as { scopeKey?: string }).scopeKey;

    // 1. 切换路由 -> 重置进度、停止轮询并 cancel(includeForeground: true)
    await act(async () => {
      root.render(<CompareStage {...props} route="/settings" />);
      await flushMicrotasks();
    });
    expect(preloadSpy).toHaveBeenCalledWith({
      kind: 'cancel',
      scopeKey: startedScope,
      includeForeground: true,
    });
    expect(container.querySelector('[data-testid="live-diff-ai-progress"]')).toBeNull();

    const callsAfterRouteSwitch = statusSpy.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(2000);
      await flushMicrotasks();
    });
    expect(statusSpy).toHaveBeenCalledTimes(callsAfterRouteSwitch);

    // 2. 切回新分支前先重新推入 DOM 快照启动新一轮，随后切换 targetRef 分支验证同样重置并取消
    const iframes = container.querySelectorAll('iframe');
    const winA = iframes[0].contentWindow!;
    const winB = iframes[1].contentWindow!;
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: {
            __bl: true,
            slot: 'a',
            type: 'bl:dom-snapshot',
            route: '/settings',
            isLoginLike: false,
            scrollHeight: 900,
            items: [{ idx: 0, tag: 'H1', text: '旧设置页', x: 20, y: 20, w: 120, h: 32, bg: '', color: '' }],
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:dom-snapshot',
            route: '/settings',
            isLoginLike: false,
            scrollHeight: 900,
            items: [{ idx: 0, tag: 'H1', text: '新设置页', x: 20, y: 20, w: 120, h: 32, bg: '', color: '' }],
          },
        }),
      );
      await flushMicrotasks();
    });

    const settingsScopeCall = preloadSpy.mock.calls.find(
      ([req]) => req.kind === 'spotlight-batch' && req.route === '/settings',
    );
    expect(settingsScopeCall).toBeDefined();
    const settingsScopeKey = (settingsScopeCall![0] as { scopeKey?: string }).scopeKey;

    await act(async () => {
      root.render(<CompareStage {...props} route="/settings" targetRef="feat/other" />);
      await flushMicrotasks();
    });

    expect(preloadSpy).toHaveBeenCalledWith({
      kind: 'cancel',
      scopeKey: settingsScopeKey,
      includeForeground: true,
    });
    const callsAfterBranchSwitch = statusSpy.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(2000);
      await flushMicrotasks();
    });
    expect(statusSpy).toHaveBeenCalledTimes(callsAfterBranchSwitch);
  });

  it('preparing 阶段展示「AI 讲解 · 0/N」与流光；单纯退出按钮停止轮询但不浪费同页预热，离场时再干净释放前台任务', async () => {
    vi.useFakeTimers();

    const preloadSpy = vi.spyOn(api, 'preloadAi').mockResolvedValue({
      ok: true,
      status: 'started',
      totalCount: 6,
      cachedCount: 0,
    });
    const statusSpy = vi.spyOn(api, 'getAiPreloadStatus').mockResolvedValue(
      makeStatusResponse({
        phase: 'preparing',
        totalCount: 6,
        readyCount: 0,
        inFlight: true,
        readySpotIds: [],
      }),
    );

    const { props } = await mountCompareWithSpots(6);
    const aiBtn = container.querySelector<HTMLButtonElement>('[data-testid="live-diff-ai-explain-btn"]')!;
    await act(async () => {
      aiBtn.click();
      await flushMicrotasks();
    });

    expect(aiBtn.getAttribute('data-batch-phase')).toBe('preparing');
    expect(aiBtn.textContent).toContain('AI 讲解 · 0/6');
    expect(
      aiBtn.querySelector('[data-testid="live-diff-ai-progress"]')?.getAttribute('data-indeterminate'),
    ).toBe('true');

    const startedScope = (preloadSpy.mock.calls[0][0] as { scopeKey?: string }).scopeKey;
    const pollsBeforeToggleOff = statusSpy.mock.calls.length;

    // 单纯点击按钮退出 AI 讲解：停止轮询且不发 cancel(includeForeground: true)
    await act(async () => {
      aiBtn.click();
      await flushMicrotasks();
    });
    expect(aiBtn.getAttribute('aria-pressed')).toBe('false');
    expect(aiBtn.querySelector('[data-testid="live-diff-ai-progress"]')).toBeNull();
    expect(preloadSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'cancel', includeForeground: true }),
    );

    await act(async () => {
      vi.advanceTimersByTime(2000);
      await flushMicrotasks();
    });
    expect(statusSpy).toHaveBeenCalledTimes(pollsBeforeToggleOff);

    // 离开 Compare 页面（active=false）才释放该 scopeKey 的前台任务
    await act(async () => {
      root.render(<CompareStage {...props} active={false} />);
      await flushMicrotasks();
    });
    expect(preloadSpy).toHaveBeenCalledWith({
      kind: 'cancel',
      scopeKey: startedScope,
      includeForeground: true,
    });
  });

  it('SpotlightExplainPopover / CodeDiffStage / PlainDiffSummaryView / PrDraftModal 均清晰呈现思考阶段与插队状态并在吐字后平滑衔接', async () => {
    // 1. SpotlightExplainPopover：思考阶段（已思考 120 字）→ 插队优先解读 #3 → 吐出正文平滑转入 streaming
    const baseExplain: ActiveSpotlightExplain = {
      spot: { id: 3, kind: 'changed', label: '提交按钮', y: 120 },
      sideClicked: 'b',
      anchorRect: { left: 120, top: 120, width: 140, height: 40 },
      loading: true,
      streaming: true,
      streamStatus: 'AI 正在思考中（已思考 120 字）…',
      partial: null,
      error: null,
      data: null,
    };

    await act(async () => {
      root.render(
        <SpotlightExplainPopover
          activeExplain={baseExplain}
          baseLabel="main"
          targetLabel="feat/req044"
          totalDiffs={5}
          currentIdx={2}
          onClose={vi.fn()}
          onNavigate={vi.fn()}
          onRetry={vi.fn()}
        />,
      );
    });

    const thinkingMeta = document.body.querySelector('[data-testid="spotlight-stream-status"]')!;
    expect(thinkingMeta.getAttribute('data-stream-kind')).toBe('thinking');
    expect(thinkingMeta.textContent).toContain('AI 正在思考中（已思考 120 字）…');
    expect(document.body.querySelector('[data-testid="spotlight-explain-loading"]')?.textContent).toContain(
      'AI 正在思考中（已思考 120 字）…',
    );

    // 切换为优先为你解读 #3…
    await act(async () => {
      root.render(
        <SpotlightExplainPopover
          activeExplain={{ ...baseExplain, streamStatus: '优先为你解读 #3…' }}
          baseLabel="main"
          targetLabel="feat/req044"
          totalDiffs={5}
          currentIdx={2}
          onClose={vi.fn()}
          onNavigate={vi.fn()}
          onRetry={vi.fn()}
        />,
      );
    });
    expect(
      document.body.querySelector('[data-testid="spotlight-stream-status"]')?.getAttribute('data-stream-kind'),
    ).toBe('priority');
    expect(document.body.querySelector('[data-testid="spotlight-explain-loading"]')?.textContent).toContain(
      '优先为你解读 #3…',
    );

    // 吐出首个正文 JSON 字段后平滑切入 streaming 逐字渲染
    await act(async () => {
      root.render(
        <SpotlightExplainPopover
          activeExplain={{
            ...baseExplain,
            streamStatus: 'AI 正在思考中（已思考 120 字）…',
            partial: { title: '主按钮文案更新', summary: '按钮文案从提交改为确认保存' },
          }}
          baseLabel="main"
          targetLabel="feat/req044"
          totalDiffs={5}
          currentIdx={2}
          onClose={vi.fn()}
          onNavigate={vi.fn()}
          onRetry={vi.fn()}
        />,
      );
    });
    expect(document.body.querySelector('[data-testid="spotlight-explain-streaming"]')?.textContent).toContain(
      '按钮文案从提交改为确认保存',
    );
    expect(
      document.body.querySelector('[data-testid="spotlight-stream-status"]')?.getAttribute('data-stream-kind'),
    ).toBe('streaming');

    // 2. CodeDiffStage + PlainDiffSummaryView：实时呈现「AI 正在思考中（已思考 120 字）…」
    window.localStorage.setItem(CODE_DIFF_MODE_STORAGE_KEY, 'plain');
    vi.spyOn(api, 'getBranchDiff').mockResolvedValue({
      baseRef: 'main',
      targetRef: 'feat/req044',
      files: [
        { path: 'server/ai/providers.ts', status: 'M', additions: 12, deletions: 2, isFrontend: false, category: 'backend' },
      ],
      selectedFile: 'server/ai/providers.ts',
      patch: 'diff --git a/server/ai/providers.ts b/server/ai/providers.ts\n@@ -1,1 +1,2 @@\n+const thinking = true;',
      truncated: false,
    });
    let diffHandlers: Parameters<typeof api.streamBranchDiffExplain>[1] | undefined;
    vi.spyOn(api, 'streamBranchDiffExplain').mockImplementation((_p, handlers) => {
      diffHandlers = handlers;
      return new Promise<DiffExplanationResult>(() => {});
    });

    await act(async () => {
      root.render(<CodeDiffStage baseRef="main" targetRef="feat/req044" />);
      await flushMicrotasks();
    });

    await act(async () => {
      diffHandlers?.onStatus?.('AI 正在思考中（已思考 120 字）…');
    });
    const codeTopStatus = container.querySelector('[data-testid="codediff-stream-status"]')!;
    expect(codeTopStatus.getAttribute('data-stream-kind')).toBe('thinking');
    expect(codeTopStatus.textContent).toContain('AI 正在思考中（已思考 120 字）…');
    expect(container.querySelector('[data-testid="plain-summary-loading"]')?.textContent).toContain(
      'AI 正在思考中（已思考 120 字）…',
    );

    // 切至三栏代码模式，右侧加载区同样可见实时思考状态
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-diff-display="code"]')!.click();
    });
    expect(container.querySelector('[data-testid="codediff-explain-loading"]')?.textContent).toContain(
      'AI 正在思考中（已思考 120 字）…',
    );

    // 3. PrDraftModal：后台补齐流收到思考状态即时可见
    const pendingDraft: PrDraftResult = {
      title: 'feat/req044 → main',
      markdown: '# feat/req044 → main\n\n基础草稿',
      baseRef: 'main',
      targetRef: 'feat/req044',
      changedFiles: [],
      assets: [],
      aiExplainStatus: 'pending',
      aiPending: true,
      createdAt: '2026-12-01T00:00:00Z',
    };
    vi.spyOn(api, 'generatePrDraft').mockResolvedValue(pendingDraft);
    let prHandlers: Parameters<typeof api.streamBranchDiffExplain>[1] | undefined;
    vi.spyOn(api, 'streamBranchDiffExplain').mockImplementation((_p, handlers) => {
      prHandlers = handlers;
      return new Promise<DiffExplanationResult>(() => {});
    });

    useTaskStore.getState().openPrDraft({ baseRef: 'main', targetRef: 'feat/req044' });
    await act(async () => {
      root.render(<PrDraftModalHost />);
      await flushMicrotasks();
    });
    await act(async () => {
      prHandlers?.onStatus?.('AI 正在思考中（已思考 120 字）…');
    });
    const prBanner = container.querySelector('[data-testid="pr-draft-ai-pending-banner"]')!;
    expect(prBanner.getAttribute('data-stream-kind')).toBe('thinking');
    expect(prBanner.textContent).toContain('AI 正在思考中（已思考 120 字）…');
  });

  it('CSS 静态契约：完整覆盖 4 套主题、DSH 800px、等宽数字 tabular-nums、冰川流光与 prefers-reduced-motion 降级', () => {
    const cssPath = path.resolve(__dirname, '../../styles/features/compare.css');
    const cssText = fs.readFileSync(cssPath, 'utf8');

    expect(cssText).toContain('@keyframes bl-ai-explain-shimmer');
    expect(cssText).toContain('font-variant-numeric: tabular-nums');
    expect(cssText).toMatch(/\[data-theme="dark"\]\s+\.bl-ai-explain-toggle\[data-active="true"\]\[data-batch-phase="thinking"\]/);
    expect(cssText).toMatch(/\[data-style="glass"\]\s+\.bl-ai-explain-toggle\[data-active="true"\]\[data-batch-phase="streaming"\]/);
    expect(cssText).toMatch(/\[data-style="glass"\]\[data-theme="dark"\]\s+\.bl-ai-explain-toggle\[data-active="true"\]\[data-batch-phase="streaming"\]/);
    expect(cssText).toMatch(/\[data-host="harness-panel"\]\s+\.bl-ai-explain-toggle/);
    expect(cssText).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.bl-ai-explain-progress\[data-indeterminate="true"\]/);
  });
});
