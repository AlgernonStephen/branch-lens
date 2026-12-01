// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './client';
import { streamSsePost } from './aiStream';

function makeSseResponse(chunks: Array<string | Uint8Array>, headers: Record<string, string> = {}): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      }
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      ...headers,
    },
  });
}

describe('REQ-042 aiStream SSE 流式消费工具', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, '', '/');
  });

  it('按顺序解析 status / delta / done 事件，支持任意分块与跨 chunk 多字节 UTF-8 中文', async () => {
    const encoder = new TextEncoder();
    const chineseFrame = encoder.encode(
      'event: status\r\ndata: {"message":"正在整理红框变化…"}\r\n\r\n' +
        'event: delta\ndata: {"text":"{\\"title\\":\\"主标题"}\n\n' +
        'event: delta\ndata: {"text":"调整\\"}"}\n\n' +
        'event: done\ndata: {"result":{"title":"主标题调整"},"cached":false}\n\n',
    );
    // 刻意按 7 字节切碎（切断多字节 UTF-8 汉字与 \r\n 边界）
    const slices: Uint8Array[] = [];
    for (let i = 0; i < chineseFrame.length; i += 7) {
      slices.push(chineseFrame.slice(i, i + 7));
    }

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(makeSseResponse(slices));
    const statuses: string[] = [];
    const deltas: string[] = [];
    let donePayload: { result: { title: string }; cached: boolean } | null = null;

    const result = await streamSsePost<{ title: string }>(
      '/api/repo/spotlight-explain/stream',
      { baseRef: 'main', targetRef: 'feat/ui' },
      {
        onStatus: (m) => statuses.push(m),
        onDelta: (t) => deltas.push(t),
        onDone: (r, cached) => {
          donePayload = { result: r, cached };
        },
      },
    );

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/repo/spotlight-explain/stream',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
      }),
    );
    expect(statuses).toEqual(['正在整理红框变化…']);
    expect(deltas.join('')).toBe('{"title":"主标题调整"}');
    expect(result).toEqual({ title: '主标题调整' });
    expect(donePayload).toEqual({ result: { title: '主标题调整' }, cached: false });
  });

  it('在子路径挂载（/branch-lens）下自动拼接 API 前缀并支持 JSON 回退响应', async () => {
    window.history.replaceState({}, '', '/ui/branch-lens/compare');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ overview: '旧版直接返回 JSON', cached: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const onDone = vi.fn();
    const res = await streamSsePost<{ overview: string; cached: boolean }>(
      '/api/repo/diff-explain/stream',
      { baseRef: 'main', targetRef: 'feat/a' },
      { onDone },
    );

    expect(fetchSpy).toHaveBeenCalledWith('/ui/branch-lens/api/repo/diff-explain/stream', expect.anything());
    expect(res).toEqual({ overview: '旧版直接返回 JSON', cached: true });
    expect(onDone).toHaveBeenCalledWith({ overview: '旧版直接返回 JSON', cached: true }, true);
  });

  it('收到 SSE error 事件或 HTTP 非 2xx 时回调 onError 并抛出错误', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      makeSseResponse([
        'event: status\ndata: {"message":"开始分析"}\n\n',
        'event: error\ndata: {"message":"上游模型响应超时"}\n\n',
      ]),
    );
    const onError = vi.fn();
    await expect(
      streamSsePost('/api/repo/diff-explain/stream', { baseRef: 'main', targetRef: 'feat/a' }, { onError }),
    ).rejects.toThrow('上游模型响应超时');
    expect(onError).toHaveBeenCalledWith('上游模型响应超时');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: '无效的分支名' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const onHttpError = vi.fn();
    await expect(
      streamSsePost('/api/repo/diff-explain/stream', { baseRef: '', targetRef: '' }, { onError: onHttpError }),
    ).rejects.toBeInstanceOf(ApiError);
    expect(onHttpError).toHaveBeenCalledWith('无效的分支名');
  });

  it('支持 AbortSignal 主动取消，取消时不触发 onError 回调', async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(streamCtrl) {
        streamCtrl.enqueue(encoder.encode('event: status\ndata: {"message":"读取中"}\n\n'));
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    );

    const onError = vi.fn();
    const onStatus = vi.fn(() => controller.abort());

    await expect(
      streamSsePost(
        '/api/repo/diff-explain/stream',
        { baseRef: 'main', targetRef: 'feat/a' },
        { onStatus, onError },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(onStatus).toHaveBeenCalledWith('读取中');
    expect(onError).not.toHaveBeenCalled();
  });
});
