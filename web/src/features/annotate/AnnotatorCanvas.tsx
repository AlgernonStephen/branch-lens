import React, { useEffect, useRef, useState, type RefObject } from 'react';
import { resolveApiUrl } from '../../api';
import type { AnnotationResult, BoundingBox, BranchNode } from '../../types';
import { RegionOverlay, type VerificationOverlayConfig } from './RegionOverlay';
import type { CanvasSubMode } from './SubModeSwitch';

interface AnnotatorCanvasProps {
  branches: BranchNode[];
  baseRef: string | null;
  targetRef: string | null;
  route: string;
  result: AnnotationResult | null;
  verificationOverlay?: VerificationOverlayConfig;
  chromeMissing?: boolean;
  drawMode?: boolean;
  loading: boolean;
  progressText: string;
  error: string | null;
  effectiveMode: CanvasSubMode;
  showBoxes: boolean;
  sliderPos: number;
  selectedId: number | null;
  hoveredId: number | null;
  stageRef: RefObject<HTMLDivElement | null>;
  onDragSliderStart: () => void;
  onCreateManualRegion?: (payload: { box: BoundingBox; normBox: BoundingBox }) => void;
  onSelectRegion: (id: number) => void;
  onHoverRegion: (id: number | null) => void;
  onTargetChange: (ref: string) => void;
  onRunAnnotate: (forceRefresh?: boolean) => void;
  onOpenEnvSettings?: () => void;
  onBackToLiveCompare: () => void;
  onBackToTree: () => void;
}

