import { useEffect, useRef, type RefObject } from 'react';
import { api } from '../../../api';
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
  hiddenSlots?: HiddenSlots;
}

export function handleStorageMessage(
  ev: MessageEvent,
  options: SessionCaptureOptions,
  lastStorageHashRef: { current: string },
): void {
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
    baseUrl,
    targetUrl,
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
          baseUrl,
          targetUrl,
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
  }, [iframeARef, iframeBRef, baseUrl, targetUrl, postToFrame, onSessionSaved, isLoginLikeA, isLoginLikeB, hiddenA, hiddenB]);
}
