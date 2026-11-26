import { useEffect, type RefObject } from 'react';
import { resolveMessageSlot, type FrameSlot, type HiddenSlots } from './useFrameBridge';

export interface ScrollSyncFrames {
  iframeARef: RefObject<HTMLIFrameElement | null>;
  iframeBRef: RefObject<HTMLIFrameElement | null>;
  postToFrame: (slot: FrameSlot, payload: Record<string, unknown>) => void;
  rescanAll: () => void;
  hiddenSlots?: HiddenSlots;
}

export function useScrollSync(enabled: boolean, frames: ScrollSyncFrames): void {
  const { iframeARef, iframeBRef, postToFrame, rescanAll, hiddenSlots } = frames;
  const hiddenA = !!hiddenSlots?.a;
  const hiddenB = !!hiddenSlots?.b;

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const data = ev.data;
      if (!data || !data.__bl) return;
      const slot = resolveMessageSlot(ev, iframeARef, iframeBRef);
      if (!slot) return;

      // 隐藏态 iframe 保持惰性：忽略隐藏侧上报，且单侧隐藏（独览 / 闪看原版 / 单侧未就绪）时不向隐藏侧转发滚动与路由
      if ((slot === 'a' && hiddenA) || (slot === 'b' && hiddenB)) return;
      const sibling: FrameSlot = slot === 'a' ? 'b' : 'a';
      const siblingHidden = sibling === 'a' ? hiddenA : hiddenB;
      if (siblingHidden) return;

      if (data.type === 'bl:scroll' && enabled) {
        postToFrame(sibling, { type: 'bl:scroll', x: data.x, y: data.y });
      } else if (data.type === 'bl:route' && typeof data.route === 'string') {
        if (enabled) {
          postToFrame(sibling, { type: 'bl:navigate', route: data.route });
        }
        setTimeout(() => {
          rescanAll();
        }, 700);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [enabled, iframeARef, iframeBRef, postToFrame, rescanAll, hiddenA, hiddenB]);
}
