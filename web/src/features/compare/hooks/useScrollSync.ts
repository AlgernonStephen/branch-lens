import { useEffect, type RefObject } from 'react';
import { isLoginRoutePath } from '../lib/loginRoute';
import { verifyFrameMessage, type FrameSlot } from '../lib/verifyFrameMessage';
import type { HiddenSlots } from './useFrameBridge';

export interface ScrollSyncFrames {
  iframeARef: RefObject<HTMLIFrameElement | null>;
  iframeBRef: RefObject<HTMLIFrameElement | null>;
  baseUrl: string | null;
  targetUrl: string | null;
  postToFrame: (slot: FrameSlot, payload: Record<string, unknown>) => void;
  rescanAll: () => void;
  isLoginLikeA?: boolean;
  isLoginLikeB?: boolean;
  hiddenSlots?: HiddenSlots;
}

export function useScrollSync(enabled: boolean, frames: ScrollSyncFrames): void {
  const {
    iframeARef,
    iframeBRef,
    baseUrl,
    targetUrl,
    postToFrame,
    rescanAll,
    isLoginLikeA,
    isLoginLikeB,
    hiddenSlots,
  } = frames;
  const hiddenA = !!hiddenSlots?.a;
  const hiddenB = !!hiddenSlots?.b;

  useEffect(() => {
    // 任一或双侧隐藏时无需同步转发；双侧隐藏（非激活保活态）直接解绑监听零开销
    if (hiddenA && hiddenB) return;
    const onMessage = (ev: MessageEvent) => {
      const verified = verifyFrameMessage(ev, {
        a: { iframeRef: iframeARef, previewUrl: baseUrl },
        b: { iframeRef: iframeBRef, previewUrl: targetUrl },
      });
      if (!verified) return;

      const { slot, data } = verified;

      // 隐藏态 iframe 保持惰性：忽略隐藏侧上报，且单侧隐藏（独览 / 闪看原版 / 单侧未就绪）时不向隐藏侧转发滚动与路由
      if ((slot === 'a' && hiddenA) || (slot === 'b' && hiddenB)) return;
      const sibling: FrameSlot = slot === 'a' ? 'b' : 'a';
      const siblingHidden = sibling === 'a' ? hiddenA : hiddenB;
      if (siblingHidden) return;

      if (data.type === 'bl:scroll' && enabled) {
        postToFrame(sibling, { type: 'bl:scroll', x: data.x, y: data.y });
      } else if (data.type === 'bl:route' && typeof data.route === 'string') {
        const isLoginNavigation =
          data.isLoginRoute === true ||
          data.isLoginLike === true ||
          isLoginRoutePath(data.route);
        const siblingIsLogin = sibling === 'a' ? !!isLoginLikeA : !!isLoginLikeB;
        if (enabled && !isLoginNavigation && !siblingIsLogin) {
          postToFrame(sibling, { type: 'bl:navigate', route: data.route });
        }
        setTimeout(() => {
          rescanAll();
        }, 700);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    enabled,
    iframeARef,
    iframeBRef,
    baseUrl,
    targetUrl,
    postToFrame,
    rescanAll,
    isLoginLikeA,
    isLoginLikeB,
    hiddenA,
    hiddenB,
  ]);
}
