import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Columns2,
  SlidersHorizontal,
  Layers,
  Eye,
  Maximize,
  Sparkles,
  ExternalLink,
  RefreshCw,
  AlertTriangle,
  Loader2,
  Play,
  Terminal,
} from 'lucide-react';
import type { BranchNode, PreviewInstance } from '../types';
import type { ViewportPreset } from './TopBar';

export type CompareViewMode = 'split' | 'slider' | 'blend' | 'onion' | 'single';

interface CompareStageProps {
  branches: BranchNode[];
  instances: Record<string, PreviewInstance>;
  baseRef: string | null;
  targetRef: string | null;
  route: string;
  viewport: ViewportPreset;
  onBaseChange: (ref: string) => void;
  onTargetChange: (ref: string) => void;
  onSwap: () => void;
  onRetryStart: (ref: string) => void;
  onGoAnnotate: () => void;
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
  onBaseChange,
  onTargetChange,
  onSwap,
  onRetryStart,
  onGoAnnotate,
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

  // 按住空格键瞬间切回原版预览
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
      if (e.code === 'Space') {
        setHoldingOriginal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  // 卷帘滑块拖动逻辑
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
      : {
          width: `${viewport.width}px`,
          height: `${viewport.height}px`,
          maxWidth: '100%',
        };

  const renderPanePlaceholder = (
    roleLabel: string,
    ref: string | null,
    inst: PreviewInstance | undefined,
  ) => {
    if (!ref) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center text-slate-500 p-6 text-center">
          <Play className="w-8 h-8 mb-2 opacity-40" />
          <p className="text-xs">请在左侧竖向分支树选择{roleLabel}</p>
        </div>
      );
    }
    if (inst?.status === 'error') {
      return (
        <div className="flex-1 flex flex-col items-center justify-center text-center p-6 max-w-md mx-auto">
          <div className="w-10 h-10 rounded-full bg-rose-500/15 border border-rose-500/30 flex items-center justify-center mb-3">
            <AlertTriangle className="w-5 h-5 text-rose-400" />
          </div>
          <div className="text-sm font-medium text-rose-200 mb-1">分支预览启动失败</div>
          <p className="text-xs text-slate-400 mb-3 break-all">{inst.error || inst.statusMessage}</p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onRetryStart(ref)}
              className="h-8 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs text-white font-medium"
            >
              重试启动
            </button>
            <button
              type="button"
              onClick={onOpenLogs}
              className="h-8 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1"
            >
              <Terminal className="w-3.5 h-3.5" />
              查看日志
            </button>
          </div>
        </div>
      );
    }

    const busy =
      inst?.status === 'preparing' || inst?.status === 'installing' || inst?.status === 'starting';

    return (
      <div className="flex-1 flex flex-col items-center justify-center text-center p-6">
        {busy ? (
          <>
            <Loader2 className="w-7 h-7 text-indigo-400 animate-spin mb-3" />
            <div className="text-xs font-medium text-slate-200 mb-1">
              {inst?.statusMessage || '正在启动 Vite 预览服务...'}
            </div>
            {inst && inst.logs.length > 0 && (
              <div className="mt-2 w-full max-w-md rounded-lg bg-slate-950 border border-slate-800 p-2 text-left font-mono text-[10px] text-slate-400 max-h-24 overflow-hidden">
                {inst.logs.slice(-4).map((line, i) => (
                  <div key={i} className="truncate">
                    {line}
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="text-xs text-slate-400 mb-3">
              分支 <span className="font-mono text-slate-200">{ref}</span> 尚未启动预览服务
            </div>
            <button
              type="button"
              onClick={() => onRetryStart(ref)}
              className="h-8 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white flex items-center gap-1.5"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              启动此分支预览
            </button>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="flex-1 flex flex-col min-w-0 h-full bg-slate-900/40">
      {/* 对比控制二级顶栏 */}
      <div className="min-h-11 py-1.5 shrink-0 border-b border-slate-800/80 bg-slate-950/70 px-3 flex items-center justify-between gap-2 flex-wrap z-10">
        {/* 左侧：A vs B 下拉选择器 */}
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
            原版 A
          </span>
          <select
            value={baseRef || ''}
            onChange={(e) => onBaseChange(e.target.value)}
            className="h-7 px-2 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-200 max-w-[160px] focus:outline-none focus:border-emerald-500"
          >
            <option value="" disabled>
              选择原版分支
            </option>
            {branches.map((b) => (
              <option key={b.ref} value={b.ref}>
                {b.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onSwap}
            title="互换原版与对比版"
            className="h-7 w-7 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white flex items-center justify-center transition-colors"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
          </button>

          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
            新版 B
          </span>
          <select
            value={targetRef || ''}
            onChange={(e) => onTargetChange(e.target.value)}
            className="h-7 px-2 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-200 max-w-[160px] focus:outline-none focus:border-indigo-500"
          >
            <option value="" disabled>
              选择对比分支
            </option>
            {branches.map((b) => (
              <option key={b.ref} value={b.ref}>
                {b.label}
              </option>
            ))}
          </select>
        </div>

        {/* 中间：对比模式切换 */}
        <div className="flex items-center bg-slate-900 p-0.5 rounded-lg border border-slate-800">
          {(
            [
              { id: 'split', label: '并排', icon: Columns2 },
              { id: 'slider', label: '卷帘', icon: SlidersHorizontal },
              { id: 'blend', label: '差异高亮', icon: Layers },
              { id: 'onion', label: '透明叠图', icon: Eye },
              { id: 'single', label: '独览', icon: Maximize },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = viewMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setViewMode(item.id)}
                className={`h-6 px-2 rounded text-[11px] flex items-center gap-1 transition-colors ${
                  active
                    ? 'bg-slate-700 text-white font-medium'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-3 h-3" />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* 右侧：叠图滑块 + 刷新 + 一键看原版 + 去 AI 批注 */}
        <div className="flex items-center gap-1.5">
          {viewMode === 'onion' && (
            <div className="flex items-center gap-1.5 px-2 h-7 rounded-md bg-slate-900 border border-slate-800 text-[11px] text-slate-300">
              <span>透明度</span>
              <input
                type="range"
                min={0}
                max={100}
                value={opacity}
                onChange={(e) => setOpacity(Number(e.target.value))}
                className="w-20 accent-indigo-500"
              />
              <span className="font-mono w-7 text-right">{opacity}%</span>
            </div>
          )}

          <button
            type="button"
            onMouseDown={() => setHoldingOriginal(true)}
            onMouseUp={() => setHoldingOriginal(false)}
            onMouseLeave={() => setHoldingOriginal(false)}
            className={`h-7 px-2.5 rounded-md border text-[11px] font-medium transition-colors ${
              holdingOriginal
                ? 'bg-emerald-600 border-emerald-400 text-white'
                : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-emerald-300'
            }`}
            title="按住鼠标或按住键盘空格键，瞬间预览原版画面"
          >
            {holdingOriginal ? '正在看原版...' : '按住看原版 (Space)'}
          </button>

          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            title="同时刷新两侧预览 iframe"
            className="h-7 w-7 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white flex items-center justify-center"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onGoAnnotate}
            disabled={!baseRef || !targetRef}
            className="h-7 px-2.5 rounded-md bg-gradient-to-r from-rose-600 to-fuchsia-600 hover:from-rose-500 hover:to-fuchsia-500 disabled:opacity-40 text-white text-[11px] font-medium flex items-center gap-1 shadow-sm"
          >
            <Sparkles className="w-3 h-3" />
            AI 自动圈注对比
          </button>
        </div>
      </div>

      {/* 主对比画布 */}
      <div className="flex-1 min-h-0 relative overflow-auto p-3 flex items-center justify-center">
        {/* 空格键闪切原版模式 */}
        {holdingOriginal && baseUrl ? (
          <div className="w-full h-full flex flex-col items-center justify-center">
            <div className="mb-2 px-3 py-1 rounded-full bg-emerald-600 text-white text-xs font-medium shadow-lg">
              正在快速闪看原版：{baseBranchNode?.label || baseRef}（松开空格恢复对比）
            </div>
            <div
              className="rounded-xl overflow-hidden border-2 border-emerald-500 bg-white shadow-2xl"
              style={frameBoxStyle}
            >
              <iframe src={baseUrl} title="原版快览" className="w-full h-full border-0 bg-white" />
            </div>
          </div>
        ) : viewMode === 'split' ? (
          /* 并排分屏 */
          <div className="w-full h-full grid grid-cols-1 lg:grid-cols-2 gap-3 min-h-0">
            {/* 左：原版 */}
            <div className="flex flex-col rounded-xl border border-emerald-500/30 bg-slate-950 overflow-hidden shadow-xl min-h-[360px]">
              <div className="h-8 px-3 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between text-xs shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  <span className="font-medium text-emerald-300 truncate">
                    原版：{baseBranchNode?.label || baseRef || '未选择'}
                  </span>
                </div>
                {baseUrl && (
                  <a
                    href={baseUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-slate-400 hover:text-white flex items-center gap-1 text-[11px]"
                  >
                    <ExternalLink className="w-3 h-3" />
                    新窗口
                  </a>
                )}
              </div>
              <div className="flex-1 min-h-0 flex items-center justify-center overflow-auto bg-slate-900/50">
                {baseUrl ? (
                  <iframe
                    src={baseUrl}
                    title={`原版-${baseRef}`}
                    style={frameBoxStyle}
                    className="border-0 bg-white shadow-lg"
                  />
                ) : (
                  renderPanePlaceholder('原版分支 A', baseRef, baseInst)
                )}
              </div>
            </div>

            {/* 右：目标对比版 */}
            <div className="flex flex-col rounded-xl border border-indigo-500/40 bg-slate-950 overflow-hidden shadow-xl min-h-[360px]">
              <div className="h-8 px-3 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between text-xs shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-2 h-2 rounded-full bg-indigo-400" />
                  <span className="font-medium text-indigo-300 truncate">
                    新版：{targetBranchNode?.label || targetRef || '未选择'}
                  </span>
                </div>
                {targetUrl && (
                  <a
                    href={targetUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-slate-400 hover:text-white flex items-center gap-1 text-[11px]"
                  >
                    <ExternalLink className="w-3 h-3" />
                    新窗口
                  </a>
                )}
              </div>
              <div className="flex-1 min-h-0 flex items-center justify-center overflow-auto bg-slate-900/50">
                {targetUrl ? (
                  <iframe
                    src={targetUrl}
                    title={`新版-${targetRef}`}
                    style={frameBoxStyle}
                    className="border-0 bg-white shadow-lg"
                  />
                ) : (
                  renderPanePlaceholder('对比分支 B', targetRef, targetInst)
                )}
              </div>
            </div>
          </div>
        ) : viewMode === 'single' ? (
          /* 单页独览 */
          <div className="w-full h-full flex flex-col rounded-xl border border-indigo-500/40 bg-slate-950 overflow-hidden shadow-2xl">
            <div className="h-8 px-3 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between text-xs shrink-0">
              <span className="font-medium text-indigo-300">
                独览：{targetBranchNode?.label || targetRef || '未选择'}（按住空格随时闪看原版）
              </span>
              {targetUrl && (
                <a
                  href={targetUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-slate-400 hover:text-white flex items-center gap-1 text-[11px]"
                >
                  <ExternalLink className="w-3 h-3" />
                  新窗口打开
                </a>
              )}
            </div>
            <div className="flex-1 min-h-0 flex items-center justify-center overflow-auto bg-slate-900/50">
              {targetUrl ? (
                <iframe
                  src={targetUrl}
                  title={`独览-${targetRef}`}
                  style={frameBoxStyle}
                  className="border-0 bg-white"
                />
              ) : (
                renderPanePlaceholder('对比分支 B', targetRef, targetInst)
              )}
            </div>
          </div>
        ) : (
          /* 卷帘滑块 / 差异高亮 / 透明叠图（叠加对比容器） */
          <div className="w-full h-full flex items-center justify-center">
            {baseUrl && targetUrl ? (
              <div
                ref={sliderContainerRef}
                style={frameBoxStyle}
                className="relative rounded-xl overflow-hidden border border-slate-700 bg-white shadow-2xl select-none"
              >
                {/* 底层：原版 A */}
                <iframe
                  src={baseUrl}
                  title="叠加原版"
                  className={`absolute inset-0 w-full h-full border-0 bg-white ${
                    draggingSlider ? 'pointer-events-none' : ''
                  }`}
                />

                {/* 上层：新版 B */}
                <div
                  className="absolute inset-0"
                  style={{
                    clipPath:
                      viewMode === 'slider'
                        ? `inset(0 0 0 ${sliderPos}%)`
                        : undefined,
                    mixBlendMode: viewMode === 'blend' ? 'difference' : 'normal',
                    opacity: viewMode === 'onion' ? opacity / 100 : 1,
                    pointerEvents:
                      draggingSlider || viewMode === 'blend' || viewMode === 'onion'
                        ? 'none'
                        : 'auto',
                  }}
                >
                  <iframe
                    src={targetUrl}
                    title="叠加新版"
                    className="w-full h-full border-0 bg-white"
                  />
                </div>

                {/* 卷帘拖拽分割线 */}
                {viewMode === 'slider' && (
                  <>
                    <div
                      onMouseDown={() => setDraggingSlider(true)}
                      style={{ left: `${sliderPos}%` }}
                      className="absolute top-0 bottom-0 w-1 -ml-0.5 bg-indigo-500 cursor-ew-resize z-20 shadow-[0_0_12px_rgba(99,102,241,0.9)]"
                    >
                      <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 left-1/2 w-8 h-8 rounded-full bg-indigo-600 border-2 border-white text-white flex items-center justify-center shadow-lg">
                        <ArrowLeftRight className="w-4 h-4" />
                      </div>
                    </div>
                    <div className="absolute top-3 left-3 z-10 px-2 py-0.5 rounded bg-emerald-600/90 text-white text-[11px] font-medium shadow pointer-events-none">
                      ← 原版：{baseBranchNode?.label || baseRef}
                    </div>
                    <div className="absolute top-3 right-3 z-10 px-2 py-0.5 rounded bg-indigo-600/90 text-white text-[11px] font-medium shadow pointer-events-none">
                      新版：{targetBranchNode?.label || targetRef} →
                    </div>
                  </>
                )}

                {viewMode === 'blend' && (
                  <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 px-3 py-1 rounded-full bg-slate-950/85 border border-slate-700 text-[11px] text-slate-200 pointer-events-none">
                    像素差异高亮模式：纯黑区域 = 完全一致，发光彩色区域 = 视觉发生变化
                  </div>
                )}
              </div>
            ) : (
              <div className="w-full h-full grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-800 bg-slate-950 flex">
                  {baseUrl ? (
                    <div className="flex-1 flex items-center justify-center text-xs text-emerald-400">
                      原版已就绪，等待对比版启动...
                    </div>
                  ) : (
                    renderPanePlaceholder('原版分支 A', baseRef, baseInst)
                  )}
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950 flex">
                  {targetUrl ? (
                    <div className="flex-1 flex items-center justify-center text-xs text-indigo-400">
                      对比版已就绪，等待原版启动...
                    </div>
                  ) : (
                    renderPanePlaceholder('对比分支 B', targetRef, targetInst)
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
