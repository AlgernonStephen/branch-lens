/**
 * Adapted from liangmianya/dsh-synapse v0.5.11 (commit 1c740dd, app.js)
 * under the MIT License. See THIRD_PARTY_NOTICES.md at the repository root.
 */

import type { PositionedItem, RegionIndex, WorldBounds } from './regionIndex';

export const OVERVIEW_ZOOM = 0.55;
export const REGION_BUCKET_PX = 128;
export const REGION_MARGIN = 360;
export const REGION_PREFETCH_MARGIN = 720;
export const MAP_DETAIL_CARDS = 80;
export const MAP_OVERVIEW_CARDS = 320;
export const MAP_MAX_EDGES = 640;

export interface PlanEdgeLike {
  id: string;
  fromId: string;
  toId: string;
}

export interface RegionPlanOptions<
  T extends PositionedItem,
  E extends PlanEdgeLike,
> {
  index: RegionIndex<T>;
  viewportBounds: WorldBounds;
  zoom: number;
  cardWidth: number;
  cardHeight: number;
  edges: ReadonlyArray<E>;
  selectedId?: string | null;
  revision?: string | number;
  margin?: number;
  prefetchMargin?: number;
  overviewZoom?: number;
  detailLimit?: number;
  overviewLimit?: number;
  edgeLimit?: number;
  /** Optional explicit expanded query bounds (e.g. asymmetric velocity lookahead). */
  queryBounds?: WorldBounds;
  /** Skip the secondary 720px prefetch spatial query when there is no prefetch consumer. */
  includePrefetch?: boolean;
  /** IDs that must remain mounted even when dragged or outside the priority slice. */
  pinnedIds?: ReadonlySet<string>;
  /** Optional index lookup to stabilize DOM mounting order independent of distance sort. */
  stableOrderById?: ReadonlyMap<string, number>;
}

export interface RegionPlanResult<
  T extends PositionedItem,
  E extends PlanEdgeLike,
> {
  overview: boolean;
  mountIds: Set<string>;
  mountedCards: T[];
  prefetchIds: string[];
  mountedEdges: E[];
  totalNearby: number;
  limited: boolean;
  planKey: string;
}

/**
 * Computes the cheap 128-world-px bucket key BEFORE any spatial query or sorting.
 * Includes layout revision, LOD boolean (zoom < overviewZoom), selectedId, and
 * the 4 quantized viewport edges.
 */
export function computeRegionBucketKey(
  viewportBounds: WorldBounds,
  zoom: number,
  selectedId: string | null | undefined,
  revision: string | number = 0,
  overviewZoom: number = OVERVIEW_ZOOM,
): string {
  const overview = zoom < overviewZoom;
  return [
    revision,
    overview,
    selectedId ?? '',
    Math.floor(viewportBounds.left / REGION_BUCKET_PX),
    Math.floor(viewportBounds.right / REGION_BUCKET_PX),
    Math.floor(viewportBounds.top / REGION_BUCKET_PX),
    Math.floor(viewportBounds.bottom / REGION_BUCKET_PX),
  ].join('|');
}

export function cardIntersectsBounds(
  card: PositionedItem,
  bounds: WorldBounds,
  width: number,
  height: number,
): boolean {
  return (
    card.position.x + width >= bounds.left &&
    card.position.x <= bounds.right &&
    card.position.y + height >= bounds.top &&
    card.position.y <= bounds.bottom
  );
}

/**
 * Selects the bounded set of cards and incident edges to mount for the current
 * viewport + margin, switching to overview limits when zoom < 0.55.
 */
export function planCanvasRegion<
  T extends PositionedItem,
  E extends PlanEdgeLike,
