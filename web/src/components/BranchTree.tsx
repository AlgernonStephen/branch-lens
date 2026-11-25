import React, { useMemo, useState } from 'react';
import {
  Search,
  GitBranch,
  Zap,
  Sparkles,
  Play,
  Square,
  ChevronRight,
  ChevronDown,
  FileCode2,
  Camera,
  GitCommitHorizontal,
  Laptop,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import type { BranchNode, PreviewInstance } from '../types';

const LANE_COLORS = [
  '#10b981', // 0 emerald (main trunk)
  '#6366f1', // 1 indigo
  '#f43f5e', // 2 rose
  '#f59e0b', // 3 amber
  '#06b6d4', // 4 cyan
  '#a855f7', // 5 purple
  '#ec4899', // 6 pink
  '#3b82f6', // 7 blue
];

interface BranchTreeProps {
  branches: BranchNode[];
  baseBranch: string;
  instances: Record<string, PreviewInstance>;
  compareBaseRef: string | null;
  compareTargetRef: string | null;
  useMergeBaseDefault: boolean;
  onToggleMergeBaseDefault: (v: boolean) => void;
  onQuickCompareOriginal: (branch: BranchNode, openAnnotate?: boolean) => void;
  onSelectAsBase: (ref: string) => void;
  onSelectAsTarget: (ref: string) => void;
  onStartBranch: (branch: BranchNode) => void;
  onStopBranch: (ref: string) => void;
  onOpenFileDiff: (baseRef: string, targetRef: string, filePath?: string) => void;
  onBatchSnapshot: () => void;
  batchSnapshotting: boolean;
}

export const BranchTree: React.FC<BranchTreeProps> = ({
  branches,
  baseBranch,
  instances,
  compareBaseRef,
  compareTargetRef,
  useMergeBaseDefault,
  onToggleMergeBaseDefault,
  onQuickCompareOriginal,
  onSelectAsBase,
  onSelectAsTarget,
  onStartBranch,
  onStopBranch,
  onOpenFileDiff,
  onBatchSnapshot,
  batchSnapshotting,
}) => {
  const [keyword, setKeyword] = useState('');
  const [expandedRefs, setExpandedRefs] = useState<Record<string, boolean>>({});

  const filteredBranches = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return branches;
    return branches.filter(
      (b) =>
        b.label.toLowerCase().includes(kw) ||
        b.ref.toLowerCase().includes(kw) ||
        b.subject.toLowerCase().includes(kw) ||
        b.author.toLowerCase().includes(kw),
    );
  }, [branches, keyword]);

  // 为竖向树状图计算每一行的连线元数据
  const maxLane = useMemo(() => {
    return Math.min(5, Math.max(1, ...filteredBranches.map((b) => b.lane)));
  }, [filteredBranches]);

  const refIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    filteredBranches.forEach((b, idx) => map.set(b.ref, idx));
    return map;
  }, [filteredBranches]);

  const laneSpacing = 18;
  const railLeftPad = 14;
  const railWidth = railLeftPad + (maxLane + 1) * laneSpacing + 4;

  const toggleExpand = (ref: string) => {
    setExpandedRefs((prev) => ({ ...prev, [ref]: !prev[ref] }));
  };

  const getLaneX = (lane: number) => railLeftPad + Math.min(lane, 5) * laneSpacing;

  const getColor = (colorIndex: number) => LANE_COLORS[colorIndex % LANE_COLORS.length];

  return (
    <aside className="w-[370px] xl:w-[400px] shrink-0 border-r border-slate-800/90 bg-slate-950 flex flex-col h-full select-none">
      {/* 顶部标题与控制区 */}
      <div className="p-3 border-b border-slate-800/80 space-y-2.5 bg-slate-950/90">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <GitBranch className="w-4 h-4 text-indigo-400" />
            <h2 className="text-xs font-semibold text-slate-200 tracking-wide">
              竖向分支树 ({branches.length})
            </h2>
          </div>

          <button
            type="button"
            onClick={onBatchSnapshot}
            disabled={batchSnapshotting || branches.length === 0}
            title="后台依次给所有分支抓取最新页面缩略图"
            className="h-6 px-2 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-[11px] text-emerald-300 hover:text-emerald-200 disabled:opacity-40 flex items-center gap-1 transition-colors"
          >
            {batchSnapshotting ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Camera className="w-3 h-3" />
            )}
            {batchSnapshotting ? '抓图中...' : '刷新快照'}
          </button>
        </div>

        {/* 搜索框 */}
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索分支名、提交信息或作者..."
            className="w-full h-8 pl-8 pr-3 rounded-lg bg-slate-900 border border-slate-800 focus:border-indigo-500 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none"
          />
        </div>

        {/* 原版对比基线切换 */}
        <div className="flex items-center justify-between text-[11px] bg-slate-900/80 border border-slate-800/80 rounded-lg px-2.5 py-1.5">
          <span className="text-slate-400">“一键对比原版”基准：</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onToggleMergeBaseDefault(false)}
              className={`px-1.5 py-0.5 rounded transition-colors ${
                !useMergeBaseDefault
                  ? 'bg-indigo-600 text-white font-medium'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              主干 ({baseBranch})
            </button>
            <button
              type="button"
              onClick={() => onToggleMergeBaseDefault(true)}
              className={`px-1.5 py-0.5 rounded transition-colors ${
                useMergeBaseDefault
                  ? 'bg-indigo-600 text-white font-medium'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
              title="自动定位每个分支与父分支的分叉原点 (merge-base)"
            >
              分叉原点
            </button>
          </div>
        </div>
      </div>

      {/* 竖向分支树主体滚动区 */}
      <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-1.5">
        {filteredBranches.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            没有匹配的分支
          </div>
        ) : (
          filteredBranches.map((branch, idx) => {
            const inst = instances[branch.ref];
            const isBaseSelected = compareBaseRef === branch.ref;
            const isTargetSelected = compareTargetRef === branch.ref;
            const expanded = !!expandedRefs[branch.ref];
            const color = getColor(branch.colorIndex);
            const nodeX = getLaneX(branch.lane);

            // 找到父节点用于绘制竖向连接线与分叉弯曲线
            const parentIdx = branch.parentBranch ? refIndexMap.get(branch.parentBranch) : undefined;
            const parentNode = parentIdx !== undefined ? filteredBranches[parentIdx] : undefined;
            const parentX = parentNode ? getLaneX(parentNode.lane) : getLaneX(0);

            // 检查主干轨道是否继续向下延伸
            const hasMoreBelow = idx < filteredBranches.length - 1;
            const hasAbove = idx > 0;
            // 检查当前分支下方是否有子分支从它分叉出来
            const hasChildBelow = filteredBranches.some(
              (other, oIdx) => oIdx > idx && other.parentBranch === branch.ref,
            );

            const statusDotClass =
              inst?.status === 'ready'
                ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                : inst?.status === 'starting' ||
                    inst?.status === 'installing' ||
                    inst?.status === 'preparing'
                  ? 'bg-amber-400 animate-pulse'
                  : inst?.status === 'error'
                    ? 'bg-rose-500'
                    : 'bg-slate-600';

            const isRunning =
              inst?.status === 'ready' ||
              inst?.status === 'starting' ||
              inst?.status === 'installing' ||
              inst?.status === 'preparing';

            return (
              <div key={branch.ref} className="flex items-stretch group relative">
                {/* 左侧 SVG 竖向轨道与节点 */}
                <div
                  className="shrink-0 relative"
                  style={{ width: `${railWidth}px` }}
                >
                  <svg
                    className="absolute inset-0 w-full h-full overflow-visible"
                    preserveAspectRatio="none"
                  >
                    {/* 主干垂直贯穿线 (lane 0) */}
                    {(hasAbove || hasMoreBelow) && (
                      <line
                        x1={getLaneX(0)}
                        y1={hasAbove ? 0 : 22}
                        x2={getLaneX(0)}
                        y2={hasMoreBelow ? '100%' : 22}
                        stroke="#10b981"
                        strokeOpacity={0.35}
                        strokeWidth={2}
                      />
                    )}

                    {/* 子分支从父轨道弯折分叉到当前节点 */}
                    {branch.lane > 0 && (
                      <>
                        <path
                          d={`M ${parentX} 0 C ${parentX} 14, ${nodeX} 8, ${nodeX} 22`}
                          fill="none"
                          stroke={color}
                          strokeOpacity={0.75}
                          strokeWidth={2}
                        />
                        {hasChildBelow && (
                          <line
                            x1={nodeX}
                            y1={22}
                            x2={nodeX}
                            y2="100%"
                            stroke={color}
                            strokeOpacity={0.45}
                            strokeWidth={2}
                          />
                        )}
                      </>
                    )}

                    {/* 当前节点圆点 */}
                    <circle
                      cx={nodeX}
                      cy={22}
                      r={branch.isBase || branch.isWorkingTree ? 6.5 : 5}
                      fill="#020617"
                      stroke={color}
                      strokeWidth={2.5}
                    />
                    {(isTargetSelected || isBaseSelected) && (
                      <circle
                        cx={nodeX}
                        cy={22}
                        r={9.5}
                        fill="none"
                        stroke={isTargetSelected ? '#818cf8' : '#34d399'}
                        strokeWidth={1.5}
                        strokeDasharray="2 2"
                      />
                    )}
                    <circle cx={nodeX} cy={22} r={2.2} fill={color} />
                  </svg>
                </div>

                {/* 右侧分支可视化卡片 */}
                <div
                  className={`flex-1 min-w-0 rounded-xl border p-2.5 transition-all ${
                    isTargetSelected
                      ? 'bg-indigo-950/35 border-indigo-500/60 shadow-lg shadow-indigo-950/30'
                      : isBaseSelected
                        ? 'bg-emerald-950/25 border-emerald-500/50'
                        : 'bg-slate-900/70 hover:bg-slate-900 border-slate-800/80 hover:border-slate-700'
                  }`}
                >
                  {/* 卡片头部：分支名 + 标签 + 状态灯 */}
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass}`}
                          title={inst?.statusMessage || '未启动预览'}
                        />
                        {branch.isWorkingTree && (
                          <Laptop className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        )}
                        <span
                          className="text-xs font-semibold text-slate-100 truncate max-w-[175px]"
                          title={branch.label}
                        >
                          {branch.label}
                        </span>
                        {branch.isBase && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-medium">
                            主干基准
                          </span>
                        )}
                        {branch.isCurrent && !branch.isWorkingTree && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                            HEAD
                          </span>
                        )}
                        {isBaseSelected && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-600 text-white font-semibold">
                            原版 A
                          </span>
                        )}
                        {isTargetSelected && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-600 text-white font-semibold">
                            对比 B
                          </span>
                        )}
                      </div>

                      {/* Commit 摘要 */}
                      <p
                        className="text-[11px] text-slate-400 truncate mt-1"
                        title={branch.subject}
                      >
                        {branch.subject || '暂无提交说明'}
                      </p>
                    </div>

                    {/* 展开详情箭头 */}
                    <button
                      type="button"
                      onClick={() => toggleExpand(branch.ref)}
                      title="展开改动文件与最近提交"
                      className="p-1 rounded hover:bg-slate-800 text-slate-500 hover:text-slate-200 transition-colors shrink-0"
                    >
                      {expanded ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>

                  {/* 元信息徽章行 */}
                  <div className="flex items-center flex-wrap gap-x-2 gap-y-1 mt-1.5 text-[10px] text-slate-500">
                    <span className="font-mono text-slate-400">{branch.shortSha}</span>
                    <span>{branch.relativeDate}</span>
                    {!branch.isBase && branch.parentBranch && (
                      <span className="text-slate-400">
                        分叉自 <span className="text-slate-300">{branch.parentBranch}</span>
                      </span>
                    )}
                    {branch.ahead > 0 && (
                      <span className="text-indigo-300/90 bg-indigo-500/10 px-1.5 py-0.2 rounded">
                        +{branch.ahead} 提交
                      </span>
                    )}
                    {branch.changedFrontendFilesCount > 0 && (
                      <button
                        type="button"
                        onClick={() => onOpenFileDiff(baseBranch, branch.ref)}
                        className="text-amber-300/90 bg-amber-500/10 hover:bg-amber-500/20 px-1.5 py-0.2 rounded flex items-center gap-0.5 transition-colors"
                      >
                        <FileCode2 className="w-2.5 h-2.5" />
                        改 {branch.changedFrontendFilesCount} 前端文件
                      </button>
                    )}
                    {branch.isWorkingTree && (branch.dirtyFilesCount ?? 0) > 0 && (
                      <span className="text-rose-300 bg-rose-500/10 px-1.5 py-0.2 rounded">
                        {branch.dirtyFilesCount} 处未提交
                      </span>
                    )}
                  </div>

                  {/* 运行状态提示条 */}
                  {inst && inst.status !== 'idle' && inst.status !== 'stopped' && (
                    <div
                      className={`mt-2 px-2 py-1 rounded-md text-[10px] flex items-center justify-between gap-1 ${
                        inst.status === 'ready'
                          ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20'
                          : inst.status === 'error'
                            ? 'bg-rose-500/10 text-rose-300 border border-rose-500/20'
                            : 'bg-amber-500/10 text-amber-200 border border-amber-500/20'
                      }`}
                    >
                      <span className="truncate flex items-center gap-1">
                        {inst.status === 'error' ? (
                          <AlertCircle className="w-3 h-3 shrink-0" />
                        ) : inst.status !== 'ready' ? (
                          <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                        ) : null}
                        {inst.statusMessage}
                      </span>
                      {inst.proxyPort && inst.status === 'ready' && (
                        <span className="font-mono text-[10px] opacity-80 shrink-0">
                          :{inst.proxyPort}
                        </span>
                      )}
                    </div>
                  )}

                  {/* 缩略图快照预览条（若已抓取） */}
                  {branch.thumbnailUrl && (
                    <div
                      onClick={() => onQuickCompareOriginal(branch, false)}
                      className="mt-2 rounded-lg overflow-hidden border border-slate-800 bg-slate-950 cursor-pointer relative group/thumb h-24"
                      title="点击立刻同屏对比此分支"
                    >
                      <img
                        src={branch.thumbnailUrl}
                        alt={branch.label}
                        className="w-full h-full object-cover object-top group-hover/thumb:scale-[1.03] transition-transform duration-300"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-slate-950/75 via-transparent to-transparent opacity-0 group-hover/thumb:opacity-100 transition-opacity flex items-end p-1.5">
                        <span className="text-[10px] text-white font-medium">点击进入同屏对比</span>
                      </div>
                    </div>
                  )}

                  {/* AI 摘要气泡（如有） */}
                  {branch.aiSummary && (
                    <div className="mt-1.5 px-2 py-1 rounded-md bg-rose-500/10 border border-rose-500/20 text-[10px] text-rose-200 line-clamp-2">
                      ✦ {branch.aiSummary}
                    </div>
                  )}

                  {/* 快捷操作按钮行 */}
                  <div className="flex items-center gap-1 mt-2.5 pt-2 border-t border-slate-800/70">
                    {!branch.isBase ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onQuickCompareOriginal(branch, false)}
                          className="flex-1 h-6 px-2 rounded-md bg-indigo-600/90 hover:bg-indigo-500 text-white text-[11px] font-medium flex items-center justify-center gap-1 transition-colors shadow-sm"
                          title="一键启动并对比原版页面"
                        >
                          <Zap className="w-3 h-3" />
                          一键对比原版
                        </button>
                        <button
                          type="button"
                          onClick={() => onQuickCompareOriginal(branch, true)}
                          className="h-6 px-2 rounded-md bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/30 text-rose-200 text-[11px] font-medium flex items-center gap-1 transition-colors"
                          title="直接执行 AI 视觉圈注与原版对比"
                        >
                          <Sparkles className="w-3 h-3" />
                          批注
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onSelectAsBase(branch.ref)}
                        className="flex-1 h-6 px-2 rounded-md bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/30 text-emerald-200 text-[11px] font-medium flex items-center justify-center gap-1 transition-colors"
                      >
                        设为原版基准 A
                      </button>
                    )}

                    {/* 自由设为 A / B */}
                    {!branch.isBase && (
                      <button
                        type="button"
                        onClick={() => onSelectAsBase(branch.ref)}
                        title="将此分支设为左侧原版 A（任意双分支互比）"
                        className={`h-6 px-1.5 rounded-md border text-[10px] font-semibold transition-colors ${
                          isBaseSelected
                            ? 'bg-emerald-600 border-emerald-500 text-white'
                            : 'bg-slate-950 hover:bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-100'
                        }`}
                      >
                        A
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onSelectAsTarget(branch.ref)}
                      title="将此分支设为右侧对比版 B"
                      className={`h-6 px-1.5 rounded-md border text-[10px] font-semibold transition-colors ${
                        isTargetSelected
                          ? 'bg-indigo-600 border-indigo-500 text-white'
                          : 'bg-slate-950 hover:bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      B
                    </button>

                    {/* 启动/停止预览服务 */}
                    <button
                      type="button"
                      onClick={() =>
                        isRunning ? onStopBranch(branch.ref) : onStartBranch(branch)
                      }
                      title={isRunning ? '停止此分支的预览服务' : '后台启动此分支的 Vite 预览'}
                      className={`h-6 w-6 rounded-md border flex items-center justify-center transition-colors shrink-0 ${
                        isRunning
                          ? 'bg-rose-500/15 hover:bg-rose-500/30 border-rose-500/30 text-rose-300'
                          : 'bg-slate-950 hover:bg-slate-800 border-slate-700 text-slate-400 hover:text-emerald-300'
                      }`}
                    >
                      {isRunning ? (
                        <Square className="w-2.5 h-2.5 fill-current" />
                      ) : (
                        <Play className="w-2.5 h-2.5 fill-current" />
                      )}
                    </button>
                  </div>

                  {/* 展开的详细改动文件 & 提交列表 */}
                  {expanded && (
                    <div className="mt-2.5 pt-2 border-t border-slate-800/80 space-y-2 text-[11px]">
                      {branch.changedFiles.length > 0 && (
                        <div>
                          <div className="text-[10px] font-medium text-slate-400 mb-1 flex items-center justify-between">
                            <span>相对 {baseBranch} 改动文件 ({branch.changedFiles.length})</span>
                            <button
                              type="button"
                              onClick={() => onOpenFileDiff(baseBranch, branch.ref)}
                              className="text-indigo-400 hover:text-indigo-300"
                            >
                              查看全部 Diff
                            </button>
                          </div>
                          <div className="space-y-0.5 max-h-28 overflow-y-auto">
                            {branch.changedFiles.slice(0, 10).map((f) => (
                              <button
                                key={f.path}
                                type="button"
                                onClick={() => onOpenFileDiff(baseBranch, branch.ref, f.path)}
                                className="w-full text-left px-1.5 py-0.5 rounded hover:bg-slate-800/80 flex items-center justify-between gap-2 text-[10px]"
                              >
                                <span className="truncate font-mono text-slate-300">{f.path}</span>
                                <span className="shrink-0 font-mono">
                                  <span className="text-emerald-400">+{f.additions}</span>{' '}
                                  <span className="text-rose-400">-{f.deletions}</span>
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {branch.recentCommits.length > 0 && (
                        <div>
                          <div className="text-[10px] font-medium text-slate-400 mb-1">
                            最近提交
                          </div>
                          <div className="space-y-1 max-h-28 overflow-y-auto">
                            {branch.recentCommits.slice(0, 5).map((c) => (
                              <div
                                key={c.sha}
                                className="flex items-center gap-1.5 text-[10px] text-slate-400"
                              >
                                <GitCommitHorizontal className="w-3 h-3 text-slate-600 shrink-0" />
                                <span className="font-mono text-slate-500 shrink-0">
                                  {c.shortSha}
                                </span>
                                <span className="truncate text-slate-300 flex-1">{c.subject}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
