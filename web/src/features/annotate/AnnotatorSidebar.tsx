import React from 'react';
import { Sparkles } from 'lucide-react';
import type { AnnotationResult } from '../../types';
import { ChangedFilesList } from './ChangedFilesList';
import { RegionList } from './RegionList';
import type { VerificationOverlayConfig } from './RegionOverlay';

interface AnnotatorSidebarProps {
  result: AnnotationResult | null;
  verificationOverlay?: VerificationOverlayConfig;
  rightTab: 'regions' | 'files';
  selectedId: number | null;
  checkedIds?: number[];
  onToggleCheck?: (id: number) => void;
  onDispatchToCodex?: () => void;
  onUpdateManualRegion?: (id: number, patch: { title?: string; description?: string }) => void;
  onDeleteManualRegion?: (id: number) => void;
  onRightTabChange: (tab: 'regions' | 'files') => void;
  onToggleSelect: (id: number) => void;
  onHoverRegion: (id: number | null) => void;
  onOpenFileDiff: (baseRef: string, targetRef: string, filePath?: string) => void;
  onHoldingOriginalChange: (holding: boolean) => void;
}

const DANGER_INK = 'var(--diff-del-ink, var(--redline, #ef4444))';

export const AnnotatorSidebar: React.FC<AnnotatorSidebarProps> = ({
  result,
  verificationOverlay,
  rightTab,
  selectedId,
  checkedIds = [],
  onToggleCheck,
  onDispatchToCodex,
  onUpdateManualRegion,
  onDeleteManualRegion,
  onRightTabChange,
  onToggleSelect,
  onHoverRegion,
  onOpenFileDiff,
  onHoldingOriginalChange,
}) => {
  const validCheckedIds = result
    ? checkedIds.filter((id) => result.regions.some((r) => r.id === id))
    : [];
  const activeRegion =
    result && selectedId !== null
      ? result.regions.find((r) => r.id === selectedId) ?? null
      : null;
  const canDispatch = validCheckedIds.length > 0 || activeRegion !== null;
  const dispatchLabel =
    validCheckedIds.length > 0
      ? `交给 Codex（已选 ${validCheckedIds.length} 处）`
      : activeRegion
        ? `交给 Codex（当前 #${String(activeRegion.id).padStart(2, '0')}）`
        : '交给 Codex';

  const affectedOtherRoutes = (verificationOverlay?.otherRouteEffects ?? []).filter(
    (item) => typeof item.totalDiffRatio === 'number' && item.totalDiffRatio >= 0.0001,
  );

  return (
  <aside className="bl-side-panel w-[316px] xl:w-[348px] shrink-0 flex flex-col h-full">
    <div className="p-4 space-y-3" style={{ borderBottom: '1px solid var(--hair)' }}>
      {/* 验收模式像素统计与受影响其他路由面板 */}
      {verificationOverlay && (
        <div
          data-verify-sidebar-summary="true"
          className="p-3 rounded-xl space-y-2 text-xs"
          style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="caps">自动视觉验收</span>
            <span
              className="mono text-[11px] font-semibold"
              style={{
                color: verificationOverlay.legacy
                  ? 'var(--muted)'
                  : verificationOverlay.skipped
                    ? '#d97706'
                    : verificationOverlay.passed
                      ? '#16a34a'
                      : DANGER_INK,
              }}
            >
              {verificationOverlay.legacy
                ? '历史数据，无法判定'
                : verificationOverlay.skipped
                  ? '已跳过'
                  : verificationOverlay.passed
                    ? '验收通过'
                    : '验收未通过'}
            </span>
          </div>

          {!verificationOverlay.legacy && !verificationOverlay.skipped && (
            <div className="grid grid-cols-2 gap-2 text-[11px] mono">
              <div
                className="p-2 rounded-lg"
                style={{ background: 'var(--bg)', border: '1px solid var(--hair)' }}
              >
                <div className="text-[10px]" style={{ color: 'var(--faint)' }}>
                  目标区内变化 (inside)
                </div>
                <div className="font-semibold mt-0.5" style={{ color: '#16a34a' }}>
                  {verificationOverlay.insideChanged !== undefined
                    ? `${verificationOverlay.insideChanged} px`
                    : '—'}
                </div>
                {typeof verificationOverlay.hitRate === 'number' && (
                  <div className="text-[10px]" style={{ color: 'var(--muted)' }}>
                    命中率 {(verificationOverlay.hitRate * 100).toFixed(1)}%
                  </div>
                )}
              </div>

              <div
                className="p-2 rounded-lg"
                style={{ background: 'var(--bg)', border: '1px solid var(--hair)' }}
              >
                <div className="text-[10px]" style={{ color: 'var(--faint)' }}>
                  目标区外变化 (outside)
                </div>
                <div
                  className="font-semibold mt-0.5"
                  style={{
                    color:
                      (verificationOverlay.outsideChanged ?? 0) > 0 && !verificationOverlay.passed
                        ? DANGER_INK
                        : 'var(--ink)',
                  }}
                >
                  {verificationOverlay.outsideChanged !== undefined
                    ? `${verificationOverlay.outsideChanged} px`
                    : '—'}
                </div>
                {typeof verificationOverlay.outsideRatio === 'number' && (
                  <div className="text-[10px]" style={{ color: 'var(--muted)' }}>
                    占比 {(verificationOverlay.outsideRatio * 100).toFixed(2)}%
                  </div>
                )}
              </div>
            </div>
          )}

          {verificationOverlay.note && (
            <p className="text-[11.5px] leading-relaxed break-words" style={{ color: 'var(--muted)' }}>
              {verificationOverlay.note}
            </p>
          )}

          {affectedOtherRoutes.length > 0 && (
            <div
              className="pt-2 space-y-1"
              style={{ borderTop: '1px dashed var(--hair)' }}
              data-other-route-effects="true"
            >
              <div className="caps text-[10px]" style={{ color: DANGER_INK }}>
                受影响的其他路由（{affectedOtherRoutes.length}）
              </div>
              <ul className="space-y-1">
                {affectedOtherRoutes.map((item) => (
                  <li
                    key={item.route}
                    className="flex items-center justify-between gap-2 px-2 py-1 rounded text-[11px] mono"
                    style={{
                      background: `color-mix(in srgb, ${DANGER_INK} 10%, transparent)`,
                      border: `1px dashed color-mix(in srgb, ${DANGER_INK} 45%, transparent)`,
                    }}
                  >
                    <span className="truncate" title={item.label || item.route}>
                      {item.route}
                      {item.label ? ` · ${item.label}` : ''}
                    </span>
                    <span className="shrink-0 font-semibold" style={{ color: DANGER_INK }}>
                      {(item.totalDiffRatio * 100).toFixed(2)}%
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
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

      {result && result.regions.length > 0 && onDispatchToCodex && canDispatch && (
        <button
          type="button"
          onClick={onDispatchToCodex}
          data-testid="annotate-dispatch-codex"
          className="sheet-btn sheet-btn-primary w-full"
          style={{ height: 34, fontSize: 12.5 }}
        >
          <Sparkles size={13} />
          <span>{dispatchLabel}</span>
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
          checkedIds={validCheckedIds}
          onToggleCheck={onToggleCheck}
          onUpdateManualRegion={onUpdateManualRegion}
          onDeleteManualRegion={onDeleteManualRegion}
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
