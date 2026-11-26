import React from 'react';
import { Sparkles } from 'lucide-react';
import type { AnnotationResult } from '../../types';
import { ChangedFilesList } from './ChangedFilesList';
import { RegionList } from './RegionList';

interface AnnotatorSidebarProps {
  result: AnnotationResult | null;
  rightTab: 'regions' | 'files';
  selectedId: number | null;
  checkedIds?: number[];
  onToggleCheck?: (id: number) => void;
  onDispatchToCodex?: () => void;
  onRightTabChange: (tab: 'regions' | 'files') => void;
  onToggleSelect: (id: number) => void;
  onHoverRegion: (id: number | null) => void;
  onOpenFileDiff: (baseRef: string, targetRef: string, filePath?: string) => void;
  onHoldingOriginalChange: (holding: boolean) => void;
}

export const AnnotatorSidebar: React.FC<AnnotatorSidebarProps> = ({
  result,
  rightTab,
  selectedId,
  checkedIds = [],
  onToggleCheck,
  onDispatchToCodex,
  onRightTabChange,
  onToggleSelect,
  onHoverRegion,
  onOpenFileDiff,
  onHoldingOriginalChange,
}) => {
  const effectiveSelectedCount =
    checkedIds.length > 0 ? checkedIds.length : selectedId !== null ? 1 : 0;

  return (
  <aside className="bl-side-panel w-[316px] xl:w-[348px] shrink-0 flex flex-col h-full">
    <div className="p-4 space-y-3" style={{ borderBottom: '1px solid var(--hair)' }}>
      {/* 2×2 建筑图签块 */}
      <div className="title-block">
        <div>
          <div className="caps">变动区域</div>
          <div
            className="mono text-[20px] leading-none mt-1.5"
            style={{ color: (result?.regions.length ?? 0) > 0 ? 'var(--accent)' : 'var(--ink)' }}
          >
            {String(result?.regions.length ?? 0).padStart(2, '0')}
          </div>
        </div>
        <div>
          <div className="caps">变化占比</div>
          <div className="mono text-[20px] leading-none mt-1.5">
            {result ? `${(result.totalDiffRatio * 100).toFixed(1)}%` : '—'}
          </div>
        </div>
        <div>
          <div className="caps">源码文件</div>
          <div className="mono text-[20px] leading-none mt-1.5">
            {String(result?.changedFiles.length ?? 0).padStart(2, '0')}
          </div>
        </div>
        <div>
          <div className="caps">批注引擎</div>
          <div className="mt-1.5 text-[12px] font-medium">
            {result?.aiPowered ? (
              <span className="mono">{result.aiProvider}</span>
            ) : (
              <span className="mono" style={{ color: 'var(--muted)' }}>
                本地解析
              </span>
            )}
          </div>
        </div>
      </div>

      {result && (
        <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
          {result.summary}
        </p>
      )}

      {result && result.regions.length > 0 && onDispatchToCodex && effectiveSelectedCount > 0 && (
        <button
          type="button"
          onClick={onDispatchToCodex}
          className="sheet-btn sheet-btn-primary w-full"
          style={{ height: 34, fontSize: 12.5 }}
        >
          <Sparkles size={13} />
          <span>交给 Codex（已选 {effectiveSelectedCount} 处）</span>
        </button>
      )}

      {/* 子标签 */}
      <div className="flex items-center gap-5 pt-1" style={{ borderTop: '1px solid var(--hair)' }}>
        <button
          type="button"
          onClick={() => onRightTabChange('regions')}
          className="sheet-tab bl-subtab inline-flex items-center text-[13px]"
          aria-selected={rightTab === 'regions'}
        >
          <span>批注索引</span>
          <span className="bl-count-badge">{result?.regions.length ?? 0}</span>
        </button>
        <button
          type="button"
          onClick={() => onRightTabChange('files')}
          className="sheet-tab bl-subtab inline-flex items-center text-[13px]"
          aria-selected={rightTab === 'files'}
        >
          <span>源码改动</span>
          <span className="bl-count-badge">{result?.changedFiles.length ?? 0}</span>
        </button>
      </div>
    </div>

    {/* 编号索引表格 */}
    <div className="flex-1 overflow-y-auto px-4">
      {!result ? (
        <div className="py-12 text-xs" style={{ color: 'var(--faint)' }}>
          运行批注后，此处按编号列出每处视觉变动。
        </div>
      ) : rightTab === 'regions' ? (
        <RegionList
          result={result}
          selectedId={selectedId}
          checkedIds={checkedIds}
          onToggleCheck={onToggleCheck}
          onToggleSelect={onToggleSelect}
          onHoverRegion={onHoverRegion}
          onOpenFileDiff={onOpenFileDiff}
          onHoldingOriginalChange={onHoldingOriginalChange}
        />
      ) : (
        <ChangedFilesList
          baseRef={result.baseRef}
          targetRef={result.targetRef}
          files={result.changedFiles}
          onOpenFileDiff={onOpenFileDiff}
        />
      )}
    </div>
  </aside>
  );
};
