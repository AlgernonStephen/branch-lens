import React, { useLayoutEffect, useRef, useState } from 'react';
import { prefetchWorkspaceMode } from '../../app/WorkspaceViews';
import type { VisualStyle, WorkspaceMode } from '../../stores';

interface ModeTabsProps {
  mode: WorkspaceMode;
  visualStyle: VisualStyle;
  branchTotal: number;
  annotationCount: number;
  onModeChange: (mode: WorkspaceMode) => void;
}

export const ModeTabs: React.FC<ModeTabsProps> = ({
  mode,
  visualStyle,
  branchTotal,
  annotationCount,
  onModeChange,
}) => {
  const navRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<Record<WorkspaceMode, HTMLButtonElement | null>>({
    tree: null,
    compare: null,
    annotate: null,
    chronicle: null,
  });
  const [glider, setGlider] = useState<{ left: number; width: number; ready: boolean }>({
    left: 4,
    width: 0,
    ready: false,
  });
  const [gliderAnimate, setGliderAnimate] = useState(false);

  // 使用 ResizeObserver + 字体就绪监听实时锁定激活 Tab 的精确尺寸，首帧直接落位不闪烁
  useLayoutEffect(() => {
    let rafId = 0;
    const measure = () => {
      const btn = tabRefs.current[mode];
      if (!btn || btn.offsetWidth === 0) return;
      setGlider({ left: btn.offsetLeft, width: btn.offsetWidth, ready: true });
    };

    measure();
    // 下一帧开启平滑弹簧动画，避免首次挂载产生从 0 滑入的残影（未测量到真实宽度时不触发无谓重渲染）
    rafId = requestAnimationFrame(() => {
      const btn = tabRefs.current[mode];
      if (!btn || btn.offsetWidth === 0) return;
      measure();
      setGliderAnimate(true);
    });

    const ro = new ResizeObserver(() => measure());
    if (navRef.current) ro.observe(navRef.current);
    (Object.values(tabRefs.current) as Array<HTMLButtonElement | null>).forEach((el) => {
      if (el) ro.observe(el);
    });

    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => measure());
    }
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [mode, branchTotal, annotationCount, visualStyle]);

  return (
    <nav ref={navRef} className="bl-nav-tabs" role="tablist" aria-label="工作模式">
      <div
        aria-hidden="true"
        className="bl-nav-glider"
        data-animate={gliderAnimate ? 'true' : 'false'}
        style={{
          left: `${glider.left}px`,
          width: `${glider.width}px`,
          opacity: glider.ready ? 1 : 0,
        }}
      />
      <button
        ref={(el) => {
          tabRefs.current.tree = el;
        }}
        type="button"
        role="tab"
        aria-selected={mode === 'tree'}
        onClick={() => onModeChange('tree')}
        className="sheet-tab"
      >
        <span>分支树</span>
        {branchTotal > 0 && (
          <span className="bl-count-badge">
            {visualStyle === 'sheet' ? String(branchTotal).padStart(2, '0') : branchTotal}
          </span>
        )}
      </button>
      <button
        ref={(el) => {
          tabRefs.current.compare = el;
        }}
        type="button"
        role="tab"
        aria-selected={mode === 'compare'}
        onClick={() => onModeChange('compare')}
        onMouseEnter={() => prefetchWorkspaceMode('compare')}
        onFocus={() => prefetchWorkspaceMode('compare')}
        className="sheet-tab"
      >
        <span>实时对比</span>
      </button>
      <button
        ref={(el) => {
          tabRefs.current.annotate = el;
        }}
        type="button"
        role="tab"
        aria-selected={mode === 'annotate'}
        onClick={() => onModeChange('annotate')}
        onMouseEnter={() => prefetchWorkspaceMode('annotate')}
        onFocus={() => prefetchWorkspaceMode('annotate')}
        className="sheet-tab"
      >
        <span>红框批注</span>
        {annotationCount > 0 && (
          <span className="bl-count-badge bl-count-badge-accent">
            {visualStyle === 'sheet' ? String(annotationCount).padStart(2, '0') : annotationCount}
          </span>
        )}
      </button>
      <button
        ref={(el) => {
          tabRefs.current.chronicle = el;
        }}
        type="button"
        role="tab"
        aria-selected={mode === 'chronicle'}
        onClick={() => onModeChange('chronicle')}
        onMouseEnter={() => prefetchWorkspaceMode('chronicle')}
        onFocus={() => prefetchWorkspaceMode('chronicle')}
        className="sheet-tab"
      >
        <span>开发历程</span>
      </button>
    </nav>
  );
};
