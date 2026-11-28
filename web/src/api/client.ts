export class ApiError extends Error {
  readonly status: number;
  readonly data: Record<string, unknown> | null;

  constructor(message: string, status: number, data: Record<string, unknown> | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

const APP_BASE_PREFIX_RE = /^(.*\/branch-lens)(?:\/.*)?$/;
const ABSOLUTE_OR_SCHEME_URL_RE = /^(?:https?:|data:|blob:|\/\/)/i;

/**
 * 解析当前页面挂载的同源子路径前缀（如 `/branch-lens` 或 `/ui/branch-lens`）；
 * 根路径 `/` 下返回空字符串 `''`。
 */
export function getAppBasePrefix(
  pathname: string = typeof window !== 'undefined' ? window.location.pathname : '',
): string {
  if (!pathname) return '';
  const match = APP_BASE_PREFIX_RE.exec(pathname);
  return match ? match[1] : '';
}

/**
 * 将 `/api/...` 路径自动拼接当前挂载前缀（幂等，不重复拼接）；
 * 绝对 URL（http/https/data/blob）或非 `/api/` 路径原样返回。
 */
export function resolveApiUrl(url: string, pathname?: string): string {
  if (!url || ABSOLUTE_OR_SCHEME_URL_RE.test(url)) return url;
  const prefix = getAppBasePrefix(pathname);
  if (!prefix) return url;
  if (url === `${prefix}/api` || url.startsWith(`${prefix}/api/`)) {
    return url;
  }
  if (url === '/api' || url.startsWith('/api/')) {
    return `${prefix}${url}`;
  }
  return url;
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(resolveApiUrl(url), {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    const obj = data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
    const msg =
      (obj && typeof obj.error === 'string' && obj.error ? obj.error : null) ||
      `请求失败 (${res.status})`;
    throw new ApiError(msg, res.status, obj);
  }
  return data as T;
}
