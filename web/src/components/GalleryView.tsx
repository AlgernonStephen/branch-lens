import React from 'react';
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
    <div className="flex-1 flex flex-col min-w-0 h-full overflow-y-auto px-8 py-6">
      {/* 图纸索引标题头（2px 墨黑底线） */}
      <div
        className="pb-3 mb-6 flex items-baseline justify-between gap-4 flex-wrap"
        style={{ borderBottom: '2px solid var(--rule)' }}
      >
        <div className="flex items-baseline gap-3">
          <h2 className="text-lg font-semibold tracking-tight">版本索引</h2>
          <span className="caps">
            BRANCH INDEX · {String(branches.length).padStart(2, '0')} · {route}
          </span>
          {snapshotProgress && (
            <span className="mono text-[11px]" style={{ color: 'var(--accent)' }}>
              {snapshotProgress}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onBatchSnapshot}
          disabled={batchSnapshotting || branches.length === 0}
          className="sheet-link text-xs disabled:opacity-35"
        >
          {batchSnapshotting ? '正在批量抓图…' : '批量刷新全部快照 →'}
        </button>
      </div>

      {/* 极简网格图版（零阴影、零圆角、1px 细黑框） */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-x-6 gap-y-8">
        {branches.map((branch, idx) => {
          const inst = instances[branch.ref];
          const running = inst?.status === 'ready';
          return (
            <div key={branch.ref} className="flex flex-col group">
              <div
                onClick={() => onQuickCompareOriginal(branch, false)}
                className="aspect-[16/10] cursor-pointer overflow-hidden relative"
                style={{ border: '1px solid var(--rule)', background: 'var(--surface)' }}
              >
                {branch.thumbnailUrl ? (
                  <img
                    src={branch.thumbnailUrl}
                    alt={branch.label}
                    className="w-full h-full object-cover object-top block"
                  />
                ) : (
                  <div
                    className="w-full h-full flex flex-col items-center justify-center text-center p-4"
                    style={{ color: 'var(--faint)' }}
                  >
                    <span className="mono text-xs mb-1">NO SNAPSHOT</span>
                    <span className="text-[11px]">点击右上角批量刷新快照</span>
                  </div>
                )}
              </div>

              <div className="pt-3 pb-2" style={{ borderBottom: '1px solid var(--hair)' }}>
                <div className="flex items-baseline justify-between gap-2">
                  <div className="flex items-baseline gap-2 min-w-0">
                    <span
                      className="mono text-[11px]"
                      style={{ color: branch.isBase ? 'var(--accent)' : 'var(--faint)' }}
                    >
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span className="text-[13.5px] font-semibold truncate">{branch.label}</span>
                  </div>
                  <span className="mono text-[10.5px] shrink-0" style={{ color: 'var(--faint)' }}>
                    {running ? `:${inst.proxyPort}` : branch.shortSha}
                  </span>
                </div>

                <p className="text-xs truncate mt-1" style={{ color: 'var(--muted)' }}>
                  {branch.aiSummary || branch.subject || '无提交说明'}
                </p>

                <div className="mt-2.5 flex items-center justify-between text-xs">
                  <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
                    {branch.relativeDate}
                    {branch.changedFrontendFilesCount > 0 ? ` · ${branch.changedFrontendFilesCount} 文件` : ''}
                  </span>
                  <div className="flex items-center gap-3.5">
                    <button
                      type="button"
                      onClick={() => onQuickCompareOriginal(branch, false)}
                      className="sheet-link text-xs"
                    >
                      {branch.isBase ? '预览 →' : '对比 →'}
                    </button>
                    {!branch.isBase && (
                      <button
                        type="button"
                        onClick={() => onQuickCompareOriginal(branch, true)}
                        className="hover:underline underline-offset-4 text-xs"
                        style={{ color: 'var(--accent)' }}
                      >
                        批注
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
