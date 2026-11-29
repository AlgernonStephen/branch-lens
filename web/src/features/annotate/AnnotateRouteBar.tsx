import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import type { CompareTarget } from '../../types';
import { RouteBar } from '../shell/RouteBar';

export const ANNOTATE_ROUTE_BAR_COLLAPSED_KEY = 'branch-lens:annotate:route-bar-collapsed';

export function readRouteBarCollapsed(): boolean {
  try {
    const raw = window.localStorage.getItem(ANNOTATE_ROUTE_BAR_COLLAPSED_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function writeRouteBarCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(ANNOTATE_ROUTE_BAR_COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    // 隐私模式或受限环境静默降级
  }
}

function isNoLoginDesignReview(target: CompareTarget): boolean {
  return Boolean(target.noLogin && /\/design-review\//i.test(target.route));
}

interface AnnotateRouteBarProps {
  route: string;
  compareTargets: CompareTarget[];
  onRouteChange: (route: string) => void;
  onCollapse: () => void;
}

export const AnnotateRouteBar: React.FC<AnnotateRouteBarProps> = ({
  route,
  compareTargets,
  onRouteChange,
  onCollapse,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties>({});
  const barRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const activeTarget = compareTargets.find((t) => t.route === route) ?? null;

  useEffect(() => {
    if (compareTargets.length === 0 && menuOpen) {
      setMenuOpen(false);
    }
  }, [compareTargets.length, menuOpen]);

  // 定位下拉浮层并严格限制在路由栏左右安全边距内（800px 窄分屏不溢出）
  useLayoutEffect(() => {
    if (!menuOpen) return;
    const updatePosition = () => {
      const bar = barRef.current;
      const trigger = triggerRef.current;
      if (!bar || !trigger) return;
      const barRect = bar.getBoundingClientRect();
      const triggerRect = trigger.getBoundingClientRect();
      if (barRect.width <= 0) {
        setPopoverStyle({ left: 16, width: 'min(440px, calc(100% - 24px))' });
        return;
      }
      const margin = 12;
      const maxWidth = Math.max(240, Math.min(440, barRect.width - margin * 2));
      const desiredLeft = triggerRect.left - barRect.left;
      const clampedLeft = Math.max(margin, Math.min(desiredLeft, barRect.width - maxWidth - margin));
      setPopoverStyle({
        left: `${Math.round(clampedLeft)}px`,
        width: `${Math.round(maxWidth)}px`,
      });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [menuOpen]);

  // 点击外部或按 Escape 关闭下拉浮层
  useEffect(() => {
    if (!menuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  return (
    <div
      ref={barRef}
      data-testid="annotate-route-bar"
      className="bl-annotate-routebar px-4 sm:px-6 h-10 shrink-0 flex items-center gap-2.5 flex-nowrap text-xs relative z-30"
    >
      <RouteBar route={route} onRouteApply={onRouteChange} />

      {compareTargets.length > 0 && (
        <>
          <span
            className="h-4 w-px shrink-0"
            style={{ background: 'var(--hair-strong)' }}
            aria-hidden="true"
          />

          <button
            ref={triggerRef}
            type="button"
            data-testid="annotate-changed-pages-toggle"
            aria-expanded={menuOpen}
            aria-haspopup="listbox"
            data-open={menuOpen ? 'true' : undefined}
            onClick={() => setMenuOpen((prev) => !prev)}
            title={
              activeTarget
                ? `当前：${activeTarget.label} (${activeTarget.route}) · 点击查看全部 ${compareTargets.length} 个改动页面`
                : `点击查看并切换全部 ${compareTargets.length} 个改动页面`
            }
            className="bl-annotate-pages-trigger min-w-0 max-w-full"
          >
            <span className="shrink-0 font-medium">改动页面（{compareTargets.length}）</span>
            {activeTarget && (
              <>
                <span className="opacity-45 shrink-0" aria-hidden="true">
                  ·
                </span>
                <span className="truncate font-semibold" style={{ color: 'var(--accent)' }}>
                  {activeTarget.label}
                </span>
              </>
            )}
            <ChevronDown
              size={13}
              className={`shrink-0 opacity-70 transition-transform duration-200 ${
                menuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {menuOpen && (
            <div
              ref={popoverRef}
              data-testid="annotate-changed-pages-popover"
              className="bl-annotate-pages-popover"
              style={popoverStyle}
            >
              <div
                className="px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
                style={{ borderBottom: '1px solid var(--hair)' }}
              >
                <span className="caps">改动页面列表</span>
                <span className="mono" style={{ color: 'var(--faint)' }}>
                  共 {compareTargets.length} 项
                </span>
              </div>

              <div
                role="listbox"
                aria-label="全部改动页面"
                className="max-h-[320px] overflow-y-auto p-1.5 space-y-0.5"
              >
                {compareTargets.map((t) => {
                  const active = route === t.route;
                  const noLoginBadge = isNoLoginDesignReview(t);
                  return (
                    <button
                      key={t.route}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-testid="annotate-changed-page-option"
                      data-active={active ? 'true' : undefined}
                      onClick={() => {
                        onRouteChange(t.route);
                        setMenuOpen(false);
                      }}
                      className="bl-annotate-page-option w-full text-left"
                    >
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[12.5px] font-medium truncate">{t.label}</span>
                          {noLoginBadge && (
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded shrink-0 font-medium leading-none"
                              style={{ background: 'var(--accent)', color: '#fff' }}
                            >
                              免登录
                            </span>
                          )}
                        </div>
                        {active && (
                          <Check
                            size={13}
                            className="shrink-0"
                            style={{ color: 'var(--accent)' }}
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <div
                        className="mono text-[11px] truncate mt-0.5"
                        style={{ color: active ? 'var(--accent)' : 'var(--muted)' }}
                        title={t.route}
                      >
                        {t.route}
                      </div>
                      {t.reason && (
                        <div
                          className="text-[11px] truncate mt-0.5"
                          style={{ color: 'var(--faint)' }}
                          title={t.reason}
                        >
                          {t.reason}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      <button
        type="button"
        data-testid="annotate-route-bar-collapse"
        aria-label="收起路由栏"
        title="收起路由与改动页面栏，释放更多画布高度"
        onClick={onCollapse}
        className="bl-annotate-collapse-btn ml-auto shrink-0 inline-flex items-center gap-1"
      >
        <span>收起</span>
        <ChevronUp size={13} />
      </button>
    </div>
  );
};

interface CollapsedRouteBarPillProps {
  route: string;
  changedPagesCount: number;
  onExpand: () => void;
}

export const CollapsedRouteBarPill: React.FC<CollapsedRouteBarPillProps> = ({
  route,
  changedPagesCount,
  onExpand,
}) => (
  <button
    type="button"
    data-testid="annotate-route-bar-expand"
    aria-label="展开路由与改动页面栏"
    title={`${route} · 点击展开路由与改动页面栏`}
    onClick={onExpand}
    className="bl-annotate-route-pill inline-flex items-center gap-1 max-w-[152px] shrink-0"
  >
    <span className="mono text-[11px] truncate">{route}</span>
    {changedPagesCount > 0 && (
      <span className="bl-annotate-route-pill-count mono shrink-0">{changedPagesCount} 页</span>
    )}
    <ChevronDown size={11.5} className="shrink-0 opacity-70" />
  </button>
);
