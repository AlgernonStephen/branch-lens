import React from 'react';

interface SplitViewHeaderProps {
  slot: 'A' | 'B';
  label: string;
  url: string | null;
}

export const SplitViewHeader: React.FC<SplitViewHeaderProps> = ({ slot, label, url }) => (
  <div className="bl-frame-head flex items-center justify-between shrink-0">
    <span className="truncate">
      <span
        className="caps mr-2"
        style={slot === 'B' ? { color: 'var(--accent)' } : undefined}
      >
        {slot}
      </span>
      <span className="font-medium">{label}</span>
    </span>
    {url && (
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className="mono text-[11.5px] hover:underline"
        style={{ color: 'var(--muted)' }}
      >
        独立打开 ↗
      </a>
    )}
  </div>
);

export const SplitView = {
  Header: SplitViewHeader,
  containerClass: 'bl-split-grid flex-1 grid grid-cols-1 lg:grid-cols-2 gap-4 min-h-0',
  slotAClass: 'bl-frame bl-split-slot flex flex-col min-h-[260px] lg:min-h-0',
  slotBClass: 'bl-frame bl-frame-primary bl-split-slot flex flex-col min-h-[260px] lg:min-h-0',
};
