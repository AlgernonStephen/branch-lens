import React from 'react';
import { VIEWPORT_PRESETS, type ViewportPreset } from '../../stores';

interface ViewportPickerProps {
  viewport: ViewportPreset;
  onChange: (preset: ViewportPreset) => void;
}

export const ViewportPicker: React.FC<ViewportPickerProps> = ({ viewport, onChange }) => (
  <div className="flex items-center gap-3.5">
    <span className="caps">视口</span>
    {VIEWPORT_PRESETS.map((p) => (
      <button
        key={p.id}
        type="button"
        onClick={() => onChange(p)}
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
);
