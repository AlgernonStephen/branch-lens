import React, { useCallback, useEffect, useState } from 'react';
import { api, subscribeEvents } from './api';
import type {
  AiConfigInput,
  AnnotationResult,
  AppConfigResponse,
  BranchDiffResponse,
  BranchNode,
  PreviewInstance,
  RepoOverrideConfig,
  RepoTreeResponse,
} from './types';
import { TopBar, VIEWPORT_PRESETS, type ViewportPreset, type WorkspaceMode } from './components/TopBar';
import { BranchTree } from './components/BranchTree';
import { CompareStage } from './components/CompareStage';
import { AiAnnotator } from './components/AiAnnotator';
import { GalleryView } from './components/GalleryView';
import { DiffModal } from './components/DiffModal';
import { LogDrawer } from './components/LogDrawer';
import { SettingsModal } from './components/SettingsModal';

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined' && localStorage.getItem('branch-lens-theme') === 'dark') {
      return 'dark';
    }
    return 'light';
  });

  const [config, setConfig] = useState<AppConfigResponse | null>(null);
  const [repo, setRepo] = useState<RepoTreeResponse | null>(null);
  const [instances, setInstances] = useState<Record<string, PreviewInstance>>({});
  const [mode, setMode] = useState<WorkspaceMode>('compare');
  const [route, setRoute] = useState('/');
  const [viewport, setViewport] = useState<ViewportPreset>(VIEWPORT_PRESETS[0]);

  const [compareBaseRef, setCompareBaseRef] = useState<string | null>(null);
  const [compareTargetRef, setCompareTargetRef] = useState<string | null>(null);
  const [useMergeBaseDefault, setUseMergeBaseDefault] = useState(false);

  const [annotation, setAnnotation] = useState<AnnotationResult | null>(null);
  const [annotating, setAnnotating] = useState(false);
  const [annotateProgress, setAnnotateProgress] = useState('');
  const [annotateError, setAnnotateError] = useState<string | null>(null);

  const [batchSnapshotting, setBatchSnapshotting] = useState(false);
  const [snapshotProgress, setSnapshotProgress] = useState('');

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

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('branch-lens-theme', theme);
  }, [theme]);

  const loadRepoTree = useCallback(async () => {
    setRefreshing(true);
    setGlobalError(null);
    try {
      const tree = await api.getRepoTree();
      setRepo(tree);
      setInstances(tree.instances || {});
      setCompareBaseRef((prev) =>
        prev && tree.branches.some((b) => b.ref === prev) ? prev : tree.baseBranch,
      );
      setCompareTargetRef((prev) => {
        if (prev && tree.branches.some((b) => b.ref === prev)) return prev;
        const nonBase = tree.branches.find((b) => !b.isBase && !b.isWorkingTree);
        return nonBase?.ref ?? tree.branches[0]?.ref ?? null;
      });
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
      } else if (ev.type === 'repo:update') {
        void loadRepoTree();
      }
    });
  }, [loadRepoTree]);

  const handleSelectRepo = async (repoPath: string) => {
    setGlobalError(null);
    const tree = await api.selectRepo(repoPath);
    setRepo(tree);
    setInstances(tree.instances || {});
    setCompareBaseRef(tree.baseBranch);
    const firstFeature = tree.branches.find((b) => !b.isBase && !b.isWorkingTree);
    setCompareTargetRef(firstFeature?.ref ?? tree.branches[0]?.ref ?? null);
    setAnnotation(null);
    const cfg = await api.getConfig();
    setConfig(cfg);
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

  const runAnnotationPair = useCallback(
    async (baseRef: string, targetRef: string, forceRefresh = false) => {
      setMode('annotate');
      setAnnotating(true);
      setAnnotateError(null);
      setAnnotateProgress('正在准备原版与目标分支预览服务…');
      try {
        const res = await api.runAnnotation({
          baseRef,
          targetRef,
          route,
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
                ? { ...b, thumbnailUrl: res.targetImageUrl, aiSummary: res.summary }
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

  const handleQuickCompareOriginal = async (branch: BranchNode, openAnnotate = false) => {
    if (!repo) return;
    let baseToUse = repo.baseBranch;
    if (useMergeBaseDefault && branch.mergeBaseSha && !branch.isBase) {
      baseToUse = branch.mergeBaseSha;
    }
    if (branch.isBase) {
      setCompareBaseRef(branch.ref);
      await ensureStart(branch.ref);
      if (mode === 'gallery') setMode('compare');
      return;
    }

    setCompareBaseRef(baseToUse);
    setCompareTargetRef(branch.ref);

    if (openAnnotate || mode === 'annotate') {
      await runAnnotationPair(baseToUse, branch.ref, false);
    } else {
      setMode('compare');
      await Promise.all([
        ensureStart(
          baseToUse,
          baseToUse === branch.mergeBaseSha ? branch.mergeBaseSha : undefined,
          baseToUse === branch.mergeBaseSha
            ? `分叉原点 (${branch.mergeBaseShortSha || baseToUse.slice(0, 7)})`
            : undefined,
        ),
        ensureStart(branch.ref),
      ]);
    }
  };

  const handleSelectBase = async (ref: string) => {
    setCompareBaseRef(ref);
    await ensureStart(ref);
  };

  const handleSelectTarget = async (ref: string) => {
    setCompareTargetRef(ref);
    await ensureStart(ref);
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

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden" style={{ background: 'var(--bg)', color: 'var(--ink)' }}>
      <TopBar
        repo={repo}
        config={config}
        mode={mode}
        onModeChange={setMode}
        route={route}
        onRouteApply={setRoute}
        instances={instances}
        logOpen={logOpen}
        onToggleLogs={() => setLogOpen((v) => !v)}
        onOpenSettings={() => setSettingsOpen(true)}
        onRefreshRepo={() => void loadRepoTree()}
        onSelectRepo={handleSelectRepo}
        refreshing={refreshing}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
        annotationCount={annotation?.regions.length ?? 0}
      />

      {globalError && (
        <div
          className="px-5 py-2 text-xs flex items-center justify-between gap-3 shrink-0"
          style={{ borderBottom: '1px solid var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }}
        >
          <span>■ {globalError}</span>
          <button type="button" onClick={() => setGlobalError(null)} className="mono">
            ×
          </button>
        </div>
      )}

      {!repo ? (
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="w-full max-w-lg py-10" style={{ borderTop: '2px solid var(--rule)' }}>
            <div className="caps mb-2">BRANCHLENS · 前端多分支视觉校图工作台</div>
            <h1 className="text-[36px] font-extralight tracking-tight leading-tight">
              打开一个前端仓库。
            </h1>
            <p className="text-xs leading-relaxed mt-3 mb-6" style={{ color: 'var(--muted)' }}>
              输入本地 Vite Git 仓库绝对路径，即可按竖向分支树浏览所有前端版本、双屏实时对比并用红框标注视觉改动。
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
              <button type="submit" disabled={!initRepoInput.trim()} className="sheet-btn sheet-btn-primary">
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
                      <span className="mono text-[11px] truncate max-w-[240px]" style={{ color: 'var(--faint)' }}>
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
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 flex overflow-hidden">
            <BranchTree
              branches={repo.branches}
              trunkCommits={repo.trunkCommits}
              baseBranch={repo.baseBranch}
              instances={instances}
              compareBaseRef={compareBaseRef}
              compareTargetRef={compareTargetRef}
              useMergeBaseDefault={useMergeBaseDefault}
              onToggleMergeBaseDefault={setUseMergeBaseDefault}
              onQuickCompareOriginal={(branch, openAnnotate) =>
                void handleQuickCompareOriginal(branch, openAnnotate)
              }
              onSelectAsBase={(ref) => void handleSelectBase(ref)}
              onStopBranch={(ref) => void handleStopBranch(ref)}
              onOpenFileDiff={(base, target, file) => void handleOpenFileDiff(base, target, file)}
              onCleanWorktrees={() => void handleCleanWorktrees()}
              cleaning={cleaning}
            />

            {mode === 'compare' && (
              <CompareStage
                branches={repo.branches}
                instances={instances}
                baseRef={compareBaseRef}
                targetRef={compareTargetRef}
                route={route}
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
                    void runAnnotationPair(compareBaseRef, compareTargetRef, false);
                  }
                }}
                onOpenLogs={() => setLogOpen(true)}
              />
            )}

            {mode === 'annotate' && (
              <AiAnnotator
                branches={repo.branches}
                baseRef={compareBaseRef}
                targetRef={compareTargetRef}
                route={route}
                result={annotation}
                loading={annotating}
                progressText={annotateProgress}
                error={annotateError}
                onBaseChange={setCompareBaseRef}
                onTargetChange={setCompareTargetRef}
                onRunAnnotate={(force) => {
                  if (compareBaseRef && compareTargetRef) {
                    void runAnnotationPair(compareBaseRef, compareTargetRef, force);
                  }
                }}
                onOpenSettings={() => setSettingsOpen(true)}
                onOpenFileDiff={(base, target, file) => void handleOpenFileDiff(base, target, file)}
                onBackToLiveCompare={() => setMode('compare')}
              />
            )}

            {mode === 'gallery' && (
              <GalleryView
                branches={repo.branches}
                instances={instances}
                route={route}
                batchSnapshotting={batchSnapshotting}
                snapshotProgress={snapshotProgress}
                onBatchSnapshot={() => void handleBatchSnapshot()}
                onQuickCompareOriginal={(branch, openAnnotate) =>
                  void handleQuickCompareOriginal(branch, openAnnotate)
                }
              />
            )}
          </div>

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
