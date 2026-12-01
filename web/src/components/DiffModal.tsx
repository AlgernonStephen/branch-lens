import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDiffStore } from '../stores';

const DIFF_MODAL_VIRTUALIZE_THRESHOLD = 120;
const DIFF_MODAL_ROW_HEIGHT = 20;
const DIFF_MODAL_DEFAULT_VIEWPORT = 600;
const DIFF_MODAL_OVERSCAN = 20;

function computeModalRange(
  totalLines: number,
  scrollTop: number,
  viewportHeight: number,
): { start: number; end: number } {
  if (totalLines <= 0) return { start: 0, end: 0 };
  const safeTop = Math.max(0, scrollTop);
  const safeHeight = viewportHeight > 0 ? viewportHeight : DIFF_MODAL_DEFAULT_VIEWPORT;
  const firstVisible = Math.floor(safeTop / DIFF_MODAL_ROW_HEIGHT);
  const visibleCount = Math.ceil(safeHeight / DIFF_MODAL_ROW_HEIGHT);
  return {
    start: Math.max(0, firstVisible - DIFF_MODAL_OVERSCAN),
    end: Math.min(totalLines, firstVisible + visibleCount + DIFF_MODAL_OVERSCAN),
  };
}

export const DiffModal: React.FC = () => {
  const open = useDiffStore((s) => s.diffOpen);
  const loading = useDiffStore((s) => s.diffLoading);
  const diff = useDiffStore((s) => s.diffData);
  const error = useDiffStore((s) => s.diffError);
  const onSelectFile = useDiffStore((s) => s.selectFile);
  const onClose = useDiffStore((s) => s.closeDiff);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [viewportHeight, setViewportHeight] = useState(DIFF_MODAL_DEFAULT_VIEWPORT);

  const lines = useMemo(() => (diff?.patch ? diff.patch.split('\n') : []), [diff?.patch]);
  const isVirtualized = lines.length > DIFF_MODAL_VIRTUALIZE_THRESHOLD;
  const windowKey = `${diff?.selectedFile ?? ''}::${lines.length}::${viewportHeight}`;
  const [rangeState, setRangeState] = useState<{ key: string; start: number; end: number }>({
    key: '',
    start: 0,
    end: 0,
  });

  const activeRange = useMemo(() => {
    if (!isVirtualized) return { start: 0, end: lines.length };
    if (rangeState.key === windowKey) {
      return {
        start: Math.min(rangeState.start, lines.length),
        end: Math.min(rangeState.end, lines.length),
      };
    }
    return computeModalRange(lines.length, 0, viewportHeight);
  }, [isVirtualized, rangeState, windowKey, lines.length, viewportHeight]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [open, diff?.selectedFile, diff?.patch]);

  useEffect(() => {
    if (!open) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    const syncHeight = () => {
      const next = el.clientHeight > 0 ? el.clientHeight : DIFF_MODAL_DEFAULT_VIEWPORT;
      setViewportHeight((prev) => (Math.abs(prev - next) >= 4 ? next : prev));
    };
    syncHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  const handleScroll = useCallback(() => {
    if (!isVirtualized) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    const vpHeight = el.clientHeight > 0 ? el.clientHeight : DIFF_MODAL_DEFAULT_VIEWPORT;
    const next = computeModalRange(lines.length, el.scrollTop, vpHeight);
    setRangeState((prev) =>
      prev.key === windowKey && prev.start === next.start && prev.end === next.end
        ? prev
        : { key: windowKey, start: next.start, end: next.end },
    );
  }, [isVirtualized, lines.length, windowKey]);

  if (!open) return null;

  const topSpacerHeight = isVirtualized ? activeRange.start * DIFF_MODAL_ROW_HEIGHT : 0;
  const bottomSpacerHeight = isVirtualized
    ? (lines.length - activeRange.end) * DIFF_MODAL_ROW_HEIGHT
    : 0;
  const visibleLines = isVirtualized ? lines.slice(activeRange.start, activeRange.end) : lines;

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

          <div
            ref={scrollContainerRef}
            data-testid="diff-modal-scroll-container"
            onScroll={isVirtualized ? handleScroll : undefined}
            className="flex-1 min-w-0 overflow-auto p-4 mono text-[11.5px] leading-5"
          >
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
              <div data-virtualized={isVirtualized ? 'true' : 'false'}>
                {topSpacerHeight > 0 && (
                  <div
                    aria-hidden="true"
                    data-virtual-spacer="top"
                    style={{ height: topSpacerHeight }}
                  />
                )}
                {visibleLines.map((line, offsetIdx) => {
                  const idx = isVirtualized ? activeRange.start + offsetIdx : offsetIdx;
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
                {bottomSpacerHeight > 0 && (
                  <div
                    aria-hidden="true"
                    data-virtual-spacer="bottom"
                    style={{ height: bottomSpacerHeight }}
                  />
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
