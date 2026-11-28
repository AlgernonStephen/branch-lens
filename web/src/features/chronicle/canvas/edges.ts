/**
 * Adapted from liangmianya/dsh-synapse v0.5.11 (commit 1c740dd, app.js)
 * under the MIT License. See THIRD_PARTY_NOTICES.md at the repository root.
 *
 * Unified canonical connector path generator for BranchLens Chronicle edges,
 * combining dsh-synapse's clamped horizontal Bezier curve with a vertical
 * S-curve fallback when the target lies in the same column or to the left.
 */

import type { Point } from './regionIndex';

export function forwardConnectorPath(
  from: Point,
  to: Point,
  width: number,
  height: number,
): string {
  const fromX = from.x + width;
  const fromY = from.y + height / 2;
  const toX = to.x;
  const toY = to.y + height / 2;
  const bend = Math.min(110, Math.max(36, Math.abs(toX - fromX) * 0.2));
  return `M ${fromX} ${fromY} C ${fromX + bend} ${fromY}, ${toX - bend} ${toY}, ${toX} ${toY}`;
}

export function connectorPath(
  from: Point,
  to: Point,
  width: number,
  height: number,
): string {
  if (to.x > from.x + width - 8) {
    return forwardConnectorPath(from, to, width, height);
  }
  // Same column or reverse X order: route via top/bottom centers with a smooth S-curve.
  const fromBelow = from.y > to.y;
  const sx = from.x + width / 2;
  const sy = fromBelow ? from.y : from.y + height;
  const ex = to.x + width / 2;
  const ey = fromBelow ? to.y + height : to.y;
  const midY = (sy + ey) / 2;
  return `M ${sx} ${sy} C ${sx} ${midY}, ${ex} ${midY}, ${ex} ${ey}`;
}
