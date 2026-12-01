import React, { useEffect, useRef, useState } from 'react';

interface TiltGlassProps {
  enabled: boolean;
  className?: string;
  maxTilt?: number;
  children: React.ReactNode;
  'data-pick'?: string;
  'data-head'?: string;
  'data-card-ref'?: string;
}

/**
 * 苹果 Apple TV / visionOS 风格 3D 追光液态玻璃容器：
 * - 光标移入时缓存元素几何矩形并用 rAF 合帧更新 3D 透视微倾角（rotateX / rotateY）
 * - 实时在玻璃表面渲染一束柔和跟随光标的镜面高光折射斑（Specular Glare）
 * - 光标移出或卸载时取消待执行 rAF 并平滑复位；在「图纸风」下完全退化为普通无动效容器
 */
export const TiltGlass: React.FC<TiltGlassProps> = ({
  enabled,
  className = '',
  maxTilt = 4.2,
  children,
  ...dataAttrs
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const rectRef = useRef<DOMRect | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const rafRef = useRef(0);
  const [hovered, setHovered] = useState(false);

  const cancelPendingRaf = () => {
    if (rafRef.current !== 0) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    pointerRef.current = null;
  };

  useEffect(() => {
    if (!enabled) {
      cancelPendingRaf();
      rectRef.current = null;
      setHovered(false);
      if (ref.current) {
        ref.current.style.removeProperty('--rx');
        ref.current.style.removeProperty('--ry');
        ref.current.style.removeProperty('--gx');
        ref.current.style.removeProperty('--gy');
      }
    }
    return () => {
      cancelPendingRaf();
      rectRef.current = null;
    };
  }, [enabled]);

  const flushTilt = () => {
    rafRef.current = 0;
    const el = ref.current;
    const rect = rectRef.current;
    const pointer = pointerRef.current;
    if (!el || !rect || !pointer || rect.width <= 0 || rect.height <= 0) return;
    const px = (pointer.x - rect.left) / rect.width;
    const py = (pointer.y - rect.top) / rect.height;
    const rx = (0.5 - py) * maxTilt * 2;
    const ry = (px - 0.5) * maxTilt * 2;
    el.style.setProperty('--rx', `${rx.toFixed(2)}deg`);
    el.style.setProperty('--ry', `${ry.toFixed(2)}deg`);
    el.style.setProperty('--gx', `${(px * 100).toFixed(1)}%`);
    el.style.setProperty('--gy', `${(py * 100).toFixed(1)}%`);
  };

  const handleMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!enabled || !ref.current) return;
    if (!rectRef.current) {
      rectRef.current = ref.current.getBoundingClientRect();
    }
    pointerRef.current = { x: e.clientX, y: e.clientY };
    if (rafRef.current === 0) {
      rafRef.current = requestAnimationFrame(flushTilt);
    }
  };

  const handleEnter = () => {
    if (!enabled || !ref.current) return;
    rectRef.current = ref.current.getBoundingClientRect();
    setHovered(true);
  };

  const handleLeave = () => {
    cancelPendingRaf();
    rectRef.current = null;
    if (!enabled || !ref.current) return;
    setHovered(false);
    ref.current.style.setProperty('--rx', '0deg');
    ref.current.style.setProperty('--ry', '0deg');
  };

  return (
    <div
      ref={ref}
      onMouseMove={handleMove}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      data-hovered={hovered ? 'true' : undefined}
      className={`${className} ${enabled ? 'bl-tilt-surface' : ''}`}
      {...dataAttrs}
    >
      {enabled && <div aria-hidden="true" className="bl-specular-glare" />}
      {children}
    </div>
  );
};
