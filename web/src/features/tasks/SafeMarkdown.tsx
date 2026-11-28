import React, { Suspense } from 'react';
export { sanitizeMarkdownUrl } from './sanitizeMarkdownUrl';

const LazySafeMarkdownBody = React.lazy(() => import('./SafeMarkdownBody'));

export interface SafeMarkdownProps {
  content: string;
  className?: string;
}

/**
 * 安全的 Markdown 渲染器（通过 React.lazy 按需拆包，不计入主 JS 包体积）：
 * - 底层使用 `react-markdown`（默认不解析原始 HTML，**严禁**引入 `rehype-raw`）；
 * - 所有链接经过 `sanitizeMarkdownUrl` 白名单校验，拦截 `javascript:` / `data:` 等协议。
 */
export const SafeMarkdown: React.FC<SafeMarkdownProps> = ({ content, className }) => {
  if (!content) return null;
  return (
    <Suspense
      fallback={
        <div
          className={`bl-safe-markdown text-[12px] whitespace-pre-wrap break-words ${className ?? ''}`}
          style={{ color: 'var(--muted)' }}
        >
          {content}
        </div>
      }
    >
      <LazySafeMarkdownBody content={content} className={className} />
    </Suspense>
  );
};
