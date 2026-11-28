import { describe, expect, it } from 'vitest';
import { RegionIndex } from './regionIndex';

describe('RegionIndex (ported from dsh-synapse browser-cache.js)', () => {
  it('indexes items across 1024px cells, deduplicates multi-cell items, and handles negative coordinates', () => {
    const index = new RegionIndex(1024, 268, 152);
    // Spans cell (0,0) and (1,0)
    index.set({ id: 'straddle', position: { x: 950, y: 100 } });
    // Negative coordinates
    index.set({ id: 'neg', position: { x: -400, y: -200 } });
    // Far away
    index.set({ id: 'far', position: { x: 5000, y: 3000 } });

    expect(index.size).toBe(3);

    const hits = index.query({ left: 800, right: 1400, top: 0, bottom: 400 });
    expect(hits.map((h) => h.id)).toEqual(['straddle']);

    const negHits = index.query({ left: -500, right: -100, top: -300, bottom: 0 });
    expect(negHits.map((h) => h.id)).toEqual(['neg']);
  });

  it('updates coordinates on overwrite, cleans up empty cells on delete, and ignores non-finite positions', () => {
    const index = new RegionIndex(1024, 268, 152);
    index.set({ id: 'a', position: { x: 100, y: 100 } });
    index.set({ id: 'a', position: { x: 2500, y: 2500 } });

    expect(index.query({ left: 0, right: 500, top: 0, bottom: 500 })).toEqual([]);
    expect(index.query({ left: 2400, right: 2900, top: 2400, bottom: 2800 }).map((i) => i.id)).toEqual(['a']);

    index.delete('a');
    expect(index.size).toBe(0);
    expect(index.query({ left: 2400, right: 2900, top: 2400, bottom: 2800 })).toEqual([]);

    index.set({ id: 'bad', position: { x: Number.NaN, y: 100 } });
    expect(index.size).toBe(0);
  });

  it('guards against huge or non-finite query bounds without throwing', () => {
    const index = new RegionIndex(1024, 268, 152);
    index.set({ id: 'a', position: { x: 0, y: 0 } });
    expect(index.cellKeys({ left: -1e12, right: 1e12, top: -1e12, bottom: 1e12 })).toEqual([]);
    expect(index.cellKeys({ left: Number.NaN, right: 100, top: 0, bottom: 100 })).toEqual([]);
  });
});
