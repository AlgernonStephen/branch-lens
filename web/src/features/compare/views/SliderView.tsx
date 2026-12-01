import React, { type RefObject } from 'react';

interface SliderViewLegendProps {
  baseLabel: string;
  targetLabel: string;
  sliderPos: number;
  percentRef?: RefObject<HTMLSpanElement | null>;
}

export const SliderViewLegend: React.FC<SliderViewLegendProps> = ({
  baseLabel,
  targetLabel,
  sliderPos,
  percentRef,
}) => (
  <>
    <span className="mono font-medium" style={{ color: 'var(--ink)' }}>
      左 · A 原版：{baseLabel}
    </span>
    <span className="mono" style={{ color: 'var(--faint)' }}>
      左右拖动中线对比（<span ref={percentRef}>{Math.round(sliderPos)}</span>%）
    </span>
    <span className="mono font-medium" style={{ color: 'var(--accent)' }}>
      右 · B 对比：{targetLabel}
    </span>
  </>
);

interface SliderViewHandleProps {
  sliderPos: number;
  onDragStart: () => void;
}

export const SliderViewHandle: React.FC<SliderViewHandleProps> = ({ sliderPos, onDragStart }) => (
  <div
    data-testid="compare-slider-handle"
    onMouseDown={onDragStart}
    style={{ left: `var(--bl-slider-pos, ${sliderPos}%)`, background: 'var(--accent)' }}
    className="absolute top-0 bottom-0 w-[2px] -ml-[1px] cursor-ew-resize z-20"
  >
    <div
      className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 left-1/2 w-7 h-11 flex items-center justify-center mono text-xs text-white"
      style={{ background: 'var(--accent)', borderRadius: '999px' }}
    >
      ⇄
    </div>
  </div>
);

export function getSliderOverlayStyle(
  sliderPos: number,
  draggingSlider: boolean,
): React.CSSProperties {
  return {
    clipPath: `inset(0 0 0 var(--bl-slider-pos, ${sliderPos}%))`,
    mixBlendMode: 'normal',
    opacity: 1,
    pointerEvents: draggingSlider ? 'none' : 'auto',
  };
}

export const SliderView = {
  Legend: SliderViewLegend,
  Handle: SliderViewHandle,
  getOverlayStyle: getSliderOverlayStyle,
};
