import React from 'react';

export interface TiltGlassProps {
  enabled: boolean;
  className?: string;
  /** @deprecated 保留向后兼容；REQ-048 已移除 JS 3D 倾角计算，改为纯 CSS 轻量微悬停 */
  maxTilt?: number;
  children: React.ReactNode;
  'data-pick'?: string;
  'data-head'?: string;
  'data-card-ref'?: string;
}

/**
 * 轻量液态玻璃容器（REQ-048）：
 * - 零 JS 鼠标事件监听、零 getBoundingClientRect、零 requestAnimationFrame、零动态追光重绘
 * - 液态玻璃模式下附加 `.bl-tilt-surface`，由纯 CSS 提供 GPU 轻量微抬升与镜面高光边框增强
 * - 图纸模式下完全退化为普通无动效容器
 */
export const TiltGlass: React.FC<TiltGlassProps> = ({
  enabled,
  className = '',
  maxTilt: _maxTilt,
  children,
  ...dataAttrs
}) => {
  const mergedClassName = enabled
    ? className
      ? `${className} bl-tilt-surface`
      : 'bl-tilt-surface'
    : className;

  return (
    <div className={mergedClassName} {...dataAttrs}>
      {children}
    </div>
  );
};
