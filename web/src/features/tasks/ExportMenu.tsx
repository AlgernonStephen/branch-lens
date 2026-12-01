import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Download, FileCode2, FileText } from 'lucide-react';

export interface ExportMenuProps {
  disabled?: boolean;
  onExportVisualHtml?: () => void;
  onOpenPrDraft?: () => void;
  className?: string;
  title?: string;
  testId?: string;
}

interface ExportMenuEntry {
  id: 'visual-html' | 'pr-draft';
  testId: string;
  title: string;
  badge?: string;
  description: string;
  featured?: boolean;
  icon: React.ReactNode;
  onSelect: () => void;
}

interface MenuGeometry {
  left: number;
  top: number;
  width: number;
  originX: number;
  placement: 'bottom' | 'top';
}

const MENU_GAP_PX = 6;
const VIEWPORT_EDGE_PX = 10;
const PREFERRED_MENU_WIDTH_PX = 316;
const ESTIMATED_ITEM_HEIGHT_PX = 66;

export const ExportMenu: React.FC<ExportMenuProps> = ({
  disabled = false,
  onExportVisualHtml,
  onOpenPrDraft,
  className = '',
  title = '导出差异可视化 HTML 报告或 PR 描述',
  testId = 'export-menu-trigger',
}) => {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [geometry, setGeometry] = useState<MenuGeometry | null>(null);

  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const items = useMemo<ExportMenuEntry[]>(() => {
    const list: ExportMenuEntry[] = [];
    if (onExportVisualHtml) {
      list.push({
        id: 'visual-html',
        testId: 'export-menu-visual-html',
        title: '导出差异可视化 HTML',
        badge: '离线报告',
        description: '单文件离线交互报告，含全页红框、卷帘与逐点对比',
        featured: true,
        icon: <FileCode2 size={14} />,
        onSelect: onExportVisualHtml,
      });
    }
    if (onOpenPrDraft) {
      list.push({
        id: 'pr-draft',
        testId: 'export-menu-pr-draft',
        title: '生成 PR 描述 (Markdown)',
        description: '汇总改动清单、视觉验收与 AI 摘要，适合粘贴 PR',
        icon: <FileText size={14} />,
        onSelect: onOpenPrDraft,
      });
    }
    return list;
  }, [onExportVisualHtml, onOpenPrDraft]);

  const computeGeometry = useCallback((): MenuGeometry | null => {
    const trigger = triggerRef.current;
    if (!trigger) return null;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const maxW = Math.max(220, vw - VIEWPORT_EDGE_PX * 2);
    const desiredW = Math.min(PREFERRED_MENU_WIDTH_PX, maxW);
    const menuEl = menuRef.current;
    const measuredW =
      menuEl && menuEl.offsetWidth > 0 ? Math.min(maxW, Math.ceil(menuEl.offsetWidth)) : desiredW;
    const fallbackH = items.length * ESTIMATED_ITEM_HEIGHT_PX + 16;
    const measuredH = menuEl && menuEl.offsetHeight > 0 ? Math.ceil(menuEl.offsetHeight) : fallbackH;

    // 默认右对齐触发按钮，并做左右视口边界防裁切
    let left = rect.right - measuredW;
    if (left < VIEWPORT_EDGE_PX) {
      left = Math.min(rect.left, vw - measuredW - VIEWPORT_EDGE_PX);
    }
    left = Math.max(VIEWPORT_EDGE_PX, Math.min(left, vw - measuredW - VIEWPORT_EDGE_PX));

    const spaceBelow = vh - rect.bottom - MENU_GAP_PX - VIEWPORT_EDGE_PX;
    const spaceAbove = rect.top - MENU_GAP_PX - VIEWPORT_EDGE_PX;
    const openUpward = spaceBelow < measuredH && spaceAbove > spaceBelow;
    const rawTop = openUpward
      ? rect.top - MENU_GAP_PX - measuredH
      : rect.bottom + MENU_GAP_PX;
    const top = Math.max(VIEWPORT_EDGE_PX, Math.min(rawTop, Math.max(VIEWPORT_EDGE_PX, vh - measuredH - VIEWPORT_EDGE_PX)));
    const triggerCenterX = rect.left + rect.width / 2;
    const originX = Math.max(18, Math.min(measuredW - 18, Math.round(triggerCenterX - left)));

    return {
      left: Math.round(left),
      top: Math.round(top),
      width: Math.round(desiredW),
      originX,
      placement: openUpward ? 'top' : 'bottom',
    };
  }, [items.length]);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, []);

  const openMenu = useCallback(
    (initialIdx = 0) => {
      if (disabled || items.length === 0) return;
      const safeIdx = Math.max(0, Math.min(items.length - 1, initialIdx));
      setActiveIndex(safeIdx);
      setGeometry(computeGeometry());
      setOpen(true);
    },
    [computeGeometry, disabled, items.length],
  );

  const selectItem = useCallback(
    (item: ExportMenuEntry) => {
      setOpen(false);
      item.onSelect();
    },
    [],
  );

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  useLayoutEffect(() => {
    if (!open) return;
    const next = computeGeometry();
    if (next) setGeometry(next);
  }, [open, items.length, computeGeometry]);

  useEffect(() => {
    if (!open) return;

    const onOutsidePointer = (e: Event) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((prev) => (prev + 1) % items.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
        return;
      }
      if (e.key === 'Home') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex(0);
        return;
      }
      if (e.key === 'End') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex(items.length - 1);
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        const item = items[activeIndex];
        if (item) selectItem(item);
        return;
      }
      if (e.key === 'Tab') {
        setOpen(false);
      }
    };

    const onViewportChange = (e: Event) => {
      if (e.type === 'scroll' && e.target instanceof Node && menuRef.current?.contains(e.target)) {
        return;
      }
      setOpen(false);
    };

    document.addEventListener('pointerdown', onOutsidePointer, true);
    document.addEventListener('mousedown', onOutsidePointer, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onViewportChange, { passive: true });
    window.addEventListener('scroll', onViewportChange, { passive: true, capture: true });

    return () => {
      document.removeEventListener('pointerdown', onOutsidePointer, true);
      document.removeEventListener('mousedown', onOutsidePointer, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [activeIndex, closeMenu, items, open, selectItem]);

  if (items.length === 0) return null;

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (open) return;
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openMenu(0);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      openMenu(items.length - 1);
    }
  };

  const menuPortal =
    open && geometry && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label="导出选项"
            data-testid="export-menu-popover"
            data-placement={geometry.placement}
            className="bl-lselect-menu bl-export-menu"
            style={{
              left: `${geometry.left}px`,
              top: `${geometry.top}px`,
              width: `${geometry.width}px`,
              transformOrigin: `${geometry.originX}px ${geometry.placement === 'top' ? 'bottom' : 'top'}`,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            {items.map((item, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  data-testid={item.testId}
                  data-active={active ? 'true' : 'false'}
                  data-featured={item.featured ? 'true' : undefined}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => selectItem(item)}
                  className="bl-export-item"
                >
                  <span className="bl-export-item-icon" aria-hidden="true">
                    {item.icon}
                  </span>
                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[12.5px] font-semibold leading-snug" style={{ color: 'var(--ink)' }}>
                        {item.title}
                      </span>
                      {item.badge && <span className="bl-export-item-badge">{item.badge}</span>}
                    </span>
                    <span className="block text-[11px] leading-relaxed" style={{ color: 'var(--muted)' }}>
                      {item.description}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-testid={testId}
        data-open={open ? 'true' : 'false'}
        onClick={() => (open ? closeMenu(false) : openMenu(0))}
        onKeyDown={handleTriggerKeyDown}
        className={`sheet-btn bl-export-trigger text-xs py-1 px-2.5 shrink-0 disabled:opacity-35 ${className}`.trim()}
        title={title}
      >
        <Download size={12} aria-hidden="true" />
        <span>导出</span>
        <ChevronDown size={11} className="bl-export-chevron" aria-hidden="true" />
      </button>
      {menuPortal}
    </>
  );
};
