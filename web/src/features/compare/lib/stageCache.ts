import type {
  ChangedFileStat,
  DiffExplanationResult,
  ResponsiveMatrixResult,
} from '../../../types';

export const STAGE_CACHE_MAX_ENTRIES = 6;
const MAX_PATCHES_PER_PAIR = 32;

export interface CachedDiffPatch {
  patch: string;
  truncated: boolean;
}

export interface CodeDiffStageCacheEntry {
  filesLoaded: boolean;
  files: ChangedFileStat[];
  selectedFile: string | null;
  patchCache: Map<string, CachedDiffPatch>;
  explanation: DiffExplanationResult | null;
  aiFingerprint: string;
}

export type MatrixLayerId = 'annotated' | 'diff' | 'target' | 'base';

export interface MatrixStageCacheEntry {
  result: ResponsiveMatrixResult;
  selectedRoutes: string[];
  selectedViewportIds: string[];
  layer: MatrixLayerId;
}

/**
 * 轻量有界 LRU 缓存（默认上限 6 组），用于子舞台卸载重建时免重复拉取。
 */
export class BoundedLruCache<T> {
  private readonly map = new Map<string, T>();
  readonly maxEntries: number;

  constructor(maxEntries = STAGE_CACHE_MAX_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  get size(): number {
    return this.map.size;
  }

  get(key: string): T | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: string, value: T): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    }
    this.map.set(key, value);
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      this.map.delete(oldestKey);
    }
  }

  delete(key: string): boolean {
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

export function buildStageCacheKey(
  repoHash: string | null | undefined,
  baseRef: string | null | undefined,
  targetRef: string | null | undefined,
  baseSha?: string | null,
  targetSha?: string | null,
): string | null {
  if (!repoHash || !baseRef || !targetRef) return null;
  return JSON.stringify([repoHash, baseRef, targetRef, baseSha ?? '', targetSha ?? '']);
}

export function setBoundedPatch(
  patchCache: Map<string, CachedDiffPatch>,
  filePath: string,
  entry: CachedDiffPatch,
): void {
  if (patchCache.has(filePath)) {
    patchCache.delete(filePath);
  }
  patchCache.set(filePath, entry);
  while (patchCache.size > MAX_PATCHES_PER_PAIR) {
    const oldest = patchCache.keys().next().value;
    if (oldest === undefined) break;
    patchCache.delete(oldest);
  }
}

export const codeDiffStageCache = new BoundedLruCache<CodeDiffStageCacheEntry>(
  STAGE_CACHE_MAX_ENTRIES,
);

export const matrixStageCache = new BoundedLruCache<MatrixStageCacheEntry>(
  STAGE_CACHE_MAX_ENTRIES,
);

export function clearStageCaches(): void {
  codeDiffStageCache.clear();
  matrixStageCache.clear();
}