>(options: RegionPlanOptions<T, E>): RegionPlanResult<T, E> {
  const {
    index,
    viewportBounds,
    zoom,
    cardWidth,
    cardHeight,
    edges,
    selectedId = null,
    revision = 0,
    margin = REGION_MARGIN,
    prefetchMargin = REGION_PREFETCH_MARGIN,
    overviewZoom = OVERVIEW_ZOOM,
    detailLimit = MAP_DETAIL_CARDS,
    overviewLimit = MAP_OVERVIEW_CARDS,
    edgeLimit = MAP_MAX_EDGES,
    queryBounds,
    includePrefetch = true,
    pinnedIds,
    stableOrderById,
  } = options;

  const overview = zoom < overviewZoom;
  const planKey = computeRegionBucketKey(
    viewportBounds,
    zoom,
    selectedId,
    revision,
    overviewZoom,
  );

  const expanded: WorldBounds = queryBounds ?? {
    left: viewportBounds.left - margin,
    right: viewportBounds.right + margin,
    top: viewportBounds.top - margin,
    bottom: viewportBounds.bottom + margin,
  };

  const nearby = index.query(expanded);
  const cx = (viewportBounds.left + viewportBounds.right) / 2;
  const cy = (viewportBounds.top + viewportBounds.bottom) / 2;
  const distSq = (card: T) =>
    (card.position.x + cardWidth / 2 - cx) ** 2 +
    (card.position.y + cardHeight / 2 - cy) ** 2;

  nearby.sort(
    (a, b) =>
      Number(cardIntersectsBounds(b, viewportBounds, cardWidth, cardHeight)) -
        Number(cardIntersectsBounds(a, viewportBounds, cardWidth, cardHeight)) ||
      distSq(a) - distSq(b),
  );

  const limit = overview ? overviewLimit : detailLimit;
  const mountedCards = nearby.slice(0, limit);
  const mountIds = new Set(mountedCards.map((c) => c.id));

  // Ensure the selected card stays mounted if it is in the nearby region.
  if (selectedId && !mountIds.has(selectedId) && limit > 0) {
    const selectedCard = nearby.find((c) => c.id === selectedId);
    if (selectedCard) {
      const removed = mountedCards.pop();
      if (removed) mountIds.delete(removed.id);
      mountedCards.push(selectedCard);
      mountIds.add(selectedCard.id);
    }
  }

  // Ensure pinned cards (e.g. actively dragged card) never unmount mid-gesture.
  if (pinnedIds && pinnedIds.size > 0) {
    for (const pinnedId of pinnedIds) {
      if (mountIds.has(pinnedId)) continue;
      const pinnedCard = index.get(pinnedId);
      if (pinnedCard) {
        if (mountedCards.length >= limit && limit > 0) {
          // Evict the farthest non-pinned, non-selected card.
          for (let idx = mountedCards.length - 1; idx >= 0; idx -= 1) {
            const candidate = mountedCards[idx];
            if (candidate.id !== selectedId && !pinnedIds.has(candidate.id)) {
              mountedCards.splice(idx, 1);
              mountIds.delete(candidate.id);
              break;
            }
          }
        }
        mountedCards.push(pinnedCard);
        mountIds.add(pinnedCard.id);
      }
    }
  }

  // Stabilize DOM rendering order so minor camera distance shifts never reorder existing DOM nodes,
  // while keeping fully-visible in-viewport cards ahead of edge/overscan cards for keyboard Tab order
  // and predictable visible-first targeting.
  if (stableOrderById) {
    const tierOf = (card: T): number => {
      const fullyInside =
        card.position.x >= viewportBounds.left &&
        card.position.x + cardWidth <= viewportBounds.right &&
        card.position.y >= viewportBounds.top &&
        card.position.y + cardHeight <= viewportBounds.bottom;
      if (fullyInside) return 0;
      return cardIntersectsBounds(card, viewportBounds, cardWidth, cardHeight) ? 1 : 2;
    };
    mountedCards.sort(
      (a, b) =>
        tierOf(a) - tierOf(b) ||
        (stableOrderById.get(a.id) ?? 0) - (stableOrderById.get(b.id) ?? 0),
    );
  }

  let prefetchIds: string[] = [];
  if (includePrefetch && !overview) {
    const prefetchBounds: WorldBounds = {
      left: viewportBounds.left - prefetchMargin,
      right: viewportBounds.right + prefetchMargin,
      top: viewportBounds.top - prefetchMargin,
      bottom: viewportBounds.bottom + prefetchMargin,
    };
    prefetchIds = index
      .query(prefetchBounds)
      .filter((c) => !mountIds.has(c.id))
      .sort((a, b) => distSq(a) - distSq(b))
      .slice(0, 12)
      .map((c) => c.id);
  }

  // Prefer edges with both endpoints mounted, then single-endpoint incident edges, capped at edgeLimit.
  const bothMounted: E[] = [];
  const oneMounted: E[] = [];
  for (const edge of edges) {
    const hasFrom = mountIds.has(edge.fromId);
    const hasTo = mountIds.has(edge.toId);
    if (hasFrom && hasTo) {
      bothMounted.push(edge);
    } else if (hasFrom || hasTo) {
      oneMounted.push(edge);
    }
  }

  const mountedEdges =
    bothMounted.length >= edgeLimit
      ? bothMounted.slice(0, edgeLimit)
      : [...bothMounted, ...oneMounted.slice(0, edgeLimit - bothMounted.length)];

  return {
    overview,
    mountIds,
    mountedCards,
    prefetchIds,
    mountedEdges,
    totalNearby: nearby.length,
    limited: nearby.length > mountedCards.length,
    planKey,
  };
}
