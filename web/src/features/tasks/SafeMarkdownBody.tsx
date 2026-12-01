import React from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import { sanitizeMarkdownUrl } from './sanitizeMarkdownUrl';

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

export interface SafeMarkdownBodyProps {
  content: string;
  className?: string;
}

const SafeMarkdownBody: React.FC<SafeMarkdownBodyProps> = React.memo(({ content, className }) => (
  <div data-markdown-ready="true" className={`bl-safe-markdown text-[12px] ${className ?? ''}`}>
    <ReactMarkdown
      skipHtml={false}
      urlTransform={sanitizeMarkdownUrl}
      components={SAFE_MARKDOWN_COMPONENTS}
    >
      {content}
    </ReactMarkdown>
  </div>
));
SafeMarkdownBody.displayName = 'SafeMarkdownBody';

export default SafeMarkdownBody;
