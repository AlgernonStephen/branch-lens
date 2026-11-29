import type { SpotlightElementSnapshot } from '../../../types';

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
  fontSize?: string;
  fontWeight?: string;
  fontFamily?: string;
  borderRadius?: string;
  borderColor?: string;
  padding?: string;
  selector?: string;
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
  itemA?: DomItem;
  itemB?: DomItem;
  y: number;
}

const STYLE_KEYS = [
  'bg',
  'color',
  'fontSize',
  'fontWeight',
  'fontFamily',
  'borderRadius',
  'borderColor',
] as const;

function normStyle(value?: string): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function hasVisualStyleChange(a: DomItem, b: DomItem): boolean {
  for (const key of STYLE_KEYS) {
    if (normStyle(a[key]) !== normStyle(b[key])) {
      return true;
    }
  }
  return false;
}

/**
 * 严格按后端 z.strictObject 白名单提取 15 个允许字段，绝不透传 idx 等额外字段。
 */
export function toSpotlightElementSnapshot(
  item?: DomItem | null,
): SpotlightElementSnapshot | null {
  if (!item) return null;
  const snap: SpotlightElementSnapshot = {
    tag: String(item.tag ?? ''),
    text: String(item.text ?? ''),
  };
  if (typeof item.x === 'number' && Number.isFinite(item.x)) snap.x = item.x;
  if (typeof item.y === 'number' && Number.isFinite(item.y)) snap.y = item.y;
  if (typeof item.w === 'number' && Number.isFinite(item.w)) snap.w = item.w;
  if (typeof item.h === 'number' && Number.isFinite(item.h)) snap.h = item.h;
  if (typeof item.bg === 'string') snap.bg = item.bg;
  if (typeof item.color === 'string') snap.color = item.color;
  if (typeof item.fontSize === 'string') snap.fontSize = item.fontSize;
  if (typeof item.fontWeight === 'string') snap.fontWeight = item.fontWeight;
  if (typeof item.fontFamily === 'string') snap.fontFamily = item.fontFamily;
  if (typeof item.borderRadius === 'string') snap.borderRadius = item.borderRadius;
  if (typeof item.borderColor === 'string') snap.borderColor = item.borderColor;
  if (typeof item.padding === 'string') snap.padding = item.padding;
  if (typeof item.selector === 'string') snap.selector = item.selector;
  return snap;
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
      rawSpots.push({
        kind: nearA ? 'changed' : 'added',
        label: nearA
          ? `「${nearA.text.slice(0, 12)}」→「${b.text.slice(0, 14)}」`
          : `新增「${b.text.slice(0, 16)}」`,
        idxA: nearA?.idx,
        idxB: b.idx,
        ...(nearA ? { itemA: nearA } : {}),
        itemB: b,
        y: b.y,
      });
    } else {
      // Same text — check visual style change (bg / color / typography / radius / border)
      const matchA = mapA.get(k)![0];
      if (matchA && hasVisualStyleChange(matchA, b)) {
        rawSpots.push({
          kind: 'style',
          label: `样式调整「${b.text.slice(0, 16)}」`,
          idxA: matchA.idx,
          idxB: b.idx,
          itemA: matchA,
          itemB: b,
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
          itemA: a,
          y: a.y,
        });
      }
    }
  }

  // Deduplicate spatially close spots (keep most descriptive within 22px vertically)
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
