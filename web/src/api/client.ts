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
const HTML_ERROR_RE =
  /^\s*<(?:!doctype|html|head|body|title|h[1-6]|div|p|pre|center)\b|<\/(?:html|body|head|h[1-6]|pre|div)>/i;
const STACK_TRACE_RE =
  /\n\s+at\s+\S+|^(?:(?:Type|Reference|Syntax|Range|URI|Eval)?Error|Unhandled|Traceback|Cannot\s+(?:GET|POST|PUT|PATCH|DELETE))\b/im;
const CJK_RE = /[\u4e00-\u9fff]/;

function formatNonJsonErrorMessage(rawText: string, status: number): string {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return `请求失败 (${status})`;
  }
  const looksTechnicalOrEnglish =
    HTML_ERROR_RE.test(trimmed) || STACK_TRACE_RE.test(trimmed) || !CJK_RE.test(trimmed);
  if (looksTechnicalOrEnglish) {
    return status >= 500
      ? `服务暂时不可用（HTTP ${status}），请稍后重试`
      : `请求处理失败（HTTP ${status}），请稍后重试`;
  }
  return trimmed;
}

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

export interface RequestOptions extends RequestInit {
  /** 可选请求超时（毫秒），将与调用方传入的 AbortSignal 组合 */
  timeoutMs?: number;
}

let activeRequestSignal: AbortSignal | undefined;

/**
 * 读取当前同步调用栈绑定的请求级 AbortSignal（由 store 槽位通过 runWithRequestSignal 注入）。
 */
export function getActiveRequestSignal(): AbortSignal | undefined {
  return activeRequestSignal;
}

/**
 * 在同步调用作用域内绑定槽位级 AbortSignal，使底层 request() 自动继承该取消信号，
 * 同时保持上层 api.* 方法原有调用参数签名 100% 向后兼容。
 */
export function runWithRequestSignal<T>(signal: AbortSignal | undefined, fn: () => T): T {
  const prev = activeRequestSignal;
  activeRequestSignal = signal;
  try {
    return fn();
  } finally {
    activeRequestSignal = prev;
  }
}

/**
 * 判断异常是否由 AbortController 主动取消触发（用于静默忽略过期请求取消，绝不误报错误态）。
 */
export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { name?: unknown; code?: unknown };
  if (candidate.name === 'AbortError') return true;
  if (typeof DOMException !== 'undefined' && err instanceof DOMException && err.code === 20) {
    return true;
  }
  return false;
}

function combineAbortSignals(signals: Array<AbortSignal | null | undefined>): {
  signal?: AbortSignal;
  cleanup: () => void;
} {
  const list: AbortSignal[] = [];
  for (const s of signals) {
    if (s && !list.includes(s)) {
      list.push(s);
    }
  }
  if (list.length === 0) {
    return { signal: undefined, cleanup: () => {} };
  }
  if (list.length === 1) {
    return { signal: list[0], cleanup: () => {} };
  }
  for (const s of list) {
    if (s.aborted) {
      return { signal: s, cleanup: () => {} };
    }
  }
  const combined = new AbortController();
  const listeners: Array<{ signal: AbortSignal; handler: () => void }> = [];
  const cleanup = () => {
    for (const item of listeners) {
      item.signal.removeEventListener('abort', item.handler);
    }
    listeners.length = 0;
  };
  for (const s of list) {
    const handler = () => {
      cleanup();
      combined.abort(s.reason);
    };
    listeners.push({ signal: s, handler });
    s.addEventListener('abort', handler, { once: true });
  }
  return { signal: combined.signal, cleanup };
}

export async function request<T>(url: string, init?: RequestOptions): Promise<T> {
  // 在首个 await 前同步捕获当前作用域信号
  const ambientSignal = activeRequestSignal;
  const { timeoutMs, signal: initSignal, headers, ...restInit } = init ?? {};

  let timeoutController: AbortController | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timeoutController = new AbortController();
    timeoutTimer = setTimeout(() => {
      timedOut = true;
      timeoutController?.abort(new Error(`请求超时 (${timeoutMs}ms)`));
    }, timeoutMs);
  }

  const merged = combineAbortSignals([initSignal, ambientSignal, timeoutController?.signal]);
  const mergedHeaders: HeadersInit =
    headers instanceof Headers || Array.isArray(headers)
      ? headers
      : {
          'Content-Type': 'application/json',
          ...(headers ?? {}),
        };

  try {
    const fetchInit: RequestInit = {
      headers: mergedHeaders,
      ...restInit,
    };
    if (merged.signal) {
      fetchInit.signal = merged.signal;
    }
    const res = await fetch(resolveApiUrl(url), fetchInit);
    const text = await res.text();
    let data: unknown = null;
    let parsedJson = false;
    try {
      if (text) {
        data = JSON.parse(text);
        parsedJson = true;
      }
    } catch {
      data = { error: text };
    }
    if (!res.ok) {
      const obj = data && typeof data === 'object' && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : null;
      const msg = parsedJson
        ? (obj && typeof obj.error === 'string' && obj.error ? obj.error : null) ||
          `请求失败 (${res.status})`
        : formatNonJsonErrorMessage(text, res.status);
      throw new ApiError(msg, res.status, obj);
    }
    return data as T;
  } catch (err) {
    if (timedOut && !initSignal?.aborted && !ambientSignal?.aborted) {
      throw new Error('请求超时，请稍后重试');
    }
    throw err;
  } finally {
    if (timeoutTimer !== undefined) {
      clearTimeout(timeoutTimer);
    }
    merged.cleanup();
  }
}
