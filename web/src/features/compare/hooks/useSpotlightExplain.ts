import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { api } from '../../../api';
import { isMockedApiFn } from '../../../api/aiStream';
import { isAbortError } from '../../../api/client';
import { useRepoStore, type CompareSurface } from '../../../stores';
import type {
  SpotlightBatchItemInput,
  SpotlightExplainRequest,
  SpotlightExplainResponse,
} from '../../../types';
import { toSpotlightElementSnapshot, type LiveDiffSpot } from '../lib/computeLiveDiffs';
import {
  hasPartialSpotlightContent,
  parsePartialSpotlightExplain,
  type PartialSpotlightExplain,
} from '../lib/partialJsonExplain';
import {
  parseSpotlightClickMessage,
  parseSpotlightHoverMessage,
  verifyFrameMessage,
  type FrameSlot,
} from '../lib/verifyFrameMessage';
import type { HiddenSlots } from './useFrameBridge';

export interface SpotlightAnchorRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ActiveSpotlightExplain {
  spot: LiveDiffSpot;
  sideClicked: FrameSlot;
  anchorRect: SpotlightAnchorRect;
  loading: boolean;
  streaming?: boolean;
  streamStatus?: string | null;
  partial?: PartialSpotlightExplain | null;
  error: string | null;
  data: SpotlightExplainResponse | null;
}

interface UseSpotlightExplainOptions {
  active?: boolean;
  autoPreloadAi?: boolean;
  baseRef: string | null;
  targetRef: string | null;
  route: string;
  reloadNonce: number;
  compareSurface: CompareSurface;
  liveDiffs: LiveDiffSpot[];
  spotlightEnabled: boolean;
  spotlightPaused: boolean;
  picking: boolean;
  iframeARef: RefObject<HTMLIFrameElement | null>;
  iframeBRef: RefObject<HTMLIFrameElement | null>;
  basePreviewUrl: string | null;
  targetPreviewUrl: string | null;
  hiddenSlots: HiddenSlots;
  onEnableSpotlight: () => void;
  onStopPicking: () => void;
  onSelectDiffIdx: (idx: number) => void;
  onHoverSpotChange?: (id: number | null) => void;
}

const MAX_CACHE_SIZE = 64;

export interface SpotlightExplainCacheContext {
  repoPath?: string | null;
  aiFingerprint?: string;
  reloadNonce?: number;
}

export function buildSpotlightExplainCacheKey(
  req: SpotlightExplainRequest,
  ctx: SpotlightExplainCacheContext = {},
): string {
  return JSON.stringify([
    ctx.repoPath ?? '',
    ctx.aiFingerprint ?? '',
    ctx.reloadNonce ?? 0,
    req.baseRef,
    req.targetRef,
    req.route,
    req.spotId,
    req.kind,
    req.label,
    req.elementA ?? null,
    req.elementB ?? null,
  ]);
}

function defaultAnchorRect(): SpotlightAnchorRect {
  const vw = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
  return {
    left: Math.max(24, Math.round(vw * 0.42)),
    top: 180,
    width: 120,
    height: 44,
  };
}

