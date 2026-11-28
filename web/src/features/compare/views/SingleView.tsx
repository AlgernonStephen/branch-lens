import React from 'react';

interface SingleViewHeaderProps {
  label: string;
  url: string | null;
}

export const SingleViewHeader: React.FC<SingleViewHeaderProps> = ({ label, url }) => (
  <div className="bl-frame-head flex items-center justify-between shrink-0">
    <span>
      <span className="caps mr-2" style={{ color: 'var(--accent)' }}>
        B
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

export const SingleView = {
  Header: SingleViewHeader,
  containerClass: 'flex-1 flex flex-col min-h-0',
  slotBClass: 'bl-frame bl-frame-primary flex-1 flex flex-col min-h-0',
};
