import React, { type RefObject } from 'react';
import { useRepoStore, type ViewportPreset } from '../../../stores';
import type { BranchNode, PreviewInstance } from '../../../types';
import type { CompareViewMode } from '../CompareToolbar';
import { BlendView } from './BlendView';
import { FramePlaceholder } from './FramePlaceholder';
import { OnionView } from './OnionView';
import { SingleView } from './SingleView';
import { SliderView } from './SliderView';
import { SplitView } from './SplitView';
import { computeStageLayout } from './stageLayout';

interface StageCanvasProps {
  viewMode: CompareViewMode;
  holdingOriginal: boolean;
  sliderPos: number;
  opacity: number;
  draggingSlider: boolean;
  viewport: ViewportPreset;
  branches: BranchNode[];
  baseRef: string | null;
  targetRef: string | null;
  baseLabel: string;
  targetLabel: string;
  baseUrl: string | null;
  targetUrl: string | null;
  /** 稳定的 iframe 实际加载 src（SPA 无刷新导航时保持不变，避免重设 src 触发整页白屏重载） */
  baseFrameSrc?: string | null;
  targetFrameSrc?: string | null;
  onFrameLoadA?: () => void;
  onFrameLoadB?: () => void;
  baseInst: PreviewInstance | undefined;
  targetInst: PreviewInstance | undefined;
  sliderContainerRef: RefObject<HTMLDivElement | null>;
  sliderPercentRef?: RefObject<HTMLSpanElement | null>;
  iframeARef: RefObject<HTMLIFrameElement | null>;
  iframeBRef: RefObject<HTMLIFrameElement | null>;
  stageActive?: boolean;
  onDragStart: () => void;
  onBaseChange: (ref: string) => void;
  onTargetChange: (ref: string) => void;
  onRetryStart: (ref: string) => void;
  onBackToTree: () => void;
  onOpenLogs: () => void;
}

/**
 * 统一的视图画布：在全部 5 种视图模式及“按住看原版”之间切换时，
 * 始终保持 iframe-a 与 iframe-b 在 React 树中的节点层级与 key 恒定不变，
 * 避免切换模式引发 iframe 重新挂载、预览刷新和登录态丢失。
 */
