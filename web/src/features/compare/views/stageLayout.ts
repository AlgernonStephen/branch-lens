import type React from 'react';
import type { ViewportPreset } from '../../../stores';
import type { CompareViewMode } from '../CompareToolbar';
import { BlendView } from './BlendView';
import { OnionView } from './OnionView';
import { SingleView } from './SingleView';
import { SliderView } from './SliderView';
import { SplitView } from './SplitView';

export interface StageLayoutInput {
  viewMode: CompareViewMode;
  holdingOriginal: boolean;
  sliderPos: number;
  opacity: number;
  draggingSlider: boolean;
  viewport: ViewportPreset;
  baseUrl: string | null;
  targetUrl: string | null;
  stageActive?: boolean;
}

export interface StageLayout {
  showHoldingOriginal: boolean;
  isSplitMode: boolean;
  isSingleMode: boolean;
  isOverlayReady: boolean;
  isOverlayPending: boolean;
  hiddenA: boolean;
  hiddenB: boolean;
  outerScrollClass: string;
  outerScrollStyle: React.CSSProperties | undefined;
  canvasInnerClass: string;
  canvasInnerStyle: React.CSSProperties | undefined;
  slotAClass: string;
  slotBClass: string;
  slotBStyle: React.CSSProperties | undefined;
  hostAClass: string;
  hostAStyle: React.CSSProperties | undefined;
  hostBClass: string;
  hostBStyle: React.CSSProperties | undefined;
  iframeAClass: string;
  iframeAStyle: React.CSSProperties | undefined;
  iframeBClass: string;
  iframeBStyle: React.CSSProperties | undefined;
}

export function computeHiddenSlots(
  viewMode: CompareViewMode,
  holdingOriginal: boolean,
  baseUrl: string | null,
  targetUrl: string | null,
): { a: boolean; b: boolean } {
  const showHoldingOriginal = holdingOriginal && !!baseUrl;
  const isOverlayPending =
    !showHoldingOriginal &&
    (viewMode === 'slider' || viewMode === 'blend' || viewMode === 'onion') &&
    (!baseUrl || !targetUrl);
  return {
    a: (!showHoldingOriginal && viewMode === 'single') || (isOverlayPending && !!baseUrl),
    b: showHoldingOriginal || (isOverlayPending && !!targetUrl),
  };
}

