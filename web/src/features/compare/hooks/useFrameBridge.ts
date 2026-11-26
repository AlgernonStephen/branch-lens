import { useCallback, useEffect, useState, type RefObject } from 'react';
import type { DomSnapshot } from '../lib/computeLiveDiffs';

export type FrameSlot = 'a' | 'b';

export interface HiddenSlots {
  a: boolean;
  b: boolean;
}

export function resolveMessageSlot(
  ev: MessageEvent,
  iframeARef: RefObject<HTMLIFrameElement | null>,
  iframeBRef: RefObject<HTMLIFrameElement | null>,
): FrameSlot | '' {
  const data = ev.data;
  if (!data || !data.__bl) return '';
  if (data.slot === 'a' || data.slot === 'b') return data.slot;
  if (ev.source != null && ev.source === iframeARef.current?.contentWindow) return 'a';
  if (ev.source != null && ev.source === iframeBRef.current?.contentWindow) return 'b';
  return '';
}

export interface FrameBridge {
  snapshot: DomSnapshot | null;
  post: (payload: Record<string, unknown>) => void;
  rescan: () => void;
  resetSnapshot: () => void;
}

export function useFrameBridge(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  slot: FrameSlot,
  route = '/',
  paused = false,
): FrameBridge {
  const [snapshot, setSnapshot] = useState<DomSnapshot | null>(null);

  const post = useCallback(
    (payload: Record<string, unknown>) => {
      const el = iframeRef.current;
      try {
        el?.contentWindow?.postMessage({ __bl_cmd: true, ...payload }, '*');
      } catch {
        // ignore cross-origin transient errors
      }
    },
    [iframeRef],
  );

  const rescan = useCallback(() => {
    post({ type: 'bl:scan-dom' });
  }, [post]);

  const resetSnapshot = useCallback(() => {
    setSnapshot(null);
  }, []);

  useEffect(() => {
    if (paused) return;
    const onMessage = (ev: MessageEvent) => {
      const data = ev.data;
      if (!data || !data.__bl || data.type !== 'bl:dom-snapshot') return;
      const msgSlot: FrameSlot | '' =
        data.slot === 'a' || data.slot === 'b'
          ? data.slot
          : ev.source != null && ev.source === iframeRef.current?.contentWindow
            ? slot
            : '';
      if (msgSlot !== slot) return;

      const snap: DomSnapshot = {
        route: String(data.route || route),
        isLoginLike: !!data.isLoginLike,
        scrollHeight: Number(data.scrollHeight || 0),
        items: Array.isArray(data.items) ? data.items : [],
      };
      setSnapshot(snap);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [iframeRef, slot, route, paused]);

  return { snapshot, post, rescan, resetSnapshot };
}