export const StageCanvas: React.FC<StageCanvasProps> = ({
  viewMode,
  holdingOriginal,
  sliderPos,
  opacity,
  draggingSlider,
  viewport,
  branches,
  baseRef,
  targetRef,
  baseLabel,
  targetLabel,
  baseUrl,
  targetUrl,
  baseFrameSrc,
  targetFrameSrc,
  onFrameLoadA,
  onFrameLoadB,
  baseInst,
  targetInst,
  sliderContainerRef,
  sliderPercentRef,
  iframeARef,
  iframeBRef,
  stageActive = true,
  onDragStart,
  onBaseChange,
  onTargetChange,
  onRetryStart,
  onBackToTree,
  onOpenLogs,
}) => {
  const resolvedBaseFrameSrc = baseFrameSrc !== undefined ? baseFrameSrc : baseUrl;
  const resolvedTargetFrameSrc = targetFrameSrc !== undefined ? targetFrameSrc : targetUrl;
  // 仅在对应槽位未就绪（渲染 FramePlaceholder）时订阅实时日志，双侧 iframe 就绪后零重渲染开销
  const baseLiveLogs = useRepoStore((s) =>
    !resolvedBaseFrameSrc && baseRef ? s.instanceLogsByRef[baseRef] : undefined,
  );
  const targetLiveLogs = useRepoStore((s) =>
    !resolvedTargetFrameSrc && targetRef ? s.instanceLogsByRef[targetRef] : undefined,
  );
  const layout = computeStageLayout({
    viewMode,
    holdingOriginal,
    sliderPos,
    opacity,
    draggingSlider,
    viewport,
    baseUrl,
    targetUrl,
    stageActive,
  });

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {layout.showHoldingOriginal ? (
        <div className="w-full mb-2.5 flex items-baseline justify-between text-[13px] shrink-0">
          <span className="mono font-medium" style={{ color: 'var(--accent)' }}>
            ■ 正在闪看原版 · {baseLabel}
          </span>
          <span className="caps">松开 SPACE 恢复</span>
        </div>
      ) : layout.isOverlayReady ? (
        <div className="mb-2.5 flex items-center justify-between gap-3 text-xs shrink-0 flex-wrap">
          {viewMode === 'slider' ? (
            <SliderView.Legend
              baseLabel={baseLabel}
              targetLabel={targetLabel}
              sliderPos={sliderPos}
              percentRef={sliderPercentRef}
            />
          ) : viewMode === 'blend' ? (
            <BlendView.Legend baseLabel={baseLabel} targetLabel={targetLabel} />
          ) : (
            <OnionView.Legend baseLabel={baseLabel} targetLabel={targetLabel} opacity={opacity} />
          )}
        </div>
      ) : null}

      <div key="viewport-scroll-outer" className={layout.outerScrollClass} style={layout.outerScrollStyle}>
        <div
          key="canvas-inner"
          ref={sliderContainerRef}
          className={layout.canvasInnerClass}
          style={layout.canvasInnerStyle}
        >
          {/* 槽位 A：始终保持 slot-a > host-a > iframe-a 路径与 key 不变 */}
          <div key="slot-a" className={layout.slotAClass} aria-hidden={layout.hiddenA ? 'true' : undefined}>
            {layout.isSplitMode ? <SplitView.Header slot="A" label={baseLabel} url={baseUrl} /> : null}
            <div key="host-a" className={layout.hostAClass} style={layout.hostAStyle}>
              {resolvedBaseFrameSrc ? (
                <iframe
                  key="iframe-a"
                  ref={iframeARef}
                  src={resolvedBaseFrameSrc}
                  onLoad={onFrameLoadA}
                  title={
                    layout.showHoldingOriginal
                      ? '原版快览'
                      : layout.isOverlayReady
                        ? '叠加原版'
                        : `原版-${baseRef}`
                  }
                  aria-hidden={layout.hiddenA ? 'true' : undefined}
                  tabIndex={layout.hiddenA ? -1 : undefined}
                  style={layout.iframeAStyle}
                  className={layout.iframeAClass}
                />
              ) : (
                <div className="w-full h-full flex" style={{ background: 'var(--bg)' }}>
                  <FramePlaceholder
                    role="原版分支 A"
                    branchRef={baseRef}
                    inst={baseInst}
                    liveLogs={baseLiveLogs}
                    branches={branches}
                    baseRef={baseRef}
                    targetRef={targetRef}
                    onBaseChange={onBaseChange}
                    onTargetChange={onTargetChange}
                    onRetryStart={onRetryStart}
                    onBackToTree={onBackToTree}
                    onOpenLogs={onOpenLogs}
                  />
                </div>
              )}
            </div>
            {layout.isOverlayPending && baseUrl ? (
              <div
                key="ready-a"
                className="flex-1 flex items-center justify-center text-sm"
                style={{ color: 'var(--muted)' }}
              >
                原版 A 已就绪
              </div>
            ) : null}
          </div>

          {/* 槽位 B：始终保持 slot-b > host-b > iframe-b 路径与 key 不变 */}
          <div
            key="slot-b"
            className={layout.slotBClass}
            style={layout.slotBStyle}
            aria-hidden={layout.hiddenB ? 'true' : undefined}
          >
            {layout.isSplitMode ? (
              <SplitView.Header slot="B" label={targetLabel} url={targetUrl} />
            ) : layout.isSingleMode ? (
              <SingleView.Header label={targetLabel} url={targetUrl} />
            ) : null}
            <div key="host-b" className={layout.hostBClass} style={layout.hostBStyle}>
              {resolvedTargetFrameSrc ? (
                <iframe
                  key="iframe-b"
                  ref={iframeBRef}
                  src={resolvedTargetFrameSrc}
                  onLoad={onFrameLoadB}
                  title={
                    layout.isSingleMode
                      ? `独览-${targetRef}`
                      : layout.isOverlayReady
                        ? '叠加新版'
                        : `新版-${targetRef}`
                  }
                  aria-hidden={layout.hiddenB ? 'true' : undefined}
                  tabIndex={layout.hiddenB ? -1 : undefined}
                  style={layout.iframeBStyle}
                  className={layout.iframeBClass}
                />
              ) : (
                <div className="w-full h-full flex" style={{ background: 'var(--bg)' }}>
                  <FramePlaceholder
                    role="对比分支 B"
                    branchRef={targetRef}
                    inst={targetInst}
                    liveLogs={targetLiveLogs}
                    isTargetSlot
                    branches={branches}
                    baseRef={baseRef}
                    targetRef={targetRef}
                    onBaseChange={onBaseChange}
                    onTargetChange={onTargetChange}
                    onRetryStart={onRetryStart}
                    onBackToTree={onBackToTree}
                    onOpenLogs={onOpenLogs}
                  />
                </div>
              )}
            </div>
            {layout.isOverlayPending && targetUrl ? (
              <div
                key="ready-b"
                className="flex-1 flex items-center justify-center text-sm"
                style={{ color: 'var(--muted)' }}
              >
                对比版 B 已就绪
              </div>
            ) : null}
          </div>

          {layout.isOverlayReady && viewMode === 'slider' ? (
            <SliderView.Handle sliderPos={sliderPos} onDragStart={onDragStart} />
          ) : null}
        </div>
      </div>
    </div>
  );
};
