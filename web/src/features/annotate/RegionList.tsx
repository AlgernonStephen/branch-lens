import React from 'react';
import type { AnnotationResult } from '../../types';

interface RegionListProps {
  result: AnnotationResult;
  selectedId: number | null;
  checkedIds?: number[];
  onToggleCheck?: (id: number) => void;
  onToggleSelect: (id: number) => void;
  onHoverRegion: (id: number | null) => void;
  onOpenFileDiff: (baseRef: string, targetRef: string, filePath?: string) => void;
  onHoldingOriginalChange: (holding: boolean) => void;
}

export const RegionList: React.FC<RegionListProps> = ({
  result,
  selectedId,
  checkedIds = [],
  onToggleCheck,
  onToggleSelect,
  onHoverRegion,
  onOpenFileDiff,
  onHoldingOriginalChange,
}) => {
  if (result.regions.length === 0) {
    return (
      <div className="py-12 text-xs" style={{ color: 'var(--muted)' }}>
        两版本画面一致，无视觉差异。
      </div>
    );
  }

  return (
    <>
      {result.regions.map((region) => {
        const active = selectedId === region.id;
        const checked = checkedIds.includes(region.id);
        const numLabel = String(region.id).padStart(2, '0');
        return (
          <div
            key={region.id}
            onMouseEnter={() => onHoverRegion(region.id)}
            onMouseLeave={() => onHoverRegion(null)}
            style={{ borderBottom: '1px solid var(--hair)' }}
            className="py-3"
          >
            <div className="w-full flex items-center justify-between gap-2">
              {onToggleCheck && (
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggleCheck(region.id)}
                  aria-label={`选择区域 ${region.id}：${region.title}`}
                  className="shrink-0 cursor-pointer"
                  style={{ accentColor: 'var(--accent)' }}
                />
              )}
              <button
                type="button"
                onClick={() => onToggleSelect(region.id)}
                className="flex-1 min-w-0 text-left flex items-baseline justify-between gap-2 group"
              >
                <div className="flex items-baseline gap-2 min-w-0">
                  <span
                    className="mono text-[11px] shrink-0"
                    style={{ color: active || checked ? 'var(--accent)' : 'var(--faint)' }}
                  >
                    {numLabel}
                  </span>
                  <span
                    className="text-[13px] truncate group-hover:underline underline-offset-4"
                    style={{ fontWeight: active ? 600 : 400 }}
                  >
                    {region.title}
                  </span>
                </div>
                <span className="mono text-[10px] shrink-0" style={{ color: 'var(--faint)' }}>
                  {region.category}
                </span>
              </button>
            </div>

            {/* 选中时就地展开详情 */}
            {active && (
              <div
                className="mt-2.5 pt-2.5 pl-[26px] space-y-2.5 text-xs"
                style={{ borderTop: '1px dashed var(--hair)' }}
              >
                <p className="leading-relaxed" style={{ color: 'var(--muted)' }}>
                  {region.description}
                </p>

                {(region.beforeDesc || region.afterDesc) && (
                  <blockquote
                    className="pl-3 space-y-1 text-[11.5px]"
                    style={{ borderLeft: '2px solid var(--accent)' }}
                  >
                    {region.beforeDesc && (
                      <div style={{ color: 'var(--muted)' }}>
                        <span className="caps mr-2">原版</span>
                        {region.beforeDesc}
                      </div>
                    )}
                    {region.afterDesc && (
                      <div>
                        <span className="caps mr-2" style={{ color: 'var(--accent)' }}>
                          新版
                        </span>
                        {region.afterDesc}
                      </div>
                    )}
                  </blockquote>
                )}

                <div className="flex items-center justify-between flex-wrap gap-2 pt-1 text-[11px]">
                  <div className="flex flex-wrap gap-2">
                    {region.relatedFiles.slice(0, 3).map((file) => (
                      <button
                        key={file}
                        type="button"
                        onClick={() => onOpenFileDiff(result.baseRef, result.targetRef, file)}
                        className="sheet-link mono text-[11px]"
                      >
                        {file.split('/').pop()} →
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onMouseDown={() => onHoldingOriginalChange(true)}
                    onMouseUp={() => onHoldingOriginalChange(false)}
                    onMouseLeave={() => onHoldingOriginalChange(false)}
                    className="hover:underline underline-offset-4"
                    style={{ color: 'var(--accent)' }}
                  >
                    按住看原版
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
};
