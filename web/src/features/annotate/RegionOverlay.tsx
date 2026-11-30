import React from 'react';
import { resolveApiUrl } from '../../api';
import { isManualRegion } from '../../stores/annotationStore';
import type { AnnotatedRegion, RouteSideEffect } from '../../types';
import type { CanvasSubMode } from './SubModeSwitch';

export interface VerificationOverlayConfig {
  /** 原批注目标区域（实线框：命中为绿色，未命中为琥珀色实线） */
  targetRegions: AnnotatedRegion[];
  /** 已命中的原批注区域 ID */
  hitRegions: number[];
  /** 副作用区域（主路由区域以红色虚线框展示） */
  sideEffects: AnnotatedRegion[];
  /** 受影响的其他路由 */
  otherRouteEffects?: RouteSideEffect[];
  insideChanged?: number;
  outsideChanged?: number;
  outsideRatio?: number;
  hitRate?: number;
  passed: boolean | null;
  skipped?: boolean;
  reason?: string;
  legacy?: boolean;
  note?: string;
}

interface RegionOverlayProps {
  regions: AnnotatedRegion[];
  showBoxes: boolean;
  effectiveMode: CanvasSubMode;
  baseImageUrl?: string;
  imageSize?: { width: number; height: number };
  verificationOverlay?: VerificationOverlayConfig;
  drawMode?: boolean;
  selectedId: number | null;
  hoveredId: number | null;
  onSelectRegion: (id: number) => void;
  onHoverRegion: (id: number | null) => void;
}

function resolveNormBox(
  region: AnnotatedRegion,
  imageSize?: { width: number; height: number },
): { x: number; y: number; width: number; height: number } {
  if (
    region.normBox &&
    Number.isFinite(region.normBox.width) &&
    Number.isFinite(region.normBox.height) &&
    region.normBox.width > 0 &&
    region.normBox.height > 0
  ) {
    return region.normBox;
  }
  const w = imageSize?.width || 1280;
  const h = imageSize?.height || 800;
  return {
    x: region.box.x / w,
    y: region.box.y / h,
    width: region.box.width / w,
    height: region.box.height / h,
  };
}

