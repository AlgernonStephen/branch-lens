import React, { useEffect, useRef } from 'react';

interface AmbientBackdropProps {
  active: boolean;
  /** 静态模式（如开发历程画布页）：保留同色系光团与点阵视觉，停止鼠标视差 rAF 与无限模糊动画 */
  staticMode?: boolean;
}

/**
 * 苹果官网 / visionOS 风格低饱和柔光流体背景：
 * - 多层慢速呼吸漂浮的柔光色彩云团（非霓虹，柔和冰蓝/银紫/香槟珠光）
 * - 跟随鼠标产生极其克制的 GPU 3D 视差偏移，让前景液态玻璃实时产生动态折射
 * - 叠加超细微空间点阵肌理，增强纵深与精致度
 */
export const AmbientBackdrop: React.FC<AmbientBackdropProps> = ({
  active,
  staticMode = false,
}) => {
  const parallaxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active || staticMode) {
      if (parallaxRef.current) {
        parallaxRef.current.style.transform = '';
      }
      return;
    }
    let raf = 0;
    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;

    const onMove = (e: MouseEvent) => {
      const nx = (e.clientX / window.innerWidth - 0.5) * 2;
      const ny = (e.clientY / window.innerHeight - 0.5) * 2;
      targetX = nx * 26;
      targetY = ny * 22;
    };

    const tick = () => {
      curX += (targetX - curX) * 0.045;
      curY += (targetY - curY) * 0.045;
      if (parallaxRef.current) {
        parallaxRef.current.style.transform = `translate3d(${curX.toFixed(2)}px, ${curY.toFixed(2)}px, 0)`;
      }
      raf = requestAnimationFrame(tick);
    };

    window.addEventListener('mousemove', onMove, { passive: true });
    raf = requestAnimationFrame(tick);
    return () => {
      window.removeEventListener('mousemove', onMove);
      cancelAnimationFrame(raf);
    };
  }, [active, staticMode]);

  if (!active) return null;

  return (
    <div
      aria-hidden="true"
      data-static={staticMode ? 'true' : 'false'}
      className="bl-ambient-backdrop pointer-events-none fixed inset-0 overflow-hidden z-0 select-none"
    >
      {/* 视差柔光云团层 */}
      <div
        ref={parallaxRef}
        className={staticMode ? 'absolute -inset-16' : 'absolute -inset-16 will-change-transform'}
      >
        <div className="bl-orb bl-orb-1" />
        <div className="bl-orb bl-orb-2" />
        <div className="bl-orb bl-orb-3" />
        <div className="bl-orb bl-orb-4" />
      </div>

      {/* 极淡的柔光高光丝带（模拟苹果发布页的光线漫反射） */}
      <div className="bl-light-sheen" />

      {/* 细腻空间微点阵，中心清晰、四周渐隐 */}
      <div className="bl-spatial-dots" />
    </div>
  );
};
