import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  DEFAULT_FIT_PADDING,
  centerOn,
  clampZoom,
  createZoomAnchor,
  fitBounds,
  multiplicativeZoomTarget,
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

const DRAG_THRESHOLD_PX = 5;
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

export interface UseCanvasCameraOptions {
  viewportRef: RefObject<HTMLDivElement | null>;
  stageRef: RefObject<HTMLDivElement | null>;
  savedCamera: CameraState | null;
  cameraInitialized: boolean;
  arrangeSeq: number;
  allCardRects: ReadonlyArray<{ id: string; rect: WorldRect }>;
  selectedNodeId: string | null;
  onPersistCamera: (camera: CameraState, initialized?: boolean) => void;
  onCommitCardDrag: (nodeId: string, position: Point) => void;
}

export interface UseCanvasCameraReturn {
  camera: CameraState;
  viewportSize: ViewportSize;
  isPanning: boolean;
  spacePan: boolean;
  draggingNodeId: string | null;
  dragPosition: Point | null;
  suppressClickRef: RefObject<boolean>;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom100: () => void;
  fitAll: () => void;
  fitSelected: () => void;
  centerCurrent: () => void;
  setZoomAtCenter: (nextZoom: number) => void;
  beginCardPointerDown: (
    ev: React.PointerEvent<HTMLElement>,
    nodeId: string,
    originPosition: Point,
  ) => void;
}

