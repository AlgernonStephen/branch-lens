import React, { useEffect, useRef } from 'react';

interface AmbientBackdropProps {
  active: boolean;
  /** 静态模式（如开发历程画布页）：保留同色系光团与点阵视觉，停止鼠标视差 rAF 与无限模糊动画 */
  staticMode?: boolean;
}

/**
 * 苹果官网 / visionOS 风格低饱和柔光流体背景：
 * - 预烘焙柔边径向渐变光团（零实时 filter: blur 模糊重绘，零空闲 GPU 动画空转）
 * - 仅在指针移动时按需唤醒阻尼 rAF 视差偏移，收敛至目标位置后自动休眠
 * - 页面隐藏（visibilitychange）、非 glass 主题、静态模式或 prefers-reduced-motion 时零 rAF 运行
 */
export const AmbientBackdrop: React.FC<AmbientBackdropProps> = ({
  active,
  staticMode = false,
}) => {
  const parallaxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const clearTransform = () => {
      if (parallaxRef.current) {
        parallaxRef.current.style.transform = '';
        parallaxRef.current.style.willChange = '';
      }
    };

    if (!active || staticMode) {
      clearTransform();
      return;
    }

    const mediaQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    let reducedMotion = mediaQuery?.matches ?? false;

    const isMotionBlocked = () => {
      if (reducedMotion || document.hidden) return true;
      const styleAttr = document.documentElement?.getAttribute('data-style');
      return styleAttr !== null && styleAttr !== 'glass';
    };

    let raf = 0;
    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;
    const EPSILON = 0.15;
    const DAMPING = 0.065;

    const stopRaf = () => {
      if (raf !== 0) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (parallaxRef.current) {
        parallaxRef.current.style.willChange = '';
      }
    };

    const tick = () => {
      raf = 0;
      if (isMotionBlocked()) {
        stopRaf();
        return;
      }
      const dx = targetX - curX;
      const dy = targetY - curY;
      if (Math.abs(dx) < EPSILON && Math.abs(dy) < EPSILON) {
        curX = targetX;
        curY = targetY;
        if (parallaxRef.current) {
          parallaxRef.current.style.transform = `translate3d(${curX.toFixed(2)}px, ${curY.toFixed(2)}px, 0)`;
          parallaxRef.current.style.willChange = '';
        }
        return;
      }
      curX += dx * DAMPING;
      curY += dy * DAMPING;
      if (parallaxRef.current) {
        parallaxRef.current.style.transform = `translate3d(${curX.toFixed(2)}px, ${curY.toFixed(2)}px, 0)`;
      }
      raf = requestAnimationFrame(tick);
    };

    const startRaf = () => {
      if (raf !== 0 || isMotionBlocked()) return;
      if (parallaxRef.current) {
        parallaxRef.current.style.willChange = 'transform';
      }
      raf = requestAnimationFrame(tick);
    };

    const onMove = (e: MouseEvent) => {
      if (isMotionBlocked()) return;
      const width = window.innerWidth || 1;
      const height = window.innerHeight || 1;
      const nx = (e.clientX / width - 0.5) * 2;
      const ny = (e.clientY / height - 0.5) * 2;
      targetX = nx * 26;
      targetY = ny * 22;
      if (Math.abs(targetX - curX) >= EPSILON || Math.abs(targetY - curY) >= EPSILON) {
        startRaf();
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopRaf();
      }
    };

    const onMotionChange = (event: MediaQueryListEvent) => {
      reducedMotion = event.matches;
      if (reducedMotion) {
        stopRaf();
        clearTransform();
      }
    };

    if (reducedMotion) {
      clearTransform();
    }

    window.addEventListener('mousemove', onMove, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    mediaQuery?.addEventListener?.('change', onMotionChange);

    return () => {
      window.removeEventListener('mousemove', onMove);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      mediaQuery?.removeEventListener?.('change', onMotionChange);
      stopRaf();
    };
  }, [active, staticMode]);

  if (!active) return null;

  return (
    <div
      aria-hidden="true"
      data-static={staticMode ? 'true' : 'false'}
      className="bl-ambient-backdrop pointer-events-none fixed inset-0 overflow-hidden z-0 select-none"
    >
      {/* 视差柔光云团层（仅在鼠标视差插值期间按需启用 will-change） */}
      <div ref={parallaxRef} className="absolute -inset-16">
        <div className="bl-orb bl-orb-1" />
        <div className="bl-orb bl-orb-2" />
        <div className="bl-orb bl-orb-3" />
        <div className="bl-orb bl-orb-4" />
      </div>

      {/* 极淡的柔光高光丝带（无 blur 的多层椭圆柔边渐变） */}
      <div className="bl-light-sheen" />

      {/* 细腻空间微点阵，中心清晰、四周渐隐 */}
      <div className="bl-spatial-dots" />
    </div>
  );
};
