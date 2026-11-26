import { useCallback, useEffect, useState, type RefObject } from 'react';
import type { DomSnapshot } from '../lib/computeLiveDiffs';
import {
  extractFrameOrigin,
  verifyFrameMessage,
  type FrameSlot,
} from '../lib/verifyFrameMessage';

export type { FrameSlot };

export interface HiddenSlots {
  a: boolean;
  b: boolean;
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
  previewUrl: string | null,
  route = '/',
  paused = false,
): FrameBridge {
  const [snapshot, setSnapshot] = useState<DomSnapshot | null>(null);

  const post = useCallback(
    (payload: Record<string, unknown>) => {
      const targetOrigin = extractFrameOrigin(previewUrl);
      if (!targetOrigin) return;
      const el = iframeRef.current;
      try {
        el?.contentWindow?.postMessage({ __bl_cmd: true, ...payload }, targetOrigin);
      } catch {
        // ignore cross-origin transient errors
      }
    },
    [iframeRef, previewUrl],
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
      const verified = verifyFrameMessage(ev, {
        [slot]: { iframeRef, previewUrl },
      });
      if (!verified || verified.slot !== slot || verified.data.type !== 'bl:dom-snapshot') return;

      const data = verified.data;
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
  }, [iframeRef, slot, previewUrl, route, paused]);

  return { snapshot, post, rescan, resetSnapshot };
}
