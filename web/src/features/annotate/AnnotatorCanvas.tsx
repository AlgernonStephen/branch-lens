import React, { type RefObject } from 'react';
import { resolveApiUrl } from '../../api';
import type { AnnotationResult, BranchNode } from '../../types';
import { RegionOverlay, type VerificationOverlayConfig } from './RegionOverlay';
import type { CanvasSubMode } from './SubModeSwitch';

interface AnnotatorCanvasProps {
  branches: BranchNode[];
  baseRef: string | null;
  targetRef: string | null;
  route: string;
  result: AnnotationResult | null;
  verificationOverlay?: VerificationOverlayConfig;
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
  onSelectRegion: (id: number) => void;
  onHoverRegion: (id: number | null) => void;
  onTargetChange: (ref: string) => void;
  onRunAnnotate: (forceRefresh?: boolean) => void;
  onBackToLiveCompare: () => void;
  onBackToTree: () => void;
}

export const AnnotatorCanvas: React.FC<AnnotatorCanvasProps> = ({
  branches,
  baseRef,
  targetRef,
  route,
  result,
  verificationOverlay,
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
  onSelectRegion,
  onHoverRegion,
  onTargetChange,
  onRunAnnotate,
  onBackToLiveCompare,
  onBackToTree,
}) => (
  <div className="flex-1 min-w-0 overflow-auto p-6 flex flex-col items-center justify-center">
    {loading ? (
      <div className="bl-empty-card max-w-md w-full text-center flex flex-col items-center">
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
      <div className="bl-empty-card max-w-md w-full">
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
      <div className="bl-empty-card max-w-lg w-full">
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
      <div className="w-full max-w-[1080px] flex flex-col">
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
          className="bl-frame bl-frame-primary relative w-full overflow-hidden bg-white select-none"
          style={{
            aspectRatio: `${result.imageSize.width} / ${result.imageSize.height}`,
            borderColor: effectiveMode === 'original' ? 'var(--accent)' : undefined,
          }}
        >
          {effectiveMode === 'slider' ? (
            <>
              <img
                src={resolveApiUrl(result.baseImageUrl)}
                alt="原版截图"
                draggable={false}
                className="absolute inset-0 w-full h-full object-contain"
              />
              <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${sliderPos}%)` }}>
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
                onMouseDown={onDragSliderStart}
                style={{ left: `${sliderPos}%`, background: 'var(--accent)' }}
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
              <img
                src={resolveApiUrl(
                  effectiveMode === 'original' ? result.baseImageUrl : result.targetImageUrl,
                )}
                alt="对比截图"
                draggable={false}
                className="w-full h-full object-contain block"
              />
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
            </>
          )}
        </div>
      </div>
    )}
  </div>
);
