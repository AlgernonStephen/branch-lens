import React from 'react';
import { SquareDashed } from 'lucide-react';

export type CanvasSubMode = 'annotated' | 'original' | 'slider' | 'heatmap';

interface SubModeSwitchProps {
  effectiveMode: CanvasSubMode;
  showBoxes: boolean;
  holdingOriginal: boolean;
  drawMode?: boolean;
  drawDisabled?: boolean;
  onSubModeChange: (mode: CanvasSubMode) => void;
  onToggleBoxes: () => void;
  onToggleDrawMode?: () => void;
  onHoldingOriginalChange: (holding: boolean) => void;
}

const SUB_MODE_ITEMS: ReadonlyArray<{ id: CanvasSubMode; label: string }> = [
  { id: 'annotated', label: '红框新版' },
  { id: 'original', label: '原版' },
  { id: 'slider', label: '卷帘' },
  { id: 'heatmap', label: '差异图' },
];

export const SubModeSwitch: React.FC<SubModeSwitchProps> = ({
  effectiveMode,
  showBoxes,
  holdingOriginal,
  drawMode = false,
  drawDisabled = false,
  onSubModeChange,
  onToggleBoxes,
  onToggleDrawMode,
  onHoldingOriginalChange,
}) => (
  <div className="flex items-center gap-2.5 xl:gap-3 text-[13px] font-medium flex-wrap">
    <div className="flex items-center gap-3">
      {SUB_MODE_ITEMS.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => onSubModeChange(item.id)}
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

    {onToggleDrawMode && (
      <button
        type="button"
        onClick={onToggleDrawMode}
        disabled={drawDisabled}
        aria-pressed={drawMode}
        data-active={drawMode ? 'true' : undefined}
        data-testid="annotate-manual-draw-toggle"
        className="bl-picker-toggle disabled:opacity-35"
        title={
          drawDisabled
            ? '卷帘模式下暂不可手动画框，请切回红框新版或原版'
            : drawMode
              ? '正在手动拉框：在截图上拖拽绘制修改区域（再次点击退出）'
              : '开启手动拉框，在截图任意位置拖拽框选并写下修改意见'
        }
      >
        <SquareDashed size={13} />
        <span>{drawMode ? '拉框中' : '手动拉框'}</span>
      </button>
    )}

    <button
      type="button"
      onClick={onToggleBoxes}
      className="hover:underline underline-offset-4"
      style={{ color: 'var(--muted)' }}
    >
      {showBoxes ? '隐藏红框' : '显示红框'}
    </button>

    <button
      type="button"
      onMouseDown={() => onHoldingOriginalChange(true)}
      onMouseUp={() => onHoldingOriginalChange(false)}
      onMouseLeave={() => onHoldingOriginalChange(false)}
      style={{ color: holdingOriginal ? 'var(--accent)' : 'var(--ink)' }}
    >
      {holdingOriginal ? '■ 正在看原版' : '按住看原版 (Space)'}
    </button>
  </div>
);
