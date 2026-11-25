import React, { useEffect, useRef, useState } from 'react';
import { Terminal, X, Square, Trash2 } from 'lucide-react';
import type { PreviewInstance } from '../types';

interface LogDrawerProps {
  open: boolean;
  instances: Record<string, PreviewInstance>;
  onClose: () => void;
  onStopInstance: (ref: string) => void;
  onStopAll: () => void;
}

export const LogDrawer: React.FC<LogDrawerProps> = ({
  open,
  instances,
  onClose,
  onStopInstance,
  onStopAll,
}) => {
  const list = Object.values(instances).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  const [activeRef, setActiveRef] = useState<string>('');
  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!activeRef && list.length > 0) {
      setActiveRef(list[0].ref);
    } else if (activeRef && !instances[activeRef] && list.length > 0) {
      setActiveRef(list[0].ref);
    }
  }, [list.length, activeRef, instances]);

  const current = activeRef ? instances[activeRef] : list[0];

  useEffect(() => {
    if (open) {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [open, current?.logs.length]);

  if (!open) return null;

  return (
    <div className="h-56 shrink-0 border-t border-slate-800 bg-slate-950 flex flex-col">
      {/* 顶栏 */}
      <div className="h-9 px-3 border-b border-slate-800/80 flex items-center justify-between gap-2 bg-slate-900/60 shrink-0">
        <div className="flex items-center gap-1.5 overflow-x-auto min-w-0">
          <Terminal className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          <span className="text-[11px] font-semibold text-slate-300 shrink-0 mr-1">
            分支运行日志
          </span>

          {list.length === 0 ? (
            <span className="text-[11px] text-slate-500">暂无已启动的预览实例</span>
          ) : (
            list.map((inst) => {
              const active = current?.ref === inst.ref;
              return (
                <button
                  key={inst.ref}
                  type="button"
                  onClick={() => setActiveRef(inst.ref)}
                  className={`h-6 px-2 rounded text-[11px] flex items-center gap-1.5 shrink-0 transition-colors ${
                    active
                      ? 'bg-slate-800 text-white border border-slate-700'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      inst.status === 'ready'
                        ? 'bg-emerald-400'
                        : inst.status === 'error'
                          ? 'bg-rose-500'
                          : inst.status === 'stopped'
                            ? 'bg-slate-600'
                            : 'bg-amber-400 animate-pulse'
                    }`}
                  />
                  <span className="max-w-[120px] truncate">{inst.label}</span>
                  {inst.proxyPort && inst.status === 'ready' && (
                    <span className="font-mono text-[10px] text-slate-500">:{inst.proxyPort}</span>
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {current && current.status !== 'stopped' && current.status !== 'idle' && (
            <button
              type="button"
              onClick={() => onStopInstance(current.ref)}
              className="h-6 px-2 rounded bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 text-[11px] flex items-center gap-1"
            >
              <Square className="w-2.5 h-2.5 fill-current" />
              停止当前
            </button>
          )}
          {list.length > 0 && (
            <button
              type="button"
              onClick={onStopAll}
              className="h-6 px-2 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] flex items-center gap-1"
            >
              <Trash2 className="w-3 h-3" />
              全部停止
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="h-6 w-6 rounded hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 日志内容区 */}
      <div className="flex-1 overflow-y-auto p-2.5 font-mono text-[11px] leading-5 text-slate-300 bg-slate-950">
        {!current ? (
          <div className="h-full flex items-center justify-center text-slate-600">
            在左侧分支树点击“一键对比原版”或播放按钮启动分支后，这里会实时输出安装与 Vite 启动日志。
          </div>
        ) : current.logs.length === 0 ? (
          <div className="text-slate-500">状态：{current.statusMessage}</div>
        ) : (
          current.logs.map((line, i) => (
            <div key={i} className="whitespace-pre-wrap break-all">
              {line}
            </div>
          ))
        )}
        <div ref={logEndRef} />
      </div>
    </div>
  );
};
