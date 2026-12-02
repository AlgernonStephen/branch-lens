import React, { useCallback, useMemo, useState } from 'react';
import { useRepoStore, useSnapshotStore, useUiStore, type VisualStyle } from '../../stores';
import type { AgentTask, BranchNode, CommitBrief, PreviewInstance } from '../../types';
import { ChromeMissingBanner } from '../../ui/ChromeMissingBanner';
import { TreeDock } from './TreeDock';
import { TreeToolbar } from './TreeToolbar';
import { TrunkSpine } from './TrunkSpine';
import { buildTreeIndex } from './lib/treeIndex';
import { buildTrunkSegments, matchesWorkingNode } from './lib/trunkSegments';

export interface BranchTreeProps {
  /** 是否处于当前激活的 ModeTab（后台保活时为 false，收起卡片打开中的悬浮菜单） */
  active?: boolean;
  repoName: string;
  visualStyle: VisualStyle;
  branches: BranchNode[];
  trunkCommits?: CommitBrief[];
  baseBranch: string;
  instances: Record<string, PreviewInstance>;
  selectedA: string | null;
  selectedB: string | null;
  onTogglePick: (ref: string) => void;
  onClearSelection: () => void;
  onSwapSelection: () => void;
  onEnterCompare: () => void;
  onEnterAnnotate: () => void;
  onQuickCompareWithBase: (branch: BranchNode, openAnnotate?: boolean) => void;
  onComparePair: (baseRef: string, targetRef: string) => void;
  onOpenFileDiff: (baseRef: string, targetRef: string, filePath?: string) => void;
  onBatchSnapshot: () => void;
  onSnapshotSingle: (ref: string) => void;
  snapshottingRef: string | null;
  batchSnapshotting: boolean;
  snapshotProgress: string;
  aiHasKey: boolean;
  aiModel: string;
  autoAnalyze: boolean;
  onToggleAutoAnalyze: () => void;
  analyzingRefs: Record<string, boolean>;
  batchAnalyzing: boolean;
  analysisProgress: string;
  onAnalyzeBranch: (ref: string, forceRefresh?: boolean) => void;
  onAnalyzeAll: (forceRefresh?: boolean) => void;
  onCleanWorktrees: () => void;
  cleaning: boolean;
  taskSourceByBranch?: Record<string, string>;
  tasksByBranch?: Record<string, AgentTask[]>;
  onOpenTask?: (taskId: string) => void;
}

