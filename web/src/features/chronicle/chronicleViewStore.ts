import { create } from 'zustand';
import type { ChronicleGranularity, ProjectChronicle } from '../../types';
import type { CameraState } from './canvas/camera';
import type { Point } from './canvas/regionIndex';
import {
  DEFAULT_CHRONICLE_FILTERS,
  type ChronicleFilters,
  type ChronicleViewMode,
} from './chronicleMeta';

const POSITIONS_KEY_PREFIX = 'branch-lens:chronicle-positions:v1:';
const QUICK_PHRASES_KEY = 'branch-lens:chronicle-quick-phrases:v1';
export const SHOW_PHASE_SUMMARY_KEY = 'branch-lens:chronicle-show-phase-summary:v1';
const MAX_CHRONICLE_CACHE_ENTRIES = 18;

const chronicleDataCache = new Map<string, ProjectChronicle>();

function chronicleDataCacheKey(repoPath: string, granularity: ChronicleGranularity): string {
  return `${repoPath}::${granularity}`;
}

export function getCachedChronicle(
  repoPath: string | undefined,
  granularity: ChronicleGranularity,
): ProjectChronicle | null {
  if (!repoPath) return null;
  const key = chronicleDataCacheKey(repoPath, granularity);
  const hit = chronicleDataCache.get(key) ?? null;
  if (hit) {
    // Refresh LRU order
    chronicleDataCache.delete(key);
    chronicleDataCache.set(key, hit);
  }
  return hit;
}

export function setCachedChronicle(
  repoPath: string,
  granularity: ChronicleGranularity,
  data: ProjectChronicle,
): void {
  if (!repoPath) return;
  const key = chronicleDataCacheKey(repoPath, granularity);
  if (chronicleDataCache.has(key)) {
    chronicleDataCache.delete(key);
  }
  chronicleDataCache.set(key, data);
  while (chronicleDataCache.size > MAX_CHRONICLE_CACHE_ENTRIES) {
    const oldestKey = chronicleDataCache.keys().next().value;
    if (oldestKey === undefined) break;
    chronicleDataCache.delete(oldestKey);
  }
}

export function invalidateChronicleCache(
  repoPath?: string,
  granularity?: ChronicleGranularity,
): void {
  if (!repoPath) {
    chronicleDataCache.clear();
    return;
  }
  if (granularity) {
    chronicleDataCache.delete(chronicleDataCacheKey(repoPath, granularity));
    return;
  }
  const prefix = `${repoPath}::`;
  for (const key of Array.from(chronicleDataCache.keys())) {
    if (key.startsWith(prefix)) {
      chronicleDataCache.delete(key);
    }
  }
}

export function chronicleCanvasKey(
  repoKey: string,
  granularity: ChronicleGranularity,
): string {
  return `${repoKey}::${granularity}`;
}
export const DEFAULT_QUICK_PHRASES = Object.freeze([
  '展开说明',
  '举例',
  '对比解释',
  '补测试',
]);
const MAX_QUICK_PHRASES = 12;
const MAX_QUICK_PHRASE_LEN = 16;

export interface RepoChronicleViewState {
  viewMode: ChronicleViewMode;
  userPickedView: boolean;
  filters: ChronicleFilters;
  selectedNodeId: string | null;
  focusedNodeId: string | null;
  trunkCollapseEnabled: boolean;
  expandedTrunkSegmentIds: string[];
  collapsedBranchIds: string[];
  camera: CameraState | null;
  cameraInitialized: boolean;
  arrangeSeq: number;
}

export function createDefaultRepoViewState(
  defaultViewMode: ChronicleViewMode = 'swimlane',
): RepoChronicleViewState {
  return {
    viewMode: defaultViewMode,
    userPickedView: false,
    filters: { ...DEFAULT_CHRONICLE_FILTERS },
    selectedNodeId: null,
    focusedNodeId: null,
    trunkCollapseEnabled: true,
    expandedTrunkSegmentIds: [],
    collapsedBranchIds: [],
    camera: null,
    cameraInitialized: false,
    arrangeSeq: 0,
  };
}

export function chroniclePositionsStorageKey(repoHash: string): string {
  return `${POSITIONS_KEY_PREFIX}${repoHash}`;
}

