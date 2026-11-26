import React from 'react';
import type { AnnotatedRegion } from '../../types';
import type { CanvasSubMode } from './SubModeSwitch';

interface RegionOverlayProps {
  regions: AnnotatedRegion[];
  showBoxes: boolean;
  effectiveMode: CanvasSubMode;
  baseImageUrl?: string;
  selectedId: number | null;
  hoveredId: number | null;
  onSelectRegion: (id: number) => void;
  onHoverRegion: (id: number | null) => void;
}

export const RegionOverlay: React.FC<RegionOverlayProps> = ({
  regions,
  showBoxes,
  effectiveMode,
  baseImageUrl,
  selectedId,
  hoveredId,
  onSelectRegion,
  onHoverRegion,
}) => {
  if (!showBoxes || effectiveMode === 'heatmap') return null;

  return (
    <>
      {regions.map((region) => {
        const isSelected = selectedId === region.id;
        const isHovered = hoveredId === region.id;
        const numLabel = String(region.id).padStart(2, '0');
        const nearTop = region.normBox.y < 0.05;
        const nearRight = region.normBox.x + region.normBox.width > 0.62;
        const nearBottom = region.normBox.y + region.normBox.height > 0.84;
        const isDeleted = region.category === '删除';
        const showDeletedGhost = isDeleted && effectiveMode === 'annotated' && !!baseImageUrl;

        // 编号角标优先放框外左上角，避免压住被测元素文字；贴顶时优先放框外左下角或右上角
        const badgeStyle: React.CSSProperties = !nearTop
          ? { top: -19, left: -1 }
          : !nearBottom
            ? { bottom: -19, left: -1 }
            : { top: 2, right: 2 };

        // 悬浮标题气泡避开编号角标与画布边界
        const tooltipStyle: React.CSSProperties =
          nearTop && nearBottom
            ? {
                background: 'var(--ink)',
                color: 'var(--bg)',
                top: 24,
                right: 2,
              }
            : {
                background: 'var(--ink)',
                color: 'var(--bg)',
                right: nearRight ? 0 : undefined,
                left: nearRight ? undefined : 0,
                top: nearBottom ? -30 : undefined,
                bottom: nearBottom ? undefined : nearTop ? -46 : -30,
              };

        return (
          <button
            key={region.id}
            type="button"
            onClick={() => onSelectRegion(region.id)}
            onMouseEnter={() => onHoverRegion(region.id)}
            onMouseLeave={() => onHoverRegion(null)}
            style={{
              left: `${region.normBox.x * 100}%`,
              top: `${region.normBox.y * 100}%`,
              width: `${region.normBox.width * 100}%`,
              height: `${region.normBox.height * 100}%`,
              border: `${isSelected ? 2 : 1.5}px ${isDeleted ? 'dashed' : 'solid'} var(--redline, var(--accent))`,
              background:
                isSelected || isHovered ? 'var(--redline-soft, var(--accent-soft))' : 'transparent',
            }}
            className={`bl-redbox absolute cursor-pointer text-left transition-colors ${
              isSelected || isHovered ? 'z-20' : 'z-10'
            }`}
            aria-label={`批注 ${numLabel}：${region.title}`}
          >
            {/* 已删除区域：叠加原版虚影切片 + 细斜纹，无需按住空格即可一眼看清被移除的元素 */}
            {showDeletedGhost && region.normBox.width > 0 && region.normBox.height > 0 && (
              <span
                aria-hidden="true"
                className="absolute inset-0 overflow-hidden pointer-events-none"
                style={{ borderRadius: 'inherit' }}
              >
                <img
                  src={baseImageUrl}
                  alt=""
                  draggable={false}
                  style={{
                    position: 'absolute',
                    left: `${-(region.normBox.x / region.normBox.width) * 100}%`,
                    top: `${-(region.normBox.y / region.normBox.height) * 100}%`,
                    width: `${100 / region.normBox.width}%`,
                    height: `${100 / region.normBox.height}%`,
                    maxWidth: 'none',
                    opacity: isSelected || isHovered ? 0.44 : 0.26,
                    filter: 'grayscale(30%)',
                  }}
                />
                <span
                  className="absolute inset-0"
                  style={{
                    background:
                      'repeating-linear-gradient(-45deg, rgba(215, 0, 21, 0.08) 0 6px, transparent 6px 12px)',
                  }}
                />
              </span>
            )}

            {/* 编号标 */}
            <span
              className="bl-redbox-tag absolute mono text-[10.5px] font-semibold px-1.5 leading-[18px] text-white pointer-events-none"
              style={{
                background: 'var(--redline, var(--accent))',
                ...badgeStyle,
              }}
            >
              {numLabel}
              {isDeleted ? ' · 已移除' : ''}
            </span>

            {(isSelected || isHovered) && (
              <div
                className="bl-redbox-tag absolute whitespace-nowrap max-w-[260px] truncate px-2.5 py-1 text-xs font-medium pointer-events-none"
                style={tooltipStyle}
              >
                <span className="mono mr-1.5 opacity-75">{numLabel}</span>
                {region.title}
              </div>
            )}
          </button>
        );
      })}
    </>
  );
};
