import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { prefetchWorkspaceMode } from '../../app/workspaceLoaders';
import type { VisualStyle, WorkspaceMode } from '../../stores';

const MODES: readonly WorkspaceMode[] = ['tree', 'compare', 'annotate', 'chronicle'];

interface TabMetric {
  left: number;
  width: number;
}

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
  const metricsRef = useRef<Partial<Record<WorkspaceMode, TabMetric>>>({});
  const modeRef = useRef<WorkspaceMode>(mode);
  modeRef.current = mode;

  const [metrics, setMetrics] = useState<Partial<Record<WorkspaceMode, TabMetric>>>({});
  const [gliderAnimate, setGliderAnimate] = useState(false);

  const measureAllTabs = useCallback(() => {
    const next: Partial<Record<WorkspaceMode, TabMetric>> = {};
    let hasAny = false;
    for (const key of MODES) {
      const btn = tabRefs.current[key];
      if (btn && btn.offsetWidth > 0) {
        next[key] = { left: btn.offsetLeft, width: btn.offsetWidth };
        hasAny = true;
      }
    }
    if (!hasAny) return;

    const prev = metricsRef.current;
    let changed = false;
    for (const key of MODES) {
      const a = prev[key];
      const b = next[key];
      if (a?.left !== b?.left || a?.width !== b?.width) {
        changed = true;
        break;
      }
    }
    if (changed) {
      metricsRef.current = next;
      setMetrics(next);
    }
  }, []);

  // 仅在挂载时注册一次 ResizeObserver、window.resize 与字体就绪监听，切 Tab 零拆建零 Forced Reflow
  useLayoutEffect(() => {
    let cancelled = false;
    let rafId = 0;

    measureAllTabs();

    // 下一帧开启平滑弹簧动画，避免首次挂载产生从 0 滑入的残影（未测量到真实宽度时不触发无谓重渲染）
    rafId = requestAnimationFrame(() => {
      if (cancelled) return;
      if (!metricsRef.current[modeRef.current]) {
        measureAllTabs();
      }
      if (metricsRef.current[modeRef.current]) {
        setGliderAnimate(true);
      }
    });

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            measureAllTabs();
          })
        : null;
    if (ro) {
      if (navRef.current) ro.observe(navRef.current);
      for (const key of MODES) {
        const el = tabRefs.current[key];
        if (el) ro.observe(el);
      }
    }

    const handleResize = () => measureAllTabs();
    window.addEventListener('resize', handleResize, { passive: true });

    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) measureAllTabs();
      });
    }

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', handleResize);
    };
  }, [measureAllTabs]);

  // 仅在角标数字或视觉风格改变文字布局时异步重测一次 4 个 Tab 尺寸
  const prevLayoutSigRef = useRef(`${branchTotal}:${annotationCount}:${visualStyle}`);
  useEffect(() => {
    const sig = `${branchTotal}:${annotationCount}:${visualStyle}`;
    if (prevLayoutSigRef.current === sig) return;
    prevLayoutSigRef.current = sig;
    const rafId = requestAnimationFrame(() => {
      measureAllTabs();
    });
    return () => cancelAnimationFrame(rafId);
  }, [branchTotal, annotationCount, visualStyle, measureAllTabs]);

  // 切 Tab 直接消费缓存尺寸；仅极端缓存缺失时才兜底测一次
  useLayoutEffect(() => {
    if (metricsRef.current[mode]) return;
    measureAllTabs();
  }, [mode, measureAllTabs]);

  const activeMetric = metrics[mode];
  const gliderLeft = activeMetric?.left ?? 4;
  const gliderWidth = activeMetric?.width ?? 0;
  const gliderReady = Boolean(activeMetric && activeMetric.width > 0);

  return (
    <nav ref={navRef} className="bl-nav-tabs" role="tablist" aria-label="工作模式">
      <div
        aria-hidden="true"
        className="bl-nav-glider"
        data-animate={gliderAnimate ? 'true' : 'false'}
        style={{
          transform: `translate3d(${gliderLeft}px, 0, 0)`,
          width: `${gliderWidth}px`,
          opacity: gliderReady ? 1 : 0,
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
