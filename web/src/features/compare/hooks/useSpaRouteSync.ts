import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { buildFrameUrl } from '../lib/buildFrameUrl';
import { extractFrameOrigin, type FrameSlot } from '../lib/verifyFrameMessage';

export const SPA_NAVIGATE_TIMEOUT_MS = 1500;
const POST_NAVIGATE_RESCAN_DELAY_MS = 350;

export interface SpaRouteSyncSlotInput {
  iframeRef: RefObject<HTMLIFrameElement | null>;
  previewUrl: string | null;
  refName: string | null;
  instanceId: string | null;
  startedAt: number | null;
  hidden: boolean;
}

export interface SpaRouteSyncOptions {
  route: string;
  reloadNonce: number;
  slotA: SpaRouteSyncSlotInput;
  slotB: SpaRouteSyncSlotInput;
  postToFrame: (slot: FrameSlot, payload: Record<string, unknown>) => void;
  rescanSlot?: (slot: FrameSlot) => void;
  timeoutMs?: number;
}

export interface SpaRouteSyncResult {
  baseFrameSrc: string | null;
  targetFrameSrc: string | null;
  onFrameLoadA: () => void;
  onFrameLoadB: () => void;
}

interface SlotSrcState {
  instanceKey: string | null;
  src: string | null;
}

interface PendingNavigation {
  reqId: number;
  route: string;
  instanceKey: string;
  previewUrl: string;
  reloadNonce: number;
  timer: number;
  retriedOnLoad: boolean;
}

function buildInstanceKey(slot: SpaRouteSyncSlotInput, reloadNonce: number): string | null {
  const origin = extractFrameOrigin(slot.previewUrl);
  if (!origin) return null;
  return `${origin}|${slot.refName ?? ''}|${slot.instanceId ?? ''}|${slot.startedAt ?? ''}|${reloadNonce}`;
}

function normalizeSafeRoute(rawRoute: string, previewUrl: string | null): string {
  const trimmed = (rawRoute || '/').trim();
  const prefixed = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const origin = extractFrameOrigin(previewUrl) ?? 'http://127.0.0.1';
  try {
    const candidate = new URL(prefixed, origin);
    if (candidate.origin !== origin) return '/';
    return `${candidate.pathname}${candidate.search}${candidate.hash}`;
  } catch {
    return '/';
  }
}

/**
 * SPA 路由切换无刷新协议：
 * - 当预览实例（origin/端口/分支/实例 ID/reloadNonce）保持不变且 iframe 已挂载时，
 *   仅路由变化不再直接重设 `<iframe src>`，而是向对应 iframe 发送
 *   `postMessage({ __bl_cmd: true, type: 'bl:navigate', route, path: route, reqId }, targetOrigin)`；
 * - 监听同源回执 `type === 'bl:navigated' && reqId === reqId`：
 *   收到 `ok: true` 即完成零白屏无刷新切换；
 * - 若 `timeoutMs`（默认 1500ms）内未收到回执或收到 `ok: false`，自动优雅降级更新 `<iframe src>`；
 * - 实例切换或显式刷新时，直接更新 `<iframe src>` 并取消未完成回执计时器。
 */
