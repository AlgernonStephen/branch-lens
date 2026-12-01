import React, { Suspense, useCallback, useMemo } from 'react';
import { api } from '../api';
import { BranchTree } from '../features/tree/BranchTree';
import {
  isNoGitCommitsRepo,
  useAnalysisStore,
  useAnnotationStore,
  useChronicleStore,
  useCompareStore,
  useDiffStore,
  useRepoStore,
  useSnapshotStore,
  useTaskStore,
  useUiStore,
  type WorkspaceMode,
} from '../stores';

// 与 ModeTabs 悬停/聚焦预取共享同一动态 import 函数，确保点击前 chunk 与功能 CSS 就绪
export const loadCompareStage = () =>
  import('../features/compare/CompareStage').then((m) => ({ default: m.CompareStage }));
export const loadAiAnnotator = () =>
  Promise.all([
    import('../styles/features/annotate.css'),
    import('../features/annotate/AiAnnotator'),
  ]).then(([, m]) => ({ default: m.AiAnnotator }));
export const loadChronicleStage = () =>
  import('../features/chronicle/ChronicleStage').then((m) => ({ default: m.ChronicleStage }));
export const loadWelcomeDoctorView = () =>
  Promise.all([
    import('../styles/features/doctor.css'),
    import('../features/doctor/WelcomeDoctorView'),
  ]).then(([, m]) => ({ default: m.WelcomeDoctorView }));

const prefetchedModes = new Set<WorkspaceMode>();

export function prefetchWorkspaceMode(mode: WorkspaceMode): void {
  if (mode === 'tree' || prefetchedModes.has(mode)) return;
  prefetchedModes.add(mode);
  const loader =
    mode === 'compare'
      ? loadCompareStage
      : mode === 'annotate'
        ? loadAiAnnotator
        : loadChronicleStage;
  void loader().catch(() => {
    prefetchedModes.delete(mode);
  });
}

const LazyCompareStage = React.lazy(loadCompareStage);
const LazyAiAnnotator = React.lazy(loadAiAnnotator);
const LazyChronicleStage = React.lazy(loadChronicleStage);
const LazyWelcomeDoctorView = React.lazy(loadWelcomeDoctorView);

const NoGitCommitsNotice: React.FC<{
  workspaceLabel: string;
  viewLabel: string;
}> = ({ workspaceLabel, viewLabel }) => {
  const setMode = useUiStore((s) => s.setMode);
  const setGranularity = useChronicleStore((s) => s.setGranularity);

  return (
    <div
      className="flex-1 flex flex-col items-center justify-center p-8 text-center"
      data-testid="no-git-commits-notice"
    >
      <div
        className="max-w-md w-full px-6 py-7 space-y-3"
        style={{
          border: '1px solid var(--hair-strong)',
          borderRadius: 16,
          background: 'var(--surface)',
        }}
      >
        <div className="caps">{workspaceLabel} · {viewLabel}</div>
        <div className="text-[15px] font-semibold leading-snug" style={{ color: 'var(--ink)' }}>
          当前工作区尚未产生 Git 提交，首次提交后自动解锁分支树、实时对比与红框批注
        </div>
        <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--muted)' }}>
          你现在可以直接查看「开发历程 → 按对话需求」与「执行轨迹」，实时追踪当前会话的演进脉络与模型/工具调用。
        </p>
        <div className="pt-1 flex items-center justify-center">
          <button
            type="button"
            data-testid="no-git-go-chronicle-btn"
            onClick={() => {
              setGranularity('requirement', { persist: false });
              setMode('chronicle', { userInitiated: true });
            }}
            className="sheet-btn sheet-btn-primary"
          >
            查看对话历程
          </button>
        </div>
      </div>
    </div>
  );
};

export const EmptyRepoView: React.FC = () => (
  <Suspense
    fallback={
      <div className="flex-1 flex flex-col items-center justify-center gap-3 relative z-10">
        <div className="bl-spinner" />
        <span className="text-xs" style={{ color: 'var(--muted)' }}>
          正在检查本机环境…
        </span>
      </div>
    }
  >
    <LazyWelcomeDoctorView />
  </Suspense>
);

