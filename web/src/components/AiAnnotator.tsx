import React, { useEffect, useRef, useState } from 'react';
import type { AnnotatedRegion, AnnotationResult, BranchNode, CompareTarget } from '../types';

type CanvasSubMode = 'annotated' | 'original' | 'slider' | 'heatmap';

interface AiAnnotatorProps {
  branches: BranchNode[];
  baseRef: string | null;
  targetRef: string | null;
  route: string;
  onRouteChange: (route: string) => void;
  compareTargets: CompareTarget[];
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
  onBackToTree: () => void;
}

export const AiAnnotator: React.FC<AiAnnotatorProps> = ({
  branches,
  baseRef,
  targetRef,
  route,
  onRouteChange,
  compareTargets,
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
  onBackToTree,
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

  useEffect(() => {
    if (result && result.regions.length > 0) {
      setSelectedId(result.regions[0].id);
    } else {
      setSelectedId(null);
    }
  }, [result?.cacheKey]);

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
      const isSelected = selectedId === region.id;
      const isHovered = hoveredId === region.id;
      const numLabel = String(region.id).padStart(2, '0');
      const nearTop = region.normBox.y < 0.05;
      const nearRight = region.normBox.x + region.normBox.width > 0.62;
      const nearBottom = region.normBox.y + region.normBox.height > 0.84;
      const isDeleted = region.category === '删除';
      const showDeletedGhost = isDeleted && effectiveMode === 'annotated' && !!result?.baseImageUrl;

      // 编号角标优先放框外左上角，避免压住被测元素文字；贴顶时优先放框外左下角或右上角
      const badgeStyle: React.CSSProperties = !nearTop
        ? { top: -19, left: -1 }
        : !nearBottom
          ? { bottom: -19, left: -1 }
          : { top: 2, right: 2 };

      // 悬浮标题气泡避开编号角标与画布边界
      const tooltipStyle: React.CSSProperties =
        nearTop && nearBottom
          ? {
              background: 'var(--ink)',
              color: 'var(--bg)',
              top: 24,
              right: 2,
            }
          : {
              background: 'var(--ink)',
              color: 'var(--bg)',
              right: nearRight ? 0 : undefined,
              left: nearRight ? undefined : 0,
              top: nearBottom ? -30 : undefined,
              bottom: nearBottom ? undefined : nearTop ? -46 : -30,
            };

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
            border: `${isSelected ? 2 : 1.5}px ${isDeleted ? 'dashed' : 'solid'} var(--redline, var(--accent))`,
            background: isSelected || isHovered ? 'var(--redline-soft, var(--accent-soft))' : 'transparent',
          }}
          className={`bl-redbox absolute cursor-pointer text-left transition-colors ${
            isSelected || isHovered ? 'z-20' : 'z-10'
          }`}
          aria-label={`批注 ${numLabel}：${region.title}`}
        >
          {/* 已删除区域：叠加原版虚影切片 + 细斜纹，无需按住空格即可一眼看清被移除的元素 */}
          {showDeletedGhost && region.normBox.width > 0 && region.normBox.height > 0 && (
            <span
              aria-hidden="true"
              className="absolute inset-0 overflow-hidden pointer-events-none"
              style={{ borderRadius: 'inherit' }}
            >
              <img
                src={result!.baseImageUrl}
                alt=""
                draggable={false}
                style={{
                  position: 'absolute',
                  left: `${-(region.normBox.x / region.normBox.width) * 100}%`,
                  top: `${-(region.normBox.y / region.normBox.height) * 100}%`,
                  width: `${100 / region.normBox.width}%`,
                  height: `${100 / region.normBox.height}%`,
                  maxWidth: 'none',
                  opacity: isSelected || isHovered ? 0.44 : 0.26,
                  filter: 'grayscale(30%)',
                }}
              />
              <span
                className="absolute inset-0"
                style={{
                  background:
                    'repeating-linear-gradient(-45deg, rgba(215, 0, 21, 0.08) 0 6px, transparent 6px 12px)',
                }}
              />
            </span>
          )}

          {/* 编号标 */}
          <span
            className="bl-redbox-tag absolute mono text-[10.5px] font-semibold px-1.5 leading-[18px] text-white pointer-events-none"
            style={{
              background: 'var(--redline, var(--accent))',
              ...badgeStyle,
            }}
          >
            {numLabel}
            {isDeleted ? ' · 已移除' : ''}
          </span>

          {(isSelected || isHovered) && (
            <div
              className="bl-redbox-tag absolute whitespace-nowrap max-w-[260px] truncate px-2.5 py-1 text-xs font-medium pointer-events-none"
              style={tooltipStyle}
            >
              <span className="mono mr-1.5 opacity-75">{numLabel}</span>
              {region.title}
            </div>
          )}
        </button>
      );
    });
  };

  return (
    <div className="bl-stage-enter flex-1 flex flex-col min-w-0 h-full relative z-10">
      {/* 次级批注工具栏 */}
      <div className="bl-subbar min-h-12 py-2 px-6 shrink-0 flex items-center justify-between gap-4 flex-wrap z-10">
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
          <select
            value={baseRef || ''}
            onChange={(e) => onBaseChange(e.target.value)}
            aria-label="原版分支"
            className="sheet-select text-[13px] font-medium py-0.5 max-w-[160px]"
          >
            <option value="" disabled>原版</option>
            {baseRef && !branches.some((b) => b.ref === baseRef) && (
              <option value={baseRef}>历史提交 {baseRef.slice(0, 7)}</option>
            )}
            {branches.map((b) => (
              <option key={b.ref} value={b.ref}>{b.label}</option>
            ))}
          </select>
          <span className="mono" style={{ color: 'var(--faint)' }}>→</span>
          <select
            value={targetRef || ''}
            onChange={(e) => onTargetChange(e.target.value)}
            aria-label="目标分支"
            className="sheet-select text-[13px] font-medium py-0.5 max-w-[160px]"
          >
            <option value="" disabled>目标版</option>
            {targetRef && !branches.some((b) => b.ref === targetRef) && (
              <option value={targetRef}>历史提交 {targetRef.slice(0, 7)}</option>
            )}
            {branches.map((b) => (
              <option key={b.ref} value={b.ref}>{b.label}</option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => onRunAnnotate(false)}
            disabled={loading || !baseRef || !targetRef}
            className="sheet-link ml-1 disabled:opacity-35"
            style={{ color: 'var(--accent)', borderColor: 'var(--accent)' }}
          >
            {loading ? '分析中…' : result ? '运行批注' : '开始批注 →'}
          </button>

          {result && (
            <button
              type="button"
              onClick={() => onRunAnnotate(true)}
              disabled={loading}
              title="忽略缓存重新截图分析"
              className="mono opacity-65 hover:opacity-100"
            >
              ↻
            </button>
          )}
        </div>

        {result && (
          <div className="flex items-center gap-5 text-[13px] font-medium">
            <div className="flex items-center gap-4">
              {(
                [
                  { id: 'annotated', label: '红框新版' },
                  { id: 'original', label: '原版' },
                  { id: 'slider', label: '卷帘' },
                  { id: 'heatmap', label: '差异图' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSubMode(item.id)}
                  className="pb-0.5 transition-colors"
                  style={{
                    color:
                      effectiveMode === item.id
                        ? item.id === 'original'
                          ? 'var(--accent)'
                          : 'var(--ink)'
                        : 'var(--muted)',
                    fontWeight: effectiveMode === item.id ? 600 : 480,
                    borderBottom:
                      effectiveMode === item.id
                        ? `2px solid ${item.id === 'original' ? 'var(--accent)' : 'var(--ink)'}`
                        : '2px solid transparent',
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setShowBoxes((v) => !v)}
              className="hover:underline underline-offset-4"
              style={{ color: 'var(--muted)' }}
            >
              {showBoxes ? '隐藏红框' : '显示红框'}
            </button>

            <button
              type="button"
              onMouseDown={() => setHoldingOriginal(true)}
              onMouseUp={() => setHoldingOriginal(false)}
              onMouseLeave={() => setHoldingOriginal(false)}
              style={{ color: holdingOriginal ? 'var(--accent)' : 'var(--ink)' }}
            >
              {holdingOriginal ? '■ 正在看原版' : '按住看原版 (Space)'}
            </button>
          </div>
        )}
      </div>

      {/* 改动页面直达切换条 */}
      {compareTargets.length > 0 && (
        <div
          className="px-6 py-2 shrink-0 flex items-center gap-2 flex-wrap text-xs z-10"
          style={{
            borderBottom: '1px solid var(--hair)',
            background: 'var(--surface)',
          }}
        >
          <span className="caps shrink-0">改动页面</span>
          {compareTargets.slice(0, 6).map((t) => {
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
      )}

      {/* 主体：左校图画布 + 右编号索引栏 */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* 左画布 */}
        <div className="flex-1 min-w-0 overflow-auto p-6 flex flex-col items-center justify-center">
          {loading ? (
            <div className="bl-empty-card max-w-md w-full text-center flex flex-col items-center">
              <div className="bl-spinner mb-4" />
              <div className="caps mb-1.5" style={{ color: 'var(--accent)' }}>ANALYZING</div>
              <div className="text-[18px] font-semibold mb-2">正在校图与生成批注</div>
              <p className="text-[13px] mono" style={{ color: 'var(--muted)' }}>
                {progressText || '正在抓取双版本画面…'}
              </p>
            </div>
          ) : error ? (
            <div className="bl-empty-card max-w-md w-full">
              <div className="caps mb-2" style={{ color: 'var(--redline, var(--accent))' }}>■ 分析失败</div>
              <p className="text-[13px] mb-5 break-all" style={{ color: 'var(--muted)' }}>{error}</p>
              <div className="flex items-center gap-4 text-[13px]">
                <button type="button" onClick={() => onRunAnnotate(true)} className="sheet-btn sheet-btn-primary">
                  重试分析 →
                </button>
                <button
                  type="button"
                  onClick={onBackToLiveCompare}
                  className="hover:underline underline-offset-4"
                  style={{ color: 'var(--muted)' }}
                >
                  返回实时对比
                </button>
              </div>
            </div>
          ) : !result ? (
            <div className="bl-empty-card max-w-lg w-full">
              <div className="caps mb-2">REDLINE VISUAL DIFF</div>
              <h2 className="text-[28px] font-semibold tracking-tight leading-tight">
                红框视觉校图
              </h2>
              <p className="text-[13.5px] leading-relaxed mt-3 mb-5" style={{ color: 'var(--muted)' }}>
                自动抓取 <span className="mono font-medium" style={{ color: 'var(--ink)' }}>{baseRef || '原版'}</span> 与{' '}
                <span className="mono font-medium" style={{ color: 'var(--accent)' }}>{targetRef || '待选目标分支'}</span> 在路由{' '}
                <span className="mono">{route}</span> 的真实渲染画面，精准框选每处视觉变动并支持一键闪看原版。
              </p>

              {!targetRef ? (
                <div>
                  <div className="text-xs font-medium mb-2.5" style={{ color: 'var(--faint)' }}>
                    快速点选一个目标分支立即开始分析：
                  </div>
                  <div className="flex flex-wrap gap-2 mb-4">
                    {branches
                      .filter((b) => b.ref !== baseRef && !b.isBase)
                      .slice(0, 6)
                      .map((b) => (
                        <button
                          key={b.ref}
                          type="button"
                          onClick={() => onTargetChange(b.ref)}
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
              ) : (
                <button
                  type="button"
                  onClick={() => onRunAnnotate(false)}
                  disabled={!baseRef || !targetRef}
                  className="sheet-btn sheet-btn-primary"
                >
                  开始红框批注 →
                </button>
              )}
            </div>
          ) : (
            <div className="w-full max-w-[1080px] flex flex-col">
              {/* 画布顶部极简标尺 */}
              <div className="w-full flex items-baseline justify-between mb-2.5 text-[11px]">
                <span className="mono" style={{ color: effectiveMode === 'original' ? 'var(--accent)' : 'var(--muted)' }}>
                  {effectiveMode === 'original'
                    ? `原版 · ${result.baseRef}`
                    : effectiveMode === 'heatmap'
                      ? '像素差异热力图'
                      : effectiveMode === 'slider'
                        ? `左：${result.baseRef}  /  右：${result.targetRef}`
                        : `新版 · ${result.targetRef}`}
                </span>
                <span className="mono" style={{ color: 'var(--faint)' }}>
                  {result.imageSize.width}×{result.imageSize.height} · 差异 {(result.totalDiffRatio * 100).toFixed(2)}%
                </span>
              </div>

              {/* 图版框 */}
              <div
                ref={stageRef}
                className="bl-frame bl-frame-primary relative w-full overflow-hidden bg-white select-none"
                style={{
                  aspectRatio: `${result.imageSize.width} / ${result.imageSize.height}`,
                  borderColor: effectiveMode === 'original' ? 'var(--accent)' : undefined,
                }}
              >
                {effectiveMode === 'slider' ? (
                  <>
                    <img
                      src={result.baseImageUrl}
                      alt="原版截图"
                      draggable={false}
                      className="absolute inset-0 w-full h-full object-contain"
                    />
                    <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${sliderPos}%)` }}>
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
                      style={{ left: `${sliderPos}%`, background: 'var(--accent)' }}
                      className="absolute top-0 bottom-0 w-[2px] -ml-[1px] cursor-ew-resize z-30"
                    >
                      <div
                        className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 left-1/2 w-6 h-10 flex items-center justify-center mono text-[11px] text-white"
                        style={{ background: 'var(--accent)' }}
                      >
                        ⇄
                      </div>
                    </div>
                  </>
                ) : effectiveMode === 'heatmap' ? (
                  <>
                    {/* 底层叠入 24% 原版参考轮廓，让红色像素差异点拥有清晰空间坐标 */}
                    <img
                      src={result.baseImageUrl}
                      alt="差异底图参考"
                      draggable={false}
                      className="w-full h-full object-contain block opacity-25 grayscale"
                    />
                    <img
                      src={result.diffImageUrl}
                      alt="像素差异热力图"
                      draggable={false}
                      className="absolute inset-0 w-full h-full object-contain block pointer-events-none"
                    />
                  </>
                ) : (
                  <>
                    <img
                      src={effectiveMode === 'original' ? result.baseImageUrl : result.targetImageUrl}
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

        {/* 右侧：图签块 + 编号索引列表 */}
        <aside className="bl-side-panel w-[316px] xl:w-[348px] shrink-0 flex flex-col h-full">
          <div className="p-4 space-y-3" style={{ borderBottom: '1px solid var(--hair)' }}>
            {/* 2×2 建筑图签块 */}
            <div className="title-block">
              <div>
                <div className="caps">变动区域</div>
                <div
                  className="mono text-[20px] leading-none mt-1.5"
                  style={{ color: (result?.regions.length ?? 0) > 0 ? 'var(--accent)' : 'var(--ink)' }}
                >
                  {String(result?.regions.length ?? 0).padStart(2, '0')}
                </div>
              </div>
              <div>
                <div className="caps">变化占比</div>
                <div className="mono text-[20px] leading-none mt-1.5">
                  {result ? `${(result.totalDiffRatio * 100).toFixed(1)}%` : '—'}
                </div>
              </div>
              <div>
                <div className="caps">源码文件</div>
                <div className="mono text-[20px] leading-none mt-1.5">
                  {String(result?.changedFiles.length ?? 0).padStart(2, '0')}
                </div>
              </div>
              <div>
                <div className="caps">批注引擎</div>
                <div className="mt-1.5 text-[12px] font-medium">
                  {result?.aiPowered ? (
                    <span className="mono">{result.aiProvider}</span>
                  ) : (
                    <span className="mono" style={{ color: 'var(--muted)' }}>
                      本地解析
                    </span>
                  )}
                </div>
              </div>
            </div>

            {result && (
              <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
                {result.summary}
              </p>
            )}

            {/* 子标签 */}
            <div className="flex items-center gap-5 pt-1" style={{ borderTop: '1px solid var(--hair)' }}>
              <button
                type="button"
                onClick={() => setRightTab('regions')}
                className="sheet-tab bl-subtab inline-flex items-center text-[13px]"
                aria-selected={rightTab === 'regions'}
              >
                <span>批注索引</span>
                <span className="bl-count-badge">
                  {result?.regions.length ?? 0}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setRightTab('files')}
                className="sheet-tab bl-subtab inline-flex items-center text-[13px]"
                aria-selected={rightTab === 'files'}
              >
                <span>源码改动</span>
                <span className="bl-count-badge">
                  {result?.changedFiles.length ?? 0}
                </span>
              </button>
            </div>
          </div>

          {/* 编号索引表格 */}
          <div className="flex-1 overflow-y-auto px-4">
            {!result ? (
              <div className="py-12 text-xs" style={{ color: 'var(--faint)' }}>
                运行批注后，此处按编号列出每处视觉变动。
              </div>
            ) : rightTab === 'regions' ? (
              result.regions.length === 0 ? (
                <div className="py-12 text-xs" style={{ color: 'var(--muted)' }}>
                  两版本画面一致，无视觉差异。
                </div>
              ) : (
                result.regions.map((region) => {
                  const active = selectedId === region.id;
                  const numLabel = String(region.id).padStart(2, '0');
                  return (
                    <div
                      key={region.id}
                      onMouseEnter={() => setHoveredId(region.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      style={{ borderBottom: '1px solid var(--hair)' }}
                      className="py-3"
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedId(active ? null : region.id)}
                        className="w-full text-left flex items-baseline justify-between gap-2 group"
                      >
                        <div className="flex items-baseline gap-2.5 min-w-0">
                          <span
                            className="mono text-[11px] shrink-0"
                            style={{ color: active ? 'var(--accent)' : 'var(--faint)' }}
                          >
                            {numLabel}
                          </span>
                          <span
                            className="text-[13px] truncate group-hover:underline underline-offset-4"
                            style={{ fontWeight: active ? 600 : 400 }}
                          >
                            {region.title}
                          </span>
                        </div>
                        <span className="mono text-[10px] shrink-0" style={{ color: 'var(--faint)' }}>
                          {region.category}
                        </span>
                      </button>

                      {/* 选中时就地展开详情 */}
                      {active && (
                        <div
                          className="mt-2.5 pt-2.5 pl-[26px] space-y-2.5 text-xs"
                          style={{ borderTop: '1px dashed var(--hair)' }}
                        >
                          <p className="leading-relaxed" style={{ color: 'var(--muted)' }}>
                            {region.description}
                          </p>

                          {(region.beforeDesc || region.afterDesc) && (
                            <blockquote
                              className="pl-3 space-y-1 text-[11.5px]"
                              style={{ borderLeft: '2px solid var(--accent)' }}
                            >
                              {region.beforeDesc && (
                                <div style={{ color: 'var(--muted)' }}>
                                  <span className="caps mr-2">原版</span>
                                  {region.beforeDesc}
                                </div>
                              )}
                              {region.afterDesc && (
                                <div>
                                  <span className="caps mr-2" style={{ color: 'var(--accent)' }}>新版</span>
                                  {region.afterDesc}
                                </div>
                              )}
                            </blockquote>
                          )}

                          <div className="flex items-center justify-between flex-wrap gap-2 pt-1 text-[11px]">
                            <div className="flex flex-wrap gap-2">
                              {region.relatedFiles.slice(0, 3).map((file) => (
                                <button
                                  key={file}
                                  type="button"
                                  onClick={() => onOpenFileDiff(result.baseRef, result.targetRef, file)}
                                  className="sheet-link mono text-[11px]"
                                >
                                  {file.split('/').pop()} →
                                </button>
                              ))}
                            </div>

                            <button
                              type="button"
                              onMouseDown={() => setHoldingOriginal(true)}
                              onMouseUp={() => setHoldingOriginal(false)}
                              onMouseLeave={() => setHoldingOriginal(false)}
                              className="hover:underline underline-offset-4"
                              style={{ color: 'var(--accent)' }}
                            >
                              按住看原版
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )
            ) : (
              <div>
                {result.changedFiles.map((f, idx) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => onOpenFileDiff(result.baseRef, result.targetRef, f.path)}
                    className="w-full text-left py-2.5 flex items-baseline justify-between gap-2 group"
                    style={{ borderBottom: '1px solid var(--hair)' }}
                  >
                    <div className="flex items-baseline gap-2 min-w-0">
                      <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span className="mono text-[11.5px] truncate group-hover:underline underline-offset-4">
                        {f.path}
                      </span>
                    </div>
                    <span className="mono text-[10.5px] shrink-0" style={{ color: 'var(--muted)' }}>
                      +{f.additions} / -{f.deletions}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};
