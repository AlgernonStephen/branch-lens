import { describe, expect, it } from 'vitest';
import { sanitizeMarkdownUrl } from './sanitizeMarkdownUrl';

describe('BL-P2-01 sanitizeMarkdownUrl 安全协议校验', () => {
  it('允许安全的 http(s)/mailto/锚点与站内相对路径', () => {
    expect(sanitizeMarkdownUrl('https://example.com/docs')).toBe('https://example.com/docs');
    expect(sanitizeMarkdownUrl('http://localhost:3000/test')).toBe('http://localhost:3000/test');
    expect(sanitizeMarkdownUrl('mailto:dev@example.com')).toBe('mailto:dev@example.com');
    expect(sanitizeMarkdownUrl('#section-1')).toBe('#section-1');
    expect(sanitizeMarkdownUrl('/docs/guide')).toBe('/docs/guide');
    expect(sanitizeMarkdownUrl('./local.md')).toBe('./local.md');
    expect(sanitizeMarkdownUrl('../parent.md')).toBe('../parent.md');
  });

  it('拦截协议相对 URL（//、///、/\\）及危险协议（javascript:/data:/vbscript:）', () => {
    expect(sanitizeMarkdownUrl('//evil.example/phish')).toBe('');
    expect(sanitizeMarkdownUrl('///evil.example/phish')).toBe('');
    expect(sanitizeMarkdownUrl('/\\evil.example/phish')).toBe('');
    expect(sanitizeMarkdownUrl('/\t/evil.example/phish')).toBe('');
    expect(sanitizeMarkdownUrl('/\n/evil.example/phish')).toBe('');
    expect(sanitizeMarkdownUrl('/\r/evil.example/phish')).toBe('');
    expect(sanitizeMarkdownUrl('/\t\\evil.example/phish')).toBe('');
    expect(sanitizeMarkdownUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeMarkdownUrl('java\tscript:alert(1)')).toBe('');
    expect(sanitizeMarkdownUrl('vbscript:msgbox(1)')).toBe('');
    expect(sanitizeMarkdownUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(sanitizeMarkdownUrl('   ')).toBe('');
  });
});
