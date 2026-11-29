import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Sparkles } from 'lucide-react';
import {
  useAnnotationStore,
  useRepoStore,
  useUiStore,
  type CodeDiffDisplayMode,
} from '../../stores';
import type {
  AnnotatedRegion,
  AnnotationResult,
  BoundingBox,
  BranchNode,
  CompareTarget,
  CompareTargetsResponse,
  PrDraftRequest,
} from '../../types';
import { ChromeMissingBanner } from '../../ui/ChromeMissingBanner';
import { RouteBar } from '../shell/RouteBar';
import { AnnotatorCanvas } from './AnnotatorCanvas';
import { AnnotatorSidebar } from './AnnotatorSidebar';
import type { VerificationOverlayConfig } from './RegionOverlay';
import { SubModeSwitch, type CanvasSubMode } from './SubModeSwitch';

export interface AiAnnotatorProps {
  branches: BranchNode[];
  baseRef: string | null;
  targetRef: string | null;
  route: string;
  onRouteChange: (route: string) => void;
  compareTargets: CompareTarget[];
  changeSummary?: CompareTargetsResponse['changeSummary'] | null;
  result: AnnotationResult | null;
  verificationOverlay?: VerificationOverlayConfig;
  verificationHeader?: React.ReactNode;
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
  onDispatchToCodex?: (regions: AnnotatedRegion[], annotation: AnnotationResult) => void;
  onOpenPrDraft?: (req: PrDraftRequest) => void;
  onOpenBackendDiff?: (displayMode: CodeDiffDisplayMode) => void;
}