export function computeStageLayout(input: StageLayoutInput): StageLayout {
  const {
    viewMode,
    holdingOriginal,
    sliderPos,
    opacity,
    draggingSlider,
    viewport,
    baseUrl,
    targetUrl,
    stageActive = true,
  } = input;
  const isAutoViewport = viewport.id === 'auto';
  const frameBoxStyle: React.CSSProperties = isAutoViewport
    ? { width: '100%', height: '100%' }
    : { width: `${viewport.width}px`, height: `${viewport.height}px`, flexShrink: 0 };
  const viewportHostClass = isAutoViewport
    ? 'flex-1 min-h-0 flex items-stretch justify-stretch overflow-hidden bg-white'
    : 'flex-1 min-h-0 overflow-auto p-3';

  const showHoldingOriginal = holdingOriginal && !!baseUrl;
  const isOverlayMode =
    !showHoldingOriginal && (viewMode === 'slider' || viewMode === 'blend' || viewMode === 'onion');
  const isOverlayReady = isOverlayMode && !!baseUrl && !!targetUrl;
  const isOverlayPending = isOverlayMode && (!baseUrl || !targetUrl);
  const isSplitMode = !showHoldingOriginal && viewMode === 'split';
  const isSingleMode = !showHoldingOriginal && viewMode === 'single';
  const rawHidden = computeHiddenSlots(viewMode, holdingOriginal, baseUrl, targetUrl);
  const hiddenA = !stageActive || rawHidden.a;
  const hiddenB = !stageActive || rawHidden.b;

  const slotBStyle: React.CSSProperties | undefined = isOverlayReady
    ? viewMode === 'slider'
      ? SliderView.getOverlayStyle(sliderPos, draggingSlider)
      : viewMode === 'blend'
        ? BlendView.getOverlayStyle()
        : OnionView.getOverlayStyle(opacity)
    : undefined;

  const baseIframeAStyle: React.CSSProperties | undefined =
    showHoldingOriginal || isOverlayReady
      ? undefined
      : { ...frameBoxStyle, border: isAutoViewport ? 0 : '1px solid var(--hair-strong)' };

  const baseIframeBStyle: React.CSSProperties | undefined = isOverlayReady
    ? undefined
    : { ...frameBoxStyle, border: isAutoViewport ? 0 : '1px solid var(--hair-strong)' };

  return {
    showHoldingOriginal,
    isSplitMode,
    isSingleMode,
    isOverlayReady,
    isOverlayPending,
    hiddenA,
    hiddenB,
    outerScrollClass: showHoldingOriginal
      ? viewportHostClass
      : isOverlayReady
        ? isAutoViewport
          ? 'flex-1 min-h-0 flex'
          : 'flex-1 min-h-0 overflow-auto p-1'
        : 'flex-1 min-h-0 flex flex-col',
    outerScrollStyle: showHoldingOriginal
      ? { background: isAutoViewport ? undefined : 'var(--surface)' }
      : undefined,
    canvasInnerClass: showHoldingOriginal
      ? `bl-frame bl-frame-body bg-white ${isAutoViewport ? '' : 'mx-auto'}`
      : isSplitMode
        ? SplitView.containerClass
        : isSingleMode
          ? SingleView.containerClass
          : isOverlayReady
            ? `bl-frame bl-frame-primary bl-frame-body relative overflow-hidden bg-white select-none ${
                isAutoViewport ? '' : 'mx-auto'
              }`
            : 'bl-split-grid w-full h-full grid grid-cols-2 gap-6 min-h-0 min-w-0',
    canvasInnerStyle: showHoldingOriginal
      ? { ...frameBoxStyle, border: '2px solid var(--accent)' }
      : isOverlayReady
        ? ({
            ...frameBoxStyle,
            ...(viewMode === 'slider' ? { '--bl-slider-pos': `${sliderPos}%` } : {}),
          } as React.CSSProperties)
        : undefined,
    slotAClass: showHoldingOriginal
      ? 'w-full h-full'
      : isSplitMode
        ? SplitView.slotAClass
        : isSingleMode
          ? 'hidden'
          : isOverlayReady
            ? 'absolute inset-0'
            : 'bl-frame flex min-w-0 min-h-0',
    slotBClass: showHoldingOriginal
      ? 'hidden'
      : isSplitMode
        ? SplitView.slotBClass
        : isSingleMode
          ? SingleView.slotBClass
          : isOverlayReady
            ? 'absolute inset-0'
            : 'bl-frame bl-frame-primary flex min-w-0 min-h-0',
    slotBStyle,
    hostAClass:
      showHoldingOriginal || isOverlayReady
        ? 'w-full h-full'
        : isOverlayPending
          ? baseUrl
            ? 'hidden'
            : 'w-full h-full flex'
          : viewportHostClass,
    hostAStyle: isSplitMode
      ? { background: baseUrl ? (isAutoViewport ? '#ffffff' : 'var(--surface)') : 'var(--bg)' }
      : isOverlayPending && !baseUrl
        ? { background: 'var(--bg)' }
        : undefined,
    hostBClass: isOverlayReady
      ? 'w-full h-full'
      : isOverlayPending
        ? targetUrl
          ? 'hidden'
          : 'w-full h-full flex'
        : viewportHostClass,
    hostBStyle:
      isSplitMode || isSingleMode
        ? { background: targetUrl ? (isAutoViewport ? '#ffffff' : 'var(--surface)') : 'var(--bg)' }
        : isOverlayPending && !targetUrl
          ? { background: 'var(--bg)' }
          : undefined,
    iframeAClass: showHoldingOriginal
      ? 'w-full h-full border-0 bg-white block'
      : isOverlayReady
        ? `w-full h-full border-0 bg-white block ${draggingSlider ? 'pointer-events-none' : ''}`
        : `bg-white block ${isAutoViewport ? '' : 'mx-auto shadow-sm'} ${hiddenA ? 'pointer-events-none' : ''}`,
    iframeAStyle: hiddenA ? { ...baseIframeAStyle, pointerEvents: 'none' } : baseIframeAStyle,
    iframeBClass: isOverlayReady
      ? 'w-full h-full border-0 bg-white block'
      : `bg-white block ${isAutoViewport ? '' : 'mx-auto shadow-sm'} ${hiddenB ? 'pointer-events-none' : ''}`,
    iframeBStyle: hiddenB ? { ...baseIframeBStyle, pointerEvents: 'none' } : baseIframeBStyle,
  };
}
