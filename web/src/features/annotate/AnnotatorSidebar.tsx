import React, { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { GripHorizontal, Maximize2, Minimize2, Sparkles } from 'lucide-react';
import { useRepoStore, useTaskStore } from '../../stores';
import type { AnnotationResult } from '../../types';
import {
  getAgentMeta,
  getEffectiveDefaultAgent,
  getInitialComposerAgent,
  resolveAgentStatuses,
} from '../../ui/taskAgentsMeta';
import { ChangedFilesList } from './ChangedFilesList';
import { RegionList } from './RegionList';
import type { VerificationOverlayConfig } from './RegionOverlay';

interface AnnotatorSidebarProps {
  result: AnnotationResult | null;
  verificationOverlay?: VerificationOverlayConfig;
  viewportRef: RefObject<HTMLDivElement | null>;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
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

interface FloatingPosition {
  x: number;
  y: number;
}

interface DragSession {
  pointerStartX: number;
  pointerStartY: number;
  origX: number;
  origY: number;
  elW: number;
  elH: number;
}

const DANGER_INK = 'var(--diff-del-ink, var(--redline, #ef4444))';
const VIEWPORT_MARGIN = 8;

function clampPosition(
  x: number,
  y: number,
  vpW: number,
  vpH: number,
  elW: number,
  elH: number,
): FloatingPosition {
  if (vpW <= 0 || vpH <= 0) {
    return { x: Math.round(x), y: Math.round(y) };
  }
  const maxX = Math.max(VIEWPORT_MARGIN, vpW - elW - VIEWPORT_MARGIN);
  const maxY = Math.max(VIEWPORT_MARGIN, vpH - elH - VIEWPORT_MARGIN);
  return {
    x: Math.round(Math.max(VIEWPORT_MARGIN, Math.min(maxX, x))),
    y: Math.round(Math.max(VIEWPORT_MARGIN, Math.min(maxY, y))),
  };
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return Boolean((target as HTMLElement | null)?.closest('button, a, input, select, textarea'));
}

export const AnnotatorSidebar: React.FC<AnnotatorSidebarProps> = ({
  result,
  verificationOverlay,
  viewportRef,
  collapsed,
  onCollapsedChange,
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
  const [position, setPosition] = useState<FloatingPosition | null>(null);
  const [dragging, setDragging] = useState(false);
  const [summaryExpanded, setSummaryExpanded] = useState(false);

  const panelRef = useRef<HTMLElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const dragSessionRef = useRef<DragSession | null>(null);

  useEffect(() => {
    setSummaryExpanded(false);
  }, [result?.cacheKey]);

  // 选中批注变化时平滑滚动到可视区
  useEffect(() => {
    if (collapsed || rightTab !== 'regions' || selectedId === null) return;
    const item = listScrollRef.current?.querySelector(`[data-region-item="${selectedId}"]`);
    (item as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedId, rightTab, collapsed]);

  // 拖拽移动悬浮浮窗并严格 clamp 在画布视口内
  useEffect(() => {
    if (!dragging) return;

    const handleMove = (e: MouseEvent) => {
      const session = dragSessionRef.current;
      if (!session) return;
      const rawX = session.origX + (e.clientX - session.pointerStartX);
      const rawY = session.origY + (e.clientY - session.pointerStartY);
      const vpRect = viewportRef.current?.getBoundingClientRect();
      const elRect = panelRef.current?.getBoundingClientRect();
      const elW = elRect && elRect.width > 0 ? elRect.width : session.elW;
      const elH = elRect && elRect.height > 0 ? elRect.height : session.elH;
      const clamped = clampPosition(
        rawX,
        rawY,
        vpRect?.width ?? 0,
        vpRect?.height ?? 0,
        elW,
        elH,
      );
      setPosition(clamped);
    };

    const handleUp = () => {
      dragSessionRef.current = null;
      setDragging(false);
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [dragging, viewportRef]);

  // 容器缩放或展开/收起切换时重新 clamp 位置，防止浮窗被裁出视口
  useLayoutEffect(() => {
    if (!position) return;

    const reclamp = () => {
      const vpRect = viewportRef.current?.getBoundingClientRect();
      const elRect = panelRef.current?.getBoundingClientRect();
      if (!vpRect || !elRect || vpRect.width <= 0 || vpRect.height <= 0) return;
      setPosition((prev) => {
        if (!prev) return null;
        const next = clampPosition(prev.x, prev.y, vpRect.width, vpRect.height, elRect.width, elRect.height);
        return next.x === prev.x && next.y === prev.y ? prev : next;
      });
    };

    reclamp();
    window.addEventListener('resize', reclamp);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(reclamp);
      if (viewportRef.current) observer.observe(viewportRef.current);
      if (panelRef.current) observer.observe(panelRef.current);
    }

    return () => {
      window.removeEventListener('resize', reclamp);
      observer?.disconnect();
    };
  }, [Boolean(position), collapsed, summaryExpanded, viewportRef]);

  const handleDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || isInteractiveTarget(e.target)) return;
    const vpRect = viewportRef.current?.getBoundingClientRect();
    const elRect = panelRef.current?.getBoundingClientRect();
    const origX =
      position !== null
        ? position.x
        : vpRect && elRect && vpRect.width > 0
          ? elRect.left - vpRect.left
          : VIEWPORT_MARGIN;
    const origY =
      position !== null
        ? position.y
        : vpRect && elRect && vpRect.height > 0
          ? elRect.top - vpRect.top
          : 14;
    e.preventDefault();
    dragSessionRef.current = {
      pointerStartX: e.clientX,
      pointerStartY: e.clientY,
      origX,
      origY,
      elW: elRect && elRect.width > 0 ? elRect.width : 344,
      elH: elRect && elRect.height > 0 ? elRect.height : 420,
    };
    setDragging(true);
  };

  const handleResetPosition = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isInteractiveTarget(e.target)) return;
    setPosition(null);
  };

  const regionsCount = result?.regions.length ?? 0;
  const filesCount = result?.changedFiles.length ?? 0;
  const diffPct = result ? `${(result.totalDiffRatio * 100).toFixed(1)}%` : '—';
  const engineLabel = result?.aiPowered ? result.aiProvider || 'AI' : '本地解析';

  const validCheckedIds = result
    ? checkedIds.filter((id) => result.regions.some((r) => r.id === id))
    : [];
  const activeRegion =
    result && selectedId !== null
      ? result.regions.find((r) => r.id === selectedId) ?? null
      : null;
  const agentStatus = useTaskStore((s) => s.agentStatus);
  const agentConfig = useRepoStore((s) => s.config?.agent);
  const targetAgentMeta = getAgentMeta(
    getInitialComposerAgent(
      resolveAgentStatuses(agentStatus, agentConfig),
      getEffectiveDefaultAgent(agentStatus, agentConfig),
      agentStatus !== null,
    ),
  );

  const canDispatch = validCheckedIds.length > 0 || activeRegion !== null;
  const showDispatch = Boolean(result && regionsCount > 0 && onDispatchToCodex && canDispatch);
  const dispatchLabel =
    validCheckedIds.length > 0
      ? `交给 ${targetAgentMeta.shortLabel}（已选 ${validCheckedIds.length} 处）`
      : activeRegion
        ? `交给 ${targetAgentMeta.shortLabel}（当前 #${String(activeRegion.id).padStart(2, '0')}）`
        : `交给 ${targetAgentMeta.shortLabel}`;
  const dispatchTooltip = `${dispatchLabel} · 可在弹窗中切换任意已安装的 Agent 或发起跨 Agent 多方案赛马`;

  const affectedOtherRoutes = (verificationOverlay?.otherRouteEffects ?? []).filter(
    (item) => typeof item.totalDiffRatio === 'number' && item.totalDiffRatio >= 0.0001,
  );

  const verifyStatusText = verificationOverlay
    ? verificationOverlay.legacy
      ? '历史数据，无法判定'
      : verificationOverlay.skipped
        ? '已跳过'
        : verificationOverlay.passed
          ? '验收通过'
          : '验收未通过'
    : null;

  const verifyStatusColor = verificationOverlay
    ? verificationOverlay.legacy
      ? 'var(--muted)'
      : verificationOverlay.skipped
        ? '#d97706'
        : verificationOverlay.passed
          ? '#16a34a'
          : DANGER_INK
    : undefined;

  const floatingStyle: React.CSSProperties | undefined = position
    ? { left: `${position.x}px`, top: `${position.y}px`, right: 'auto' }
    : undefined;

  // 收起态：紧凑悬浮迷你胶囊（含摘要信息 + 一键展开 + 快捷派单小按钮）
  if (collapsed) {
    return (
      <aside
        ref={panelRef}
        aria-label={verificationOverlay ? '视觉验收检查器' : '批注检查器'}
        data-testid="annotate-inspector-pill"
        className="bl-inspector-pill"
        style={floatingStyle}
      >
        <button
          type="button"
          data-testid="annotate-inspector-expand"
          aria-label="展开批注检查器"
          title="点击展开批注检查器"
          onClick={() => onCollapsedChange(false)}
          className="bl-inspector-pill-main"
        >
          <span
            className="bl-inspector-pill-dot"
            style={{
              background: verifyStatusColor ?? (regionsCount > 0 ? 'var(--accent)' : 'var(--faint)'),
            }}
            aria-hidden="true"
          />
          {verificationOverlay ? (
            <span className="mono text-[11.5px] font-medium whitespace-nowrap">
              {verifyStatusText} · {String(regionsCount).padStart(2, '0')} 项
            </span>
          ) : (
            <span className="mono text-[11.5px] font-medium whitespace-nowrap">
              批注 {String(regionsCount).padStart(2, '0')} · 变化 {diffPct}
            </span>
          )}
          <Maximize2 size={12} className="shrink-0 opacity-65" aria-hidden="true" />
        </button>

        {showDispatch && onDispatchToCodex && (
          <>
            <span
              className="h-4 w-px shrink-0"
              style={{ background: 'var(--hair-strong)' }}
              aria-hidden="true"
            />
            <button
              type="button"
              data-testid="annotate-inspector-pill-dispatch"
              aria-label={dispatchLabel}
              title={dispatchTooltip}
              onClick={(e) => {
                e.stopPropagation();
                onDispatchToCodex();
              }}
              className="bl-inspector-pill-dispatch"
            >
              <Sparkles size={11} />
              <span>交给 {targetAgentMeta.shortLabel}</span>
            </button>
          </>
        )}
      </aside>
    );
  }

  return (
    <aside
      ref={panelRef}
      aria-label={verificationOverlay ? '视觉验收检查器' : '批注检查器'}
      data-testid="annotate-inspector-panel"
      data-dragging={dragging ? 'true' : undefined}
      className="bl-inspector-float"
      style={floatingStyle}
    >
      {/* 1. 顶栏拖拽抓手（双击复位） */}
      <div
        data-testid="annotate-inspector-drag-handle"
        title="按住拖动移动位置 · 双击复位"
        onMouseDown={handleDragStart}
        onDoubleClick={handleResetPosition}
        className="bl-inspector-header shrink-0"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <GripHorizontal size={14} className="bl-inspector-grip shrink-0" aria-hidden="true" />
          <span className="text-[12.5px] font-semibold truncate">
            {verificationOverlay ? '视觉验收' : '批注检查器'}
          </span>
        </div>

        <button
          type="button"
          data-testid="annotate-inspector-collapse"
          aria-label="收起批注检查器"
          title="收起为迷你悬浮胶囊"
          onClick={() => onCollapsedChange(true)}
          className="bl-inspector-collapse-btn shrink-0 inline-flex items-center gap-1"
        >
          <span>收起</span>
          <Minimize2 size={11.5} />
        </button>
      </div>

      {/* 2. 单行高密度指标条 */}
      <div
        data-testid="annotate-inspector-metrics"
        className="bl-inspector-metrics shrink-0 mono text-[11px]"
      >
        <span className="inline-flex items-baseline gap-1 shrink-0">
          <span style={{ color: 'var(--faint)' }}>变动</span>
          <strong style={{ color: regionsCount > 0 ? 'var(--accent)' : 'var(--ink)' }}>
            {String(regionsCount).padStart(2, '0')}
          </strong>
        </span>
        <span className="opacity-35" aria-hidden="true">
          ·
        </span>
        <span className="inline-flex items-baseline gap-1 shrink-0">
          <span style={{ color: 'var(--faint)' }}>占比</span>
          <strong>{diffPct}</strong>
        </span>
        <span className="opacity-35" aria-hidden="true">
          ·
        </span>
        <span className="shrink-0">
          <strong>{filesCount}</strong> 文件
        </span>
        <span className="opacity-35" aria-hidden="true">
          ·
        </span>
        <span className="truncate" style={{ color: 'var(--muted)' }} title={engineLabel}>
          {engineLabel}
        </span>
      </div>

      {/* 3. 验收模式紧凑统计卡（完整保留像素统计与受影响路由契约） */}
      {verificationOverlay && (
        <div className="px-3 py-2 shrink-0" style={{ borderBottom: '1px solid var(--hair)' }}>
          <div
            data-verify-sidebar-summary="true"
            className="p-2.5 rounded-xl space-y-1.5 text-xs"
            style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="caps">自动视觉验收</span>
              <span className="mono text-[11px] font-semibold" style={{ color: verifyStatusColor }}>
                {verifyStatusText}
              </span>
            </div>

            {!verificationOverlay.legacy && !verificationOverlay.skipped && (
              <div className="grid grid-cols-2 gap-1.5 text-[11px] mono">
                <div
                  className="px-2 py-1.5 rounded-lg"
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
                  className="px-2 py-1.5 rounded-lg"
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
              <p className="text-[11px] leading-snug break-words" style={{ color: 'var(--muted)' }}>
                {verificationOverlay.note}
              </p>
            )}

            {affectedOtherRoutes.length > 0 && (
              <div
                className="pt-1.5 space-y-1"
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
                      className="flex items-center justify-between gap-2 px-2 py-0.5 rounded text-[11px] mono"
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
        </div>
      )}

      {/* 4. AI 概览摘要：默认 2 行省略 + 按需展开/收起 */}
      {result?.summary && (
        <div className="px-3.5 py-2 shrink-0" style={{ borderBottom: '1px solid var(--hair)' }}>
          <p
            data-testid="annotate-summary-text"
            data-expanded={summaryExpanded ? 'true' : 'false'}
            className={`bl-inspector-summary text-[12px] leading-relaxed ${
              summaryExpanded ? 'is-expanded' : ''
            }`}
            style={{ color: 'var(--muted)' }}
          >
            {result.summary}
          </p>
          <button
            type="button"
            data-testid="annotate-summary-toggle"
            aria-expanded={summaryExpanded}
            onClick={() => setSummaryExpanded((prev) => !prev)}
            className="mt-1 text-[11px] font-medium hover:underline underline-offset-2"
            style={{ color: 'var(--accent)' }}
          >
            {summaryExpanded ? '收起' : '展开全部'}
          </button>
        </div>
      )}

      {/* 5. 紧凑子标签切换栏 */}
      <div
        className="px-3.5 shrink-0 flex items-center gap-5"
        style={{ borderBottom: '1px solid var(--hair)' }}
      >
        <button
          type="button"
          onClick={() => onRightTabChange('regions')}
          className="sheet-tab bl-subtab inline-flex items-center text-[12.5px]"
          aria-selected={rightTab === 'regions'}
        >
          <span>批注索引</span>
          <span className="bl-count-badge">{regionsCount}</span>
        </button>
        <button
          type="button"
          onClick={() => onRightTabChange('files')}
          className="sheet-tab bl-subtab inline-flex items-center text-[12.5px]"
          aria-selected={rightTab === 'files'}
        >
          <span>源码改动</span>
          <span className="bl-count-badge">{filesCount}</span>
        </button>
      </div>

      {/* 6. 宽敞主体滚动区（占据浮窗绝大部分高度） */}
      <div ref={listScrollRef} className="flex-1 min-h-0 overflow-y-auto px-3.5">
        {!result ? (
          <div className="py-10 text-xs" style={{ color: 'var(--faint)' }}>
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

      {/* 7. 吸底行动栏（Sticky Footer） */}
      {showDispatch && onDispatchToCodex && (
        <div className="bl-inspector-footer shrink-0">
          <button
            type="button"
            onClick={onDispatchToCodex}
            data-testid="annotate-dispatch-codex"
            title={dispatchTooltip}
            className="sheet-btn sheet-btn-primary w-full"
            style={{ height: 34, fontSize: 12.5 }}
          >
            <Sparkles size={13} />
            <span>{dispatchLabel}</span>
          </button>
        </div>
      )}
    </aside>
  );
};