export const AiAnnotator: React.FC<AiAnnotatorProps> = ({
  branches,
  baseRef,
  targetRef,
  route,
  onRouteChange,
  compareTargets,
  changeSummary,
  result,
  verificationOverlay,
  verificationHeader,
  loading,
  progressText,
  error,
  onBaseChange,
  onTargetChange,
  onRunAnnotate,
  onOpenFileDiff,
  onBackToLiveCompare,
  onBackToTree,
  onDispatchToCodex,
  onOpenPrDraft,
  onOpenBackendDiff,
}) => {
  const [subMode, setSubMode] = useState<CanvasSubMode>('annotated');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [checkedIds, setCheckedIds] = useState<number[]>([]);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [holdingOriginal, setHoldingOriginal] = useState(false);
  const [showBoxes, setShowBoxes] = useState(true);
  const [drawMode, setDrawMode] = useState(false);
  const [sliderPos, setSliderPos] = useState(50);
  const [draggingSlider, setDraggingSlider] = useState(false);
  const [rightTab, setRightTab] = useState<'regions' | 'files'>('regions');
  const stageRef = useRef<HTMLDivElement>(null);
  const chromeMissing = useRepoStore((s) => s.config?.chromePath === null);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);

  const cacheKey = result?.cacheKey ?? '';
  const manualRegionsByKey = useAnnotationStore((s) => s.manualRegionsByKey);
  const addManualRegion = useAnnotationStore((s) => s.addManualRegion);
  const updateManualRegion = useAnnotationStore((s) => s.updateManualRegion);
  const deleteManualRegion = useAnnotationStore((s) => s.deleteManualRegion);

  const manualRegions = useMemo(
    () => (cacheKey && !verificationOverlay ? (manualRegionsByKey[cacheKey] ?? []) : []),
    [cacheKey, verificationOverlay, manualRegionsByKey],
  );

  const effectiveResult = useMemo<AnnotationResult | null>(() => {
    if (!result) return null;
    if (manualRegions.length === 0) return result;
    return {
      ...result,
      regions: [...result.regions, ...manualRegions],
    };
  }, [result, manualRegions]);

  // 进入卷帘、热力图或验收只读态时自动退出手动拉框，避免拖杆冲突或无红框层不可见
  useEffect(() => {
    if (subMode === 'slider' || subMode === 'heatmap' || verificationOverlay) {
      setDrawMode(false);
    }
  }, [subMode, verificationOverlay]);

  useEffect(() => {
    if (result && result.regions.length > 0) {
      setSelectedId(result.regions[0].id);
      setCheckedIds([]);
    } else {
      setSelectedId(null);
      setCheckedIds([]);
    }
    setDrawMode(false);
  }, [result?.cacheKey]);

  const handleToggleCheck = (id: number) => {
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const handleCreateManualRegion = useCallback(
    (payload: { box: BoundingBox; normBox: BoundingBox }) => {
      if (!effectiveResult || !cacheKey || verificationOverlay) return;
      const maxId = effectiveResult.regions.reduce((acc, r) => Math.max(acc, r.id), 0);
      const nextId = maxId + 1;
      const numLabel = String(nextId).padStart(2, '0');
      addManualRegion(cacheKey, {
        id: nextId,
        box: payload.box,
        normBox: payload.normBox,
        diffPixels: Math.max(1, payload.box.width * payload.box.height),
        diffRatio: 0,
        category: '样式调整',
        title: `手动批注 #${numLabel}`,
        description: '',
        relatedFiles: [],
        domHints: ['manual-box'],
        source: 'manual',
      });
      setShowBoxes(true);
      setSelectedId(nextId);
      setRightTab('regions');
      setCheckedIds((prev) => (prev.includes(nextId) ? prev : [...prev, nextId]));
    },
    [effectiveResult, cacheKey, verificationOverlay, addManualRegion],
  );

  const handleUpdateManualRegion = useCallback(
    (id: number, patch: { title?: string; description?: string }) => {
      if (!cacheKey) return;
      updateManualRegion(cacheKey, id, patch);
    },
    [cacheKey, updateManualRegion],
  );

  const handleDeleteManualRegion = useCallback(
    (id: number) => {
      if (!cacheKey) return;
      deleteManualRegion(cacheKey, id);
      setCheckedIds((prev) => prev.filter((item) => item !== id));
      setSelectedId((cur) => (cur === id ? null : cur));
      setHoveredId((cur) => (cur === id ? null : cur));
    },
    [cacheKey, deleteManualRegion],
  );

  const handleDispatch = () => {
    if (!effectiveResult || !onDispatchToCodex) return;
    const validChecked = checkedIds.filter((id) =>
      effectiveResult.regions.some((r) => r.id === id),
    );
    const picked =
      validChecked.length > 0
        ? effectiveResult.regions.filter((r) => validChecked.includes(r.id))
        : selectedId !== null
          ? effectiveResult.regions.filter((r) => r.id === selectedId)
          : [];
    if (picked.length === 0) return;
    onDispatchToCodex(picked, effectiveResult);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
          return;
        }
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
  const backendFilesCount = result
    ? Math.max(
        changeSummary?.backendFiles ?? 0,
        result.changedFiles.filter((f) => f.category === 'backend').length,
      )
    : 0;
  const showNoVisualDiffBanner =
    !loading &&
    !!result &&
    (result.regions.length === 0 || result.totalDiffRatio < 0.001) &&
    backendFilesCount > 0;

  return (
    <div className="bl-stage-enter flex-1 flex flex-col min-w-0 h-full relative z-10">
      {/* 次级批注工具栏 */}
      <div className="bl-subbar min-h-12 py-2 px-6 shrink-0 flex items-center justify-between gap-4 flex-wrap z-10">
        {verificationHeader ? (
          <div className="flex items-center gap-2.5 text-[13px] min-w-0 flex-1">
            {verificationHeader}
          </div>
        ) : (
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
            <option value="" disabled>
              原版
            </option>
            {baseRef && !branches.some((b) => b.ref === baseRef) && (
              <option value={baseRef}>历史提交 {baseRef.slice(0, 7)}</option>
            )}
            {branches.map((b) => (
              <option key={b.ref} value={b.ref}>
                {b.label}
              </option>
            ))}
          </select>
          <span className="mono" style={{ color: 'var(--faint)' }}>
            →
          </span>
          <select
            value={targetRef || ''}
            onChange={(e) => onTargetChange(e.target.value)}
            aria-label="目标分支"
            className="sheet-select text-[13px] font-medium py-0.5 max-w-[160px]"
          >
            <option value="" disabled>
              目标版
            </option>
            {targetRef && !branches.some((b) => b.ref === targetRef) && (
              <option value={targetRef}>历史提交 {targetRef.slice(0, 7)}</option>
            )}
            {branches.map((b) => (
              <option key={b.ref} value={b.ref}>
                {b.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => onRunAnnotate(false)}
            disabled={loading || !baseRef || !targetRef || chromeMissing}
            className="sheet-link ml-1 disabled:opacity-35"
            style={{ color: 'var(--accent)', borderColor: 'var(--accent)' }}
            title={chromeMissing ? '未检测到本机 Chrome，请先在本机环境设置中安装配置' : undefined}
          >
            {loading ? '分析中…' : result ? '运行批注' : '开始批注 →'}
          </button>

          {result && (
            <button
              type="button"
              onClick={() => onRunAnnotate(true)}
              disabled={loading || chromeMissing}
              title="忽略缓存重新截图分析"
              className="mono opacity-65 hover:opacity-100 disabled:opacity-35"
            >
              ↻
            </button>
          )}
        </div>
        )}

        {(result || onOpenPrDraft) && (
          <div className="flex items-center gap-3 flex-wrap">
            {result && (
              <SubModeSwitch
                effectiveMode={effectiveMode}
                showBoxes={showBoxes}
                holdingOriginal={holdingOriginal}
                drawMode={drawMode}
                drawDisabled={subMode === 'slider'}
                onSubModeChange={setSubMode}
                onToggleBoxes={() => setShowBoxes((v) => !v)}
                onToggleDrawMode={
                  !verificationOverlay
                    ? () =>
                        setDrawMode((prev) => {
                          const next = !prev;
                          if (next) {
                            setShowBoxes(true);
                            if (subMode === 'heatmap') setSubMode('annotated');
                          }
                          return next;
                        })
                    : undefined
                }
                onHoldingOriginalChange={setHoldingOriginal}
              />
            )}
            {onOpenPrDraft && (
              <button
                type="button"
                disabled={!result && (!baseRef || !targetRef)}
                onClick={() => {
                  const effBase = result?.baseRef || baseRef;
                  const effTarget = result?.targetRef || targetRef;
                  if (!effBase || !effTarget) return;
                  onOpenPrDraft({
                    baseRef: effBase,
                    targetRef: effTarget,
                    ...(result?.cacheKey ? { annotationCacheKey: result.cacheKey } : {}),
                  });
                }}
                className="sheet-btn text-xs py-1 px-2.5 disabled:opacity-35"
                title="基于当前对比分支与视觉批注生成 PR 描述草稿"
              >
                <FileText size={12} />
                <span>生成 PR 描述</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* 缺 Chrome 非阻塞降级提示 */}
      {chromeMissing && <ChromeMissingBanner context="annotate" variant="bar" />}

      {/* 无明显视觉差异但存在后端变动时的引导横幅 */}
      {showNoVisualDiffBanner && (
        <div
          role="status"
          data-testid="annotate-no-visual-diff-banner"
          className="bl-handoff-banner px-6 py-2 shrink-0 flex items-center justify-between gap-3 flex-wrap text-xs z-10"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles size={13} style={{ color: 'var(--accent)' }} className="shrink-0" />
            <span className="font-medium" style={{ color: 'var(--ink)' }}>
              当前前端界面未发现明显视觉差异，检测到 {backendFilesCount} 处后端变动
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onOpenBackendDiff?.('plain')}
              className="sheet-btn sheet-btn-primary text-xs py-1 px-2.5"
            >
              查看 AI 通俗总结
            </button>
            <button
              type="button"
              onClick={() => onOpenBackendDiff?.('code')}
              className="sheet-btn text-xs py-1 px-2.5"
            >
              查看代码差异
            </button>
          </div>
        </div>
      )}

      {/* 路由输入与改动页面直达切换条 */}
      {!verificationHeader && (
        <div
          className="px-6 py-2 shrink-0 flex items-center gap-2.5 flex-wrap text-xs z-10"
          style={{
            borderBottom: '1px solid var(--hair)',
            background: 'var(--surface)',
          }}
        >
          <RouteBar route={route} onRouteApply={onRouteChange} />
          {compareTargets.length > 0 && (
            <>
              <span
                className="h-4 w-px shrink-0"
                style={{ background: 'var(--hair-strong)' }}
                aria-hidden="true"
              />
              <span className="caps shrink-0">改动页面</span>
            </>
          )}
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
        <AnnotatorCanvas
          branches={branches}
          baseRef={baseRef}
          targetRef={targetRef}
          route={route}
          result={effectiveResult}
          verificationOverlay={verificationOverlay}
          chromeMissing={chromeMissing}
          drawMode={drawMode && !verificationOverlay}
          loading={loading}
          progressText={progressText}
          error={error}
          effectiveMode={effectiveMode}
          showBoxes={showBoxes}
          sliderPos={sliderPos}
          selectedId={selectedId}
          hoveredId={hoveredId}
          stageRef={stageRef}
          onDragSliderStart={() => setDraggingSlider(true)}
          onCreateManualRegion={handleCreateManualRegion}
          onSelectRegion={(id) => {
            setSelectedId(id);
            setRightTab('regions');
          }}
          onHoverRegion={setHoveredId}
          onTargetChange={onTargetChange}
          onRunAnnotate={onRunAnnotate}
          onOpenEnvSettings={() => setSettingsOpen(true, 'env')}
          onBackToLiveCompare={onBackToLiveCompare}
          onBackToTree={onBackToTree}
        />

        <AnnotatorSidebar
          result={effectiveResult}
          verificationOverlay={verificationOverlay}
          rightTab={rightTab}
          selectedId={selectedId}
          checkedIds={checkedIds}
          onToggleCheck={onDispatchToCodex ? handleToggleCheck : undefined}
          onDispatchToCodex={onDispatchToCodex ? handleDispatch : undefined}
          onUpdateManualRegion={!verificationOverlay ? handleUpdateManualRegion : undefined}
          onDeleteManualRegion={!verificationOverlay ? handleDeleteManualRegion : undefined}
          onRightTabChange={setRightTab}
          onToggleSelect={(id) => setSelectedId(selectedId === id ? null : id)}
          onHoverRegion={setHoveredId}
          onOpenFileDiff={onOpenFileDiff}
          onHoldingOriginalChange={setHoldingOriginal}
        />
      </div>
    </div>
  );
};
