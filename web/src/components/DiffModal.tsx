import React from 'react';
import { X, FileCode2, Loader2 } from 'lucide-react';
import type { BranchDiffResponse } from '../types';

interface DiffModalProps {
  open: boolean;
  loading: boolean;
  diff: BranchDiffResponse | null;
  error: string | null;
  onSelectFile: (filePath: string) => void;
  onClose: () => void;
}

export const DiffModal: React.FC<DiffModalProps> = ({
  open,
  loading,
  diff,
  error,
  onSelectFile,
  onClose,
}) => {
  if (!open) return null;

  const lines = (diff?.patch || '').split('\n');

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl h-[82vh] rounded-2xl bg-slate-950 border border-slate-700/80 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 标题栏 */}
        <div className="h-12 px-4 border-b border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 text-xs">
            <FileCode2 className="w-4 h-4 text-indigo-400" />
            <span className="font-semibold text-slate-100">代码变更 Diff</span>
            {diff && (
              <span className="font-mono text-slate-400">
                {diff.baseRef} → {diff.targetRef}
                {diff.selectedFile ? ` · ${diff.selectedFile}` : ''}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-7 w-7 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 主体：左侧文件列表 + 右侧 Patch */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {diff && diff.files.length > 0 && (
            <div className="w-64 shrink-0 border-r border-slate-800 overflow-y-auto p-2 space-y-0.5 bg-slate-950">
              <div className="text-[10px] font-medium text-slate-500 px-2 py-1">
                改动文件 ({diff.files.length})
              </div>
              {diff.files.map((f) => {
                const active = diff.selectedFile === f.path;
                return (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => onSelectFile(f.path)}
                    className={`w-full text-left px-2 py-1.5 rounded-lg text-[11px] flex items-center justify-between gap-2 transition-colors ${
                      active
                        ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/40'
                        : 'hover:bg-slate-900 text-slate-300'
                    }`}
                  >
                    <span className="truncate font-mono">{f.path}</span>
                    <span className="shrink-0 font-mono text-[10px]">
                      <span className="text-emerald-400">+{f.additions}</span>{' '}
                      <span className="text-rose-400">-{f.deletions}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex-1 min-w-0 overflow-auto bg-slate-950 p-3 font-mono text-[11px] leading-5">
            {loading ? (
              <div className="h-full flex items-center justify-center text-slate-400 gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                正在加载代码 Diff...
              </div>
            ) : error ? (
              <div className="text-rose-400 p-4">{error}</div>
            ) : !diff?.patch ? (
              <div className="text-slate-500 p-4 text-center">无文本差异内容</div>
            ) : (
              <div>
                {lines.map((line, idx) => {
                  let cls = 'text-slate-300';
                  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
                    cls = 'text-sky-300 font-semibold bg-sky-500/5';
                  } else if (line.startsWith('@@')) {
                    cls = 'text-violet-300 bg-violet-500/10';
                  } else if (line.startsWith('+')) {
                    cls = 'text-emerald-300 bg-emerald-500/10';
                  } else if (line.startsWith('-')) {
                    cls = 'text-rose-300 bg-rose-500/10';
                  }
                  return (
                    <div key={idx} className={`px-2 whitespace-pre-wrap break-all ${cls}`}>
                      {line || ' '}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