export function useSpaRouteSync(options: SpaRouteSyncOptions): SpaRouteSyncResult {
  const {
    route,
    reloadNonce,
    slotA,
    slotB,
    postToFrame,
    rescanSlot,
    timeoutMs = SPA_NAVIGATE_TIMEOUT_MS,
  } = options;

  const instanceKeyA = buildInstanceKey(slotA, reloadNonce);
  const instanceKeyB = buildInstanceKey(slotB, reloadNonce);
  const desiredUrlA = buildFrameUrl(slotA.previewUrl, route, reloadNonce, 'a');
  const desiredUrlB = buildFrameUrl(slotB.previewUrl, route, reloadNonce, 'b');

  const [srcA, setSrcA] = useState<SlotSrcState>(() => ({
    instanceKey: instanceKeyA,
    src: desiredUrlA,
  }));
  const [srcB, setSrcB] = useState<SlotSrcState>(() => ({
    instanceKey: instanceKeyB,
    src: desiredUrlB,
  }));

  const effectiveSrcA =
    instanceKeyA === null ? null : srcA.instanceKey === instanceKeyA ? srcA.src : desiredUrlA;
  const effectiveSrcB =
    instanceKeyB === null ? null : srcB.instanceKey === instanceKeyB ? srcB.src : desiredUrlB;

  const reqIdRef = useRef(0);
  const fallbackNonceRef = useRef(100000);
  const pendingRef = useRef<Partial<Record<FrameSlot, PendingNavigation>>>({});
  const rescanTimersRef = useRef<Partial<Record<FrameSlot, number>>>({});
  const prevStateRef = useRef<{
    route: string;
    instanceKeyA: string | null;
    instanceKeyB: string | null;
  }>({
    route,
    instanceKeyA,
    instanceKeyB,
  });

  const latestRef = useRef({
    slotA,
    slotB,
    instanceKeyA,
    instanceKeyB,
    postToFrame,
    rescanSlot,
    timeoutMs,
  });
  latestRef.current = {
    slotA,
    slotB,
    instanceKeyA,
    instanceKeyB,
    postToFrame,
    rescanSlot,
    timeoutMs,
  };

  const clearPending = useCallback((slot: FrameSlot) => {
    const existing = pendingRef.current[slot];
    if (existing) {
      window.clearTimeout(existing.timer);
      delete pendingRef.current[slot];
    }
  }, []);

  const clearRescanTimer = useCallback((slot: FrameSlot) => {
    const timer = rescanTimersRef.current[slot];
    if (timer !== undefined) {
      window.clearTimeout(timer);
      delete rescanTimersRef.current[slot];
    }
  }, []);

  const applyFallbackSrc = useCallback(
    (slot: FrameSlot, pending: PendingNavigation) => {
      const currentInstanceKey =
        slot === 'a' ? latestRef.current.instanceKeyA : latestRef.current.instanceKeyB;
      if (currentInstanceKey !== pending.instanceKey) return;
      const setSrc = slot === 'a' ? setSrcA : setSrcB;
      const baseFallbackUrl = buildFrameUrl(
        pending.previewUrl,
        pending.route,
        pending.reloadNonce,
        slot,
      );
      if (!baseFallbackUrl) return;
      setSrc((prev) => {
        if (prev.instanceKey !== pending.instanceKey) return prev;
        // 若此前经过多次 SPA 无刷新导航后回到初始路由，直接复写相同 src 不会触发重载，需追加 _bl 强制导航
        if (prev.src === baseFallbackUrl) {
          fallbackNonceRef.current += 1;
          const forcedUrl = buildFrameUrl(
            pending.previewUrl,
            pending.route,
            Math.max(pending.reloadNonce, fallbackNonceRef.current),
            slot,
          );
          return { instanceKey: pending.instanceKey, src: forcedUrl ?? baseFallbackUrl };
        }
        return { instanceKey: pending.instanceKey, src: baseFallbackUrl };
      });
    },
    [],
  );

  // 监听来自双侧预览 iframe 的 bl:navigated 回执（严格校验 source、origin、可选 slot 与 reqId）
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const raw = ev.data;
      if (!raw || typeof raw !== 'object') return;
      const data = raw as Record<string, unknown>;
      if (data.type !== 'bl:navigated') return;
      if (data.__bl !== undefined && data.__bl !== true) return;
      if (ev.source == null) return;

      const { slotA: curA, slotB: curB, rescanSlot: curRescan } = latestRef.current;
      const winA = curA.iframeRef.current?.contentWindow ?? null;
      const winB = curB.iframeRef.current?.contentWindow ?? null;
      if (winA !== null && winB !== null && winA === winB) return;

      let matchedSlot: FrameSlot | null = null;
      let matchedPreviewUrl: string | null = null;
      let matchedHidden = false;
      if (winA !== null && ev.source === winA) {
        matchedSlot = 'a';
        matchedPreviewUrl = curA.previewUrl;
        matchedHidden = curA.hidden;
      } else if (winB !== null && ev.source === winB) {
        matchedSlot = 'b';
        matchedPreviewUrl = curB.previewUrl;
        matchedHidden = curB.hidden;
      } else {
        return;
      }

      const declaredSlot = data.slot;
      if (declaredSlot !== undefined && declaredSlot !== '' && declaredSlot !== matchedSlot) {
        return;
      }

      const expectedOrigin = extractFrameOrigin(matchedPreviewUrl);
      if (!expectedOrigin || ev.origin !== expectedOrigin) {
        return;
      }

      const pending = pendingRef.current[matchedSlot];
      if (!pending || data.reqId !== pending.reqId) {
        return;
      }

      clearPending(matchedSlot);

      if (data.ok === true) {
        if (!matchedHidden && curRescan) {
          clearRescanTimer(matchedSlot);
          rescanTimersRef.current[matchedSlot] = window.setTimeout(() => {
            delete rescanTimersRef.current[matchedSlot];
            const latestSlot =
              matchedSlot === 'a' ? latestRef.current.slotA : latestRef.current.slotB;
            if (!latestSlot.hidden) {
              latestRef.current.rescanSlot?.(matchedSlot!);
            }
          }, POST_NAVIGATE_RESCAN_DELAY_MS);
        }
        return;
      }

      // 显式收到 ok: false（如不支持 pushState 或目标判定失败）立即优雅降级更新 iframe.src
      applyFallbackSrc(matchedSlot, pending);
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [applyFallbackSrc, clearPending, clearRescanTimer]);

  // 协调实例切换（直接更新 src）与纯路由切换（postMessage bl:navigate + 超时降级）
  useEffect(() => {
    const prev = prevStateRef.current;
    const routeChanged = prev.route !== route;
    const keyAChanged = prev.instanceKeyA !== instanceKeyA;
    const keyBChanged = prev.instanceKeyB !== instanceKeyB;
    prevStateRef.current = { route, instanceKeyA, instanceKeyB };

    if (keyAChanged) {
      clearPending('a');
      clearRescanTimer('a');
      setSrcA({ instanceKey: instanceKeyA, src: desiredUrlA });
    }
    if (keyBChanged) {
      clearPending('b');
      clearRescanTimer('b');
      setSrcB({ instanceKey: instanceKeyB, src: desiredUrlB });
    }

    if (!routeChanged) return;

    const slotsToNavigate: Array<{
      slot: FrameSlot;
      input: SpaRouteSyncSlotInput;
      instanceKey: string;
      desiredUrl: string | null;
      setSrc: React.Dispatch<React.SetStateAction<SlotSrcState>>;
    }> = [];

    if (!keyAChanged && instanceKeyA !== null) {
      slotsToNavigate.push({
        slot: 'a',
        input: latestRef.current.slotA,
        instanceKey: instanceKeyA,
        desiredUrl: desiredUrlA,
        setSrc: setSrcA,
      });
    }
    if (!keyBChanged && instanceKeyB !== null) {
      slotsToNavigate.push({
        slot: 'b',
        input: latestRef.current.slotB,
        instanceKey: instanceKeyB,
        desiredUrl: desiredUrlB,
        setSrc: setSrcB,
      });
    }

    if (slotsToNavigate.length === 0) return;

    const reqId = ++reqIdRef.current;
    const waitMs = latestRef.current.timeoutMs;

    for (const item of slotsToNavigate) {
      const { slot, input, instanceKey, desiredUrl, setSrc } = item;
      clearPending(slot);
      clearRescanTimer(slot);

      const safeRoute = normalizeSafeRoute(route, input.previewUrl);
      const prevSafeRoute = normalizeSafeRoute(prev.route, input.previewUrl);
      if (safeRoute === prevSafeRoute) continue;

      const contentWindow = input.iframeRef.current?.contentWindow ?? null;
      if (!contentWindow || !input.previewUrl) {
        // iframe 尚未挂载（如处于 code/matrix 首次未展开 visual 舞台），直接同步初始 src
        setSrc({ instanceKey, src: desiredUrl });
        continue;
      }

      const pending: PendingNavigation = {
        reqId,
        route: safeRoute,
        instanceKey,
        previewUrl: input.previewUrl,
        reloadNonce,
        retriedOnLoad: false,
        timer: 0,
      };
      pending.timer = window.setTimeout(() => {
        if (pendingRef.current[slot]?.reqId !== reqId) return;
        delete pendingRef.current[slot];
        applyFallbackSrc(slot, pending);
      }, waitMs);

      pendingRef.current[slot] = pending;
      latestRef.current.postToFrame(slot, {
        type: 'bl:navigate',
        route: safeRoute,
        path: safeRoute,
        reqId,
      });
    }
  }, [
    route,
    reloadNonce,
    instanceKeyA,
    instanceKeyB,
    desiredUrlA,
    desiredUrlB,
    applyFallbackSrc,
    clearPending,
    clearRescanTimer,
  ]);

  // 若初始加载尚未完成时提前收到路由切换，iframe load 完成后补发一次同 reqId 指令立即生效
  const handleFrameLoad = useCallback((slot: FrameSlot) => {
    const pending = pendingRef.current[slot];
    if (!pending || pending.retriedOnLoad) return;
    pending.retriedOnLoad = true;
    latestRef.current.postToFrame(slot, {
      type: 'bl:navigate',
      route: pending.route,
      path: pending.route,
      reqId: pending.reqId,
    });
  }, []);

  const onFrameLoadA = useCallback(() => handleFrameLoad('a'), [handleFrameLoad]);
  const onFrameLoadB = useCallback(() => handleFrameLoad('b'), [handleFrameLoad]);

  useEffect(() => {
    return () => {
      clearPending('a');
      clearPending('b');
      clearRescanTimer('a');
      clearRescanTimer('b');
    };
  }, [clearPending, clearRescanTimer]);

  return {
    baseFrameSrc: effectiveSrcA,
    targetFrameSrc: effectiveSrcB,
    onFrameLoadA,
    onFrameLoadB,
  };
}
