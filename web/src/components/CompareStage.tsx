import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { BranchNode, CompareTarget, PreviewInstance } from '../types';
import { VIEWPORT_PRESETS, type ViewportPreset } from './TopBar';

export type CompareViewMode = 'split' | 'slider' | 'blend' | 'onion' | 'single';

interface DomItem {
  idx: number;
  tag: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  bg: string;
  color: string;
}

interface DomSnapshot {
  route: string;
  isLoginLike: boolean;
  scrollHeight: number;
  items: DomItem[];
}

interface LiveDiffSpot {
  id: number;
  kind: 'added' | 'removed' | 'changed' | 'style';
  label: string;
  idxA?: number;
  idxB?: number;
  y: number;
}

interface CompareStageProps {
  branches: BranchNode[];
  instances: Record<string, PreviewInstance>;
  baseRef: string | null;
  targetRef: string | null;
  route: string;
  onRouteChange: (route: string) => void;
  compareTargets: CompareTarget[];
  hasSavedSession: boolean;
  onSessionSaved: () => void;
  onClearSession: () => void;
  viewport: ViewportPreset;
  onViewportChange: (v: ViewportPreset) => void;
  onBaseChange: (ref: string) => void;
  onTargetChange: (ref: string) => void;
  onSwap: () => void;
  onRetryStart: (ref: string) => void;
  onGoAnnotate: () => void;
  onBackToTree: () => void;
  onOpenLogs: () => void;
}

function buildFrameUrl(
  previewUrl: string | null,
  route: string,
  reloadNonce: number,
  slot: 'a' | 'b',
): string | null {
  if (!previewUrl) return null;
  const cleanRoute = route.startsWith('/') ? route : `/${route}`;
  const url = new URL(cleanRoute, previewUrl);
  url.searchParams.set('_bl_slot', slot);
  if (reloadNonce > 0) url.searchParams.set('_bl', String(reloadNonce));
  return url.toString();
}

function computeLiveDiffs(snapA: DomSnapshot | null, snapB: DomSnapshot | null): LiveDiffSpot[] {
  if (!snapA || !snapB) return [];
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const keyOf = (item: DomItem) => `${item.tag}::${norm(item.text)}`;

  const mapA = new Map<string, DomItem[]>();
  for (const item of snapA.items) {
    const k = keyOf(item);
    const arr = mapA.get(k) || [];
    arr.push(item);
    mapA.set(k, arr);
  }
  const mapB = new Map<string, DomItem[]>();
  for (const item of snapB.items) {
    const k = keyOf(item);
    const arr = mapB.get(k) || [];
    arr.push(item);
    mapB.set(k, arr);
  }

  const rawSpots: Omit<LiveDiffSpot, 'id'>[] = [];
  const usedB = new Set<number>();

  // 1. Items present in B but not A (added / changed text)
  for (const b of snapB.items) {
    const k = keyOf(b);
    if (!mapA.has(k)) {
      // Check if an item in A sits at nearly the same position (modified text/element)
      const nearA = snapA.items.find(
        (a) =>
          !mapB.has(keyOf(a)) &&
          Math.abs(a.y - b.y) < 36 &&
          Math.abs(a.x - b.x) < 120,
      );
      usedB.add(b.idx);
      rawSpots.push({
        kind: nearA ? 'changed' : 'added',
        label: nearA
          ? `「${nearA.text.slice(0, 12)}」→「${b.text.slice(0, 14)}」`
          : `新增「${b.text.slice(0, 16)}」`,
        idxA: nearA?.idx,
        idxB: b.idx,
        y: b.y,
      });
    } else {
      // Same text — check visual style change (bg or text color)
      const matchA = mapA.get(k)![0];
      if (matchA && (matchA.bg !== b.bg || matchA.color !== b.color)) {
        usedB.add(b.idx);
        rawSpots.push({
          kind: 'style',
          label: `样式调整「${b.text.slice(0, 16)}」`,
          idxA: matchA.idx,
          idxB: b.idx,
          y: b.y,
        });
      }
    }
  }

  // 2. Items present in A but completely removed in B
  for (const a of snapA.items) {
    const k = keyOf(a);
    if (!mapB.has(k)) {
      const alreadyPaired = rawSpots.some((s) => s.idxA === a.idx);
      if (!alreadyPaired) {
        rawSpots.push({
          kind: 'removed',
          label: `移除「${a.text.slice(0, 16)}」`,
          idxA: a.idx,
          y: a.y,
        });
      }
    }
  }

  // Deduplicate spatially close spots (keep most descriptive within 28px vertically)
  rawSpots.sort((x, y) => x.y - y.y);
  const compact: LiveDiffSpot[] = [];
  for (const spot of rawSpots) {
    const duplicate = compact.some((c) => Math.abs(c.y - spot.y) < 22 && c.kind === spot.kind);
    if (duplicate) continue;
    compact.push({ ...spot, id: compact.length + 1 });
    if (compact.length >= 16) break;
  }
  return compact;
}

