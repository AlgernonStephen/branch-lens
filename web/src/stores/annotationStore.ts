import { create } from 'zustand';
import { api } from '../api';
import type {
  AnnotatedRegion,
  AnnotationCategory,
  AnnotationResult,
  BoundingBox,
} from '../types';
import { useCompareStore } from './compareStore';
import { useRepoStore } from './repoStore';
import { registerStoreBridge, storeBridge } from './shared';
import { useUiStore } from './uiStore';

export const MANUAL_REGIONS_STORAGE_KEY = 'branch-lens:manual-regions:v1';
export const MAX_PERSISTED_MANUAL_REGION_KEYS = 50;

const VALID_CATEGORIES = new Set<AnnotationCategory>([
  '新增',
  '样式调整',
  '文案变更',
  '布局移动',
  '删除',
  '综合改动',
]);

// 单调递增序号：用于拦截跨仓或快速切分支/路由时的过期批注请求（BL-QA-03）
let annotationReqSeq = 0;
let annotationFlowSeq = 0;

export interface ManualAnnotatedRegion extends AnnotatedRegion {
  source?: 'auto' | 'manual';
}

export function isManualRegion(region: AnnotatedRegion): boolean {
  return (
    (region as ManualAnnotatedRegion).source === 'manual' ||
    (Array.isArray(region.domHints) && region.domHints.includes('manual-box'))
  );
}

function isValidBox(value: unknown): value is BoundingBox {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const b = value as Record<string, unknown>;
  return (
    typeof b.x === 'number' &&
    Number.isFinite(b.x) &&
    typeof b.y === 'number' &&
    Number.isFinite(b.y) &&
    typeof b.width === 'number' &&
    Number.isFinite(b.width) &&
    b.width >= 0 &&
    typeof b.height === 'number' &&
    Number.isFinite(b.height) &&
    b.height >= 0
  );
}

function sanitizeManualRegion(raw: unknown): ManualAnnotatedRegion | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'number' || !Number.isFinite(r.id) || r.id <= 0) return null;
  if (!isValidBox(r.box) || !isValidBox(r.normBox)) return null;
  if (typeof r.title !== 'string' || typeof r.description !== 'string') return null;
  const category =
    typeof r.category === 'string' && VALID_CATEGORIES.has(r.category as AnnotationCategory)
      ? (r.category as AnnotationCategory)
      : '样式调整';
  const relatedFiles = Array.isArray(r.relatedFiles)
    ? r.relatedFiles.filter((f): f is string => typeof f === 'string')
    : [];
  const rawDomHints = Array.isArray(r.domHints)
    ? r.domHints.filter((h): h is string => typeof h === 'string')
    : [];
  const domHints = rawDomHints.includes('manual-box')
    ? rawDomHints
    : [...rawDomHints, 'manual-box'];

  return {
    id: Math.floor(r.id),
    box: { x: r.box.x, y: r.box.y, width: r.box.width, height: r.box.height },
    normBox: {
      x: r.normBox.x,
      y: r.normBox.y,
      width: r.normBox.width,
      height: r.normBox.height,
    },
    diffPixels:
      typeof r.diffPixels === 'number' && Number.isFinite(r.diffPixels) && r.diffPixels >= 0
        ? r.diffPixels
        : Math.max(1, Math.round(r.box.width * r.box.height)),
    diffRatio:
      typeof r.diffRatio === 'number' && Number.isFinite(r.diffRatio) && r.diffRatio >= 0
        ? r.diffRatio
        : 0,
    category,
    title: r.title,
    description: r.description,
    ...(typeof r.beforeDesc === 'string' ? { beforeDesc: r.beforeDesc } : {}),
    ...(typeof r.afterDesc === 'string' ? { afterDesc: r.afterDesc } : {}),
    relatedFiles,
    domHints,
    source: 'manual',
  };
}

function pruneManualRegionsMap(
  map: Record<string, ManualAnnotatedRegion[]>,
): Record<string, ManualAnnotatedRegion[]> {
  const entries = Object.entries(map).filter(
    ([key, list]) => key.length > 0 && Array.isArray(list) && list.length > 0,
  );
  const capped =
    entries.length > MAX_PERSISTED_MANUAL_REGION_KEYS
      ? entries.slice(-MAX_PERSISTED_MANUAL_REGION_KEYS)
      : entries;
  return Object.fromEntries(capped);
}