export function useSpotlightExplain({
  active = true,
  autoPreloadAi,
  baseRef,
  targetRef,
  route,
  reloadNonce,
  compareSurface,
  liveDiffs,
  spotlightEnabled,
  spotlightPaused,
  picking,
  iframeARef,
  iframeBRef,
  basePreviewUrl,
  targetPreviewUrl,
  hiddenSlots,
  onEnableSpotlight,
  onStopPicking,
  onSelectDiffIdx,
  onHoverSpotChange,
}: UseSpotlightExplainOptions) {
  const [aiExplainMode, setAiExplainMode] = useState(false);
  const [activeExplain, setActiveExplain] = useState<ActiveSpotlightExplain | null>(null);
  const hoveredSpotIdRef = useRef<number | null>(null);

  const repoPath = useRepoStore((s) => s.repo?.repoPath ?? null);
  const repoHash = useRepoStore((s) => s.repo?.repoHash ?? '');
  const storeAutoPreloadAi = useRepoStore((s) => s.config?.ai?.autoPreloadAi);
  const effectiveAutoPreloadAi = autoPreloadAi ?? storeAutoPreloadAi !== false;
  const aiFingerprint = useRepoStore((s) =>
    s.config?.ai
      ? `${s.config.ai.provider}|${s.config.ai.model}|${s.config.ai.baseUrl}|${s.config.ai.hasApiKey ? 1 : 0}`
      : '',
  );

  const cacheRef = useRef<Map<string, SpotlightExplainResponse>>(new Map());
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const activePreloadScopeRef = useRef<string | null>(null);
  const lastPreloadedKeyRef = useRef<string | null>(null);

  const setHoveredSpot = useCallback(
    (nextId: number | null) => {
      if (hoveredSpotIdRef.current === nextId) return;
      hoveredSpotIdRef.current = nextId;
      onHoverSpotChange?.(nextId);
    },
    [onHoverSpotChange],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const abortInFlight = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const closeExplain = useCallback(() => {
    abortInFlight();
    setActiveExplain(null);
  }, [abortInFlight]);

  const disableAiExplainMode = useCallback(() => {
    abortInFlight();
    setAiExplainMode(false);
    setHoveredSpot(null);
    setActiveExplain(null);
  }, [abortInFlight, setHoveredSpot]);

  const toggleAiExplainMode = useCallback(() => {
    if (aiExplainMode) {
      abortInFlight();
      setAiExplainMode(false);
      setHoveredSpot(null);
      setActiveExplain(null);
      return;
    }
    onEnableSpotlight();
    onStopPicking();
    setAiExplainMode(true);
  }, [aiExplainMode, abortInFlight, onEnableSpotlight, onStopPicking, setHoveredSpot]);

  // 双向礼貌互斥：开启点选元素或关闭红框高亮时自动关闭 AI 讲解与浮窗
  useEffect(() => {
    if ((picking || !spotlightEnabled) && aiExplainMode) {
      disableAiExplainMode();
    }
  }, [picking, spotlightEnabled, aiExplainMode, disableAiExplainMode]);

  // 路由、分支、仓库、刷新、非视觉舞台或暂停高亮（blend / single / 按住对比原版）时自动关闭浮窗与 hover
  useEffect(() => {
    abortInFlight();
    setHoveredSpot(null);
    setActiveExplain(null);
  }, [
    repoPath,
    route,
    baseRef,
    targetRef,
    reloadNonce,
    compareSurface,
    spotlightPaused,
    abortInFlight,
    setHoveredSpot,
  ]);

  useEffect(() => {
    if (liveDiffs.length === 0) {
      abortInFlight();
      setHoveredSpot(null);
      setActiveExplain(null);
    }
  }, [liveDiffs.length, abortInFlight, setHoveredSpot]);

  // 后台静默批量预加载红框 AI 讲解（防抖 500ms + 签名去重；切路由/切分支/切仓/离场自动取消）
  const normalizedRoute = route.trim() || '/';
  const preloadSpots = useMemo<SpotlightBatchItemInput[]>(
    () =>
      liveDiffs.slice(0, 20).map((spot) => ({
        spotId: spot.id,
        kind: spot.kind,
        label: spot.label,
        elementA: toSpotlightElementSnapshot(spot.itemA),
        elementB: toSpotlightElementSnapshot(spot.itemB),
      })),
    [liveDiffs],
  );
  const preloadSpotsSignature = useMemo(
    () =>
      preloadSpots.length > 0
        ? JSON.stringify(
            preloadSpots.map((s) => [
              s.spotId,
              s.kind,
              s.label,
              s.elementA?.text ?? '',
              s.elementB?.text ?? '',
              s.elementA?.bg ?? '',
              s.elementB?.bg ?? '',
              s.elementA?.color ?? '',
              s.elementB?.color ?? '',
            ]),
          )
        : '',
    [preloadSpots],
  );
  const preloadSpotsRef = useRef<SpotlightBatchItemInput[]>(preloadSpots);
  preloadSpotsRef.current = preloadSpots;

  useEffect(() => {
    const canPreload =
      effectiveAutoPreloadAi &&
      active &&
      compareSurface === 'visual' &&
      !spotlightPaused &&
      Boolean(baseRef && targetRef) &&
      preloadSpotsSignature.length > 0;

    if (!canPreload || !baseRef || !targetRef) {
      const prevScope = activePreloadScopeRef.current;
      if (prevScope) {
        activePreloadScopeRef.current = null;
        lastPreloadedKeyRef.current = null;
        void api.preloadAi({ kind: 'cancel', scopeKey: prevScope }).catch(() => {});
      }
      return;
    }

    const scopeKey = `spotlight::${repoHash || repoPath || 'repo'}::${baseRef}::${targetRef}::${normalizedRoute}`;
    const dedupeKey = `${scopeKey}::${aiFingerprint}::${reloadNonce}::${preloadSpotsSignature}`;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || !mountedRef.current) return;
      if (lastPreloadedKeyRef.current === dedupeKey) return;
      const spots = preloadSpotsRef.current;
      if (spots.length === 0) return;
      lastPreloadedKeyRef.current = dedupeKey;
      activePreloadScopeRef.current = scopeKey;
      void api
        .preloadAi({
          kind: 'spotlight-batch',
          baseRef,
          targetRef,
          route: normalizedRoute,
          spots,
          scopeKey,
        })
        .catch(() => {});
    }, 500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (activePreloadScopeRef.current === scopeKey) {
        activePreloadScopeRef.current = null;
        lastPreloadedKeyRef.current = null;
        void api.preloadAi({ kind: 'cancel', scopeKey }).catch(() => {});
      }
    };
  }, [
    effectiveAutoPreloadAi,
    active,
    compareSurface,
    spotlightPaused,
    baseRef,
    targetRef,
    normalizedRoute,
    repoHash,
    repoPath,
    aiFingerprint,
    reloadNonce,
    preloadSpotsSignature,
  ]);

  const explainSpot = useCallback(
    (
      spot: LiveDiffSpot,
      sideClicked: FrameSlot,
      anchorRect: SpotlightAnchorRect,
      refresh = false,
    ) => {
      if (!baseRef || !targetRef) return;

      const payload: SpotlightExplainRequest = {
        baseRef,
        targetRef,
        route: route.trim() || '/',
        spotId: spot.id,
        kind: spot.kind,
        label: spot.label,
        sideClicked,
        elementA: toSpotlightElementSnapshot(spot.itemA),
        elementB: toSpotlightElementSnapshot(spot.itemB),
        ...(refresh ? { refresh: true } : {}),
      };

      const cacheKey = buildSpotlightExplainCacheKey(payload, {
        repoPath,
        aiFingerprint,
        reloadNonce,
      });
      if (!refresh) {
        const hit = cacheRef.current.get(cacheKey);
        if (hit) {
          abortInFlight();
          setActiveExplain({
            spot,
            sideClicked,
            anchorRect,
            loading: false,
            streaming: false,
            streamStatus: null,
            partial: null,
            error: null,
            data: { ...hit, cached: true },
          });
          return;
        }
      }

      abortInFlight();
      const controller = new AbortController();
      abortRef.current = controller;

      setActiveExplain({
        spot,
        sideClicked,
        anchorRect,
        loading: true,
        streaming: true,
        streamStatus: '正在连接 AI 讲解…',
        partial: null,
        error: null,
        data: null,
      });

      let finalized = false;
      const commitSuccess = (res: SpotlightExplainResponse, cachedFlag?: boolean) => {
        if (finalized || !mountedRef.current || controller.signal.aborted) return;
        finalized = true;
        const finalRes = cachedFlag ? { ...res, cached: true } : res;
        if (cacheRef.current.size >= MAX_CACHE_SIZE) {
          const oldestKey = cacheRef.current.keys().next().value;
          if (oldestKey !== undefined) cacheRef.current.delete(oldestKey);
        }
        cacheRef.current.set(cacheKey, finalRes);
        setActiveExplain((prev) =>
          prev && prev.spot.id === spot.id
            ? {
                ...prev,
                loading: false,
                streaming: false,
                streamStatus: null,
                partial: null,
                error: null,
                data: finalRes,
              }
            : prev,
        );
      };

      const commitError = (err: unknown) => {
        if (finalized || !mountedRef.current || controller.signal.aborted || isAbortError(err)) {
          return;
        }
        finalized = true;
        const msg = err instanceof Error ? err.message : '暂时无法获取 AI 差异讲解';
        setActiveExplain((prev) =>
          prev && prev.spot.id === spot.id
            ? {
                ...prev,
                loading: false,
                streaming: false,
                streamStatus: null,
                partial: null,
                error: msg,
              }
            : prev,
        );
      };

      const useLegacySpy =
        isMockedApiFn(api.explainSpotlightDiff) && !isMockedApiFn(api.streamSpotlightExplain);

      if (useLegacySpy) {
        void api
          .explainSpotlightDiff(payload, controller.signal)
          .then((res) => commitSuccess(res))
          .catch(commitError);
        return;
      }

      let rawBuffer = '';
      void api
        .streamSpotlightExplain(
          payload,
          {
            onStatus: (message) => {
              if (!mountedRef.current || controller.signal.aborted) return;
              setActiveExplain((prev) =>
                prev && prev.spot.id === spot.id ? { ...prev, streamStatus: message } : prev,
              );
            },
            onDelta: (chunk) => {
              if (!mountedRef.current || controller.signal.aborted) return;
              rawBuffer += chunk;
              const partial = parsePartialSpotlightExplain(rawBuffer);
              if (hasPartialSpotlightContent(partial)) {
                setActiveExplain((prev) =>
                  prev && prev.spot.id === spot.id ? { ...prev, partial } : prev,
                );
              }
            },
            onDone: (res, cached) => {
              commitSuccess(res, cached);
            },
          },
          controller.signal,
        )
        .then((res) => {
          commitSuccess(res);
        })
        .catch(commitError);
    },
    [abortInFlight, aiFingerprint, baseRef, reloadNonce, repoPath, route, targetRef],
  );

  const retryExplain = useCallback(
    (refresh = false) => {
      if (!activeExplain) return;
      explainSpot(activeExplain.spot, activeExplain.sideClicked, activeExplain.anchorRect, refresh);
    },
    [activeExplain, explainSpot],
  );

  const explainSpotAt = useCallback(
    (idx: number) => {
      const nextSpot = liveDiffs[idx];
      if (!nextSpot) return;
      explainSpot(
        nextSpot,
        activeExplain?.sideClicked ?? 'b',
        activeExplain?.anchorRect ?? defaultAnchorRect(),
        false,
      );
    },
    [activeExplain, explainSpot, liveDiffs],
  );

  const interactive =
    aiExplainMode &&
    compareSurface === 'visual' &&
    spotlightEnabled &&
    !spotlightPaused &&
    !picking &&
    liveDiffs.length > 0;

  // 监听来自双侧预览 iframe 的 bl:spotlight-hover 与 bl:spotlight-click（经同源校验）
  useEffect(() => {
    if (!interactive) return;

    const onMessage = (ev: MessageEvent) => {
      const verified = verifyFrameMessage(ev, {
        a: { iframeRef: iframeARef, previewUrl: basePreviewUrl },
        b: { iframeRef: iframeBRef, previewUrl: targetPreviewUrl },
      });
      if (!verified) return;
      if (hiddenSlots[verified.slot]) return;

      const hover = parseSpotlightHoverMessage(verified.data);
      if (hover) {
        setHoveredSpot(hover.id);
        return;
      }

      const click = parseSpotlightClickMessage(verified.data);
      if (click) {
        const spotIdx = liveDiffs.findIndex((d) => d.id === click.id);
        if (spotIdx < 0) return;
        const spot = liveDiffs[spotIdx];
        const iframeEl = verified.slot === 'a' ? iframeARef.current : iframeBRef.current;
        const frameRect = iframeEl?.getBoundingClientRect();
        let anchorRect: SpotlightAnchorRect = click.rect;
        if (frameRect && frameRect.width > 0 && frameRect.height > 0) {
          const rawLeft = frameRect.left + click.rect.left;
          const rawTop = frameRect.top + click.rect.top;
          const visLeft = Math.max(frameRect.left, Math.min(frameRect.right, rawLeft));
          const visTop = Math.max(frameRect.top, Math.min(frameRect.bottom, rawTop));
          const visRight = Math.max(visLeft, Math.min(frameRect.right, rawLeft + click.rect.width));
          const visBottom = Math.max(visTop, Math.min(frameRect.bottom, rawTop + click.rect.height));
          anchorRect = {
            left: visLeft,
            top: visTop,
            width: visRight - visLeft,
            height: visBottom - visTop,
          };
        } else if (frameRect) {
          anchorRect = {
            left: frameRect.left + click.rect.left,
            top: frameRect.top + click.rect.top,
            width: click.rect.width,
            height: click.rect.height,
          };
        }

        onSelectDiffIdx(spotIdx);
        explainSpot(spot, verified.slot, anchorRect, false);
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    interactive,
    iframeARef,
    iframeBRef,
    basePreviewUrl,
    targetPreviewUrl,
    hiddenSlots,
    liveDiffs,
    onSelectDiffIdx,
    explainSpot,
    setHoveredSpot,
  ]);

  return {
    aiExplainMode,
    interactive,
    activeExplain,
    toggleAiExplainMode,
    disableAiExplainMode,
    closeExplain,
    retryExplain,
    explainSpotAt,
  };
}
