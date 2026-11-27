import React, { Suspense, useCallback, useMemo } from 'react';
import { api } from '../api';
import { BranchTree } from '../features/tree/BranchTree';
import { CompareStage } from '../features/compare/CompareStage';

const LazyAiAnnotator = React.lazy(() =>
  import('../features/annotate/AiAnnotator').then((m) => ({ default: m.AiAnnotator })),
);
const LazyChronicleStage = React.lazy(() =>
  import('../features/chronicle/ChronicleStage').then((m) => ({ default: m.ChronicleStage })),
);
import {
  useAnalysisStore,
  useAnnotationStore,
  useCompareStore,
  useDiffStore,
  useRepoStore,
  useSnapshotStore,
  useTaskStore,
  useUiStore,
} from '../stores';

export const EmptyRepoView: React.FC = () => {
  const config = useRepoStore((s) => s.config);
  const selectRepo = useRepoStore((s) => s.selectRepo);
  const initRepoInput = useUiStore((s) => s.initRepoInput);
  const setInitRepoInput = useUiStore((s) => s.setInitRepoInput);

  return (
    <div className="flex-1 flex items-center justify-center p-8 relative z-10">
      <div className="bl-empty-card w-full max-w-lg">
        <div className="caps mb-2">BRANCHLENS · 前端多分支视觉校图工作台</div>
        <h1 className="text-[32px] font-semibold tracking-tight leading-tight">
          打开一个前端仓库
        </h1>
        <p className="text-xs leading-relaxed mt-3 mb-6" style={{ color: 'var(--muted)' }}>
          输入本地 Vite Git 仓库绝对路径，即可在居中分支树中挑选任意两个版本开启全屏对比与红框批注。
        </p>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (initRepoInput.trim()) void selectRepo(initRepoInput.trim());
          }}
          className="flex items-end gap-3 mb-8"
        >
          <input
            type="text"
            value={initRepoInput}
            onChange={(e) => setInitRepoInput(e.target.value)}
            placeholder="/Users/you/my-vite-app"
            className="sheet-input flex-1 h-9 text-xs mono"
          />
          <button
            type="submit"
            disabled={!initRepoInput.trim()}
            className="sheet-btn sheet-btn-primary"
          >
            打开 →
          </button>
        </form>

        {config && config.recentRepos.length > 0 && (
          <div>
            <div className="caps mb-2">最近打开</div>
            <div style={{ borderTop: '1px solid var(--hair)' }}>
              {config.recentRepos.slice(0, 5).map((item, idx) => (
                <button
                  key={item.path}
                  type="button"
                  onClick={() => void selectRepo(item.path)}
                  className="w-full text-left py-2.5 flex items-baseline justify-between gap-4 group"
                  style={{ borderBottom: '1px solid var(--hair)' }}
                >
                  <div className="flex items-baseline gap-3 min-w-0">
                    <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span className="text-sm font-medium group-hover:underline underline-offset-4 truncate">
                      {item.name}
                    </span>
                  </div>
                  <span
                    className="mono text-[11px] truncate max-w-[240px]"
                    style={{ color: 'var(--faint)' }}
                  >
                    {item.path}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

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

export const CompareStageContainer: React.FC = () => {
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

  const handleToggleMockAuth = useCallback(
    async (next: boolean) => {
      await saveSettings({ repoConfig: { auth: { mockAuthEnabled: next } } });
      setMockAuthEnabled(next);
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
        await resolveTargetsForPair(compareBaseRef, compareTargetRef, false);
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

  const canAutoLogin = Boolean(config?.repoConfig?.auth?.autoLogin?.url?.trim());

  return (
    <CompareStage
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

  if (!repo) return null;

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
            void enterCompare(compareBaseRef, compareTargetRef);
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
