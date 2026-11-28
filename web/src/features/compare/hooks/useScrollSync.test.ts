// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useScrollSync, type ScrollSyncFrames } from './useScrollSync';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ScrollSyncHarness: React.FC<{ enabled: boolean; frames: ScrollSyncFrames }> = ({
  enabled,
  frames,
}) => {
  useScrollSync(enabled, frames);
  return null;
};

describe('useScrollSync 反登录乒乓死锁拦截', () => {
  let container: HTMLDivElement;
  let root: Root;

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

  it('收到 isLoginRoute / isLoginLike / 登录路径（含 hash 路由）或对侧正处登录页时绝不转发 bl:navigate，普通路由正常同步', async () => {
    const iframeA = document.createElement('iframe');
    const iframeB = document.createElement('iframe');
    document.body.appendChild(iframeA);
    document.body.appendChild(iframeB);
    const winA = iframeA.contentWindow!;
    const originA = 'http://127.0.0.1:4411';

    const postToFrame = vi.fn();
    const rescanAll = vi.fn();
    const baseFrames: ScrollSyncFrames = {
      iframeARef: { current: iframeA },
      iframeBRef: { current: iframeB },
      baseUrl: `${originA}/?_bl_slot=a`,
      targetUrl: 'http://127.0.0.1:4412/?_bl_slot=b',
      postToFrame,
      rescanAll,
      isLoginLikeA: false,
      isLoginLikeB: false,
      hiddenSlots: { a: false, b: false },
    };

    try {
      await act(async () => {
        root.render(React.createElement(ScrollSyncHarness, { enabled: true, frames: baseFrames }));
      });

      const blockedMessages = [
        { __bl: true, slot: 'a', type: 'bl:route', route: '/sso-gate', isLoginRoute: true },
        { __bl: true, slot: 'a', type: 'bl:route', route: '/welcome', isLoginLike: true },
        { __bl: true, slot: 'a', type: 'bl:route', route: '/login?redirect=/orders' },
        { __bl: true, slot: 'a', type: 'bl:route', route: '/auth/signin' },
        { __bl: true, slot: 'a', type: 'bl:route', route: '/admin/login' },
        { __bl: true, slot: 'a', type: 'bl:route', route: '/#/login' },
        { __bl: true, slot: 'a', type: 'bl:route', route: '/auth/callback?code=123' },
      ];

      await act(async () => {
        for (const data of blockedMessages) {
          window.dispatchEvent(
            new MessageEvent('message', { source: winA, origin: originA, data }),
          );
        }
      });
      expect(postToFrame).not.toHaveBeenCalled();

      // 普通业务路由在双侧均非登录页时应正常同步
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winA,
            origin: originA,
            data: { __bl: true, slot: 'a', type: 'bl:route', route: '/orders/42' },
          }),
        );
      });
      expect(postToFrame).toHaveBeenCalledTimes(1);
      expect(postToFrame).toHaveBeenCalledWith('b', {
        type: 'bl:navigate',
        route: '/orders/42',
      });

      // 当对侧 B 仍停在登录页时，普通路由也不再盲目向 B 转发，交由登录同步直达
      postToFrame.mockClear();
      await act(async () => {
        root.render(
          React.createElement(ScrollSyncHarness, {
            enabled: true,
            frames: { ...baseFrames, isLoginLikeB: true },
          }),
        );
      });
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winA,
            origin: originA,
            data: { __bl: true, slot: 'a', type: 'bl:route', route: '/settings' },
          }),
        );
      });
      expect(postToFrame).not.toHaveBeenCalled();
    } finally {
      iframeA.remove();
      iframeB.remove();
    }
  });
});
