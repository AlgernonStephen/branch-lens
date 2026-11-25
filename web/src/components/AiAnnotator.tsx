import React, { useEffect, useRef, useState } from 'react';
import {
  Sparkles,
  RefreshCw,
  Eye,
  SlidersHorizontal,
  Flame,
  FileCode2,
  ArrowLeftRight,
  Settings,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Layers,
} from 'lucide-react';
import type { AnnotatedRegion, AnnotationCategory, AnnotationResult, BranchNode } from '../types';

type CanvasSubMode = 'annotated' | 'original' | 'slider' | 'heatmap';

const CATEGORY_STYLES: Record<
  AnnotationCategory,
  { border: string; bg: string; badge: string; text: string }
> = {
  新增: {
    border: 'border-emerald-400',
    bg: 'bg-emerald-500/15',
    badge: 'bg-emerald-500 text-slate-950',
    text: 'text-emerald-300',
  },
  样式调整: {
    border: 'border-indigo-400',
    bg: 'bg-indigo-500/15',
    badge: 'bg-indigo-500 text-white',
    text: 'text-indigo-300',
  },
  文案变更: {
    border: 'border-amber-400',
    bg: 'bg-amber-500/15',
    badge: 'bg-amber-500 text-slate-950',
    text: 'text-amber-300',
  },
  布局移动: {
    border: 'border-cyan-400',
    bg: 'bg-cyan-500/15',
    badge: 'bg-cyan-500 text-slate-950',
    text: 'text-cyan-300',
  },
  删除: {
    border: 'border-rose-500',
    bg: 'bg-rose-500/15',
    badge: 'bg-rose-500 text-white',
    text: 'text-rose-300',
  },
  综合改动: {
    border: 'border-fuchsia-400',
    bg: 'bg-fuchsia-500/15',
    badge: 'bg-fuchsia-500 text-white',
    text: 'text-fuchsia-300',
  },
};

interface AiAnnotatorProps {
  branches: BranchNode[];
  baseRef: string | null;
  targetRef: string | null;
  route: string;
  result: AnnotationResult | null;
  loading: boolean;
  progressText: string;
  error: string | null;
  onBaseChange: (ref: string) => void;
  onTargetChange: (ref: string) => void;
  onRunAnnotate: (forceRefresh?: boolean) => void;
  onOpenSettings: () => void;
  onOpenFileDiff: (baseRef: string, targetRef: string, filePath?: string) => void;
  onBackToLiveCompare: () => void;
}

