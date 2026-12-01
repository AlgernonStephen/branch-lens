import React from 'react';
import type { DepsPrewarmStatus } from '../../types';

function formatPrewarmPillText(status: DepsPrewarmStatus): string {
  if (status.currentPhase === 'scanning') {
    return '扫描分支依赖…';
  }
  if (status.currentPhase === 'paused') {
    return `预热已暂停 ${status.readyLocks}/${status.totalLocks}`;
  }
  return `预热分支依赖 ${status.readyLocks}/${status.totalLocks}…`;
}

function formatPrewarmPillTitle(status: DepsPrewarmStatus): string {
  if (status.currentPhase === 'scanning') {
    return '正在扫描全仓分支锁文件 · 点击前往设置查看或关闭';
  }
  if (status.currentPhase === 'paused') {
    return `已为前台对比让路暂停（已就绪 ${status.readyLocks}/${status.totalLocks} 个依赖版本）· 点击前往设置查看或关闭`;
  }
  const branchHint = status.currentBranch ? `（当前分支：${status.currentBranch}）` : '';
  return `后台正在按锁文件去重预热分支依赖 ${status.readyLocks}/${status.totalLocks}${branchHint} · 点击前往设置查看或关闭`;
}

interface TreeToolbarProps {
  repoName: string;
  branchCount: number;
  isGlass: boolean;
  keyword: string;
  onKeywordChange: (value: string) => void;
  showThumbs: boolean;
  chromeMissing?: boolean;
  onToggleThumbs: () => void;
  onRefreshSnapshots: () => void;
  batchSnapshotting: boolean;
  onAnalyzeAll: (forceRefresh?: boolean) => void;
  batchAnalyzing: boolean;
  aiHasKey: boolean;
  aiModel: string;
  autoAnalyze: boolean;
  onToggleAutoAnalyze: () => void;
  onCleanWorktrees: () => void;
  cleaning: boolean;
  onOpenStaleBranches?: () => void;
  depsPrewarmStatus?: DepsPrewarmStatus | null;
  onOpenPrewarmSettings?: () => void;
}

export const TreeToolbar: React.FC<TreeToolbarProps> = ({
  repoName,
  branchCount,
  isGlass,
  keyword,
  onKeywordChange,
  showThumbs,
  chromeMissing = false,
  onToggleThumbs,
  onRefreshSnapshots,
  batchSnapshotting,
  onAnalyzeAll,
  batchAnalyzing,
  aiHasKey,
  aiModel,
  autoAnalyze,
  onToggleAutoAnalyze,
  onCleanWorktrees,
  cleaning,
  onOpenStaleBranches,
  depsPrewarmStatus,
  onOpenPrewarmSettings,
}) => {
  const showPrewarmPill = Boolean(depsPrewarmStatus?.enabled && depsPrewarmStatus.running);

  return (
  <div className="bl-tree-header pb-5 mb-10 flex items-end justify-between gap-6 flex-wrap">
    <div className="min-w-0">
      <div className="caps mb-1.5">
        {repoName} ·{' '}
        {isGlass
          ? `共 ${branchCount} 个版本`
          : `SPATIAL BRANCH GRAPH · ${String(branchCount).padStart(2, '0')}`}
      </div>
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="bl-tree-title leading-tight">分支拓扑视图</h1>
        {showPrewarmPill && depsPrewarmStatus && (
          <button
            type="button"
            data-testid="deps-prewarm-pill"
            data-phase={depsPrewarmStatus.currentPhase}
            onClick={onOpenPrewarmSettings}
            title={formatPrewarmPillTitle(depsPrewarmStatus)}
            className="bl-prewarm-pill"
          >
            <span
              className="bl-prewarm-dot"
              data-paused={depsPrewarmStatus.currentPhase === 'paused' ? 'true' : undefined}
              aria-hidden="true"
            />
            <span className="truncate">{formatPrewarmPillText(depsPrewarmStatus)}</span>
          </button>
        )}
      </div>
      <p className="bl-tree-subtitle mt-1.5">
        点选任意两个分支开启全屏对比，或直接点击节点右下角快速对比原版。
      </p>
    </div>

    <div className="flex items-center gap-2.5 flex-wrap text-[13px] font-medium">
      <input
        type="text"
        value={keyword}
        onChange={(e) => onKeywordChange(e.target.value)}
        placeholder="筛选分支或提交…"
        className="sheet-input bl-tree-search w-44 h-8.5 text-[13px]"
      />
      <button
        type="button"
        onClick={onToggleThumbs}
        aria-pressed={showThumbs}
        data-testid="toggle-thumbs-btn"
        className="bl-pill-action"
        style={{ fontWeight: showThumbs ? 600 : 500 }}
      >
        缩略图：{showThumbs ? '开' : '关'}
      </button>
      <button
        type="button"
        onClick={onRefreshSnapshots}
        disabled={batchSnapshotting || chromeMissing}
        className="bl-pill-action disabled:opacity-40"
        title={chromeMissing ? '未检测到本机 Chrome，暂不可抓取缩略图快照' : undefined}
      >
        {batchSnapshotting ? '抓图中…' : '刷新快照'}
      </button>
      <button
        type="button"
        onClick={() => onAnalyzeAll(false)}
        disabled={batchAnalyzing}
        className="bl-pill-action disabled:opacity-40"
        style={{ color: 'var(--accent)', fontWeight: 600 }}
        title={
          aiHasKey
            ? `使用 ${aiModel} 批量分析所有分支与前置版本的差别`
            : '批量分析所有分支与前置版本的差别'
        }
      >
        {batchAnalyzing ? 'AI 分析中…' : '✦ AI 分析全部分支'}
      </button>
      <button
        type="button"
        onClick={onToggleAutoAnalyze}
        className="bl-pill-action"
        style={{ fontWeight: autoAnalyze ? 600 : 500 }}
        title="新分支进入时自动分析它与前置版本的差别"
      >
        新分支自动分析：{autoAnalyze ? '开' : '关'}
      </button>
      {onOpenStaleBranches && (
        <button
          type="button"
          onClick={onOpenStaleBranches}
          className="bl-pill-action"
          title="扫描已合并、长期未更新或严重落后主干的分支"
        >
          分支清理建议
        </button>
      )}
      <button
        type="button"
        onClick={onCleanWorktrees}
        disabled={cleaning}
        className="bl-pill-action disabled:opacity-40"
      >
        {cleaning ? '清理中…' : '清理缓存'}
      </button>
    </div>
  </div>
  );
};
