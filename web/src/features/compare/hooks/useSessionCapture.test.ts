import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../api';
import { handleStorageMessage } from './useSessionCapture';

describe('useSessionCapture / handleStorageMessage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('首次捕获非空存储时保存会话并同步至对侧，重复内容经 lastStorageHashRef 去重', async () => {
    const saveSpy = vi.spyOn(api, 'saveRepoSession').mockResolvedValue({
      hasSession: true,
      session: { cookies: {}, localStorage: { token: 'abc' }, sessionStorage: {}, updatedAt: '' },
    });
    const postToFrame = vi.fn();
    const onSessionSaved = vi.fn();
    const lastStorageHashRef = { current: '' };

    const options = {
      iframeARef: { current: null },
      iframeBRef: { current: null },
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
      source: null,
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

    // 内容变化后再次触发保存与转发
    const ev2 = {
      data: {
        __bl: true,
        slot: 'b',
        type: 'bl:storage',
        localStorage: { token: 'xyz' },
        sessionStorage: { s: '1' },
      },
      source: null,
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
        source: null,
      } as unknown as MessageEvent,
      {
        iframeARef: { current: null },
        iframeBRef: { current: null },
        postToFrame,
        onSessionSaved: vi.fn(),
      },
      lastStorageHashRef,
    );

    expect(saveSpy).not.toHaveBeenCalled();
    expect(postToFrame).not.toHaveBeenCalled();
  });
});
