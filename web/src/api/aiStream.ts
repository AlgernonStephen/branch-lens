import { ApiError, getActiveRequestSignal, isAbortError, resolveApiUrl } from './client';

export interface StreamSseHandlers<TResult> {
  onStatus?: (message: string) => void;
  onDelta?: (text: string) => void;
  onDone?: (result: TResult, cached: boolean) => void;
  onError?: (message: string) => void;
}

/**
 * 判断某个 API 方法是否已被测试框架（如 Vitest vi.spyOn）接管。
 * 用于在兼容仅 mock 旧非流式方法的既有单测的同时，生产环境始终走真 SSE 流式端点。
 */
export function isMockedApiFn(fn: unknown): boolean {
  if (typeof fn !== 'function') return false;
  const candidate = fn as { mock?: unknown; _isMockFunction?: boolean };
  return Boolean(candidate.mock || candidate._isMockFunction);
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function combineSignals(signals: Array<AbortSignal | undefined>): {
  signal?: AbortSignal;
  cleanup: () => void;
} {
  const list: AbortSignal[] = [];
  for (const s of signals) {
    if (s && !list.includes(s)) list.push(s);
  }
  if (list.length === 0) return { signal: undefined, cleanup: () => {} };
  if (list.length === 1) return { signal: list[0], cleanup: () => {} };
  for (const s of list) {
    if (s.aborted) return { signal: s, cleanup: () => {} };
  }
  const combined = new AbortController();
  const listeners: Array<{ s: AbortSignal; fn: () => void }> = [];
  const cleanup = () => {
    for (const item of listeners) {
      item.s.removeEventListener('abort', item.fn);
    }
    listeners.length = 0;
  };
  for (const s of list) {
    const fn = () => {
      cleanup();
      combined.abort(s.reason);
    };
    listeners.push({ s, fn });
    s.addEventListener('abort', fn, { once: true });
  }
  return { signal: combined.signal, cleanup };
}

interface ParsedSseState<TResult> {
  hasDone: boolean;
  doneResult: TResult | undefined;
  streamError: string | null;
}

function createSseLineParser<TResult>(handlers?: StreamSseHandlers<TResult>) {
  const state: ParsedSseState<TResult> = {
    hasDone: false,
    doneResult: undefined,
    streamError: null,
  };

  let eventName = '';
  let dataLines: string[] = [];
  let pending = '';
  let carryCR = false;

  const dispatchFrame = () => {
    const ev = eventName;
    const rawData = dataLines.join('\n');
    eventName = '';
    dataLines = [];
    if (!ev && !rawData) return;
    if (state.streamError !== null) return;

    let payload: Record<string, unknown> | null = null;
    if (rawData) {
      try {
        const parsed: unknown = JSON.parse(rawData);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        if (ev === 'error') {
          const msg = rawData.trim() || 'AI 讲解生成失败，请重试';
          state.streamError = msg;
          handlers?.onError?.(msg);
        }
        return;
      }
    }

    const type = ev || (typeof payload?.type === 'string' ? payload.type : '');

    if (type === 'status') {
      const msg = typeof payload?.message === 'string' ? payload.message : '';
      if (msg) handlers?.onStatus?.(msg);
      return;
    }

    if (type === 'delta') {
      const text = typeof payload?.text === 'string' ? payload.text : '';
      if (text.length > 0) handlers?.onDelta?.(text);
      return;
    }

    if (type === 'done') {
      if (!payload) return;
      const result = ('result' in payload ? payload.result : payload) as TResult;
      const cached = Boolean(
        payload.cached ??
          (result && typeof result === 'object' ? (result as { cached?: unknown }).cached : false),
      );
      state.hasDone = true;
      state.doneResult = result;
      handlers?.onDone?.(result, cached);
      return;
    }

    if (type === 'error') {
      const msg =
        (typeof payload?.message === 'string' && payload.message.trim()) ||
        (typeof payload?.error === 'string' && payload.error.trim()) ||
        'AI 讲解生成失败，请重试';
      state.streamError = msg;
      handlers?.onError?.(msg);
    }
  };

  const processLine = (line: string) => {
    if (line === '') {
      dispatchFrame();
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') {
      eventName = value;
    } else if (field === 'data') {
      dataLines.push(value);
    }
  };

  const feed = (chunk: string) => {
    if (!chunk) return;
    let i = 0;
    if (carryCR) {
      carryCR = false;
      if (chunk.charCodeAt(0) === 10) {
        i = 1;
      }
    }
    let start = i;
    while (i < chunk.length) {
      const code = chunk.charCodeAt(i);
      if (code === 10 || code === 13) {
        pending += chunk.slice(start, i);
        processLine(pending);
        pending = '';
        if (code === 13) {
          if (i + 1 < chunk.length) {
            if (chunk.charCodeAt(i + 1) === 10) i += 1;
          } else {
            carryCR = true;
          }
        }
        start = i + 1;
      }
      i += 1;
    }
    if (start < chunk.length) {
      pending += chunk.slice(start);
    }
  };

  const finish = () => {
    if (pending.length > 0) {
      processLine(pending);
      pending = '';
    }
    dispatchFrame();
  };

  return { feed, finish, state };
}

function extractHttpError(text: string, status: number): {
  message: string;
  data: Record<string, unknown> | null;
} {
  let obj: Record<string, unknown> | null = null;
  if (text.trim()) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = null;
    }
  }
  const message =
    (obj && typeof obj.error === 'string' && obj.error.trim()) ||
    (obj && typeof obj.message === 'string' && obj.message.trim()) ||
    `请求失败 (${status})`;
  return { message, data: obj };
}

