import React, { useCallback, useEffect, useState } from 'react';
import { FolderOpen, GitCompareArrows, Sparkles, AlertCircle } from 'lucide-react';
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

  // 空态打开仓库输入
  const [initRepoInput, setInitRepoInput] = useState('');

  // 代码 Diff 弹窗
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffData, setDiffData] = useState<BranchDiffResponse | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [diffPair, setDiffPair] = useState<{ base: string; target: string } | null>(null);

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

  // 订阅后端 SSE 实时事件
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
            [ref]: {
              ...cur,
              logs: [...cur.logs.slice(-249), line],
            },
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
      setAnnotateProgress('正在准备原版与目标分支预览服务...');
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
        // 同步把最新摘要与缩略图写回分支卡片
        setRepo((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            branches: prev.branches.map((b) =>
              b.ref === targetRef
                ? {
                    ...b,
                    thumbnailUrl: res.targetImageUrl,
                    aiSummary: res.summary,
                  }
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
    // 确定“原版”基准：分叉原点 mergeBaseSha 或主干 baseBranch
    let baseToUse = repo.baseBranch;
    if (useMergeBaseDefault && branch.mergeBaseSha && !branch.isBase) {
      baseToUse = branch.mergeBaseSha;
    }
    if (branch.isBase) {
      setCompareBaseRef(branch.ref);
      await ensureStart(branch.ref);
      setMode('compare');
      return;
    }

    setCompareBaseRef(baseToUse);
    setCompareTargetRef(branch.ref);

    if (openAnnotate) {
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
      const latest = await api.getInstances();
      setInstances(latest);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStopAll = async () => {
    try {
      await api.stopInstance({ all: true });
      const latest = await api.getInstances();
      setInstances(latest);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCleanWorktrees = async () => {
    setCleaning(true);
    try {
      await api.cleanWorktrees();
      const latest = await api.getInstances();
      setInstances(latest);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      setCleaning(false);
    }
  };

  const handleBatchSnapshot = async () => {
    if (!repo) return;
    setBatchSnapshotting(true);
    setSnapshotProgress('正在依次启动各分支并抓取页面缩略图...');
    try {
      const refs = repo.branches.map((b) => b.ref);
      await api.batchSnapshots({
        refs,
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
      const res = await api.getBranchDiff(baseRef, targetRef, filePath);
      setDiffData(res);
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
    if (repo) {
      await loadRepoTree();
    }
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-slate-950 text-slate-100 overflow-hidden">
      <TopBar
        repo={repo}
        config={config}
        mode={mode}
        onModeChange={setMode}
        route={route}
        onRouteApply={setRoute}
        viewport={viewport}
        onViewportChange={setViewport}
        instances={instances}
        logOpen={logOpen}
        onToggleLogs={() => setLogOpen((v) => !v)}
        onOpenSettings={() => setSettingsOpen(true)}
        onCleanWorktrees={() => void handleCleanWorktrees()}
        onRefreshRepo={() => void loadRepoTree()}
        onSelectRepo={handleSelectRepo}
        refreshing={refreshing}
        cleaning={cleaning}
      />

      {globalError && (
        <div className="px-4 py-2 bg-rose-950/80 border-b border-rose-500/40 text-xs text-rose-200 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{globalError}</span>
          </div>
          <button
            type="button"
            onClick={() => setGlobalError(null)}
            className="text-rose-300 hover:text-white text-[11px]"
          >
            关闭
          </button>
        </div>
      )}

      {/* 主工作区 */}
      {!repo ? (
        /* 欢迎空态：输入或选择本地前端仓库 */
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-lg rounded-2xl bg-slate-900/80 border border-slate-800 p-8 text-center shadow-2xl">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-indigo-500 via-violet-500 to-fuchsia-500 flex items-center justify-center mb-4 shadow-lg shadow-indigo-500/20">
              <GitCompareArrows className="w-7 h-7 text-white" />
            </div>
            <h1 className="text-lg font-bold text-slate-100 mb-1.5">
              欢迎使用 枝镜 BranchLens
            </h1>
            <p className="text-xs text-slate-400 leading-relaxed mb-6">
              竖向可视化 Git 分支树 · 零侵入多分支实时同屏对比 · AI 自动视觉圈注与一键闪看原版
            </p>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (initRepoInput.trim()) void handleSelectRepo(initRepoInput.trim());
              }}
              className="flex gap-2 mb-5"
            >
              <input
                type="text"
                value={initRepoInput}
                onChange={(e) => setInitRepoInput(e.target.value)}
                placeholder="输入本地前端 Git 仓库绝对路径，例如 /Users/you/my-vite-app"
                className="flex-1 h-10 px-3.5 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
              />
              <button
                type="submit"
                disabled={!initRepoInput.trim()}
                className="h-10 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-semibold text-white flex items-center gap-1.5 shrink-0"
              >
                <FolderOpen className="w-4 h-4" />
                打开项目
              </button>
            </form>

            {config && config.recentRepos.length > 0 && (
              <div className="text-left">
                <div className="text-[11px] text-slate-500 mb-2">最近打开的项目</div>
                <div className="space-y-1.5">
                  {config.recentRepos.slice(0, 5).map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      onClick={() => void handleSelectRepo(item.path)}
                      className="w-full text-left px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 transition-colors flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-200 truncate">
                          {item.name}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500 truncate">
                          {item.path}
                        </div>
                      </div>
                      <Sparkles className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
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
            {/* 左侧：竖向 Git 分支树 */}
            <BranchTree
              branches={repo.branches}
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
              onSelectAsTarget={(ref) => void handleSelectTarget(ref)}
              onStartBranch={(b) => void ensureStart(b.ref)}
              onStopBranch={(ref) => void handleStopBranch(ref)}
              onOpenFileDiff={(base, target, file) =>
                void handleOpenFileDiff(base, target, file)
              }
              onBatchSnapshot={() => void handleBatchSnapshot()}
              batchSnapshotting={batchSnapshotting}
            />

            {/* 右侧工作画布 */}
            {mode === 'compare' && (
              <CompareStage
                branches={repo.branches}
                instances={instances}
                baseRef={compareBaseRef}
                targetRef={compareTargetRef}
                route={route}
                viewport={viewport}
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
                onOpenFileDiff={(base, target, file) =>
                  void handleOpenFileDiff(base, target, file)
                }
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

          {/* 底部实时日志抽屉 */}
          <LogDrawer
            open={logOpen}
            instances={instances}
            onClose={() => setLogOpen(false)}
            onStopInstance={(ref) => void handleStopBranch(ref)}
            onStopAll={() => void handleStopAll()}
          />
        </div>
      )}

      {/* 代码 Diff 弹窗 */}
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

      {/* 设置弹窗 */}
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
