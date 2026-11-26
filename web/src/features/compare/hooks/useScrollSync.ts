import { useEffect, type RefObject } from 'react';
import { resolveMessageSlot, type FrameSlot } from './useFrameBridge';

export interface ScrollSyncFrames {
  iframeARef: RefObject<HTMLIFrameElement | null>;
  iframeBRef: RefObject<HTMLIFrameElement | null>;
  postToFrame: (slot: FrameSlot, payload: Record<string, unknown>) => void;
  rescanAll: () => void;
}

export function useScrollSync(enabled: boolean, frames: ScrollSyncFrames): void {
  const { iframeARef, iframeBRef, postToFrame, rescanAll } = frames;

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const data = ev.data;
      if (!data || !data.__bl) return;
      const slot = resolveMessageSlot(ev, iframeARef, iframeBRef);
      if (!slot) return;
      const sibling: FrameSlot = slot === 'a' ? 'b' : 'a';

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
  }, [enabled, iframeARef, iframeBRef, postToFrame, rescanAll]);
}
