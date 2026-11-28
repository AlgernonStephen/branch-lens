import type { RepoTreeResponse } from '../types';

export type WorkspaceMode = 'tree' | 'compare' | 'annotate' | 'chronicle';
export type VisualStyle = 'glass' | 'sheet';
export type SettingsTabId = 'ai' | 'agent' | 'repo' | 'env' | 'about';

export interface ViewportPreset {
  id: 'auto' | 'desktop' | 'laptop' | 'tablet' | 'mobile';
  label: string;
  width: number;
  height: number;
}

export const VIEWPORT_PRESETS: ViewportPreset[] = [
  { id: 'auto', label: '满屏', width: 1280, height: 800 },
  { id: 'desktop', label: '1440', width: 1440, height: 900 },
  { id: 'laptop', label: '1280', width: 1280, height: 800 },
  { id: 'tablet', label: '768', width: 768, height: 1024 },
  { id: 'mobile', label: '375', width: 375, height: 812 },
];

export interface StoreBridge {
  syncCompareWithTree?: (tree: RepoTreeResponse) => void;
  setDefaultRoute?: (route: string) => void;
  resetCompareSelection?: (baseBranch: string) => void;
  clearSavedSessionFlag?: () => void;
  syncMockAuthEnabled?: (enabled: boolean) => void;
  clearAnnotation?: () => void;
  runAnnotationPair?: (
    baseRef: string,
    targetRef: string,
    forceRefresh?: boolean,
    routeOverride?: string,
  ) => Promise<void>;
  enterAnnotate?: (
    baseOverride?: string,
    targetOverride?: string,
    routeOverride?: string,
  ) => Promise<void>;
  resetSnapshotState?: () => void;
  resetAnalysisState?: () => void;
  invalidateChronicleRequest?: () => void;
  resetChronicleState?: () => void;
  markChronicleStale?: () => void;
  getActiveRepoPath?: () => string | null;
  loadTasks?: () => Promise<void>;
  refreshAgentStatus?: () => Promise<void>;
  resetTaskState?: () => void;
}

/**
 * 单向依赖桥接：避免底层 store（repoStore / compareStore）反向 import 上层 store 造成循环依赖。
 * 各上层 store 模块加载时注册对应回调，运行时按原同步/异步顺序触发。
 */
export const storeBridge: StoreBridge = {};

export function registerStoreBridge(partial: Partial<StoreBridge>): void {
  Object.assign(storeBridge, partial);
}
