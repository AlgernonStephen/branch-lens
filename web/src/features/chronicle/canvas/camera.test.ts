import { describe, expect, it } from 'vitest';
import {
  FIT_SELECTED_MAX_ZOOM,
  FIT_SELECTED_MIN_ZOOM,
  INITIAL_DEFAULT_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
  READABLE_NODE_MAX_ZOOM,
  READABLE_NODE_MIN_ZOOM,
  centerOn,
  computeInitialCanvasCamera,
  computeResetZoom100Camera,
  createZoomAnchor,
  fitBounds,
  fitSelectionBounds,
  multiplicativeZoomTarget,
  resolveReadableNodeZoom,
  screenToWorld,
  stepZoom,
  wheelPanDelta,
  wheelZoomDelta,
  worldBounds,
  zoomAt,
  type CameraState,
} from './camera';

describe('camera math (ported from dsh-synapse canvas-runtime & conversation-focus)', () => {
  it('clamps zoom to [0.2, 4] and preserves world anchor coordinate within < 0.5px', () => {
    const start: CameraState = { x: -80, y: 30, zoom: 1 };
    const anchor = createZoomAnchor(start, 200, 120);
    expect(anchor.worldX).toBeCloseTo(280, 10);
    expect(anchor.worldY).toBeCloseTo(90, 10);

    for (const [requested, expected] of [
      [0.05, MIN_ZOOM],
      [9, MAX_ZOOM],
      [0.5, 0.5],
      [2.25, 2.25],
    ] as const) {
      const next = zoomAt(start, requested, anchor);
      expect(next.zoom).toBe(expected);
      const afterWorld = screenToWorld(next, anchor.localX, anchor.localY);
      expect(Math.abs(afterWorld.x - anchor.worldX)).toBeLessThan(1e-9);
      expect(Math.abs(afterWorld.y - anchor.worldY)).toBeLessThan(1e-9);
    }
  });

  it('produces identical multiplicative zoom across pixel, line, and page wheel modes', () => {
    const vh = 800;
    const targets = (
      [
        [-16, 0],
        [-1, 1],
        [-0.02, 2],
      ] as const
    ).map(([deltaY, deltaMode]) =>
      multiplicativeZoomTarget(1, wheelZoomDelta({ deltaY, deltaMode }, vh), 'standard'),
    );
    expect(targets[0]).toBeCloseTo(targets[1], 10);
    expect(targets[0]).toBeCloseTo(targets[2], 10);
  });

  it('scales wheel distance by zoomSpeed and ignores zero / invalid deltas', () => {
    const slow = multiplicativeZoomTarget(1, -100, 'slow');
    const standard = multiplicativeZoomTarget(1, -100, 'standard');
    const fast = multiplicativeZoomTarget(1, -100, 'fast');
    expect(slow).toBeLessThan(standard);
    expect(standard).toBeLessThan(fast);
    expect(Math.log(slow) / Math.log(standard)).toBeCloseTo(0.6, 10);
    expect(Math.log(fast) / Math.log(standard)).toBeCloseTo(1.6, 10);

    for (const invalid of [0, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(multiplicativeZoomTarget(1.25, wheelZoomDelta({ deltaY: invalid }, 800))).toBe(1.25);
    }
  });

  it('converges identically under 16ms and 33ms frame steps (frame-rate independent log smoothing)', () => {
    const start: CameraState = { x: -80, y: 30, zoom: 1 };
    const anchor = createZoomAnchor(start, 200, 120);
    const targetZoom = multiplicativeZoomTarget(1, -180, 'standard');

    const runWithDt = (dt: number) => {
      let cam = start;
      let steps = 0;
      let done = false;
      while (!done && steps < 200) {
        const res = stepZoom(cam, { targetZoom, anchor }, dt);
        cam = res.camera;
        done = res.done;
        steps += 1;
        // Anchor remains locked at every intermediate frame
        const w = screenToWorld(cam, anchor.localX, anchor.localY);
        expect(Math.abs(w.x - anchor.worldX)).toBeLessThan(1e-9);
        expect(Math.abs(w.y - anchor.worldY)).toBeLessThan(1e-9);
      }
      expect(done).toBe(true);
      return cam;
    };

    // Equal elapsed time comparison (160ms = 10x16ms vs 20x8ms)
    let cam16 = start;
    let cam8 = start;
    for (let i = 0; i < 10; i += 1) cam16 = stepZoom(cam16, { targetZoom, anchor }, 16).camera;
    for (let i = 0; i < 20; i += 1) cam8 = stepZoom(cam8, { targetZoom, anchor }, 8).camera;
    expect(cam16.zoom).toBeCloseTo(cam8.zoom, 10);

    // Final convergence with 16ms vs 33ms frame steps
    const settled16 = runWithDt(16);
    const settled33 = runWithDt(33);
    expect(settled16.zoom).toBeCloseTo(settled33.zoom, 10);
    expect(settled16.x).toBeCloseTo(settled33.x, 10);
    expect(settled16.y).toBeCloseTo(settled33.y, 10);
  });

  it('handles wheel panning including Shift vertical-to-horizontal translation without double-translating', () => {
    const vp = { width: 1000, height: 800 };
    expect(wheelPanDelta({ deltaX: 10, deltaY: 30 }, vp)).toEqual({ x: 10, y: 30 });
    expect(wheelPanDelta({ deltaX: 0, deltaY: 16, shiftKey: true }, vp)).toEqual({ x: 16, y: 0 });
    // Browsers that already map Shift+wheel into deltaX must not lose it
    expect(wheelPanDelta({ deltaX: 16, deltaY: 0, shiftKey: true }, vp)).toEqual({ x: 16, y: 0 });
  });

  it('fits all rects inside viewport with 96px margin and centers without altering zoom', () => {
    const vp = { width: 1000, height: 700 };
    const rects = [
      { x: 0, y: 0, width: 310, height: 276 },
      { x: 1800, y: 1000, width: 310, height: 276 },
    ];
    const fitted = fitBounds(rects, vp, 96);
    expect(fitted).not.toBeNull();
    expect(fitted!.zoom).toBeLessThan(0.5);

    for (const r of rects) {
      const sx = fitted!.x + r.x * fitted!.zoom;
      const sy = fitted!.y + r.y * fitted!.zoom;
      expect(sx).toBeGreaterThanOrEqual(48 - 1e-9);
      expect(sx + r.width * fitted!.zoom).toBeLessThanOrEqual(952 + 1e-9);
      expect(sy).toBeGreaterThanOrEqual(48 - 1e-9);
      expect(sy + r.height * fitted!.zoom).toBeLessThanOrEqual(652 + 1e-9);
    }

    const centered = centerOn(rects[1], vp, fitted!.zoom);
    expect(centered.zoom).toBe(fitted!.zoom);
    expect(centered.x).toBeCloseTo(500 - 1955 * fitted!.zoom, 10);
    expect(centered.y).toBeCloseTo(350 - 1138 * fitted!.zoom, 10);

    const wb = worldBounds({ x: -100, y: -50, zoom: 0.5 }, vp, 360);
    expect(wb).toEqual({
      left: 200 - 360,
      right: 2200 + 360,
      top: 100 - 360,
      bottom: 1500 + 360,
    });
  });

  it('BL-P1-10: fitSelectionBounds clamps single-card zoom to [0.75, 1.15] instead of 330% giant cards', () => {
    const card = { x: 800, y: 120, width: 268, height: 152 };

    // Wide desktop viewport: uncapped fitBounds would exceed 3.3x, fitSelectionBounds caps at 1.15
    const desktop = fitSelectionBounds([card], { width: 1200, height: 700 });
    expect(desktop).not.toBeNull();
    expect(desktop!.zoom).toBe(FIT_SELECTED_MAX_ZOOM);
    expect(desktop!.zoom).toBeLessThanOrEqual(1.15);

    // Drawer-aware safe area centers card inside safe bounds
    const withDrawer = fitSelectionBounds([card], { width: 1200, height: 700 }, {
      safeArea: { left: 24, right: 720, top: 24, bottom: 636 },
    });
    expect(withDrawer).not.toBeNull();
    expect(withDrawer!.zoom).toBe(FIT_SELECTED_MAX_ZOOM);
    const cardCenterScreenX = withDrawer!.x + (card.x + card.width / 2) * withDrawer!.zoom;
    expect(cardCenterScreenX).toBeCloseTo((24 + 720) / 2, 6);

    // Narrow viewport clamps gracefully down to >= 0.75
    const narrow = fitSelectionBounds([card], { width: 240, height: 240 });
    expect(narrow).not.toBeNull();
    expect(narrow!.zoom).toBe(FIT_SELECTED_MIN_ZOOM);
  });

  it('BL-P1-10: resolveReadableNodeZoom gently brings extreme zoom into [0.85, 1.15]', () => {
    expect(resolveReadableNodeZoom(0.2)).toBe(0.95);
    expect(resolveReadableNodeZoom(0.45)).toBe(0.95);
    expect(resolveReadableNodeZoom(0.84)).toBe(0.95);
    expect(resolveReadableNodeZoom(0.85)).toBe(0.85);
    expect(resolveReadableNodeZoom(1.0)).toBe(1.0);
    expect(resolveReadableNodeZoom(1.15)).toBe(1.15);
    expect(resolveReadableNodeZoom(1.2)).toBe(1.15);
    expect(resolveReadableNodeZoom(1.3)).toBe(1.05);
    expect(resolveReadableNodeZoom(3.1)).toBe(1.05);

    for (const z of [0.2, 0.5, 0.9, 1.0, 1.2, 2.5, 3.8]) {
      const out = resolveReadableNodeZoom(z);
      expect(out).toBeGreaterThanOrEqual(READABLE_NODE_MIN_ZOOM);
      expect(out).toBeLessThanOrEqual(READABLE_NODE_MAX_ZOOM);
    }
  });

  it('BL-P1-10: computeResetZoom100Camera prevents blank white screens on L-shaped graphs & centers selection', () => {
    const vp = { width: 1000, height: 640 };
    // L-shaped graph: top horizontal trunk + left vertical branch, huge empty void in bottom-right
    const cards = [
      { id: 'c-left-top', rect: { x: 140, y: 90, width: 268, height: 152 } },
      { id: 'c-mid-top', rect: { x: 5000, y: 90, width: 268, height: 152 } },
      { id: 'c-right-top', rect: { x: 10000, y: 90, width: 268, height: 152 } },
      { id: 'c-left-deep', rect: { x: 140, y: 3600, width: 268, height: 152 } },
    ];

    // 1. From overview centered over empty void (5000, 2000) -> must snap to nearest card (c-mid-top) at 100%!
    const voidOverview: CameraState = {
      x: vp.width / 2 - 5134 * 0.2,
      y: vp.height / 2 - 2000 * 0.2,
      zoom: 0.2,
    };
    const snapped = computeResetZoom100Camera(voidOverview, vp, cards, null);
    expect(snapped.zoom).toBe(1);
    const snappedBounds = worldBounds(snapped, vp, 0)!;
    const visibleCards = cards.filter(
      ({ rect: r }) =>
        r.x + r.width > snappedBounds.left &&
        r.x < snappedBounds.right &&
        r.y + r.height > snappedBounds.top &&
        r.y < snappedBounds.bottom,
    );
    expect(visibleCards.map((c) => c.id)).toContain('c-mid-top');

    // 2. When a node is selected -> always centers selected node at 100%
    const withSel = computeResetZoom100Camera(voidOverview, vp, cards, 'c-right-top');
    expect(withSel.zoom).toBe(1);
    expect(withSel.x + (10000 + 134)).toBeCloseTo(vp.width / 2, 6);

    // 3. When viewport center already views a card -> zooms smoothly at center without jumping away
    const nearLeftTop: CameraState = { x: 200, y: 150, zoom: 1.4 };
    const normalReset = computeResetZoom100Camera(nearLeftTop, vp, cards, null);
    expect(normalReset.zoom).toBe(1);
    const anchorBefore = screenToWorld(nearLeftTop, vp.width / 2, vp.height / 2);
    const anchorAfter = screenToWorld(normalReset, vp.width / 2, vp.height / 2);
    expect(anchorAfter.x).toBeCloseTo(anchorBefore.x, 6);
    expect(anchorAfter.y).toBeCloseTo(anchorBefore.y, 6);
  });

  it('REQ-024: computeInitialCanvasCamera strictly lands at 100% zoom focusing latest node for small (2), medium (12), and large (80 / 120) graphs', () => {
    const vp = { width: 1280, height: 720 };
    const assertAnchorVisibleAt100 = (
      cards: ReadonlyArray<{ id: string; rect: { x: number; y: number; width: number; height: number } }>,
      extra: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
      focusNodeId: string,
    ) => {
      const landing = computeInitialCanvasCamera(cards, extra, vp, { focusNodeId });
      expect(landing).not.toBeNull();
      expect(landing!.zoom).toBe(INITIAL_DEFAULT_ZOOM);
      expect(landing!.zoom).toBe(1);

      const anchor = cards.find((c) => c.id === focusNodeId)!.rect;
      const screenLeft = landing!.x + anchor.x * landing!.zoom;
      const screenRight = landing!.x + (anchor.x + anchor.width) * landing!.zoom;
      const screenTop = landing!.y + anchor.y * landing!.zoom;
      const screenBottom = landing!.y + (anchor.y + anchor.height) * landing!.zoom;
      expect(screenLeft).toBeGreaterThanOrEqual(0);
      expect(screenRight).toBeLessThanOrEqual(vp.width);
      expect(screenTop).toBeGreaterThanOrEqual(0);
      expect(screenBottom).toBeLessThanOrEqual(vp.height);
      return landing!;
    };

    const railRect = { x: 0, y: 0, width: 114, height: 320 };

    // 1. Small graph (2 nodes): fits cleanly at 100% with left rail visible and latest node centered vertically
    const smallCards = Array.from({ length: 2 }, (_, i) => ({
      id: `small:${i}`,
      rect: { x: 134 + i * 320, y: 90, width: 268, height: 152 },
    }));
    const smallCam = assertAnchorVisibleAt100(smallCards, [railRect], 'small:1');
    // Left rail stays cleanly visible (>= 0)
    expect(smallCam.x).toBeGreaterThanOrEqual(0);

    // 2. Medium graph (12 nodes): wider than viewport -> strictly 100%, latest node framed cleanly on right half
    const mediumCards = Array.from({ length: 12 }, (_, i) => ({
      id: `med:${i}`,
      rect: { x: 134 + i * 320, y: i === 11 ? 270 : 90, width: 268, height: 152 },
    }));
    const mediumFit = fitBounds([...mediumCards.map((c) => c.rect), railRect], vp, 96)!;
    expect(mediumFit.zoom).toBeLessThan(0.75);
    const medCam = assertAnchorVisibleAt100(mediumCards, [railRect], 'med:11');
    // Preceding card (med:10) should also be visible in the 100% reading window
    const medPrevRight = medCam.x + mediumCards[10].rect.x + mediumCards[10].rect.width;
    expect(medPrevRight).toBeGreaterThan(0);

    // 3. Large graph (80 nodes & 120 nodes): fitAll < 0.45 -> still strictly 100% focused on latest node
    for (const count of [80, 120]) {
      const largeCards = Array.from({ length: count }, (_, i) => ({
        id: `trunk:${i}`,
        rect: { x: 134 + i * 320, y: 90 + (i % 3) * 180, width: 268, height: 152 },
      }));
      const fullFit = fitBounds([...largeCards.map((c) => c.rect), railRect], vp, 96)!;
      expect(fullFit.zoom).toBeLessThan(0.45);
      assertAnchorVisibleAt100(largeCards, [railRect], `trunk:${count - 1}`);
    }

    // 4. Explicit zoom override is still respected when supplied
    const overridden = computeInitialCanvasCamera(smallCards, [railRect], vp, {
      focusNodeId: 'small:1',
      zoom: 0.75,
    });
    expect(overridden!.zoom).toBe(0.75);
  });
});
