import { describe, expect, it } from 'vitest';
import { RegionIndex } from './regionIndex';
import {
  MAP_DETAIL_CARDS,
  MAP_MAX_EDGES,
  MAP_OVERVIEW_CARDS,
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
});
