import React from 'react';

export type CanvasSubMode = 'annotated' | 'original' | 'slider' | 'heatmap';

interface SubModeSwitchProps {
  effectiveMode: CanvasSubMode;
  showBoxes: boolean;
  holdingOriginal: boolean;
  onSubModeChange: (mode: CanvasSubMode) => void;
  onToggleBoxes: () => void;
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
  onSubModeChange,
  onToggleBoxes,
  onHoldingOriginalChange,
}) => (
  <div className="flex items-center gap-5 text-[13px] font-medium">
    <div className="flex items-center gap-4">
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
