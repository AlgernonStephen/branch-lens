import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface LiquidSelectOption<T extends string = string> {
  value: T;
  label: string;
  /** Optional secondary mono badge or subtitle inside the dropdown row */
  hint?: string;
  /** Disable selection; skipped during keyboard navigation */
  disabled?: boolean;
}

export type LiquidSelectSize = 'xs' | 'sm' | 'md';

export interface LiquidSelectProps<T extends string = string> {
  value: T;
  options: ReadonlyArray<LiquidSelectOption<T>>;
  onChange: (value: T) => void;
  ariaLabel: string;
  /** Placeholder shown when value is empty or does not match any option */
  placeholder?: string;
  /** Optional value treated as "unfiltered / default" for active filter highlight */
  defaultValue?: T;
  /** Visual size preset: xs (~24px), sm (~28px, default), md (~32px) */
  size?: LiquidSelectSize;
  /** Stretch trigger button to full container width */
  fullWidth?: boolean;
  className?: string;
  menuClassName?: string;
  minMenuWidth?: number;
  maxMenuWidth?: number;
  disabled?: boolean;
  testId?: string;
}

interface MenuGeometry {
  left: number;
  top: number;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
  originX: number;
  placement: 'bottom' | 'top';
}

const MENU_GAP_PX = 6;
const VIEWPORT_EDGE_PX = 10;

function findFirstEnabledIndex<T extends string>(options: ReadonlyArray<LiquidSelectOption<T>>): number {
  return options.findIndex((o) => !o.disabled);
}

function findLastEnabledIndex<T extends string>(options: ReadonlyArray<LiquidSelectOption<T>>): number {
  for (let i = options.length - 1; i >= 0; i -= 1) {
    if (!options[i].disabled) return i;
  }
  return -1;
}

function findNextEnabledIndex<T extends string>(
  options: ReadonlyArray<LiquidSelectOption<T>>,
  startIndex: number,
  step: 1 | -1,
): number {
  const len = options.length;
  if (len === 0) return -1;
  let idx = startIndex;
  for (let i = 0; i < len; i += 1) {
    idx = (idx + step + len) % len;
    if (!options[idx].disabled) return idx;
  }
  return -1;
}

