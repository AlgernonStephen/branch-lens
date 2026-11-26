import React from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';

/**
 * 严格 URL 消毒器：仅允许安全的网络/邮件/锚点/相对路径协议，
 * 显式阻断 `javascript:`、`vbscript:`、`data:` 等任意危险协议。
 */
export function sanitizeMarkdownUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  // 移除 ASCII 控制字符与空白后再检查协议前缀，防止 `java\tscript:` 绕过
  // eslint-disable-next-line no-control-regex
  const normalized = trimmed.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (
    normalized.startsWith('http://') ||
    normalized.startsWith('https://') ||
    normalized.startsWith('mailto:') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    return trimmed;
  }
  return '';
}

const SAFE_MARKDOWN_COMPONENTS: Components = {
  a: ({ href, children }) => {
    const safeHref = typeof href === 'string' ? sanitizeMarkdownUrl(href) : '';
    if (!safeHref) {
      return (
        <span
          className="underline decoration-dotted"
          style={{ color: 'var(--muted)' }}
          title="已拦截不安全链接"
        >
          {children}
        </span>
      );
    }
    return (
      <a
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2"
        style={{ color: 'var(--accent)' }}
      >
        {children}
      </a>
    );
  },
  // 禁止通过 Markdown 渲染任意外链或内联 <img>，防止加载追踪像素或触发事件处理器
  img: ({ alt }) => (
    <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>
      [图片：{alt || '已隐藏'}]
    </span>
  ),
  h1: ({ children }) => <h3 className="text-[13px] font-semibold mt-2.5 mb-1">{children}</h3>,
  h2: ({ children }) => <h4 className="text-[12.5px] font-semibold mt-2 mb-1">{children}</h4>,
  h3: ({ children }) => <h5 className="text-[12px] font-semibold mt-1.5 mb-0.5">{children}</h5>,
  p: ({ children }) => <p className="leading-relaxed my-1 break-words">{children}</p>,
  ul: ({ children }) => <ul className="list-disc pl-4 my-1 space-y-0.5">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal pl-4 my-1 space-y-0.5">{children}</ol>,
  li: ({ children }) => <li className="leading-relaxed break-words">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote
      className="pl-2.5 my-1.5"
      style={{ borderLeft: '2px solid var(--accent)', color: 'var(--muted)' }}
    >
      {children}
    </blockquote>
  ),
  pre: ({ children }) => (
    <pre
      className="mono text-[11px] p-2 rounded-lg overflow-x-auto my-1.5"
      style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
    >
      {children}
    </pre>
  ),
  code: ({ children, className }) => (
    <code
      className={`mono text-[11px] px-1 py-0.5 rounded ${className ?? ''}`}
      style={{ background: 'var(--surface)' }}
    >
      {children}
    </code>
  ),
};

export interface SafeMarkdownProps {
  content: string;
  className?: string;
}

/**
 * 安全的 Markdown 渲染器：
 * - 基于 `react-markdown`（默认不解析原始 HTML，**严禁**引入 `rehype-raw`）；
 * - 所有链接经过 `sanitizeMarkdownUrl` 白名单校验，拦截 `javascript:` / `data:` 等协议。
 */
export const SafeMarkdown: React.FC<SafeMarkdownProps> = ({ content, className }) => {
  if (!content) return null;
  return (
    <div className={`bl-safe-markdown text-[12px] ${className ?? ''}`}>
      <ReactMarkdown
        skipHtml={false}
        urlTransform={sanitizeMarkdownUrl}
        components={SAFE_MARKDOWN_COMPONENTS}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};
