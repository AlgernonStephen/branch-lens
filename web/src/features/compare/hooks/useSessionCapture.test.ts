import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../api';
import { handleStorageMessage } from './useSessionCapture';

function makeIframeRef(win: object) {
  return { current: { contentWindow: win } as unknown as HTMLIFrameElement };
}

describe('useSessionCapture / handleStorageMessage', () => {
  const winA = { name: 'frame-a' };
  const winB = { name: 'frame-b' };
  const otherWin = { name: 'evil-frame' };
  const baseUrl = 'http://127.0.0.1:4411/?_bl_slot=a';
  const targetUrl = 'http://127.0.0.1:4412/?_bl_slot=b';

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('首次捕获来自合法 iframe 的非空存储时保存会话并同步至对侧，重复内容经 lastStorageHashRef 去重', async () => {
    const saveSpy = vi.spyOn(api, 'saveRepoSession').mockResolvedValue({
      hasSession: true,
      session: { cookies: {}, localStorage: { token: 'abc' }, sessionStorage: {}, updatedAt: '' },
    });
    const postToFrame = vi.fn();
    const onSessionSaved = vi.fn();
    const lastStorageHashRef = { current: '' };

    const options = {
      iframeARef: makeIframeRef(winA),
      iframeBRef: makeIframeRef(winB),
      baseUrl,
      targetUrl,
      postToFrame,
      onSessionSaved,
      isLoginLikeA: false,
      isLoginLikeB: true,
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

    handleStorageMessage(ev, options, lastStorageHashRef);
    await vi.waitFor(() => expect(onSessionSaved).toHaveBeenCalledTimes(1));

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy).toHaveBeenCalledWith({ localStorage: { token: 'abc' }, sessionStorage: {} });
    expect(postToFrame).toHaveBeenCalledWith('b', {
      type: 'bl:apply-storage',
      localStorage: { token: 'abc' },
      sessionStorage: {},
      reload: true,
    });

    // 相同内容再次上报应被去重
    handleStorageMessage(ev, options, lastStorageHashRef);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(postToFrame).toHaveBeenCalledTimes(1);

    // 来自合法 B 侧的内容变化再次触发保存与转发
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
    handleStorageMessage(ev2, options, lastStorageHashRef);
    expect(saveSpy).toHaveBeenCalledTimes(2);
    expect(postToFrame).toHaveBeenLastCalledWith('a', {
      type: 'bl:apply-storage',
      localStorage: { token: 'xyz' },
      sessionStorage: { s: '1' },
      reload: false,
    });
  });

  it('空存储对象不触发保存或转发', () => {
    const saveSpy = vi.spyOn(api, 'saveRepoSession');
    const postToFrame = vi.fn();
    const lastStorageHashRef = { current: '' };

    handleStorageMessage(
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

  it('伪造 bl:storage（伪造 source、source 与 slot 不一致、origin 不匹配）时绝不调用 saveRepoSession 或转发', () => {
    const saveSpy = vi.spyOn(api, 'saveRepoSession');
    const postToFrame = vi.fn();
    const onSessionSaved = vi.fn();
    const lastStorageHashRef = { current: '' };

    const options = {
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

    // 1. 伪造来源（其他 window）
    handleStorageMessage(
      { data: payload, source: otherWin, origin: 'http://127.0.0.1:4411' } as unknown as MessageEvent,
      options,
      lastStorageHashRef,
    );

    // 2. 伪造来源（null）
    handleStorageMessage(
      { data: payload, source: null, origin: 'http://127.0.0.1:4411' } as unknown as MessageEvent,
      options,
      lastStorageHashRef,
    );

    // 3. source（winB）与声明的 slot（'a'）不一致
    handleStorageMessage(
      { data: payload, source: winB, origin: 'http://127.0.0.1:4412' } as unknown as MessageEvent,
      options,
      lastStorageHashRef,
    );

    // 4. origin 不匹配（不同端口 / 外部域）
    handleStorageMessage(
      { data: payload, source: winA, origin: 'http://127.0.0.1:9999' } as unknown as MessageEvent,
      options,
      lastStorageHashRef,
    );
    handleStorageMessage(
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
