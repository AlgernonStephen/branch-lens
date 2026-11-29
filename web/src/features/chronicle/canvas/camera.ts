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
export const FIT_SELECTED_MIN_ZOOM = 0.75;
export const FIT_SELECTED_MAX_ZOOM = 1.15;
export const READABLE_NODE_MIN_ZOOM = 0.85;
export const READABLE_NODE_MAX_ZOOM = 1.15;
export const READABLE_NODE_ZOOM_UP_TARGET = 0.95;
export const READABLE_NODE_ZOOM_DOWN_THRESHOLD = 1.25;
export const READABLE_NODE_ZOOM_DOWN_TARGET = 1.05;
export const INITIAL_DEFAULT_ZOOM = 1;
export const INITIAL_LARGE_GRAPH_ZOOM_THRESHOLD = 0.45;
export const INITIAL_LARGE_GRAPH_FOCUS_ZOOM = INITIAL_DEFAULT_ZOOM;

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

export interface SafeAreaBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface NamedWorldRect {
  id: string;
  rect: WorldRect;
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

export function centerOnSafeArea(
  rect: WorldRect,
  viewport: ViewportSize,
  zoom: number,
  safeArea?: SafeAreaBounds,
): CameraState {
  const z = clampZoom(zoom);
  const cx = safeArea ? (safeArea.left + safeArea.right) / 2 : viewport.width / 2;
  const cy = safeArea ? (safeArea.top + safeArea.bottom) / 2 : viewport.height / 2;
  return {
    x: cx - (rect.x + rect.width / 2) * z,
    y: cy - (rect.y + rect.height / 2) * z,
    zoom: z,
  };
}

/**
 * Gently pulls single-node focus zoom into the comfortable [0.85, 1.15] reading range:
 * - Zoomed out (< 0.85) -> lifts to 0.95 so text is immediately legible
 * - Deeply zoomed in (> 1.25) -> eases back to 1.05 instead of giant 300%+ cards
 * - Slightly over max (1.15 < z <= 1.25) -> caps at 1.15
 */
export function resolveReadableNodeZoom(currentZoom: number): number {
  const z = clampZoom(currentZoom);
  if (z < READABLE_NODE_MIN_ZOOM) return READABLE_NODE_ZOOM_UP_TARGET;
  if (z > READABLE_NODE_ZOOM_DOWN_THRESHOLD) return READABLE_NODE_ZOOM_DOWN_TARGET;
  if (z > READABLE_NODE_MAX_ZOOM) return READABLE_NODE_MAX_ZOOM;
  return z;
}

/**
 * Fits selected card(s) within the viewport (or drawer-aware safe area) while clamping
 * zoom to [0.75, 1.15] so single-card selection never explodes to 330% giant cards.
 */
export function fitSelectionBounds(
  rects: ReadonlyArray<WorldRect>,
  viewport: ViewportSize,
  opts: {
    pad?: number;
    minZoom?: number;
    maxZoom?: number;
    safeArea?: SafeAreaBounds;
  } = {},
): CameraState | null {
  if (rects.length === 0 || viewport.width <= 0 || viewport.height <= 0) return null;
  const areaLeft = opts.safeArea ? opts.safeArea.left : 0;
  const areaRight = opts.safeArea ? opts.safeArea.right : viewport.width;
  const areaTop = opts.safeArea ? opts.safeArea.top : 0;
  const areaBottom = opts.safeArea ? opts.safeArea.bottom : viewport.height;
  const areaW = Math.max(1, areaRight - areaLeft);
  const areaH = Math.max(1, areaBottom - areaTop);
  const pad = opts.pad ?? DEFAULT_FIT_PADDING;
  const minZoom = opts.minZoom ?? FIT_SELECTED_MIN_ZOOM;
  const maxZoom = opts.maxZoom ?? FIT_SELECTED_MAX_ZOOM;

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
  const availW = Math.max(1, areaW - pad);
  const availH = Math.max(1, areaH - pad);
  const rawZoom = Math.min(availW / spanW, availH / spanH);
  const zoom = clampZoom(Math.min(maxZoom, Math.max(minZoom, rawZoom)));
  return {
    x: (areaLeft + areaRight) / 2 - ((left + right) / 2) * zoom,
    y: (areaTop + areaBottom) / 2 - ((top + bottom) / 2) * zoom,
    zoom,
  };
}

function rectOverlapsBounds(r: WorldRect, b: WorldBounds): boolean {
  return r.x + r.width > b.left && r.x < b.right && r.y + r.height > b.top && r.y < b.bottom;
}

/**
 * Resets zoom to 100% without ever stranding the user in blank whitespace:
 * 1. If a card is selected, centers it at 100% inside the safe area.
 * 2. Otherwise checks if zooming at viewport center keeps any card clearly visible.
 * 3. If the resulting 100% viewport would be blank (e.g. L-shaped graph void), snaps to
 *    the card nearest to the current viewport center (or fallback active node) at 100%.
 */
export function computeResetZoom100Camera(
  cam: CameraState,
  viewport: ViewportSize,
  allCardRects: ReadonlyArray<NamedWorldRect>,
  selectedNodeId: string | null,
  opts: {
    safeArea?: SafeAreaBounds;
    fallbackFocusNodeId?: string | null;
  } = {},
): CameraState {
  if (selectedNodeId) {
    const selected = allCardRects.find((item) => item.id === selectedNodeId);
    if (selected) {
      return centerOnSafeArea(selected.rect, viewport, 1, opts.safeArea);
    }
  }

  const anchor = createZoomAnchor(cam, viewport.width / 2, viewport.height / 2);
  const candidate = zoomAt(cam, 1, anchor);
  if (allCardRects.length === 0) return candidate;

  const insetX = Math.min(32, viewport.width * 0.1);
  const insetY = Math.min(32, viewport.height * 0.1);
  const visibleAt100 = worldBounds(candidate, viewport, 0);
  if (visibleAt100) {
    const coreBounds: WorldBounds = {
      left: visibleAt100.left + insetX,
      right: visibleAt100.right - insetX,
      top: visibleAt100.top + insetY,
      bottom: visibleAt100.bottom - insetY,
    };
    if (allCardRects.some((item) => rectOverlapsBounds(item.rect, coreBounds))) {
      return candidate;
    }
  }

  const centerWorld = screenToWorld(cam, viewport.width / 2, viewport.height / 2);
  let nearest: NamedWorldRect | null = null;
  let bestDistSq = Infinity;
  for (const item of allCardRects) {
    const rx = item.rect.x + item.rect.width / 2;
    const ry = item.rect.y + item.rect.height / 2;
    const dx = rx - centerWorld.x;
    const dy = ry - centerWorld.y;
    const distSq = dx * dx + dy * dy;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      nearest = item;
    }
  }

