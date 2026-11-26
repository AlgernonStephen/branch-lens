import React from 'react';
import type { ChangedFileStat } from '../../types';

interface ChangedFilesListProps {
  baseRef: string;
  targetRef: string;
  files: ChangedFileStat[];
  onOpenFileDiff: (baseRef: string, targetRef: string, filePath?: string) => void;
}

export const ChangedFilesList: React.FC<ChangedFilesListProps> = ({
  baseRef,
  targetRef,
  files,
  onOpenFileDiff,
}) => (
  <div>
    {files.map((f, idx) => (
      <button
        key={f.path}
        type="button"
        onClick={() => onOpenFileDiff(baseRef, targetRef, f.path)}
        className="w-full text-left py-2.5 flex items-baseline justify-between gap-2 group"
        style={{ borderBottom: '1px solid var(--hair)' }}
      >
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
            {String(idx + 1).padStart(2, '0')}
          </span>
          <span className="mono text-[11.5px] truncate group-hover:underline underline-offset-4">
            {f.path}
          </span>
        </div>
        <span className="mono text-[10px] shrink-0" style={{ color: 'var(--muted)' }}>
          +{f.additions} / -{f.deletions}
        </span>
      </button>
    ))}
  </div>
);