export const BranchTreeContainer: React.FC = () => {
  const repo = useRepoStore((s) => s.repo);
  const config = useRepoStore((s) => s.config);
  const instances = useRepoStore((s) => s.instances);
  const cleaning = useRepoStore((s) => s.cleaning);
  const cleanWorktrees = useRepoStore((s) => s.cleanWorktrees);

  const visualStyle = useUiStore((s) => s.visualStyle);

  const compareBaseRef = useCompareStore((s) => s.compareBaseRef);
  const compareTargetRef = useCompareStore((s) => s.compareTargetRef);
  const togglePick = useCompareStore((s) => s.togglePick);
  const clearSelection = useCompareStore((s) => s.clearSelection);
  const swapSelection = useCompareStore((s) => s.swapSelection);
  const enterCompare = useCompareStore((s) => s.enterCompare);
  const quickCompareWithBase = useCompareStore((s) => s.quickCompareWithBase);

  const enterAnnotate = useAnnotationStore((s) => s.enterAnnotate);
  const openFileDiff = useDiffStore((s) => s.openFileDiff);

  const batchSnapshotting = useSnapshotStore((s) => s.batchSnapshotting);
  const snapshottingRef = useSnapshotStore((s) => s.snapshottingRef);
  const snapshotProgress = useSnapshotStore((s) => s.snapshotProgress);
  const batchSnapshot = useSnapshotStore((s) => s.batchSnapshot);
  const snapshotSingle = useSnapshotStore((s) => s.snapshotSingle);

  const analyzingRefs = useAnalysisStore((s) => s.analyzingRefs);
  const batchAnalyzing = useAnalysisStore((s) => s.batchAnalyzing);
  const analysisProgress = useAnalysisStore((s) => s.analysisProgress);
  const analyzeBranch = useAnalysisStore((s) => s.analyzeBranch);
  const analyzeAllBranches = useAnalysisStore((s) => s.analyzeAllBranches);
  const toggleAutoAnalyze = useAnalysisStore((s) => s.toggleAutoAnalyze);
  const tasks = useTaskStore((s) => s.tasks);
  const selectTask = useTaskStore((s) => s.selectTask);
  const setTaskPanelOpen = useUiStore((s) => s.setTaskPanelOpen);

  const taskSourceByBranch = useMemo(() => {
    const map: Record<string, string> = {};
    for (const t of tasks) {
      if (t.taskBranch && !map[t.taskBranch]) {
        map[t.taskBranch] = t.sourceRef;
      }
    }
    return map;
  }, [tasks]);

  const tasksByBranch = useMemo(() => {
    const map: Record<string, typeof tasks> = {};
    const add = (ref: string | undefined, task: (typeof tasks)[number]) => {
      if (!ref) return;
      const list = map[ref] ?? [];
      if (!list.some((item) => item.id === task.id)) {
        map[ref] = [...list, task];
      }
    };
    for (const t of tasks) {
      add(t.sourceRef, t);
      add(t.taskBranch, t);
    }
    return map;
  }, [tasks]);

  const handleOpenTask = useCallback(
    (taskId: string) => {
      setTaskPanelOpen(true);
      void selectTask(taskId);
    },
    [selectTask, setTaskPanelOpen],
  );

  const handleEnterCompare = useCallback(() => {
    void enterCompare();
  }, [enterCompare]);
  const handleEnterAnnotate = useCallback(() => {
    void enterAnnotate();
  }, [enterAnnotate]);
  const handleQuickCompareWithBase = useCallback(
    (branch: Parameters<typeof quickCompareWithBase>[0], openAnnotate?: boolean) => {
      void quickCompareWithBase(branch, openAnnotate);
    },
    [quickCompareWithBase],
  );
  const handleComparePair = useCallback(
    (base: string, target: string) => {
      void enterCompare(base, target);
    },
    [enterCompare],
  );
  const handleOpenFileDiff = useCallback(
    (base: string, target: string, file?: string) => {
      void openFileDiff(base, target, file);
    },
    [openFileDiff],
  );
  const handleBatchSnapshot = useCallback(() => {
    void batchSnapshot();
  }, [batchSnapshot]);
  const handleSnapshotSingle = useCallback(
    (ref: string) => {
      void snapshotSingle(ref);
    },
    [snapshotSingle],
  );
  const handleToggleAutoAnalyze = useCallback(() => {
    void toggleAutoAnalyze();
  }, [toggleAutoAnalyze]);
  const handleAnalyzeBranch = useCallback(
    (ref: string, force?: boolean) => {
      void analyzeBranch(ref, force);
    },
    [analyzeBranch],
  );
  const handleAnalyzeAll = useCallback(
    (force?: boolean) => {
      void analyzeAllBranches(force);
    },
    [analyzeAllBranches],
  );
  const handleCleanWorktrees = useCallback(() => {
    void cleanWorktrees();
  }, [cleanWorktrees]);

  if (!repo) return null;
  if (isNoGitCommitsRepo(repo)) {
    return (
      <NoGitCommitsNotice
        workspaceLabel={repo.dshWorkspaceTitle || repo.repoName}
        viewLabel="分支树"
      />
    );
  }

  return (
    <BranchTree
      repoName={repo.repoName}
      visualStyle={visualStyle}
      branches={repo.branches}
      trunkCommits={repo.trunkCommits}
      baseBranch={repo.baseBranch}
      instances={instances}
      selectedA={compareBaseRef}
      selectedB={compareTargetRef}
      onTogglePick={togglePick}
      onClearSelection={clearSelection}
      onSwapSelection={swapSelection}
      onEnterCompare={handleEnterCompare}
      onEnterAnnotate={handleEnterAnnotate}
      onQuickCompareWithBase={handleQuickCompareWithBase}
      onComparePair={handleComparePair}
      onOpenFileDiff={handleOpenFileDiff}
      onBatchSnapshot={handleBatchSnapshot}
      onSnapshotSingle={handleSnapshotSingle}
      snapshottingRef={snapshottingRef}
      batchSnapshotting={batchSnapshotting}
      snapshotProgress={snapshotProgress}
      aiHasKey={!!config?.ai.hasApiKey || config?.ai.provider === 'codex-agent'}
      aiModel={
        config?.ai.provider === 'codex-agent'
          ? `Codex Agent (${config.agent?.codexModel || 'gpt-6.2-astra'})`
          : config?.ai.model || 'gemini-2.5-flash'
      }
      autoAnalyze={config?.ai.autoAnalyzeNewBranches !== false}
      onToggleAutoAnalyze={handleToggleAutoAnalyze}
      analyzingRefs={analyzingRefs}
      batchAnalyzing={batchAnalyzing}
      analysisProgress={analysisProgress}
      onAnalyzeBranch={handleAnalyzeBranch}
      onAnalyzeAll={handleAnalyzeAll}
      onCleanWorktrees={handleCleanWorktrees}
      cleaning={cleaning}
      taskSourceByBranch={taskSourceByBranch}
      tasksByBranch={tasksByBranch}
      onOpenTask={handleOpenTask}
    />
  );
};

