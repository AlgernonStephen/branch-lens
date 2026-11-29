import React, { useMemo } from 'react';
import { Code2, Crosshair, FileText, LayoutGrid, LayoutPanelLeft } from 'lucide-react';
import type { CompareSurface } from '../../stores';
import type { BranchNode, CompareTargetsResponse } from '../../types';
import { LiquidSelect, type LiquidSelectOption } from '../../ui/LiquidSelect';

export type CompareViewMode = 'split' | 'slider' | 'blend' | 'onion' | 'single';

interface CompareToolbarProps {
  branches: BranchNode[];
  baseRef: string | null;
  targetRef: string | null;
  compareSurface?: CompareSurface;
  changeSummary?: CompareTargetsResponse['changeSummary'] | null;
  onCompareSurfaceChange?: (surface: CompareSurface) => void;
  viewMode: CompareViewMode;
  opacity: number;
  holdingOriginal: boolean;
  picking: boolean;
  pickedCount: number;
  canPick: boolean;
  onViewModeChange: (mode: CompareViewMode) => void;
  onOpacityChange: (opacity: number) => void;
  onHoldingOriginalChange: (holding: boolean) => void;
  onTogglePicking: () => void;
  onBaseChange: (ref: string) => void;
  onTargetChange: (ref: string) => void;
  onSwap: () => void;
  onReload: () => void;
  onGoAnnotate: () => void;
  onOpenPrDraft?: () => void;
  onBackToTree: () => void;
}

const VIEW_MODE_ITEMS: ReadonlyArray<{ id: CompareViewMode; label: string }> = [
  { id: 'split', label: '并排' },
  { id: 'slider', label: '卷帘' },
  { id: 'blend', label: '差异' },
  { id: 'onion', label: '叠图' },
  { id: 'single', label: '独览' },
];

