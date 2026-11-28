import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface LiquidSelectOption<T extends string = string> {
  value: T;
  label: string;
  /** Optional secondary mono badge or subtitle inside the dropdown row */
  hint?: string;
}

export interface LiquidSelectProps<T extends string = string> {
  value: T;
  options: ReadonlyArray<LiquidSelectOption<T>>;
  onChange: (value: T) => void;
  ariaLabel: string;
  /** Optional value treated as "unfiltered / default" for active filter highlight */
  defaultValue?: T;
  className?: string;
  menuClassName?: string;
  minMenuWidth?: number;
  disabled?: boolean;
  testId?: string;
}

interface MenuGeometry {
  left: number;
  top: number;
  minWidth: number;
  maxHeight: number;
  originX: number;
  placement: 'bottom' | 'top';
}

const MENU_GAP_PX = 6;
const VIEWPORT_EDGE_PX = 10;

export function LiquidSelect<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  defaultValue,
  className = '',
  menuClassName = '',
  minMenuWidth = 152,
  disabled = false,
  testId,
}: LiquidSelectProps<T>): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [geometry, setGeometry] = useState<MenuGeometry | null>(null);

  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const selectedIndex = useMemo(
    () => Math.max(0, options.findIndex((o) => o.value === value)),
    [options, value],
  );
  const selectedOption = options[selectedIndex] ?? options[0];
  const isFiltered = defaultValue !== undefined && value !== defaultValue;

  const computeGeometry = useCallback((): MenuGeometry | null => {
    const trigger = triggerRef.current;
    if (!trigger) return null;
    const rect = trigger.getBoundingClientRect();
    const minW = Math.max(Math.ceil(rect.width), minMenuWidth);
    const menuEl = menuRef.current;
    const measuredW = menuEl ? Math.max(minW, Math.ceil(menuEl.offsetWidth)) : minW;
    const measuredH = menuEl
      ? Math.ceil(menuEl.offsetHeight)
      : Math.min(288, options.length * 34 + 14);
    const vw = window.innerWidth || 1440;
    const vh = window.innerHeight || 900;

    let left = rect.left;
    if (left + measuredW > vw - VIEWPORT_EDGE_PX) {
      left = Math.max(VIEWPORT_EDGE_PX, rect.right - measuredW);
    }
    if (left < VIEWPORT_EDGE_PX) {
      left = VIEWPORT_EDGE_PX;
    }

    const spaceBelow = vh - rect.bottom - MENU_GAP_PX - VIEWPORT_EDGE_PX;
    const spaceAbove = rect.top - MENU_GAP_PX - VIEWPORT_EDGE_PX;
    const openUpward = spaceBelow < measuredH && spaceAbove > spaceBelow;
    const top = openUpward
      ? Math.max(VIEWPORT_EDGE_PX, rect.top - MENU_GAP_PX - measuredH)
      : rect.bottom + MENU_GAP_PX;
    const maxHeight = Math.max(120, Math.min(320, openUpward ? spaceAbove : spaceBelow));
    const triggerCenterX = rect.left + rect.width / 2;
    const originX = Math.max(18, Math.min(measuredW - 18, Math.round(triggerCenterX - left)));

    return {
      left: Math.round(left),
      top: Math.round(top),
      minWidth: minW,
      maxHeight: Math.round(maxHeight),
      originX,
      placement: openUpward ? 'top' : 'bottom',
    };
  }, [minMenuWidth, options.length]);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, []);

  const openMenu = useCallback(
    (initialIdx?: number) => {
      if (disabled || options.length === 0) return;
      setActiveIndex(initialIdx ?? selectedIndex);
      setGeometry(computeGeometry());
      setOpen(true);
    },
    [computeGeometry, disabled, options.length, selectedIndex],
  );

  const commitOption = useCallback(
    (opt: LiquidSelectOption<T>) => {
      if (opt.value !== value) {
        onChange(opt.value);
      }
      closeMenu(true);
    },
    [closeMenu, onChange, value],
  );

  // Refine exact placement after menu mounts (using real measured menu width/height)
  useLayoutEffect(() => {
    if (!open) return;
    const next = computeGeometry();
    if (next) {
      setGeometry(next);
    }
  }, [open, options.length, computeGeometry]);

  // Dismiss on outside pointerdown, Escape, resize, or outer scroll
  useEffect(() => {
    if (!open) return;

    const onPointerDown = (e: PointerEvent) => {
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
        setActiveIndex((prev) => (prev + 1) % options.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((prev) => (prev - 1 + options.length) % options.length);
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
        setActiveIndex(Math.max(0, options.length - 1));
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        const opt = options[activeIndex];
        if (opt) commitOption(opt);
        return;
      }
      if (e.key === 'Tab') {
        setOpen(false);
      }
    };

    const onReposition = () => {
      const next = computeGeometry();
      if (next) setGeometry(next);
    };

    const onOuterScroll = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      setOpen(false);
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onReposition, { passive: true });
    window.addEventListener('scroll', onOuterScroll, { passive: true, capture: true });

    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onOuterScroll, true);
    };
  }, [activeIndex, closeMenu, commitOption, computeGeometry, open, options]);

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (open) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openMenu(selectedIndex);
    }
  };

  const menuPortal =
    open && geometry && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            data-testid={testId ? `${testId}-menu` : undefined}
            data-placement={geometry.placement}
            className={`bl-lselect-menu ${menuClassName}`.trim()}
            style={{
              left: `${geometry.left}px`,
              top: `${geometry.top}px`,
              minWidth: `${geometry.minWidth}px`,
              maxHeight: `${geometry.maxHeight}px`,
              transformOrigin: `${geometry.originX}px ${geometry.placement === 'top' ? 'bottom' : 'top'}`,
            }}
          >
            <div className="bl-lselect-list">
              {options.map((opt, idx) => {
                const selected = opt.value === value;
                const active = idx === activeIndex;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-option-value={opt.value}
                    data-selected={selected ? 'true' : 'false'}
                    data-active={active ? 'true' : 'false'}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => commitOption(opt)}
                    className="bl-lselect-option"
                  >
                    <span className="bl-lselect-check" aria-hidden="true">
                      {selected ? <Check size={13} strokeWidth={2.5} /> : null}
                    </span>
                    <span className="bl-lselect-opt-label truncate">{opt.label}</span>
                    {opt.hint && <span className="bl-lselect-opt-hint mono">{opt.hint}</span>}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        data-testid={testId}
        data-value={value}
        data-open={open ? 'true' : 'false'}
        data-filtered={isFiltered ? 'true' : 'false'}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={handleTriggerKeyDown}
        className={`bl-lselect-trigger ${className}`.trim()}
        title={selectedOption?.label}
      >
        <span className="bl-lselect-value truncate">{selectedOption?.label ?? ''}</span>
        <ChevronDown size={13} strokeWidth={2.1} className="bl-lselect-chevron shrink-0" aria-hidden="true" />
      </button>
      {menuPortal}
    </>
  );
}
