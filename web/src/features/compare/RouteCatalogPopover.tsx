import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Layers, Search, SlidersHorizontal } from 'lucide-react';
import type { DiscoveredPageRoute } from '../../types';

const ROUTE_PARAM_RE =
  /:([\w-]+)(?:\([^)]*\))?[?*+]?|\[\[?(?:\.\.\.)?([\w-]+)\]\]?|(\*)(?=\/|$)/g;

export function expandRouteTemplate(template: string, values: Record<string, string>): string {
  return template.replace(ROUTE_PARAM_RE, (segment, colon, bracket, splat) => {
    const name = (colon ?? bracket ?? splat) as string;
    const raw = (values[name] || '1').trim() || '1';
    const repeated = segment.includes('...') || /[*+]$/.test(segment);
    return repeated
      ? raw.split('/').map(encodeURIComponent).join('/')
      : encodeURIComponent(raw);
  });
}

interface RouteCatalogPopoverProps {
  route: string;
  allRoutes: DiscoveredPageRoute[];
  routeParams?: Record<string, string>;
  onSelectRoute: (route: string) => void;
  onSaveRouteParams?: (patch: Record<string, string>) => Promise<void> | void;
}

export const RouteCatalogPopover: React.FC<RouteCatalogPopoverProps> = ({
  route,
  allRoutes,
  routeParams,
  onSelectRoute,
  onSaveRouteParams,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftParams, setDraftParams] = useState<Record<string, string>>({});
  const [draftDirectPath, setDraftDirectPath] = useState('');
  const [savingParams, setSavingParams] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const { affectedRoutes, otherRoutes } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? allRoutes.filter((r) =>
          [r.route, r.resolvedRoute, r.label, r.componentName, r.sourceFile]
            .filter(Boolean)
            .some((field) => field!.toLowerCase().includes(q)),
        )
      : allRoutes;
    return {
      affectedRoutes: filtered.filter((r) => r.affected),
      otherRoutes: filtered.filter((r) => !r.affected),
    };
  }, [allRoutes, query]);

  if (allRoutes.length === 0) return null;

  const routeKey = (r: DiscoveredPageRoute) => `${r.sourceFile}::${r.route}`;

  const openParamEditor = (r: DiscoveredPageRoute) => {
    const key = routeKey(r);
    if (editingKey === key) {
      setEditingKey(null);
      return;
    }
    setEditingKey(key);
    if (r.paramNames && r.paramNames.length > 0) {
      const initial: Record<string, string> = {};
      for (const name of r.paramNames) {
        initial[name] = routeParams?.[name] || r.sampleParams?.[name] || '1';
      }
      setDraftParams(initial);
    } else {
      setDraftDirectPath(routeParams?.[r.route] || r.resolvedRoute);
    }
  };

  const handleSaveAndJump = async (r: DiscoveredPageRoute, e: React.FormEvent) => {
    e.preventDefault();
    if (savingParams) return;
    setSavingParams(true);
    try {
      let patch: Record<string, string>;
      let targetPath: string;
      if (r.paramNames && r.paramNames.length > 0) {
        patch = Object.fromEntries(
          r.paramNames.map((name) => [name, (draftParams[name] || '').trim() || '1']),
        );
        targetPath = expandRouteTemplate(r.route, patch);
      } else {
        const cleaned = draftDirectPath.trim();
        targetPath = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
        patch = { [r.route]: targetPath };
      }
      await onSaveRouteParams?.(patch);
      onSelectRoute(targetPath);
      setEditingKey(null);
      setOpen(false);
    } finally {
      setSavingParams(false);
    }
  };

  const renderItem = (r: DiscoveredPageRoute) => {
    const key = routeKey(r);
    const active = route === r.resolvedRoute || route === r.route;
    const isEditing = editingKey === key;
    const depthLabel =
      r.dependencyDepth === 0
        ? '直接改动'
        : typeof r.dependencyDepth === 'number' && r.dependencyDepth > 0
          ? `依赖深度 ${r.dependencyDepth}`
          : null;

    return (
      <div key={key} className="bl-route-catalog-item" data-active={active ? 'true' : undefined}>
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onSelectRoute(r.resolvedRoute);
              setOpen(false);
            }}
            className="flex-1 min-w-0 text-left space-y-0.5"
          >
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-medium text-[12px]" style={{ color: 'var(--ink)' }}>
                {r.label}
              </span>
              <span className="mono text-[11px]" style={{ color: active ? 'var(--accent)' : 'var(--muted)' }}>
                {r.resolvedRoute}
              </span>
              {r.isParameterized && (
                <span
                  className="mono text-[10px] px-1.5 py-0.5 rounded"
                  style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                >
                  参数化
                </span>
              )}
              {depthLabel && (
                <span
                  className="mono text-[10px] px-1.5 py-0.5 rounded"
                  style={{
                    background: 'var(--redline-soft, var(--accent-soft))',
                    color: 'var(--redline, var(--accent))',
                  }}
                >
                  {depthLabel}
                </span>
              )}
              {r.affected && r.changedFiles.length > 0 && (
                <span className="mono text-[10px]" style={{ color: 'var(--muted)' }}>
                  {r.changedFiles.length} 个改动文件
                </span>
              )}
            </div>
            <div className="mono text-[10.5px] truncate" style={{ color: 'var(--faint)' }}>
              {r.isParameterized ? `${r.route} · ` : ''}
              {r.sourceFile}
            </div>
          </button>

          {r.isParameterized && (
            <button
              type="button"
              onClick={() => openParamEditor(r)}
              className="bl-card-action inline-flex items-center gap-1 shrink-0 text-[11px]"
              title="编辑路由参数并保存至项目配置"
            >
              <SlidersHorizontal size={11} />
              <span>{isEditing ? '收起' : '配置参数'}</span>
            </button>
          )}
        </div>

        {isEditing && (
          <form
            onSubmit={(e) => void handleSaveAndJump(r, e)}
            className="mt-2 pt-2 space-y-2"
            style={{ borderTop: '1px solid var(--hair)' }}
          >
            {r.paramNames && r.paramNames.length > 0 ? (
              <div className="grid grid-cols-2 gap-2">
                {r.paramNames.map((name) => (
                  <label key={name} className="block">
                    <span className="mono text-[10px] block mb-0.5" style={{ color: 'var(--muted)' }}>
                      :{name}
                    </span>
                    <input
                      type="text"
                      aria-label={`参数 ${name}`}
                      value={draftParams[name] ?? ''}
                      onChange={(e) =>
                        setDraftParams((prev) => ({ ...prev, [name]: e.target.value }))
                      }
                      className="sheet-input w-full h-7 text-[11px] mono"
                    />
                  </label>
                ))}
              </div>
            ) : (
              <label className="block">
                <span className="mono text-[10px] block mb-0.5" style={{ color: 'var(--muted)' }}>
                  示例路径
                </span>
                <input
                  type="text"
                  aria-label={`示例路径 ${r.route}`}
                  value={draftDirectPath}
                  onChange={(e) => setDraftDirectPath(e.target.value)}
                  className="sheet-input w-full h-7 text-[11px] mono"
                />
              </label>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="mono text-[10.5px] truncate" style={{ color: 'var(--muted)' }}>
                目标：
                {r.paramNames && r.paramNames.length > 0
                  ? expandRouteTemplate(r.route, draftParams)
                  : draftDirectPath || r.resolvedRoute}
              </span>
              <button
                type="submit"
                disabled={savingParams}
                className="sheet-btn sheet-btn-primary text-[11px] py-0.5 px-2.5 shrink-0"
              >
                {savingParams ? '保存中…' : '保存并跳转'}
              </button>
            </div>
          </form>
        )}
      </div>
    );
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] transition-colors"
        style={{
          background: open ? 'var(--accent-soft)' : 'transparent',
          color: open ? 'var(--accent)' : 'var(--ink)',
          border: `1px solid ${open ? 'var(--accent)' : 'var(--hair-strong)'}`,
          fontWeight: 520,
        }}
        title="查看并搜索全仓前端页面路由目录"
      >
        <Layers size={12} />
        <span>全仓页面目录 ({allRoutes.length})</span>
        <ChevronDown size={12} />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="全仓页面目录"
          className="bl-route-catalog absolute left-0 top-full mt-1.5 w-[440px] max-w-[90vw] z-40 flex flex-col overflow-hidden"
        >
          <div
            className="p-2.5 flex items-center gap-2 shrink-0"
            style={{ borderBottom: '1px solid var(--hair)' }}
          >
            <Search size={13} style={{ color: 'var(--muted)' }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索路由、页面名或源码文件…"
              aria-label="搜索全仓页面"
              autoFocus
              className="flex-1 bg-transparent outline-none text-xs"
              style={{ color: 'var(--ink)' }}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="text-[11px] hover:underline"
                style={{ color: 'var(--muted)' }}
              >
                清空
              </button>
            )}
          </div>

          <div className="max-h-[360px] overflow-y-auto p-2 space-y-3">
            {affectedRoutes.length > 0 && (
              <section className="space-y-1">
                <div className="caps px-2 py-0.5">
                  本次改动波及页面 ({affectedRoutes.length})
                </div>
                {affectedRoutes.map(renderItem)}
              </section>
            )}

            {otherRoutes.length > 0 && (
              <section className="space-y-1">
                <div className="caps px-2 py-0.5">
                  全仓前端页面 ({otherRoutes.length})
                </div>
                {otherRoutes.map(renderItem)}
              </section>
            )}

            {affectedRoutes.length === 0 && otherRoutes.length === 0 && (
              <div className="py-6 text-center text-xs" style={{ color: 'var(--muted)' }}>
                未匹配到页面路由
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
