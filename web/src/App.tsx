import React, { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { api, subscribeEvents } from './api';
import type {
  AiConfigInput,
  AnnotationResult,
  AppConfigResponse,
  BranchAnalysis,
  BranchDiffResponse,
  BranchNode,
  CompareTarget,
  PreviewInstance,
  RepoOverrideConfig,
  RepoTreeResponse,
} from './types';
import {
  TopBar,
  VIEWPORT_PRESETS,
  type ViewportPreset,
  type VisualStyle,
  type WorkspaceMode,
} from './components/TopBar';
import { BranchTree } from './components/BranchTree';
import { CompareStage } from './components/CompareStage';
import { AiAnnotator } from './components/AiAnnotator';
import { DiffModal } from './components/DiffModal';
import { LogDrawer } from './components/LogDrawer';
import { SettingsModal } from './components/SettingsModal';
import { AmbientBackdrop } from './components/AmbientBackdrop';

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined' && localStorage.getItem('branch-lens-theme') === 'dark') {
      return 'dark';
    }
    return 'light';
  });

  // 默认展示全新「苹果液态玻璃 3D」版本，随时可一键切回保留的「图纸」版本
  const [visualStyle, setVisualStyle] = useState<VisualStyle>(() => {
    if (typeof window !== 'undefined' && localStorage.getItem('branch-lens-style') === 'sheet') {
      return 'sheet';
    }
    return 'glass';
  });

  const [config, setConfig] = useState<AppConfigResponse | null>(null);
  const [repo, setRepo] = useState<RepoTreeResponse | null>(null);
  const [booting, setBooting] = useState(true);
  const [instances, setInstances] = useState<Record<string, PreviewInstance>>({});
  // 默认主界面就是全屏居中分支树
  const [mode, setMode] = useState<WorkspaceMode>('tree');
  const [route, setRoute] = useState('/');
  const [viewport, setViewport] = useState<ViewportPreset>(VIEWPORT_PRESETS[0]);

  const [compareBaseRef, setCompareBaseRef] = useState<string | null>(null);
  const [compareTargetRef, setCompareTargetRef] = useState<string | null>(null);
  const [compareTargets, setCompareTargets] = useState<CompareTarget[]>([]);
  const [hasSavedSession, setHasSavedSession] = useState(false);

  const [annotation, setAnnotation] = useState<AnnotationResult | null>(null);
  const [annotating, setAnnotating] = useState(false);
  const [annotateProgress, setAnnotateProgress] = useState('');
  const [annotateError, setAnnotateError] = useState<string | null>(null);

  const [batchSnapshotting, setBatchSnapshotting] = useState(false);
  const [snapshottingRef, setSnapshottingRef] = useState<string | null>(null);
  const [snapshotProgress, setSnapshotProgress] = useState('');

  const [batchAnalyzing, setBatchAnalyzing] = useState(false);
  const [analyzingRefs, setAnalyzingRefs] = useState<Record<string, boolean>>({});
  const [analysisProgress, setAnalysisProgress] = useState('');

  const [logOpen, setLogOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [initRepoInput, setInitRepoInput] = useState('');

  const [diffOpen, setDiffOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffData, setDiffData] = useState<BranchDiffResponse | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [diffPair, setDiffPair] = useState<{ base: string; target: string } | null>(null);

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('branch-lens-theme', theme);
  }, [theme]);

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-style', visualStyle);
    localStorage.setItem('branch-lens-style', visualStyle);
  }, [visualStyle]);

  const loadRepoTree = useCallback(async (forceRefresh = false) => {
    setRefreshing(true);
    setGlobalError(null);
    try {
      const tree = await api.getRepoTree(forceRefresh);
      setRepo(tree);
      setInstances(tree.instances || {});
      // 默认把主干预选为 A 原版，用户再点任意 1 个分支即可成对开启对比（也可点掉重选任意两分支）
      setCompareBaseRef((prev) =>
        prev && (tree.branches.some((b) => b.ref === prev) || tree.trunkCommits?.some((c) => c.sha === prev))
          ? prev
          : tree.baseBranch,
      );
      setCompareTargetRef((prev) =>
        prev && (tree.branches.some((b) => b.ref === prev) || tree.trunkCommits?.some((c) => c.sha === prev))
          ? prev
          : null,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes('尚未选择')) {
        setGlobalError(message);
      }
    } finally {
      setRefreshing(false);
    }
  }, []);

  const loadInitial = useCallback(async () => {
    try {
      const cfg = await api.getConfig();
      setConfig(cfg);
      if (cfg.repoConfig?.defaultRoute) {
        setRoute(cfg.repoConfig.defaultRoute);
      }
      if (cfg.activeRepoPath) {
        await loadRepoTree();
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBooting(false);
    }
  }, [loadRepoTree]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  useEffect(() => {
    return subscribeEvents((ev) => {
      if (ev.type === 'instance:update' && ev.data && typeof ev.data === 'object') {
        const inst = ev.data as PreviewInstance;
        setInstances((prev) => ({ ...prev, [inst.ref]: inst }));
      } else if (ev.type === 'instance:log' && ev.data && typeof ev.data === 'object') {
        const { ref, line } = ev.data as { ref: string; line: string };
        setInstances((prev) => {
          const cur = prev[ref];
          if (!cur) return prev;
          return {
            ...prev,
            [ref]: { ...cur, logs: [...cur.logs.slice(-249), line] },
          };
        });
      } else if (ev.type === 'ai:progress' && ev.data && typeof ev.data === 'object') {
        const { message } = ev.data as { message?: string };
        if (message) setAnnotateProgress(message);
      } else if (ev.type === 'snapshot:update' && ev.data && typeof ev.data === 'object') {
        const { ref, thumbnailUrl, message } = ev.data as {
          ref?: string;
          thumbnailUrl?: string;
          message?: string;
        };
        if (message) setSnapshotProgress(message);
        if (ref && thumbnailUrl) {
          setRepo((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              branches: prev.branches.map((b) =>
                b.ref === ref ? { ...b, thumbnailUrl } : b,
              ),
            };
          });
        }
      } else if (ev.type === 'analysis:update' && ev.data && typeof ev.data === 'object') {
        const { ref, status, analysis, message } = ev.data as {
          ref?: string;
          status?: 'analyzing' | 'ok' | 'error';
          analysis?: BranchAnalysis;
          message?: string;
        };
        if (message !== undefined) setAnalysisProgress(message);
        if (ref) {
          setAnalyzingRefs((prev) => {
            const next = { ...prev };
            if (status === 'analyzing') next[ref] = true;
            else delete next[ref];
            return next;
          });
        }
        if (ref && analysis) {
          setRepo((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              branches: prev.branches.map((b) =>
                b.ref === ref ? { ...b, aiAnalysis: analysis, aiSummary: analysis.summary } : b,
              ),
            };
          });
        }
      } else if (ev.type === 'repo:update') {
        if (ev.data && typeof ev.data === 'object' && 'branches' in ev.data) {
          const nextTree = ev.data as RepoTreeResponse;
          setRepo(nextTree);
          setInstances(nextTree.instances || {});
        } else {
          void loadRepoTree();
        }
      }
    });
  }, [loadRepoTree]);

  const handleSelectRepo = async (repoPath: string) => {
    setGlobalError(null);
    setBatchSnapshotting(false);
    setSnapshotProgress('');
    setBatchAnalyzing(false);
    setAnalyzingRefs({});
    setAnalysisProgress('');
    const tree = await api.selectRepo(repoPath);
    setRepo(tree);
    setInstances(tree.instances || {});
    setCompareBaseRef(tree.baseBranch);
    setCompareTargetRef(null);
    setAnnotation(null);
    setMode('tree');
    const cfg = await api.getConfig();
    setConfig(cfg);
  };

  const handleAnalyzeBranch = useCallback(async (ref: string, forceRefresh = false) => {
    setAnalyzingRefs((prev) => ({ ...prev, [ref]: true }));
    setAnalysisProgress(`正在用 AI 分析分支 ${ref} 与前置版本的差别…`);
    try {
      const results = await api.analyzeBranches({ refs: [ref], forceRefresh });
      const item = results[0];
      if (item) {
        setRepo((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            branches: prev.branches.map((b) =>
              b.ref === ref ? { ...b, aiAnalysis: item, aiSummary: item.summary } : b,
            ),
          };
        });
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      setAnalyzingRefs((prev) => {
        const next = { ...prev };
        delete next[ref];
        return next;
      });
      setTimeout(() => setAnalysisProgress(''), 2500);
    }
  }, []);

  const handleAnalyzeAllBranches = useCallback(async (forceRefresh = false) => {
    if (!repo) return;
    const targets = repo.branches.filter((b) => !b.isBase).map((b) => b.ref);
    if (targets.length === 0) return;
    setBatchAnalyzing(true);
    setAnalysisProgress(`正在分析 ${targets.length} 个分支与前置版本的差别…`);
    try {
      await api.analyzeBranches({ refs: targets, forceRefresh });
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchAnalyzing(false);
      setTimeout(() => setAnalysisProgress(''), 3000);
    }
  }, [repo]);

  const handleToggleAutoAnalyze = async () => {
    if (!config) return;
    const next = !config.ai.autoAnalyzeNewBranches;
    const updated = await api.updateConfig({
      ai: {
        provider: config.ai.provider,
        baseUrl: config.ai.baseUrl,
        model: config.ai.model,
        autoAnalyzeNewBranches: next,
      },
    });
    setConfig(updated);
    if (next && repo) {
      void loadRepoTree();
    }
  };

  const ensureStart = useCallback(
    async (ref: string, shaOverride?: string, labelOverride?: string) => {
      const node = repo?.branches.find((b) => b.ref === ref);
      try {
        const inst = await api.startInstance({
          ref,
          sha: shaOverride ?? node?.sha,
          label: labelOverride ?? node?.label ?? ref,
        });
        setInstances((prev) => ({ ...prev, [inst.ref]: inst }));
      } catch (err) {
        setGlobalError(err instanceof Error ? err.message : String(err));
      }
    },
    [repo],
  );

  // 在全屏分支树上点选两个节点（A & B）
  const handleTogglePick = (ref: string) => {
    if (compareBaseRef === ref) {
      setCompareBaseRef(null);
      return;
    }
    if (compareTargetRef === ref) {
      setCompareTargetRef(null);
      return;
    }
    if (!compareBaseRef) {
      setCompareBaseRef(ref);
    } else if (!compareTargetRef) {
      setCompareTargetRef(ref);
    } else {
      // A 与 B 都已选时，点第三个节点直接替换 B
      setCompareTargetRef(ref);
    }
  };

  const resolveTargetsForPair = useCallback(async (base: string, target: string, autoJump = true): Promise<string> => {
    try {
      const res = await api.getCompareTargets(base, target);
      setCompareTargets(res.targets || []);
      setHasSavedSession(!!res.hasSavedSession);
      if (autoJump && res.recommendedRoute) {
        setRoute(res.recommendedRoute);
        return res.recommendedRoute;
      }
      return route;
    } catch {
      return route;
    }
  }, [route]);

  const runAnnotationPair = useCallback(
    async (baseRef: string, targetRef: string, forceRefresh = false, routeOverride?: string) => {
      const activeRoute = routeOverride ?? route;
      setMode('annotate');
      setAnnotating(true);
      setAnnotateError(null);
      setAnnotateProgress('正在准备原版与目标分支预览服务…');
      try {
        const res = await api.runAnnotation({
          baseRef,
          targetRef,
          route: activeRoute,
          width: viewport.width,
          height: viewport.height,
          forceRefresh,
        });
        setAnnotation(res);
        setRepo((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            branches: prev.branches.map((b) =>
              b.ref === targetRef
                ? { ...b, thumbnailUrl: res.targetImageUrl, aiSummary: b.aiAnalysis?.summary || res.summary }
                : b.ref === baseRef
                  ? { ...b, thumbnailUrl: b.thumbnailUrl || res.baseImageUrl }
                  : b,
            ),
          };
        });
      } catch (err) {
        setAnnotateError(err instanceof Error ? err.message : String(err));
      } finally {
        setAnnotating(false);
        setAnnotateProgress('');
      }
    },
    [route, viewport],
  );

  const handleEnterCompare = async (baseOverride?: string, targetOverride?: string) => {
    const base = baseOverride ?? compareBaseRef;
    const target = targetOverride ?? compareTargetRef;
    if (!base || !target) return;
    setCompareBaseRef(base);
    setCompareTargetRef(target);
    setMode('compare');
    await Promise.all([
      resolveTargetsForPair(base, target, true),
      ensureStart(base),
      ensureStart(target),
    ]);
  };

  const handleEnterAnnotate = async (baseOverride?: string, targetOverride?: string) => {
    const base = baseOverride ?? compareBaseRef;
    const target = targetOverride ?? compareTargetRef;
    if (!base || !target) return;
    setCompareBaseRef(base);
    setCompareTargetRef(target);
    const bestRoute = await resolveTargetsForPair(base, target, true);
    await runAnnotationPair(base, target, false, bestRoute);
  };

  const handleQuickCompareWithBase = async (branch: BranchNode, openAnnotate = false) => {
    if (!repo) return;
    // 若分支已并入主干或有明确前置对比版本，优先对比其前置版本以直接呈现改动差异
    const base =
      branch.aiAnalysis?.comparedToRef && branch.aiAnalysis.comparedToRef !== branch.ref
        ? branch.aiAnalysis.comparedToRef
        : repo.baseBranch;
    if (openAnnotate) {
      await handleEnterAnnotate(base, branch.ref);
    } else {
      await handleEnterCompare(base, branch.ref);
    }
  };

  const handleSelectBase = async (ref: string) => {
    setCompareBaseRef(ref);
    await ensureStart(ref);
    if (compareTargetRef) {
      void resolveTargetsForPair(ref, compareTargetRef, true);
    }
  };

  const handleSelectTarget = async (ref: string) => {
    setCompareTargetRef(ref);
    await ensureStart(ref);
    if (compareBaseRef) {
      void resolveTargetsForPair(compareBaseRef, ref, true);
    }
  };

  const handleStopBranch = async (ref: string) => {
    try {
      await api.stopInstance({ ref });
      setInstances(await api.getInstances());
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStopAll = async () => {
    try {
      await api.stopInstance({ all: true });
      setInstances(await api.getInstances());
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCleanWorktrees = async () => {
    setCleaning(true);
    try {
      await api.cleanWorktrees();
      setInstances(await api.getInstances());
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      setCleaning(false);
    }
  };

  const handleBatchSnapshot = async () => {
    if (!repo) return;
    setBatchSnapshotting(true);
    setSnapshotProgress('正在依次抓取各分支缩略图…');
    try {
      await api.batchSnapshots({
        refs: repo.branches.map((b) => b.ref),
        route,
        width: viewport.width,
        height: viewport.height,
      });
      await loadRepoTree();
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchSnapshotting(false);
      setTimeout(() => setSnapshotProgress(''), 3000);
    }
  };

  const handleSnapshotSingle = async (ref: string) => {
    if (!repo) return;
    setSnapshottingRef(ref);
    setSnapshotProgress(`正在抓取分支 ${ref} 的页面缩略图…`);
    try {
      await api.batchSnapshots({
        refs: [ref],
        route,
        width: viewport.width,
        height: viewport.height,
      });
      await loadRepoTree();
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSnapshottingRef(null);
      setTimeout(() => setSnapshotProgress(''), 2200);
    }
  };

  const handleOpenFileDiff = async (baseRef: string, targetRef: string, filePath?: string) => {
    setDiffOpen(true);
    setDiffLoading(true);
    setDiffError(null);
    setDiffPair({ base: baseRef, target: targetRef });
    try {
      setDiffData(await api.getBranchDiff(baseRef, targetRef, filePath));
    } catch (err) {
      setDiffError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiffLoading(false);
    }
  };

  const handleSaveSettings = async (payload: {
    ai?: AiConfigInput;
    repoConfig?: RepoOverrideConfig;
  }) => {
    const updated = await api.updateConfig(payload);
    setConfig(updated);
    if (repo) await loadRepoTree();
  };

  const handleModeChange = (next: WorkspaceMode) => {
    if (next === 'compare') {
      if (compareBaseRef && compareTargetRef) {
        void handleEnterCompare(compareBaseRef, compareTargetRef);
        return;
      }
      if (compareBaseRef) {
        void ensureStart(compareBaseRef);
      }
    }
    setMode(next);
  };

  const handleRouteApply = (nextRoute: string) => {
    setRoute(nextRoute);
    if (mode === 'annotate' && compareBaseRef && compareTargetRef) {
      void runAnnotationPair(compareBaseRef, compareTargetRef, false, nextRoute);
    }
  };

  const handleClearSession = async () => {
    await api.clearRepoSession();
    setHasSavedSession(false);
  };

  return (
    <div className="bl-root h-screen w-screen flex flex-col overflow-hidden">
      <AmbientBackdrop active={visualStyle === 'glass'} />
      <TopBar
        repo={repo}
        config={config}
        mode={mode}
        onModeChange={handleModeChange}
        route={route}
        onRouteApply={handleRouteApply}
        instances={instances}
        logOpen={logOpen}
        onToggleLogs={() => setLogOpen((v) => !v)}
        onOpenSettings={() => setSettingsOpen(true)}
        onRefreshRepo={() => void loadRepoTree(true)}
        onSelectRepo={handleSelectRepo}
        refreshing={refreshing}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
        visualStyle={visualStyle}
        onToggleStyle={() => setVisualStyle((s) => (s === 'glass' ? 'sheet' : 'glass'))}
        annotationCount={annotation?.regions.length ?? 0}
      />

      {globalError && (
        <div
          className="px-6 py-2 text-xs flex items-center justify-between gap-3 shrink-0"
          style={{
            borderBottom: '1px solid var(--accent)',
            color: 'var(--accent)',
            background: 'var(--accent-soft)',
          }}
        >
          <span>■ {globalError}</span>
          <button type="button" onClick={() => setGlobalError(null)} className="mono">
            ×
          </button>
        </div>
      )}

      {booting ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 relative z-10">
          <div className="bl-spinner" />
          <span className="text-[13.5px] font-medium" style={{ color: 'var(--muted)' }}>
            正在读取分支树…
          </span>
        </div>
      ) : !repo ? (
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
                if (initRepoInput.trim()) void handleSelectRepo(initRepoInput.trim());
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
                      onClick={() => void handleSelectRepo(item.path)}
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
      ) : (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden relative z-10">
          {mode === 'tree' && (
            <BranchTree
              repoName={repo.repoName}
              visualStyle={visualStyle}
              branches={repo.branches}
              trunkCommits={repo.trunkCommits}
              baseBranch={repo.baseBranch}
              instances={instances}
              selectedA={compareBaseRef}
              selectedB={compareTargetRef}
              onTogglePick={handleTogglePick}
              onClearSelection={() => {
                setCompareBaseRef(null);
                setCompareTargetRef(null);
              }}
              onSwapSelection={() => {
                const a = compareBaseRef;
                const b = compareTargetRef;
                setCompareBaseRef(b);
                setCompareTargetRef(a);
              }}
              onEnterCompare={() => void handleEnterCompare()}
              onEnterAnnotate={() => void handleEnterAnnotate()}
              onQuickCompareWithBase={(branch, openAnnotate) =>
                void handleQuickCompareWithBase(branch, openAnnotate)
              }
              onComparePair={(base, target) => void handleEnterCompare(base, target)}
              onOpenFileDiff={(base, target, file) => void handleOpenFileDiff(base, target, file)}
              onBatchSnapshot={() => void handleBatchSnapshot()}
              onSnapshotSingle={(ref) => void handleSnapshotSingle(ref)}
              snapshottingRef={snapshottingRef}
              batchSnapshotting={batchSnapshotting}
              snapshotProgress={snapshotProgress}
              aiHasKey={!!config?.ai.hasApiKey}
              aiModel={config?.ai.model || 'gemini-2.5-flash'}
              autoAnalyze={config?.ai.autoAnalyzeNewBranches !== false}
              onToggleAutoAnalyze={() => void handleToggleAutoAnalyze()}
              analyzingRefs={analyzingRefs}
              batchAnalyzing={batchAnalyzing}
              analysisProgress={analysisProgress}
              onAnalyzeBranch={(ref, force) => void handleAnalyzeBranch(ref, force)}
              onAnalyzeAll={(force) => void handleAnalyzeAllBranches(force)}
              onCleanWorktrees={() => void handleCleanWorktrees()}
              cleaning={cleaning}
            />
          )}

          {mode === 'compare' && (
            <CompareStage
              branches={repo.branches}
              instances={instances}
              baseRef={compareBaseRef}
              targetRef={compareTargetRef}
              route={route}
              onRouteChange={handleRouteApply}
              compareTargets={compareTargets}
              hasSavedSession={hasSavedSession}
              onSessionSaved={() => setHasSavedSession(true)}
              onClearSession={() => void handleClearSession()}
              viewport={viewport}
              onViewportChange={setViewport}
              onBaseChange={(ref) => void handleSelectBase(ref)}
              onTargetChange={(ref) => void handleSelectTarget(ref)}
              onSwap={() => {
                const a = compareBaseRef;
                const b = compareTargetRef;
                setCompareBaseRef(b);
                setCompareTargetRef(a);
              }}
              onRetryStart={(ref) => void ensureStart(ref)}
              onGoAnnotate={() => {
                if (compareBaseRef && compareTargetRef) {
                  void runAnnotationPair(compareBaseRef, compareTargetRef, false, route);
                }
              }}
              onBackToTree={() => setMode('tree')}
              onOpenLogs={() => setLogOpen(true)}
            />
          )}

          {mode === 'annotate' && (
            <AiAnnotator
              branches={repo.branches}
              baseRef={compareBaseRef}
              targetRef={compareTargetRef}
              route={route}
              onRouteChange={handleRouteApply}
              compareTargets={compareTargets}
              result={annotation}
              loading={annotating}
              progressText={annotateProgress}
              error={annotateError}
              onBaseChange={(newBase) => {
                setCompareBaseRef(newBase);
                if (newBase && compareTargetRef) {
                  void resolveTargetsForPair(newBase, compareTargetRef, true).then((r) =>
                    runAnnotationPair(newBase, compareTargetRef, false, r),
                  );
                }
              }}
              onTargetChange={(newTarget) => {
                setCompareTargetRef(newTarget);
                if (compareBaseRef && newTarget) {
                  void resolveTargetsForPair(compareBaseRef, newTarget, true).then((r) =>
                    runAnnotationPair(compareBaseRef, newTarget, false, r),
                  );
                }
              }}
              onRunAnnotate={(force) => {
                if (compareBaseRef && compareTargetRef) {
                  void runAnnotationPair(compareBaseRef, compareTargetRef, force, route);
                }
              }}
              onOpenSettings={() => setSettingsOpen(true)}
              onOpenFileDiff={(base, target, file) => void handleOpenFileDiff(base, target, file)}
              onBackToLiveCompare={() => {
                if (compareBaseRef && compareTargetRef) {
                  void handleEnterCompare(compareBaseRef, compareTargetRef);
                } else {
                  setMode('compare');
                }
              }}
              onBackToTree={() => setMode('tree')}
            />
          )}

          <LogDrawer
            open={logOpen}
            instances={instances}
            onClose={() => setLogOpen(false)}
            onStopInstance={(ref) => void handleStopBranch(ref)}
            onStopAll={() => void handleStopAll()}
          />
        </div>
      )}

      <DiffModal
        open={diffOpen}
        loading={diffLoading}
        diff={diffData}
        error={diffError}
        onSelectFile={(filePath) => {
          if (diffPair) void handleOpenFileDiff(diffPair.base, diffPair.target, filePath);
        }}
        onClose={() => setDiffOpen(false)}
      />

      <SettingsModal
        open={settingsOpen}
        config={config}
        onSave={handleSaveSettings}
        onCleanWorktrees={handleCleanWorktrees}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
