/**
 * Adapted from liangmianya/dsh-synapse v0.5.11 (commit 1c740dd, app.js)
 * under the MIT License. See THIRD_PARTY_NOTICES.md at the repository root.
 */

import type { Point, WorldBounds } from './regionIndex';

export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 4;
export const WHEEL_ZOOM_RATE = 0.0015;
export const WHEEL_LINE_PIXELS = 16;
export const ZOOM_SMOOTHING_MS = 65;
export const DEFAULT_FIT_PADDING = 96;

export const ZOOM_SPEED_FACTORS = Object.freeze({
  slow: 0.6,
  standard: 1,
  fast: 1.6,
});

export type ZoomSpeed = keyof typeof ZOOM_SPEED_FACTORS;

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface WorldRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ZoomAnchor {
  localX: number;
  localY: number;
  worldX: number;
  worldY: number;
}

export interface ZoomAnimationState {
  targetZoom: number;
  anchor: ZoomAnchor;
}

export interface WheelLike {
  deltaY: number;
  deltaX?: number;
  deltaMode?: number;
  shiftKey?: boolean;
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function screenToWorld(cam: CameraState, localX: number, localY: number): Point {
  const z = clampZoom(cam.zoom);
  return {
    x: (localX - cam.x) / z,
    y: (localY - cam.y) / z,
  };
}

export function worldToScreen(cam: CameraState, worldX: number, worldY: number): Point {
  const z = clampZoom(cam.zoom);
  return {
    x: cam.x + worldX * z,
    y: cam.y + worldY * z,
  };
}

export function createZoomAnchor(cam: CameraState, localX: number, localY: number): ZoomAnchor {
  const world = screenToWorld(cam, localX, localY);
  return {
    localX,
    localY,
    worldX: world.x,
    worldY: world.y,
  };
}

/**
 * Zooms the camera to `nextZoom` (clamped to [0.2, 4]) while keeping the world
 * point under `anchor` fixed at the same local screen coordinates.
 */
export function zoomAt(
  cam: CameraState,
  nextZoom: number,
  anchor: ZoomAnchor,
): CameraState {
  const zoom = clampZoom(nextZoom);
  if (zoom === cam.zoom) return cam;
  return {
    x: anchor.localX - anchor.worldX * zoom,
    y: anchor.localY - anchor.worldY * zoom,
    zoom,
  };
}

export function wheelZoomDelta(
  input: Pick<WheelLike, 'deltaY' | 'deltaMode'>,
  viewportHeight: number,
): number {
  const mode = input.deltaMode ?? 0;
  const delta = input.deltaY;
  const unit =
    mode === 1
      ? WHEEL_LINE_PIXELS
      : mode === 2
        ? Math.max(1, viewportHeight)
        : 1;
  const pixels = delta * unit;
  return Number.isFinite(pixels) ? pixels : 0;
}

export function wheelPanDelta(input: WheelLike, viewport: ViewportSize): Point {
  const mode = input.deltaMode ?? 0;
  const unitX =
    mode === 1
      ? WHEEL_LINE_PIXELS
      : mode === 2
        ? Math.max(1, viewport.width)
        : 1;
  const unitY =
    mode === 1
      ? WHEEL_LINE_PIXELS
      : mode === 2
        ? Math.max(1, viewport.height)
        : 1;
  let dx = Number.isFinite(input.deltaX ?? 0) ? (input.deltaX ?? 0) * unitX : 0;
  let dy = Number.isFinite(input.deltaY) ? input.deltaY * unitY : 0;
  if (input.shiftKey && dx === 0) {
    dx = dy;
    dy = 0;
  }
  return { x: dx, y: dy };
}

export function multiplicativeZoomTarget(
  baseZoom: number,
  deltaPixels: number,
  speed: ZoomSpeed = 'standard',
): number {
  if (!Number.isFinite(deltaPixels) || deltaPixels === 0) {
    return clampZoom(baseZoom);
  }
  const factor = ZOOM_SPEED_FACTORS[speed] ?? 1;
  return clampZoom(baseZoom * Math.exp(-deltaPixels * WHEEL_ZOOM_RATE * factor));
}

/**
 * Advances a smooth zoom animation in log-zoom space using elapsed frame time
 * (capped at 64ms) so 16ms and 33ms frame steps converge to the same curve.
 */
export function stepZoom(
  cam: CameraState,
  anim: ZoomAnimationState,
  dtMs: number,
): { camera: CameraState; done: boolean } {
  const targetZoom = clampZoom(anim.targetZoom);
  const currentZoom = clampZoom(cam.zoom);
  const elapsed = Math.min(64, Math.max(0, Number.isFinite(dtMs) ? dtMs : 0));
  const distance = Math.log(targetZoom / currentZoom);
  if (Math.abs(distance) < 0.001) {
    return {
      camera: zoomAt(cam, targetZoom, anim.anchor),
      done: true,
    };
  }
  const nextZoom =
    currentZoom * Math.exp(distance * (1 - Math.exp(-elapsed / ZOOM_SMOOTHING_MS)));
  const clampedNext = clampZoom(nextZoom);
  const done = clampedNext === targetZoom || Math.abs(Math.log(targetZoom / clampedNext)) < 0.001;
  return {
    camera: zoomAt(cam, done ? targetZoom : clampedNext, anim.anchor),
    done,
  };
}

export function worldBounds(
  cam: CameraState,
  viewport: ViewportSize,
  margin = 0,
): WorldBounds | null {
  if (viewport.width <= 0 || viewport.height <= 0) return null;
  const z = clampZoom(cam.zoom);
  return {
    left: -cam.x / z - margin,
    right: (viewport.width - cam.x) / z + margin,
    top: -cam.y / z - margin,
    bottom: (viewport.height - cam.y) / z + margin,
  };
}

export function fitBounds(
  rects: ReadonlyArray<WorldRect>,
  viewport: ViewportSize,
  pad = DEFAULT_FIT_PADDING,
): CameraState | null {
  if (rects.length === 0 || viewport.width <= 0 || viewport.height <= 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    left = Math.min(left, r.x);
    top = Math.min(top, r.y);
    right = Math.max(right, r.x + r.width);
    bottom = Math.max(bottom, r.y + r.height);
  }
  const spanW = Math.max(1, right - left);
  const spanH = Math.max(1, bottom - top);
  const availW = Math.max(1, viewport.width - pad);
  const availH = Math.max(1, viewport.height - pad);
  const zoom = clampZoom(Math.min(availW / spanW, availH / spanH));
  return {
    x: viewport.width / 2 - ((left + right) / 2) * zoom,
    y: viewport.height / 2 - ((top + bottom) / 2) * zoom,
    zoom,
  };
}

export function centerOn(
  rect: WorldRect,
  viewport: ViewportSize,
  zoom: number,
): CameraState {
  const z = clampZoom(zoom);
  return {
    x: viewport.width / 2 - (rect.x + rect.width / 2) * z,
    y: viewport.height / 2 - (rect.y + rect.height / 2) * z,
    zoom: z,
  };
}