export function loadLockedPositions(repoHash: string): Record<string, Point> {
  if (!repoHash) return {};
  try {
    const raw = window.localStorage.getItem(chroniclePositionsStorageKey(repoHash));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, Point> = {};
    for (const [id, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        val &&
        typeof val === 'object' &&
        !Array.isArray(val) &&
        typeof (val as Point).x === 'number' &&
        typeof (val as Point).y === 'number' &&
        Number.isFinite((val as Point).x) &&
        Number.isFinite((val as Point).y)
      ) {
        out[id] = { x: Math.round((val as Point).x), y: Math.round((val as Point).y) };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function persistLockedPositions(repoHash: string, map: Record<string, Point>): void {
  if (!repoHash) return;
  try {
    if (Object.keys(map).length === 0) {
      window.localStorage.removeItem(chroniclePositionsStorageKey(repoHash));
    } else {
      window.localStorage.setItem(chroniclePositionsStorageKey(repoHash), JSON.stringify(map));
    }
  } catch {
    // Ignore storage quota or private mode errors.
  }
}

export function normalizeQuickPhrases(input: unknown): string[] {
  if (!Array.isArray(input)) return [...DEFAULT_QUICK_PHRASES];
  const out: string[] = [];
  for (const item of input) {
    const clean = typeof item === 'string' ? item.trim().slice(0, MAX_QUICK_PHRASE_LEN) : '';
    if (clean && !out.includes(clean)) out.push(clean);
    if (out.length >= MAX_QUICK_PHRASES) break;
  }
  return out;
}

export function loadQuickPhrases(): string[] {
  try {
    const raw = window.localStorage.getItem(QUICK_PHRASES_KEY);
    if (raw === null) return [...DEFAULT_QUICK_PHRASES];
    return normalizeQuickPhrases(JSON.parse(raw));
  } catch {
    return [...DEFAULT_QUICK_PHRASES];
  }
}

export function persistQuickPhrases(phrases: string[]): void {
  try {
    window.localStorage.setItem(QUICK_PHRASES_KEY, JSON.stringify(phrases));
  } catch {
    // Ignore storage errors.
  }
}

export function loadShowPhaseSummary(): boolean {
  try {
    const raw = window.localStorage.getItem(SHOW_PHASE_SUMMARY_KEY);
    if (raw === 'false' || raw === '0') return false;
    return true;
  } catch {
    return true;
  }
}

export function persistShowPhaseSummary(show: boolean): void {
  try {
    window.localStorage.setItem(SHOW_PHASE_SUMMARY_KEY, show ? 'true' : 'false');
  } catch {
    // Ignore storage errors.
  }
}

interface ChronicleViewStoreState {
  byRepo: Record<string, RepoChronicleViewState>;
  lockedPositionsByRepo: Record<string, Record<string, Point>>;
  quickPhrases: string[];
  showPhaseSummary: boolean;

  ensureRepo: (repoHash: string, defaultViewMode: ChronicleViewMode) => void;
  setViewMode: (repoHash: string, mode: ChronicleViewMode, userInitiated?: boolean) => void;
  setFilters: (
    repoHash: string,
    updater: ChronicleFilters | ((prev: ChronicleFilters) => ChronicleFilters),
  ) => void;
  setSelectedNodeId: (repoHash: string, id: string | null) => void;
  setFocusedNodeId: (repoHash: string, id: string | null) => void;
  setTrunkCollapseEnabled: (repoHash: string, enabled: boolean) => void;
  toggleExpandTrunkSegment: (repoHash: string, segmentId: string) => void;
  toggleCollapseBranch: (repoHash: string, nodeId: string) => void;
  setCamera: (repoHash: string, camera: CameraState, initialized?: boolean) => void;
  setLockedPosition: (repoHash: string, nodeId: string, pos: Point) => void;
  autoArrange: (repoHash: string) => void;
  addQuickPhrase: (phrase: string) => boolean;
  removeQuickPhrase: (index: number) => void;
  resetQuickPhrases: () => void;
  setShowPhaseSummary: (show: boolean) => void;
  toggleShowPhaseSummary: () => void;
  resetAll: () => void;
}

function updateRepoSlice(
  state: ChronicleViewStoreState,
  repoHash: string,
  fn: (prev: RepoChronicleViewState) => RepoChronicleViewState,
): Partial<ChronicleViewStoreState> {
  const prev = state.byRepo[repoHash] ?? createDefaultRepoViewState();
  const next = fn(prev);
  return {
    byRepo: {
      ...state.byRepo,
      [repoHash]: next,
    },
  };
}

export const useChronicleViewStore = create<ChronicleViewStoreState>((set) => ({
  byRepo: {},
  lockedPositionsByRepo: {},
  quickPhrases: loadQuickPhrases(),
  showPhaseSummary: loadShowPhaseSummary(),

  ensureRepo: (repoHash, defaultViewMode) =>
    set((state) => {
      const updates: Partial<ChronicleViewStoreState> = {};
      if (!state.byRepo[repoHash]) {
        updates.byRepo = {
          ...state.byRepo,
          [repoHash]: createDefaultRepoViewState(defaultViewMode),
        };
      }
      if (!state.lockedPositionsByRepo[repoHash]) {
        updates.lockedPositionsByRepo = {
          ...state.lockedPositionsByRepo,
          [repoHash]: loadLockedPositions(repoHash),
        };
      }
      return updates;
    }),

  setViewMode: (repoHash, mode, userInitiated = true) =>
    set((state) =>
      updateRepoSlice(state, repoHash, (prev) => ({
        ...prev,
        viewMode: mode,
        userPickedView: userInitiated ? true : prev.userPickedView,
      })),
    ),

  setFilters: (repoHash, updater) =>
    set((state) =>
      updateRepoSlice(state, repoHash, (prev) => ({
        ...prev,
        filters: typeof updater === 'function' ? updater(prev.filters) : updater,
      })),
    ),

  setSelectedNodeId: (repoHash, id) =>
    set((state) =>
      updateRepoSlice(state, repoHash, (prev) => ({
        ...prev,
        selectedNodeId: id,
      })),
    ),

  setFocusedNodeId: (repoHash, id) =>
    set((state) =>
      updateRepoSlice(state, repoHash, (prev) => ({
        ...prev,
        focusedNodeId: id,
      })),
    ),

  setTrunkCollapseEnabled: (repoHash, enabled) =>
    set((state) =>
      updateRepoSlice(state, repoHash, (prev) => ({
        ...prev,
        trunkCollapseEnabled: enabled,
        expandedTrunkSegmentIds: enabled ? prev.expandedTrunkSegmentIds : [],
      })),
    ),

  toggleExpandTrunkSegment: (repoHash, segmentId) =>
    set((state) =>
      updateRepoSlice(state, repoHash, (prev) => {
        const has = prev.expandedTrunkSegmentIds.includes(segmentId);
        return {
          ...prev,
          expandedTrunkSegmentIds: has
            ? prev.expandedTrunkSegmentIds.filter((s) => s !== segmentId)
            : [...prev.expandedTrunkSegmentIds, segmentId],
        };
      }),
    ),

  toggleCollapseBranch: (repoHash, nodeId) =>
    set((state) =>
      updateRepoSlice(state, repoHash, (prev) => {
        const has = prev.collapsedBranchIds.includes(nodeId);
        return {
          ...prev,
          collapsedBranchIds: has
            ? prev.collapsedBranchIds.filter((id) => id !== nodeId)
            : [...prev.collapsedBranchIds, nodeId],
        };
      }),
    ),

  setCamera: (repoHash, camera, initialized = true) =>
    set((state) => {
      const prev = state.byRepo[repoHash];
      if (
        prev &&
        prev.camera &&
        prev.cameraInitialized === initialized &&
        Math.abs(prev.camera.x - camera.x) < 1e-6 &&
        Math.abs(prev.camera.y - camera.y) < 1e-6 &&
        Math.abs(prev.camera.zoom - camera.zoom) < 1e-6
      ) {
        return state;
      }
      return updateRepoSlice(state, repoHash, (slice) => ({
        ...slice,
        camera: { x: camera.x, y: camera.y, zoom: camera.zoom },
        cameraInitialized: initialized,
      }));
    }),

  setLockedPosition: (repoHash, nodeId, pos) =>
    set((state) => {
      const current = state.lockedPositionsByRepo[repoHash] ?? loadLockedPositions(repoHash);
      const next = {
        ...current,
        [nodeId]: { x: Math.round(pos.x), y: Math.round(pos.y) },
      };
      persistLockedPositions(repoHash, next);
      return {
        lockedPositionsByRepo: {
          ...state.lockedPositionsByRepo,
          [repoHash]: next,
        },
      };
    }),

  autoArrange: (repoHash) =>
    set((state) => {
      persistLockedPositions(repoHash, {});
      return {
        ...updateRepoSlice(state, repoHash, (prev) => ({
          ...prev,
          camera: null,
          cameraInitialized: false,
          arrangeSeq: prev.arrangeSeq + 1,
        })),
        lockedPositionsByRepo: {
          ...state.lockedPositionsByRepo,
          [repoHash]: {},
        },
      };
    }),

  addQuickPhrase: (phrase) => {
    const clean = phrase.trim().slice(0, MAX_QUICK_PHRASE_LEN);
    if (!clean) return false;
    let added = false;
    set((state) => {
      if (state.quickPhrases.includes(clean) || state.quickPhrases.length >= MAX_QUICK_PHRASES) {
        return state;
      }
      const next = [...state.quickPhrases, clean];
      persistQuickPhrases(next);
      added = true;
      return { quickPhrases: next };
    });
    return added;
  },

  removeQuickPhrase: (index) =>
    set((state) => {
      if (index < 0 || index >= state.quickPhrases.length) return state;
      const next = state.quickPhrases.filter((_, i) => i !== index);
      persistQuickPhrases(next);
      return { quickPhrases: next };
    }),

  resetQuickPhrases: () =>
    set(() => {
      const next = [...DEFAULT_QUICK_PHRASES];
      persistQuickPhrases(next);
      return { quickPhrases: next };
    }),

  setShowPhaseSummary: (show) =>
    set(() => {
      persistShowPhaseSummary(show);
      return { showPhaseSummary: show };
    }),

  toggleShowPhaseSummary: () =>
    set((state) => {
      const next = !state.showPhaseSummary;
      persistShowPhaseSummary(next);
      return { showPhaseSummary: next };
    }),

  resetAll: () => {
    chronicleDataCache.clear();
    set({
      byRepo: {},
      lockedPositionsByRepo: {},
      quickPhrases: loadQuickPhrases(),
      showPhaseSummary: loadShowPhaseSummary(),
    });
  },
}));
