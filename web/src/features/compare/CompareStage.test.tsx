// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { Profiler, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { VIEWPORT_PRESETS, useUiStore } from '../../stores';
import type { BranchNode, PreviewInstance } from '../../types';
import { CompareStage } from './CompareStage';
import { SplitView } from './views/SplitView';
import { computeStageLayout } from './views/stageLayout';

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
    changedFilesCount: 0,
    changedFrontendFilesCount: 0,
    changedFiles: [],
    recentCommits: [],
  };
}

function makeInstance(ref: string, status: PreviewInstance['status'], previewUrl: string | null): PreviewInstance {
  return {
    id: ref,
    ref,
    sha: `${ref}-sha`,
    label: ref,
    status,
    statusMessage: status === 'ready' ? '就绪' : '启动中',
    upstreamPort: status === 'ready' ? 4410 : null,
    proxyPort: status === 'ready' ? 4411 : null,
    previewUrl,
    worktreePath: null,
    startedAt: 1,
    lastUsedAt: 1,
    logs: [],
  };
}

function findButton(container: HTMLElement, text: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.trim() === text);
  if (!btn) throw new Error(`Button not found: ${text}`);
  return btn;
}

describe('CompareStage iframe 常驻不重挂载与隐藏态惰性化', () => {
  let container: HTMLDivElement;
  let root: Root;

  const baseProps = {
    branches: [makeBranch('main', true), makeBranch('feat-a')],
    baseRef: 'main',
    targetRef: 'feat-a',
    route: '/',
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
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('在 5 种视图模式之间切换及按住/松开 Space 闪看原版时，两个 iframe DOM 引用始终保持不变', async () => {
    const instances: Record<string, PreviewInstance> = {
      main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
      'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
    };

    await act(async () => {
      root.render(<CompareStage {...baseProps} instances={instances} />);
    });

    const initialIframes = container.querySelectorAll('iframe');
    expect(initialIframes).toHaveLength(2);
    const iframeA = initialIframes[0];
    const iframeB = initialIframes[1];

    // 依次切换全部 5 种视图模式
    for (const label of ['卷帘', '差异', '叠图', '独览', '并排']) {
      await act(async () => {
        findButton(container, label).click();
      });
      const current = container.querySelectorAll('iframe');
      expect(current).toHaveLength(2);
      expect(current[0]).toBe(iframeA);
      expect(current[1]).toBe(iframeB);
    }

    // 聚焦到 iframeB 后按住 Space，验证 iframeB 被 blur、设为惰性且 DOM 引用不变
    const blurSpyB = vi.spyOn(iframeB, 'blur');
    iframeB.focus();
    expect(document.activeElement).toBe(iframeB);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
    });

    let current = container.querySelectorAll('iframe');
    expect(current[0]).toBe(iframeA);
    expect(current[1]).toBe(iframeB);
    expect(blurSpyB).toHaveBeenCalled();
    expect(iframeB.getAttribute('aria-hidden')).toBe('true');
    expect(iframeB.tabIndex).toBe(-1);
    expect(iframeB.style.pointerEvents).toBe('none');
    expect(iframeA.getAttribute('aria-hidden')).toBeNull();

    // 松开 Space 恢复，DOM 引用仍不变且惰性属性清除
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
    });
    current = container.querySelectorAll('iframe');
    expect(current[0]).toBe(iframeA);
    expect(current[1]).toBe(iframeB);
    expect(iframeB.getAttribute('aria-hidden')).toBeNull();
    expect(iframeB.style.pointerEvents).toBe('');
  });

  it('单侧未就绪到就绪过渡（含并排与卷帘模式）期间，已就绪侧 iframe DOM 引用保持不变且待就绪隐藏态为惰性', async () => {
    const pendingInstances: Record<string, PreviewInstance> = {
      main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
      'feat-a': makeInstance('feat-a', 'starting', null),
    };

    await act(async () => {
      root.render(<CompareStage {...baseProps} instances={pendingInstances} />);
    });

    const iframeAInitial = container.querySelector('iframe');
    expect(iframeAInitial).not.toBeNull();

    // 切到卷帘（此时 B 未就绪，A 处于 overlayPending 隐藏态，但 DOM 节点保留且呈惰性）
    await act(async () => {
      findButton(container, '卷帘').click();
    });
    const iframeAPending = container.querySelector('iframe');
    expect(iframeAPending).toBe(iframeAInitial);
    expect(iframeAPending?.getAttribute('aria-hidden')).toBe('true');
    expect(iframeAPending?.tabIndex).toBe(-1);
    expect(iframeAPending?.style.pointerEvents).toBe('none');

    // B 变为就绪：A 仍为同一 DOM 实例、解除惰性，且 B 挂载完成
    const readyInstances: Record<string, PreviewInstance> = {
      main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
      'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
    };
    await act(async () => {
      root.render(<CompareStage {...baseProps} instances={readyInstances} />);
    });

    const readyIframes = container.querySelectorAll('iframe');
    expect(readyIframes).toHaveLength(2);
    expect(readyIframes[0]).toBe(iframeAInitial);
    expect(readyIframes[0].getAttribute('aria-hidden')).toBeNull();
    expect(readyIframes[0].style.pointerEvents).toBe('');
  });

  it('独览模式下隐藏的 A 侧 iframe 保持惰性：不抢焦点、不触发滚动/路由同步或聚光灯副作用', async () => {
    const instances: Record<string, PreviewInstance> = {
      main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
      'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
    };

    await act(async () => {
      root.render(<CompareStage {...baseProps} instances={instances} />);
    });

    const [iframeA, iframeB] = Array.from(container.querySelectorAll('iframe'));
    const winA = iframeA.contentWindow!;
    const winB = iframeB.contentWindow!;
    const postA = vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
    const postB = vi.spyOn(winB, 'postMessage').mockImplementation(() => {});
    const originA = 'http://127.0.0.1:4411';
    const originB = 'http://127.0.0.1:4412';

    const blurSpyA = vi.spyOn(iframeA, 'blur');
    iframeA.focus();

    await act(async () => {
      findButton(container, '独览').click();
    });

    // A 侧惰性属性与 blur
    expect(blurSpyA).toHaveBeenCalled();
    expect(iframeA.getAttribute('aria-hidden')).toBe('true');
    expect(iframeA.tabIndex).toBe(-1);
    expect(iframeA.style.pointerEvents).toBe('none');
    expect(iframeB.getAttribute('aria-hidden')).toBeNull();

    postA.mockClear();
    postB.mockClear();

    // 隐藏的 A 侧上报 scroll、route、dom-snapshot，以及 B 侧上报 scroll/route：均不得产生同步或聚光灯副作用
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: { __bl: true, slot: 'a', type: 'bl:scroll', x: 0, y: 200 },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: { __bl: true, slot: 'a', type: 'bl:route', route: '/other' },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: { __bl: true, slot: 'b', type: 'bl:scroll', x: 0, y: 300 },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: { __bl: true, slot: 'b', type: 'bl:route', route: '/next' },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: {
            __bl: true,
            slot: 'a',
            type: 'bl:dom-snapshot',
            route: '/',
            isLoginLike: false,
            scrollHeight: 900,
            items: [{ idx: 0, tag: 'H1', text: '旧标题', x: 10, y: 10, w: 100, h: 30, bg: '', color: '' }],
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
            route: '/',
            isLoginLike: false,
            scrollHeight: 900,
            items: [{ idx: 0, tag: 'H1', text: '新标题', x: 10, y: 10, w: 100, h: 30, bg: '', color: '' }],
          },
        }),
      );
    });

    // 无滚动/导航转发，也无非空 bl:highlight 推送
    expect(postA).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'bl:scroll' }), expect.anything());
    expect(postB).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'bl:scroll' }), expect.anything());
    expect(postA).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'bl:navigate' }), expect.anything());
    expect(postB).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'bl:navigate' }), expect.anything());
    const hasNonEmptyHighlight = (spy: { mock: { calls: unknown[][] } }) =>
      spy.mock.calls.some(([msg]) => {
        const payload = msg as { type?: string; highlights?: unknown[] } | undefined;
        return payload?.type === 'bl:highlight' && Array.isArray(payload.highlights) && payload.highlights.length > 0;
      });
    expect(hasNonEmptyHighlight(postA)).toBe(false);
    expect(hasNonEmptyHighlight(postB)).toBe(false);
    expect(container.textContent).not.toContain('发现 1 处页面差异');

    // 切回并排模式后，滚动同步与差异聚光灯恢复正常工作，且 postMessage 使用精确 targetOrigin（绝非 '*'）
    await act(async () => {
      findButton(container, '并排').click();
    });
    postA.mockClear();
    postB.mockClear();
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: { __bl: true, slot: 'a', type: 'bl:scroll', x: 0, y: 420 },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: {
            __bl: true,
            slot: 'a',
            type: 'bl:dom-snapshot',
            route: '/',
            isLoginLike: false,
            scrollHeight: 900,
            items: [{ idx: 0, tag: 'H1', text: '旧标题', x: 10, y: 10, w: 100, h: 30, bg: '', color: '' }],
          },
        }),
      );
    });
    expect(postB).toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:scroll', x: 0, y: 420 }, originB);
    expect(postA).toHaveBeenCalledWith(
      { __bl_cmd: true, type: 'bl:highlight', highlights: [{ id: 1, idx: 0 }], activeId: 1 },
      originA,
    );
    expect(postB).toHaveBeenCalledWith(
      { __bl_cmd: true, type: 'bl:highlight', highlights: [{ id: 1, idx: 0 }], activeId: 1 },
      originB,
    );
    expect(container.textContent).toContain('发现 1 处页面差异');

    // 再切回独览模式时，双侧清空高亮且隐藏聚光灯入口
    postA.mockClear();
    postB.mockClear();
    await act(async () => {
      findButton(container, '独览').click();
    });
    expect(postA).toHaveBeenCalledWith(
      { __bl_cmd: true, type: 'bl:highlight', highlights: [], activeId: null },
      originA,
    );
    expect(postB).toHaveBeenCalledWith(
      { __bl_cmd: true, type: 'bl:highlight', highlights: [], activeId: null },
      originB,
    );
    expect(hasNonEmptyHighlight(postA)).toBe(false);
    expect(hasNonEmptyHighlight(postB)).toBe(false);
    expect(container.textContent).not.toContain('发现 1 处页面差异');
  });

  it('伪造来源、slot 不一致或 origin 不匹配的 postMessage 会被所有监听方丢弃且绝不写入会话', async () => {
    const saveSpy = vi.spyOn(api, 'saveRepoSession');
    const instances: Record<string, PreviewInstance> = {
      main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
      'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
    };

    await act(async () => {
      root.render(<CompareStage {...baseProps} instances={instances} />);
    });

    const [iframeA, iframeB] = Array.from(container.querySelectorAll('iframe'));
    const winA = iframeA.contentWindow!;
    const winB = iframeB.contentWindow!;
    const postA = vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
    const postB = vi.spyOn(winB, 'postMessage').mockImplementation(() => {});
    postA.mockClear();
    postB.mockClear();

    const rogueIframe = document.createElement('iframe');
    document.body.appendChild(rogueIframe);
    const rogueWin = rogueIframe.contentWindow!;

    try {
      await act(async () => {
        // 1. 伪造来源（其他 window）发送 scroll、dom-snapshot、storage
        window.dispatchEvent(
          new MessageEvent('message', {
            source: rogueWin,
            origin: 'http://127.0.0.1:4411',
            data: { __bl: true, slot: 'a', type: 'bl:scroll', x: 0, y: 500 },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            source: rogueWin,
            origin: 'http://127.0.0.1:4411',
            data: {
              __bl: true,
              slot: 'a',
              type: 'bl:storage',
              localStorage: { token: 'rogue' },
              sessionStorage: {},
            },
          }),
        );

        // 2. source（winB）与声明的 slot（'a'）不一致
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winB,
            origin: 'http://127.0.0.1:4412',
            data: { __bl: true, slot: 'a', type: 'bl:scroll', x: 0, y: 600 },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winB,
            origin: 'http://127.0.0.1:4412',
            data: {
              __bl: true,
              slot: 'a',
              type: 'bl:storage',
              localStorage: { token: 'mismatch' },
              sessionStorage: {},
            },
          }),
        );

        // 3. origin 不匹配
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winA,
            origin: 'https://evil.example',
            data: {
              __bl: true,
              slot: 'a',
              type: 'bl:storage',
              localStorage: { token: 'bad-origin' },
              sessionStorage: {},
            },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winA,
            origin: 'http://127.0.0.1:4412',
            data: {
              __bl: true,
              slot: 'a',
              type: 'bl:dom-snapshot',
              route: '/',
              isLoginLike: false,
              scrollHeight: 900,
              items: [{ idx: 0, tag: 'H1', text: '伪造标题', x: 0, y: 0, w: 100, h: 30, bg: '', color: '' }],
            },
          }),
        );
      });

      expect(saveSpy).not.toHaveBeenCalled();
      expect(postA).not.toHaveBeenCalled();
      expect(postB).not.toHaveBeenCalled();
      expect(container.textContent).not.toContain('发现 1 处页面差异');
    } finally {
      rogueIframe.remove();
    }
  });

  it('REQ-010: ?host=harness-panel 默认采用独览（single）视图，browser 宿主保持并排（split），且仍可手动切换', async () => {
    const instances: Record<string, PreviewInstance> = {
      main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
      'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
    };

    try {
      // 1. browser 宿主保持默认 split
      window.history.replaceState({}, '', '/?host=browser');
      await act(async () => {
        root.render(<CompareStage {...baseProps} instances={instances} />);
      });
      expect(
        container.querySelector('[data-compare-view-mode]')?.getAttribute('data-compare-view-mode'),
      ).toBe('split');

      // 2. 重新挂载在 harness-panel 宿主下，默认进入 single（独览）
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      window.history.replaceState({}, '', '/?host=harness-panel');
      await act(async () => {
        root.render(<CompareStage {...baseProps} instances={instances} />);
      });
      expect(
        container.querySelector('[data-compare-view-mode]')?.getAttribute('data-compare-view-mode'),
      ).toBe('single');

      // 3. 用户仍可手动切换至并排（split）
      await act(async () => {
        findButton(container, '并排').click();
      });
      expect(
        container.querySelector('[data-compare-view-mode]')?.getAttribute('data-compare-view-mode'),
      ).toBe('split');
      expect(container.querySelector('.bl-split-grid')).not.toBeNull();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('BL-P1-03: 切换视图模式、切换视口或容器 ResizeObserver 尺寸变化时先清旧高亮并在防抖后重扫 DOM；blend 像素差异模式暂停高亮并在切回后自动恢复', async () => {
    vi.useFakeTimers();
    const originalResizeObserver = globalThis.ResizeObserver;
    let resizeCb: ResizeObserverCallback | null = null;
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        resizeCb = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    try {
      const instances: Record<string, PreviewInstance> = {
        main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
        'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
      };

      await act(async () => {
        root.render(<CompareStage {...baseProps} instances={instances} />);
      });

      const [iframeA, iframeB] = Array.from(container.querySelectorAll('iframe'));
      const winA = iframeA.contentWindow!;
      const winB = iframeB.contentWindow!;
      const postA = vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
      const postB = vi.spyOn(winB, 'postMessage').mockImplementation(() => {});
      const originA = 'http://127.0.0.1:4411';
      const originB = 'http://127.0.0.1:4412';

      // 先推送双端 DOM 快照产生 1 处差异高亮
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winA,
            origin: originA,
            data: {
              __bl: true,
              slot: 'a',
              type: 'bl:dom-snapshot',
              route: '/',
              isLoginLike: false,
              scrollHeight: 900,
              items: [{ idx: 0, tag: 'H1', text: '旧标题', x: 10, y: 10, w: 100, h: 30, bg: '', color: '' }],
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
              route: '/',
              isLoginLike: false,
              scrollHeight: 900,
              items: [{ idx: 0, tag: 'H1', text: '新标题', x: 10, y: 10, w: 100, h: 30, bg: '', color: '' }],
            },
          }),
        );
      });
      expect(postA).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:highlight', highlights: [{ id: 1, idx: 0 }], activeId: 1 },
        originA,
      );

      // 1. 切到卷帘（slider）：先清旧高亮，120ms 防抖后发送 bl:scan-dom
      postA.mockClear();
      postB.mockClear();
      await act(async () => {
        findButton(container, '卷帘').click();
      });
      expect(postA).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:highlight', highlights: [], activeId: null },
        originA,
      );
      expect(postB).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:highlight', highlights: [], activeId: null },
        originB,
      );
      expect(postA).not.toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:scan-dom' }, originA);
      await act(async () => {
        vi.advanceTimersByTime(130);
      });
      expect(postA).toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:scan-dom' }, originA);
      expect(postB).toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:scan-dom' }, originB);

      // 2. 切换视口（auto → 1280 laptop 再到 768 tablet）：先清旧高亮，防抖后重扫
      postA.mockClear();
      postB.mockClear();
      await act(async () => {
        root.render(<CompareStage {...baseProps} instances={instances} viewport={VIEWPORT_PRESETS[3]} />);
      });
      expect(postA).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:highlight', highlights: [], activeId: null },
        originA,
      );
      await act(async () => {
        vi.advanceTimersByTime(130);
      });
      expect(postA).toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:scan-dom' }, originA);

      // 3. 容器 ResizeObserver 尺寸变更：清旧高亮并防抖重扫
      postA.mockClear();
      postB.mockClear();
      const stageBody = container.querySelector('.bl-compare-stage-body')!;
      await act(async () => {
        resizeCb?.(
          [{ target: stageBody, contentRect: { width: 1200, height: 700 } as DOMRectReadOnly } as ResizeObserverEntry],
          {} as ResizeObserver,
        );
        resizeCb?.(
          [{ target: stageBody, contentRect: { width: 960, height: 700 } as DOMRectReadOnly } as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });
      expect(postA).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:highlight', highlights: [], activeId: null },
        originA,
      );
      await act(async () => {
        vi.advanceTimersByTime(130);
      });
      expect(postA).toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:scan-dom' }, originA);

      // 4. 切到 blend（像素差异）：暂停推送高亮（清空红框），且不触发重扫；切回并排自动恢复高亮
      postA.mockClear();
      postB.mockClear();
      await act(async () => {
        findButton(container, '差异').click();
        vi.advanceTimersByTime(150);
      });
      expect(postA).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:highlight', highlights: [], activeId: null },
        originA,
      );
      expect(postA).not.toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:scan-dom' }, originA);

      postA.mockClear();
      postB.mockClear();
      await act(async () => {
        findButton(container, '并排').click();
      });
      expect(postA).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:highlight', highlights: [{ id: 1, idx: 0 }], activeId: 1 },
        originA,
      );
      expect(postB).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:highlight', highlights: [{ id: 1, idx: 0 }], activeId: 1 },
        originB,
      );
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
      vi.useRealTimers();
    }
  });

  it('预览启动失败态展示最多 3 行关键错误日志并支持一键打开项目启动命令设置', async () => {
    useUiStore.setState({ settingsOpen: false, settingsTab: 'ai' });
    const failedInstances: Record<string, PreviewInstance> = {
      main: {
        ...makeInstance('main', 'error', null),
        error: 'EADDRINUSE: port 5173 already in use',
        logs: [
          'booting vite...',
          'Error: missing script dev',
          'FATAL: exit code 1',
          'Error: cannot bind port',
        ],
      },
      'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
    };

    await act(async () => {
      root.render(<CompareStage {...baseProps} instances={failedInstances} />);
    });

    const errBox = container.querySelector('[data-testid="frame-error-lines"]');
    expect(errBox).not.toBeNull();
    expect(errBox?.children.length).toBeLessThanOrEqual(3);
    expect(errBox?.textContent).toContain('EADDRINUSE');

    const cfgBtn = findButton(container, '配置启动命令 →');
    await act(async () => {
      cfgBtn.click();
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('repo');
  });

  it('REQ-033 Sub-item A: 并排双栏按视口宽度决定左右/上下，harness-panel 与 < 1024px 保持左右双栏，单列退化严格收口至 <= 560px', async () => {
    // 1. SplitView 与 computeStageLayout（含 isOverlayPending）全部保持 grid-cols-2 与 min-w-0/min-h-0
    expect(SplitView.containerClass).toContain('grid-cols-2');
    expect(SplitView.containerClass).not.toContain('grid-cols-1');
    expect(SplitView.containerClass).not.toContain('lg:grid-cols-2');
    expect(SplitView.slotAClass).toContain('min-w-0');
    expect(SplitView.slotAClass).toContain('min-h-0');
    expect(SplitView.slotAClass).not.toContain('min-h-[260px]');
    expect(SplitView.slotBClass).toContain('min-w-0');
    expect(SplitView.slotBClass).toContain('min-h-0');
    expect(SplitView.slotBClass).not.toContain('min-h-[260px]');

    const splitLayout = computeStageLayout({
      viewMode: 'split',
      holdingOriginal: false,
      sliderPos: 50,
      opacity: 50,
      draggingSlider: false,
      viewport: VIEWPORT_PRESETS[0],
      baseUrl: 'http://127.0.0.1:4411',
      targetUrl: 'http://127.0.0.1:4412',
    });
    expect(splitLayout.canvasInnerClass).toContain('grid-cols-2');
    expect(splitLayout.canvasInnerClass).not.toContain('grid-cols-1');
    expect(splitLayout.canvasInnerClass).not.toContain('lg:grid-cols-2');

    const pendingOverlayLayout = computeStageLayout({
      viewMode: 'slider',
      holdingOriginal: false,
      sliderPos: 50,
      opacity: 50,
      draggingSlider: false,
      viewport: VIEWPORT_PRESETS[0],
      baseUrl: 'http://127.0.0.1:4411',
      targetUrl: null,
    });
    expect(pendingOverlayLayout.isOverlayPending).toBe(true);
    expect(pendingOverlayLayout.canvasInnerClass).toContain('grid-cols-2');
    expect(pendingOverlayLayout.canvasInnerClass).not.toContain('grid-cols-1');
    expect(pendingOverlayLayout.canvasInnerClass).not.toContain('lg:grid-cols-2');
    expect(pendingOverlayLayout.slotAClass).toContain('min-w-0');
    expect(pendingOverlayLayout.slotAClass).toContain('min-h-0');
    expect(pendingOverlayLayout.slotBClass).toContain('min-w-0');
    expect(pendingOverlayLayout.slotBClass).toContain('min-h-0');

    // 2. ?host=harness-panel 下手动点击「并排」渲染 .bl-split-grid 保持 grid-cols-2，且 SplitViewHeader 具备窄屏防挤压保护
    const instances: Record<string, PreviewInstance> = {
      main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
      'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
    };
    try {
      window.history.replaceState({}, '', '/?host=harness-panel');
      await act(async () => {
        root.render(<CompareStage {...baseProps} instances={instances} />);
      });
      await act(async () => {
        findButton(container, '并排').click();
      });

      const grid = container.querySelector('.bl-split-grid') as HTMLElement;
      expect(grid).not.toBeNull();
      expect(grid.className).toContain('grid-cols-2');
      expect(grid.className).not.toContain('grid-cols-1');
      expect(grid.className).not.toContain('lg:grid-cols-2');

      const slots = Array.from(container.querySelectorAll('.bl-split-slot')) as HTMLElement[];
      expect(slots).toHaveLength(2);
      for (const slot of slots) {
        expect(slot.className).toContain('min-w-0');
        expect(slot.className).toContain('min-h-0');
        expect(slot.className).not.toContain('min-h-[260px]');
      }

      const frameHeads = Array.from(container.querySelectorAll('.bl-frame-head'));
      expect(frameHeads).toHaveLength(2);
      for (const head of frameHeads) {
        expect(head.querySelector('span.truncate.min-w-0')).not.toBeNull();
        expect(head.querySelector('a.shrink-0')).not.toBeNull();
      }
    } finally {
      window.history.replaceState({}, '', '/');
    }

    // 3. 静态 CSS 契约门禁：compare.css 禁止 harness-panel 或 1023px 将并排压成 1fr，仅 <= 560px 退化为单列
    const cssPath = path.resolve(__dirname, '../../styles/features/compare.css');
    const cssText = fs.readFileSync(cssPath, 'utf8');

    expect(cssText).toMatch(/\.bl-split-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\);/);

    const harnessSplitBlock = cssText.match(/\[data-host="harness-panel"\]\s+\.bl-split-grid\s*\{[^}]*\}/)?.[0] ?? '';
    expect(harnessSplitBlock).not.toBe('');
    expect(harnessSplitBlock).not.toMatch(/grid-template-columns:\s*1fr/);
    expect(cssText).not.toMatch(/\[data-host="harness-panel"\]\s+\.bl-split-slot/);

    const media1023Block = cssText.match(/@media\s*\(max-width:\s*1023px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(media1023Block).not.toBe('');
    expect(media1023Block).not.toMatch(/grid-template-columns:\s*1fr/);

    const media560Block = cssText.match(/@media\s*\(max-width:\s*560px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(media560Block).toMatch(/\.bl-split-grid\s*\{[\s\S]*?grid-template-columns:\s*1fr;/);
    expect(media560Block).toMatch(/\.bl-split-slot\s*\{[\s\S]*?min-height:\s*240px;/);
  });

  it('REQ-033 Sub-item B & REQ-034: CompareToolbar 对称三栏固定双行结构，宽屏中轴正居中、5 模式切换 0px 位移且非视觉舞台收起第二行', async () => {
    const instances: Record<string, PreviewInstance> = {
      main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
      'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
    };
    const onCompareSurfaceChange = vi.fn();
    const onOpenPrDraft = vi.fn();

    await act(async () => {
      root.render(
        <CompareStage
          {...baseProps}
          instances={instances}
          compareSurface="visual"
          onCompareSurfaceChange={onCompareSurfaceChange}
          onOpenPrDraft={onOpenPrDraft}
        />,
      );
    });

    const primaryRow = container.querySelector('.bl-compare-toolbar-primary') as HTMLElement;
    const secondaryRow = container.querySelector('.bl-compare-toolbar-secondary') as HTMLElement;
    expect(primaryRow).not.toBeNull();
    expect(secondaryRow).not.toBeNull();
    expect(primaryRow.getAttribute('data-has-surface-tabs')).toBe('true');

    // 「导出 ▾」下拉触发器稳定留在第一行右槽
    const exportBtn = primaryRow.querySelector('[data-testid="export-menu-trigger"]') as HTMLButtonElement;
    expect(exportBtn).not.toBeNull();
    expect(exportBtn.classList.contains('bl-compare-export-btn')).toBe(true);
    expect(exportBtn.textContent).toContain('导出');

    // 依次切换 并排 → 卷帘 → 差异 → 叠图 → 独览：第二行始终保持三槽直系结构 [left, viewmodes, actions]
    for (const label of ['并排', '卷帘', '差异', '叠图', '独览']) {
      await act(async () => {
        findButton(container, label).click();
      });

      const leftSlot = secondaryRow.querySelector('.bl-compare-secondary-left') as HTMLElement;
      const viewModes = secondaryRow.querySelector('.bl-compare-viewmodes') as HTMLElement;
      const actions = secondaryRow.querySelector('.bl-compare-actions') as HTMLElement;

      expect(Array.from(secondaryRow.children)).toEqual([leftSlot, viewModes, actions]);

      const onionControl = container.querySelector('[data-testid="compare-onion-opacity"]');
      if (label === '叠图') {
        expect(onionControl).not.toBeNull();
        // 透叠滑块位于独立左槽 .bl-compare-secondary-left 内，不在 .bl-compare-actions 内
        expect(leftSlot.contains(onionControl)).toBe(true);
        expect(actions.contains(onionControl)).toBe(false);
      } else {
        expect(onionControl).toBeNull();
        // 非叠图模式下左槽仍以空占位保留，绝不改变中槽列索引
        expect(leftSlot.children).toHaveLength(0);
      }
    }

    // 静态 CSS 契约断言：对称三栏居中（>= 960px & >= 1320px）+ 800px 窄分屏兼容（<= 959px）+ 极窄屏回落（<= 680px）
    const cssPath = path.resolve(__dirname, '../../styles/features/compare.css');
    const cssText = fs.readFileSync(cssPath, 'utf8');

    expect(cssText).toMatch(
      /\.bl-compare-toolbar-secondary\s*\{[\s\S]*?display:\s*grid;[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\);/,
    );
    expect(cssText).toMatch(/\.bl-compare-viewmodes\s*\{[\s\S]*?justify-self:\s*center;/);

    const media1320Block = cssText.match(/@media\s*\(min-width:\s*1320px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(media1320Block).toMatch(
      /\.bl-compare-toolbar-primary\[data-has-surface-tabs="true"\]\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\);/,
    );
    expect(media1320Block).toMatch(/\.bl-surface-tabs\s*\{[\s\S]*?justify-self:\s*center;/);

    const media959Block = cssText.match(/@media\s*\(max-width:\s*959px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(media959Block).toMatch(
      /\.bl-compare-toolbar-secondary\s*\{[\s\S]*?grid-template-columns:\s*auto\s+auto\s+minmax\(0,\s*1fr\);/,
    );
    expect(media959Block).toMatch(/\.bl-compare-viewmodes\s*\{[\s\S]*?grid-column:\s*1;/);

    const media680Block = cssText.match(/@media\s*\(max-width:\s*680px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(media680Block).toMatch(/\.bl-compare-viewmodes\s*\{[\s\S]*?grid-column:\s*1\s*\/\s*-1;[\s\S]*?justify-self:\s*center;/);

    // 切至代码对比 / 响应式矩阵舞台时第二行完全收起，第一行保持干净单行
    for (const surface of ['code', 'matrix'] as const) {
      await act(async () => {
        root.render(
          <CompareStage
            {...baseProps}
            instances={instances}
            compareSurface={surface}
            onCompareSurfaceChange={onCompareSurfaceChange}
            onOpenPrDraft={onOpenPrDraft}
          />,
        );
      });
      expect(container.querySelector('.bl-compare-toolbar-primary')).not.toBeNull();
      expect(container.querySelector('.bl-compare-toolbar-secondary')).toBeNull();
    }
  });

  it('BL-QA-24 & BL-QA-30: .bl-frame 不硬编码白底避免深色玻璃透底，Space 闪看避开按钮/链接/对话框并在 window blur 自动复位', async () => {
    const cssPath = path.resolve(__dirname, '../../styles/features/compare.css');
    const cssText = fs.readFileSync(cssPath, 'utf8');
    const frameBlock = cssText.match(/\.bl-frame\s*\{[^}]*\}/)?.[0] ?? '';
    expect(frameBlock).toContain('background: var(--surface);');
    expect(frameBlock).not.toContain('#ffffff');
    expect(cssText).toMatch(/\.bl-frame-body,\s*\n\.bl-frame iframe\s*\{\s*background:\s*#ffffff;/);

    const instances: Record<string, PreviewInstance> = {
      main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
      'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
    };
    await act(async () => {
      root.render(<CompareStage {...baseProps} instances={instances} />);
    });

    // 1. 焦点在 button / a / [role="dialog"] 内按 Space 不拦截也不进入闪看原版
    const anyBtn = container.querySelector('button')!;
    anyBtn.focus();
    const btnEv = new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true });
    await act(async () => {
      anyBtn.dispatchEvent(btnEv);
    });
    expect(btnEv.defaultPrevented).toBe(false);
    expect(container.textContent).not.toContain('正在闪看原版');

    const link = document.createElement('a');
    link.href = '#test';
    container.appendChild(link);
    link.focus();
    const linkEv = new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true });
    await act(async () => {
      link.dispatchEvent(linkEv);
    });
    expect(linkEv.defaultPrevented).toBe(false);
    expect(container.textContent).not.toContain('正在闪看原版');
    link.remove();

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const dialogInner = document.createElement('div');
    dialogInner.tabIndex = 0;
    dialog.appendChild(dialogInner);
    document.body.appendChild(dialog);
    dialogInner.focus();
    const dialogEv = new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true });
    await act(async () => {
      dialogInner.dispatchEvent(dialogEv);
    });
    expect(dialogEv.defaultPrevented).toBe(false);
    expect(container.textContent).not.toContain('正在闪看原版');
    dialog.remove();

    // 2. 正常聚焦画布按住 Space 进入闪看原版，window blur 自动重置防止卡死
    const [, iframeB] = Array.from(container.querySelectorAll('iframe'));
    iframeB.focus();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true }));
    });
    expect(container.textContent).toContain('正在闪看原版');
    expect(iframeB.getAttribute('aria-hidden')).toBe('true');

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(container.textContent).not.toContain('正在闪看原版');
    expect(iframeB.getAttribute('aria-hidden')).toBeNull();
  });

  it('Phase 2 安全保活 5 大护栏: 非激活态强制双侧惰性、不劫持 Space、暂停 ResizeObserver 防 0×0 误扫、自动退出点选，恢复后防抖 rescanAll', async () => {
    vi.useFakeTimers();
    const originalResizeObserver = globalThis.ResizeObserver;
    let resizeCb: ResizeObserverCallback | null = null;
    let disconnectCount = 0;
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        resizeCb = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {
        disconnectCount += 1;
      }
    } as unknown as typeof ResizeObserver;

    try {
      const instances: Record<string, PreviewInstance> = {
        main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
        'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
      };

      await act(async () => {
        root.render(<CompareStage {...baseProps} active={true} instances={instances} />);
      });

      const [iframeA, iframeB] = Array.from(container.querySelectorAll('iframe'));
      const winA = iframeA.contentWindow!;
      const winB = iframeB.contentWindow!;
      const postA = vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
      const postB = vi.spyOn(winB, 'postMessage').mockImplementation(() => {});
      const blurSpyA = vi.spyOn(iframeA, 'blur');
      const originA = 'http://127.0.0.1:4411';
      const originB = 'http://127.0.0.1:4412';

      // 先开启点选模式并聚焦 iframeA
      const pickBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('点选元素'),
      ) as HTMLButtonElement;
      await act(async () => {
        pickBtn.click();
      });
      expect(container.textContent).toContain('点选模式已开启');
      iframeA.focus();

      postA.mockClear();
      postB.mockClear();
      const disconnectsBefore = disconnectCount;

      // 切换至非激活态（模拟切至 Annotate / Tree 等其他 ModeTab，CompareStage 后台保活）
      await act(async () => {
        root.render(<CompareStage {...baseProps} active={false} instances={instances} />);
      });

      // 护栏 1：双 iframe 保持同一 DOM 引用、全部设为惰性且已 blur
      const keptIframes = Array.from(container.querySelectorAll('iframe'));
      expect(keptIframes[0]).toBe(iframeA);
      expect(keptIframes[1]).toBe(iframeB);
      expect(blurSpyA).toHaveBeenCalled();
      expect(iframeA.getAttribute('aria-hidden')).toBe('true');
      expect(iframeB.getAttribute('aria-hidden')).toBe('true');
      expect(iframeA.tabIndex).toBe(-1);
      expect(iframeB.tabIndex).toBe(-1);
      expect(iframeA.style.pointerEvents).toBe('none');
      expect(iframeB.style.pointerEvents).toBe('none');

      // 护栏 4：非激活时自动调用 stopPicking() 并向双侧发送 bl:pick:stop（不再劫持 Escape）
      expect(container.textContent).not.toContain('点选模式已开启');
      expect(postA).toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:pick:stop' }, originA);
      expect(postB).toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:pick:stop' }, originB);
      const escEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      await act(async () => {
        window.dispatchEvent(escEv);
      });
      expect(escEv.defaultPrevented).toBe(false);

      // 护栏 2：非激活时绝不劫持全局 Space 快捷键（防止破坏 Annotate 按住 Space 闪看原图）
      const spaceEv = new KeyboardEvent('keydown', {
        code: 'Space',
        bubbles: true,
        cancelable: true,
      });
      await act(async () => {
        window.dispatchEvent(spaceEv);
      });
      expect(spaceEv.defaultPrevented).toBe(false);
      expect(container.textContent).not.toContain('正在闪看原版');

      // 护栏 3：ResizeObserver 已 disconnect，即使触发 0×0 假尺寸也不发送 bl:scan-dom
      expect(disconnectCount).toBeGreaterThan(disconnectsBefore);
      postA.mockClear();
      postB.mockClear();
      await act(async () => {
        resizeCb?.(
          [
            {
              target: container,
              contentRect: { width: 0, height: 0 } as DOMRectReadOnly,
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver,
        );
        vi.advanceTimersByTime(200);
      });
      expect(postA).not.toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:scan-dom' }, originA);
      expect(postB).not.toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:scan-dom' }, originB);

      // 护栏 5：回到激活态后解除惰性并在防抖后触发一次 rescanAll（bl:scan-dom）
      await act(async () => {
        root.render(<CompareStage {...baseProps} active={true} instances={instances} />);
      });
      expect(iframeA.getAttribute('aria-hidden')).toBeNull();
      expect(iframeB.getAttribute('aria-hidden')).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(150);
      });
      expect(postA).toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:scan-dom' }, originA);
      expect(postB).toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:scan-dom' }, originB);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
      vi.useRealTimers();
    }
  });

  it('Phase 2 卷帘滑杆 rAF + CSS 变量直写 & 红框悬停局部化: 拖拽滑杆与悬停红框均不触发 CompareStage 整树重渲染', async () => {
    const instances: Record<string, PreviewInstance> = {
      main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
      'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
    };
    const renderPhases: string[] = [];

    await act(async () => {
      root.render(
        <Profiler
          id="compare-stage"
          onRender={(_id, phase) => {
            renderPhases.push(phase);
          }}
        >
          <CompareStage {...baseProps} instances={instances} />
        </Profiler>,
      );
    });

    const [iframeA, iframeB] = Array.from(container.querySelectorAll('iframe'));
    const winA = iframeA.contentWindow!;
    const winB = iframeB.contentWindow!;
    const postA = vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
    const postB = vi.spyOn(winB, 'postMessage').mockImplementation(() => {});
    const originA = 'http://127.0.0.1:4411';
    const originB = 'http://127.0.0.1:4412';

    // 1. 推送双端差异并开启 AI 讲解模式
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: {
            __bl: true,
            slot: 'a',
            type: 'bl:dom-snapshot',
            route: '/',
            isLoginLike: false,
            scrollHeight: 800,
            items: [
              { idx: 0, tag: 'H1', text: '旧标题', x: 10, y: 10, w: 100, h: 30, bg: '', color: '' },
              { idx: 1, tag: 'P', text: '旧段落', x: 10, y: 60, w: 100, h: 20, bg: '', color: '' },
            ],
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
            route: '/',
            isLoginLike: false,
            scrollHeight: 800,
            items: [
              { idx: 0, tag: 'H1', text: '新标题', x: 10, y: 10, w: 100, h: 30, bg: '', color: '' },
              { idx: 1, tag: 'P', text: '新段落', x: 10, y: 60, w: 100, h: 20, bg: '', color: '' },
            ],
          },
        }),
      );
    });

    const aiBtn = container.querySelector<HTMLButtonElement>('[data-testid="live-diff-ai-explain-btn"]')!;
    await act(async () => {
      aiBtn.click();
    });

    // 连续触发多次红框悬停：双侧 iframe 收到 hoverId 同步，但 CompareStage 重渲染次数为 0！
    const rendersBeforeHover = renderPhases.length;
    postA.mockClear();
    postB.mockClear();
    await act(async () => {
      for (const hoverId of [1, 2, 1, null]) {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winA,
            origin: originA,
            data: { __bl: true, slot: 'a', type: 'bl:spotlight-hover', id: hoverId },
          }),
        );
      }
    });
    expect(renderPhases.length).toBe(rendersBeforeHover);
    expect(postB).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'bl:highlight', interactive: true, hoverId: 2 }),
      originB,
    );
    expect(postB).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'bl:highlight', interactive: true, hoverId: null }),
      originB,
    );

    // 2. 切到卷帘模式，模拟拖拽滑杆多帧 mousemove：仅更新 CSS 变量与百分比 DOM，不触发 React 重渲染，松手后才提交
    await act(async () => {
      findButton(container, '卷帘').click();
    });
    const handle = container.querySelector('[data-testid="compare-slider-handle"]') as HTMLDivElement;
    expect(handle).not.toBeNull();
    const canvasInner = handle.parentElement as HTMLDivElement;
    vi.spyOn(canvasInner, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 600,
      right: 1000,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });

    await act(async () => {
      handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    const rendersDuringDragStart = renderPhases.length;

    await act(async () => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 300 }));
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 650 }));
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 720 }));
      while (rafQueue.length > 0) {
        rafQueue.shift()?.(16);
      }
    });
    // 拖拽移动期间零 React 重渲染，且 CSS 变量实时更新到 72%
    expect(renderPhases.length).toBe(rendersDuringDragStart);
    expect(canvasInner.style.getPropertyValue('--bl-slider-pos')).toBe('72%');
    expect(container.textContent).toContain('72%');

    // 松手结束拖拽：提交最终 state（72%）
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup'));
    });
    expect(renderPhases.length).toBeGreaterThan(rendersDuringDragStart);
    expect(container.textContent).toContain('72%');
    rafSpy.mockRestore();
  });

  it('Phase 3.4 SPA 路由无刷新切换：收到同源 bl:navigated(ok:true) 不改 iframe.src，且递增 reqId、拒收伪造 origin/reqId', async () => {
    vi.useFakeTimers();
    try {
      const instances: Record<string, PreviewInstance> = {
        main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
        'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
      };

      await act(async () => {
        root.render(<CompareStage {...baseProps} route="/" instances={instances} />);
      });

      const [iframeA, iframeB] = Array.from(container.querySelectorAll('iframe'));
      const winA = iframeA.contentWindow!;
      const winB = iframeB.contentWindow!;
      const originA = 'http://127.0.0.1:4411';
      const originB = 'http://127.0.0.1:4412';
      const initialSrcA = iframeA.getAttribute('src');
      const initialSrcB = iframeB.getAttribute('src');
      expect(initialSrcA).toBe('http://127.0.0.1:4411/?_bl_slot=a');
      expect(initialSrcB).toBe('http://127.0.0.1:4412/?_bl_slot=b');

      const postA = vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
      const postB = vi.spyOn(winB, 'postMessage').mockImplementation(() => {});

      // 1. 仅改变 route，预览实例 origin/端口未变：发送 bl:navigate(reqId=1)，不改 iframe.src
      await act(async () => {
        root.render(<CompareStage {...baseProps} route="/settings" instances={instances} />);
      });

      expect(postA).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:navigate', route: '/settings', path: '/settings', reqId: 1 },
        originA,
      );
      expect(postB).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:navigate', route: '/settings', path: '/settings', reqId: 1 },
        originB,
      );
      expect(iframeA.getAttribute('src')).toBe(initialSrcA);
      expect(iframeB.getAttribute('src')).toBe(initialSrcB);

      // 独立打开外链实时更新至新路由
      const externalLinks = Array.from(container.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]'));
      expect(externalLinks.map((a) => a.getAttribute('href'))).toEqual([
        'http://127.0.0.1:4411/settings?_bl_slot=a',
        'http://127.0.0.1:4412/settings?_bl_slot=b',
      ]);

      // 2. 伪造 origin 或错误 reqId 的 bl:navigated 回执必须被忽略
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winA,
            origin: 'https://evil.example',
            data: { __bl: true, slot: 'a', type: 'bl:navigated', reqId: 1, route: '/settings', ok: true },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winB,
            origin: originB,
            data: { __bl: true, slot: 'b', type: 'bl:navigated', reqId: 999, route: '/settings', ok: true },
          }),
        );
      });

      // 3. 收到合法同源回执（兼容带 __bl 与不带 __bl 的桥接实现）后取消降级，2000ms 后仍不改 iframe.src
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winA,
            origin: originA,
            data: { __bl: true, slot: 'a', type: 'bl:navigated', reqId: 1, route: '/settings', ok: true },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winB,
            origin: originB,
            data: { type: 'bl:navigated', reqId: 1, route: '/settings', ok: true },
          }),
        );
        vi.advanceTimersByTime(2000);
      });

      expect(iframeA.getAttribute('src')).toBe(initialSrcA);
      expect(iframeB.getAttribute('src')).toBe(initialSrcB);
      expect(Array.from(container.querySelectorAll('iframe'))).toEqual([iframeA, iframeB]);

      // 4. 再次切路由，reqId 严格递增为 2
      postA.mockClear();
      postB.mockClear();
      await act(async () => {
        root.render(<CompareStage {...baseProps} route="/profile?tab=1" instances={instances} />);
      });
      expect(postA).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:navigate', route: '/profile?tab=1', path: '/profile?tab=1', reqId: 2 },
        originA,
      );
      expect(postB).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:navigate', route: '/profile?tab=1', path: '/profile?tab=1', reqId: 2 },
        originB,
      );
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winA,
            origin: originA,
            data: { __bl: true, slot: 'a', type: 'bl:navigated', reqId: 2, route: '/profile?tab=1', ok: true },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winB,
            origin: originB,
            data: { __bl: true, slot: 'b', type: 'bl:navigated', reqId: 2, route: '/profile?tab=1', ok: true },
          }),
        );
        vi.advanceTimersByTime(2000);
      });
      expect(iframeA.getAttribute('src')).toBe(initialSrcA);
      expect(iframeB.getAttribute('src')).toBe(initialSrcB);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Phase 3.4 SPA 路由优雅降级与强制重载：ok:false 立即降级、1500ms 无回执降级改 iframe.src；切换实例或点刷新直接更新 iframe.src', async () => {
    vi.useFakeTimers();
    try {
      const instances: Record<string, PreviewInstance> = {
        main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
        'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
      };

      await act(async () => {
        root.render(<CompareStage {...baseProps} route="/" instances={instances} />);
      });

      const [iframeA, iframeB] = Array.from(container.querySelectorAll('iframe'));
      const winA = iframeA.contentWindow!;
      const winB = iframeB.contentWindow!;
      const originA = 'http://127.0.0.1:4411';
      const postA = vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
      const postB = vi.spyOn(winB, 'postMessage').mockImplementation(() => {});

      await act(async () => {
        root.render(<CompareStage {...baseProps} route="/legacy" instances={instances} />);
      });
      expect(postA).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:navigate', route: '/legacy', path: '/legacy', reqId: 1 },
        originA,
      );
      expect(postB).toHaveBeenCalledWith(
        { __bl_cmd: true, type: 'bl:navigate', route: '/legacy', path: '/legacy', reqId: 1 },
        'http://127.0.0.1:4412',
      );
      expect(iframeA.getAttribute('src')).toBe('http://127.0.0.1:4411/?_bl_slot=a');
      expect(iframeB.getAttribute('src')).toBe('http://127.0.0.1:4412/?_bl_slot=b');

      // 1. A 侧显式回报 ok: false -> 立刻降级更新 iframeA.src；B 侧仍等待 1500ms 超时
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winA,
            origin: originA,
            data: { __bl: true, slot: 'a', type: 'bl:navigated', reqId: 1, route: '/legacy', ok: false },
          }),
        );
      });
      expect(iframeA.getAttribute('src')).toBe('http://127.0.0.1:4411/legacy?_bl_slot=a');
      expect(iframeB.getAttribute('src')).toBe('http://127.0.0.1:4412/?_bl_slot=b');

      // 2. 1400ms 时 B 侧仍未超时；满 1500ms 无回执后自动降级更新 iframeB.src
      await act(async () => {
        vi.advanceTimersByTime(1400);
      });
      expect(iframeB.getAttribute('src')).toBe('http://127.0.0.1:4412/?_bl_slot=b');

      await act(async () => {
        vi.advanceTimersByTime(150);
      });
      expect(iframeB.getAttribute('src')).toBe('http://127.0.0.1:4412/legacy?_bl_slot=b');

      // 3. 预览实例 origin/端口切换时，直接更新 iframe.src（不走 bl:navigate）
      postB.mockClear();
      const switchedInstances: Record<string, PreviewInstance> = {
        main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
        'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4418'),
      };
      await act(async () => {
        root.render(<CompareStage {...baseProps} route="/legacy" instances={switchedInstances} />);
      });
      expect(iframeB.getAttribute('src')).toBe('http://127.0.0.1:4418/legacy?_bl_slot=b');
      expect(postB).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'bl:navigate' }), expect.anything());

      // 4. 显式点击「刷新预览画面」按钮时，直接更新双侧 iframe.src（带 _bl=1）
      const reloadBtn = container.querySelector<HTMLButtonElement>('button[title="刷新预览画面"]')!;
      expect(reloadBtn).not.toBeNull();
      await act(async () => {
        reloadBtn.click();
      });
      expect(iframeA.getAttribute('src')).toBe('http://127.0.0.1:4411/legacy?_bl_slot=a&_bl=1');
      expect(iframeB.getAttribute('src')).toBe('http://127.0.0.1:4418/legacy?_bl_slot=b&_bl=1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('v0.3.2 LiveDiffPanel 拆分为路由组 + 铺满控制栏（左差异与 AI 讲解、右同步与免登状态组 ml-auto）', async () => {
    const instances: Record<string, PreviewInstance> = {
      main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
      'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
    };
    await act(async () => {
      root.render(
        <CompareStage
          {...baseProps}
          autoPreloadAi={false}
          instances={instances}
          mockAuthEnabled
          onToggleMockAuth={vi.fn()}
          hasSavedSession
        />,
      );
    });

    const routesGroup = container.querySelector('[data-testid="live-diff-routes-group"]');
    const controlsGroup = container.querySelector('[data-testid="live-diff-controls-group"]');
    const navGroup = container.querySelector('[data-testid="live-diff-nav-group"]');
    const statusGroup = container.querySelector('[data-testid="live-diff-status-group"]');

    expect(routesGroup).not.toBeNull();
    expect(controlsGroup).not.toBeNull();
    expect(navGroup).not.toBeNull();
    expect(statusGroup).not.toBeNull();
    expect(routesGroup?.className).toContain('bl-live-diff-routes');
    expect(controlsGroup?.className).toContain('bl-live-diff-controls');
    expect(controlsGroup?.className).toContain('justify-between');
    expect(statusGroup?.className).toContain('ml-auto');
    expect(statusGroup?.textContent).toContain('同步联动：开');
    expect(statusGroup?.textContent).toContain('Mock 免登模式');
    expect(statusGroup?.textContent).toContain('已同步登录态');
  });

  it('REQ-042 CompareStage 后台静默预加载 diff-explain（350ms 防抖、切分支/离场自动 cancel、autoPreloadAi=false 禁用、报错静默）', async () => {
    vi.useFakeTimers();
    try {
      const preloadSpy = vi
        .spyOn(api, 'preloadAi')
        .mockRejectedValueOnce(new Error('后端离线'))
        .mockResolvedValue({ ok: true, status: 'started' });

      const instances: Record<string, PreviewInstance> = {
        main: makeInstance('main', 'ready', 'http://127.0.0.1:4411'),
        'feat-a': makeInstance('feat-a', 'ready', 'http://127.0.0.1:4412'),
      };

      // 1. autoPreloadAi={false} 时绝不触发预加载
      await act(async () => {
        root.render(<CompareStage {...baseProps} autoPreloadAi={false} instances={instances} />);
      });
      await act(async () => {
        vi.advanceTimersByTime(600);
      });
      expect(preloadSpy).not.toHaveBeenCalled();

      // 2. 开启预加载：350ms 后发起 diff-explain，即使接口报错也静默吞掉不弹 Toast
      await act(async () => {
        root.render(<CompareStage {...baseProps} autoPreloadAi={true} instances={instances} />);
      });
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
      expect(preloadSpy).not.toHaveBeenCalled();

      await act(async () => {
        vi.advanceTimersByTime(80);
      });
      expect(preloadSpy).toHaveBeenCalledTimes(1);
      expect(preloadSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: 'diff-explain',
          baseRef: 'main',
          targetRef: 'feat-a',
        }),
      );
      expect(useUiStore.getState().toasts).toHaveLength(0);

      // 3. 离开对比页（active=false）自动调用 cancel 取消同 scopeKey 的后台预热
      const firstScopeKey = (preloadSpy.mock.calls[0][0] as { scopeKey?: string }).scopeKey;
      await act(async () => {
        root.render(
          <CompareStage {...baseProps} active={false} autoPreloadAi={true} instances={instances} />,
        );
      });
      expect(preloadSpy).toHaveBeenCalledWith({ kind: 'cancel', scopeKey: firstScopeKey });
    } finally {
      vi.useRealTimers();
    }
  });
});
