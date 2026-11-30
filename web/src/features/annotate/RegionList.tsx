import React from 'react';
import { Trash2 } from 'lucide-react';
import { isManualRegion } from '../../stores/annotationStore';
import type { AnnotationResult } from '../../types';

interface RegionListProps {
  result: AnnotationResult;
  selectedId: number | null;
  checkedIds?: number[];
  onToggleCheck?: (id: number) => void;
  onUpdateManualRegion?: (id: number, patch: { title?: string; description?: string }) => void;
  onDeleteManualRegion?: (id: number) => void;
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
  onUpdateManualRegion,
  onDeleteManualRegion,
  onToggleSelect,
  onHoverRegion,
  onOpenFileDiff,
  onHoldingOriginalChange,
}) => {
  if (result.regions.length === 0) {
    return (
      <div className="py-12 text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
        两版本画面一致，无视觉差异。可点击上方「手动拉框」直接在画面任意位置框选并填写修改意见。
      </div>
    );
  }

  return (
    <>
      {result.regions.map((region) => {
        const active = selectedId === region.id;
        const checked = checkedIds.includes(region.id);
        const manual = isManualRegion(region);
        const numLabel = String(region.id).padStart(2, '0');
        const displayTitle = region.title.trim() || `未命名批注 #${region.id}`;
        return (
          <div
            key={region.id}
            data-region-item={region.id}
            data-region-source={manual ? 'manual' : 'auto'}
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
                  aria-label={`选择区域 ${region.id}：${displayTitle}`}
                  className="shrink-0 cursor-pointer"
                  style={{ accentColor: 'var(--accent)' }}
                />
              )}
              <button
                type="button"
                onClick={() => onToggleSelect(region.id)}
                className="flex-1 min-w-0 text-left flex items-baseline justify-between gap-2 group"
              >
                <div className="flex items-baseline gap-1.5 min-w-0">
                  <span
                    className="mono text-[11px] shrink-0"
                    style={{ color: active || checked ? 'var(--accent)' : 'var(--faint)' }}
                  >
                    {numLabel}
                  </span>
                  {manual && (
                    <span
                      className="mono text-[9.5px] font-semibold px-1.5 py-0.2 rounded shrink-0"
                      style={{
                        background: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }}
                    >
                      手动
                    </span>
                  )}
                  <span
                    className="text-[13px] truncate group-hover:underline underline-offset-4"
                    style={{ fontWeight: active ? 600 : 400 }}
                  >
                    {displayTitle}
                  </span>
                </div>
                <span className="mono text-[10px] shrink-0" style={{ color: 'var(--faint)' }}>
                  {manual ? '手动拉框' : region.category}
                </span>
              </button>
              {manual && onDeleteManualRegion && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteManualRegion(region.id);
                  }}
                  aria-label={`删除手动批注 ${numLabel}`}
                  title="删除这条手动批注"
                  className="p-1 rounded opacity-60 hover:opacity-100 transition-opacity shrink-0"
                  style={{ color: 'var(--diff-del-ink, var(--redline, #ef4444))' }}
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>

            {/* 选中时就地展开详情（手动批注支持内联编辑标题与修改意见） */}
            {active && (
              <div
                className="mt-2.5 pt-2.5 pl-[26px] space-y-2.5 text-xs"
                style={{ borderTop: '1px dashed var(--hair)' }}
              >
                {manual && onUpdateManualRegion ? (
                  <div className="space-y-2">
                    <div>
                      <label
                        className="caps block mb-1 text-[10px]"
                        htmlFor={`manual-region-title-${region.id}`}
                      >
                        批注标题
                      </label>
                      <input
                        id={`manual-region-title-${region.id}`}
                        type="text"
                        aria-label={`编辑批注 ${numLabel} 标题`}
                        value={region.title}
                        onChange={(e) =>
                          onUpdateManualRegion(region.id, { title: e.target.value })
                        }
                        onKeyDown={(e) => {
                          if (e.code === 'Space') e.stopPropagation();
                        }}
                        placeholder="如：顶部主按钮间距过挤"
                        className="sheet-input w-full h-7 text-xs"
                      />
                    </div>
                    <div>
                      <label
                        className="caps block mb-1 text-[10px]"
                        htmlFor={`manual-region-desc-${region.id}`}
                      >
                        修改意见
                      </label>
                      <textarea
                        id={`manual-region-desc-${region.id}`}
                        rows={3}
                        aria-label={`编辑批注 ${numLabel} 修改意见`}
                        value={region.description}
                        onChange={(e) =>
                          onUpdateManualRegion(region.id, { description: e.target.value })
                        }
                        onKeyDown={(e) => {
                          if (e.code === 'Space') e.stopPropagation();
                        }}
                        placeholder="写下想让 Codex 如何修改这处界面…"
                        className="w-full p-2 text-xs leading-relaxed rounded-lg outline-none resize-y"
                        style={{
                          background: 'var(--bg)',
                          border: '1px solid var(--hair-strong)',
                          color: 'var(--ink)',
                        }}
                      />
                    </div>
                    <div className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
                      选区坐标：{region.box.x}, {region.box.y} · {region.box.width}×{region.box.height}px
                    </div>
                  </div>
                ) : (
                  <>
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
                  </>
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
