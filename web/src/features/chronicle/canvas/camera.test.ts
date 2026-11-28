import { describe, expect, it } from 'vitest';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  centerOn,
  createZoomAnchor,
  fitBounds,
  multiplicativeZoomTarget,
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
});