export function useCanvasCamera({
  viewportRef,
  stageRef,
  savedCamera,
  cameraInitialized,
  arrangeSeq,
  allCardRects,
  selectedNodeId,
  onPersistCamera,
  onCommitCardDrag,
}: UseCanvasCameraOptions): UseCanvasCameraReturn {
  const [viewportSize, setViewportSize] = useState<ViewportSize>(FALLBACK_VIEWPORT);
  const [camera, setCameraState] = useState<CameraState>(() => savedCamera ?? { x: 24, y: 20, zoom: 1 });
  const [isPanning, setIsPanning] = useState(false);
  const [spacePan, setSpacePan] = useState(false);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [dragPosition, setDragPosition] = useState<Point | null>(null);

  const cameraRef = useRef<CameraState>(camera);
  const viewportSizeRef = useRef<ViewportSize>(viewportSize);
  const allRectsRef = useRef(allCardRects);
  const selectedIdRef = useRef(selectedNodeId);
  const spacePanRef = useRef(false);
  const composingRef = useRef(false);
  const suppressClickRef = useRef(false);
  const lastArrangeSeqRef = useRef(arrangeSeq);

  const zoomFrameRef = useRef(0);
  const zoomAnimRef = useRef<{ anim: ZoomAnimationState; lastTime: number } | null>(null);
  const panFrameRef = useRef(0);
  const pendingWheelPanRef = useRef<Point | null>(null);
  const activeGestureStopRef = useRef<((cancelled?: boolean) => void) | null>(null);

  allRectsRef.current = allCardRects;
  selectedIdRef.current = selectedNodeId;

  const applyCameraImmediate = useCallback(
    (next: CameraState, persist = true) => {
      cameraRef.current = next;
      const stage = stageRef.current;
      if (stage) {
        stage.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.zoom})`;
      }
      setCameraState(next);
      if (persist) {
        onPersistCamera(next, true);
      }
    },
    [onPersistCamera, stageRef],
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
  }, []);

  // Measure viewport via ResizeObserver (with jsdom-safe fallback)
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) {
        const next = { width: w, height: h };
        viewportSizeRef.current = next;
        setViewportSize(next);
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewportRef]);

  // Restore saved camera when switching tabs/repos
  useEffect(() => {
    if (savedCamera) {
      cameraRef.current = savedCamera;
      setCameraState(savedCamera);
    }
  }, [savedCamera]);

  // Initial camera fit (or re-fit on autoArrange)
  useEffect(() => {
    const arranged = arrangeSeq !== lastArrangeSeqRef.current;
    lastArrangeSeqRef.current = arrangeSeq;
    if (cameraInitialized && !arranged) return;
    if (allCardRects.length === 0) return;

    const rects = allCardRects.map((item) => item.rect);
    const vp = viewportSizeRef.current;
    const fitted = fitBounds(rects, vp, DEFAULT_FIT_PADDING);
    if (!fitted) return;

    // On initial mount, avoid over-zooming small graphs past 100%.
    if (!arranged && fitted.zoom > 1) {
      let minX = Infinity;
      let minY = Infinity;
      for (const r of rects) {
        minX = Math.min(minX, r.x);
        minY = Math.min(minY, r.y);
      }
      applyCameraImmediate({ x: Math.round(48 - minX), y: Math.round(32 - minY), zoom: 1 }, true);
      return;
    }

    applyCameraImmediate(fitted, true);
  }, [allCardRects, applyCameraImmediate, arrangeSeq, cameraInitialized]);

  const setZoomAtCenter = useCallback(
    (nextZoom: number) => {
      cancelAnimations();
      const vp = viewportSizeRef.current;
      const anchor = createZoomAnchor(cameraRef.current, vp.width / 2, vp.height / 2);
      applyCameraImmediate(zoomAt(cameraRef.current, nextZoom, anchor), true);
    },
    [applyCameraImmediate, cancelAnimations],
  );

  const zoomIn = useCallback(() => {
    setZoomAtCenter(clampZoom(cameraRef.current.zoom + 0.2));
  }, [setZoomAtCenter]);

  const zoomOut = useCallback(() => {
    setZoomAtCenter(clampZoom(cameraRef.current.zoom - 0.2));
  }, [setZoomAtCenter]);

  const resetZoom100 = useCallback(() => {
    setZoomAtCenter(1);
  }, [setZoomAtCenter]);

  const fitAll = useCallback(() => {
    cancelAnimations();
    const rects = allRectsRef.current.map((item) => item.rect);
    const fitted = fitBounds(rects, viewportSizeRef.current, DEFAULT_FIT_PADDING);
    if (fitted) applyCameraImmediate(fitted, true);
  }, [applyCameraImmediate, cancelAnimations]);

  const fitSelected = useCallback(() => {
    cancelAnimations();
    const sel = selectedIdRef.current;
    if (!sel) return;
    const target = allRectsRef.current.find((item) => item.id === sel);
    if (!target) return;
    const fitted = fitBounds([target.rect], viewportSizeRef.current, DEFAULT_FIT_PADDING);
    if (fitted) applyCameraImmediate(fitted, true);
  }, [applyCameraImmediate, cancelAnimations]);

  const centerCurrent = useCallback(() => {
    cancelAnimations();
    const rects = allRectsRef.current;
    if (rects.length === 0) return;
    const sel = selectedIdRef.current;
    const target = (sel ? rects.find((item) => item.id === sel) : undefined) ?? rects[rects.length - 1];
    if (!target) return;
    applyCameraImmediate(centerOn(target.rect, viewportSizeRef.current, cameraRef.current.zoom), true);
  }, [applyCameraImmediate, cancelAnimations]);

  // Wheel listener (native passive: false): default = pan, Ctrl/Meta = cursor-anchored smooth zoom, card scroller preserved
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
      applyCameraImmediate(res.camera, res.done);
      if (res.done) {
        zoomAnimRef.current = null;
      } else {
        zoomFrameRef.current = window.requestAnimationFrame(advanceZoom);
      }
    };

    const onWheel = (event: WheelEvent) => {
      if (activeGestureStopRef.current !== null) return;

      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const delta = wheelZoomDelta(event, viewport.clientHeight || viewportSizeRef.current.height);
        if (delta === 0) return;
        if (pendingWheelPanRef.current !== null) cancelAnimations();
        const base = zoomAnimRef.current?.anim.targetZoom ?? cameraRef.current.zoom;
        const targetZoom = multiplicativeZoomTarget(base, delta, 'standard');
        if (targetZoom === cameraRef.current.zoom) {
          cancelAnimations();
          return;
        }
        const bounds = viewport.getBoundingClientRect();
        const localX = event.clientX - bounds.left;
        const localY = event.clientY - bounds.top;
        const anchor = createZoomAnchor(cameraRef.current, localX, localY);

        if (prefersReducedMotion()) {
          cancelAnimations();
          applyCameraImmediate(zoomAt(cameraRef.current, targetZoom, anchor), true);
          return;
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
      const delta = wheelPanDelta(event, {
        width: viewport.clientWidth || viewportSizeRef.current.width,
        height: viewport.clientHeight || viewportSizeRef.current.height,
      });
      if (delta.x === 0 && delta.y === 0) return;
      if (zoomAnimRef.current !== null) cancelAnimations();
      if (!pendingWheelPanRef.current) {
        pendingWheelPanRef.current = { x: 0, y: 0 };
      }
      pendingWheelPanRef.current.x += delta.x;
      pendingWheelPanRef.current.y += delta.y;

      if (panFrameRef.current === 0) {
        panFrameRef.current = window.requestAnimationFrame(() => {
          panFrameRef.current = 0;
          const pending = pendingWheelPanRef.current;
          pendingWheelPanRef.current = null;
          if (!pending || document.hidden || activeGestureStopRef.current !== null) return;
          const cur = cameraRef.current;
          applyCameraImmediate({ x: cur.x - pending.x, y: cur.y - pending.y, zoom: cur.zoom }, true);
        });
      }
    };

    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      viewport.removeEventListener('wheel', onWheel);
      cancelAnimations();
    };
  }, [applyCameraImmediate, cancelAnimations, viewportRef]);

  // Unified pointer gesture engine (background/middle/Space pan OR card drag >= 5px)
  const startGesture = useCallback(
    (
      ev: { pointerId: number; clientX: number; clientY: number },
      owner: HTMLElement,
      dragCard: { nodeId: string; originPosition: Point } | null,
    ) => {
      if (activeGestureStopRef.current !== null) return;
      cancelAnimations();

      const startClient = { x: ev.clientX, y: ev.clientY };
      const startZoom = cameraRef.current.zoom;
      const original = dragCard
        ? { x: dragCard.originPosition.x, y: dragCard.originPosition.y }
        : { x: cameraRef.current.x, y: cameraRef.current.y };

      let currentPos = { ...original };
      let moved = false;
      let frame = 0;
      let stopped = false;

      const applyFrame = () => {
        frame = 0;
        if (dragCard) {
          setDragPosition({ ...currentPos });
        } else {
          applyCameraImmediate(
            { x: currentPos.x, y: currentPos.y, zoom: cameraRef.current.zoom },
            false,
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
          try {
            if (next.type !== 'pointerup' && typeof owner.setPointerCapture === 'function') {
              owner.setPointerCapture(ev.pointerId);
            }
          } catch {
            // Synthetic events in tests may not have an active browser pointerId.
          }
          if (dragCard) {
            setDraggingNodeId(dragCard.nodeId);
            setDragPosition({ ...original });
          } else {
            setIsPanning(true);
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
            if (!cancelled) {
              onCommitCardDrag(dragCard.nodeId, finalPos);
            }
          } else {
            applyCameraImmediate(
              { x: finalPos.x, y: finalPos.y, zoom: cameraRef.current.zoom },
              true,
            );
          }
          // Reset click suppression on next tick so pointerup's paired click is ignored once.
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 0);
        }

        activeGestureStopRef.current = null;
        setIsPanning(false);
        setDraggingNodeId(null);
        setDragPosition(null);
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
    [applyCameraImmediate, cancelAnimations, onCommitCardDrag],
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

      // Escape cancels an active drag/pan first (restoring original position)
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
          setSpacePan(false);
          return;
        }
        return;
      }

      if (isEditableElement(document.activeElement) || isEditableElement(event.target)) return;

      const viewport = viewportRef.current;
      const active = document.activeElement;
      const canvasFocused =
        viewport !== null &&
        active instanceof Element &&
        (viewport.contains(active) ||
          active.closest('[data-testid="chronicle-canvas-controls"]') !== null);

      if (!canvasFocused) return;

      if (event.key === ' ') {
        // Keep native button activation on Space when a button is focused.
        if (active instanceof Element && active.closest('button, [role="button"]')) {
          if (!active.hasAttribute('data-chronicle-node-id')) return;
        }
        if (!event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          if (!spacePanRef.current) {
            spacePanRef.current = true;
            setSpacePan(true);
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
        setSpacePan(false);
      }
    };

    // Window blur commits an unfinished card drag at its current position; visibilitychange cancels & restores.
    const onWindowBlur = () => {
      if (spacePanRef.current) {
        spacePanRef.current = false;
        setSpacePan(false);
      }
      activeGestureStopRef.current?.(false);
      cancelAnimations();
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (spacePanRef.current) {
          spacePanRef.current = false;
          setSpacePan(false);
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
    viewportRef,
    zoomIn,
    zoomOut,
  ]);

  return {
    camera,
    viewportSize,
    isPanning,
    spacePan,
    draggingNodeId,
    dragPosition,
    suppressClickRef,
    zoomIn,
    zoomOut,
    resetZoom100,
    fitAll,
    fitSelected,
    centerCurrent,
    setZoomAtCenter,
    beginCardPointerDown,
  };
}
