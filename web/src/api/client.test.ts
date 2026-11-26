import { afterEach, describe, expect, it, vi } from 'vitest';
import { request } from './client';

describe('api/client request()', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('解析正常 JSON 响应并附带默认 Content-Type', async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = mockFetch as unknown as typeof fetch;

    const result = await request<{ ok: boolean }>('/api/health');
    expect(result).toEqual({ ok: true });
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/health',
      expect.objectContaining({
        headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
      }),
    );
  });

  it('非 2xx 时优先抛出响应 JSON 中的中文 error', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: '仓库路径不存在' }), { status: 400 }),
    ) as unknown as typeof fetch;

    await expect(request('/api/repo/select')).rejects.toThrow('仓库路径不存在');
  });

  it('非 2xx 且非 JSON 响应时回退到纯文本或中文状态码提示', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response('', { status: 502 }),
    ) as unknown as typeof fetch;

    await expect(request('/api/repo/tree')).rejects.toThrow('请求失败 (502)');
  });
});
