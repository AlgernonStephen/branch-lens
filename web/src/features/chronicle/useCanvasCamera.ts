import { useCallback, useEffect, useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import {
  DEFAULT_FIT_PADDING,
  centerOnSafeArea,
  clampZoom,
  computeInitialCanvasCamera,
  computeResetZoom100Camera,
  createZoomAnchor,
  fitBounds,
  fitSelectionBounds,
  multiplicativeZoomTarget,
  resolveReadableNodeZoom,
  stepZoom,
  wheelPanDelta,
  wheelZoomDelta,
  zoomAt,
  type CameraState,
  type ViewportSize,
  type WorldRect,
  type ZoomAnimationState,
} from './canvas/camera';
import type { Point } from './canvas/regionIndex';
import { OVERVIEW_ZOOM } from './canvas/regionPlan';
import type { RegionSchedulerHandle } from './ChronicleCanvasContent';
import type { EdgeDragUpdater } from './ChronicleCanvasItems';
import {
  SWIMLANE_LEFT_RAIL,
  SWIMLANE_NODE_H,
  SWIMLANE_PHASE_HEADER_H,
  SWIMLANE_ROW_GAP,
  SWIMLANE_STICKY_PILL_GUTTER_OFFSET,
  SWIMLANE_STICKY_PILL_H,
} from './chronicleMeta';

const DRAG_THRESHOLD_PX = 5;
const WHEEL_FLUSH_DELAY_MS = 150;
const FALLBACK_VIEWPORT: ViewportSize = { width: 1000, height: 640 };

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest('input, textarea, select') !== null ||
    target.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}

