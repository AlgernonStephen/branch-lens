import { describe, expect, it } from 'vitest';
import { firstAvailableCardPosition, overlapsCard, placeCards } from './placement';

describe('placement (ported from dsh-synapse conversation-cards)', () => {
  const dims = { width: 268, height: 152, gapY: 28, minY: 90 };

  it('pushes colliding cards downward until zero overlap', () => {
    const placed = placeCards(
      [
        { id: 'c1', naturalPosition: { x: 100, y: 90 } },
        { id: 'c2', naturalPosition: { x: 100, y: 150 } },
        { id: 'c3', naturalPosition: { x: 120, y: 95 } },
      ],
      {},
      dims,
    );

    expect(placed[0].position).toEqual({ x: 100, y: 90 });
    expect(placed[1].position).toEqual({ x: 100, y: 90 + 152 + 28 });
    expect(placed[2].position).toEqual({ x: 120, y: placed[1].position.y + 152 + 28 });

    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        expect(overlapsCard(placed[i].position, placed[j].position, dims.width, dims.height)).toBe(false);
      }
    }
  });

  it('honors locked coordinates (by id or positionKey) without disturbing unlocked siblings', () => {
    const locked = new Map([
      ['c1', { x: 1280, y: 1280 }],
      ['alias-c3', { x: 740, y: 360 }],
    ]);
    const placed = placeCards(
      [
        { id: 'c1', naturalPosition: { x: 100, y: 90 } },
        { id: 'c2', naturalPosition: { x: 420, y: 90 } },
        { id: 'c3', positionKey: 'alias-c3', naturalPosition: { x: 100, y: 90 } },
      ],
      locked,
      dims,
    );

    expect(placed[0].position).toEqual({ x: 1280, y: 1280 });
    expect(placed[0].positionLocked).toBe(true);
    expect(placed[1].position).toEqual({ x: 420, y: 90 });
    expect(placed[1].positionLocked).toBe(false);
    expect(placed[2].position).toEqual({ x: 740, y: 360 });
    expect(placed[2].positionLocked).toBe(true);
  });

  it('computes firstAvailableCardPosition respecting minY', () => {
    const pos = firstAvailableCardPosition(
      { x: 100, y: 20 },
      [{ x: 100, y: 90 }],
      dims,
    );
    expect(pos).toEqual({ x: 100, y: 270 });
  });

  it('BL-P2-17: registers locked cards in occupied spatial index so unlocked cards never overlap them', () => {
    // c2 (later in array) is dragged/locked onto c1's natural position, and c3 (after c2) is also colliding.
    const placed = placeCards(
      [
        { id: 'c1', naturalPosition: { x: 420, y: 90 } },
        { id: 'c2', naturalPosition: { x: 100, y: 90 } },
        { id: 'c3', naturalPosition: { x: 440, y: 110 } },
      ],
      { c2: { x: 420, y: 90 } },
      dims,
    );

    expect(placed[1].position).toEqual({ x: 420, y: 90 });
    expect(placed[1].positionLocked).toBe(true);
    // Both unlocked cards (before AND after c2) must be pushed down with zero overlap against locked c2
    expect(placed[0].position.y).toBe(90 + 152 + 28);
    expect(placed[2].position.y).toBe(placed[0].position.y + 152 + 28);
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        expect(overlapsCard(placed[i].position, placed[j].position, dims.width, dims.height)).toBe(
          false,
        );
      }
    }
  });
});
