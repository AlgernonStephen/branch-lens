/**
 * Adapted from liangmianya/dsh-synapse v0.5.11 (commit 1c740dd, app.js)
 * under the MIT License. See THIRD_PARTY_NOTICES.md at the repository root.
 */

import { RegionIndex, type Point } from './regionIndex';

export interface CardDimensions {
  width: number;
  height: number;
  gapY: number;
  minY?: number;
}

export interface PlaceableCard {
  id: string;
  naturalPosition: Point;
  positionKey?: string;
}

export type PlacedCard<T extends PlaceableCard = PlaceableCard> = T & {
  position: Point;
  positionLocked: boolean;
};

export function overlapsCard(
  position: Point,
  other: Point,
  width: number,
  height: number,
): boolean {
  return (
    position.x < other.x + width &&
    position.x + width > other.x &&
    position.y < other.y + height &&
    position.y + height > other.y
  );
}

export function firstAvailableCardPosition(
  position: Point,
  occupied: ReadonlyArray<Point>,
  dims: CardDimensions,
): Point {
  const minY = dims.minY ?? 0;
  const candidate: Point = {
    x: Math.round(position.x),
    y: Math.max(minY, Math.round(position.y)),
  };
  for (let guard = 0; guard < occupied.length + 2; guard += 1) {
    const collisions = occupied.filter((other) =>
      overlapsCard(candidate, other, dims.width, dims.height),
    );
    if (collisions.length === 0) return candidate;
    candidate.y = Math.max(...collisions.map((other) => other.y + dims.height + dims.gapY));
  }
  return candidate;
}

function lookupLockedPosition(
  locked: ReadonlyMap<string, Point> | Readonly<Record<string, Point>>,
  id: string,
  positionKey?: string,
): Point | undefined {
  if (locked instanceof Map) {
    const direct = locked.get(id);
    if (direct) return direct;
    return positionKey ? locked.get(positionKey) : undefined;
  }
  const record = locked as Readonly<Record<string, Point>>;
  if (Object.prototype.hasOwnProperty.call(record, id)) return record[id];
  if (positionKey && Object.prototype.hasOwnProperty.call(record, positionKey)) {
    return record[positionKey];
  }
  return undefined;
}

/**
 * Places cards by honoring user-locked coordinates first and pushing any
 * overlapping unlocked cards downward via a RegionIndex spatial grid.
 */
export function placeCards<T extends PlaceableCard>(
  cards: ReadonlyArray<T>,
  lockedPositions: ReadonlyMap<string, Point> | Readonly<Record<string, Point>>,
  dims: CardDimensions,
): Array<PlacedCard<T>> {
  const minY = dims.minY ?? 0;
  const occupied = new RegionIndex<{ id: string; position: Point }>(1024, dims.width, dims.height);
  const placed: Array<PlacedCard<T> | undefined> = new Array(cards.length);

  // Pass 1: honor all user-locked coordinates first and register them in `occupied`
  // so unlocked cards (regardless of order) never overlap manually dragged cards.
  for (let i = 0; i < cards.length; i += 1) {
    const card = cards[i];
    const saved = lookupLockedPosition(lockedPositions, card.id, card.positionKey);
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      const position: Point = { x: saved.x, y: Math.max(minY, saved.y) };
      occupied.set({ id: card.id, position });
      placed[i] = {
        ...card,
        position,
        positionLocked: true,
      };
    }
  }

  // Pass 2: place unlocked cards while avoiding collisions with both locked and prior unlocked cards.
  for (let i = 0; i < cards.length; i += 1) {
    if (placed[i]) continue;
    const card = cards[i];
    const candidate: Point = {
      x: Math.round(card.naturalPosition.x),
      y: Math.max(minY, Math.round(card.naturalPosition.y)),
    };

    for (let guard = 0; guard < cards.length + 2; guard += 1) {
      const collisions = occupied
        .query({
          left: candidate.x,
          right: candidate.x + dims.width,
          top: candidate.y,
          bottom: candidate.y + dims.height,
        })
        .filter((other) => overlapsCard(candidate, other.position, dims.width, dims.height));
      if (collisions.length === 0) break;
      candidate.y = Math.max(
        ...collisions.map((other) => other.position.y + dims.height + dims.gapY),
      );
    }

    const result: PlacedCard<T> = {
      ...card,
      position: candidate,
      positionLocked: false,
    };
    occupied.set({ id: card.id, position: candidate });
    placed[i] = result;
  }

  return placed as Array<PlacedCard<T>>;
}
