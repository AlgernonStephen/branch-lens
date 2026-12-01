import React from 'react';

export interface AmbientBackdropProps {
  active: boolean;
  /** @deprecated 保留向后兼容；全站背景已静态化，不再启动鼠标视差 rAF */
  staticMode?: boolean;
}

/**
 * 苹果官网 / visionOS 风格低饱和柔光静态流体背景（REQ-048）：
 * - 预烘焙多段柔边径向渐变光团 + 柔光丝带 + 空间微点阵（零实时 filter: blur 模糊重绘）
 * - 彻底静态化：零 mousemove 监听、零 requestAnimationFrame、零 will-change 与 translate3d 位移
 * - 保证叠加其上的光学液态玻璃界面无需逐帧重算合成缓存，消除鼠标晃动引发的 GPU 负载
 */
export const AmbientBackdrop: React.FC<AmbientBackdropProps> = ({ active }) => {
  if (!active) return null;

  return (
    <div
      aria-hidden="true"
      data-static="true"
      className="bl-ambient-backdrop pointer-events-none fixed inset-0 overflow-hidden z-0 select-none"
    >
      {/* 静态柔光云团层（保持原视觉构图，零动态位移与 GPU 合成失效） */}
      <div className="absolute -inset-16">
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