export const BranchTree: React.FC<BranchTreeProps> = (props) => {
  const {
    active = true,
    repoName,
    visualStyle,
    branches,
    trunkCommits,
    baseBranch,
    instances,
    selectedA,
    selectedB,
    onTogglePick,
    onClearSelection,
    onSwapSelection,
    onEnterCompare,
    onEnterAnnotate,
    onQuickCompareWithBase,
    onComparePair,
    onOpenFileDiff,
    onBatchSnapshot,
    onSnapshotSingle,
    snapshottingRef,
    batchSnapshotting,
    snapshotProgress,
    aiHasKey,
    aiModel,
    autoAnalyze,
    onToggleAutoAnalyze,
    analyzingRefs,
    batchAnalyzing,
    analysisProgress,
    onAnalyzeBranch,
    onAnalyzeAll,
    onCleanWorktrees,
    cleaning,
    taskSourceByBranch,
    tasksByBranch,
    onOpenTask,
  } = props;

  const [keyword, setKeyword] = useState('');
  const [expandedAnalysis, setExpandedAnalysis] = useState<Record<string, boolean>>({});
  const chromeMissing = useRepoStore((s) => s.config?.chromePath === null);
  const depsPrewarmStatus = useRepoStore((s) => s.depsPrewarmStatus);
  const showThumbs = useSnapshotStore((s) => s.showThumbs);
  const setShowThumbs = useSnapshotStore((s) => s.setShowThumbs);
  const thumbnailVersions = useSnapshotStore((s) => s.thumbnailVersions);
  const setStaleBranchesOpen = useUiStore((s) => s.setStaleBranchesOpen);
  const requestDeleteBranch = useUiStore((s) => s.requestDeleteBranch);

  const toggleThumbs = useCallback(() => {
    const next = !useSnapshotStore.getState().showThumbs;
    setShowThumbs(next);
    if (next && !chromeMissing && !batchSnapshotting) {
      onBatchSnapshot();
    }
  }, [batchSnapshotting, chromeMissing, onBatchSnapshot, setShowThumbs]);

  const handleRefreshSnapshots = useCallback(() => {
    setShowThumbs(true);
    if (!chromeMissing && !batchSnapshotting) {
      onBatchSnapshot();
    }
  }, [batchSnapshotting, chromeMissing, onBatchSnapshot, setShowThumbs]);

  const notifyLocalAiFallback = useCallback(() => {
    useUiStore.getState().pushToast({
      tone: 'info',
      title: '未配置 AI Key，当前展示本地摘要',
      detail: '配置 Gemini / OpenAI / Anthropic Key 或启用本机编程助手 CLI 后，可获得更精准的 AI 语义与视觉解读。',
      actionLabel: '去配置 AI →',
      onAction: () => useUiStore.getState().setSettingsOpen(true, 'ai'),
      durationMs: 6500,
    });
  }, []);

  const handleAnalyzeAll = useCallback(
    (forceRefresh?: boolean) => {
      if (!aiHasKey) {
        notifyLocalAiFallback();
      }
      onAnalyzeAll(forceRefresh);
    },
    [aiHasKey, notifyLocalAiFallback, onAnalyzeAll],
  );

  const handleToggleExpandAnalysis = useCallback(
    (ref: string, hasAnalysis: boolean, isAnalyzing: boolean) => {
      if (!hasAnalysis && !isAnalyzing) {
        if (!aiHasKey) {
          notifyLocalAiFallback();
        }
        setExpandedAnalysis((prev) => ({ ...prev, [ref]: true }));
        onAnalyzeBranch(ref, false);
        return;
      }
      setExpandedAnalysis((prev) => ({ ...prev, [ref]: !prev[ref] }));
    },
    [aiHasKey, notifyLocalAiFallback, onAnalyzeBranch],
  );

  const handleCollapseAnalysis = useCallback((ref: string) => {
    setExpandedAnalysis((prev) => ({ ...prev, [ref]: false }));
  }, []);

  const handleOpenStaleBranches = useCallback(() => {
    setStaleBranchesOpen(true);
  }, [setStaleBranchesOpen]);

  const handleOpenPrewarmSettings = useCallback(() => {
    useUiStore.getState().setSettingsOpen(true, 'repo');
  }, []);

  const isGlass = visualStyle === 'glass';
  const kw = keyword.trim().toLowerCase();
  const treeIndex = useMemo(() => buildTreeIndex(branches, baseBranch), [branches, baseBranch]);
  const { indexMap, branchByRef, childrenMap, workingNode, baseNode } = treeIndex;
  const workingMatches = useMemo(() => matchesWorkingNode(workingNode, keyword), [workingNode, keyword]);
  const segments = useMemo(
    () => buildTrunkSegments(branches, trunkCommits, baseBranch, keyword, treeIndex),
    [branches, trunkCommits, baseBranch, keyword, treeIndex],
  );
  const hasSearchMiss = kw.length > 0 && segments.length === 0 && !workingMatches;

  const labelOf = (ref: string | null) => {
    if (!ref) return null;
    const node = branchByRef.get(ref);
    return node ? node.label : `${baseBranch}@${ref.slice(0, 7)}`;
  };
  const canCompare = !!selectedA && !!selectedB && selectedA !== selectedB;

  return (
    <main className="bl-stage-enter flex-1 min-h-0 flex flex-col overflow-hidden relative z-10">
      <div className="flex-1 overflow-y-auto relative z-0">
        <div className="bl-tree-container max-w-[1020px] mx-auto px-6 sm:px-10 pt-8 pb-32">
          <TreeToolbar
            repoName={repoName}
            branchCount={branches.length}
            isGlass={isGlass}
            keyword={keyword}
            onKeywordChange={setKeyword}
            showThumbs={showThumbs}
            chromeMissing={chromeMissing}
            onToggleThumbs={toggleThumbs}
            onRefreshSnapshots={handleRefreshSnapshots}
            batchSnapshotting={batchSnapshotting}
            onAnalyzeAll={handleAnalyzeAll}
            batchAnalyzing={batchAnalyzing}
            aiHasKey={aiHasKey}
            aiModel={aiModel}
            autoAnalyze={autoAnalyze}
            onToggleAutoAnalyze={onToggleAutoAnalyze}
            onCleanWorktrees={onCleanWorktrees}
            cleaning={cleaning}
            onOpenStaleBranches={handleOpenStaleBranches}
            depsPrewarmStatus={depsPrewarmStatus}
            onOpenPrewarmSettings={handleOpenPrewarmSettings}
          />

          {chromeMissing && <ChromeMissingBanner context="tree" className="mb-6" />}

          {(snapshotProgress || analysisProgress) && (
            <div className="mb-6 text-center mono text-xs font-medium space-y-1" style={{ color: 'var(--accent)' }}>
              {analysisProgress && <div>✦ {analysisProgress}</div>}
              {snapshotProgress && <div>{snapshotProgress}</div>}
            </div>
          )}

          {hasSearchMiss ? (
            <div className="bl-empty-card max-w-md mx-auto text-center my-8">
              <div className="caps mb-2">NO MATCHING BRANCHES</div>
              <div className="text-[19px] font-semibold mb-2">未找到匹配的分支</div>
              <p className="text-[13.5px] mb-5" style={{ color: 'var(--muted)' }}>
                没有分支名称或提交说明包含「{keyword.trim()}」。
              </p>
              <button type="button" onClick={() => setKeyword('')} className="sheet-btn sheet-btn-primary">
                清空筛选
              </button>
            </div>
          ) : (
            <TrunkSpine
              active={active}
              segments={segments}
              baseBranch={baseBranch}
              baseNode={baseNode}
              workingNode={workingNode}
              workingMatches={workingMatches}
              isGlass={isGlass}
              indexMap={indexMap}
              childrenMap={childrenMap}
              instances={instances}
              selectedA={selectedA}
              selectedB={selectedB}
              showThumbs={showThumbs}
              thumbnailVersions={thumbnailVersions}
              chromeMissing={chromeMissing}
              snapshottingRef={snapshottingRef}
              batchSnapshotting={batchSnapshotting}
              analyzingRefs={analyzingRefs}
              expandedAnalysis={expandedAnalysis}
              aiHasKey={aiHasKey}
              aiModel={aiModel}
              taskSourceByBranch={taskSourceByBranch}
              tasksByBranch={tasksByBranch}
              onOpenTask={onOpenTask}
              onTogglePick={onTogglePick}
              onToggleExpandAnalysis={handleToggleExpandAnalysis}
              onCollapseAnalysis={handleCollapseAnalysis}
              onQuickCompareWithBase={onQuickCompareWithBase}
              onComparePair={onComparePair}
              onOpenFileDiff={onOpenFileDiff}
              onSnapshotSingle={onSnapshotSingle}
              onAnalyzeBranch={onAnalyzeBranch}
              onRequestDeleteBranch={requestDeleteBranch}
            />
          )}
        </div>
      </div>

      <TreeDock
        selectedA={selectedA}
        selectedB={selectedB}
        labelA={labelOf(selectedA)}
        labelB={labelOf(selectedB)}
        canCompare={canCompare}
        onSwapSelection={onSwapSelection}
        onClearSelection={onClearSelection}
        onEnterCompare={onEnterCompare}
        onEnterAnnotate={onEnterAnnotate}
      />
    </main>
  );
};