interface DragBoxState {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  width: number;
  height: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export const AnnotatorCanvas: React.FC<AnnotatorCanvasProps> = ({
  branches,
  baseRef,
  targetRef,
  route,
  result,
  verificationOverlay,
  chromeMissing = false,
  drawMode = false,
  loading,
  progressText,
  error,
  effectiveMode,
  showBoxes,
  sliderPos,
  selectedId,
  hoveredId,
  stageRef,
  onDragSliderStart,
  onCreateManualRegion,
  onSelectRegion,
  onHoverRegion,
  onTargetChange,
  onRunAnnotate,
  onOpenEnvSettings,
  onBackToLiveCompare,
  onBackToTree,
}) => {
  const [dragBox, setDragBox] = useState<DragBoxState | null>(null);
  const dragBoxRef = useRef<DragBoxState | null>(null);
  const dragRectRef = useRef<DOMRect | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const isDragging = dragBox !== null;
  const canDraw = Boolean(
    drawMode &&
      result &&
      effectiveMode !== 'slider' &&
      effectiveMode !== 'heatmap' &&
      !verificationOverlay &&
      onCreateManualRegion,
  );

  useEffect(() => {
    if (!canDraw) {
      dragBoxRef.current = null;
      dragRectRef.current = null;
      setDragBox(null);
    }
  }, [canDraw]);

  useEffect(() => {
    if (!isDragging || !result || !onCreateManualRegion) return;
    let rafId: number | null = null;
    let pendingPoint: { clientX: number; clientY: number } | null = null;

    const applyMovePoint = (clientX: number, clientY: number) => {
      const current = dragBoxRef.current;
      const cached = dragRectRef.current;
      const rect =
        cached && cached.width > 0 && cached.height > 0
          ? cached
          : stageRef.current?.getBoundingClientRect() ?? null;
      if (!current || !rect || rect.width <= 0 || rect.height <= 0) return;
      dragRectRef.current = rect;
      const curX = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const curY = Math.max(0, Math.min(rect.height, clientY - rect.top));
      const next: DragBoxState = {
        ...current,
        curX,
        curY,
        width: rect.width,
        height: rect.height,
      };
      dragBoxRef.current = next;
      const previewEl = previewRef.current;
      if (previewEl) {
        previewEl.style.left = `${(Math.min(next.startX, next.curX) / next.width) * 100}%`;
        previewEl.style.top = `${(Math.min(next.startY, next.curY) / next.height) * 100}%`;
        previewEl.style.width = `${(Math.abs(next.curX - next.startX) / next.width) * 100}%`;
        previewEl.style.height = `${(Math.abs(next.curY - next.startY) / next.height) * 100}%`;
      } else {
        setDragBox(next);
      }
    };

    const handleMove = (e: MouseEvent | PointerEvent) => {
      pendingPoint = { clientX: e.clientX, clientY: e.clientY };
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (pendingPoint) {
          const pt = pendingPoint;
          pendingPoint = null;
          applyMovePoint(pt.clientX, pt.clientY);
        }
      });
    };

    const handleResize = () => {
      dragRectRef.current = stageRef.current?.getBoundingClientRect() ?? null;
    };

    const handleUp = (e: MouseEvent | PointerEvent) => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      pendingPoint = null;
      const current = dragBoxRef.current;
      const cachedRect = dragRectRef.current;
      dragBoxRef.current = null;
      dragRectRef.current = null;
      setDragBox(null);
      if (!current) return;
      const rect =
        cachedRect && cachedRect.width > 0 && cachedRect.height > 0
          ? cachedRect
          : stageRef.current?.getBoundingClientRect() ?? null;
      const stageW = rect && rect.width > 0 ? rect.width : current.width;
      const stageH = rect && rect.height > 0 ? rect.height : current.height;
      const endX =
        rect && rect.width > 0
          ? Math.max(0, Math.min(rect.width, e.clientX - rect.left))
          : current.curX;
      const endY =
        rect && rect.height > 0
          ? Math.max(0, Math.min(rect.height, e.clientY - rect.top))
          : current.curY;
      const dx = Math.abs(endX - current.startX);
      const dy = Math.abs(endY - current.startY);

      // 过滤 < 8px 的误触微拖
      if (dx < 8 || dy < 8 || stageW <= 0 || stageH <= 0) return;

      const minX = Math.min(current.startX, endX);
      const minY = Math.min(current.startY, endY);
      const normBox: BoundingBox = {
        x: clamp01(minX / stageW),
        y: clamp01(minY / stageH),
        width: clamp01(dx / stageW),
        height: clamp01(dy / stageH),
      };
      // 与 PNG 截图实际像素坐标系（imageSize）对齐，确保后端 cropRegionPng 与视觉验收零偏移
      const baseW = result.imageSize.width || result.viewport?.width || 1280;
      const baseH = result.imageSize.height || result.viewport?.height || 800;
      const box: BoundingBox = {
        x: Math.round(normBox.x * baseW),
        y: Math.round(normBox.y * baseH),
        width: Math.max(1, Math.round(normBox.width * baseW)),
        height: Math.max(1, Math.round(normBox.height * baseH)),
      };
      onCreateManualRegion({ box, normBox });
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('mouseup', handleUp);
    window.addEventListener('resize', handleResize);
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('mouseup', handleUp);
      window.removeEventListener('resize', handleResize);
    };
  }, [isDragging, result, stageRef, onCreateManualRegion]);

  const handleStageDragStart = (
    e: React.PointerEvent<HTMLDivElement> | React.MouseEvent<HTMLDivElement>,
  ) => {
    if (!canDraw || e.button !== 0 || dragBoxRef.current) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    e.preventDefault();
    dragRectRef.current = rect;
    const startX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const startY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    const initial: DragBoxState = {
      startX,
      startY,
      curX: startX,
      curY: startY,
      width: rect.width,
      height: rect.height,
    };
    dragBoxRef.current = initial;
    setDragBox(initial);
  };

  const previewStyle =
    dragBox && dragBox.width > 0 && dragBox.height > 0
      ? {
          left: `${(Math.min(dragBox.startX, dragBox.curX) / dragBox.width) * 100}%`,
          top: `${(Math.min(dragBox.startY, dragBox.curY) / dragBox.height) * 100}%`,
          width: `${(Math.abs(dragBox.curX - dragBox.startX) / dragBox.width) * 100}%`,
          height: `${(Math.abs(dragBox.curY - dragBox.startY) / dragBox.height) * 100}%`,
        }
      : null;

  return (
  <div className="relative z-0 flex-1 min-w-0 h-full overflow-auto p-4 md:p-6 flex flex-col items-center">
    {loading ? (
      <div className="bl-empty-card max-w-md w-full my-auto text-center flex flex-col items-center">
        <div className="bl-spinner mb-4" />
        <div className="caps mb-1.5" style={{ color: 'var(--accent)' }}>
          ANALYZING
        </div>
        <div className="text-[18px] font-semibold mb-2">正在校图与生成批注</div>
        <p className="text-[13px] mono" style={{ color: 'var(--muted)' }}>
          {progressText || '正在抓取双版本画面…'}
        </p>
      </div>
    ) : error ? (
      <div className="bl-empty-card max-w-md w-full my-auto">
        <div className="caps mb-2" style={{ color: 'var(--redline, var(--accent))' }}>
          ■ 分析失败
        </div>
        <p className="text-[13px] mb-5 break-all" style={{ color: 'var(--muted)' }}>
          {error}
        </p>
        <div className="flex items-center gap-4 text-[13px]">
          <button type="button" onClick={() => onRunAnnotate(true)} className="sheet-btn sheet-btn-primary">
            重试分析 →
          </button>
          <button
            type="button"
            onClick={onBackToLiveCompare}
            className="hover:underline underline-offset-4"
            style={{ color: 'var(--muted)' }}
          >
            返回实时对比
          </button>
        </div>
      </div>
    ) : !result ? (
      <div className="bl-empty-card max-w-lg w-full my-auto">
        <div className="caps mb-2">REDLINE VISUAL DIFF</div>
        <h2 className="text-[28px] font-semibold tracking-tight leading-tight">红框视觉校图</h2>
        <p className="text-[13.5px] leading-relaxed mt-3 mb-5" style={{ color: 'var(--muted)' }}>
          自动抓取 <span className="mono font-medium" style={{ color: 'var(--ink)' }}>{baseRef || '原版'}</span> 与{' '}
          <span className="mono font-medium" style={{ color: 'var(--accent)' }}>{targetRef || '待选目标分支'}</span> 在路由{' '}
          <span className="mono">{route}</span> 的真实渲染画面，精准框选每处视觉变动并支持一键闪看原版。
        </p>

        {!targetRef ? (
          <div>
            <div className="text-xs font-medium mb-2.5" style={{ color: 'var(--faint)' }}>
              快速点选一个目标分支立即开始分析：
            </div>
            <div className="flex flex-wrap gap-2 mb-4">
              {branches
                .filter((b) => b.ref !== baseRef && !b.isBase)
                .slice(0, 6)
                .map((b) => (
                  <button
                    key={b.ref}
                    type="button"
                    onClick={() => onTargetChange(b.ref)}
                    className="bl-pill-action text-[13px] font-medium"
                  >
                    {b.label}
                  </button>
                ))}
            </div>
            <button type="button" onClick={onBackToTree} className="sheet-link text-[13px]">
              ← 返回分支树挑选
            </button>
          </div>
        ) : chromeMissing ? (
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              disabled
              className="sheet-btn disabled:opacity-45"
              title="需先安装或配置本机 Chrome 后才能运行红框截图批注"
            >
              开始红框批注 →
            </button>
            <button
              type="button"
              onClick={onOpenEnvSettings}
              data-testid="annotate-open-chrome-guide"
              className="sheet-btn sheet-btn-accent"
            >
              查看本机 Chrome 配置 →
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onRunAnnotate(false)}
            disabled={!baseRef || !targetRef}
            className="sheet-btn sheet-btn-primary"
          >
            开始红框批注 →
          </button>
        )}
      </div>
    ) : (
      <div className="w-full max-w-[1280px] my-auto flex flex-col">
        {/* 画布顶部极简标尺 */}
        <div className="w-full flex items-baseline justify-between mb-2.5 text-[11px] flex-wrap gap-2">
          <span className="mono" style={{ color: effectiveMode === 'original' ? 'var(--accent)' : 'var(--muted)' }}>
            {effectiveMode === 'original'
              ? `原版 · ${result.baseRef}`
              : effectiveMode === 'heatmap'
                ? '像素差异热力图'
                : effectiveMode === 'slider'
                  ? `左：${result.baseRef}  /  右：${result.targetRef}`
                  : `新版 · ${result.targetRef}`}
          </span>
          {verificationOverlay && (
            <div className="flex items-center gap-3 text-[11px] flex-wrap" data-verify-legend="true">
              <span className="inline-flex items-center gap-1">
                <span className="inline-block w-3 h-2" style={{ border: '2px solid #16a34a', background: 'rgba(22, 163, 74, 0.14)' }} />
                <span>命中原批注</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block w-3 h-2" style={{ border: '2px solid #d97706', background: 'rgba(217, 119, 6, 0.1)' }} />
                <span>未命中原批注</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block w-3 h-2" style={{ border: '2px dashed #dc2626', background: 'rgba(220, 38, 38, 0.1)' }} />
                <span>副作用区域</span>
              </span>
            </div>
          )}
          <span className="mono" style={{ color: 'var(--faint)' }}>
            {result.imageSize.width}×{result.imageSize.height} · 差异 {(result.totalDiffRatio * 100).toFixed(2)}%
          </span>
        </div>

        {/* 图版框 */}
        <div
          ref={stageRef}
          data-testid="annotator-stage"
          data-draw-mode={canDraw ? 'true' : undefined}
          onPointerDown={handleStageDragStart}
          onMouseDown={handleStageDragStart}
          className={`bl-frame bl-frame-primary bl-frame-body relative w-full overflow-hidden bg-white select-none ${
            canDraw ? 'cursor-crosshair' : ''
          }`}
          style={
            {
              aspectRatio: `${result.imageSize.width} / ${result.imageSize.height}`,
              borderColor: effectiveMode === 'original' ? 'var(--accent)' : undefined,
              cursor: canDraw ? 'crosshair' : undefined,
              '--bl-slider-pos': `${sliderPos}%`,
            } as React.CSSProperties
          }
        >
          {effectiveMode === 'slider' ? (
            <>
              <img
                src={resolveApiUrl(result.baseImageUrl)}
                alt="原版截图"
                draggable={false}
                className="absolute inset-0 w-full h-full object-contain"
              />
              <div
                className="absolute inset-0"
                style={{ clipPath: 'inset(0 0 0 var(--bl-slider-pos, 50%))' }}
              >
                <img
                  src={resolveApiUrl(result.targetImageUrl)}
                  alt="新版截图"
                  draggable={false}
                  className="w-full h-full object-contain"
                />
              </div>
              <RegionOverlay
                regions={result.regions}
                showBoxes={showBoxes}
                effectiveMode={effectiveMode}
                baseImageUrl={result.baseImageUrl}
                imageSize={result.imageSize}
                verificationOverlay={verificationOverlay}
                selectedId={selectedId}
                hoveredId={hoveredId}
                onSelectRegion={onSelectRegion}
                onHoverRegion={onHoverRegion}
              />
              <div
                data-testid="annotator-slider-handle"
                onPointerDown={(e) => {
                  e.preventDefault();
                  onDragSliderStart();
                }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onDragSliderStart();
                }}
                style={{ left: 'var(--bl-slider-pos, 50%)', background: 'var(--accent)' }}
                className="absolute top-0 bottom-0 w-[2px] -ml-[1px] cursor-ew-resize z-30"
              >
                <div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 left-1/2 w-6 h-10 flex items-center justify-center mono text-[11px] text-white"
                  style={{ background: 'var(--accent)' }}
                >
                  ⇄
                </div>
              </div>
            </>
          ) : effectiveMode === 'heatmap' ? (
            <>
              {/* 底层叠入 24% 原版参考轮廓，让红色像素差异点拥有清晰空间坐标 */}
              <img
                src={resolveApiUrl(result.baseImageUrl)}
                alt="差异底图参考"
                draggable={false}
                className="w-full h-full object-contain block opacity-25 grayscale"
              />
              <img
                src={resolveApiUrl(result.diffImageUrl)}
                alt="像素差异热力图"
                draggable={false}
                className="absolute inset-0 w-full h-full object-contain block pointer-events-none"
              />
            </>
          ) : (
            <>
              {/* 双图预载叠加：按 Space 闪看原版时仅切换 opacity/visibility，避免重改 img.src 导致闪屏与重新解码 */}
              <img
                src={resolveApiUrl(result.targetImageUrl)}
                alt="新版截图"
                data-testid="annotator-target-image"
                data-visible={effectiveMode !== 'original' ? 'true' : 'false'}
                aria-hidden={effectiveMode === 'original' || undefined}
                draggable={false}
                className="w-full h-full object-contain block"
                style={{
                  opacity: effectiveMode === 'original' ? 0 : 1,
                  visibility: effectiveMode === 'original' ? 'hidden' : 'visible',
                }}
              />
              <img
                src={resolveApiUrl(result.baseImageUrl)}
                alt="原版截图"
                data-testid="annotator-base-image"
                data-visible={effectiveMode === 'original' ? 'true' : 'false'}
                aria-hidden={effectiveMode !== 'original' || undefined}
                draggable={false}
                className="absolute inset-0 w-full h-full object-contain block pointer-events-none"
                style={{
                  opacity: effectiveMode === 'original' ? 1 : 0,
                  visibility: effectiveMode === 'original' ? 'visible' : 'hidden',
                }}
              />
              <RegionOverlay
                regions={result.regions}
                showBoxes={showBoxes}
                effectiveMode={effectiveMode}
                baseImageUrl={result.baseImageUrl}
                imageSize={result.imageSize}
                verificationOverlay={verificationOverlay}
                drawMode={canDraw}
                selectedId={selectedId}
                hoveredId={hoveredId}
                onSelectRegion={onSelectRegion}
                onHoverRegion={onHoverRegion}
              />
            </>
          )}

          {previewStyle && (
            <div
              ref={previewRef}
              data-testid="manual-draw-preview"
              className="absolute pointer-events-none z-40"
              style={{
                ...previewStyle,
                border: '2px dashed var(--accent)',
                background: 'var(--accent-soft)',
              }}
            />
          )}
        </div>
      </div>
    )}
  </div>
  );
};
