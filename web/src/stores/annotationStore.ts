import { create } from 'zustand';
import { api } from '../api';
import type { AnnotationResult } from '../types';
import { useCompareStore } from './compareStore';
import { useRepoStore } from './repoStore';
import { registerStoreBridge } from './shared';
import { useUiStore } from './uiStore';

export interface AnnotationState {
  annotation: AnnotationResult | null;
  annotating: boolean;
  annotateProgress: string;
  annotateError: string | null;

  setAnnotation: (annotation: AnnotationResult | null) => void;
  setAnnotateProgress: (progress: string) => void;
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

  setAnnotation: (annotation) => set({ annotation }),
  setAnnotateProgress: (annotateProgress) => set({ annotateProgress }),

  runAnnotationPair: async (baseRef, targetRef, forceRefresh = false, routeOverride) => {
    const { route, viewport } = useCompareStore.getState();
    const activeRoute = routeOverride ?? route;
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
      set({ annotation: res });
      useRepoStore.getState().applyAnnotationToBranches(baseRef, targetRef, res);
    } catch (err) {
      set({ annotateError: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ annotating: false, annotateProgress: '' });
    }
  },

  enterAnnotate: async (baseOverride, targetOverride, routeOverride) => {
    const compare = useCompareStore.getState();
    const base = baseOverride ?? compare.compareBaseRef;
    const target = targetOverride ?? compare.compareTargetRef;
    if (!base || !target) return;
    compare.setCompareBaseRef(base);
    compare.setCompareTargetRef(target);
    if (routeOverride) {
      compare.setRoute(routeOverride);
    }
    const bestRoute = await compare.resolveTargetsForPair(base, target, !routeOverride);
    await get().runAnnotationPair(base, target, false, routeOverride ?? bestRoute);
  },

  selectAnnotateBase: (newBase) => {
    const compare = useCompareStore.getState();
    compare.setCompareBaseRef(newBase);
    const target = useCompareStore.getState().compareTargetRef;
    if (newBase && target) {
      void compare.resolveTargetsForPair(newBase, target, true).then((r) =>
        get().runAnnotationPair(newBase, target, false, r),
      );
    }
  },

  selectAnnotateTarget: (newTarget) => {
    const compare = useCompareStore.getState();
    compare.setCompareTargetRef(newTarget);
    const base = useCompareStore.getState().compareBaseRef;
    if (base && newTarget) {
      void compare.resolveTargetsForPair(base, newTarget, true).then((r) =>
        get().runAnnotationPair(base, newTarget, false, r),
      );
    }
  },
}));

registerStoreBridge({
  clearAnnotation: () => useAnnotationStore.getState().setAnnotation(null),
  runAnnotationPair: (baseRef, targetRef, forceRefresh, routeOverride) =>
    useAnnotationStore.getState().runAnnotationPair(baseRef, targetRef, forceRefresh, routeOverride),
  enterAnnotate: (baseOverride, targetOverride, routeOverride) =>
    useAnnotationStore.getState().enterAnnotate(baseOverride, targetOverride, routeOverride),
});