export function LiquidSelect<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder,
  defaultValue,
  size = 'sm',
  fullWidth = false,
  className = '',
  menuClassName = '',
  minMenuWidth = 152,
  maxMenuWidth = 360,
  disabled = false,
  testId,
}: LiquidSelectProps<T>): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [geometry, setGeometry] = useState<MenuGeometry | null>(null);

  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const matchedIndex = useMemo(() => options.findIndex((o) => o.value === value), [options, value]);
  const selectedOption = matchedIndex >= 0 ? options[matchedIndex] : undefined;
  const isPlaceholder = !selectedOption && Boolean(placeholder);
  const displayLabel = selectedOption?.label ?? placeholder ?? '';
  const isFiltered = defaultValue !== undefined && value !== defaultValue;

  const computeGeometry = useCallback((): MenuGeometry | null => {
    const trigger = triggerRef.current;
    if (!trigger) return null;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth || 1440;
    const vh = window.innerHeight || 900;
    const maxW = Math.max(160, Math.min(maxMenuWidth, vw - VIEWPORT_EDGE_PX * 2));
    const minW = Math.min(Math.max(Math.ceil(rect.width), minMenuWidth), maxW);
    const menuEl = menuRef.current;
    const fallbackH = Math.min(288, options.length * 34 + 14);
    const measuredW =
      menuEl && menuEl.offsetWidth > 0 ? Math.min(maxW, Math.max(minW, Math.ceil(menuEl.offsetWidth))) : minW;
    const measuredH = menuEl && menuEl.offsetHeight > 0 ? Math.ceil(menuEl.offsetHeight) : fallbackH;

    let left = rect.left;
    if (left + measuredW > vw - VIEWPORT_EDGE_PX) {
      left = rect.right - measuredW;
    }
    left = Math.max(VIEWPORT_EDGE_PX, Math.min(left, vw - measuredW - VIEWPORT_EDGE_PX));

    const spaceBelow = vh - rect.bottom - MENU_GAP_PX - VIEWPORT_EDGE_PX;
    const spaceAbove = rect.top - MENU_GAP_PX - VIEWPORT_EDGE_PX;
    const openUpward = spaceBelow < measuredH && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(320, openUpward ? spaceAbove : spaceBelow));
    const effectiveH = Math.min(measuredH, maxHeight);
    const top = openUpward
      ? Math.max(VIEWPORT_EDGE_PX, rect.top - MENU_GAP_PX - effectiveH)
      : Math.max(VIEWPORT_EDGE_PX, rect.bottom + MENU_GAP_PX);
    const triggerCenterX = rect.left + rect.width / 2;
    const originX = Math.max(18, Math.min(measuredW - 18, Math.round(triggerCenterX - left)));

    return {
      left: Math.round(left),
      top: Math.round(top),
      minWidth: minW,
      maxWidth: Math.round(maxW),
      maxHeight: Math.round(maxHeight),
      originX,
      placement: openUpward ? 'top' : 'bottom',
    };
  }, [maxMenuWidth, minMenuWidth, options.length]);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, []);

  const openMenu = useCallback(
    (initialIdx?: number) => {
      if (disabled || options.length === 0) return;
      const defaultIdx =
        matchedIndex >= 0 && !options[matchedIndex]?.disabled
          ? matchedIndex
          : findFirstEnabledIndex(options);
      const nextIdx =
        initialIdx !== undefined && initialIdx >= 0 && !options[initialIdx]?.disabled
          ? initialIdx
          : defaultIdx;
      setActiveIndex(nextIdx);
      setGeometry(computeGeometry());
      setOpen(true);
    },
    [computeGeometry, disabled, matchedIndex, options],
  );

  const commitOption = useCallback(
    (opt: LiquidSelectOption<T>) => {
      if (opt.disabled) return;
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

  // Keep keyboard-focused option visible inside scrollable list
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = menuRef.current?.querySelector(`[data-option-index="${activeIndex}"]`);
    (el as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeIndex]);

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
        setActiveIndex((prev) => findNextEnabledIndex(options, prev < 0 ? -1 : prev, 1));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((prev) => findNextEnabledIndex(options, prev < 0 ? 0 : prev, -1));
        return;
      }
      if (e.key === 'Home') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex(findFirstEnabledIndex(options));
        return;
      }
      if (e.key === 'End') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex(findLastEnabledIndex(options));
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        const opt = activeIndex >= 0 ? options[activeIndex] : undefined;
        if (opt && !opt.disabled) commitOption(opt);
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
      openMenu();
    }
  };

  const chevronSize = size === 'xs' ? 11.5 : 13;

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
              maxWidth: `${geometry.maxWidth}px`,
              maxHeight: `${geometry.maxHeight}px`,
              transformOrigin: `${geometry.originX}px ${geometry.placement === 'top' ? 'bottom' : 'top'}`,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bl-lselect-list">
              {options.map((opt, idx) => {
                const selected = opt.value === value;
                const active = !opt.disabled && idx === activeIndex;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    disabled={opt.disabled}
                    aria-selected={selected}
                    aria-disabled={opt.disabled ? 'true' : undefined}
                    data-option-index={idx}
                    data-option-value={opt.value}
                    data-selected={selected ? 'true' : 'false'}
                    data-active={active ? 'true' : 'false'}
                    data-disabled={opt.disabled ? 'true' : undefined}
                    onMouseEnter={() => {
                      if (!opt.disabled) setActiveIndex(idx);
                    }}
                    onClick={() => commitOption(opt)}
                    className="bl-lselect-option"
                    title={opt.label}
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
        data-size={size}
        data-full-width={fullWidth ? 'true' : undefined}
        data-placeholder={isPlaceholder ? 'true' : undefined}
        data-open={open ? 'true' : 'false'}
        data-filtered={isFiltered ? 'true' : 'false'}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={handleTriggerKeyDown}
        className={`bl-lselect-trigger ${className}`.trim()}
        title={displayLabel}
      >
        <span className="bl-lselect-value truncate">{displayLabel}</span>
        <ChevronDown
          size={chevronSize}
          strokeWidth={2.1}
          className="bl-lselect-chevron shrink-0"
          aria-hidden="true"
        />
      </button>
      {menuPortal}
    </>
  );
}
