import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRepoStore, useUiStore } from '../stores';

const EMPTY_LOGS: string[] = [];

export const LogDrawer: React.FC = () => {
  const open = useUiStore((s) => s.logOpen);
  const setLogOpen = useUiStore((s) => s.setLogOpen);
  const instances = useRepoStore((s) => s.instances);
  const stopBranch = useRepoStore((s) => s.stopBranch);
  const stopAll = useRepoStore((s) => s.stopAll);

  const onClose = useCallback(() => setLogOpen(false), [setLogOpen]);
  const onStopInstance = (ref: string) => void stopBranch(ref);
  const onStopAll = () => void stopAll();
  const list = useMemo(
    () => Object.values(instances).sort((a, b) => b.lastUsedAt - a.lastUsedAt),
    [instances],
  );
  const [activeRef, setActiveRef] = useState<string>('');
  const logContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!activeRef && list.length > 0) {
      setActiveRef(list[0].ref);
    } else if (activeRef && !instances[activeRef] && list.length > 0) {
      setActiveRef(list[0].ref);
    }
  }, [list, activeRef, instances]);

  const current = activeRef ? instances[activeRef] ?? list[0] : list[0];
  const currentRef = current?.ref ?? '';
  const currentLogs = useRepoStore((s) =>
    currentRef
      ? s.instanceLogsByRef[currentRef] ?? s.instances[currentRef]?.logs ?? EMPTY_LOGS
      : EMPTY_LOGS,
  );

  useEffect(() => {
    if (!open) return;
    const scrollToBottom = () => {
      const el = logContainerRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      const rafId = requestAnimationFrame(scrollToBottom);
      return () => cancelAnimationFrame(rafId);
    }
    scrollToBottom();
  }, [open, currentRef, currentLogs]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div role="dialog" aria-label="运行日志" className="bl-drawer h-52 shrink-0 flex flex-col">
      <div
        className="h-9 px-4 flex items-center justify-between gap-4 shrink-0"
        style={{ borderBottom: '1px solid var(--hair)', background: 'var(--surface)' }}
      >
        <div className="flex items-center gap-4 overflow-x-auto min-w-0">
          <span className="caps shrink-0">运行日志</span>
          {list.length === 0 ? (
            <span className="text-[11px]" style={{ color: 'var(--faint)' }}>
              暂无运行实例
            </span>
          ) : (
            list.map((inst) => {
              const active = current?.ref === inst.ref;
              return (
                <button
                  key={inst.ref}
                  type="button"
                  onClick={() => setActiveRef(inst.ref)}
                  className="text-xs shrink-0 pb-0.5 flex items-baseline gap-1.5"
                  style={{
                    color: active ? 'var(--ink)' : 'var(--muted)',
                    fontWeight: active ? 600 : 400,
                    borderBottom: active ? '1.5px solid var(--ink)' : '1.5px solid transparent',
                  }}
                >
                  <span>{inst.label}</span>
                  {inst.proxyPort && inst.status === 'ready' && (
                    <span className="mono text-[10px]" style={{ color: 'var(--faint)' }}>
                      :{inst.proxyPort}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center gap-3 text-xs shrink-0">
          {current && current.status !== 'stopped' && current.status !== 'idle' && (
            <button
              type="button"
              onClick={() => onStopInstance(current.ref)}
              className="hover:underline underline-offset-4"
              style={{ color: 'var(--accent)' }}
            >
              停止当前
            </button>
          )}
          {list.length > 0 && (
            <button
              type="button"
              onClick={onStopAll}
              className="hover:underline underline-offset-4"
              style={{ color: 'var(--muted)' }}
            >
              全部停止
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="mono text-sm px-1 opacity-60 hover:opacity-100"
            aria-label="关闭日志"
          >
            ×
          </button>
        </div>
      </div>

      <div
        ref={logContainerRef}
        className="flex-1 overflow-y-auto px-5 py-3 mono text-xs leading-5"
        style={{ color: 'var(--muted)' }}
      >
        {!current ? (
          <div style={{ color: 'var(--faint)' }}>启动任意分支预览服务后，此处实时输出构建与运行日志。</div>
        ) : currentLogs.length === 0 ? (
          <div>{current.statusMessage}</div>
        ) : (
          currentLogs.map((line, i) => (
            <div key={i} className="whitespace-pre-wrap break-all">
              {line}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