export const RegionOverlay: React.FC<RegionOverlayProps> = ({
  regions,
  showBoxes,
  effectiveMode,
  baseImageUrl,
  imageSize,
  verificationOverlay,
  drawMode = false,
  selectedId,
  hoveredId,
  onSelectRegion,
  onHoverRegion,
}) => {
  if (!showBoxes || effectiveMode === 'heatmap') return null;

  if (verificationOverlay) {
    const hitSet = new Set(verificationOverlay.hitRegions);
    const otherRoutePrefixes = (verificationOverlay.otherRouteEffects ?? []).map(
      (r) => `[${r.route}]`,
    );
    const primarySideEffects = verificationOverlay.sideEffects.filter(
      (se) => !otherRoutePrefixes.some((prefix) => se.title.startsWith(prefix)),
    );

    return (
      <>
        {/* 1. 原批注目标区域：实线框（命中为绿色，未命中为琥珀色） */}
        {verificationOverlay.targetRegions.map((target) => {
          const isHit = hitSet.has(target.id);
          const norm = resolveNormBox(target, imageSize);
          const numLabel = String(target.id).padStart(2, '0');
          const nearTop = norm.y < 0.05;
          const color = isHit ? '#16a34a' : '#d97706';
          const fill = isHit ? 'rgba(22, 163, 74, 0.14)' : 'rgba(217, 119, 6, 0.1)';
          return (
            <div
              key={`target-${target.id}`}
              data-verify-box={isHit ? 'hit' : 'missed'}
              data-border-style="solid"
              style={{
                left: `${norm.x * 100}%`,
                top: `${norm.y * 100}%`,
                width: `${norm.width * 100}%`,
                height: `${norm.height * 100}%`,
                border: `2px solid ${color}`,
                background: fill,
              }}
              className="bl-redbox absolute pointer-events-none z-20"
              aria-label={`原批注区域 ${numLabel}（${isHit ? '已命中' : '未命中'}）：${target.title}`}
            >
              <span
                className="bl-redbox-tag absolute mono text-[10.5px] font-semibold px-1.5 leading-[18px] text-white whitespace-nowrap"
                style={{
                  background: color,
                  ...(nearTop ? { bottom: -19, left: -1 } : { top: -19, left: -1 }),
                }}
              >
                目标 {numLabel} · {isHit ? '已命中' : '未命中'}
              </span>
            </div>
          );
        })}

        {/* 2. 副作用区域：红色虚线框 */}
        {primarySideEffects.map((sideEffect, idx) => {
          const isSelected = selectedId === sideEffect.id;
          const isHovered = hoveredId === sideEffect.id;
          const norm = resolveNormBox(sideEffect, imageSize);
          const numLabel = String(sideEffect.id).padStart(2, '0');
          const nearTop = norm.y < 0.05;
          return (
            <button
              key={`side-effect-${sideEffect.id}-${idx}`}
              type="button"
              data-verify-box="side-effect"
              data-border-style="dashed"
              onClick={() => onSelectRegion(sideEffect.id)}
              onMouseEnter={() => onHoverRegion(sideEffect.id)}
              onMouseLeave={() => onHoverRegion(null)}
              style={{
                left: `${norm.x * 100}%`,
                top: `${norm.y * 100}%`,
                width: `${norm.width * 100}%`,
                height: `${norm.height * 100}%`,
                border: `${isSelected ? 2.5 : 2}px dashed #dc2626`,
                background:
                  isSelected || isHovered
                    ? 'rgba(220, 38, 38, 0.2)'
                    : 'rgba(220, 38, 38, 0.1)',
              }}
              className={`bl-redbox absolute cursor-pointer text-left transition-colors ${
                isSelected || isHovered ? 'z-30' : 'z-20'
              }`}
              aria-label={`副作用区域 ${numLabel}：${sideEffect.title}`}
            >
              <span
                className="bl-redbox-tag absolute mono text-[10.5px] font-semibold px-1.5 leading-[18px] text-white whitespace-nowrap pointer-events-none"
                style={{
                  background: '#dc2626',
                  ...(nearTop ? { bottom: -19, left: -1 } : { top: -19, left: -1 }),
                }}
              >
                副作用 {numLabel}
              </span>
            </button>
          );
        })}
      </>
    );
  }

  return (
    <>
      {regions.map((region) => {
        const isSelected = selectedId === region.id;
        const isHovered = hoveredId === region.id;
        const isManual = isManualRegion(region);
        const numLabel = String(region.id).padStart(2, '0');
        const displayTitle = region.title.trim() || `未命名批注 #${region.id}`;
        const nearTop = region.normBox.y < 0.05;
        const nearRight = region.normBox.x + region.normBox.width > 0.62;
        const nearBottom = region.normBox.y + region.normBox.height > 0.84;
        const isDeleted = region.category === '删除';
        const showDeletedGhost = isDeleted && effectiveMode === 'annotated' && !!baseImageUrl;
        const strokeColor = isManual ? 'var(--accent)' : 'var(--redline, var(--accent))';
        const softFill = isManual ? 'var(--accent-soft)' : 'var(--redline-soft, var(--accent-soft))';

        // 编号角标优先放框外左上角，避免压住被测元素文字；贴顶时优先放框外左下角或右上角
        const badgeStyle: React.CSSProperties = !nearTop
          ? { top: -19, left: -1 }
          : !nearBottom
            ? { bottom: -19, left: -1 }
            : { top: 2, right: 2 };

        // 悬浮标题气泡避开编号角标与画布边界，并附加描边与阴影避免深色模式在白底截图上融合
        const tooltipChromeStyle: React.CSSProperties = {
          background: 'var(--ink)',
          color: 'var(--bg)',
          border: '1px solid var(--border, rgba(15, 23, 42, 0.22))',
          boxShadow:
            '0 4px 12px rgba(15, 23, 42, 0.24), 0 1px 3px rgba(15, 23, 42, 0.14), inset 0 0 0 0.5px rgba(255, 255, 255, 0.14)',
        };
        const tooltipStyle: React.CSSProperties =
          nearTop && nearBottom
            ? {
                ...tooltipChromeStyle,
                top: 24,
                right: 2,
              }
            : {
                ...tooltipChromeStyle,
                right: nearRight ? 0 : undefined,
                left: nearRight ? undefined : 0,
                top: nearBottom ? -30 : undefined,
                bottom: nearBottom ? undefined : nearTop ? -46 : -30,
              };

        return (
          <button
            key={region.id}
            type="button"
            data-region-id={region.id}
            data-region-source={isManual ? 'manual' : 'auto'}
            onClick={() => onSelectRegion(region.id)}
            onMouseEnter={() => onHoverRegion(region.id)}
            onMouseLeave={() => onHoverRegion(null)}
            style={{
              left: `${region.normBox.x * 100}%`,
              top: `${region.normBox.y * 100}%`,
              width: `${region.normBox.width * 100}%`,
              height: `${region.normBox.height * 100}%`,
              border: `${isSelected ? 2 : 1.5}px ${isDeleted || isManual ? 'dashed' : 'solid'} ${strokeColor}`,
              background: isSelected || isHovered ? softFill : 'transparent',
            }}
            className={`bl-redbox absolute text-left transition-colors ${
              drawMode ? 'pointer-events-none' : 'cursor-pointer'
            } ${isSelected || isHovered ? 'z-20' : 'z-10'}`}
            aria-label={`${isManual ? '手动批注' : '批注'} ${numLabel}：${displayTitle}`}
          >
            {/* 已删除区域：叠加原版虚影切片 + 细斜纹，无需按住空格即可一眼看清被移除的元素 */}
            {showDeletedGhost && region.normBox.width > 0 && region.normBox.height > 0 && (
              <span
                aria-hidden="true"
                className="absolute inset-0 overflow-hidden pointer-events-none"
                style={{ borderRadius: 'inherit' }}
              >
                <img
                  src={resolveApiUrl(baseImageUrl)}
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
              className="bl-redbox-tag absolute mono text-[10.5px] font-semibold px-1.5 leading-[18px] text-white pointer-events-none whitespace-nowrap"
              style={{
                background: strokeColor,
                ...badgeStyle,
              }}
            >
              {isManual ? `手动 ${numLabel}` : numLabel}
              {isDeleted ? ' · 已移除' : ''}
            </span>

            {(isSelected || isHovered) && (
              <div
                data-testid={`region-tooltip-${region.id}`}
                className="bl-redbox-tag absolute whitespace-nowrap max-w-[260px] truncate px-2.5 py-1 text-xs font-medium pointer-events-none"
                style={tooltipStyle}
              >
                <span className="mono mr-1.5 opacity-75">{numLabel}</span>
                {displayTitle}
              </div>
            )}
          </button>
        );
      })}
    </>
  );
};
