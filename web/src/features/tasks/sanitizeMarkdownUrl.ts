/**
 * 严格 URL 消毒器：仅允许安全的网络/邮件/锚点/相对路径协议，
 * 显式阻断 `javascript:`、`vbscript:`、`data:` 等任意危险协议。
 */
export function sanitizeMarkdownUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  // 移除 ASCII 控制字符与空白后再检查协议前缀，防止 `java\tscript:` 与 `/\t/evil.com` 绕过
  // eslint-disable-next-line no-control-regex
  const normalized = trimmed.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  // eslint-disable-next-line no-control-regex
  const hasControlChar = /[\u0000-\u001f\u007f]/.test(trimmed);
  if (
    normalized.startsWith('http://') ||
    normalized.startsWith('https://') ||
    normalized.startsWith('mailto:') ||
    trimmed.startsWith('#') ||
    (!hasControlChar &&
      trimmed.startsWith('/') &&
      !normalized.startsWith('//') &&
      !normalized.startsWith('/\\')) ||
    (!hasControlChar && trimmed.startsWith('./')) ||
    (!hasControlChar && trimmed.startsWith('../'))
  ) {
    return trimmed;
  }
  return '';
}