  const target =
    nearest ??
    (opts.fallbackFocusNodeId
      ? allCardRects.find((item) => item.id === opts.fallbackFocusNodeId)
      : undefined) ??
    allCardRects[allCardRects.length - 1];
  return centerOn(target.rect, viewport, 1);
}

/**
 * Computes initial landing camera for the canvas (REQ-024):
 * - Always lands at crisp 100% (`zoom = 1`, unless an explicit `opts.zoom` override is passed)
 *   across small, medium, and large graphs so users can immediately read cards at native scale.
 * - Focuses on `opts.focusNodeId` (working tree > latest active branch > latest rightmost node),
 *   framing compact graphs cleanly inside the viewport with the left rail visible, and framing
 *   wider graphs with the latest node vertically centered on the right half so its preceding
 *   1-2 context cards are also immediately visible.
 * - Users can still press Shift+1 / "适配全部" anytime for bird's-eye overview.
 */
export function computeInitialCanvasCamera(
  allCardRects: ReadonlyArray<NamedWorldRect>,
  fitExtraRects: ReadonlyArray<WorldRect>,
  viewport: ViewportSize,
  opts: {
    arranged?: boolean;
    focusNodeId?: string | null;
    zoom?: number;
  } = {},
): CameraState | null {
  if (allCardRects.length === 0 || viewport.width <= 0 || viewport.height <= 0) return null;

  const zoom = clampZoom(opts.zoom ?? INITIAL_DEFAULT_ZOOM);
  const rects = [...allCardRects.map((item) => item.rect), ...fitExtraRects];

  let anchor = opts.focusNodeId
    ? allCardRects.find((item) => item.id === opts.focusNodeId)
    : undefined;
  if (!anchor) {
    anchor = allCardRects[allCardRects.length - 1];
    for (const item of allCardRects) {
      if (item.rect.x + item.rect.width >= anchor.rect.x + anchor.rect.width) {
        anchor = item;
      }
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }

  const totalWidth = Math.max(1, (maxX - minX) * zoom);
  const totalHeight = Math.max(1, (maxY - minY) * zoom);
  const anchorW = anchor.rect.width * zoom;
  const anchorH = anchor.rect.height * zoom;

  // Horizontal framing at 100%:
  // - Small graph (fits comfortably within viewport - 96px): keep left rail & whole graph in view
  // - Medium / large graph: place latest node near right edge with comfortable margin so preceding cards stay legible
  let x: number;
  if (totalWidth <= viewport.width - 96) {
    x = Math.round(48 - minX * zoom);
  } else {
    const rightMargin = Math.min(96, Math.max(40, viewport.width * 0.1));
    const preferredX = viewport.width - rightMargin - (anchor.rect.x + anchor.rect.width) * zoom;
    const maxXBound = 48 - minX * zoom;
    x = Math.round(Math.min(preferredX, maxXBound));
  }

  // Guarantee anchor horizontally inside visible viewport (even on narrow viewports or left-anchored focus)
  const safePadX = Math.min(16, Math.max(0, (viewport.width - anchorW) / 2));
  if (x + anchor.rect.x * zoom < safePadX) {
    x = Math.round(safePadX - anchor.rect.x * zoom);
  } else if (x + (anchor.rect.x + anchor.rect.width) * zoom > viewport.width - safePadX) {
    x = Math.round(viewport.width - safePadX - (anchor.rect.x + anchor.rect.width) * zoom);
  }

  // Vertical framing at 100%: center anchor comfortably above the bottom control bar
  const anchorCy = anchor.rect.y + anchor.rect.height / 2;
  const targetCy = viewport.height > 260 ? (viewport.height - 44) / 2 : viewport.height / 2;
  const centeredY = Math.round(targetCy - anchorCy * zoom);
  let y =
    totalHeight <= viewport.height - 96
      ? centeredY
      : Math.round(Math.min(centeredY, 32 - minY * zoom));

  const safeTop = Math.min(24, Math.max(0, (viewport.height - anchorH) / 2));
  const bottomReserve = Math.min(56, Math.max(0, viewport.height - anchorH - safeTop));
  const safeBottom = Math.max(safeTop + anchorH, viewport.height - bottomReserve);
  if (y + anchor.rect.y * zoom < safeTop) {
    y = Math.round(safeTop - anchor.rect.y * zoom);
  } else if (y + (anchor.rect.y + anchor.rect.height) * zoom > safeBottom) {
    y = Math.round(safeBottom - (anchor.rect.y + anchor.rect.height) * zoom);
  }

  return { x, y, zoom };
}
