import { useEffect, useRef, type RefObject } from 'react';
import { api } from '../../../api';
import { resolveMessageSlot, type FrameSlot, type HiddenSlots } from './useFrameBridge';

export interface SessionCaptureOptions {
  iframeARef: RefObject<HTMLIFrameElement | null>;
  iframeBRef: RefObject<HTMLIFrameElement | null>;
  postToFrame: (slot: FrameSlot, payload: Record<string, unknown>) => void;
  onSessionSaved: () => void;
  isLoginLikeA?: boolean;
  isLoginLikeB?: boolean;
  hiddenSlots?: HiddenSlots;
}

export function handleStorageMessage(
  ev: MessageEvent,
  options: SessionCaptureOptions,
  lastStorageHashRef: { current: string },
): void {
  const data = ev.data;
  if (!data || !data.__bl || data.type !== 'bl:storage') return;
  const slot = resolveMessageSlot(ev, options.iframeARef, options.iframeBRef);
  if (!slot) return;
  if ((slot === 'a' && options.hiddenSlots?.a) || (slot === 'b' && options.hiddenSlots?.b)) return;
  const sibling: FrameSlot = slot === 'a' ? 'b' : 'a';

  const local = (data.localStorage || {}) as Record<string, string>;
  const sess = (data.sessionStorage || {}) as Record<string, string>;
  const count = Object.keys(local).length + Object.keys(sess).length;
  if (count > 0) {
    const sig = JSON.stringify([local, sess]);
    if (sig !== lastStorageHashRef.current) {
      lastStorageHashRef.current = sig;
      void api
        .saveRepoSession({ localStorage: local, sessionStorage: sess })
        .then((r) => {
          if (r.hasSession) options.onSessionSaved();
        })
        .catch(() => {});
      const siblingIsLogin = sibling === 'a' ? options.isLoginLikeA : options.isLoginLikeB;
      options.postToFrame(sibling, {
        type: 'bl:apply-storage',
        localStorage: local,
        sessionStorage: sess,
        reload: !!siblingIsLogin,
      });
    }
  }
}

export function useSessionCapture(options: SessionCaptureOptions): void {
  const lastStorageHashRef = useRef<string>('');
  const {
    iframeARef,
    iframeBRef,
    postToFrame,
    onSessionSaved,
    isLoginLikeA,
    isLoginLikeB,
    hiddenSlots,
  } = options;
  const hiddenA = !!hiddenSlots?.a;
  const hiddenB = !!hiddenSlots?.b;

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      handleStorageMessage(
        ev,
        {
          iframeARef,
          iframeBRef,
          postToFrame,
          onSessionSaved,
          isLoginLikeA,
          isLoginLikeB,
          hiddenSlots: { a: hiddenA, b: hiddenB },
        },
        lastStorageHashRef,
      );
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [iframeARef, iframeBRef, postToFrame, onSessionSaved, isLoginLikeA, isLoginLikeB, hiddenA, hiddenB]);
}