export const CompareToolbar: React.FC<CompareToolbarProps> = ({
  branches,
  baseRef,
  targetRef,
  compareSurface = 'visual',
  changeSummary,
  onCompareSurfaceChange,
  viewMode,
  opacity,
  holdingOriginal,
  picking,
  pickedCount,
  canPick,
  onViewModeChange,
  onOpacityChange,
  onHoldingOriginalChange,
  onTogglePicking,
  onBaseChange,
  onTargetChange,
  onSwap,
  onReload,
  onGoAnnotate,
  onOpenPrDraft,
  onBackToTree,
}) => {
  const isVisualSurface = compareSurface === 'visual';
  const isCodeSurface = compareSurface === 'code';
  const isMatrixSurface = compareSurface === 'matrix';
  const backendFiles = changeSummary?.backendFiles ?? 0;

  const baseOptions = useMemo<LiquidSelectOption[]>(() => {
    const list: LiquidSelectOption[] = [];
    if (baseRef && !branches.some((b) => b.ref === baseRef)) {
      list.push({ value: baseRef, label: `历史提交 ${baseRef.slice(0, 7)}` });
    }
    for (const b of branches) {
      list.push({ value: b.ref, label: b.label });
    }
    return list;
  }, [branches, baseRef]);

  const targetOptions = useMemo<LiquidSelectOption[]>(() => {
    const list: LiquidSelectOption[] = [];
    if (targetRef && !branches.some((b) => b.ref === targetRef)) {
      list.push({ value: targetRef, label: `历史提交 ${targetRef.slice(0, 7)}` });
    }
    for (const b of branches) {
      list.push({ value: b.ref, label: b.label });
    }
    return list;
  }, [branches, targetRef]);

  return (
    <div className="bl-subbar bl-compare-toolbar py-1.5 px-4 shrink-0 flex flex-col gap-1.5 z-10">
      {/* 第一行：分支选择 + 主舞台切换 + 生成 PR 描述 */}
      <div className="bl-compare-toolbar-primary flex items-center justify-between gap-x-3 gap-y-1.5 flex-wrap min-w-0">
        {/* 返回分支树 + A ⇄ B */}
        <div className="bl-compare-refs flex items-center gap-2 text-[13px] flex-wrap min-w-0 max-w-full">
          <button
            type="button"
            onClick={onBackToTree}
            className="hover:underline underline-offset-4 mr-1 font-medium shrink-0"
            style={{ color: 'var(--ink)' }}
          >
            ← 分支树
          </button>
          <span style={{ color: 'var(--hair-strong)' }}>|</span>
          <span className="caps shrink-0">A 原版</span>
          <LiquidSelect
            value={baseRef || ''}
            options={baseOptions}
            onChange={onBaseChange}
            ariaLabel="选择原版分支"
            placeholder="选择原版"
            size="sm"
            minMenuWidth={184}
            className="bl-compare-ref-select text-[12.5px] font-medium max-w-[148px] min-w-0"
          />

          <button
            type="button"
            onClick={onSwap}
            title="互换原版与对比版"
            className="mono px-1 hover:opacity-100 opacity-65 shrink-0"
          >
            ⇄
          </button>

          <span className="caps shrink-0" style={{ color: 'var(--accent)' }}>
            B 对比
          </span>
          <LiquidSelect
            value={targetRef || ''}
            options={targetOptions}
            onChange={onTargetChange}
            ariaLabel="选择对比分支"
            placeholder="选择分支"
            size="sm"
            minMenuWidth={184}
            className="bl-compare-ref-select text-[12.5px] font-medium max-w-[148px] min-w-0"
          />
        </div>

        {/* 主舞台切换 Tab：界面对比 vs 代码对比 + AI 讲解 vs 响应式矩阵 */}
        {onCompareSurfaceChange && (
          <div
            role="tablist"
            aria-label="对比舞台模式"
            className="bl-surface-tabs inline-flex items-center gap-1 flex-wrap max-w-full"
          >
            <button
              type="button"
              role="tab"
              aria-selected={isVisualSurface}
              data-active={isVisualSurface ? 'true' : undefined}
              onClick={() => onCompareSurfaceChange('visual')}
              className="bl-surface-tab"
            >
              <LayoutPanelLeft size={13} />
              <span>界面对比</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isCodeSurface}
              data-active={isCodeSurface ? 'true' : undefined}
              onClick={() => onCompareSurfaceChange('code')}
              className="bl-surface-tab"
            >
              <Code2 size={13} />
              <span>
                {backendFiles > 0
                  ? `代码对比 + AI 讲解（含 ${backendFiles} 个后端文件）`
                  : '代码对比 + AI 讲解'}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isMatrixSurface}
              data-active={isMatrixSurface ? 'true' : undefined}
              onClick={() => onCompareSurfaceChange('matrix')}
              className="bl-surface-tab"
            >
              <LayoutGrid size={13} />
              <span>响应式矩阵</span>
            </button>
          </div>
        )}

        {onOpenPrDraft && (
          <button
            type="button"
            onClick={onOpenPrDraft}
            disabled={!baseRef || !targetRef}
            className="sheet-btn text-xs py-1 px-2.5 shrink-0 disabled:opacity-35"
            title="基于当前对比分支生成 PR 描述草稿"
          >
            <FileText size={12} />
            <span>生成 PR 描述</span>
          </button>
        )}
      </div>

      {/* 第二行：视觉对比模式切换（固定锚定左端 0px 位移）+ 视觉快捷操作（仅界面对比舞台展示） */}
      {isVisualSurface && (
        <div className="bl-compare-toolbar-secondary flex items-center justify-between gap-x-3 gap-y-1.5 flex-wrap min-w-0 pt-1.5">
          <div className="bl-compare-mode-cluster flex items-center gap-3 flex-wrap min-w-0">
            <div className="bl-compare-viewmodes flex items-center gap-3 shrink-0">
              {VIEW_MODE_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onViewModeChange(item.id)}
                  className="text-[13px] pb-0.5 transition-colors whitespace-nowrap"
                  style={{
                    color: viewMode === item.id ? 'var(--ink)' : 'var(--muted)',
                    fontWeight: viewMode === item.id ? 600 : 480,
                    borderBottom:
                      viewMode === item.id ? '2px solid var(--accent)' : '2px solid transparent',
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {viewMode === 'onion' && (
              <label
                data-testid="compare-onion-opacity"
                className="flex items-center gap-1.5 text-xs shrink-0"
                style={{ color: 'var(--muted)' }}
              >
                <span
                  className="h-3.5 w-px mr-0.5"
                  style={{ background: 'var(--hair-strong)' }}
                  aria-hidden="true"
                />
                <span>透叠</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={opacity}
                  onChange={(e) => onOpacityChange(Number(e.target.value))}
                  className="w-16"
                  style={{ accentColor: 'var(--accent)' }}
                />
                <span className="mono w-8 text-right">{opacity}%</span>
              </label>
            )}
          </div>

          <div className="bl-compare-actions flex items-center gap-2.5 text-[12.5px] font-medium flex-wrap min-w-0">
            <button
              type="button"
              onMouseDown={() => onHoldingOriginalChange(true)}
              onMouseUp={() => onHoldingOriginalChange(false)}
              onMouseLeave={() => onHoldingOriginalChange(false)}
              className="text-[12px] px-2 py-0.5 rounded-full whitespace-nowrap transition-colors"
              style={{
                color: holdingOriginal ? 'var(--accent)' : 'var(--muted)',
                background: holdingOriginal ? 'var(--accent-soft)' : 'transparent',
                border: `1px solid ${holdingOriginal ? 'var(--accent)' : 'var(--hair-strong)'}`,
              }}
              title="按住鼠标或空格键，瞬间闪看原版"
            >
              {holdingOriginal ? '■ 正在看原版' : '按住 Space 闪看原版'}
            </button>

            <button
              type="button"
              onClick={onTogglePicking}
              disabled={!canPick && !picking}
              aria-pressed={picking}
              data-active={picking ? 'true' : undefined}
              className="bl-picker-toggle disabled:opacity-35"
              title={picking ? '点击或按 Esc 退出点选元素模式' : '开启点选模式，点击预览页面元素定位源码'}
            >
              <Crosshair size={13} />
              <span>{picking ? '点选中' : '点选元素'}</span>
              {pickedCount > 0 && (
                <span
                  className="mono text-[10.5px] px-1.5 rounded-full"
                  style={{
                    background: picking ? 'rgba(255,255,255,0.22)' : 'var(--accent-soft)',
                    color: picking ? '#ffffff' : 'var(--accent)',
                  }}
                >
                  {pickedCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={onReload}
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
      )}
    </div>
  );
};
