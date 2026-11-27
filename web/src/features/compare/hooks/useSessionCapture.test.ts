// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../api';
import {
  handleStorageMessage,
  useSessionCapture,
  type SessionCaptureOptions,
} from './useSessionCapture';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeIframeRef(win: object) {
  return { current: { contentWindow: win } as unknown as HTMLIFrameElement };
}

const SessionCaptureHarness: React.FC<{ options: SessionCaptureOptions }> = ({ options }) => {
  useSessionCapture(options);
  return null;
};

describe('useSessionCapture / handleStorageMessage', () => {
  const winA = { name: 'frame-a' };
  const winB = { name: 'frame-b' };
  const otherWin = { name: 'evil-frame' };
  const baseUrl = 'http://127.0.0.1:4411/?_bl_slot=a';
  const targetUrl = 'http://127.0.0.1:4412/?_bl_slot=b';

  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('严格先 await saveRepoSession 再向对侧 postToFrame，登录页对侧携带 navigateTo 并去重重复存储', async () => {
    const order: string[] = [];
    let resolveSave!: (res: {
      hasSession: boolean;
      session: {
        cookies: Record<string, string>;
        localStorage: Record<string, string>;
        sessionStorage: Record<string, string>;
        updatedAt: string;
      };
    }) => void;
    const saveSpy = vi
      .spyOn(api, 'saveRepoSession')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            order.push('save:start');
            resolveSave = resolve;
          }),
      )
      .mockResolvedValueOnce({
        hasSession: true,
        session: {
          cookies: {},
          localStorage: { token: 'xyz' },
          sessionStorage: { s: '1' },
          updatedAt: '',
        },
      });
    const postToFrame = vi.fn(() => {
      order.push('postToFrame');
    });
    const onSessionSaved = vi.fn(() => {
      order.push('onSessionSaved');
    });
    const lastStorageHashRef = { current: '' };

    const options: SessionCaptureOptions = {
      iframeARef: makeIframeRef(winA),
      iframeBRef: makeIframeRef(winB),
      baseUrl,
      targetUrl,
      postToFrame,
      onSessionSaved,
      isLoginLikeA: false,
      isLoginLikeB: true,
      targetRoute: '/orders',
    };

    const ev = {
      data: {
        __bl: true,
        slot: 'a',
        type: 'bl:storage',
        localStorage: { token: 'abc' },
        sessionStorage: {},
      },
      source: winA,
      origin: 'http://127.0.0.1:4411',
    } as unknown as MessageEvent;

    const firstDone = handleStorageMessage(ev, options, lastStorageHashRef);

    // saveRepoSession 尚未落盘前，绝不能提前通知对侧重载/跳转
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(postToFrame).not.toHaveBeenCalled();

    resolveSave({
      hasSession: true,
      session: { cookies: {}, localStorage: { token: 'abc' }, sessionStorage: {}, updatedAt: '' },
    });
    await firstDone;

    expect(order).toEqual(['save:start', 'onSessionSaved', 'postToFrame']);
    expect(saveSpy).toHaveBeenCalledWith({ localStorage: { token: 'abc' }, sessionStorage: {} });
    expect(postToFrame).toHaveBeenCalledWith('b', {
      type: 'bl:apply-storage',
      localStorage: { token: 'abc' },
      sessionStorage: {},
      reload: true,
      navigateTo: '/orders',
    });

    // 相同内容再次上报应被去重
    await handleStorageMessage(ev, options, lastStorageHashRef);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(postToFrame).toHaveBeenCalledTimes(1);

    // 来自合法 B 侧的内容变化再次触发保存与转发（A 非登录页，不携带 navigateTo 且 reload=false）
    const ev2 = {
      data: {
        __bl: true,
        slot: 'b',
        type: 'bl:storage',
        localStorage: { token: 'xyz' },
        sessionStorage: { s: '1' },
      },
      source: winB,
      origin: 'http://127.0.0.1:4412',
    } as unknown as MessageEvent;
    await handleStorageMessage(ev2, options, lastStorageHashRef);
    expect(saveSpy).toHaveBeenCalledTimes(2);
    expect(postToFrame).toHaveBeenLastCalledWith('a', {
      type: 'bl:apply-storage',
      localStorage: { token: 'xyz' },
      sessionStorage: { s: '1' },
      reload: false,
    });
  });

  it('sessionSyncVersion 递增时，向停留在登录页的可见 iframe 发起 bl:navigate({ forceReload: true })', async () => {
    const postToFrame = vi.fn();
    const baseOpts: SessionCaptureOptions = {
      iframeARef: makeIframeRef(winA),
      iframeBRef: makeIframeRef(winB),
      baseUrl,
      targetUrl,
      postToFrame,
      onSessionSaved: vi.fn(),
      isLoginLikeA: false,
      isLoginLikeB: true,
      targetRoute: '/dashboard',
      sessionSyncVersion: 0,
      hiddenSlots: { a: false, b: false },
    };

    // 初始挂载不误触发导航
    await act(async () => {
      root.render(React.createElement(SessionCaptureHarness, { options: baseOpts }));
    });
    expect(postToFrame).not.toHaveBeenCalled();

    // SSE session:update 或一键登录触发版本号递增：仅驱动处于登录页且可见的 B 槽位
    await act(async () => {
      root.render(
        React.createElement(SessionCaptureHarness, {
          options: { ...baseOpts, sessionSyncVersion: 1 },
        }),
      );
    });
    expect(postToFrame).toHaveBeenCalledTimes(1);
    expect(postToFrame).toHaveBeenCalledWith('b', {
      type: 'bl:navigate',
      route: '/dashboard',
      forceReload: true,
    });

    // 若登录页槽位处于隐藏态则不推送导航；若 targetRoute 本身是登录页则回退 '/'
    postToFrame.mockClear();
    await act(async () => {
      root.render(
        React.createElement(SessionCaptureHarness, {
          options: {
            ...baseOpts,
            isLoginLikeA: true,
            isLoginLikeB: true,
            targetRoute: '/login',
            hiddenSlots: { a: false, b: true },
            sessionSyncVersion: 2,
          },
        }),
      );
    });
    expect(postToFrame).toHaveBeenCalledTimes(1);
    expect(postToFrame).toHaveBeenCalledWith('a', {
      type: 'bl:navigate',
      route: '/',
      forceReload: true,
    });
  });

  it('空存储对象不触发保存或转发', async () => {
    const saveSpy = vi.spyOn(api, 'saveRepoSession');
    const postToFrame = vi.fn();
    const lastStorageHashRef = { current: '' };

    await handleStorageMessage(
      {
        data: { __bl: true, slot: 'a', type: 'bl:storage', localStorage: {}, sessionStorage: {} },
        source: winA,
        origin: 'http://127.0.0.1:4411',
      } as unknown as MessageEvent,
      {
        iframeARef: makeIframeRef(winA),
        iframeBRef: makeIframeRef(winB),
        baseUrl,
        targetUrl,
        postToFrame,
        onSessionSaved: vi.fn(),
      },
      lastStorageHashRef,
    );

    expect(saveSpy).not.toHaveBeenCalled();
    expect(postToFrame).not.toHaveBeenCalled();
  });

  it('伪造 bl:storage（伪造 source、source 与 slot 不一致、origin 不匹配）时绝不调用 saveRepoSession 或转发', async () => {
    const saveSpy = vi.spyOn(api, 'saveRepoSession');
    const postToFrame = vi.fn();
    const onSessionSaved = vi.fn();
    const lastStorageHashRef = { current: '' };

    const options: SessionCaptureOptions = {
      iframeARef: makeIframeRef(winA),
      iframeBRef: makeIframeRef(winB),
      baseUrl,
      targetUrl,
      postToFrame,
      onSessionSaved,
      isLoginLikeA: false,
      isLoginLikeB: true,
    };

    const payload = {
      __bl: true,
      slot: 'a',
      type: 'bl:storage',
      localStorage: { auth_token: 'poisoned' },
      sessionStorage: { role: 'admin' },
    };

    await handleStorageMessage(
      { data: payload, source: otherWin, origin: 'http://127.0.0.1:4411' } as unknown as MessageEvent,
      options,
      lastStorageHashRef,
    );
    await handleStorageMessage(
      { data: payload, source: null, origin: 'http://127.0.0.1:4411' } as unknown as MessageEvent,
      options,
      lastStorageHashRef,
    );
    await handleStorageMessage(
      { data: payload, source: winB, origin: 'http://127.0.0.1:4412' } as unknown as MessageEvent,
      options,
      lastStorageHashRef,
    );
    await handleStorageMessage(
      { data: payload, source: winA, origin: 'http://127.0.0.1:9999' } as unknown as MessageEvent,
      options,
      lastStorageHashRef,
    );
    await handleStorageMessage(
      { data: payload, source: winA, origin: 'https://evil.example' } as unknown as MessageEvent,
      options,
      lastStorageHashRef,
    );

    expect(saveSpy).not.toHaveBeenCalled();
    expect(postToFrame).not.toHaveBeenCalled();
    expect(onSessionSaved).not.toHaveBeenCalled();
    expect(lastStorageHashRef.current).toBe('');
  });
});