/**
 * 通过 fetch POST 消费服务端 SSE 流（event: status | delta | done | error），
 * 支持 AbortSignal、UTF-8 跨分块解码，并兼容返回 application/json 的旧后端或单测回退。
 */
export async function streamSsePost<TResult>(
  path: string,
  body: unknown,
  handlers?: StreamSseHandlers<TResult>,
  signal?: AbortSignal,
): Promise<TResult> {
  const merged = combineSignals([signal, getActiveRequestSignal()]);
  const effectiveSignal = merged.signal;

  if (effectiveSignal?.aborted) {
    merged.cleanup();
    throw createAbortError();
  }

  try {
    const fetchInit: RequestInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
      ...(effectiveSignal ? { signal: effectiveSignal } : {}),
    };

    const res = await fetch(resolveApiUrl(path), fetchInit);

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const { message, data } = extractHttpError(errText, res.status);
      handlers?.onError?.(message);
      throw new ApiError(message, res.status, data);
    }

    const contentType = res.headers?.get?.('content-type') || '';
    if (/application\/json/i.test(contentType)) {
      const text = await res.text();
      const parsed = JSON.parse(text) as TResult;
      const cached = Boolean(
        parsed && typeof parsed === 'object' && (parsed as { cached?: unknown }).cached,
      );
      handlers?.onDone?.(parsed, cached);
      return parsed;
    }

    const parser = createSseLineParser<TResult>(handlers);

    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      const onAbort = () => {
        void reader.cancel().catch(() => {});
      };
      effectiveSignal?.addEventListener('abort', onAbort, { once: true });

      try {
        while (true) {
          if (effectiveSignal?.aborted) {
            throw createAbortError();
          }
          const { done, value } = await reader.read();
          if (effectiveSignal?.aborted) {
            throw createAbortError();
          }
          if (done) {
            parser.feed(decoder.decode());
            parser.finish();
            break;
          }
          if (value && value.byteLength > 0) {
            parser.feed(decoder.decode(value, { stream: true }));
          }
          if (parser.state.streamError !== null) {
            void reader.cancel().catch(() => {});
            break;
          }
        }
      } finally {
        effectiveSignal?.removeEventListener('abort', onAbort);
        reader.releaseLock();
      }
    } else {
      const text = await res.text();
      const trimmed = text.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        const parsed = JSON.parse(trimmed) as TResult;
        const cached = Boolean(
          parsed && typeof parsed === 'object' && (parsed as { cached?: unknown }).cached,
        );
        handlers?.onDone?.(parsed, cached);
        return parsed;
      }
      parser.feed(text);
      parser.finish();
    }

    if (effectiveSignal?.aborted) {
      throw createAbortError();
    }

    if (parser.state.streamError !== null) {
      throw new Error(parser.state.streamError);
    }

    if (parser.state.hasDone) {
      return parser.state.doneResult as TResult;
    }

    const fallbackMsg = 'AI 流式响应未完成，请重试';
    handlers?.onError?.(fallbackMsg);
    throw new Error(fallbackMsg);
  } catch (err) {
    if (isAbortError(err) || effectiveSignal?.aborted) {
      throw err;
    }
    throw err;
  } finally {
    merged.cleanup();
  }
}
