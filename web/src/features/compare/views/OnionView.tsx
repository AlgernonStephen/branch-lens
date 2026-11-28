import React from 'react';

interface OnionViewLegendProps {
  baseLabel: string;
  targetLabel: string;
  opacity: number;
}

export const OnionViewLegend: React.FC<OnionViewLegendProps> = ({
  baseLabel,
  targetLabel,
  opacity,
}) => (
  <>
    <span className="mono font-medium" style={{ color: 'var(--ink)' }}>
      透明叠图 · A {baseLabel} + B {targetLabel}
    </span>
    <span className="mono" style={{ color: 'var(--muted)' }}>
      当前 B 叠层不透明度：{opacity}%
    </span>
  </>
);

export function getOnionOverlayStyle(opacity: number): React.CSSProperties {
  return {
    clipPath: undefined,
    mixBlendMode: 'normal',
    opacity: opacity / 100,
    pointerEvents: 'none',
  };
}

export const OnionView = {
  Legend: OnionViewLegend,
  getOverlayStyle: getOnionOverlayStyle,
};
