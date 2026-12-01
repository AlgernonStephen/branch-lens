import { useEffect, useRef, type RefObject } from 'react';
import { api } from '../../../api';
import { isLoginRoutePath } from '../lib/loginRoute';
import { verifyFrameMessage, type FrameSlot } from '../lib/verifyFrameMessage';
import type { HiddenSlots } from './useFrameBridge';

export interface SessionCaptureOptions {
  iframeARef: RefObject<HTMLIFrameElement | null>;
  iframeBRef: RefObject<HTMLIFrameElement | null>;
  baseUrl: string | null;
  targetUrl: string | null;
  postToFrame: (slot: FrameSlot, payload: Record<string, unknown>) => void;
  onSessionSaved: () => void;
  isLoginLikeA?: boolean;
  isLoginLikeB?: boolean;
  targetRoute?: string;
  sessionSyncVersion?: number;
  hiddenSlots?: HiddenSlots;
}

export async function handleStorageMessage(
  ev: MessageEvent,
  options: SessionCaptureOptions,
  lastStorageHashRef: { current: string },
): Promise<void> {
  const verified = verifyFrameMessage(ev, {
    a: { iframeRef: options.iframeARef, previewUrl: options.baseUrl },
    b: { iframeRef: options.iframeBRef, previewUrl: options.targetUrl },
  });
  if (!verified || verified.data.type !== 'bl:storage') return;

  const { slot, data } = verified;
  if ((slot === 'a' && options.hiddenSlots?.a) || (slot === 'b' && options.hiddenSlots?.b)) return;
  const sibling: FrameSlot = slot === 'a' ? 'b' : 'a';

  const local = (data.localStorage || {}) as Record<string, string>;
  const sess = (data.sessionStorage || {}) as Record<string, string>;
  const count = Object.keys(local).length + Object.keys(sess).length;
  if (count === 0) return;

  const sig = JSON.stringify([local, sess]);
  if (sig === lastStorageHashRef.current) return;
  lastStorageHashRef.current = sig;

  try {
    const r = await api.saveRepoSession({ localStorage: local, sessionStorage: sess });
    if (r.hasSession) options.onSessionSaved();
  } catch {
    // 即使落盘失败，仍继续同步存储给对侧预览
  }

  const siblingIsLogin = sibling === 'a' ? !!options.isLoginLikeA : !!options.isLoginLikeB;
  const navigateTo =
    siblingIsLogin && options.targetRoute && !isLoginRoutePath(options.targetRoute)
      ? options.targetRoute
      : undefined;

  options.postToFrame(sibling, {
    type: 'bl:apply-storage',
    localStorage: local,
    sessionStorage: sess,
    reload: siblingIsLogin,
    ...(navigateTo ? { navigateTo } : {}),
  });
}

export function useSessionCapture(options: SessionCaptureOptions): void {
  const lastStorageHashRef = useRef<string>('');
  const {
    iframeARef,
    iframeBRef,
    baseUrl,
    targetUrl,
    postToFrame,
    onSessionSaved,
    isLoginLikeA,
    isLoginLikeB,
    targetRoute,
    sessionSyncVersion,
    hiddenSlots,
  } = options;
  const hiddenA = !!hiddenSlots?.a;
  const hiddenB = !!hiddenSlots?.b;
  const prevSyncVersionRef = useRef(sessionSyncVersion ?? 0);

  useEffect(() => {
    // 双侧隐藏（非激活保活态）直接解绑 storage 采集监听
    if (hiddenA && hiddenB) return;
    const onMessage = (ev: MessageEvent) => {
      void handleStorageMessage(
        ev,
        {
          iframeARef,
          iframeBRef,
          baseUrl,
          targetUrl,
          postToFrame,
          onSessionSaved,
          isLoginLikeA,
          isLoginLikeB,
          targetRoute,
          sessionSyncVersion,
          hiddenSlots: { a: hiddenA, b: hiddenB },
        },
        lastStorageHashRef,
      );
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    iframeARef,
    iframeBRef,
    baseUrl,
    targetUrl,
    postToFrame,
    onSessionSaved,
    isLoginLikeA,
    isLoginLikeB,
    targetRoute,
    sessionSyncVersion,
    hiddenA,
    hiddenB,
  ]);

  useEffect(() => {
    const current = sessionSyncVersion ?? 0;
    if (current <= prevSyncVersionRef.current) {
      prevSyncVersionRef.current = current;
      return;
    }
    prevSyncVersionRef.current = current;

    const safeTargetRoute = targetRoute && !isLoginRoutePath(targetRoute) ? targetRoute : '/';
    if (!hiddenA && isLoginLikeA) {
      postToFrame('a', { type: 'bl:navigate', route: safeTargetRoute, forceReload: true });
    }
    if (!hiddenB && isLoginLikeB) {
      postToFrame('b', { type: 'bl:navigate', route: safeTargetRoute, forceReload: true });
    }
  }, [sessionSyncVersion, targetRoute, hiddenA, hiddenB, isLoginLikeA, isLoginLikeB, postToFrame]);
}
