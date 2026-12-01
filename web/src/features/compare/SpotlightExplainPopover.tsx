import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Code2, RefreshCw, Sparkles, X } from 'lucide-react';
import type { ActiveSpotlightExplain, SpotlightAnchorRect } from './hooks/useSpotlightExplain';
import type { DomItem } from './lib/computeLiveDiffs';
import { hasPartialSpotlightContent, type PartialSpotlightExplain } from './lib/partialJsonExplain';
import { classifyStreamStatus } from './lib/streamStatus';

export interface SpotlightExplainPopoverProps {
  activeExplain: ActiveSpotlightExplain | null;
  baseLabel: string;
  targetLabel: string;
  totalDiffs: number;
  currentIdx: number;
  onClose: () => void;
  onNavigate: (delta: -1 | 1) => void;
  onRetry: (refresh?: boolean) => void;
  onOpenCodeDiff?: (filePath?: string) => void;
}

export interface PopoverPlacement {
  left: number;
  top: number;
  maxHeight: number;
  placement: 'right' | 'left' | 'bottom' | 'top' | 'corner';
}

interface ColorSwatchItem {
  key: string;
  label: string;
  value: string;
}

interface StyleBadgeItem {
  key: string;
  label: string;
  value: string;
}

const EDGE_PX = 12;
const GAP_PX = 12;
const DEFAULT_WIDTH = 368;
const DEFAULT_HEIGHT = 380;
const MAX_HEIGHT_CAP = 480;
const MIN_COMFORT_HEIGHT = 200;

const KIND_META: Record<
  ActiveSpotlightExplain['spot']['kind'],
  { label: string; tone: 'add' | 'del' | 'accent' }
> = {
  added: { label: '新增', tone: 'add' },
  removed: { label: '移除', tone: 'del' },
  changed: { label: '内容调整', tone: 'accent' },
  style: { label: '样式调整', tone: 'accent' },
};

function normVal(v?: string): string {
  return (v ?? '').replace(/\s+/g, ' ').trim();
}

export function isVisibleCssColor(raw?: string): boolean {
  const s = normVal(raw).toLowerCase();
  if (!s) return false;
  if (s === 'transparent' || s === 'none' || s === 'initial' || s === 'inherit' || s === 'currentcolor') {
    return false;
  }
  if (/^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0(?:\.0+)?\s*\)$/.test(s)) return false;
  if (/^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)$/.test(s)) return false;
  return /^(?:#[0-9a-f]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\)|[a-z]{3,20})$/i.test(s);
}

function shortFontFamily(raw?: string): string {
  const first = normVal(raw).split(',')[0]?.replace(/^["']|["']$/g, '').trim() ?? '';
  return first.slice(0, 24);
}

function extractVisualTokens(
  itemA?: DomItem,
  itemB?: DomItem,
): {
  swatchesA: ColorSwatchItem[];
  swatchesB: ColorSwatchItem[];
  badgesA: StyleBadgeItem[];
  badgesB: StyleBadgeItem[];
} {
  const swatchesA: ColorSwatchItem[] = [];
  const swatchesB: ColorSwatchItem[] = [];
  const badgesA: StyleBadgeItem[] = [];
  const badgesB: StyleBadgeItem[] = [];

  const colorFields: ReadonlyArray<{ key: 'bg' | 'color' | 'borderColor'; label: string }> = [
    { key: 'bg', label: '背景' },
    { key: 'color', label: '文字' },
    { key: 'borderColor', label: '边框' },
  ];

  for (const field of colorFields) {
    const valA = normVal(itemA?.[field.key]);
    const valB = normVal(itemB?.[field.key]);
    if (valA === valB) continue;
    if (isVisibleCssColor(valA)) {
      swatchesA.push({ key: field.key, label: field.label, value: valA });
    }
    if (isVisibleCssColor(valB)) {
      swatchesB.push({ key: field.key, label: field.label, value: valB });
    }
  }

  const tokenFields: ReadonlyArray<{
    key: 'fontSize' | 'fontWeight' | 'fontFamily' | 'borderRadius';
    label: string;
    format?: (v: string) => string;
  }> = [
    { key: 'fontFamily', label: '字体', format: shortFontFamily },
    { key: 'fontSize', label: '字号' },
    { key: 'fontWeight', label: '字重' },
    { key: 'borderRadius', label: '圆角' },
  ];

  for (const field of tokenFields) {
    const valA = normVal(itemA?.[field.key]);
    const valB = normVal(itemB?.[field.key]);
    if (valA === valB) continue;
    const fmtA = field.format ? field.format(valA) : valA;
    const fmtB = field.format ? field.format(valB) : valB;
    if (fmtA) badgesA.push({ key: field.key, label: field.label, value: fmtA });
    if (fmtB) badgesB.push({ key: field.key, label: field.label, value: fmtB });
  }

  return { swatchesA, swatchesB, badgesA, badgesB };
}

function clamp(v: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, v));
}

