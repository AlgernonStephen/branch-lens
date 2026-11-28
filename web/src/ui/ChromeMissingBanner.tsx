import React from 'react';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import { useUiStore } from '../stores';

export type ChromeHintContext = 'annotate' | 'matrix' | 'tree';

const HINT_COPY: Record<ChromeHintContext, { title: string; detail: string }> = {
  annotate: {
    title: '未检测到本机 Chrome / Chromium',
    detail: '红框视觉批注依赖无头浏览器截图；你仍可先查看实时双预览与代码差异。',
  },
  matrix: {
    title: '未检测到本机 Chrome / Chromium',
    detail: '响应式断点矩阵依赖无头浏览器批量截图；你仍可先在实时双预览中切换视口查看。',
  },
  tree: {
    title: '未检测到本机 Chrome / Chromium',
    detail: '分支缩略图抓取与红框视觉批注暂不可用；分支图谱、代码差异、AI 解读与实时双预览均可正常使用。',
  },
};

export interface ChromeMissingBannerProps {
  context: ChromeHintContext;
  /** 'card' 用于独立内嵌区域（如分支树顶部、矩阵控制区）；'bar' 用于贴边通栏（如批注工具栏下方） */
  variant?: 'card' | 'bar';
  onOpenEnvGuide?: () => void;
  className?: string;
}

export const ChromeMissingBanner: React.FC<ChromeMissingBannerProps> = ({
  context,
  variant = 'card',
  onOpenEnvGuide,
  className = '',
}) => {
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const copy = HINT_COPY[context];

  const handleOpenGuide = () => {
    if (onOpenEnvGuide) {
      onOpenEnvGuide();
    } else {
      setSettingsOpen(true, 'env');
    }
  };

  return (
    <div
      role="status"
      data-testid="chrome-missing-hint"
      data-chrome-hint-context={context}
      data-inline={variant === 'bar' ? 'bar' : undefined}
      className={`bl-chrome-hint flex items-center justify-between gap-3 flex-wrap text-xs ${
        variant === 'bar' ? 'px-6 py-2 shrink-0' : 'px-3.5 py-2.5'
      } ${className}`}
    >
      <div className="flex items-start sm:items-center gap-2 min-w-0 flex-1">
        <AlertTriangle
          size={14}
          className="shrink-0 mt-0.5 sm:mt-0"
          style={{ color: 'var(--bl-warn-ink)' }}
        />
        <div className="min-w-0 leading-relaxed">
          <span className="font-semibold" style={{ color: 'var(--bl-warn-ink)' }}>
            {copy.title}
          </span>
          <span className="mx-1.5" style={{ color: 'var(--hair-strong)' }}>
            ·
          </span>
          <span style={{ color: 'var(--ink)' }}>{copy.detail}</span>
        </div>
      </div>

      <button
        type="button"
        onClick={handleOpenGuide}
        data-testid="chrome-missing-open-env"
        className="bl-doctor-mini-btn shrink-0"
      >
        <span>前往本机环境查看安装指引</span>
        <ArrowRight size={12} />
      </button>
    </div>
  );
};
