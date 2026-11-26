import React from 'react';
import { VIEWPORT_PRESETS, type ViewportPreset } from '../../stores';

interface ViewportRulerProps {
  route: string;
  viewport: ViewportPreset;
  onViewportChange: (v: ViewportPreset) => void;
}

export const ViewportRuler: React.FC<ViewportRulerProps> = ({
  route,
  viewport,
  onViewportChange,
}) => (
  <div
    className="pt-3 mt-4 flex items-center justify-between text-xs shrink-0"
    style={{ borderTop: '1px solid var(--hair)', color: 'var(--faint)' }}
  >
    <span className="mono">
      路由 {route} · {viewport.id === 'auto' ? '自适应宽度' : `${viewport.width}×${viewport.height}`}
    </span>
    <div className="flex items-center gap-3.5">
      <span className="caps">视口</span>
      {VIEWPORT_PRESETS.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => onViewportChange(p)}
          className="mono text-xs transition-colors"
          style={{
            color: viewport.id === p.id ? 'var(--ink)' : 'var(--faint)',
            fontWeight: viewport.id === p.id ? 600 : 480,
            textDecoration: viewport.id === p.id ? 'underline' : 'none',
            textUnderlineOffset: '3px',
          }}
        >
          {p.label}
        </button>
      ))}
    </div>
  </div>
);
