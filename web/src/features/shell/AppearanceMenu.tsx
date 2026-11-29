import React, { useEffect, useRef, useState } from 'react';
import { Moon, Palette, Sun } from 'lucide-react';
import { useDshSwitchStyle } from '../../hooks/useDshSwitchStyle';
import { useHost } from '../../hooks/useHost';
import { useUiStore } from '../../stores';

const DshSwitchStyleQuickRow: React.FC = () => {
  const { switchStyle, setSwitchStyle } = useDshSwitchStyle();

  return (
    <div data-testid="appearance-dsh-switch-section">
      <div className="caps mb-1.5">DSH 顶栏入口</div>
      <div
        className="bl-appearance-segment"
        role="radiogroup"
        aria-label="DSH 顶栏入口样式"
      >
        <button
          type="button"
          role="radio"
          aria-checked={switchStyle === 'compact-badge'}
          onClick={() => setSwitchStyle('compact-badge')}
          className="bl-appearance-option"
          data-active={switchStyle === 'compact-badge' ? 'true' : 'false'}
          data-testid="appearance-dsh-switch-compact-badge"
        >
          极简单键
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={switchStyle === 'recessed-segmented'}
          onClick={() => setSwitchStyle('recessed-segmented')}
          className="bl-appearance-option"
          data-active={switchStyle === 'recessed-segmented' ? 'true' : 'false'}
          data-testid="appearance-dsh-switch-recessed-segmented"
        >
          内凹白键
        </button>
      </div>
    </div>
  );
};

export const AppearanceControls: React.FC = () => {
  const theme = useUiStore((s) => s.theme);
  const visualStyle = useUiStore((s) => s.visualStyle);
  const setTheme = useUiStore((s) => s.setTheme);
  const setVisualStyle = useUiStore((s) => s.setVisualStyle);
  const { isHarnessPage } = useHost();

  return (
    <div className="space-y-3">
      <div>
        <div className="caps mb-1.5">视觉风格</div>
        <div className="bl-appearance-segment">
          <button
            type="button"
            onClick={() => setVisualStyle('glass')}
            className="bl-appearance-option"
            data-active={visualStyle === 'glass' ? 'true' : 'false'}
            aria-pressed={visualStyle === 'glass'}
          >
            液态玻璃
          </button>
          <button
            type="button"
            onClick={() => setVisualStyle('sheet')}
            className="bl-appearance-option"
            data-active={visualStyle === 'sheet' ? 'true' : 'false'}
            aria-pressed={visualStyle === 'sheet'}
          >
            图纸纸墨
          </button>
        </div>
      </div>

      <div>
        <div className="caps mb-1.5">明暗模式</div>
        <div className="bl-appearance-segment">
          <button
            type="button"
            onClick={() => setTheme('light')}
            className="bl-appearance-option inline-flex items-center justify-center gap-1.5"
            data-active={theme === 'light' ? 'true' : 'false'}
            aria-pressed={theme === 'light'}
          >
            <Sun size={13} />
            <span>浅色</span>
          </button>
          <button
            type="button"
            onClick={() => setTheme('dark')}
            className="bl-appearance-option inline-flex items-center justify-center gap-1.5"
            data-active={theme === 'dark' ? 'true' : 'false'}
            aria-pressed={theme === 'dark'}
          >
            <Moon size={13} />
            <span>深色</span>
          </button>
        </div>
      </div>

      {isHarnessPage && <DshSwitchStyleQuickRow />}
    </div>
  );
};

export const AppearanceMenu: React.FC = () => {
  const theme = useUiStore((s) => s.theme);
  const visualStyle = useUiStore((s) => s.visualStyle);

  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const styleLabel = visualStyle === 'glass' ? '液态玻璃' : '图纸纸墨';
  const themeLabel = theme === 'light' ? '浅色' : '深色';

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="bl-pill-action bl-icon-pill inline-flex items-center justify-center shrink-0"
        aria-label="外观与主题"
        aria-expanded={open}
        aria-haspopup="menu"
        data-testid="appearance-trigger"
        title={`外观设置：${styleLabel} · ${themeLabel}`}
      >
        <Palette size={15} />
      </button>

      {open && (
        <div
          className="bl-popover absolute right-0 top-full mt-1.5 w-60 max-w-[calc(100vw-24px)] p-3.5 text-xs z-50"
          role="menu"
          aria-label="外观与主题设置"
        >
          <AppearanceControls />
        </div>
      )}
    </div>
  );
};
