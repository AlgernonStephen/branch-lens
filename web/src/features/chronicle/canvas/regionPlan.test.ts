import { describe, expect, it, vi } from 'vitest';
import { RegionIndex } from './regionIndex';
import {
  MAP_DETAIL_CARDS,
  MAP_MAX_EDGES,
  MAP_OVERVIEW_CARDS,
  OVERVIEW_ZOOM,
  computeRegionBucketKey,
  planCanvasRegion,
} from './regionPlan';

describe('regionPlan (ported from dsh-synapse planCanvasRegion)', () => {
  it('bounds mounted cards to <= 80 in detail mode (zoom >= 0.55) and <= 320 in overview mode (zoom < 0.55)', () => {
    const index = new RegionIndex(1024, 268, 152);
    const edges: Array<{ id: string; fromId: string; toId: string }> = [];

    for (let i = 0; i < 400; i += 1) {
      const col = i % 20;
      const row = Math.floor(i / 20);
      index.set({ id: `n-${i}`, position: { x: col * 300, y: row * 180 } });
      if (i > 0) {
        edges.push({ id: `e-${i}`, fromId: `n-${i - 1}`, toId: `n-${i}` });
      }
      if (i > 1) {
        edges.push({ id: `e2-${i}`, fromId: `n-${i - 2}`, toId: `n-${i}` });
      }
    }

    const hugeViewport = { left: -100, right: 8000, top: -100, bottom: 5000 };

    const detailPlan = planCanvasRegion({
      index,
      viewportBounds: hugeViewport,
      zoom: 1,
      cardWidth: 268,
      cardHeight: 152,
      edges,
      revision: 1,
    });
    expect(detailPlan.overview).toBe(false);
    expect(detailPlan.mountedCards.length).toBeLessThanOrEqual(MAP_DETAIL_CARDS);
    expect(detailPlan.mountedCards.length).toBe(80);
    expect(detailPlan.limited).toBe(true);
    expect(detailPlan.mountedEdges.length).toBeLessThanOrEqual(MAP_MAX_EDGES);

    const overviewPlan = planCanvasRegion({
      index,
      viewportBounds: hugeViewport,
      zoom: 0.4,
      cardWidth: 268,
      cardHeight: 152,
      edges,
      revision: 1,
    });
    expect(overviewPlan.overview).toBe(true);
    expect(overviewPlan.mountedCards.length).toBeLessThanOrEqual(MAP_OVERVIEW_CARDS);
    expect(overviewPlan.mountedCards.length).toBe(320);
    expect(overviewPlan.mountedEdges.length).toBeLessThanOrEqual(MAP_MAX_EDGES);
  });

  it('mounts only cards inside viewport + 360px margin and prioritizes in-viewport cards over margin cards', () => {
    const index = new RegionIndex(1024, 268, 152);
    index.set({ id: 'inside', position: { x: 200, y: 200 } });
    index.set({ id: 'margin', position: { x: 1150, y: 200 } });
    index.set({ id: 'outside', position: { x: 2500, y: 200 } });

    const plan = planCanvasRegion({
      index,
      viewportBounds: { left: 0, right: 1000, top: 0, bottom: 700 },
      zoom: 1,
      cardWidth: 268,
      cardHeight: 152,
      edges: [
        { id: 'e-in', fromId: 'inside', toId: 'margin' },
        { id: 'e-out', fromId: 'outside', toId: 'outside-2' },
      ],
    });

    expect(plan.mountedCards.map((c) => c.id)).toEqual(['inside', 'margin']);
    expect(plan.mountIds.has('outside')).toBe(false);
    expect(plan.mountedEdges.map((e) => e.id)).toEqual(['e-in']);
  });

  it('REQ-014: computeRegionBucketKey quantizes to 128px buckets, flips at 0.550/0.549, and supports includePrefetch=false + pinnedIds + stableOrderById', () => {
    const k1 = computeRegionBucketKey({ left: 10, right: 1010, top: 0, bottom: 630 }, 0.55, null, 'rev-1');
    const kSame = computeRegionBucketKey({ left: 120, right: 1020, top: 20, bottom: 639 }, 0.9, null, 'rev-1');
    const kBucket = computeRegionBucketKey({ left: 130, right: 1130, top: 0, bottom: 630 }, 0.55, null, 'rev-1');
    const kOverview = computeRegionBucketKey(
      { left: 10, right: 1010, top: 0, bottom: 630 },
      OVERVIEW_ZOOM - 0.001,
      null,
      'rev-1',
    );
    const kRev = computeRegionBucketKey({ left: 10, right: 1010, top: 0, bottom: 630 }, 0.55, null, 'rev-2');

    expect(k1).toBe(kSame);
    expect(kBucket).not.toBe(k1);
    expect(kOverview).not.toBe(k1);
    expect(kRev).not.toBe(k1);

    const index = new RegionIndex(1024, 268, 152);
    index.set({ id: 'c-0', position: { x: 200, y: 100 } });
    index.set({ id: 'c-1', position: { x: 520, y: 100 } });
    index.set({ id: 'c-pinned', position: { x: 5000, y: 100 } });
    const querySpy = vi.spyOn(index, 'query');

    const stableOrder = new Map<string, number>([
      ['c-0', 0],
      ['c-1', 1],
      ['c-pinned', 2],
    ]);
    const plan = planCanvasRegion({
      index,
      viewportBounds: { left: 400, right: 1000, top: 0, bottom: 640 },
      zoom: 1,
      cardWidth: 268,
      cardHeight: 152,
      edges: [],
      includePrefetch: false,
      pinnedIds: new Set(['c-pinned']),
      stableOrderById: stableOrder,
    });

    // Only 1 spatial query (no 720px secondary prefetch query)
    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(plan.prefetchIds).toEqual([]);
    // Fully visible card (c-1) comes first, then edge-intersecting (c-0), then pinned off-screen (c-pinned)
    expect(plan.mountedCards.map((c) => c.id)).toEqual(['c-1', 'c-0', 'c-pinned']);
  });
});
