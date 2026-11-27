import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { api } from '../../../api';
import type { PickedElement } from '../../../types';
import { sanitizeClientPickedElement } from '../lib/pickedElement';
import { verifyFrameMessage, type FrameSlot } from '../lib/verifyFrameMessage';
import type { HiddenSlots } from './useFrameBridge';

export interface PickedElementEntry {
  id: string;
  slot: FrameSlot;
  ref: string;
  /** 点选发生时该预览槽位的实际路由（包含预览内部 SPA 导航后的最新路由） */
  route: string;
  element: PickedElement;
  /** 服务端正在校验 source.file（含工作树软链校验）时为 true；完成前绝不展示未验证源码路径 */
  sourceVerifying?: boolean;
}

interface UseElementPickerOptions {
  iframeARef: RefObject<HTMLIFrameElement | null>;
  iframeBRef: RefObject<HTMLIFrameElement | null>;
  /** 直接来自实例对象的受信任预览地址（不经 route 拼接），用于 verifyFrameMessage 同源校验 */
  basePreviewUrl: string | null;
  targetPreviewUrl: string | null;
  /** 当前就绪预览实例的唯一 ID，供服务端校验端点绑定具体实例 worktree */
  baseInstanceId: string | null;
  targetInstanceId: string | null;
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
  basePreviewUrl,
  targetPreviewUrl,
  baseInstanceId,
  targetInstanceId,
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

