import React from 'react';
import {
  Camera,
  Loader2,
  Zap,
  Sparkles,
  FileCode2,
  GitBranch,
  ImageOff,
} from 'lucide-react';
import type { BranchNode, PreviewInstance } from '../types';

interface GalleryViewProps {
  branches: BranchNode[];
  instances: Record<string, PreviewInstance>;
  route: string;
  batchSnapshotting: boolean;
  snapshotProgress: string;
  onBatchSnapshot: () => void;
  onQuickCompareOriginal: (branch: BranchNode, openAnnotate?: boolean) => void;
}

export const GalleryView: React.FC<GalleryViewProps> = ({
  branches,
  instances,
  route,
  batchSnapshotting,
  snapshotProgress,
  onBatchSnapshot,
  onQuickCompareOriginal,
}) => {
  return (
    <div className="flex-1 flex flex-col min-w-0 h-full bg-slate-900/40 overflow-hidden">
      {/* 顶部工具条 */}
      <div className="h-12 shrink-0 border-b border-slate-800/80 bg-slate-950/75 px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-xs font-semibold text-slate-200">
            多分支前端全景缩略图墙 ({branches.length} 个版本)
          </h2>
          <span className="text-[11px] text-slate-500 font-mono">路由：{route}</span>
          {snapshotProgress && (
            <span className="text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded-full truncate">
              {snapshotProgress}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onBatchSnapshot}
          disabled={batchSnapshotting || branches.length === 0}
          className="h-8 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-medium text-white flex items-center gap-1.5 shadow-sm shrink-0"
        >
          {batchSnapshotting ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Camera className="w-3.5 h-3.5" />
          )}
          {batchSnapshotting ? '正在依次抓取快照...' : '一键批量刷新所有分支快照'}
        </button>
      </div>

      {/* 卡片网格 */}
      <div className="flex-1 overflow-y-auto p-4">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {branches.map((branch) => {
            const inst = instances[branch.ref];
            const running = inst?.status === 'ready';
            return (
              <div
                key={branch.ref}
                className="rounded-2xl border border-slate-800 bg-slate-950/90 overflow-hidden flex flex-col hover:border-indigo-500/50 transition-all shadow-lg group"
              >
                {/* 缩略图区域 */}
                <div
                  onClick={() => onQuickCompareOriginal(branch, false)}
                  className="aspect-[16/10] bg-slate-900 relative overflow-hidden cursor-pointer border-b border-slate-800/80"
                >
                  {branch.thumbnailUrl ? (
                    <img
                      src={branch.thumbnailUrl}
                      alt={branch.label}
                      className="w-full h-full object-cover object-top group-hover:scale-[1.02] transition-transform duration-300"
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center text-slate-600 gap-1.5 p-4 text-center">
                      <ImageOff className="w-7 h-7 opacity-50" />
                      <span className="text-[11px]">尚未抓取此分支快照</span>
                      <span className="text-[10px] text-slate-500">
                        点击右上角“一键批量刷新快照”或直接进入实时对比
                      </span>
                    </div>
                  )}

                  {/* 左上角标签 */}
                  <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
                    {branch.isBase && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-600/90 text-white text-[10px] font-semibold shadow">
                        主干原版
                      </span>
                    )}
                    {running && (
                      <span className="px-2 py-0.5 rounded-full bg-slate-950/85 border border-emerald-500/50 text-emerald-300 text-[10px] font-medium">
                        运行中 :{inst.proxyPort}
                      </span>
                    )}
                  </div>
                </div>

                {/* 信息区 */}
                <div className="p-3 flex-1 flex flex-col justify-between gap-2.5">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <GitBranch className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                        <span className="text-xs font-semibold text-slate-100 truncate">
                          {branch.label}
                        </span>
                      </div>
                      <span className="font-mono text-[10px] text-slate-500 shrink-0">
                        {branch.shortSha}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 truncate mt-1">
                      {branch.subject || '无提交说明'}
                    </p>
                    <div className="flex items-center gap-2 mt-1.5 text-[10px] text-slate-500">
                      <span>{branch.relativeDate}</span>
                      {branch.ahead > 0 && (
                        <span className="text-indigo-300">+{branch.ahead} 提交</span>
                      )}
                      {branch.changedFrontendFilesCount > 0 && (
                        <span className="text-amber-300 flex items-center gap-0.5">
                          <FileCode2 className="w-2.5 h-2.5" />
                          {branch.changedFrontendFilesCount} 前端文件
                        </span>
                      )}
                    </div>
                    {branch.aiSummary && (
                      <p className="mt-2 text-[11px] text-rose-200/90 bg-rose-500/10 border border-rose-500/20 rounded-md px-2 py-1 line-clamp-2">
                        ✦ {branch.aiSummary}
                      </p>
                    )}
                  </div>

                  {/* 操作按钮 */}
                  <div className="flex items-center gap-1.5 pt-2 border-t border-slate-800/80">
                    <button
                      type="button"
                      onClick={() => onQuickCompareOriginal(branch, false)}
                      className="flex-1 h-7 rounded-lg bg-indigo-600/90 hover:bg-indigo-500 text-white text-[11px] font-medium flex items-center justify-center gap-1 transition-colors"
                    >
                      <Zap className="w-3 h-3" />
                      {branch.isBase ? '预览主干' : '一键对比原版'}
                    </button>
                    {!branch.isBase && (
                      <button
                        type="button"
                        onClick={() => onQuickCompareOriginal(branch, true)}
                        className="h-7 px-2.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/30 text-rose-200 text-[11px] font-medium flex items-center gap-1 transition-colors"
                      >
                        <Sparkles className="w-3 h-3" />
                        AI 批注
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
