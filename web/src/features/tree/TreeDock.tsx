import React from 'react';
import { prefetchWorkspaceMode } from '../../app/workspaceLoaders';

interface TreeDockProps {
  selectedA: string | null;
  selectedB: string | null;
  labelA: string | null;
  labelB: string | null;
  canCompare: boolean;
  onSwapSelection: () => void;
  onClearSelection: () => void;
  onEnterCompare: () => void;
  onEnterAnnotate: () => void;
}

export const TreeDock: React.FC<TreeDockProps> = ({
  selectedA,
  selectedB,
  labelA,
  labelB,
  canCompare,
  onSwapSelection,
  onClearSelection,
  onEnterCompare,
  onEnterAnnotate,
}) => (
  <div className="bl-dock-wrap select-none">
    <div
      className="bl-dock flex items-center justify-between gap-4 flex-nowrap"
      data-ready={canCompare ? 'true' : undefined}
    >
      <div className="bl-dock-selection flex items-center gap-2.5 min-w-0 flex-nowrap">
        <span className="caps shrink-0">已选对比</span>

        <span
          className="bl-dock-chip mono truncate max-w-[180px]"
          title={labelA || '请点选第 1 个分支'}
          style={{
            borderColor: selectedA ? 'var(--rule)' : undefined,
            color: selectedA ? 'var(--ink)' : 'var(--faint)',
          }}
        >
          A · {labelA || '请点选第 1 个分支'}
        </span>

        <button
          type="button"
          onClick={onSwapSelection}
          disabled={!selectedA && !selectedB}
          title="互换 A 与 B"
          className="mono px-1.5 text-sm shrink-0 opacity-65 hover:opacity-100 disabled:opacity-25 transition-transform active:scale-90"
        >
          ⇄
        </button>

        <span
          className="bl-dock-chip mono truncate max-w-[180px]"
          title={labelB || '请点选第 2 个分支'}
          style={{
            borderColor: selectedB ? 'var(--accent)' : undefined,
            color: selectedB ? 'var(--accent)' : 'var(--faint)',
          }}
        >
          B · {labelB || '请点选第 2 个分支'}
        </span>

        {(selectedA || selectedB) && (
          <button
            type="button"
            onClick={onClearSelection}
            className="text-[13px] font-medium whitespace-nowrap shrink-0 hover:underline underline-offset-4 ml-1"
            style={{ color: 'var(--muted)' }}
          >
            清空
          </button>
        )}
      </div>

      <div className="bl-dock-actions flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={onEnterCompare}
          onMouseEnter={() => prefetchWorkspaceMode('compare')}
          onFocus={() => prefetchWorkspaceMode('compare')}
          disabled={!canCompare}
          className="sheet-btn sheet-btn-primary"
        >
          开启实时对比 →
        </button>
        <button
          type="button"
          onClick={onEnterAnnotate}
          onMouseEnter={() => prefetchWorkspaceMode('annotate')}
          onFocus={() => prefetchWorkspaceMode('annotate')}
          disabled={!canCompare}
          className="sheet-btn sheet-btn-accent"
        >
          开启红框批注 →
        </button>
      </div>
    </div>
  </div>
);