function prefersReducedMotion(): boolean {
  try {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

function sameCamera(a: CameraState | null, b: CameraState | null): boolean {
  if (!a || !b) return false;
  return (
    Math.abs(a.x - b.x) < 1e-6 &&
    Math.abs(a.y - b.y) < 1e-6 &&
    Math.abs(a.zoom - b.zoom) < 1e-6
  );
}

export interface UseCanvasCameraOptions {
  viewportRef: RefObject<HTMLDivElement | null>;
  stageRef: RefObject<HTMLDivElement | null>;
  svgWorldGroupRef: RefObject<SVGGElement | null>;
  stickyRailRef?: RefObject<HTMLDivElement | null>;
  zoomPctTextRef: RefObject<HTMLSpanElement | null>;
  zoomPctBtnRef: RefObject<HTMLButtonElement | null>;
  schedulerRef: RefObject<RegionSchedulerHandle | null>;
  edgeDragUpdaterRef: RefObject<EdgeDragUpdater | null>;
  repoKey?: string;
  initialCamera: CameraState | null;
  initialCameraInitialized: boolean;
  /** Optional controlled camera prop for standalone usages (e.g. unit tests). */
  externalCamera?: CameraState | null;
  arrangeSeq: number;
  allCardRects: ReadonlyArray<{ id: string; rect: WorldRect }>;
  /** Extra world rects (e.g. left lane rail & leading/trailing collapsed trunk pills) framed by initial fit and fitAll. */
  fitExtraRects?: ReadonlyArray<WorldRect>;
  /** Optional preferred recent active node (e.g. working tree / latest node) for large-graph initial landing & centerCurrent. */
  recentFocusNodeId?: string | null;
  selectedNodeId: string | null;
  /** Single source of truth for dynamic phase header height (used to align sticky lane rail pills). */
  phaseHeaderHeight?: number;
  onPersistCamera: (camera: CameraState, initialized?: boolean) => void;
  onCommitCardDrag: (nodeId: string, position: Point) => void;
}

export interface UseCanvasCameraReturn {
  cameraRef: RefObject<CameraState>;
  viewportSizeRef: RefObject<ViewportSize>;
  suppressClickRef: RefObject<boolean>;
  initialZoomPct: number;
  syncCameraToDom: () => void;
  clearPendingDragTransform: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom100: () => void;
  fitAll: () => void;
  fitSelected: () => void;
  centerCurrent: () => void;
  setZoomAtCenter: (nextZoom: number) => void;
  focusNodeInView: (nodeId: string) => void;
  restoreCamera: (cam: CameraState) => void;
  beginCardPointerDown: (
    ev: React.PointerEvent<HTMLElement>,
    nodeId: string,
    originPosition: Point,
  ) => void;
}

/**
 * Single-writer ref-driven camera & card-drag hot-path controller:
 * - Zero React state updates or Zustand writes during continuous pan, zoom, or single-card drag.
 * - Writes identical floating-point transforms to DOM world layer and fixed-viewport SVG <g>
 *   within the same animation frame.
 * - Flushes camera snapshots to chronicleViewStore strictly at gesture boundaries, tagged with
 *   `repoKey:arrangeSeq` epoch to prevent stale writes from clobbering new fits or repos.
 */
export function useCanvasCamera({
  viewportRef,
  stageRef,
  svgWorldGroupRef,
  stickyRailRef,
  zoomPctTextRef,
  zoomPctBtnRef,
  schedulerRef,
  edgeDragUpdaterRef,
  repoKey = '__standalone__',
  initialCamera,
  initialCameraInitialized,
  externalCamera,
  arrangeSeq,
  allCardRects,
  fitExtraRects = [],
  recentFocusNodeId = null,
  selectedNodeId,
  phaseHeaderHeight = SWIMLANE_PHASE_HEADER_H,
  onPersistCamera,
  onCommitCardDrag,
}: UseCanvasCameraOptions): UseCanvasCameraReturn {
  const initialCam = initialCamera ?? { x: 24, y: 20, zoom: 1 };
  const cameraRef = useRef<CameraState>(initialCam);
  const viewportSizeRef = useRef<ViewportSize>(FALLBACK_VIEWPORT);
  const viewportOriginRef = useRef<{ left: number; top: number } | null>(null);
  const allRectsRef = useRef(allCardRects);
  const fitExtraRectsRef = useRef(fitExtraRects);
  const recentFocusNodeIdRef = useRef(recentFocusNodeId);
  const selectedIdRef = useRef(selectedNodeId);
  const phaseHeaderHeightRef = useRef(phaseHeaderHeight);
  const onPersistCameraRef = useRef(onPersistCamera);
  const onCommitCardDragRef = useRef(onCommitCardDrag);
  const spacePanRef = useRef(false);
  const composingRef = useRef(false);
  const suppressClickRef = useRef(false);

  const epochKey = `${repoKey}:${arrangeSeq}`;
  const epochRef = useRef(epochKey);
  const lastRepoKeyRef = useRef(repoKey);
  const lastArrangeSeqRef = useRef(arrangeSeq);
  const cameraInitializedRef = useRef(initialCameraInitialized);
  const dirtyCameraRef = useRef(false);
  const lastPersistedCameraRef = useRef<CameraState | null>(initialCamera);
  const lastZoomPctRef = useRef<number>(-1);

  const zoomFrameRef = useRef(0);
  const zoomAnimRef = useRef<{ anim: ZoomAnimationState; lastTime: number } | null>(null);
  const panFrameRef = useRef(0);
  const pendingWheelPanRef = useRef<Point | null>(null);
  const lastWheelPanTsRef = useRef<number>(0);
  const wheelFlushTimerRef = useRef<number>(0);
  const activeGestureStopRef = useRef<((cancelled?: boolean) => void) | null>(null);

  // P0-2: drawer-aware minimum auto-pan & graceful restore state
  const preDrawerCameraRef = useRef<CameraState | null>(null);
  const userMovedDuringDrawerRef = useRef(false);
  const prevSelectedIdRef = useRef<string | null>(selectedNodeId);
  const pendingFocusNodeIdRef = useRef<string | null>(null);

  // Active interaction flags (mutated directly on viewport DOM classes — zero React renders)
  const interactionFlagsRef = useRef({
    panning: false,
    wheelPanning: false,
    zooming: false,
    cardDragging: false,
  });

  // Pending card drag DOM transform cleanup (cleared synchronously in useLayoutEffect when new layout commits)
  const pendingDragCleanupRef: MutableRefObject<{
    el: HTMLElement;
    fallbackTimer: number;
  } | null> = useRef(null);

  allRectsRef.current = allCardRects;
  fitExtraRectsRef.current = fitExtraRects;
  recentFocusNodeIdRef.current = recentFocusNodeId;
  selectedIdRef.current = selectedNodeId;
  phaseHeaderHeightRef.current = phaseHeaderHeight;
  onPersistCameraRef.current = onPersistCamera;
  onCommitCardDragRef.current = onCommitCardDrag;

  const syncInteractionClasses = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const f = interactionFlagsRef.current;
    const interacting = f.panning || f.wheelPanning || f.zooming || f.cardDragging;
    vp.classList.toggle('is-interacting', interacting);
    vp.classList.toggle('is-panning', f.panning);
    vp.classList.toggle('is-wheel-panning', f.wheelPanning);
    vp.classList.toggle('is-zooming', f.zooming);
    vp.classList.toggle('is-card-dragging', f.cardDragging);
    vp.setAttribute('data-panning', f.panning ? 'true' : 'false');
    vp.setAttribute('data-dragging-card', f.cardDragging ? 'true' : 'false');
    vp.setAttribute('data-space-pan', spacePanRef.current ? 'true' : 'false');
  }, [viewportRef]);

  const applyCameraToDom = useCallback(
    (cam: CameraState, forceZoomAttr = false) => {
      const stage = stageRef.current;
      if (stage) {
        stage.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.zoom})`;
      }
      const svgGroup = svgWorldGroupRef.current;
      if (svgGroup) {
        svgGroup.setAttribute(
          'transform',
          `matrix(${cam.zoom} 0 0 ${cam.zoom} ${cam.x} ${cam.y})`,
        );
      }

      const vpSize = viewportSizeRef.current;
      const showSticky =
        cam.zoom >= OVERVIEW_ZOOM &&
        vpSize.width >= 560 &&
        cam.x < -(SWIMLANE_LEFT_RAIL - 36) * cam.zoom;

      const stickyRail = stickyRailRef?.current;
      if (stickyRail) {
        const visStr = showSticky ? 'true' : 'false';
        stickyRail.setAttribute('data-visible', visStr);
        viewportRef.current?.setAttribute('data-sticky-rail', visStr);
        if (showSticky) {
          const minY = 10;
          const maxY = vpSize.height - 58;
          const children = stickyRail.children;
          for (let i = 0; i < children.length; i += 1) {
            const pill = children[i] as HTMLElement;
            const idxAttr = pill.getAttribute('data-lane-index');
            const idx = idxAttr !== null ? Number(idxAttr) : i;
            // BL-QA-26: Anchor sticky lane pill in the blank horizontal gutter right above each lane row
            // so it never overlaps visible node card bodies while panning or focusing the canvas.
            const worldLaneTop =
              phaseHeaderHeightRef.current +
              20 +
              idx * (SWIMLANE_NODE_H + SWIMLANE_ROW_GAP);
            const worldGutterCenterY = worldLaneTop - SWIMLANE_STICKY_PILL_GUTTER_OFFSET;
            const screenY = cam.y + worldGutterCenterY * cam.zoom;
            const inBounds = screenY >= minY && screenY <= maxY;
            pill.setAttribute('data-in-bounds', inBounds ? 'true' : 'false');
            pill.style.transform = `translate3d(0, ${Math.round(screenY - SWIMLANE_STICKY_PILL_H / 2)}px, 0)`;
          }
        }
      }

      // REQ-036：宽阶段/宽日期横幅内标题与「✦ AI 总结」水平 60fps GPU 跟随，零 React 重渲染
      if (stage) {
        const stickyHeaders = stage.getElementsByClassName('bl-ch-phase-head-inner');
        if (stickyHeaders.length > 0) {
          const PHASE_PAD_X = 14;
          const MAX_PHASE_INNER_W = 720;
          const safeZoom = Math.max(0.2, cam.zoom);
          const safeScreenLeft = showSticky ? SWIMLANE_LEFT_RAIL + 16 : 16;
          const safeScreenRight = Math.max(safeScreenLeft + 180, vpSize.width - 16);
          const safeWorldW = (safeScreenRight - safeScreenLeft) / safeZoom;
          const desiredWorldLeft = (safeScreenLeft - cam.x) / safeZoom;
          for (let i = 0; i < stickyHeaders.length; i += 1) {
            const inner = stickyHeaders[i] as HTMLElement;
            const bandX = Number(inner.getAttribute('data-band-x'));
            const bandW = Number(inner.getAttribute('data-band-w'));
            if (!Number.isFinite(bandX) || !Number.isFinite(bandW)) continue;
            const availableBandW = Math.max(0, bandW - PHASE_PAD_X * 2);
            const innerW = Math.round(
              Math.min(availableBandW, Math.max(220, Math.min(MAX_PHASE_INNER_W, safeWorldW))),
            );
            const maxDx = Math.max(0, availableBandW - innerW);
            const rawDx = desiredWorldLeft - (bandX + PHASE_PAD_X);
            const dx = Math.round(Math.max(0, Math.min(maxDx, rawDx)));
            inner.style.width = `${innerW}px`;
            inner.style.transform = `translate3d(${dx}px, 0, 0)`;
          }
        }
      }

      const pct = Math.round(cam.zoom * 100);
      if (pct !== lastZoomPctRef.current) {
        lastZoomPctRef.current = pct;
        const pctLabel = `${pct}%`;
        const span = zoomPctTextRef.current;
        if (span) {
          if (span.childNodes.length === 1 && span.firstChild?.nodeType === 3) {
            span.firstChild.nodeValue = pctLabel;
          } else {
            span.textContent = pctLabel;
          }
        }
        if (zoomPctBtnRef.current) {
          zoomPctBtnRef.current.setAttribute('aria-label', `当前缩放 ${pct}%，点击恢复 100%`);
        }
      }
      if (forceZoomAttr && viewportRef.current) {
        viewportRef.current.setAttribute('data-zoom', cam.zoom.toFixed(3));
      }
    },
    [stageRef, stickyRailRef, svgWorldGroupRef, viewportRef, zoomPctBtnRef, zoomPctTextRef],
  );

  const syncCameraToDom = useCallback(() => {
    applyCameraToDom(cameraRef.current, true);
  }, [applyCameraToDom]);

  // Keep sticky lane rail pills vertically aligned whenever dynamic phaseHeaderHeight changes
  useLayoutEffect(() => {
    applyCameraToDom(cameraRef.current, false);
  }, [phaseHeaderHeight, applyCameraToDom]);

  const clearPendingDragTransform = useCallback(() => {
    const pending = pendingDragCleanupRef.current;
    if (!pending) return;
    if (pending.fallbackTimer !== 0) {
      window.clearTimeout(pending.fallbackTimer);
    }
    pending.el.style.transform = '';
    pending.el.setAttribute('data-dragging', 'false');
    pendingDragCleanupRef.current = null;
  }, []);

  const clearWheelFlushTimer = useCallback(() => {
    if (wheelFlushTimerRef.current !== 0) {
      window.clearTimeout(wheelFlushTimerRef.current);
      wheelFlushTimerRef.current = 0;
    }
    if (interactionFlagsRef.current.wheelPanning) {
      interactionFlagsRef.current.wheelPanning = false;
      syncInteractionClasses();
    }
  }, [syncInteractionClasses]);

  const flushCameraToStore = useCallback(
    (expectedEpoch?: string) => {
      clearWheelFlushTimer();
      if (expectedEpoch && expectedEpoch !== epochRef.current) {
        dirtyCameraRef.current = false;
        return;
      }
      const cam = cameraRef.current;
      dirtyCameraRef.current = false;
      if (sameCamera(cam, lastPersistedCameraRef.current) && cameraInitializedRef.current) {
        return;
      }
      lastPersistedCameraRef.current = { x: cam.x, y: cam.y, zoom: cam.zoom };
      cameraInitializedRef.current = true;
      viewportRef.current?.setAttribute('data-zoom', cam.zoom.toFixed(3));
      onPersistCameraRef.current(cam, true);
    },
    [clearWheelFlushTimer, viewportRef],
  );

  const cancelAnimations = useCallback(() => {
    if (zoomFrameRef.current !== 0) {
      window.cancelAnimationFrame(zoomFrameRef.current);
      zoomFrameRef.current = 0;
    }
    zoomAnimRef.current = null;
    if (panFrameRef.current !== 0) {
      window.cancelAnimationFrame(panFrameRef.current);
      panFrameRef.current = 0;
    }
    pendingWheelPanRef.current = null;
    if (interactionFlagsRef.current.zooming) {
      interactionFlagsRef.current.zooming = false;
      syncInteractionClasses();
    }
  }, [syncInteractionClasses]);

  const setCameraDirect = useCallback(
    (
      next: CameraState,
      opts: {
        persist?: boolean;
        immediateRegion?: boolean;
        zooming?: boolean;
        vx?: number;
        vy?: number;
      } = {},
    ) => {
      cameraRef.current = next;
      applyCameraToDom(next, Boolean(opts.persist));
      schedulerRef.current?.notifyCamera(next, {
        immediate: opts.immediateRegion,
        zooming: opts.zooming,
        vx: opts.vx,
        vy: opts.vy,
      });
      if (opts.persist) {
        flushCameraToStore(epochRef.current);
      } else {
        dirtyCameraRef.current = true;
      }
    },
    [applyCameraToDom, flushCameraToStore, schedulerRef],
  );

  const markUserMovedIfDrawerOpen = useCallback(() => {
    if (selectedIdRef.current !== null) {
      userMovedDuringDrawerRef.current = true;
    }
  }, []);

  // Compute safe visible canvas area accounting for flex-split or absolute-overlay right drawer
  const computeSafeViewportBounds = useCallback(() => {
    const viewport = viewportRef.current;
    const fallback = viewportSizeRef.current;
    let vpW = fallback.width;
    let vpH = fallback.height;
    let safeRight = vpW - 24;

    if (viewport) {
      const vpRect = viewport.getBoundingClientRect();
      if (vpRect.width > 0 && vpRect.height > 0) {
        vpW = vpRect.width;
        vpH = vpRect.height;
        safeRight = vpW - 24;
        if (
          Math.abs(viewportSizeRef.current.width - vpW) >= 1 ||
          Math.abs(viewportSizeRef.current.height - vpH) >= 1
        ) {
          const nextSize = { width: Math.round(vpW), height: Math.round(vpH) };
          viewportSizeRef.current = nextSize;
          schedulerRef.current?.notifyViewportSize(nextSize);
        }
      }
      const drawerEl = viewport
        .closest('.bl-ch-workspace')
        ?.querySelector<HTMLElement>('.bl-ch-drawer');
      if (drawerEl) {
        const dRect = drawerEl.getBoundingClientRect();
        if (dRect.width > 0) {
          const vpLeft = vpRect.width > 0 ? vpRect.left : 0;
          const vpRight = vpLeft + vpW;
          // Overlay drawer overlapping the right side of the canvas viewport
          if (dRect.left < vpRight && dRect.left > vpLeft + 80) {
            safeRight = Math.min(safeRight, dRect.left - vpLeft - 24);
          }
        }
      }
    }

    const safeLeft = 24;
    const safeTop = 24;
    const safeBottom = Math.max(safeTop + 80, vpH - 64);
    return {
      vpW,
      vpH,
      safeLeft,
      safeRight: Math.max(safeLeft + 120, safeRight),
      safeTop,
      safeBottom,
    };
  }, [schedulerRef, viewportRef]);

  // P0-2 / P1-6 / BL-P1-10:
  // - Card-click auto-pan (centerInSafeArea = false): minimum pan while strictly preserving zoom.
  // - Search focus jump (centerInSafeArea = true): centers in safe area and pulls zoom into readable [0.85, 1.15].
  const ensureNodeVisibleInSafeArea = useCallback(
    (nodeId: string, centerInSafeArea = false): boolean => {
      const target = allRectsRef.current.find((item) => item.id === nodeId);
      if (!target) return false;
      const { safeLeft, safeRight, safeTop, safeBottom } = computeSafeViewportBounds();
      const cam = cameraRef.current;
      const r = target.rect;

      if (centerInSafeArea) {
        const readableZoom = resolveReadableNodeZoom(cam.zoom);
        const targetCx = (safeLeft + safeRight) / 2;
        const targetCy = (safeTop + safeBottom) / 2;
        setCameraDirect(
          {
            x: targetCx - (r.x + r.width / 2) * readableZoom,
            y: targetCy - (r.y + r.height / 2) * readableZoom,
            zoom: readableZoom,
          },
          { persist: true, immediateRegion: true },
        );
        return true;
      }

      const z = clampZoom(cam.zoom);

      const screenLeft = cam.x + r.x * z;
      const screenRight = cam.x + (r.x + r.width) * z;
      const screenTop = cam.y + r.y * z;
      const screenBottom = cam.y + (r.y + r.height) * z;

      let dx = 0;
      if (screenRight > safeRight) {
        dx = safeRight - screenRight;
        if (screenLeft + dx < safeLeft) {
          dx = safeLeft - screenLeft;
        }
      } else if (screenLeft < safeLeft) {
        dx = safeLeft - screenLeft;
      }

      let dy = 0;
      if (screenBottom > safeBottom) {
        dy = safeBottom - screenBottom;
        if (screenTop + dy < safeTop) {
          dy = safeTop - screenTop;
        }
      } else if (screenTop < safeTop) {
        dy = safeTop - screenTop;
      }

      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return true;
      setCameraDirect(
        { x: cam.x + dx, y: cam.y + dy, zoom: z },
        { persist: true, immediateRegion: true },
      );
      return true;
    },
    [computeSafeViewportBounds, setCameraDirect],
  );

  // Measure viewport via ResizeObserver (skip identical sizes, invalidate cached origin on change)
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const updateSize = () => {
      viewportOriginRef.current = null;
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) {
        const prev = viewportSizeRef.current;
        if (prev.width !== w || prev.height !== h) {
          const next = { width: w, height: h };
          viewportSizeRef.current = next;
          schedulerRef.current?.notifyViewportSize(next);
          applyCameraToDom(cameraRef.current, false);
        }
      }
    };
    updateSize();

    const invalidateOrigin = () => {
      viewportOriginRef.current = null;
    };
    window.addEventListener('resize', invalidateOrigin, { passive: true });
    window.addEventListener('scroll', invalidateOrigin, { passive: true, capture: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateSize);
      ro.observe(el);
    }
    return () => {
      window.removeEventListener('resize', invalidateOrigin);
      window.removeEventListener('scroll', invalidateOrigin, true);
      ro?.disconnect();
    };
  }, [applyCameraToDom, schedulerRef, viewportRef]);

  // Invalidate cached viewport origin when drawer opens/closes (selectedNodeId changes)
  // AND perform P0-2 minimum drawer-aware auto-pan / graceful restore on close
  useLayoutEffect(() => {
    viewportOriginRef.current = null;

    const prev = prevSelectedIdRef.current;
    const selectionChanged = prev !== selectedNodeId;
    if (selectionChanged) {
      prevSelectedIdRef.current = selectedNodeId;
      if (prev === null && selectedNodeId !== null) {
        // Opening drawer: snapshot original camera ONCE before any pan/centering
        preDrawerCameraRef.current = {
          x: cameraRef.current.x,
          y: cameraRef.current.y,
          zoom: cameraRef.current.zoom,
        };
        userMovedDuringDrawerRef.current = false;
      } else if (prev !== null && selectedNodeId === null) {
        // Closing drawer: restore original camera if user did not manually move canvas while open
        pendingFocusNodeIdRef.current = null;
        const saved = preDrawerCameraRef.current;
        const moved = userMovedDuringDrawerRef.current;
        preDrawerCameraRef.current = null;
        userMovedDuringDrawerRef.current = false;
        if (saved && !moved) {
          setCameraDirect(saved, { persist: true, immediateRegion: true });
        }
        return;
      }
    }

    if (pendingFocusNodeIdRef.current) {
      if (ensureNodeVisibleInSafeArea(pendingFocusNodeIdRef.current, true)) {
        pendingFocusNodeIdRef.current = null;
        return;
      }
    }

    if (selectionChanged && selectedNodeId !== null) {
      ensureNodeVisibleInSafeArea(selectedNodeId, false);
    }
  }, [allCardRects, ensureNodeVisibleInSafeArea, selectedNodeId, setCameraDirect]);

  // Handle repo switch, autoArrange, initial cold fit, or explicit external camera override
  useLayoutEffect(() => {
    const repoChanged = repoKey !== lastRepoKeyRef.current;
    const arranged = arrangeSeq !== lastArrangeSeqRef.current;

    if (repoChanged || arranged) {
      // Cancel pending timers/animations from previous epoch so stale flushes never clobber new repo/fit
      clearWheelFlushTimer();
      cancelAnimations();
      dirtyCameraRef.current = false;
      preDrawerCameraRef.current = null;
      userMovedDuringDrawerRef.current = false;
      prevSelectedIdRef.current = selectedNodeId;
      epochRef.current = `${repoKey}:${arrangeSeq}`;
      lastRepoKeyRef.current = repoKey;
      lastArrangeSeqRef.current = arrangeSeq;
      if (repoChanged) {
        cameraInitializedRef.current = initialCameraInitialized;
        lastPersistedCameraRef.current = initialCamera;
        if (initialCamera) {
          cameraRef.current = initialCamera;
          applyCameraToDom(initialCamera, true);
          schedulerRef.current?.notifyCamera(initialCamera, { immediate: true });
        }
      }
      if (arranged) {
        cameraInitializedRef.current = false;
        lastPersistedCameraRef.current = null;
      }
    }

    // Standalone controlled externalCamera (only when truly different from our own cameraRef)
    if (externalCamera && !sameCamera(externalCamera, cameraRef.current)) {
      cameraRef.current = externalCamera;
      lastPersistedCameraRef.current = externalCamera;
      cameraInitializedRef.current = true;
      applyCameraToDom(externalCamera, true);
      schedulerRef.current?.notifyCamera(externalCamera, { immediate: true });
      return;
    }

    if (cameraInitializedRef.current && !arranged) {
      applyCameraToDom(cameraRef.current, true);
      return;
    }

    if (allCardRects.length === 0) return;

    // Ensure viewport size is freshly measured before first fit
    const el = viewportRef.current;
    if (el && el.clientWidth > 0 && el.clientHeight > 0) {
      const measured = { width: el.clientWidth, height: el.clientHeight };
      if (
        measured.width !== viewportSizeRef.current.width ||
        measured.height !== viewportSizeRef.current.height
      ) {
        viewportSizeRef.current = measured;
        schedulerRef.current?.notifyViewportSize(measured);
      }
    }

    const fitted = computeInitialCanvasCamera(
      allCardRects,
      fitExtraRectsRef.current,
      viewportSizeRef.current,
      {
        arranged,
        focusNodeId: recentFocusNodeIdRef.current,
      },
    );
    if (!fitted) return;
    setCameraDirect(fitted, { persist: true, immediateRegion: true });
  }, [
    allCardRects,
    applyCameraToDom,
    arrangeSeq,
    cancelAnimations,
    clearWheelFlushTimer,
    externalCamera,
    initialCamera,
    initialCameraInitialized,
    repoKey,
    schedulerRef,
    setCameraDirect,
    viewportRef,
  ]);

  // On unmount (e.g. switching workspace tab), flush any dirty camera from the current epoch once
  useEffect(
    () => () => {
      const epoch = epochRef.current;
      if (wheelFlushTimerRef.current !== 0) {
        window.clearTimeout(wheelFlushTimerRef.current);
        wheelFlushTimerRef.current = 0;
      }
      if (dirtyCameraRef.current && epoch === epochRef.current) {
        const cam = cameraRef.current;
        if (!sameCamera(cam, lastPersistedCameraRef.current)) {
          lastPersistedCameraRef.current = { x: cam.x, y: cam.y, zoom: cam.zoom };
          onPersistCameraRef.current(cam, true);
        }
        dirtyCameraRef.current = false;
      }
      clearPendingDragTransform();
      cancelAnimations();
    },
    [cancelAnimations, clearPendingDragTransform],
  );

  const setZoomAtCenter = useCallback(
    (nextZoom: number) => {
      cancelAnimations();
      markUserMovedIfDrawerOpen();
      const vp = viewportSizeRef.current;
      const anchor = createZoomAnchor(cameraRef.current, vp.width / 2, vp.height / 2);
      setCameraDirect(zoomAt(cameraRef.current, nextZoom, anchor), {
        persist: true,
        immediateRegion: true,
      });
    },
    [cancelAnimations, markUserMovedIfDrawerOpen, setCameraDirect],
  );

  const zoomIn = useCallback(() => {
    setZoomAtCenter(clampZoom(cameraRef.current.zoom + 0.2));
  }, [setZoomAtCenter]);

  const zoomOut = useCallback(() => {
    setZoomAtCenter(clampZoom(cameraRef.current.zoom - 0.2));
  }, [setZoomAtCenter]);

  const resetZoom100 = useCallback(() => {
    cancelAnimations();
    markUserMovedIfDrawerOpen();
    const bounds = computeSafeViewportBounds();
    const vp = { width: bounds.vpW, height: bounds.vpH };
    const safeArea = selectedIdRef.current
      ? {
          left: bounds.safeLeft,
          right: bounds.safeRight,
          top: bounds.safeTop,
          bottom: bounds.safeBottom,
        }
      : undefined;
    const next = computeResetZoom100Camera(
      cameraRef.current,
      vp,
      allRectsRef.current,
      selectedIdRef.current,
      {
        safeArea,
        fallbackFocusNodeId: recentFocusNodeIdRef.current,
      },
    );
    setCameraDirect(next, { persist: true, immediateRegion: true });
  }, [cancelAnimations, computeSafeViewportBounds, markUserMovedIfDrawerOpen, setCameraDirect]);

  const fitAll = useCallback(() => {
    cancelAnimations();
    markUserMovedIfDrawerOpen();
    const rects = [
      ...allRectsRef.current.map((item) => item.rect),
      ...fitExtraRectsRef.current,
    ];
    const fitted = fitBounds(rects, viewportSizeRef.current, DEFAULT_FIT_PADDING);
    if (fitted) setCameraDirect(fitted, { persist: true, immediateRegion: true });
  }, [cancelAnimations, markUserMovedIfDrawerOpen, setCameraDirect]);

  const fitSelected = useCallback(() => {
    cancelAnimations();
    markUserMovedIfDrawerOpen();
    const sel = selectedIdRef.current;
    if (!sel) return;
    const target = allRectsRef.current.find((item) => item.id === sel);
    if (!target) return;
    const bounds = computeSafeViewportBounds();
    const vp = { width: bounds.vpW, height: bounds.vpH };
    const fitted = fitSelectionBounds([target.rect], vp, {
      pad: DEFAULT_FIT_PADDING,
      safeArea: {
        left: bounds.safeLeft,
        right: bounds.safeRight,
        top: bounds.safeTop,
        bottom: bounds.safeBottom,
      },
    });
    if (fitted) setCameraDirect(fitted, { persist: true, immediateRegion: true });
  }, [cancelAnimations, computeSafeViewportBounds, markUserMovedIfDrawerOpen, setCameraDirect]);

  const centerCurrent = useCallback(() => {
    cancelAnimations();
    markUserMovedIfDrawerOpen();
    const rects = allRectsRef.current;
    if (rects.length === 0) return;
    const sel = selectedIdRef.current;
    const focusFallback = recentFocusNodeIdRef.current;
    const target =
      (sel ? rects.find((item) => item.id === sel) : undefined) ??
      (focusFallback ? rects.find((item) => item.id === focusFallback) : undefined) ??
      rects[rects.length - 1];
    if (!target) return;
    const bounds = computeSafeViewportBounds();
    const vp = { width: bounds.vpW, height: bounds.vpH };
    const safeArea = sel
      ? {
          left: bounds.safeLeft,
          right: bounds.safeRight,
          top: bounds.safeTop,
          bottom: bounds.safeBottom,
        }
      : undefined;
    const readableZoom = resolveReadableNodeZoom(cameraRef.current.zoom);
    setCameraDirect(centerOnSafeArea(target.rect, vp, readableZoom, safeArea), {
      persist: true,
      immediateRegion: true,
    });
  }, [cancelAnimations, computeSafeViewportBounds, markUserMovedIfDrawerOpen, setCameraDirect]);

  const focusNodeInView = useCallback(
    (nodeId: string) => {
      cancelAnimations();
      // If selection is about to change (drawer opening/switching) or card is not yet in layout
      // (expanding folded trunk/branch), defer centering to useLayoutEffect post-commit.
      const cardPresent = allRectsRef.current.some((item) => item.id === nodeId);
      if (selectedIdRef.current !== nodeId || !cardPresent) {
        pendingFocusNodeIdRef.current = nodeId;
        return;
      }
      if (!ensureNodeVisibleInSafeArea(nodeId, true)) {
        pendingFocusNodeIdRef.current = nodeId;
      }
    },
    [cancelAnimations, ensureNodeVisibleInSafeArea],
  );

  const restoreCamera = useCallback(
    (cam: CameraState) => {
      cancelAnimations();
      pendingFocusNodeIdRef.current = null;
      preDrawerCameraRef.current =
        selectedIdRef.current !== null ? { x: cam.x, y: cam.y, zoom: cam.zoom } : null;
      userMovedDuringDrawerRef.current = false;
      setCameraDirect(cam, { persist: true, immediateRegion: true });
    },
    [cancelAnimations, setCameraDirect],
  );

  // Wheel listener (native passive: false): default = pan (150ms trailing store flush), Ctrl/Meta = cursor-anchored smooth zoom
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const advanceZoom = (now: number) => {
      zoomFrameRef.current = 0;
      const active = zoomAnimRef.current;
      if (!active || document.hidden || activeGestureStopRef.current !== null) {
        cancelAnimations();
        return;
      }
      const dt = Math.max(0, now - active.lastTime);
      active.lastTime = now;
      const res = stepZoom(cameraRef.current, active.anim, dt);
      setCameraDirect(res.camera, { persist: false, immediateRegion: false, zooming: true });
      if (res.done) {
        zoomAnimRef.current = null;
        if (interactionFlagsRef.current.zooming) {
          interactionFlagsRef.current.zooming = false;
          syncInteractionClasses();
        }
        flushCameraToStore(epochRef.current);
      } else {
        zoomFrameRef.current = window.requestAnimationFrame(advanceZoom);
      }
    };

    const onWheel = (event: WheelEvent) => {
      if (activeGestureStopRef.current !== null) return;

      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        markUserMovedIfDrawerOpen();
        const delta = wheelZoomDelta(event, viewportSizeRef.current.height);
        if (delta === 0) return;
        if (pendingWheelPanRef.current !== null) cancelAnimations();
        clearWheelFlushTimer();

        const base = zoomAnimRef.current?.anim.targetZoom ?? cameraRef.current.zoom;
        const targetZoom = multiplicativeZoomTarget(base, delta, 'standard');
        if (targetZoom === cameraRef.current.zoom) {
          cancelAnimations();
          return;
        }

        // Cached viewport origin (refreshed lazily only after resize/scroll/drawer change)
        let origin = viewportOriginRef.current;
        if (!origin) {
          const rect = viewport.getBoundingClientRect();
          origin = { left: rect.left, top: rect.top };
          viewportOriginRef.current = origin;
        }
        const localX = event.clientX - origin.left;
        const localY = event.clientY - origin.top;
        const anchor = createZoomAnchor(cameraRef.current, localX, localY);

        if (prefersReducedMotion()) {
          cancelAnimations();
          setCameraDirect(zoomAt(cameraRef.current, targetZoom, anchor), {
            persist: true,
            immediateRegion: false,
          });
          return;
        }

        if (!interactionFlagsRef.current.zooming) {
          interactionFlagsRef.current.zooming = true;
          syncInteractionClasses();
        }
        zoomAnimRef.current = {
          anim: { targetZoom, anchor },
          lastTime: zoomAnimRef.current?.lastTime ?? performance.now(),
        };
        if (zoomFrameRef.current === 0) {
          zoomFrameRef.current = window.requestAnimationFrame(advanceZoom);
        }
        return;
      }

      // Preserve native vertical scroll inside scrollable card content.
      const target = event.target instanceof Element ? event.target : null;
      const scroller = target?.closest('[data-card-scrollable="true"]');
      if (scroller instanceof HTMLElement && scroller.scrollHeight > scroller.clientHeight) {
        cancelAnimations();
        return;
      }

      event.preventDefault();
      // Plain pixel wheel uses cached viewportSizeRef — zero sync layout reads!
      const delta = wheelPanDelta(event, viewportSizeRef.current);
      if (delta.x === 0 && delta.y === 0) return;
      markUserMovedIfDrawerOpen();
      if (zoomAnimRef.current !== null) cancelAnimations();
      if (!pendingWheelPanRef.current) {
        pendingWheelPanRef.current = { x: 0, y: 0 };
      }
      pendingWheelPanRef.current.x += delta.x;
      pendingWheelPanRef.current.y += delta.y;

      if (!interactionFlagsRef.current.wheelPanning) {
        interactionFlagsRef.current.wheelPanning = true;
        syncInteractionClasses();
      }

      if (panFrameRef.current === 0) {
        panFrameRef.current = window.requestAnimationFrame((now) => {
          panFrameRef.current = 0;
          const pending = pendingWheelPanRef.current;
          pendingWheelPanRef.current = null;
          if (!pending || document.hidden || activeGestureStopRef.current !== null) return;
          const dt = Math.max(8, Math.min(64, now - (lastWheelPanTsRef.current || now - 16)));
          lastWheelPanTsRef.current = now;
          const cur = cameraRef.current;
          const nextCam: CameraState = {
            x: cur.x - pending.x,
            y: cur.y - pending.y,
            zoom: cur.zoom,
          };
          setCameraDirect(nextCam, {
            persist: false,
            immediateRegion: false,
            vx: -pending.x / dt,
            vy: -pending.y / dt,
          });

          // 150ms trailing flush to chronicleViewStore (tagged with epoch)
          const epoch = epochRef.current;
          if (wheelFlushTimerRef.current !== 0) {
            window.clearTimeout(wheelFlushTimerRef.current);
          }
          wheelFlushTimerRef.current = window.setTimeout(() => {
            wheelFlushTimerRef.current = 0;
            if (interactionFlagsRef.current.wheelPanning) {
              interactionFlagsRef.current.wheelPanning = false;
              syncInteractionClasses();
            }
            if (epoch === epochRef.current && dirtyCameraRef.current) {
              flushCameraToStore(epoch);
            }
          }, WHEEL_FLUSH_DELAY_MS);
        });
      }
    };

    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      viewport.removeEventListener('wheel', onWheel);
      cancelAnimations();
    };
  }, [
    cancelAnimations,
    clearWheelFlushTimer,
    flushCameraToStore,
    setCameraDirect,
    syncInteractionClasses,
    viewportRef,
  ]);

  // Unified pointer gesture engine:
  // - Background/middle/Space pan: direct DOM world transform, flush store once on release
  // - Card drag >= 5px: direct DOM translate on active card + O(degree) incident SVG edge/circle updates
  const startGesture = useCallback(
    (
      ev: { pointerId: number; clientX: number; clientY: number },
      owner: HTMLElement,
      dragCard: { nodeId: string; originPosition: Point } | null,
    ) => {
      if (activeGestureStopRef.current !== null) return;
      cancelAnimations();
      clearWheelFlushTimer();
      clearPendingDragTransform();

      const startClient = { x: ev.clientX, y: ev.clientY };
      const startZoom = cameraRef.current.zoom;
      const original = dragCard
        ? { x: dragCard.originPosition.x, y: dragCard.originPosition.y }
        : { x: cameraRef.current.x, y: cameraRef.current.y };

      let currentPos = { ...original };
      let lastPos = { ...original };
      let lastTs = performance.now();
      let moved = false;
      let frame = 0;
      let stopped = false;

      const applyFrame = () => {
        frame = 0;
        const now = performance.now();
        const dt = Math.max(8, Math.min(64, now - lastTs));
        const vx = (currentPos.x - lastPos.x) / dt;
        const vy = (currentPos.y - lastPos.y) / dt;
        lastPos = { ...currentPos };
        lastTs = now;

        if (dragCard) {
          const dxWorld = currentPos.x - original.x;
          const dyWorld = currentPos.y - original.y;
          owner.style.transform = `translate(${dxWorld}px, ${dyWorld}px)`;
          edgeDragUpdaterRef.current?.(dragCard.nodeId, currentPos);
        } else {
          setCameraDirect(
            { x: currentPos.x, y: currentPos.y, zoom: cameraRef.current.zoom },
            { persist: false, immediateRegion: false, vx, vy },
          );
        }
      };

      const onMove = (next: PointerEvent) => {
        if (next.pointerId !== ev.pointerId) return;
        const dx = next.clientX - startClient.x;
        const dy = next.clientY - startClient.y;
        if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        if (!moved) {
          moved = true;
          suppressClickRef.current = true;
          markUserMovedIfDrawerOpen();
          try {
            if (next.type !== 'pointerup' && typeof owner.setPointerCapture === 'function') {
              owner.setPointerCapture(ev.pointerId);
            }
          } catch {
            // Synthetic events in tests may not have an active browser pointerId.
          }
          if (dragCard) {
            interactionFlagsRef.current.cardDragging = true;
            owner.setAttribute('data-dragging', 'true');
            schedulerRef.current?.setPinnedCardId(dragCard.nodeId);
            syncInteractionClasses();
          } else {
            interactionFlagsRef.current.panning = true;
            syncInteractionClasses();
          }
        }
        const scale = dragCard ? startZoom : 1;
        currentPos = {
          x: original.x + dx / scale,
          y: original.y + dy / scale,
        };
        if (frame === 0) {
          frame = window.requestAnimationFrame(applyFrame);
        }
      };

      const stop = (cancelled = false) => {
        if (stopped) return;
        stopped = true;
        if (cancelled) suppressClickRef.current = true;
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onCancel);
        owner.removeEventListener('lostpointercapture', onLost);
        if (frame !== 0) {
          window.cancelAnimationFrame(frame);
          frame = 0;
        }
        try {
          if (
            typeof owner.hasPointerCapture === 'function' &&
            owner.hasPointerCapture(ev.pointerId)
          ) {
            owner.releasePointerCapture(ev.pointerId);
          }
        } catch {
          // Ignore release errors when element detached.
        }

        if (moved) {
          const finalPos = cancelled ? original : currentPos;
          if (dragCard) {
            if (cancelled) {
              owner.style.transform = '';
              owner.setAttribute('data-dragging', 'false');
              edgeDragUpdaterRef.current?.(dragCard.nodeId, original);
            } else {
              // Apply final pointer sample immediately and defer transform clear until the React
              // commit with updated layout left/top runs (preventing any 1-frame double offset).
              const dxWorld = finalPos.x - original.x;
              const dyWorld = finalPos.y - original.y;
              owner.style.transform = `translate(${dxWorld}px, ${dyWorld}px)`;
              edgeDragUpdaterRef.current?.(dragCard.nodeId, finalPos);
              const unchangedRounded =
                Math.round(finalPos.x) === Math.round(original.x) &&
                Math.round(finalPos.y) === Math.round(original.y);
              if (unchangedRounded) {
                owner.style.transform = '';
                owner.setAttribute('data-dragging', 'false');
              } else {
                const fallbackTimer = window.setTimeout(() => {
                  clearPendingDragTransform();
                }, 60);
                pendingDragCleanupRef.current = { el: owner, fallbackTimer };
              }
              onCommitCardDragRef.current(dragCard.nodeId, finalPos);
            }
            schedulerRef.current?.setPinnedCardId(null);
          } else {
            if (!cancelled) {
              markUserMovedIfDrawerOpen();
            }
            setCameraDirect(
              { x: finalPos.x, y: finalPos.y, zoom: cameraRef.current.zoom },
              { persist: true, immediateRegion: false },
            );
          }
          // Reset click suppression on next tick so pointerup's paired click is ignored once.
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 0);
        }

        activeGestureStopRef.current = null;
        interactionFlagsRef.current.panning = false;
        interactionFlagsRef.current.cardDragging = false;
        syncInteractionClasses();
      };

      const onUp = (next: PointerEvent) => {
        if (next.pointerId !== ev.pointerId) return;
        onMove(next);
        stop(false);
      };
      const onCancel = (next: PointerEvent) => {
        if (next.pointerId === ev.pointerId) stop(false);
      };
      const onLost = (next: Event) => {
        if ((next as PointerEvent).pointerId === ev.pointerId) stop(false);
      };

      activeGestureStopRef.current = stop;
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onCancel);
      owner.addEventListener('lostpointercapture', onLost);
    },
    [
      cancelAnimations,
      clearPendingDragTransform,
      clearWheelFlushTimer,
      edgeDragUpdaterRef,
      markUserMovedIfDrawerOpen,
      schedulerRef,
      setCameraDirect,
      syncInteractionClasses,
    ],
  );

  // Canvas background / middle-click / Space+drag pan initiation
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const onPointerDown = (event: PointerEvent) => {
      if (event.isPrimary === false || (event.button !== 0 && event.button !== 1)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || isEditableElement(target)) return;
      if (target.closest('[data-testid="chronicle-canvas-controls"]')) return;

      const onCard = target.closest('[data-chronicle-node-id]');
      const onControl = target.closest('button, a, select, input, [data-card-action]');
      const shouldPan =
        event.button === 1 ||
        (event.button === 0 && spacePanRef.current) ||
        (event.button === 0 && !onCard && !onControl);

      if (!shouldPan) return;
      event.preventDefault();
      viewport.focus({ preventScroll: true });
      startGesture(event, viewport, null);
    };

    viewport.addEventListener('pointerdown', onPointerDown);
    return () => {
      viewport.removeEventListener('pointerdown', onPointerDown);
    };
  }, [startGesture, viewportRef]);

  const beginCardPointerDown = useCallback(
    (ev: React.PointerEvent<HTMLElement>, nodeId: string, originPosition: Point) => {
      if (ev.isPrimary === false || ev.button !== 0) return;
      if (spacePanRef.current) return;
      const target = ev.target instanceof Element ? ev.target : null;
      if (target?.closest('[data-card-action], a, input, textarea, select')) return;
      viewportRef.current?.focus({ preventScroll: true });
      startGesture(ev.nativeEvent, ev.currentTarget, { nodeId, originPosition });
    },
    [startGesture, viewportRef],
  );

  // Keyboard shortcuts (focused canvas only + IME guard) + Esc/visibilitychange cancel + blur commit
  useEffect(() => {
    const onCompositionStart = () => {
      composingRef.current = true;
    };
    const onCompositionEnd = () => {
      composingRef.current = false;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || composingRef.current) return;

      if (event.key === 'Escape') {
        if (activeGestureStopRef.current) {
          event.preventDefault();
          event.stopPropagation();
          activeGestureStopRef.current(true);
          return;
        }
        if (zoomAnimRef.current || pendingWheelPanRef.current) {
          event.preventDefault();
          cancelAnimations();
          return;
        }
        if (spacePanRef.current) {
          spacePanRef.current = false;
          syncInteractionClasses();
          return;
        }
        return;
      }

      if (isEditableElement(document.activeElement) || isEditableElement(event.target)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return;

      const viewport = viewportRef.current;
      const active = document.activeElement;
      const canvasFocused =
        viewport !== null &&
        active instanceof Element &&
        (viewport.contains(active) ||
          active.closest('[data-testid="chronicle-canvas-controls"]') !== null);

      if (!canvasFocused) return;

      if (event.key === ' ') {
        if (active instanceof Element && active.closest('button, [role="button"]')) {
          if (!active.hasAttribute('data-chronicle-node-id')) return;
        }
        if (!event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          if (!spacePanRef.current) {
            spacePanRef.current = true;
            syncInteractionClasses();
          }
        }
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) return;

      if (event.shiftKey && (event.code === 'Digit1' || event.key === '!')) {
        event.preventDefault();
        fitAll();
        return;
      }
      if (event.shiftKey && (event.code === 'Digit2' || event.key === '@')) {
        event.preventDefault();
        fitSelected();
        return;
      }
      if (event.key === '0' && !event.shiftKey) {
        event.preventDefault();
        resetZoom100();
        return;
      }
      if ((event.key === 'f' || event.key === 'F') && !event.shiftKey) {
        event.preventDefault();
        centerCurrent();
        return;
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        zoomIn();
        return;
      }
      if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        zoomOut();
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === ' ' && spacePanRef.current) {
        spacePanRef.current = false;
        syncInteractionClasses();
      }
    };

    // Window blur commits an unfinished card drag at its current position; visibilitychange cancels & restores.
    const onWindowBlur = () => {
      if (spacePanRef.current) {
        spacePanRef.current = false;
        syncInteractionClasses();
      }
      activeGestureStopRef.current?.(false);
      cancelAnimations();
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (spacePanRef.current) {
          spacePanRef.current = false;
          syncInteractionClasses();
        }
        activeGestureStopRef.current?.(true);
        cancelAnimations();
      }
    };

    document.addEventListener('compositionstart', onCompositionStart, true);
    document.addEventListener('compositionend', onCompositionEnd, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      document.removeEventListener('compositionstart', onCompositionStart, true);
      document.removeEventListener('compositionend', onCompositionEnd, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      activeGestureStopRef.current?.(true);
      cancelAnimations();
    };
  }, [
    cancelAnimations,
    centerCurrent,
    fitAll,
    fitSelected,
    resetZoom100,
    syncInteractionClasses,
    viewportRef,
    zoomIn,
    zoomOut,
  ]);

  return {
    cameraRef,
    viewportSizeRef,
    suppressClickRef,
    initialZoomPct: Math.round(initialCam.zoom * 100),
    syncCameraToDom,
    clearPendingDragTransform,
    zoomIn,
    zoomOut,
    resetZoom100,
    fitAll,
    fitSelected,
    centerCurrent,
    setZoomAtCenter,
    focusNodeInView,
    restoreCamera,
    beginCardPointerDown,
  };
}
