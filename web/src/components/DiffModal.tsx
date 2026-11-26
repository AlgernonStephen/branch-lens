import React, { useEffect } from 'react';
import { useDiffStore } from '../stores';

export const DiffModal: React.FC = () => {
  const open = useDiffStore((s) => s.diffOpen);
  const loading = useDiffStore((s) => s.diffLoading);
  const diff = useDiffStore((s) => s.diffData);
  const error = useDiffStore((s) => s.diffError);
  const onSelectFile = useDiffStore((s) => s.selectFile);
  const onClose = useDiffStore((s) => s.closeDiff);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const lines = (diff?.patch || '').split('\n');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6 backdrop-blur-sm"
      style={{ background: 'rgba(15, 20, 30, 0.36)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="代码差异"
        className="bl-modal w-full max-w-5xl h-[82vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bl-modal-head h-13 px-6 flex items-center justify-between shrink-0">
          <div className="flex items-baseline gap-3 text-xs min-w-0">
            <span className="font-semibold text-sm">代码差异</span>
            {diff && (
              <span className="mono truncate" style={{ color: 'var(--muted)' }}>
                {diff.baseRef} → {diff.targetRef}
                {diff.selectedFile ? ` · ${diff.selectedFile}` : ''}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="mono text-sm px-2 hover:opacity-100 opacity-60"
            aria-label="关闭"
          >
            ×
          </button>
        </div>

        <div className="flex-1 min-h-0 flex overflow-hidden">
          {diff && diff.files.length > 0 && (
            <div
              className="w-60 shrink-0 overflow-y-auto px-3 py-2"
              style={{ borderRight: '1px solid var(--hair)' }}
            >
              <div className="caps py-2">改动文件 · {String(diff.files.length).padStart(2, '0')}</div>
              {diff.files.map((f) => {
                const active = diff.selectedFile === f.path;
                return (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => onSelectFile(f.path)}
                    className="w-full text-left py-2 flex items-baseline justify-between gap-2 text-[11.5px]"
                    style={{
                      borderBottom: '1px solid var(--hair)',
                      color: active ? 'var(--accent)' : 'var(--ink)',
                      fontWeight: active ? 600 : 400,
                    }}
                  >
                    <span className="truncate mono">{f.path}</span>
                    <span className="shrink-0 mono text-[10px]" style={{ color: 'var(--faint)' }}>
                      +{f.additions}/-{f.deletions}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex-1 min-w-0 overflow-auto p-4 mono text-[11.5px] leading-5">
            {loading ? (
              <div className="py-12 text-center" style={{ color: 'var(--muted)' }}>
                正在加载 Diff…
              </div>
            ) : error ? (
              <div style={{ color: 'var(--accent)' }}>{error}</div>
            ) : !diff?.patch ? (
              <div className="py-12 text-center" style={{ color: 'var(--faint)' }}>
                无文本差异
              </div>
            ) : (
              <div>
                {lines.map((line, idx) => {
                  const style: React.CSSProperties = { color: 'var(--ink)' };
                  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
                    style.color = 'var(--muted)';
                    style.fontWeight = 600;
                  } else if (line.startsWith('@@')) {
                    style.color = 'var(--accent)';
                  } else if (line.startsWith('+')) {
                    style.background = 'var(--diff-add-bg)';
                    style.color = 'var(--diff-add-ink)';
                  } else if (line.startsWith('-')) {
                    style.background = 'var(--diff-del-bg)';
                    style.color = 'var(--diff-del-ink)';
                  }
                  return (
                    <div key={idx} className="px-2 whitespace-pre min-w-max" style={style}>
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
