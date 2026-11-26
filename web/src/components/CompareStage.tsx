import React, { useEffect, useRef, useState } from 'react';
import type { BranchNode, PreviewInstance } from '../types';
import { VIEWPORT_PRESETS, type ViewportPreset } from './TopBar';

export type CompareViewMode = 'split' | 'slider' | 'blend' | 'onion' | 'single';

interface CompareStageProps {
  branches: BranchNode[];
  instances: Record<string, PreviewInstance>;
  baseRef: string | null;
  targetRef: string | null;
  route: string;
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

function buildFrameUrl(previewUrl: string | null, route: string, reloadNonce: number): string | null {
  if (!previewUrl) return null;
  const cleanRoute = route.startsWith('/') ? route : `/${route}`;
  const sep = cleanRoute.includes('?') ? '&' : '?';
  return reloadNonce > 0 ? `${previewUrl}${cleanRoute}${sep}_bl=${reloadNonce}` : `${previewUrl}${cleanRoute}`;
}

export const CompareStage: React.FC<CompareStageProps> = ({
  branches,
  instances,
  baseRef,
  targetRef,
  route,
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
  const sliderContainerRef = useRef<HTMLDivElement>(null);

  const baseInst = baseRef ? instances[baseRef] : undefined;
  const targetInst = targetRef ? instances[targetRef] : undefined;

  const baseBranchNode = branches.find((b) => b.ref === baseRef);
  const targetBranchNode = branches.find((b) => b.ref === targetRef);

  const baseUrl = buildFrameUrl(baseInst?.status === 'ready' ? baseInst.previewUrl : null, route, reloadNonce);
  const targetUrl = buildFrameUrl(targetInst?.status === 'ready' ? targetInst.previewUrl : null, route, reloadNonce);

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

  const frameBoxStyle: React.CSSProperties =
    viewport.id === 'auto'
      ? { width: '100%', height: '100%' }
      : { width: `${viewport.width}px`, height: `${viewport.height}px`, maxWidth: '100%' };

  const renderPlaceholder = (role: string, ref: string | null, inst: PreviewInstance | undefined) => {
    if (!ref) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <div className="text-[22px] font-light tracking-tight mb-2">选择{role}</div>
          <p className="text-xs" style={{ color: 'var(--muted)' }}>
            在左侧分支树点击任意分支，自动拉起实时对比。
          </p>
        </div>
      );
    }

    if (inst?.status === 'error') {
      return (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center max-w-md mx-auto">
          <div className="caps mb-2" style={{ color: 'var(--accent)' }}>■ 启动失败</div>
          <p className="text-xs mb-4 break-all" style={{ color: 'var(--muted)' }}>
            {inst.error || inst.statusMessage}
          </p>
          <div className="flex items-center gap-4 text-xs">
            <button type="button" onClick={() => onRetryStart(ref)} className="sheet-link">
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
            <div className="mono text-xs mb-2" style={{ color: 'var(--accent)' }}>
              {inst?.statusMessage || '正在启动预览…'}
            </div>
            {inst && inst.logs.length > 0 && (
              <div
                className="mt-2 w-full max-w-sm p-2.5 text-left mono text-[10.5px] max-h-20 overflow-hidden"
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
            <div className="text-xs mb-3" style={{ color: 'var(--muted)' }}>
              <span className="mono">{ref}</span> 尚未启动
            </div>
            <button type="button" onClick={() => onRetryStart(ref)} className="sheet-btn">
              启动预览 →
            </button>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="flex-1 flex flex-col min-w-0 h-full">
      {/* 极简图纸控制标尺条（单行，无冗余盒子） */}
      <div
        className="min-h-11 py-2 px-5 shrink-0 flex items-center justify-between gap-4 flex-wrap z-10"
        style={{ borderBottom: '1px solid var(--hair)', background: 'var(--bg)' }}
      >
        {/* 返回分支树 + A ⇄ B */}
        <div className="flex items-baseline gap-2.5 text-xs">
          <button
            type="button"
            onClick={onBackToTree}
            className="hover:underline underline-offset-4 mr-2 font-medium"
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
            className="sheet-select text-xs font-medium py-0.5 max-w-[160px]"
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
            className="mono px-1 hover:opacity-100 opacity-60"
          >
            ⇄
          </button>

          <span className="caps" style={{ color: 'var(--accent)' }}>B 对比</span>
          <select
            value={targetRef || ''}
            onChange={(e) => onTargetChange(e.target.value)}
            aria-label="选择对比分支"
            className="sheet-select text-xs font-medium py-0.5 max-w-[150px]"
          >
            <option value="" disabled>选择分支</option>
            {branches.map((b) => (
              <option key={b.ref} value={b.ref}>{b.label}</option>
            ))}
          </select>
        </div>

        {/* 对比模式纯文字 Tab */}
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
              className="text-xs pb-0.5 transition-colors"
              style={{
                color: viewMode === item.id ? 'var(--ink)' : 'var(--muted)',
                fontWeight: viewMode === item.id ? 600 : 400,
                borderBottom: viewMode === item.id ? '1.5px solid var(--ink)' : '1.5px solid transparent',
              }}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* 右侧极简操作 */}
        <div className="flex items-center gap-4 text-xs">
          {viewMode === 'onion' && (
            <label className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--muted)' }}>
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
              <span className="mono w-7 text-right">{opacity}%</span>
            </label>
          )}

          <button
            type="button"
            onMouseDown={() => setHoldingOriginal(true)}
            onMouseUp={() => setHoldingOriginal(false)}
            onMouseLeave={() => setHoldingOriginal(false)}
            className="text-xs transition-colors"
            style={{ color: holdingOriginal ? 'var(--accent)' : 'var(--muted)' }}
            title="按住鼠标或空格键，瞬间闪看原版"
          >
            {holdingOriginal ? '■ 正在看原版' : '按住看原版 (Space)'}
          </button>

          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            title="刷新预览画面"
            className="mono opacity-60 hover:opacity-100"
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

      {/* 主画布：留白充沛，1px 墨黑细框承托真实页面 */}
      <div className="flex-1 min-h-0 relative overflow-auto p-5 flex flex-col">
        {holdingOriginal && baseUrl ? (
          <div className="flex-1 flex flex-col items-center justify-center">
            <div className="w-full mb-2 flex items-baseline justify-between text-xs">
              <span className="mono font-medium" style={{ color: 'var(--accent)' }}>
                ■ 正在闪看原版 · {baseBranchNode?.label || baseRef}
              </span>
              <span className="caps">松开 SPACE 恢复</span>
            </div>
            <div className="flex-1 w-full flex items-center justify-center min-h-0">
              <div style={{ ...frameBoxStyle, border: '1.5px solid var(--accent)' }} className="bg-white">
                <iframe src={baseUrl} title="原版快览" className="w-full h-full border-0 bg-white" />
              </div>
            </div>
          </div>
        ) : viewMode === 'split' ? (
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 gap-5 min-h-0">
            {/* 左 A */}
            <div className="flex flex-col min-h-[360px]" style={{ border: '1px solid var(--hair-strong)' }}>
              <div
                className="h-8 px-3 flex items-center justify-between text-[11.5px] shrink-0"
                style={{ borderBottom: '1px solid var(--hair)', background: 'var(--surface)' }}
              >
                <span className="truncate">
                  <span className="caps mr-2">A</span>
                  <span className="font-medium">{baseBranchNode?.label || baseRef || '未选择'}</span>
                </span>
                {baseUrl && (
                  <a
                    href={baseUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mono text-[10.5px] hover:underline"
                    style={{ color: 'var(--muted)' }}
                  >
                    独立打开 ↗
                  </a>
                )}
              </div>
              <div className="flex-1 min-h-0 flex items-center justify-center overflow-auto bg-white">
                {baseUrl ? (
                  <iframe src={baseUrl} title={`原版-${baseRef}`} style={frameBoxStyle} className="border-0 bg-white" />
                ) : (
                  <div className="w-full h-full flex" style={{ background: 'var(--bg)' }}>
                    {renderPlaceholder('原版分支 A', baseRef, baseInst)}
                  </div>
                )}
              </div>
            </div>

            {/* 右 B */}
            <div className="flex flex-col min-h-[360px]" style={{ border: '1px solid var(--rule)' }}>
              <div
                className="h-8 px-3 flex items-center justify-between text-[11.5px] shrink-0"
                style={{ borderBottom: '1px solid var(--hair)', background: 'var(--surface)' }}
              >
                <span className="truncate">
                  <span className="caps mr-2" style={{ color: 'var(--accent)' }}>B</span>
                  <span className="font-medium">{targetBranchNode?.label || targetRef || '未选择'}</span>
                </span>
                {targetUrl && (
                  <a
                    href={targetUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mono text-[10.5px] hover:underline"
                    style={{ color: 'var(--muted)' }}
                  >
                    独立打开 ↗
                  </a>
                )}
              </div>
              <div className="flex-1 min-h-0 flex items-center justify-center overflow-auto bg-white">
                {targetUrl ? (
                  <iframe src={targetUrl} title={`新版-${targetRef}`} style={frameBoxStyle} className="border-0 bg-white" />
                ) : (
                  <div className="w-full h-full flex" style={{ background: 'var(--bg)' }}>
                    {renderPlaceholder('对比分支 B', targetRef, targetInst)}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : viewMode === 'single' ? (
          <div className="flex-1 flex flex-col min-h-0" style={{ border: '1px solid var(--rule)' }}>
            <div
              className="h-8 px-3 flex items-center justify-between text-[11.5px] shrink-0"
              style={{ borderBottom: '1px solid var(--hair)', background: 'var(--surface)' }}
            >
              <span>
                <span className="caps mr-2" style={{ color: 'var(--accent)' }}>B</span>
                <span className="font-medium">{targetBranchNode?.label || targetRef || '未选择'}</span>
              </span>
              {targetUrl && (
                <a
                  href={targetUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mono text-[10.5px] hover:underline"
                  style={{ color: 'var(--muted)' }}
                >
                  独立打开 ↗
                </a>
              )}
            </div>
            <div className="flex-1 min-h-0 flex items-center justify-center overflow-auto bg-white">
              {targetUrl ? (
                <iframe src={targetUrl} title={`独览-${targetRef}`} style={frameBoxStyle} className="border-0 bg-white" />
              ) : (
                <div className="w-full h-full flex" style={{ background: 'var(--bg)' }}>
                  {renderPlaceholder('对比分支 B', targetRef, targetInst)}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center min-h-0">
            {baseUrl && targetUrl ? (
              <div
                ref={sliderContainerRef}
                style={{ ...frameBoxStyle, border: '1px solid var(--rule)' }}
                className="relative overflow-hidden bg-white select-none"
              >
                <iframe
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
                  <iframe src={targetUrl} title="叠加新版" className="w-full h-full border-0 bg-white" />
                </div>

                {viewMode === 'slider' && (
                  <>
                    <div
                      onMouseDown={() => setDraggingSlider(true)}
                      style={{ left: `${sliderPos}%`, background: 'var(--accent)' }}
                      className="absolute top-0 bottom-0 w-[2px] -ml-[1px] cursor-ew-resize z-20"
                    >
                      <div
                        className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 left-1/2 w-6 h-10 flex items-center justify-center mono text-[11px] text-white"
                        style={{ background: 'var(--accent)' }}
                      >
                        ⇄
                      </div>
                    </div>
                    <div
                      className="absolute top-2 left-2 z-10 px-2 py-0.5 mono text-[10.5px] pointer-events-none"
                      style={{ background: 'var(--bg)', border: '1px solid var(--rule)', color: 'var(--ink)' }}
                    >
                      A · {baseBranchNode?.label || baseRef}
                    </div>
                    <div
                      className="absolute top-2 right-2 z-10 px-2 py-0.5 mono text-[10.5px] pointer-events-none text-white"
                      style={{ background: 'var(--accent)' }}
                    >
                      B · {targetBranchNode?.label || targetRef}
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="w-full h-full grid grid-cols-2 gap-5">
                <div className="flex" style={{ border: '1px solid var(--hair-strong)' }}>
                  {baseUrl ? (
                    <div className="flex-1 flex items-center justify-center text-xs" style={{ color: 'var(--muted)' }}>
                      原版 A 已就绪
                    </div>
                  ) : (
                    renderPlaceholder('原版分支 A', baseRef, baseInst)
                  )}
                </div>
                <div className="flex" style={{ border: '1px solid var(--rule)' }}>
                  {targetUrl ? (
                    <div className="flex-1 flex items-center justify-center text-xs" style={{ color: 'var(--muted)' }}>
                      对比版 B 已就绪
                    </div>
                  ) : (
                    renderPlaceholder('对比分支 B', targetRef, targetInst)
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 底部极简视口标尺 */}
        <div
          className="pt-2.5 mt-3 flex items-center justify-between text-[11px] shrink-0"
          style={{ borderTop: '1px solid var(--hair)', color: 'var(--faint)' }}
        >
          <span className="mono">
            路由 {route} · {viewport.id === 'auto' ? '自适应宽度' : `${viewport.width}×${viewport.height}`}
          </span>
          <div className="flex items-center gap-3">
            <span className="caps">视口</span>
            {VIEWPORT_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onViewportChange(p)}
                className="mono text-[11px] transition-colors"
                style={{
                  color: viewport.id === p.id ? 'var(--ink)' : 'var(--faint)',
                  fontWeight: viewport.id === p.id ? 600 : 400,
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
