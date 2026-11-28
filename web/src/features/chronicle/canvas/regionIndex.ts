/**
 * Adapted from liangmianya/dsh-synapse v0.5.11 (commit 1c740dd, browser-cache.js)
 * under the MIT License. See THIRD_PARTY_NOTICES.md at the repository root.
 */

export interface Point {
  x: number;
  y: number;
}

export interface WorldBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface PositionedItem {
  id: string;
  position: Point;
}

const MAX_CELL_COUNT = 65536;

/**
 * World-space uniform grid index that keeps camera and collision queries
 * proportional to nearby regions rather than total graph cardinality.
 */
export class RegionIndex<T extends PositionedItem = PositionedItem> {
  readonly cellSize: number;
  readonly width: number;
  readonly height: number;
  private readonly cells = new Map<string, Set<string>>();
  private readonly keysById = new Map<string, string[]>();
  private readonly items = new Map<string, T>();

  constructor(cellSize = 1024, width = 268, height = 152) {
    this.cellSize = cellSize;
    this.width = width;
    this.height = height;
  }

  get size(): number {
    return this.items.size;
  }

  get(id: string): T | undefined {
    return this.items.get(id);
  }

  cellKeys(bounds: WorldBounds): string[] {
    const keys: string[] = [];
    const left = Math.floor(bounds.left / this.cellSize);
    const right = Math.floor(bounds.right / this.cellSize);
    const top = Math.floor(bounds.top / this.cellSize);
    const bottom = Math.floor(bounds.bottom / this.cellSize);
    if (
      ![left, right, top, bottom].every(Number.isSafeInteger) ||
      right < left ||
      bottom < top ||
      (right - left + 1) * (bottom - top + 1) > MAX_CELL_COUNT
    ) {
      return keys;
    }
    for (let x = left; x <= right; x += 1) {
      for (let y = top; y <= bottom; y += 1) {
        keys.push(`${x},${y}`);
      }
    }
    return keys;
  }

  set(item: T): void {
    this.delete(item.id);
    const { x, y } = item.position;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const keys = this.cellKeys({
      left: x,
      right: x + this.width,
      top: y,
      bottom: y + this.height,
    });
    for (const key of keys) {
      let cell = this.cells.get(key);
      if (!cell) {
        cell = new Set<string>();
        this.cells.set(key, cell);
      }
      cell.add(item.id);
    }
    this.keysById.set(item.id, keys);
    this.items.set(item.id, item);
  }

  delete(id: string): void {
    const keys = this.keysById.get(id);
    if (keys) {
      for (const key of keys) {
        const cell = this.cells.get(key);
        if (!cell) continue;
        cell.delete(id);
        if (cell.size === 0) this.cells.delete(key);
      }
    }
    this.keysById.delete(id);
    this.items.delete(id);
  }

  clear(): void {
    this.cells.clear();
    this.keysById.clear();
    this.items.clear();
  }

  query(bounds: WorldBounds): T[] {
    const seen = new Set<string>();
    const found: T[] = [];
    for (const key of this.cellKeys(bounds)) {
      const cell = this.cells.get(key);
      if (!cell) continue;
      for (const id of cell) {
        if (seen.has(id)) continue;
        seen.add(id);
        const item = this.items.get(id);
        if (!item) continue;
        const { x, y } = item.position;
        if (
          x + this.width < bounds.left ||
          x > bounds.right ||
          y + this.height < bounds.top ||
          y > bounds.bottom
        ) {
          continue;
        }
        found.push(item);
      }
    }
    return found;
  }
}
