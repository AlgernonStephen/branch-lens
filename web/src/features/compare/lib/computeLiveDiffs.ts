export interface DomItem {
  idx: number;
  tag: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  bg: string;
  color: string;
}

export interface DomSnapshot {
  route: string;
  isLoginLike: boolean;
  scrollHeight: number;
  items: DomItem[];
}

export interface LiveDiffSpot {
  id: number;
  kind: 'added' | 'removed' | 'changed' | 'style';
  label: string;
  idxA?: number;
  idxB?: number;
  y: number;
}

export function computeLiveDiffs(snapA: DomSnapshot | null, snapB: DomSnapshot | null): LiveDiffSpot[] {
  if (!snapA || !snapB) return [];
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const keyOf = (item: DomItem) => `${item.tag}::${norm(item.text)}`;

  const mapA = new Map<string, DomItem[]>();
  for (const item of snapA.items) {
    const k = keyOf(item);
    const arr = mapA.get(k) || [];
    arr.push(item);
    mapA.set(k, arr);
  }
  const mapB = new Map<string, DomItem[]>();
  for (const item of snapB.items) {
    const k = keyOf(item);
    const arr = mapB.get(k) || [];
    arr.push(item);
    mapB.set(k, arr);
  }

  const rawSpots: Omit<LiveDiffSpot, 'id'>[] = [];
  const usedB = new Set<number>();

  // 1. Items present in B but not A (added / changed text)
  for (const b of snapB.items) {
    const k = keyOf(b);
    if (!mapA.has(k)) {
      // Check if an item in A sits at nearly the same position (modified text/element)
      const nearA = snapA.items.find(
        (a) =>
          !mapB.has(keyOf(a)) &&
          Math.abs(a.y - b.y) < 36 &&
          Math.abs(a.x - b.x) < 120,
      );
      usedB.add(b.idx);
      rawSpots.push({
        kind: nearA ? 'changed' : 'added',
        label: nearA
          ? `「${nearA.text.slice(0, 12)}」→「${b.text.slice(0, 14)}」`
          : `新增「${b.text.slice(0, 16)}」`,
        idxA: nearA?.idx,
        idxB: b.idx,
        y: b.y,
      });
    } else {
      // Same text — check visual style change (bg or text color)
      const matchA = mapA.get(k)![0];
      if (matchA && (matchA.bg !== b.bg || matchA.color !== b.color)) {
        usedB.add(b.idx);
        rawSpots.push({
          kind: 'style',
          label: `样式调整「${b.text.slice(0, 16)}」`,
          idxA: matchA.idx,
          idxB: b.idx,
          y: b.y,
        });
      }
    }
  }

  // 2. Items present in A but completely removed in B
  for (const a of snapA.items) {
    const k = keyOf(a);
    if (!mapB.has(k)) {
      const alreadyPaired = rawSpots.some((s) => s.idxA === a.idx);
      if (!alreadyPaired) {
        rawSpots.push({
          kind: 'removed',
          label: `移除「${a.text.slice(0, 16)}」`,
          idxA: a.idx,
          y: a.y,
        });
      }
    }
  }

  // Deduplicate spatially close spots (keep most descriptive within 28px vertically)
  rawSpots.sort((x, y) => x.y - y.y);
  const compact: LiveDiffSpot[] = [];
  for (const spot of rawSpots) {
    const duplicate = compact.some((c) => Math.abs(c.y - spot.y) < 22 && c.kind === spot.kind);
    if (duplicate) continue;
    compact.push({ ...spot, id: compact.length + 1 });
    if (compact.length >= 16) break;
  }
  return compact;
}
