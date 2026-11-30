import React from 'react';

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
}) => (
  <div className="bl-tree-header pb-5 mb-10 flex items-end justify-between gap-6 flex-wrap">
    <div>
      <div className="caps mb-1.5">
        {repoName} ·{' '}
        {isGlass
          ? `共 ${branchCount} 个版本`
          : `SPATIAL BRANCH GRAPH · ${String(branchCount).padStart(2, '0')}`}
      </div>
      <h1 className="bl-tree-title leading-tight">分支拓扑视图</h1>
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
