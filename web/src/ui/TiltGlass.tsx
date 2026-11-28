import React, { useRef, useState } from 'react';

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
 * - 光标移入时平滑计算 3D 透视微倾角（rotateX / rotateY）与微抬升
 * - 实时在玻璃表面渲染一束柔和跟随光标的镜面高光折射斑（Specular Glare）
 * - 光标移出时按苹果阻尼曲线丝滑复位；在「图纸风」下完全退化为普通无动效容器
 */
export const TiltGlass: React.FC<TiltGlassProps> = ({
  enabled,
  className = '',
  maxTilt = 4.2,
  children,
  ...dataAttrs
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);

  const handleMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!enabled || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width;
    const py = (e.clientY - rect.top) / rect.height;
    const rx = (0.5 - py) * maxTilt * 2;
    const ry = (px - 0.5) * maxTilt * 2;
    ref.current.style.setProperty('--rx', `${rx.toFixed(2)}deg`);
    ref.current.style.setProperty('--ry', `${ry.toFixed(2)}deg`);
    ref.current.style.setProperty('--gx', `${(px * 100).toFixed(1)}%`);
    ref.current.style.setProperty('--gy', `${(py * 100).toFixed(1)}%`);
  };

  const handleEnter = () => {
    if (!enabled) return;
    setHovered(true);
  };

  const handleLeave = () => {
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
