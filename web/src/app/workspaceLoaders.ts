import type { WorkspaceMode } from '../stores';

type CompareStageComponent = typeof import('../features/compare/CompareStage').CompareStage;
type AiAnnotatorComponent = typeof import('../features/annotate/AiAnnotator').AiAnnotator;
type ChronicleStageComponent = typeof import('../features/chronicle/ChronicleStage').ChronicleStage;
type WelcomeDoctorViewComponent =
  typeof import('../features/doctor/WelcomeDoctorView').WelcomeDoctorView;

let resolvedCompareStage: CompareStageComponent | null = null;
let resolvedAiAnnotator: AiAnnotatorComponent | null = null;
let resolvedChronicleStage: ChronicleStageComponent | null = null;

let compareStagePromise: Promise<{ default: CompareStageComponent }> | null = null;
let aiAnnotatorPromise: Promise<{ default: AiAnnotatorComponent }> | null = null;
let chronicleStagePromise: Promise<{ default: ChronicleStageComponent }> | null = null;

// 与空闲预取、ModeTabs / BranchTree 悬停聚焦预取共享同一动态 import 与组件引用缓存；
// 已解析时直接同步渲染，绕过 React.lazy 首次挂载的微任务挂起与 300ms Suspense 节流
export const loadCompareStage = (): Promise<{ default: CompareStageComponent }> => {
  if (resolvedCompareStage) {
    return Promise.resolve({ default: resolvedCompareStage });
  }
  if (!compareStagePromise) {
    compareStagePromise = import('../features/compare/CompareStage')
      .then((m) => {
        resolvedCompareStage = m.CompareStage;
        return { default: m.CompareStage };
      })
      .catch((err) => {
        compareStagePromise = null;
        throw err;
      });
  }
  return compareStagePromise;
};

export const loadAiAnnotator = (): Promise<{ default: AiAnnotatorComponent }> => {
  if (resolvedAiAnnotator) {
    return Promise.resolve({ default: resolvedAiAnnotator });
  }
  if (!aiAnnotatorPromise) {
    aiAnnotatorPromise = Promise.all([
      import('../styles/features/annotate.css'),
      import('../features/annotate/AiAnnotator'),
    ])
      .then(([, m]) => {
        resolvedAiAnnotator = m.AiAnnotator;
        return { default: m.AiAnnotator };
      })
      .catch((err) => {
        aiAnnotatorPromise = null;
        throw err;
      });
  }
  return aiAnnotatorPromise;
};

export const loadChronicleStage = (): Promise<{ default: ChronicleStageComponent }> => {
  if (resolvedChronicleStage) {
    return Promise.resolve({ default: resolvedChronicleStage });
  }
  if (!chronicleStagePromise) {
    chronicleStagePromise = import('../features/chronicle/ChronicleStage')
      .then((m) => {
        resolvedChronicleStage = m.ChronicleStage;
        return { default: m.ChronicleStage };
      })
      .catch((err) => {
        chronicleStagePromise = null;
        throw err;
      });
  }
  return chronicleStagePromise;
};

export const loadWelcomeDoctorView = (): Promise<{ default: WelcomeDoctorViewComponent }> =>
  Promise.all([
    import('../styles/features/doctor.css'),
    import('../features/doctor/WelcomeDoctorView'),
  ]).then(([, m]) => ({ default: m.WelcomeDoctorView }));

export function getResolvedCompareStage(): CompareStageComponent | null {
  return resolvedCompareStage;
}

export function getResolvedAiAnnotator(): AiAnnotatorComponent | null {
  return resolvedAiAnnotator;
}

export function getResolvedChronicleStage(): ChronicleStageComponent | null {
  return resolvedChronicleStage;
}

export function isWorkspaceModeReady(mode: WorkspaceMode): boolean {
  if (mode === 'tree') return true;
  if (mode === 'compare') return resolvedCompareStage !== null;
  if (mode === 'annotate') return resolvedAiAnnotator !== null;
  if (mode === 'chronicle') return resolvedChronicleStage !== null;
  return false;
}

export function loadWorkspaceMode(mode: WorkspaceMode): Promise<unknown> {
  if (mode === 'tree') return Promise.resolve();
  if (mode === 'compare') return loadCompareStage();
  if (mode === 'annotate') return loadAiAnnotator();
  return loadChronicleStage();
}

const prefetchedModes = new Set<WorkspaceMode>();

export function prefetchWorkspaceMode(mode: WorkspaceMode): void {
  if (mode === 'tree' || prefetchedModes.has(mode) || isWorkspaceModeReady(mode)) return;
  prefetchedModes.add(mode);
  void loadWorkspaceMode(mode).catch(() => {
    prefetchedModes.delete(mode);
  });
}
