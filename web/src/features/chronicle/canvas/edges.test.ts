import { describe, expect, it } from 'vitest';
import { connectorPath, forwardConnectorPath } from './edges';

describe('edges connectorPath (unified dsh-synapse + reverse S-curve)', () => {
  const W = 268;
  const H = 152;

  it('clamps forward horizontal bend to [36, 110]', () => {
    // Short gap: dx = 40 -> 40*0.2 = 8 -> clamped to 36
    const shortPath = forwardConnectorPath({ x: 0, y: 100 }, { x: W + 40, y: 100 }, W, H);
    expect(shortPath).toBe(`M ${W} 176 C ${W + 36} 176, ${W + 4} 176, ${W + 40} 176`);

    // Mid gap: dx = 300 -> 300*0.2 = 60
    const midPath = connectorPath({ x: 0, y: 100 }, { x: W + 300, y: 280 }, W, H);
    expect(midPath).toBe(`M ${W} 176 C ${W + 60} 176, ${W + 240} 356, ${W + 300} 356`);

    // Huge gap: dx = 2000 -> 2000*0.2 = 400 -> clamped to 110
    const longPath = connectorPath({ x: 0, y: 100 }, { x: W + 2000, y: 100 }, W, H);
    expect(longPath).toBe(`M ${W} 176 C ${W + 110} 176, ${W + 1890} 176, ${W + 2000} 176`);
  });

  it('routes same-column or reverse-X edges via vertical S-curve', () => {
    // Downward same column
    const down = connectorPath({ x: 100, y: 100 }, { x: 100, y: 300 }, W, H);
    expect(down).toBe('M 234 252 C 234 276, 234 276, 234 300');

    // Upward reverse X
    const up = connectorPath({ x: 400, y: 300 }, { x: 100, y: 100 }, W, H);
    expect(up).toBe('M 534 300 C 534 276, 234 276, 234 252');
  });
});
