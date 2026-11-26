import React from 'react';

interface BlendViewLegendProps {
  baseLabel: string;
  targetLabel: string;
}

export const BlendViewLegend: React.FC<BlendViewLegendProps> = ({ baseLabel, targetLabel }) => (
  <>
    <span className="mono font-medium" style={{ color: 'var(--ink)' }}>
      像素差异高亮 · {baseLabel} vs {targetLabel}
    </span>
    <span className="mono" style={{ color: 'var(--muted)' }}>
      纯黑区域 = 像素完全一致 · 亮色区域 = 发生视觉变化
    </span>
  </>
);

export function getBlendOverlayStyle(): React.CSSProperties {
  return {
    clipPath: undefined,
    mixBlendMode: 'difference',
    opacity: 1,
    pointerEvents: 'none',
  };
}

export const BlendView = {
  Legend: BlendViewLegend,
  getOverlayStyle: getBlendOverlayStyle,
};