export function computeExplainPopoverPosition(
  anchor: SpotlightAnchorRect,
  popW: number,
  popH: number,
  vw: number,
  vh: number,
): PopoverPlacement {
  const safeVw = vw > 0 ? vw : 1280;
  const safeVh = vh > 0 ? vh : 800;
  const viewportMaxH = Math.max(120, Math.floor(safeVh - EDGE_PX * 2));
  const capH = Math.min(MAX_HEIGHT_CAP, viewportMaxH);
  const minUsableH = Math.min(MIN_COMFORT_HEIGHT, viewportMaxH);
  const effW = Math.min(popW, Math.max(240, safeVw - EDGE_PX * 2));
  const effH = Math.min(popH, capH);
  const anchorRight = anchor.left + anchor.width;
  const anchorBottom = anchor.top + anchor.height;

  // 1. 优先放红框右侧
  if (safeVw - anchorRight - GAP_PX - EDGE_PX >= effW) {
    const rawTop = Math.round(clamp(anchor.top - 12, EDGE_PX, safeVh - effH - EDGE_PX));
    const availH = Math.max(minUsableH, Math.min(capH, Math.floor(safeVh - EDGE_PX - rawTop)));
    const top = Math.round(Math.max(EDGE_PX, Math.min(rawTop, safeVh - EDGE_PX - availH)));
    return {
      left: Math.round(anchorRight + GAP_PX),
      top,
      maxHeight: Math.min(capH, Math.max(120, Math.floor(safeVh - EDGE_PX - top))),
      placement: 'right',
    };
  }
  // 2. 空间不足放左侧
  if (anchor.left - GAP_PX - EDGE_PX >= effW) {
    const rawTop = Math.round(clamp(anchor.top - 12, EDGE_PX, safeVh - effH - EDGE_PX));
    const availH = Math.max(minUsableH, Math.min(capH, Math.floor(safeVh - EDGE_PX - rawTop)));
    const top = Math.round(Math.max(EDGE_PX, Math.min(rawTop, safeVh - EDGE_PX - availH)));
    return {
      left: Math.round(anchor.left - GAP_PX - effW),
      top,
      maxHeight: Math.min(capH, Math.max(120, Math.floor(safeVh - EDGE_PX - top))),
      placement: 'left',
    };
  }

  const spaceBelow = Math.floor(safeVh - anchorBottom - GAP_PX - EDGE_PX);
  const spaceAbove = Math.floor(anchor.top - GAP_PX - EDGE_PX);
  const minVertical = Math.min(effH, minUsableH);
  const clampedLeft = Math.round(clamp(anchor.left, EDGE_PX, safeVw - effW - EDGE_PX));

  const placeAbove = (): PopoverPlacement => {
    const avail = Math.min(capH, Math.max(minUsableH, spaceAbove));
    const renderedH = Math.min(effH, avail);
    const top = Math.round(
      clamp(anchor.top - GAP_PX - renderedH, EDGE_PX, safeVh - EDGE_PX - avail),
    );
    const maxHeight = Math.min(
      capH,
      Math.max(120, Math.min(avail, Math.floor(safeVh - EDGE_PX - top))),
    );
    return {
      left: clampedLeft,
      top,
      maxHeight,
      placement: 'top',
    };
  };

  const placeBelow = (): PopoverPlacement => {
    const rawTop = Math.round(anchorBottom + GAP_PX);
    const top =
      safeVh - EDGE_PX - rawTop < minUsableH
        ? Math.max(EDGE_PX, Math.round(safeVh - EDGE_PX - minUsableH))
        : Math.max(EDGE_PX, rawTop);
    const maxHeight = Math.min(capH, Math.max(120, Math.floor(safeVh - EDGE_PX - top)));
    return {
      left: clampedLeft,
      top,
      maxHeight,
      placement: 'bottom',
    };
  };

  // 3. 放下方：窄视口下方空间不足以容纳完整浮窗且上方空间明显更大时优先翻转到上方（BL-QA-12）
  if (spaceBelow >= minVertical) {
    if (spaceBelow < effH && spaceAbove >= minVertical && spaceAbove > spaceBelow + 40) {
      return placeAbove();
    }
    return placeBelow();
  }
  // 4. 放上方
  if (spaceAbove >= minVertical) {
    return placeAbove();
  }
  // 5. 兜底右上安全停靠
  return {
    left: Math.round(Math.max(EDGE_PX, safeVw - effW - EDGE_PX)),
    top: EDGE_PX,
    maxHeight: capH,
    placement: 'corner',
  };
}