export function readStoredManualRegions(): Record<string, ManualAnnotatedRegion[]> {
  try {
    const raw = globalThis.window?.localStorage?.getItem(MANUAL_REGIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: Record<string, ManualAnnotatedRegion[]> = {};
    for (const [key, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key || !Array.isArray(list)) continue;
      const validList = list
        .map((item) => sanitizeManualRegion(item))
        .filter((item): item is ManualAnnotatedRegion => item !== null);
      if (validList.length > 0) {
        clean[key] = validList;
      }
    }
    return pruneManualRegionsMap(clean);
  } catch {
    return {};
  }
}

export function writeStoredManualRegions(map: Record<string, ManualAnnotatedRegion[]>): void {
  try {
    const storage = globalThis.window?.localStorage;
    if (!storage) return;
    const trimmed = pruneManualRegionsMap(map);
    if (Object.keys(trimmed).length === 0) {
      storage.removeItem(MANUAL_REGIONS_STORAGE_KEY);
    } else {
      storage.setItem(MANUAL_REGIONS_STORAGE_KEY, JSON.stringify(trimmed));
    }
  } catch {
    // 忽略 SSR、无痕模式或存储空间受限异常
  }
}

export interface AnnotationState {
  annotation: AnnotationResult | null;
  annotating: boolean;
  annotateProgress: string;
  annotateError: string | null;
  manualRegionsByKey: Record<string, ManualAnnotatedRegion[]>;

  setAnnotation: (annotation: AnnotationResult | null) => void;
  setAnnotateProgress: (progress: string) => void;
  addManualRegion: (cacheKey: string, region: ManualAnnotatedRegion) => void;
  updateManualRegion: (
    cacheKey: string,
    id: number,
    patch: { title?: string; description?: string },
  ) => void;
  deleteManualRegion: (cacheKey: string, id: number) => void;
  clearManualRegions: (cacheKey?: string) => void;
  runAnnotationPair: (
    baseRef: string,
    targetRef: string,
    forceRefresh?: boolean,
    routeOverride?: string,
  ) => Promise<void>;
  enterAnnotate: (
    baseOverride?: string,
    targetOverride?: string,
    routeOverride?: string,
  ) => Promise<void>;
  selectAnnotateBase: (newBase: string) => void;
  selectAnnotateTarget: (newTarget: string) => void;
}

export const useAnnotationStore = create<AnnotationState>((set, get) => ({
  annotation: null,
  annotating: false,
  annotateProgress: '',
  annotateError: null,
  manualRegionsByKey: readStoredManualRegions(),

  setAnnotation: (annotation) => set({ annotation }),
  setAnnotateProgress: (annotateProgress) => set({ annotateProgress }),

  addManualRegion: (cacheKey, region) =>
    set((state) => {
      const rest = { ...state.manualRegionsByKey };
      const existing = rest[cacheKey] ?? [];
      delete rest[cacheKey];
      const next = pruneManualRegionsMap({
        ...rest,
        [cacheKey]: [...existing, { ...region, source: 'manual' }],
      });
      writeStoredManualRegions(next);
      return { manualRegionsByKey: next };
    }),

  updateManualRegion: (cacheKey, id, patch) =>
    set((state) => {
      const current = state.manualRegionsByKey[cacheKey];
      if (!current) return state;
      const rest = { ...state.manualRegionsByKey };
      delete rest[cacheKey];
      const next = pruneManualRegionsMap({
        ...rest,
        [cacheKey]: current.map((r) => (r.id === id ? { ...r, ...patch } : r)),
      });
      writeStoredManualRegions(next);
      return { manualRegionsByKey: next };
    }),

  deleteManualRegion: (cacheKey, id) =>
    set((state) => {
      const current = state.manualRegionsByKey[cacheKey];
      if (!current) return state;
      const filtered = current.filter((r) => r.id !== id);
      const next = { ...state.manualRegionsByKey };
      if (filtered.length > 0) {
        next[cacheKey] = filtered;
      } else {
        delete next[cacheKey];
      }
      writeStoredManualRegions(next);
      return { manualRegionsByKey: next };
    }),

  clearManualRegions: (cacheKey) =>
    set((state) => {
      if (!cacheKey) {
        writeStoredManualRegions({});
        return { manualRegionsByKey: {} };
      }
      const next = { ...state.manualRegionsByKey };
      delete next[cacheKey];
      writeStoredManualRegions(next);
      return { manualRegionsByKey: next };
    }),

  runAnnotationPair: async (baseRef, targetRef, forceRefresh = false, routeOverride) => {
    const { route, viewport } = useCompareStore.getState();
    const activeRoute = routeOverride ?? route;
    const mySeq = ++annotationReqSeq;
    const capturedRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
    useUiStore.getState().setMode('annotate');
    set({
      annotating: true,
      annotateError: null,
      annotateProgress: '正在准备原版与目标分支预览服务…',
    });
    try {
      const res = await api.runAnnotation({
        baseRef,
        targetRef,
        route: activeRoute,
        width: viewport.width,
        height: viewport.height,
        forceRefresh,
      });
      if (mySeq !== annotationReqSeq) return;
      const currentRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
      if (capturedRepoPath && currentRepoPath && capturedRepoPath !== currentRepoPath) return;
      const curCompare = useCompareStore.getState();
      if (
        (curCompare.compareBaseRef !== null && curCompare.compareBaseRef !== baseRef) ||
        (curCompare.compareTargetRef !== null && curCompare.compareTargetRef !== targetRef)
      ) {
        return;
      }
      set({ annotation: res });
      useRepoStore.getState().applyAnnotationToBranches(baseRef, targetRef, res);
    } catch (err) {
      if (mySeq !== annotationReqSeq) return;
      const currentRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
      if (capturedRepoPath && currentRepoPath && capturedRepoPath !== currentRepoPath) return;
      set({ annotateError: err instanceof Error ? err.message : String(err) });
    } finally {
      if (mySeq === annotationReqSeq) {
        set({ annotating: false, annotateProgress: '' });
      }
    }
  },

  enterAnnotate: async (baseOverride, targetOverride, routeOverride) => {
    const compare = useCompareStore.getState();
    const base = baseOverride ?? compare.compareBaseRef;
    const target = targetOverride ?? compare.compareTargetRef;
    if (!base || !target) return;
    const myFlowSeq = ++annotationFlowSeq;
    const capturedRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
    compare.setCompareBaseRef(base);
    compare.setCompareTargetRef(target);
    if (routeOverride) {
      compare.setRoute(routeOverride);
    }
    // 点击即刻切入批注视图并呈现加载态，消除等待 compare-targets 期间的无反馈死感
    useUiStore.getState().setMode('annotate');
    set({
      annotating: true,
      annotateError: null,
      annotateProgress: '正在分析变动页面并准备批注…',
    });
    const bestRoute = await compare.resolveTargetsForPair(base, target, !routeOverride);
    if (myFlowSeq !== annotationFlowSeq) return;
    const currentRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
    if (capturedRepoPath && currentRepoPath && capturedRepoPath !== currentRepoPath) {
      set({ annotating: false, annotateProgress: '' });
      return;
    }
    const curCompare = useCompareStore.getState();
    if (curCompare.compareBaseRef !== base || curCompare.compareTargetRef !== target) {
      set({ annotating: false, annotateProgress: '' });
      return;
    }
    await get().runAnnotationPair(base, target, false, routeOverride ?? bestRoute);
  },

  selectAnnotateBase: (newBase) => {
    const compare = useCompareStore.getState();
    compare.setCompareBaseRef(newBase);
    const target = useCompareStore.getState().compareTargetRef;
    if (newBase && target) {
      const myFlowSeq = ++annotationFlowSeq;
      const capturedRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
      set({
        annotating: true,
        annotateError: null,
        annotateProgress: '正在分析变动页面并准备批注…',
      });
      void compare.resolveTargetsForPair(newBase, target, true).then((r) => {
        if (myFlowSeq !== annotationFlowSeq) return;
        const currentRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
        if (capturedRepoPath && currentRepoPath && capturedRepoPath !== currentRepoPath) {
          set({ annotating: false, annotateProgress: '' });
          return;
        }
        const curCompare = useCompareStore.getState();
        if (curCompare.compareBaseRef !== newBase || curCompare.compareTargetRef !== target) {
          set({ annotating: false, annotateProgress: '' });
          return;
        }
        return get().runAnnotationPair(newBase, target, false, r);
      });
    }
  },

  selectAnnotateTarget: (newTarget) => {
    const compare = useCompareStore.getState();
    compare.setCompareTargetRef(newTarget);
    const base = useCompareStore.getState().compareBaseRef;
    if (base && newTarget) {
      const myFlowSeq = ++annotationFlowSeq;
      const capturedRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
      set({
        annotating: true,
        annotateError: null,
        annotateProgress: '正在分析变动页面并准备批注…',
      });
      void compare.resolveTargetsForPair(base, newTarget, true).then((r) => {
        if (myFlowSeq !== annotationFlowSeq) return;
        const currentRepoPath = storeBridge.getActiveRepoPath?.() ?? null;
        if (capturedRepoPath && currentRepoPath && capturedRepoPath !== currentRepoPath) {
          set({ annotating: false, annotateProgress: '' });
          return;
        }
        const curCompare = useCompareStore.getState();
        if (curCompare.compareBaseRef !== base || curCompare.compareTargetRef !== newTarget) {
          set({ annotating: false, annotateProgress: '' });
          return;
        }
        return get().runAnnotationPair(base, newTarget, false, r);
      });
    }
  },
}));

registerStoreBridge({
  clearAnnotation: () => {
    annotationReqSeq += 1;
    annotationFlowSeq += 1;
    useAnnotationStore.setState({
      annotation: null,
      annotating: false,
      annotateProgress: '',
      annotateError: null,
    });
  },
  runAnnotationPair: (baseRef, targetRef, forceRefresh, routeOverride) =>
    useAnnotationStore.getState().runAnnotationPair(baseRef, targetRef, forceRefresh, routeOverride),
  enterAnnotate: (baseOverride, targetOverride, routeOverride) =>
    useAnnotationStore.getState().enterAnnotate(baseOverride, targetOverride, routeOverride),
});
