import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { PickedElement } from '../../../types';
import { sanitizeClientPickedElement } from '../lib/pickedElement';
import { verifyFrameMessage, type FrameSlot } from '../lib/verifyFrameMessage';
import type { HiddenSlots } from './useFrameBridge';

export interface PickedElementEntry {
  id: string;
  slot: FrameSlot;
  ref: string;
  element: PickedElement;
}

interface UseElementPickerOptions {
  iframeARef: RefObject<HTMLIFrameElement | null>;
  iframeBRef: RefObject<HTMLIFrameElement | null>;
  baseUrl: string | null;
  targetUrl: string | null;
  baseRef: string | null;
  targetRef: string | null;
  route: string;
  reloadNonce: number;
  hiddenSlots: HiddenSlots;
  postToFrame: (slot: FrameSlot, payload: Record<string, unknown>) => void;
}

let pickSeq = 0;

export function useElementPicker({
  iframeARef,
  iframeBRef,
  baseUrl,
  targetUrl,
  baseRef,
  targetRef,
  route,
  reloadNonce,
  hiddenSlots,
  postToFrame,
}: UseElementPickerOptions) {
  const [picking, setPicking] = useState(false);
  const [pickedItems, setPickedItems] = useState<PickedElementEntry[]>([]);
  const pickingRef = useRef(false);
  pickingRef.current = picking;

  const canPick = Boolean((!hiddenSlots.a && baseUrl) || (!hiddenSlots.b && targetUrl));

  const broadcastStop = useCallback(() => {
    postToFrame('a', { type: 'bl:pick:stop' });
    postToFrame('b', { type: 'bl:pick:stop' });
  }, [postToFrame]);

  const stopPicking = useCallback(() => {
    setPicking(false);
    broadcastStop();
  }, [broadcastStop]);

  const startPicking = useCallback(() => {
    if (!canPick) return;
    setPicking(true);
    if (!hiddenSlots.a && baseUrl) {
      postToFrame('a', { type: 'bl:pick:start' });
    }
    if (!hiddenSlots.b && targetUrl) {
      postToFrame('b', { type: 'bl:pick:start' });
    }
  }, [canPick, hiddenSlots.a, hiddenSlots.b, baseUrl, targetUrl, postToFrame]);

  const togglePicking = useCallback(() => {
    if (pickingRef.current) {
      stopPicking();
    } else {
      startPicking();
    }
  }, [startPicking, stopPicking]);

  // 同步当前可见 iframe 的点选状态（视图模式变化、某侧隐藏/就绪时）
  useEffect(() => {
    if (!picking) return;
    if (!canPick) {
      setPicking(false);
      broadcastStop();
      return;
    }
    postToFrame('a', { type: !hiddenSlots.a && baseUrl ? 'bl:pick:start' : 'bl:pick:stop' });
    postToFrame('b', { type: !hiddenSlots.b && targetUrl ? 'bl:pick:start' : 'bl:pick:stop' });
  }, [picking, canPick, hiddenSlots.a, hiddenSlots.b, baseUrl, targetUrl, postToFrame, broadcastStop]);

  // 路由、分支或强制刷新变更时干净退出点选模式
  useEffect(() => {
    if (!pickingRef.current) return;
    stopPicking();
  }, [route, baseRef, targetRef, reloadNonce, stopPicking]);

  // 组件卸载时确保向两侧发送 bl:pick:stop
  useEffect(() => {
    return () => {
      if (pickingRef.current) {
        postToFrame('a', { type: 'bl:pick:stop' });
        postToFrame('b', { type: 'bl:pick:stop' });
      }
    };
  }, [postToFrame]);

  // 父页面按 Esc 键也可干净退出点选模式
  useEffect(() => {
    if (!picking) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        stopPicking();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [picking, stopPicking]);

  // 复用 S1 的 verifyFrameMessage 严格校验来自预览 iframe 的 bl:pick:* 消息
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const verified = verifyFrameMessage(ev, {
        a: { iframeRef: iframeARef, previewUrl: baseUrl },
        b: { iframeRef: iframeBRef, previewUrl: targetUrl },
      });
      if (!verified) return;

      const { slot, data } = verified;
      if (hiddenSlots[slot]) return;

      if (data.type === 'bl:pick:cancelled') {
        if (pickingRef.current) {
          stopPicking();
        }
        return;
      }

      if (data.type === 'bl:pick:selected') {
        if (!pickingRef.current) return;
        const sanitized = sanitizeClientPickedElement(data.element);
        if (!sanitized) return;
        const slotRef = (slot === 'a' ? baseRef : targetRef) || slot.toUpperCase();
        setPickedItems((prev) => {
          const existsIdx = prev.findIndex(
            (item) =>
              item.slot === slot &&
              item.element.selector === sanitized.selector &&
              item.element.domPath === sanitized.domPath,
          );
          if (existsIdx >= 0) {
            const next = [...prev];
            next[existsIdx] = {
              ...next[existsIdx],
              ref: slotRef,
              element: sanitized,
            };
            return next;
          }
          const nextEntry: PickedElementEntry = {
            id: `pick-${++pickSeq}`,
            slot,
            ref: slotRef,
            element: sanitized,
          };
          return [...prev.slice(-19), nextEntry];
        });
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [iframeARef, iframeBRef, baseUrl, targetUrl, baseRef, targetRef, hiddenSlots, stopPicking]);

  const removePicked = useCallback((id: string) => {
    setPickedItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const clearPicked = useCallback(() => {
    setPickedItems([]);
  }, []);

  return {
    picking,
    canPick,
    pickedItems,
    startPicking,
    stopPicking,
    togglePicking,
    removePicked,
    clearPicked,
  };
}