export interface CompareStageContainerProps {
  /** 是否处于当前激活的 ModeTab（后台保活时为 false，门控全部副作用） */
  active?: boolean;
}

export const CompareStageContainer: React.FC<CompareStageContainerProps> = ({ active = true }) => {
  const repo = useRepoStore((s) => s.repo);
  const config = useRepoStore((s) => s.config);
  const instances = useRepoStore((s) => s.instances);
  const ensureStart = useRepoStore((s) => s.ensureStart);
  const clearSession = useRepoStore((s) => s.clearSession);
  const saveSettings = useRepoStore((s) => s.saveSettings);

  const setMode = useUiStore((s) => s.setMode);
  const setLogOpen = useUiStore((s) => s.setLogOpen);

  const compareBaseRef = useCompareStore((s) => s.compareBaseRef);
  const compareTargetRef = useCompareStore((s) => s.compareTargetRef);
  const route = useCompareStore((s) => s.route);
  const applyRoute = useCompareStore((s) => s.applyRoute);
  const compareTargets = useCompareStore((s) => s.compareTargets);
  const allRoutes = useCompareStore((s) => s.allRoutes);
  const changeSummary = useCompareStore((s) => s.changeSummary);
  const compareSurface = useCompareStore((s) => s.compareSurface);
  const setCompareSurface = useCompareStore((s) => s.setCompareSurface);
  const codeDiffMode = useCompareStore((s) => s.codeDiffMode);
  const setCodeDiffMode = useCompareStore((s) => s.setCodeDiffMode);
  const openBackendDiff = useCompareStore((s) => s.openBackendDiff);
  const hasSavedSession = useCompareStore((s) => s.hasSavedSession);
  const setHasSavedSession = useCompareStore((s) => s.setHasSavedSession);
  const mockAuthEnabled = useCompareStore((s) => s.mockAuthEnabled);
  const setMockAuthEnabled = useCompareStore((s) => s.setMockAuthEnabled);
  const sessionSyncVersion = useCompareStore((s) => s.sessionSyncVersion);
  const bumpSessionSyncVersion = useCompareStore((s) => s.bumpSessionSyncVersion);
  const resolveTargetsForPair = useCompareStore((s) => s.resolveTargetsForPair);
  const viewport = useCompareStore((s) => s.viewport);
  const setViewport = useCompareStore((s) => s.setViewport);
  const selectBase = useCompareStore((s) => s.selectBase);
  const selectTarget = useCompareStore((s) => s.selectTarget);
  const swapSelection = useCompareStore((s) => s.swapSelection);

  const runAnnotationPair = useAnnotationStore((s) => s.runAnnotationPair);
  const openPrDraft = useTaskStore((s) => s.openPrDraft);
  const openVisualReport = useTaskStore((s) => s.openVisualReport);

  const handleToggleMockAuth = useCallback(
    async (next: boolean) => {
      const prev = useCompareStore.getState().mockAuthEnabled;
      setMockAuthEnabled(next);
      try {
        await saveSettings({ repoConfig: { auth: { mockAuthEnabled: next } } });
      } catch (err) {
        setMockAuthEnabled(prev);
        throw err;
      }
    },
    [saveSettings, setMockAuthEnabled],
  );

  const handleAutoLogin = useCallback(async () => {
    const readyRef =
      (compareTargetRef && instances[compareTargetRef]?.status === 'ready' && compareTargetRef) ||
      (compareBaseRef && instances[compareBaseRef]?.status === 'ready' && compareBaseRef) ||
      undefined;
    const res = await api.triggerAutoLogin(readyRef);
    if (res.hasSession) {
      setHasSavedSession(true);
      bumpSessionSyncVersion();
    }
  }, [compareTargetRef, compareBaseRef, instances, setHasSavedSession, bumpSessionSyncVersion]);

  const handleSaveRouteParams = useCallback(
    async (patch: Record<string, string>) => {
      const merged = { ...(config?.repoConfig?.routeParams || {}), ...patch };
      await saveSettings({ repoConfig: { routeParams: merged } });
      if (compareBaseRef && compareTargetRef) {
        void resolveTargetsForPair(compareBaseRef, compareTargetRef, false);
      }
    },
    [
      config?.repoConfig?.routeParams,
      saveSettings,
      compareBaseRef,
      compareTargetRef,
      resolveTargetsForPair,
    ],
  );

  if (!repo) return null;
  if (isNoGitCommitsRepo(repo)) {
    return (
      <NoGitCommitsNotice
        workspaceLabel={repo.dshWorkspaceTitle || repo.repoName}
        viewLabel="实时对比"
      />
    );
  }

  const canAutoLogin = Boolean(config?.repoConfig?.auth?.autoLogin?.url?.trim());

  return (
    <Suspense
      fallback={
        <div className="flex-1 flex flex-col items-center justify-center gap-3">
          <div className="bl-spinner" />
          <span className="text-xs" style={{ color: 'var(--muted)' }}>
            正在加载实时对比视图…
          </span>
        </div>
      }
    >
      <LazyCompareStage
        active={active}
        branches={repo.branches}
        instances={instances}
        baseRef={compareBaseRef}
        targetRef={compareTargetRef}
        compareSurface={compareSurface}
        codeDiffMode={codeDiffMode}
        changeSummary={changeSummary}
        onCompareSurfaceChange={setCompareSurface}
        onCodeDiffModeChange={setCodeDiffMode}
        onOpenBackendDiff={openBackendDiff}
        route={route}
        onRouteChange={applyRoute}
        compareTargets={compareTargets}
        allRoutes={allRoutes}
        routeParams={config?.repoConfig?.routeParams}
        onSaveRouteParams={handleSaveRouteParams}
        mockAuthEnabled={mockAuthEnabled}
        onToggleMockAuth={handleToggleMockAuth}
        canAutoLogin={canAutoLogin}
        onAutoLogin={handleAutoLogin}
        sessionSyncVersion={sessionSyncVersion}
        hasSavedSession={hasSavedSession}
        onSessionSaved={() => setHasSavedSession(true)}
        onClearSession={() => void clearSession()}
        viewport={viewport}
        onViewportChange={setViewport}
        onBaseChange={(ref) => void selectBase(ref)}
        onTargetChange={(ref) => void selectTarget(ref)}
        onSwap={swapSelection}
        onRetryStart={(ref) => void ensureStart(ref)}
        onGoAnnotate={() => {
          if (compareBaseRef && compareTargetRef) {
            void runAnnotationPair(compareBaseRef, compareTargetRef, false, route);
          }
        }}
        onOpenVisualReport={openVisualReport}
        onOpenPrDraft={() => {
          if (!compareBaseRef || !compareTargetRef) return;
          const ann = useAnnotationStore.getState().annotation;
          const matchingCacheKey =
            ann && ann.baseRef === compareBaseRef && ann.targetRef === compareTargetRef
              ? ann.cacheKey
              : undefined;
          openPrDraft({
            baseRef: compareBaseRef,
            targetRef: compareTargetRef,
            ...(matchingCacheKey ? { annotationCacheKey: matchingCacheKey } : {}),
          });
        }}
        onBackToTree={() => setMode('tree')}
        onOpenLogs={() => setLogOpen(true)}
      />
    </Suspense>
  );
};