export const CompareStage: React.FC<CompareStageProps> = ({
  branches,
  instances,
  baseRef,
  targetRef,
  route,
  onRouteChange,
  compareTargets,
  hasSavedSession,
  onSessionSaved,
  onClearSession,
  viewport,
  onViewportChange,
  onBaseChange,
  onTargetChange,
  onSwap,
  onRetryStart,
  onGoAnnotate,
  onBackToTree,
  onOpenLogs,
}) => {
  const [viewMode, setViewMode] = useState<CompareViewMode>('split');
  const [sliderPos, setSliderPos] = useState(50);
  const [opacity, setOpacity] = useState(50);
  const [draggingSlider, setDraggingSlider] = useState(false);
  const [holdingOriginal, setHoldingOriginal] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [syncEnabled, setSyncEnabled] = useState(true);
  const [spotlightEnabled, setSpotlightEnabled] = useState(true);
  const [snapA, setSnapA] = useState<DomSnapshot | null>(null);
  const [snapB, setSnapB] = useState<DomSnapshot | null>(null);
  const [activeDiffIdx, setActiveDiffIdx] = useState<number>(0);

  const sliderContainerRef = useRef<HTMLDivElement>(null);
  const iframeARef = useRef<HTMLIFrameElement>(null);
  const iframeBRef = useRef<HTMLIFrameElement>(null);
  const lastStorageHashRef = useRef<string>('');

  const baseInst = baseRef ? instances[baseRef] : undefined;
  const targetInst = targetRef ? instances[targetRef] : undefined;

  const baseBranchNode = branches.find((b) => b.ref === baseRef);
  const targetBranchNode = branches.find((b) => b.ref === targetRef);

  const baseUrl = buildFrameUrl(baseInst?.status === 'ready' ? baseInst.previewUrl : null, route, reloadNonce, 'a');
  const targetUrl = buildFrameUrl(targetInst?.status === 'ready' ? targetInst.previewUrl : null, route, reloadNonce, 'b');

  const liveDiffs = useMemo(() => computeLiveDiffs(snapA, snapB), [snapA, snapB]);
  const isOnLoginScreen = !!(snapA?.isLoginLike || snapB?.isLoginLike);

  // Reset DOM snapshots when route or refs change
  useEffect(() => {
    setSnapA(null);
    setSnapB(null);
    setActiveDiffIdx(0);
  }, [route, baseRef, targetRef, reloadNonce]);

  const postToFrame = useCallback((slot: 'a' | 'b', payload: Record<string, unknown>) => {
    const el = slot === 'a' ? iframeARef.current : iframeBRef.current;
    try {
      el?.contentWindow?.postMessage({ __bl_cmd: true, ...payload }, '*');
    } catch {
      // ignore cross-origin transient errors
    }
  }, []);

  const triggerDomRescan = useCallback(() => {
    postToFrame('a', { type: 'bl:scan-dom' });
    postToFrame('b', { type: 'bl:scan-dom' });
  }, [postToFrame]);

  // Push highlight boxes to both live iframes whenever liveDiffs / activeDiffIdx / toggle updates
  useEffect(() => {
    if (!spotlightEnabled || liveDiffs.length === 0) {
      postToFrame('a', { type: 'bl:highlight', highlights: [], activeId: null });
      postToFrame('b', { type: 'bl:highlight', highlights: [], activeId: null });
      return;
    }
    const active = liveDiffs[activeDiffIdx] ?? liveDiffs[0];
    const highlightsA = liveDiffs
      .filter((d) => typeof d.idxA === 'number')
      .map((d) => ({ id: d.id, idx: d.idxA }));
    const highlightsB = liveDiffs
      .filter((d) => typeof d.idxB === 'number')
      .map((d) => ({ id: d.id, idx: d.idxB }));
    postToFrame('a', { type: 'bl:highlight', highlights: highlightsA, activeId: active?.id ?? null });
    postToFrame('b', { type: 'bl:highlight', highlights: highlightsB, activeId: active?.id ?? null });
  }, [liveDiffs, activeDiffIdx, spotlightEnabled, postToFrame]);

  const focusDiffSpot = useCallback(
    (nextIndex: number) => {
      if (liveDiffs.length === 0) return;
      const wrapped = ((nextIndex % liveDiffs.length) + liveDiffs.length) % liveDiffs.length;
      setActiveDiffIdx(wrapped);
      const spot = liveDiffs[wrapped];
      const highlightsA = liveDiffs
        .filter((d) => typeof d.idxA === 'number')
        .map((d) => ({ id: d.id, idx: d.idxA }));
      const highlightsB = liveDiffs
        .filter((d) => typeof d.idxB === 'number')
        .map((d) => ({ id: d.id, idx: d.idxB }));
      if (typeof spot.idxA === 'number') {
        postToFrame('a', { type: 'bl:focus', idx: spot.idxA, highlights: highlightsA, activeId: spot.id });
      } else {
        postToFrame('a', { type: 'bl:scroll', x: 0, y: Math.max(0, spot.y - 160) });
      }
      if (typeof spot.idxB === 'number') {
        postToFrame('b', { type: 'bl:focus', idx: spot.idxB, highlights: highlightsB, activeId: spot.id });
      } else {
        postToFrame('b', { type: 'bl:scroll', x: 0, y: Math.max(0, spot.y - 160) });
      }
    },
    [liveDiffs, postToFrame],
  );

  // Listen to bridge messages from iframe A & iframe B
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const data = ev.data;
      if (!data || !data.__bl) return;
      const slot: 'a' | 'b' | '' =
        data.slot === 'a' || data.slot === 'b'
          ? data.slot
          : ev.source === iframeARef.current?.contentWindow
            ? 'a'
            : ev.source === iframeBRef.current?.contentWindow
              ? 'b'
              : '';
      if (!slot) return;
      const sibling: 'a' | 'b' = slot === 'a' ? 'b' : 'a';

      if (data.type === 'bl:scroll' && syncEnabled) {
        postToFrame(sibling, { type: 'bl:scroll', x: data.x, y: data.y });
      } else if (data.type === 'bl:route' && typeof data.route === 'string') {
        if (syncEnabled) {
          postToFrame(sibling, { type: 'bl:navigate', route: data.route });
        }
        setTimeout(() => {
          postToFrame('a', { type: 'bl:scan-dom' });
          postToFrame('b', { type: 'bl:scan-dom' });
        }, 700);
      } else if (data.type === 'bl:storage') {
        const local = (data.localStorage || {}) as Record<string, string>;
        const sess = (data.sessionStorage || {}) as Record<string, string>;
        const count = Object.keys(local).length + Object.keys(sess).length;
        if (count > 0) {
          const sig = JSON.stringify([local, sess]);
          if (sig !== lastStorageHashRef.current) {
            lastStorageHashRef.current = sig;
            void api.saveRepoSession({ localStorage: local, sessionStorage: sess }).then((r) => {
              if (r.hasSession) onSessionSaved();
            }).catch(() => {});
            const siblingIsLogin = sibling === 'a' ? snapA?.isLoginLike : snapB?.isLoginLike;
            postToFrame(sibling, {
              type: 'bl:apply-storage',
              localStorage: local,
              sessionStorage: sess,
              reload: !!siblingIsLogin,
            });
          }
        }
      } else if (data.type === 'bl:dom-snapshot') {
        const snap: DomSnapshot = {
          route: String(data.route || route),
          isLoginLike: !!data.isLoginLike,
          scrollHeight: Number(data.scrollHeight || 0),
          items: Array.isArray(data.items) ? data.items : [],
        };
        if (slot === 'a') setSnapA(snap);
        else setSnapB(snap);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [syncEnabled, postToFrame, onSessionSaved, route, snapA?.isLoginLike, snapB?.isLoginLike]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        e.preventDefault();
        setHoldingOriginal(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setHoldingOriginal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  useEffect(() => {
    if (!draggingSlider) return;
    const onMove = (e: MouseEvent) => {
      const rect = sliderContainerRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const pct = Math.max(2, Math.min(98, ((e.clientX - rect.left) / rect.width) * 100));
      setSliderPos(pct);
    };
    const onUp = () => setDraggingSlider(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingSlider]);

  const isAutoViewport = viewport.id === 'auto';
  const frameBoxStyle: React.CSSProperties = isAutoViewport
    ? { width: '100%', height: '100%' }
    : {
        width: `${viewport.width}px`,
        height: `${viewport.height}px`,
        flexShrink: 0,
      };
  const viewportHostClass = isAutoViewport
    ? 'flex-1 min-h-0 flex items-stretch justify-stretch overflow-hidden bg-white'
    : 'flex-1 min-h-0 overflow-auto p-3';

  const renderPlaceholder = (
    role: string,
    ref: string | null,
    inst: PreviewInstance | undefined,
    isTargetSlot = false,
  ) => {
    if (!ref) {
      const candidates = branches.filter((b) => b.ref !== (isTargetSlot ? baseRef : targetRef));
      return (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center max-w-md mx-auto">
          <div className="text-[20px] font-semibold tracking-tight mb-2">请选择{role}</div>
          <p className="text-[13px] mb-5" style={{ color: 'var(--muted)' }}>
            可直接点选下方分支立即开启对比，或返回分支树全景挑选。
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 mb-5">
            {candidates.slice(0, 6).map((b) => (
              <button
                key={b.ref}
                type="button"
                onClick={() => (isTargetSlot ? onTargetChange(b.ref) : onBaseChange(b.ref))}
                className="bl-pill-action text-[13px] font-medium"
              >
                {b.label}
              </button>
            ))}
          </div>
          <button type="button" onClick={onBackToTree} className="sheet-link text-[13px]">
            ← 返回分支树挑选
          </button>
        </div>
      );
    }

    if (inst?.status === 'error') {
      return (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center max-w-md mx-auto">
          <div className="caps mb-2" style={{ color: 'var(--redline, var(--accent))' }}>■ 启动失败</div>
          <p className="text-[13px] mb-4 break-all" style={{ color: 'var(--muted)' }}>
            {inst.error || inst.statusMessage}
          </p>
          <div className="flex items-center gap-4 text-[13px]">
            <button type="button" onClick={() => onRetryStart(ref)} className="sheet-btn sheet-btn-primary">
              重试启动 →
            </button>
            <button
              type="button"
              onClick={onOpenLogs}
              className="hover:underline underline-offset-4"
              style={{ color: 'var(--muted)' }}
            >
              查看日志
            </button>
          </div>
        </div>
      );
    }

    const busy =
      inst?.status === 'preparing' || inst?.status === 'installing' || inst?.status === 'starting';

    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
        {busy ? (
          <>
            <div className="bl-spinner mb-3.5" />
            <div className="text-[13.5px] font-medium mb-2" style={{ color: 'var(--ink)' }}>
              {inst?.statusMessage || '正在启动预览…'}
            </div>
            {inst && inst.logs.length > 0 && (
              <div
                className="mt-2 w-full max-w-sm p-2.5 text-left mono text-[11px] max-h-20 overflow-hidden"
                style={{ borderTop: '1px solid var(--hair)', color: 'var(--faint)' }}
              >
                {inst.logs.slice(-3).map((l, i) => (
                  <div key={i} className="truncate">{l}</div>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="text-[13.5px] mb-3.5" style={{ color: 'var(--muted)' }}>
              分支 <span className="mono font-medium" style={{ color: 'var(--ink)' }}>{ref}</span> 尚未启动预览服务
            </div>
            <button type="button" onClick={() => onRetryStart(ref)} className="sheet-btn sheet-btn-primary">
              启动预览 →
            </button>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="bl-stage-enter flex-1 flex flex-col min-w-0 h-full relative z-10">
      {/* 次级控制栏 */}
      <div className="bl-subbar min-h-12 py-2 px-6 shrink-0 flex items-center justify-between gap-4 flex-wrap z-10">
        {/* 返回分支树 + A ⇄ B */}
        <div className="flex items-center gap-2.5 text-[13.5px]">
          <button
            type="button"
            onClick={onBackToTree}
            className="hover:underline underline-offset-4 mr-1.5 font-medium"
            style={{ color: 'var(--ink)' }}
          >
            ← 分支树
          </button>
          <span style={{ color: 'var(--hair-strong)' }}>|</span>
          <span className="caps">A 原版</span>
          <select
            value={baseRef || ''}
            onChange={(e) => onBaseChange(e.target.value)}
            aria-label="选择原版分支"
            className="sheet-select text-[13px] font-medium py-0.5 max-w-[170px]"
          >
            <option value="" disabled>选择原版</option>
            {baseRef && !branches.some((b) => b.ref === baseRef) && (
              <option value={baseRef}>历史提交 {baseRef.slice(0, 7)}</option>
            )}
            {branches.map((b) => (
              <option key={b.ref} value={b.ref}>{b.label}</option>
            ))}
          </select>

          <button
            type="button"
            onClick={onSwap}
            title="互换原版与对比版"
            className="mono px-1 hover:opacity-100 opacity-65"
          >
            ⇄
          </button>

          <span className="caps" style={{ color: 'var(--accent)' }}>B 对比</span>
          <select
            value={targetRef || ''}
            onChange={(e) => onTargetChange(e.target.value)}
            aria-label="选择对比分支"
            className="sheet-select text-[13px] font-medium py-0.5 max-w-[170px]"
          >
            <option value="" disabled>选择分支</option>
            {targetRef && !branches.some((b) => b.ref === targetRef) && (
              <option value={targetRef}>历史提交 {targetRef.slice(0, 7)}</option>
            )}
            {branches.map((b) => (
              <option key={b.ref} value={b.ref}>{b.label}</option>
            ))}
          </select>
        </div>

        {/* 对比模式切换 */}
        <div className="flex items-center gap-4">
          {(
            [
              { id: 'split', label: '并排' },
              { id: 'slider', label: '卷帘' },
              { id: 'blend', label: '差异' },
              { id: 'onion', label: '叠图' },
              { id: 'single', label: '独览' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setViewMode(item.id)}
              className="text-[13.5px] pb-0.5 transition-colors"
              style={{
                color: viewMode === item.id ? 'var(--ink)' : 'var(--muted)',
                fontWeight: viewMode === item.id ? 600 : 480,
                borderBottom: viewMode === item.id ? '2px solid var(--accent)' : '2px solid transparent',
              }}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* 右侧操作 */}
        <div className="flex items-center gap-4 text-[13px] font-medium">
          {viewMode === 'onion' && (
            <label className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--muted)' }}>
              <span>透叠</span>
              <input
                type="range"
                min={0}
                max={100}
                value={opacity}
                onChange={(e) => setOpacity(Number(e.target.value))}
                className="w-16"
                style={{ accentColor: 'var(--accent)' }}
              />
              <span className="mono w-8 text-right">{opacity}%</span>
            </label>
          )}

          <button
            type="button"
            onMouseDown={() => setHoldingOriginal(true)}
            onMouseUp={() => setHoldingOriginal(false)}
            onMouseLeave={() => setHoldingOriginal(false)}
            className="text-[13px] transition-colors"
            style={{ color: holdingOriginal ? 'var(--accent)' : 'var(--muted)' }}
            title="按住鼠标或空格键，瞬间闪看原版"
          >
            {holdingOriginal ? '■ 正在看原版' : '按住看原版 (Space)'}
          </button>

          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            title="刷新预览画面"
            className="mono opacity-65 hover:opacity-100"
          >
            ↻
          </button>

          <button
            type="button"
            onClick={onGoAnnotate}
            disabled={!baseRef || !targetRef}
            className="sheet-link disabled:opacity-35"
            style={{ color: 'var(--accent)', borderColor: 'var(--accent)' }}
          >
            红框批注 →
          </button>
        </div>
      </div>

      {/* 改动直达 + 实时差异聚焦 + 登录态同步条 */}
      {(compareTargets.length > 0 || liveDiffs.length > 0 || hasSavedSession || isOnLoginScreen) && (
        <div
          className="px-6 py-2 shrink-0 flex items-center justify-between gap-3 flex-wrap text-xs z-10"
          style={{
            borderBottom: '1px solid var(--hair)',
            background: 'var(--surface)',
          }}
        >
          {/* 左：自动检测的改动页面直达胶囊 */}
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <span className="caps shrink-0">改动直达</span>
            {compareTargets.slice(0, 5).map((t) => {
              const active = route === t.route;
              return (
                <button
                  key={t.route}
                  type="button"
                  onClick={() => onRouteChange(t.route)}
                  title={`${t.route} · ${t.reason}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full transition-colors text-[12px]"
                  style={{
                    background: active ? 'var(--accent-soft)' : 'transparent',
                    color: active ? 'var(--accent)' : 'var(--ink)',
                    border: `1px solid ${active ? 'var(--accent)' : 'var(--hair-strong)'}`,
                    fontWeight: active ? 600 : 480,
                  }}
                >
                  <span>{t.label}</span>
                  <span className="mono text-[10.5px] opacity-70">{t.route}</span>
                  {t.noLogin && /\/design-review\//i.test(t.route) && (
                    <span
                      className="text-[10px] px-1 rounded"
                      style={{ background: 'var(--accent)', color: '#fff' }}
                    >
                      免登录
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* 右：实时页面差异跳转器 + 同步操作 + 登录态 */}
          <div className="flex items-center gap-3 shrink-0 flex-wrap">
            {baseUrl && targetUrl && (
              <div className="flex items-center gap-1.5">
                {liveDiffs.length > 0 ? (
                  <>
                    <span
                      className="mono font-semibold text-[11.5px] px-2 py-0.5 rounded-full"
                      style={{
                        background: 'var(--redline-soft, var(--accent-soft))',
                        color: 'var(--redline, var(--accent))',
                      }}
                      title={liveDiffs[activeDiffIdx]?.label}
                    >
                      ✦ 发现 {liveDiffs.length} 处页面差异
                    </span>
                    <button
                      type="button"
                      onClick={() => focusDiffSpot(activeDiffIdx - 1)}
                      className="bl-card-action mono"
                      title="跳到上一处差异"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      onClick={() => focusDiffSpot(activeDiffIdx + 1)}
                      className="bl-card-action font-medium"
                      style={{ color: 'var(--redline, var(--accent))' }}
                      title={liveDiffs[activeDiffIdx]?.label || '定位到下一处差异'}
                    >
                      定位差异 ({activeDiffIdx + 1}/{liveDiffs.length}) ↓
                    </button>
                    <button
                      type="button"
                      onClick={() => setSpotlightEnabled((v) => !v)}
                      className="hover:underline underline-offset-4"
                      style={{ color: 'var(--muted)' }}
                    >
                      {spotlightEnabled ? '高亮:开' : '高亮:关'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={triggerDomRescan}
                    className="hover:underline underline-offset-4"
                    style={{ color: 'var(--muted)' }}
                    title="重新扫描当前双端页面找出差异元素"
                  >
                    ↻ 扫描页面差异
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setSyncEnabled((v) => !v)}
              className="hover:underline underline-offset-4"
              style={{ color: syncEnabled ? 'var(--accent)' : 'var(--muted)', fontWeight: syncEnabled ? 600 : 450 }}
              title="开启后，在一侧滚动或切换页面将自动同步到另一侧"
            >
              同步联动：{syncEnabled ? '开' : '关'}
            </button>

            {hasSavedSession ? (
              <span className="inline-flex items-center gap-1.5" style={{ color: '#15803d' }}>
                <span>✓ 已同步登录态</span>
                <button
                  type="button"
                  onClick={onClearSession}
                  className="hover:underline underline-offset-4"
                  style={{ color: 'var(--faint)' }}
                >
                  清除
                </button>
              </span>
            ) : isOnLoginScreen ? (
              <span style={{ color: 'var(--muted)' }}>
                一侧登录后另一侧自动同步免登
              </span>
            ) : null}
          </div>
        </div>
      )}

      {/* 主画布 */}
      <div className="flex-1 min-h-0 relative overflow-hidden p-5 flex flex-col">
        {holdingOriginal && baseUrl ? (
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="w-full mb-2.5 flex items-baseline justify-between text-[13px] shrink-0">
              <span className="mono font-medium" style={{ color: 'var(--accent)' }}>
                ■ 正在闪看原版 · {baseBranchNode?.label || baseRef}
              </span>
              <span className="caps">松开 SPACE 恢复</span>
            </div>
            <div className={viewportHostClass} style={{ background: isAutoViewport ? undefined : 'var(--surface)' }}>
              <div
                style={{ ...frameBoxStyle, border: '2px solid var(--accent)' }}
                className={`bl-frame bg-white ${isAutoViewport ? '' : 'mx-auto'}`}
              >
                <iframe src={baseUrl} title="原版快览" className="w-full h-full border-0 bg-white block" />
              </div>
            </div>
          </div>
        ) : viewMode === 'split' ? (
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 gap-5 min-h-0">
            {/* 左 A */}
            <div className="bl-frame flex flex-col min-h-[360px]">
              <div className="bl-frame-head flex items-center justify-between shrink-0">
                <span className="truncate">
                  <span className="caps mr-2">A</span>
                  <span className="font-medium">{baseBranchNode?.label || baseRef || '未选择'}</span>
                </span>
                {baseUrl && (
                  <a
                    href={baseUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mono text-[11.5px] hover:underline"
                    style={{ color: 'var(--muted)' }}
                  >
                    独立打开 ↗
                  </a>
                )}
              </div>
              <div
                className={viewportHostClass}
                style={{ background: baseUrl ? (isAutoViewport ? '#ffffff' : 'var(--surface)') : 'var(--bg)' }}
              >
                {baseUrl ? (
                  <iframe
                    ref={iframeARef}
                    src={baseUrl}
                    title={`原版-${baseRef}`}
                    style={{
                      ...frameBoxStyle,
                      border: isAutoViewport ? 0 : '1px solid var(--hair-strong)',
                    }}
                    className={`bg-white block ${isAutoViewport ? '' : 'mx-auto shadow-sm'}`}
                  />
                ) : (
                  <div className="w-full h-full flex" style={{ background: 'var(--bg)' }}>
                    {renderPlaceholder('原版分支 A', baseRef, baseInst)}
                  </div>
                )}
              </div>
            </div>

            {/* 右 B */}
            <div className="bl-frame bl-frame-primary flex flex-col min-h-[360px]">
              <div className="bl-frame-head flex items-center justify-between shrink-0">
                <span className="truncate">
                  <span className="caps mr-2" style={{ color: 'var(--accent)' }}>B</span>
                  <span className="font-medium">{targetBranchNode?.label || targetRef || '未选择'}</span>
                </span>
                {targetUrl && (
                  <a
                    href={targetUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mono text-[11.5px] hover:underline"
                    style={{ color: 'var(--muted)' }}
                  >
                    独立打开 ↗
                  </a>
                )}
              </div>
              <div
                className={viewportHostClass}
                style={{ background: targetUrl ? (isAutoViewport ? '#ffffff' : 'var(--surface)') : 'var(--bg)' }}
              >
                {targetUrl ? (
                  <iframe
                    ref={iframeBRef}
                    src={targetUrl}
                    title={`新版-${targetRef}`}
                    style={{
                      ...frameBoxStyle,
                      border: isAutoViewport ? 0 : '1px solid var(--hair-strong)',
                    }}
                    className={`bg-white block ${isAutoViewport ? '' : 'mx-auto shadow-sm'}`}
                  />
                ) : (
                  <div className="w-full h-full flex" style={{ background: 'var(--bg)' }}>
                    {renderPlaceholder('对比分支 B', targetRef, targetInst, true)}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : viewMode === 'single' ? (
          <div className="bl-frame bl-frame-primary flex-1 flex flex-col min-h-0">
            <div className="bl-frame-head flex items-center justify-between shrink-0">
              <span>
                <span className="caps mr-2" style={{ color: 'var(--accent)' }}>B</span>
                <span className="font-medium">{targetBranchNode?.label || targetRef || '未选择'}</span>
              </span>
              {targetUrl && (
                <a
                  href={targetUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mono text-[11.5px] hover:underline"
                  style={{ color: 'var(--muted)' }}
                >
                  独立打开 ↗
                </a>
              )}
            </div>
            <div
              className={viewportHostClass}
              style={{ background: targetUrl ? (isAutoViewport ? '#ffffff' : 'var(--surface)') : 'var(--bg)' }}
            >
              {targetUrl ? (
                <iframe
                  src={targetUrl}
                  title={`独览-${targetRef}`}
                  style={{
                    ...frameBoxStyle,
                    border: isAutoViewport ? 0 : '1px solid var(--hair-strong)',
                  }}
                  className={`bg-white block ${isAutoViewport ? '' : 'mx-auto shadow-sm'}`}
                />
              ) : (
                <div className="w-full h-full flex" style={{ background: 'var(--bg)' }}>
                  {renderPlaceholder('对比分支 B', targetRef, targetInst, true)}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col">
            {baseUrl && targetUrl ? (
              <>
                {/* 位于画框外部的清晰图例 / 卷帘标识栏，绝不遮挡被测应用顶栏 */}
                <div className="mb-2.5 flex items-center justify-between gap-3 text-xs shrink-0 flex-wrap">
                  {viewMode === 'slider' ? (
                    <>
                      <span className="mono font-medium" style={{ color: 'var(--ink)' }}>
                        左 · A 原版：{baseBranchNode?.label || baseRef}
                      </span>
                      <span className="mono" style={{ color: 'var(--faint)' }}>
                        左右拖动中线对比（{Math.round(sliderPos)}%）
                      </span>
                      <span className="mono font-medium" style={{ color: 'var(--accent)' }}>
                        右 · B 对比：{targetBranchNode?.label || targetRef}
                      </span>
                    </>
                  ) : viewMode === 'blend' ? (
                    <>
                      <span className="mono font-medium" style={{ color: 'var(--ink)' }}>
                        像素差异高亮 · {baseBranchNode?.label || baseRef} vs {targetBranchNode?.label || targetRef}
                      </span>
                      <span className="mono" style={{ color: 'var(--muted)' }}>
                        纯黑区域 = 像素完全一致 · 亮色区域 = 发生视觉变化
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="mono font-medium" style={{ color: 'var(--ink)' }}>
                        透明叠图 · A {baseBranchNode?.label || baseRef} + B {targetBranchNode?.label || targetRef}
                      </span>
                      <span className="mono" style={{ color: 'var(--muted)' }}>
                        当前 B 叠层不透明度：{opacity}%
                      </span>
                    </>
                  )}
                </div>

                <div
                  className={isAutoViewport ? 'flex-1 min-h-0 flex' : 'flex-1 min-h-0 overflow-auto p-1'}
                >
                  <div
                    ref={sliderContainerRef}
                    style={frameBoxStyle}
                    className={`bl-frame bl-frame-primary relative overflow-hidden bg-white select-none ${
                      isAutoViewport ? '' : 'mx-auto'
                    }`}
                  >
                    <iframe
                      ref={iframeARef}
                      src={baseUrl}
                      title="叠加原版"
                      className={`absolute inset-0 w-full h-full border-0 bg-white ${draggingSlider ? 'pointer-events-none' : ''}`}
                    />
                    <div
                      className="absolute inset-0"
                      style={{
                        clipPath: viewMode === 'slider' ? `inset(0 0 0 ${sliderPos}%)` : undefined,
                        mixBlendMode: viewMode === 'blend' ? 'difference' : 'normal',
                        opacity: viewMode === 'onion' ? opacity / 100 : 1,
                        pointerEvents: draggingSlider || viewMode !== 'slider' ? 'none' : 'auto',
                      }}
                    >
                      <iframe ref={iframeBRef} src={targetUrl} title="叠加新版" className="w-full h-full border-0 bg-white" />
                    </div>

                    {viewMode === 'slider' && (
                      <div
                        onMouseDown={() => setDraggingSlider(true)}
                        style={{ left: `${sliderPos}%`, background: 'var(--accent)' }}
                        className="absolute top-0 bottom-0 w-[2px] -ml-[1px] cursor-ew-resize z-20"
                      >
                        <div
                          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 left-1/2 w-7 h-11 flex items-center justify-center mono text-xs text-white"
                          style={{ background: 'var(--accent)', borderRadius: '999px' }}
                        >
                          ⇄
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="w-full h-full grid grid-cols-2 gap-6">
                <div className="bl-frame flex">
                  {baseUrl ? (
                    <div className="flex-1 flex items-center justify-center text-sm" style={{ color: 'var(--muted)' }}>
                      原版 A 已就绪
                    </div>
                  ) : (
                    renderPlaceholder('原版分支 A', baseRef, baseInst)
                  )}
                </div>
                <div className="bl-frame bl-frame-primary flex">
                  {targetUrl ? (
                    <div className="flex-1 flex items-center justify-center text-sm" style={{ color: 'var(--muted)' }}>
                      对比版 B 已就绪
                    </div>
                  ) : (
                    renderPlaceholder('对比分支 B', targetRef, targetInst, true)
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 底部视口标尺 */}
        <div
          className="pt-3 mt-4 flex items-center justify-between text-xs shrink-0"
          style={{ borderTop: '1px solid var(--hair)', color: 'var(--faint)' }}
        >
          <span className="mono">
            路由 {route} · {viewport.id === 'auto' ? '自适应宽度' : `${viewport.width}×${viewport.height}`}
          </span>
          <div className="flex items-center gap-3.5">
            <span className="caps">视口</span>
            {VIEWPORT_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onViewportChange(p)}
                className="mono text-xs transition-colors"
                style={{
                  color: viewport.id === p.id ? 'var(--ink)' : 'var(--faint)',
                  fontWeight: viewport.id === p.id ? 600 : 480,
                  textDecoration: viewport.id === p.id ? 'underline' : 'none',
                  textUnderlineOffset: '3px',
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
