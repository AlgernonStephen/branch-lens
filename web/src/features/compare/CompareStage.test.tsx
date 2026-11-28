// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { VIEWPORT_PRESETS } from '../../stores';
import type { BranchNode, PreviewInstance } from '../../types';
import { CompareStage } from './CompareStage';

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
});