  const prevRouteRef = useRef(route);
  const prevBaseRef = useRef(baseRef);
  const prevTargetRef = useRef(targetRef);
  const prevBaseInstanceIdRef = useRef(baseInstanceId);
  const prevTargetInstanceIdRef = useRef(targetInstanceId);
  const slotRoutesRef = useRef<{ a: string; b: string }>({ a: route, b: route });
  const routeEpochRef = useRef(0);
  const slotEpochRef = useRef<{ a: number; b: number }>({ a: 0, b: 0 });
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const canPick = Boolean((!hiddenSlots.a && basePreviewUrl) || (!hiddenSlots.b && targetPreviewUrl));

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
    if (!hiddenSlots.a && basePreviewUrl) {
      postToFrame('a', { type: 'bl:pick:start' });
    }
    if (!hiddenSlots.b && targetPreviewUrl) {
      postToFrame('b', { type: 'bl:pick:start' });
    }
  }, [canPick, hiddenSlots.a, hiddenSlots.b, basePreviewUrl, targetPreviewUrl, postToFrame]);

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
    postToFrame('a', { type: !hiddenSlots.a && basePreviewUrl ? 'bl:pick:start' : 'bl:pick:stop' });
    postToFrame('b', { type: !hiddenSlots.b && targetPreviewUrl ? 'bl:pick:start' : 'bl:pick:stop' });
  }, [
    picking,
    canPick,
    hiddenSlots.a,
    hiddenSlots.b,
    basePreviewUrl,
    targetPreviewUrl,
    postToFrame,
    broadcastStop,
  ]);

  // 父级路由变化时清空全部已点选元素并重置双槽位最新路由
  useEffect(() => {
    if (prevRouteRef.current !== route) {
      prevRouteRef.current = route;
      slotRoutesRef.current = { a: route, b: route };
      routeEpochRef.current += 1;
      setPickedItems([]);
      if (pickingRef.current) {
        stopPicking();
      }
    }
  }, [route, stopPicking]);

  // 切换原版 A 分支或其实例重建时，清理 slot A 的失效已点选元素并使在途校验失效
  useEffect(() => {
    if (prevBaseRef.current !== baseRef || prevBaseInstanceIdRef.current !== baseInstanceId) {
      prevBaseRef.current = baseRef;
      prevBaseInstanceIdRef.current = baseInstanceId;
      slotRoutesRef.current.a = route;
      slotEpochRef.current.a += 1;
      setPickedItems((prev) => prev.filter((item) => item.slot !== 'a'));
      if (pickingRef.current) {
        stopPicking();
      }
    }
  }, [baseRef, baseInstanceId, route, stopPicking]);

  // 切换对比 B 分支或其实例重建时，清理 slot B 的失效已点选元素并使在途校验失效
  useEffect(() => {
    if (prevTargetRef.current !== targetRef || prevTargetInstanceIdRef.current !== targetInstanceId) {
      prevTargetRef.current = targetRef;
      prevTargetInstanceIdRef.current = targetInstanceId;
      slotRoutesRef.current.b = route;
      slotEpochRef.current.b += 1;
      setPickedItems((prev) => prev.filter((item) => item.slot !== 'b'));
      if (pickingRef.current) {
        stopPicking();
      }
    }
  }, [targetRef, targetInstanceId, route, stopPicking]);

  // 强制刷新预览时退出点选模式
  useEffect(() => {
    if (reloadNonce > 0 && pickingRef.current) {
      stopPicking();
    }
  }, [reloadNonce, stopPicking]);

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

  // 复用 S1 的 verifyFrameMessage 严格校验来自预览 iframe 的 bl:pick:* 与 bl:route 消息
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const verified = verifyFrameMessage(ev, {
        a: { iframeRef: iframeARef, previewUrl: basePreviewUrl },
        b: { iframeRef: iframeBRef, previewUrl: targetPreviewUrl },
      });
      if (!verified) return;

      const { slot, data } = verified;
      if (hiddenSlots[slot]) return;

      // 消费预览内部 SPA 导航事件：清理对应槽位旧卡片、使在途校验失效并记录该槽位最新实际路由
      if (data.type === 'bl:route' && typeof data.route === 'string') {
        const nextRoute = data.route.trim() || '/';
        if (slotRoutesRef.current[slot] !== nextRoute) {
          slotRoutesRef.current[slot] = nextRoute;
          slotEpochRef.current[slot] += 1;
          setPickedItems((prev) => prev.filter((item) => item.slot !== slot));
        }
        return;
      }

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
        const slotInstanceId = slot === 'a' ? baseInstanceId : targetInstanceId;
        const currentSlotRoute = slotRoutesRef.current[slot] || route;
        const needsServerSourceCheck = Boolean(sanitized.source);
        // 严格 fail-closed：在服务端完成仓库/worktree 软链校验前，不把未校验的 source 展示或带入任务上下文
        const initialElement: PickedElement = needsServerSourceCheck
          ? { ...sanitized, source: undefined }
          : sanitized;

        const capturedRouteEpoch = routeEpochRef.current;
        const capturedSlotEpoch = slotEpochRef.current[slot];
        const entryId = `pick-${++pickSeq}`;

        setPickedItems((prev) => {
          const existsIdx = prev.findIndex(
            (item) =>
              item.slot === slot &&
              item.element.selector === initialElement.selector &&
              item.element.domPath === initialElement.domPath,
          );
          if (existsIdx >= 0) {
            const next = [...prev];
            next[existsIdx] = {
              id: entryId,
              slot,
              ref: slotRef,
              route: currentSlotRoute,
              element: initialElement,
              sourceVerifying: needsServerSourceCheck,
            };
            return next;
          }
          const nextEntry: PickedElementEntry = {
            id: entryId,
            slot,
            ref: slotRef,
            route: currentSlotRoute,
            element: initialElement,
            sourceVerifying: needsServerSourceCheck,
          };
          return [...prev.slice(-19), nextEntry];
        });

        if (needsServerSourceCheck) {
          void api
            .sanitizePickedElements({
              ref: slotRef,
              ...(slotRef !== '__working__' && slotInstanceId ? { instanceId: slotInstanceId } : {}),
              elements: [sanitized],
            })
            .then((res) => {
              if (
                !mountedRef.current ||
                routeEpochRef.current !== capturedRouteEpoch ||
                slotEpochRef.current[slot] !== capturedSlotEpoch
              ) {
                return;
              }
              const verifiedEl = Array.isArray(res?.elements) ? res.elements[0] : null;
              setPickedItems((prev) =>
                prev.map((item) => {
                  if (item.id !== entryId) return item;
                  return {
                    ...item,
                    element: verifiedEl ?? initialElement,
                    sourceVerifying: false,
                  };
                }),
              );
            })
            .catch(() => {
              if (
                !mountedRef.current ||
                routeEpochRef.current !== capturedRouteEpoch ||
                slotEpochRef.current[slot] !== capturedSlotEpoch
              ) {
                return;
              }
              // 后端校验不可达时保持 fail-closed（丢弃 source，保留选择器与样式）
              setPickedItems((prev) =>
                prev.map((item) =>
                  item.id === entryId ? { ...item, sourceVerifying: false } : item,
                ),
              );
            });
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    iframeARef,
    iframeBRef,
    basePreviewUrl,
    targetPreviewUrl,
    baseInstanceId,
    targetInstanceId,
    baseRef,
    targetRef,
    route,
    hiddenSlots,
    stopPicking,
  ]);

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