export const AiAnnotatorContainer: React.FC = () => {
  const repo = useRepoStore((s) => s.repo);

  const setMode = useUiStore((s) => s.setMode);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);

  const compareBaseRef = useCompareStore((s) => s.compareBaseRef);
  const compareTargetRef = useCompareStore((s) => s.compareTargetRef);
  const route = useCompareStore((s) => s.route);
  const applyRoute = useCompareStore((s) => s.applyRoute);
  const compareTargets = useCompareStore((s) => s.compareTargets);
  const changeSummary = useCompareStore((s) => s.changeSummary);
  const enterCompare = useCompareStore((s) => s.enterCompare);
  const openBackendDiff = useCompareStore((s) => s.openBackendDiff);

  const annotation = useAnnotationStore((s) => s.annotation);
  const annotating = useAnnotationStore((s) => s.annotating);
  const annotateProgress = useAnnotationStore((s) => s.annotateProgress);
  const annotateError = useAnnotationStore((s) => s.annotateError);
  const runAnnotationPair = useAnnotationStore((s) => s.runAnnotationPair);
  const selectAnnotateBase = useAnnotationStore((s) => s.selectAnnotateBase);
  const selectAnnotateTarget = useAnnotationStore((s) => s.selectAnnotateTarget);

  const openFileDiff = useDiffStore((s) => s.openFileDiff);
  const openComposer = useTaskStore((s) => s.openComposer);
  const openPrDraft = useTaskStore((s) => s.openPrDraft);
  const openVisualReport = useTaskStore((s) => s.openVisualReport);

  if (!repo) return null;
  if (isNoGitCommitsRepo(repo)) {
    return (
      <NoGitCommitsNotice
        workspaceLabel={repo.dshWorkspaceTitle || repo.repoName}
        viewLabel="红框批注"
      />
    );
  }

  return (
    <Suspense
      fallback={
        <div className="flex-1 flex flex-col items-center justify-center gap-3">
          <div className="bl-spinner" />
          <span className="text-xs" style={{ color: 'var(--muted)' }}>
            正在加载红框批注视图…
          </span>
        </div>
      }
    >
      <LazyAiAnnotator
        branches={repo.branches}
        baseRef={compareBaseRef}
        targetRef={compareTargetRef}
        route={route}
        onRouteChange={applyRoute}
        compareTargets={compareTargets}
        changeSummary={changeSummary}
        result={annotation}
        loading={annotating}
        progressText={annotateProgress}
        error={annotateError}
        onBaseChange={selectAnnotateBase}
        onTargetChange={selectAnnotateTarget}
        onRunAnnotate={(force) => {
          if (compareBaseRef && compareTargetRef) {
            void runAnnotationPair(compareBaseRef, compareTargetRef, force, route);
          }
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenFileDiff={(base, target, file) => void openFileDiff(base, target, file)}
        onBackToLiveCompare={() => {
          if (compareBaseRef && compareTargetRef) {
            void enterCompare(compareBaseRef, compareTargetRef, true);
          } else {
            setMode('compare');
          }
        }}
        onBackToTree={() => setMode('tree')}
        onDispatchToCodex={(regions, ann) => {
          const target =
            ann.targetRef && ann.targetRef !== '__working__'
              ? ann.targetRef
              : repo.baseBranch;
          openComposer({
            sourceRef: target,
            annotationCacheKey: ann.cacheKey,
            regions,
            route: ann.route,
            viewport: ann.viewport,
            compareWith: ann.baseRef !== target ? ann.baseRef : undefined,
          });
        }}
        onOpenVisualReport={openVisualReport}
        onOpenPrDraft={openPrDraft}
        onOpenBackendDiff={openBackendDiff}
      />
    </Suspense>
  );
};

export const ChronicleStageContainer: React.FC = () => {
  const repo = useRepoStore((s) => s.repo);
  if (!repo) return null;

  return (
    <Suspense
      fallback={
        <div className="flex-1 flex flex-col items-center justify-center gap-3">
          <div className="bl-spinner" />
          <span className="text-xs" style={{ color: 'var(--muted)' }}>
            正在加载开发历程图谱…
          </span>
        </div>
      }
    >
      <LazyChronicleStage />
    </Suspense>
  );
};