type ActiveStreamField =
  | 'title'
  | 'summary'
  | 'beforeSummary'
  | 'afterSummary'
  | 'differences'
  | 'impact'
  | 'relatedFiles'
  | null;

function resolveActiveStreamField(partial: PartialSpotlightExplain | null | undefined): ActiveStreamField {
  if (!partial) return null;
  if (partial.relatedFiles && partial.relatedFiles.length > 0) return 'relatedFiles';
  if (partial.impact) return 'impact';
  if (partial.differences && partial.differences.length > 0) return 'differences';
  if (partial.afterSummary) return 'afterSummary';
  if (partial.beforeSummary) return 'beforeSummary';
  if (partial.summary) return 'summary';
  if (partial.title) return 'title';
  return null;
}

export const SpotlightExplainPopover: React.FC<SpotlightExplainPopoverProps> = ({
  activeExplain,
  baseLabel,
  targetLabel,
  totalDiffs,
  currentIdx,
  onClose,
  onNavigate,
  onRetry,
  onOpenCodeDiff,
}) => {
  const popoverRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<PopoverPlacement | null>(null);

  const recomputePosition = useCallback(() => {
    if (!activeExplain) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const el = popoverRef.current;
    const bodyEl = bodyRef.current;
    const popW = el && el.offsetWidth > 0 ? el.offsetWidth : Math.min(DEFAULT_WIDTH, vw - EDGE_PX * 2);
    const bodyOverflow = bodyEl ? Math.max(0, bodyEl.scrollHeight - bodyEl.clientHeight) : 0;
    const popH =
      el && el.offsetHeight > 0
        ? el.offsetHeight + bodyOverflow
        : Math.min(DEFAULT_HEIGHT, vh - EDGE_PX * 2);
    const next = computeExplainPopoverPosition(activeExplain.anchorRect, popW, popH, vw, vh);
    setPosition((prev) =>
      prev &&
      prev.left === next.left &&
      prev.top === next.top &&
      prev.maxHeight === next.maxHeight &&
      prev.placement === next.placement
        ? prev
        : next,
    );
  }, [activeExplain]);

  useLayoutEffect(() => {
    if (!activeExplain) {
      setPosition(null);
      return;
    }
    recomputePosition();
    window.addEventListener('resize', recomputePosition, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && popoverRef.current) {
      observer = new ResizeObserver(() => recomputePosition());
      observer.observe(popoverRef.current);
    }
    return () => {
      window.removeEventListener('resize', recomputePosition);
      observer?.disconnect();
    };
  }, [
    activeExplain,
    activeExplain?.loading,
    activeExplain?.data,
    activeExplain?.partial,
    activeExplain?.streamStatus,
    recomputePosition,
  ]);

  // Esc 与点击浮窗外部区域关闭（iframe 内部点击另起 bl:spotlight-click 直接切换内容）
  useEffect(() => {
    if (!activeExplain) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      // 点击「AI 讲解」开关按钮本身交给其自身 onClick 处理，避免二次抖动
      if ((target as HTMLElement).closest?.('[data-testid="live-diff-ai-explain-btn"]')) return;
      onClose();
    };

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('mousedown', onMouseDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [activeExplain, onClose]);

  const visualTokens = useMemo(
    () => extractVisualTokens(activeExplain?.spot.itemA, activeExplain?.spot.itemB),
    [activeExplain?.spot.itemA, activeExplain?.spot.itemB],
  );

  if (!activeExplain || typeof document === 'undefined') return null;

  const { spot, loading, streamStatus, partial, error, data } = activeExplain;
  const isStreamingPartial = Boolean(loading && hasPartialSpotlightContent(partial));
  const rawStreamKind = classifyStreamStatus(streamStatus);
  const streamKind =
    isStreamingPartial && rawStreamKind === 'thinking' ? 'streaming' : rawStreamKind;
  const effectiveStreamStatus =
    isStreamingPartial && rawStreamKind === 'thinking'
      ? '实时生成中…'
      : streamStatus || (isStreamingPartial ? '实时生成中…' : '分析中…');
  const activeStreamField = isStreamingPartial ? resolveActiveStreamField(partial) : null;
  const displayTitle = data?.title || partial?.title || spot.label;
  const kindMeta = KIND_META[spot.kind];
  const fallbackPos = computeExplainPopoverPosition(
    activeExplain.anchorRect,
    DEFAULT_WIDTH,
    DEFAULT_HEIGHT,
    window.innerWidth || 1280,
    window.innerHeight || 800,
  );
  const pos = position ?? fallbackPos;

  const renderCursor = (field: ActiveStreamField) =>
    activeStreamField === field ? (
      <span className="bl-stream-cursor" data-testid="spotlight-stream-cursor" aria-hidden="true" />
    ) : null;

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={`红框差异 #${spot.id} AI 讲解`}
      data-testid="spotlight-explain-popover"
      data-placement={pos.placement}
      data-spot-id={spot.id}
      className="bl-spotlight-popover"
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        maxHeight: `${pos.maxHeight}px`,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {/* 1. 顶栏：红框编号 + 差异类型 + 标题 + 关闭 */}
      <div className="bl-spotlight-popover-head shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="bl-spotlight-spot-badge mono shrink-0">#{spot.id}</span>
          <span className="bl-spotlight-kind-pill shrink-0" data-tone={kindMeta.tone}>
            {kindMeta.label}
          </span>
          <h3 className="text-[13px] font-semibold leading-snug truncate" title={displayTitle}>
            {displayTitle}
            {renderCursor('title')}
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          data-testid="spotlight-explain-close"
          aria-label="关闭差异讲解"
          title="关闭 (Esc)"
          className="bl-spotlight-close-btn shrink-0"
        >
          <X size={14} />
        </button>
      </div>

      {/* 2. 副信息行：分支对照 + AI 来源 / 流式阶段 / 缓存态 */}
      <div className="bl-spotlight-popover-meta shrink-0">
        <div className="flex items-center gap-1.5 min-w-0 mono text-[10.5px]">
          <span className="truncate" style={{ color: 'var(--muted)' }} title={baseLabel}>
            A {baseLabel}
          </span>
          <span className="opacity-40 shrink-0">↔</span>
          <span className="truncate font-medium" style={{ color: 'var(--accent)' }} title={targetLabel}>
            B {targetLabel}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0 max-w-[66%] mono text-[10px]">
          {loading ? (
            <span
              data-testid="spotlight-stream-status"
              data-stream-kind={streamKind}
              className="bl-spotlight-stream-status inline-flex items-center gap-1.5 min-w-0"
              title={effectiveStreamStatus}
            >
              <span className="bl-stream-dot" data-stream-kind={streamKind} aria-hidden="true" />
              <span className="truncate">{effectiveStreamStatus}</span>
            </span>
          ) : data ? (
            <>
              <span
                className="bl-spotlight-source-badge"
                data-fallback={data.isFallback ? 'true' : undefined}
              >
                {data.isFallback ? '本地即时对比' : data.provider}
              </span>
              {data.cached && (
                <span className="bl-spotlight-cached-badge">已缓存</span>
              )}
            </>
          ) : null}
        </div>
      </div>

      {/* 3. 主体可滚动内容区 */}
      <div ref={bodyRef} className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-3 text-xs">
        {loading && !isStreamingPartial ? (
          <div
            data-testid="spotlight-explain-loading"
            data-stream-kind={streamKind}
            className="space-y-3 py-1"
          >
            <div
              className="bl-spotlight-stage-banner flex items-center gap-2 text-[12px] font-medium"
              data-stream-kind={streamKind}
            >
              <span className="bl-stream-dot" data-stream-kind={streamKind} aria-hidden="true" />
              <Sparkles size={13} className="shrink-0 bl-stream-sparkle" />
              <span className="min-w-0 flex-1 break-words">
                {streamStatus || 'AI 正在分析这处差异…'}
              </span>
              {streamKind === 'priority' && (
                <span className="bl-stream-kind-tag shrink-0">优先解读</span>
              )}
              {streamKind === 'thinking' && (
                <span className="bl-stream-kind-tag shrink-0">思考中</span>
              )}
            </div>
            <div className="space-y-2">
              <div className="bl-spotlight-skeleton h-9 w-full" />
              <div className="grid grid-cols-2 gap-2">
                <div className="bl-spotlight-skeleton h-16" />
                <div className="bl-spotlight-skeleton h-16" />
              </div>
              <div className="bl-spotlight-skeleton h-4 w-4/5" />
              <div className="bl-spotlight-skeleton h-4 w-3/5" />
            </div>
          </div>
        ) : isStreamingPartial && partial ? (
          <div data-testid="spotlight-explain-streaming" className="space-y-3">
            {/* 一句话核心总结（实时流式生长） */}
            {partial.summary ? (
              <div
                data-testid="spotlight-explain-summary"
                className="bl-spotlight-summary-box text-[12.5px] leading-relaxed font-medium"
              >
                {partial.summary}
                {renderCursor('summary')}
              </div>
            ) : (
              <div className="bl-spotlight-skeleton h-9 w-full" />
            )}

            {/* 原版 A vs 对比版 B 双卡（只要任一侧或色块令牌已就绪立即展示） */}
            {(partial.beforeSummary ||
              partial.afterSummary ||
              visualTokens.swatchesA.length > 0 ||
              visualTokens.swatchesB.length > 0 ||
              visualTokens.badgesA.length > 0 ||
              visualTokens.badgesB.length > 0) && (
              <div className="grid grid-cols-2 gap-2">
                <div className="bl-spotlight-ab-card" data-side="a">
                  <div className="caps text-[10px] mb-1">原版 A</div>
                  <p className="text-[11.5px] leading-relaxed break-words" style={{ color: 'var(--muted)' }}>
                    {partial.beforeSummary ? (
                      <>
                        {partial.beforeSummary}
                        {renderCursor('beforeSummary')}
                      </>
                    ) : (
                      <span className="opacity-55">正在整理原版表现…</span>
                    )}
                  </p>
                  {(visualTokens.swatchesA.length > 0 || visualTokens.badgesA.length > 0) && (
                    <div className="mt-2 pt-1.5 flex flex-wrap gap-1.5" style={{ borderTop: '1px dashed var(--hair)' }}>
                      {visualTokens.swatchesA.map((sw) => (
                        <span
                          key={sw.key}
                          data-testid={`spotlight-swatch-a-${sw.key}`}
                          className="bl-spotlight-swatch-chip mono"
                          title={`${sw.label}: ${sw.value}`}
                        >
                          <span
                            className="bl-spotlight-swatch-dot"
                            style={{ backgroundColor: sw.value }}
                            aria-hidden="true"
                          />
                          <span className="truncate max-w-[96px]">{sw.label}</span>
                        </span>
                      ))}
                      {visualTokens.badgesA.map((b) => (
                        <span key={b.key} className="bl-spotlight-token-chip mono" title={`${b.label}: ${b.value}`}>
                          {b.label} {b.value}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="bl-spotlight-ab-card" data-side="b">
                  <div className="caps text-[10px] mb-1" style={{ color: 'var(--accent)' }}>
                    对比版 B
                  </div>
                  <p className="text-[11.5px] leading-relaxed break-words" style={{ color: 'var(--ink)' }}>
                    {partial.afterSummary ? (
                      <>
                        {partial.afterSummary}
                        {renderCursor('afterSummary')}
                      </>
                    ) : (
                      <span className="opacity-55">正在整理对比版表现…</span>
                    )}
                  </p>
                  {(visualTokens.swatchesB.length > 0 || visualTokens.badgesB.length > 0) && (
                    <div className="mt-2 pt-1.5 flex flex-wrap gap-1.5" style={{ borderTop: '1px dashed var(--hair)' }}>
                      {visualTokens.swatchesB.map((sw) => (
                        <span
                          key={sw.key}
                          data-testid={`spotlight-swatch-b-${sw.key}`}
                          className="bl-spotlight-swatch-chip mono"
                          title={`${sw.label}: ${sw.value}`}
                        >
                          <span
                            className="bl-spotlight-swatch-dot"
                            style={{ backgroundColor: sw.value }}
                            aria-hidden="true"
                          />
                          <span className="truncate max-w-[96px]">{sw.label}</span>
                        </span>
                      ))}
                      {visualTokens.badgesB.map((b) => (
                        <span key={b.key} className="bl-spotlight-token-chip mono" title={`${b.label}: ${b.value}`}>
                          {b.label} {b.value}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 具体差异要点（逐条流式显现） */}
            {partial.differences && partial.differences.length > 0 && (
              <div className="space-y-1.5">
                <div className="caps text-[10px]">具体差异要点</div>
                <ul className="space-y-1">
                  {partial.differences.map((point, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2 text-[11.5px] leading-relaxed"
                      style={{ color: 'var(--ink)' }}
                    >
                      <span
                        className="inline-block w-1.5 h-1.5 rounded-full mt-1.5 shrink-0"
                        style={{ background: 'var(--accent)' }}
                        aria-hidden="true"
                      />
                      <span className="break-words">
                        {point}
                        {idx === partial.differences!.length - 1 ? renderCursor('differences') : null}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* 视觉 / 体验影响 */}
            {partial.impact && (
              <div
                className="px-2.5 py-2 rounded-lg text-[11.5px] leading-relaxed"
                style={{
                  background: 'var(--surface)',
                  border: '1px solid var(--hair)',
                  color: 'var(--muted)',
                }}
              >
                <span className="caps text-[10px] mr-1.5" style={{ color: 'var(--ink)' }}>
                  体验影响
                </span>
                <span>
                  {partial.impact}
                  {renderCursor('impact')}
                </span>
              </div>
            )}

            {/* 关联源码 */}
            {partial.relatedFiles && partial.relatedFiles.length > 0 && (
              <div className="space-y-1.5">
                <div className="caps text-[10px]">关联源码</div>
                <div className="flex flex-wrap gap-1.5">
                  {partial.relatedFiles.map((file) => (
                    <button
                      key={file}
                      type="button"
                      onClick={() => onOpenCodeDiff?.(file)}
                      className="bl-spotlight-file-chip mono"
                      title={`点击在代码差异视图中查看 ${file}`}
                    >
                      {file}
                    </button>
                  ))}
                  {renderCursor('relatedFiles')}
                </div>
              </div>
            )}
          </div>
        ) : error ? (
          <div data-testid="spotlight-explain-error" className="py-3 space-y-2.5">
            <div className="text-[12px] leading-relaxed" style={{ color: 'var(--diff-del-ink, var(--redline, #ef4444))' }}>
              {error}
            </div>
            <button
              type="button"
              onClick={() => onRetry(false)}
              data-testid="spotlight-explain-retry"
              className="sheet-btn text-xs py-1 px-2.5"
            >
              <RefreshCw size={12} />
              <span>重试</span>
            </button>
          </div>
        ) : data ? (
          <>
            {/* 一句话核心总结 */}
            <div
              data-testid="spotlight-explain-summary"
              className="bl-spotlight-summary-box text-[12.5px] leading-relaxed font-medium"
            >
              {data.summary}
            </div>

            {/* 原版 A vs 对比版 B 双卡（含真实配色色块 swatch 与字号/字体/圆角胶囊） */}
            <div className="grid grid-cols-2 gap-2">
              <div className="bl-spotlight-ab-card" data-side="a">
                <div className="caps text-[10px] mb-1">原版 A</div>
                <p className="text-[11.5px] leading-relaxed break-words" style={{ color: 'var(--muted)' }}>
                  {data.beforeSummary || '无对应元素'}
                </p>
                {(visualTokens.swatchesA.length > 0 || visualTokens.badgesA.length > 0) && (
                  <div className="mt-2 pt-1.5 flex flex-wrap gap-1.5" style={{ borderTop: '1px dashed var(--hair)' }}>
                    {visualTokens.swatchesA.map((sw) => (
                      <span
                        key={sw.key}
                        data-testid={`spotlight-swatch-a-${sw.key}`}
                        className="bl-spotlight-swatch-chip mono"
                        title={`${sw.label}: ${sw.value}`}
                      >
                        <span
                          className="bl-spotlight-swatch-dot"
                          style={{ backgroundColor: sw.value }}
                          aria-hidden="true"
                        />
                        <span className="truncate max-w-[96px]">{sw.label}</span>
                      </span>
                    ))}
                    {visualTokens.badgesA.map((b) => (
                      <span key={b.key} className="bl-spotlight-token-chip mono" title={`${b.label}: ${b.value}`}>
                        {b.label} {b.value}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="bl-spotlight-ab-card" data-side="b">
                <div className="caps text-[10px] mb-1" style={{ color: 'var(--accent)' }}>
                  对比版 B
                </div>
                <p className="text-[11.5px] leading-relaxed break-words" style={{ color: 'var(--ink)' }}>
                  {data.afterSummary || '已移除该元素'}
                </p>
                {(visualTokens.swatchesB.length > 0 || visualTokens.badgesB.length > 0) && (
                  <div className="mt-2 pt-1.5 flex flex-wrap gap-1.5" style={{ borderTop: '1px dashed var(--hair)' }}>
                    {visualTokens.swatchesB.map((sw) => (
                      <span
                        key={sw.key}
                        data-testid={`spotlight-swatch-b-${sw.key}`}
                        className="bl-spotlight-swatch-chip mono"
                        title={`${sw.label}: ${sw.value}`}
                      >
                        <span
                          className="bl-spotlight-swatch-dot"
                          style={{ backgroundColor: sw.value }}
                          aria-hidden="true"
                        />
                        <span className="truncate max-w-[96px]">{sw.label}</span>
                      </span>
                    ))}
                    {visualTokens.badgesB.map((b) => (
                      <span key={b.key} className="bl-spotlight-token-chip mono" title={`${b.label}: ${b.value}`}>
                        {b.label} {b.value}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* 具体差异要点列表 */}
            {data.differences.length > 0 && (
              <div className="space-y-1.5">
                <div className="caps text-[10px]">具体差异要点</div>
                <ul className="space-y-1">
                  {data.differences.map((point, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2 text-[11.5px] leading-relaxed"
                      style={{ color: 'var(--ink)' }}
                    >
                      <span
                        className="inline-block w-1.5 h-1.5 rounded-full mt-1.5 shrink-0"
                        style={{ background: 'var(--accent)' }}
                        aria-hidden="true"
                      />
                      <span className="break-words">{point}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* 视觉 / 体验影响 */}
            {data.impact && (
              <div
                className="px-2.5 py-2 rounded-lg text-[11.5px] leading-relaxed"
                style={{
                  background: 'var(--surface)',
                  border: '1px solid var(--hair)',
                  color: 'var(--muted)',
                }}
              >
                <span className="caps text-[10px] mr-1.5" style={{ color: 'var(--ink)' }}>
                  体验影响
                </span>
                <span>{data.impact}</span>
              </div>
            )}

            {/* 可能涉及的源码文件 */}
            {data.relatedFiles.length > 0 && (
              <div className="space-y-1.5">
                <div className="caps text-[10px]">关联源码</div>
                <div className="flex flex-wrap gap-1.5">
                  {data.relatedFiles.map((file) => (
                    <button
                      key={file}
                      type="button"
                      onClick={() => onOpenCodeDiff?.(file)}
                      className="bl-spotlight-file-chip mono"
                      title={`点击在代码差异视图中查看 ${file}`}
                    >
                      {file}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : null}
      </div>

      {/* 4. 吸底操作栏：上一处 / 下一处 + 重新讲解 + 看代码差异 */}
      <div className="bl-spotlight-popover-footer shrink-0">
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={totalDiffs <= 1}
            onClick={() => onNavigate(-1)}
            data-testid="spotlight-explain-prev"
            className="bl-spotlight-footer-btn disabled:opacity-35"
            title="跳到上一处红框差异并讲解"
          >
            <ChevronLeft size={13} />
            <span>上一处</span>
          </button>
          <span className="mono text-[10.5px] px-1" style={{ color: 'var(--faint)' }}>
            {Math.min(currentIdx + 1, Math.max(1, totalDiffs))}/{Math.max(1, totalDiffs)}
          </span>
          <button
            type="button"
            disabled={totalDiffs <= 1}
            onClick={() => onNavigate(1)}
            data-testid="spotlight-explain-next"
            className="bl-spotlight-footer-btn disabled:opacity-35"
            title="跳到下一处红框差异并讲解"
          >
            <span>下一处</span>
            <ChevronRight size={13} />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={loading}
            onClick={() => onRetry(true)}
            data-testid="spotlight-explain-refresh"
            className="bl-spotlight-footer-btn disabled:opacity-35"
            title="忽略缓存重新生成 AI 讲解"
          >
            <RefreshCw size={11.5} className={loading ? 'animate-spin' : ''} />
            <span>重新讲解</span>
          </button>
          {onOpenCodeDiff && (
            <button
              type="button"
              onClick={() => onOpenCodeDiff()}
              data-testid="spotlight-explain-open-code"
              className="bl-spotlight-footer-btn bl-spotlight-footer-btn-accent"
              title="切换到代码对比视图"
            >
              <Code2 size={11.5} />
              <span>看代码差异</span>
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};