export const AiAnnotator: React.FC<AiAnnotatorProps> = ({
  branches,
  baseRef,
  targetRef,
  route,
  result,
  loading,
  progressText,
  error,
  onBaseChange,
  onTargetChange,
  onRunAnnotate,
  onOpenSettings,
  onOpenFileDiff,
  onBackToLiveCompare,
}) => {
  const [subMode, setSubMode] = useState<CanvasSubMode>('annotated');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [holdingOriginal, setHoldingOriginal] = useState(false);
  const [showBoxes, setShowBoxes] = useState(true);
  const [sliderPos, setSliderPos] = useState(50);
  const [draggingSlider, setDraggingSlider] = useState(false);
  const [rightTab, setRightTab] = useState<'regions' | 'files'>('regions');
  const stageRef = useRef<HTMLDivElement>(null);

  // 新结果到达时默认选中第 1 个改动区域
  useEffect(() => {
    if (result && result.regions.length > 0) {
      setSelectedId(result.regions[0].id);
    } else {
      setSelectedId(null);
    }
  }, [result?.cacheKey]);

  // 按住空格键瞬间闪看原版图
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

  // 卷帘滑块拖动
  useEffect(() => {
    if (!draggingSlider) return;
    const onMove = (e: MouseEvent) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const pct = Math.max(1, Math.min(99, ((e.clientX - rect.left) / rect.width) * 100));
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

  const effectiveMode: CanvasSubMode = holdingOriginal ? 'original' : subMode;

  const renderOverlayBoxes = (regions: AnnotatedRegion[]) => {
    if (!showBoxes || effectiveMode === 'heatmap') return null;
    return regions.map((region) => {
      const style = CATEGORY_STYLES[region.category] ?? CATEGORY_STYLES['综合改动'];
      const isSelected = selectedId === region.id;
      const isHovered = hoveredId === region.id;
      return (
        <button
          key={region.id}
          type="button"
          onClick={() => {
            setSelectedId(region.id);
            setRightTab('regions');
          }}
          onMouseEnter={() => setHoveredId(region.id)}
          onMouseLeave={() => setHoveredId(null)}
          style={{
            left: `${region.normBox.x * 100}%`,
            top: `${region.normBox.y * 100}%`,
            width: `${region.normBox.width * 100}%`,
            height: `${region.normBox.height * 100}%`,
          }}
          className={`absolute border-2 rounded-md transition-all cursor-pointer group text-left ${style.border} ${
            isSelected
              ? `${style.bg} annotation-box-active z-20`
              : isHovered
                ? `${style.bg} z-20`
                : 'bg-transparent hover:bg-rose-500/10 z-10'
          }`}
        >
          {/* 左上角编号徽章（贴顶边时内嵌防裁切） */}
          <span
            className={`absolute h-5 min-w-[20px] px-1 rounded-full text-[10px] font-bold flex items-center justify-center shadow-md ${style.badge} ${
              region.normBox.y < 0.04 ? 'top-0.5 left-0.5' : '-top-3 -left-1.5'
            }`}
          >
            #{region.id}
          </span>

          {/* 悬停或选中时显示中文标题浮标（靠近右侧/底部自动反向对齐防裁切） */}
          {(isSelected || isHovered) && (
            <div
              className={`absolute whitespace-nowrap max-w-[240px] truncate px-2 py-0.5 rounded bg-slate-950/95 border border-slate-700 text-[11px] text-slate-100 shadow-xl pointer-events-none ${
                region.normBox.x + region.normBox.width > 0.65 ? 'right-0' : 'left-0'
              } ${region.normBox.y + region.normBox.height > 0.85 ? '-top-7' : '-bottom-7'}`}
            >
              <span className={`font-semibold mr-1 ${style.text}`}>[{region.category}]</span>
              {region.title}
            </div>
          )}
        </button>
      );
    });
  };

  return (
    <div className="flex-1 flex flex-col min-w-0 h-full bg-slate-900/40">
      {/* 顶部批注操作栏 */}
      <div className="min-h-11 py-1.5 shrink-0 border-b border-slate-800/80 bg-slate-950/75 px-3 flex items-center justify-between gap-2 flex-wrap z-10">
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
            原版
          </span>
          <select
            value={baseRef || ''}
            onChange={(e) => onBaseChange(e.target.value)}
            className="h-7 px-2 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-200 max-w-[140px]"
          >
            <option value="" disabled>
              选择原版
            </option>
            {branches.map((b) => (
              <option key={b.ref} value={b.ref}>
                {b.label}
              </option>
            ))}
          </select>

          <span className="text-slate-500 text-xs">→</span>

          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
            目标版
          </span>
          <select
            value={targetRef || ''}
            onChange={(e) => onTargetChange(e.target.value)}
            className="h-7 px-2 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-200 max-w-[140px]"
          >
            <option value="" disabled>
              选择目标版
            </option>
            {branches.map((b) => (
              <option key={b.ref} value={b.ref}>
                {b.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => onRunAnnotate(false)}
            disabled={loading || !baseRef || !targetRef}
            className="h-7 px-3 rounded-md bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-xs font-medium text-white flex items-center gap-1 shadow-sm"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {result ? '分析对比' : '开始 AI 圈注'}
          </button>

          {result && (
            <button
              type="button"
              onClick={() => onRunAnnotate(true)}
              disabled={loading}
              title="忽略缓存，重新截图并让 AI 重新分析"
              className="h-7 w-7 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white flex items-center justify-center"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>

        {/* 画布模式切换 */}
        {result && (
          <div className="flex items-center gap-1.5">
            <div className="flex items-center bg-slate-900 p-0.5 rounded-lg border border-slate-800">
              {(
                [
                  { id: 'annotated', label: '圈注新版', icon: Sparkles },
                  { id: 'original', label: '一键看原版', icon: Eye },
                  { id: 'slider', label: '卷帘对比', icon: SlidersHorizontal },
                  { id: 'heatmap', label: '像素差异图', icon: Flame },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = effectiveMode === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSubMode(item.id)}
                    className={`h-6 px-2 rounded text-[11px] flex items-center gap-1 transition-colors ${
                      active
                        ? item.id === 'original'
                          ? 'bg-emerald-600 text-white font-medium'
                          : 'bg-slate-700 text-white font-medium'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Icon className="w-3 h-3" />
                    {item.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setShowBoxes((v) => !v)}
              className={`h-7 px-2 rounded-md border text-[11px] transition-colors ${
                showBoxes
                  ? 'bg-rose-500/15 border-rose-500/40 text-rose-200'
                  : 'bg-slate-900 border-slate-800 text-slate-400'
              }`}
            >
              {showBoxes ? '隐藏红框' : '显示红框'}
            </button>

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
              title="按住鼠标或按住空格键瞬间闪回原版"
            >
              {holdingOriginal ? '正在看原版' : '按住闪看原版 (Space)'}
            </button>
          </div>
        )}
      </div>

      {/* 主体：左侧交互圈注画布 + 右侧中文 AI 批注抽屉 */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* 画布区域 */}
        <div className="flex-1 min-w-0 overflow-auto p-4 flex flex-col items-center justify-center relative">
          {loading ? (
            <div className="flex flex-col items-center justify-center text-center max-w-md p-8 rounded-2xl bg-slate-950/90 border border-slate-800 shadow-2xl">
              <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center mb-4">
                <Loader2 className="w-6 h-6 text-rose-400 animate-spin" />
              </div>
              <div className="text-sm font-semibold text-slate-100 mb-1.5">
                正在执行视觉抓取与 AI 圈注分析
              </div>
              <div className="text-xs text-indigo-300 mb-2">
                {progressText || '正在准备双分支页面截图与像素差定位...'}
              </div>
              <p className="text-[11px] text-slate-500">
                步骤：拉起两版 Vite → Chrome 无头截图 → 像素差精确框选 → AI 语义解读
              </p>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center text-center max-w-md p-6 rounded-2xl bg-slate-950 border border-rose-500/30">
              <AlertCircle className="w-8 h-8 text-rose-400 mb-2" />
              <div className="text-sm font-medium text-rose-200 mb-1">AI 视觉批注执行失败</div>
              <p className="text-xs text-slate-400 mb-4 break-all">{error}</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => onRunAnnotate(true)}
                  className="h-8 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-medium text-white"
                >
                  重试分析
                </button>
                <button
                  type="button"
                  onClick={onBackToLiveCompare}
                  className="h-8 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                >
                  返回实时对比
                </button>
              </div>
            </div>
          ) : !result ? (
            <div className="flex flex-col items-center justify-center text-center max-w-md p-8 rounded-2xl bg-slate-950/70 border border-slate-800/90">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-rose-500/20 to-indigo-500/20 border border-rose-500/30 flex items-center justify-center mb-3">
                <Sparkles className="w-6 h-6 text-rose-400" />
              </div>
              <h3 className="text-sm font-semibold text-slate-100 mb-1.5">
                AI 自动视觉圈注 & 一键对比原版
              </h3>
              <p className="text-xs text-slate-400 leading-relaxed mb-4">
                自动抓取 <span className="text-emerald-300 font-mono">{baseRef || '原版'}</span> 与{' '}
                <span className="text-rose-300 font-mono">{targetRef || '目标分支'}</span> 在路由{' '}
                <span className="text-slate-200 font-mono">{route}</span> 下的画面，通过像素差精确定位每处视觉变动并用中文自动批注。
              </p>
              <button
                type="button"
                onClick={() => onRunAnnotate(false)}
                disabled={!baseRef || !targetRef}
                className="h-9 px-5 rounded-xl bg-gradient-to-r from-rose-600 to-indigo-600 hover:from-rose-500 hover:to-indigo-500 disabled:opacity-40 text-xs font-semibold text-white flex items-center gap-1.5 shadow-lg shadow-rose-950/40"
              >
                <Sparkles className="w-4 h-4" />
                立即生成视觉批注
              </button>
            </div>
          ) : (
            /* 渲染高清截图 + 交互式红框 */
            <div className="w-full max-w-[1160px] flex flex-col items-center">
              {/* 状态标尺条 */}
              <div className="w-full flex items-center justify-between mb-2 text-[11px] text-slate-400">
                <div className="flex items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded-full font-medium ${
                      effectiveMode === 'original'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-800 text-slate-200'
                    }`}
                  >
                    {effectiveMode === 'original'
                      ? `当前画面：原版 (${result.baseRef})`
                      : effectiveMode === 'heatmap'
                        ? '当前画面：像素差异热力图'
                        : effectiveMode === 'slider'
                          ? `卷帘对比：左原版 (${result.baseRef}) / 右新版 (${result.targetRef})`
                          : `当前画面：新版 (${result.targetRef}) · 共圈注 ${result.regions.length} 处变动`}
                  </span>
                  <span className="font-mono text-slate-500">
                    {result.imageSize.width}×{result.imageSize.height}
                  </span>
                  <span>
                    变化像素占比：
                    <strong className="text-rose-300">
                      {(result.totalDiffRatio * 100).toFixed(2)}%
                    </strong>
                  </span>
                </div>
                <span className="text-[11px] text-slate-500">
                  提示：点击红框定位批注 · 按住 <kbd className="px-1 py-0.5 rounded bg-slate-800 text-slate-300">Space</kbd> 随时闪回原版
                </span>
              </div>

              {/* 图片画布容器 */}
              <div
                ref={stageRef}
                className={`relative w-full rounded-xl overflow-hidden border-2 bg-slate-950 shadow-2xl select-none ${
                  effectiveMode === 'original' ? 'border-emerald-500' : 'border-slate-700'
                }`}
                style={{
                  aspectRatio: `${result.imageSize.width} / ${result.imageSize.height}`,
                }}
              >
                {effectiveMode === 'slider' ? (
                  <>
                    {/* 底层原版 */}
                    <img
                      src={result.baseImageUrl}
                      alt="原版截图"
                      draggable={false}
                      className="absolute inset-0 w-full h-full object-contain"
                    />
                    {/* 裁切新版 */}
                    <div
                      className="absolute inset-0"
                      style={{ clipPath: `inset(0 0 0 ${sliderPos}%)` }}
                    >
                      <img
                        src={result.targetImageUrl}
                        alt="新版截图"
                        draggable={false}
                        className="w-full h-full object-contain"
                      />
                    </div>
                    {renderOverlayBoxes(result.regions)}
                    <div
                      onMouseDown={() => setDraggingSlider(true)}
                      style={{ left: `${sliderPos}%` }}
                      className="absolute top-0 bottom-0 w-1 -ml-0.5 bg-indigo-500 cursor-ew-resize z-30 shadow-[0_0_12px_rgba(99,102,241,0.9)]"
                    >
                      <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 left-1/2 w-8 h-8 rounded-full bg-indigo-600 border-2 border-white text-white flex items-center justify-center shadow-lg">
                        <ArrowLeftRight className="w-4 h-4" />
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <img
                      src={
                        effectiveMode === 'original'
                          ? result.baseImageUrl
                          : effectiveMode === 'heatmap'
                            ? result.diffImageUrl
                            : result.targetImageUrl
                      }
                      alt="对比截图"
                      draggable={false}
                      className="w-full h-full object-contain block"
                    />
                    {renderOverlayBoxes(result.regions)}
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 右侧：中文 AI 批注与文件抽屉 */}
        <div className="w-[300px] xl:w-[340px] shrink-0 border-l border-slate-800/90 bg-slate-950 flex flex-col h-full">
          {/* AI 总览头部 */}
          <div className="p-3 border-b border-slate-800/80 space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <Sparkles className="w-3.5 h-3.5 text-rose-400" />
                视觉改动批注面板
              </div>
              {result && (
                <span
                  className={`text-[10px] px-1.5 py-0.5 rounded font-medium flex items-center gap-1 ${
                    result.aiPowered
                      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                  }`}
                >
                  {result.aiPowered ? (
                    <>
                      <CheckCircle2 className="w-2.5 h-2.5" />
                      AI 深度批注 ({result.aiProvider})
                    </>
                  ) : (
                    '本地精准框选模式'
                  )}
                </span>
              )}
            </div>

            {result && (
              <>
                <div className="rounded-lg bg-slate-900/90 border border-slate-800 p-2.5 text-xs text-slate-200 leading-relaxed">
                  {result.summary}
                  {result.highlights.length > 0 && (
                    <ul className="mt-2 space-y-1 text-[11px] text-slate-400">
                      {result.highlights.map((h, idx) => (
                        <li key={idx} className="flex items-start gap-1.5">
                          <span className="text-rose-400 mt-0.5">•</span>
                          <span>{h}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {!result.aiPowered && (
                  <div className="rounded-lg bg-indigo-500/10 border border-indigo-500/25 p-2 flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-indigo-200/90">
                      {result.aiFallbackReason || '未配置 AI 模型 Key，当前基于像素差 + DOM 自动生成中文批注'}
                    </span>
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="shrink-0 px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-medium flex items-center gap-1"
                    >
                      <Settings className="w-3 h-3" />
                      配 AI
                    </button>
                  </div>
                )}
              </>
            )}

            {/* Tab 切换：圈注列表 vs 改动文件 */}
            <div className="flex gap-1 bg-slate-900 p-0.5 rounded-lg border border-slate-800">
              <button
                type="button"
                onClick={() => setRightTab('regions')}
                className={`flex-1 h-6 rounded text-[11px] font-medium transition-colors ${
                  rightTab === 'regions'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                圈注改动 ({result?.regions.length ?? 0})
              </button>
              <button
                type="button"
                onClick={() => setRightTab('files')}
                className={`flex-1 h-6 rounded text-[11px] font-medium transition-colors ${
                  rightTab === 'files'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                源码文件 ({result?.changedFiles.length ?? 0})
              </button>
            </div>
          </div>

          {/* 列表滚动内容 */}
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {!result ? (
              <div className="text-center py-12 text-xs text-slate-500">
                点击“开始 AI 圈注”后，这里会逐条列出每个红框区域的中文修改说明。
              </div>
            ) : rightTab === 'regions' ? (
              result.regions.length === 0 ? (
                <div className="text-center py-12 text-xs text-emerald-400 flex flex-col items-center gap-2">
                  <Layers className="w-6 h-6 opacity-70" />
                  这两个版本在当前路由下视觉画面完全一致！
                </div>
              ) : (
                result.regions.map((region) => {
                  const style = CATEGORY_STYLES[region.category] ?? CATEGORY_STYLES['综合改动'];
                  const active = selectedId === region.id;
                  return (
                    <div
                      key={region.id}
                      onClick={() => setSelectedId(region.id)}
                      onMouseEnter={() => setHoveredId(region.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      className={`rounded-xl border p-2.5 cursor-pointer transition-all ${
                        active
                          ? 'bg-slate-900 border-rose-500/60 shadow-lg shadow-rose-950/20'
                          : 'bg-slate-900/50 hover:bg-slate-900 border-slate-800/80'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2 mb-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`h-5 min-w-[22px] px-1 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0 ${style.badge}`}
                          >
                            #{region.id}
                          </span>
                          <span className="text-xs font-semibold text-slate-100 truncate">
                            {region.title}
                          </span>
                        </div>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 shrink-0 ${style.text}`}
                        >
                          {region.category}
                        </span>
                      </div>

                      <p className="text-[11px] text-slate-300 leading-relaxed">
                        {region.description}
                      </p>

                      {(region.beforeDesc || region.afterDesc) && (
                        <div className="mt-2 grid grid-cols-2 gap-1.5 text-[10px]">
                          <div className="rounded bg-emerald-950/40 border border-emerald-500/20 p-1.5 text-emerald-200/90">
                            <div className="text-[9px] text-emerald-400 font-semibold mb-0.5">
                              原版
                            </div>
                            {region.beforeDesc || '—'}
                          </div>
                          <div className="rounded bg-rose-950/40 border border-rose-500/20 p-1.5 text-rose-200/90">
                            <div className="text-[9px] text-rose-400 font-semibold mb-0.5">
                              新版
                            </div>
                            {region.afterDesc || '—'}
                          </div>
                        </div>
                      )}

                      {region.relatedFiles.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {region.relatedFiles.map((file) => (
                            <button
                              key={file}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenFileDiff(result.baseRef, result.targetRef, file);
                              }}
                              className="px-1.5 py-0.5 rounded bg-slate-950 hover:bg-indigo-600/30 border border-slate-800 hover:border-indigo-500/50 text-[10px] font-mono text-indigo-300 flex items-center gap-1 transition-colors"
                            >
                              <FileCode2 className="w-2.5 h-2.5" />
                              {file.split('/').pop()}
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="mt-2 flex items-center justify-between text-[10px] text-slate-500">
                        <span className="font-mono">
                          位置 ({region.box.x},{region.box.y}) · {region.box.width}×{region.box.height}px
                        </span>
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            setSelectedId(region.id);
                            setHoldingOriginal(true);
                          }}
                          onMouseUp={(e) => {
                            e.stopPropagation();
                            setHoldingOriginal(false);
                          }}
                          onMouseLeave={() => setHoldingOriginal(false)}
                          className="text-emerald-400 hover:text-emerald-300 font-medium"
                        >
                          按住对比原版
                        </button>
                      </div>
                    </div>
                  );
                })
              )
            ) : (
              /* 源码文件改动清单 */
              <div className="space-y-1">
                {result.changedFiles.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => onOpenFileDiff(result.baseRef, result.targetRef, f.path)}
                    className="w-full text-left px-2.5 py-2 rounded-lg bg-slate-900/70 hover:bg-slate-800 border border-slate-800 flex items-center justify-between gap-2 text-xs transition-colors"
                  >
                    <div className="min-w-0 flex items-center gap-1.5">
                      <FileCode2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                      <span className="truncate font-mono text-[11px] text-slate-200">{f.path}</span>
                    </div>
                    <span className="shrink-0 font-mono text-[10px]">
                      <span className="text-emerald-400">+{f.additions}</span>{' '}
                      <span className="text-rose-400">-{f.deletions}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
