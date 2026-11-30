import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAppBasePrefix, request, resolveApiUrl } from './client';

describe('api/client request() 与子路径前缀解析', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (typeof window !== 'undefined') {
      window.history.replaceState({}, '', '/');
    }
    vi.restoreAllMocks();
  });

  it('getAppBasePrefix 与 resolveApiUrl 准确处理根路径、/branch-lens/、带前缀反代、幂等防重拼与绝对 URL', () => {
    expect(getAppBasePrefix('/')).toBe('');
    expect(getAppBasePrefix('/foo/bar')).toBe('');
    expect(getAppBasePrefix('/branch-lens')).toBe('/branch-lens');
    expect(getAppBasePrefix('/branch-lens/')).toBe('/branch-lens');
    expect(getAppBasePrefix('/branch-lens/index.html')).toBe('/branch-lens');
    expect(getAppBasePrefix('/ui/branch-lens/')).toBe('/ui/branch-lens');
    expect(getAppBasePrefix('/ui/branch-lens/sub')).toBe('/ui/branch-lens');
    expect(getAppBasePrefix('/branch-lens-other/')).toBe('');

    expect(resolveApiUrl('/api/health', '/')).toBe('/api/health');
    expect(resolveApiUrl('/api/health', '/branch-lens/')).toBe('/branch-lens/api/health');
    expect(resolveApiUrl('/api/assets/abc/img.png', '/branch-lens/')).toBe(
      '/branch-lens/api/assets/abc/img.png',
    );
    expect(resolveApiUrl('/api/events', '/ui/branch-lens/')).toBe('/ui/branch-lens/api/events');

    // 已带前缀绝不重复拼接
    expect(resolveApiUrl('/branch-lens/api/health', '/branch-lens/')).toBe('/branch-lens/api/health');
    expect(resolveApiUrl('/ui/branch-lens/api/assets/a.png', '/ui/branch-lens/')).toBe(
      '/ui/branch-lens/api/assets/a.png',
    );

    // 绝对 URL / data / blob / 非 /api 路径原样透传
    expect(resolveApiUrl('https://example.com/api/health', '/branch-lens/')).toBe(
      'https://example.com/api/health',
    );
    expect(resolveApiUrl('http://127.0.0.1:4950/api/health', '/branch-lens/')).toBe(
      'http://127.0.0.1:4950/api/health',
    );
    expect(resolveApiUrl('data:image/png;base64,abc', '/branch-lens/')).toBe(
      'data:image/png;base64,abc',
    );
    expect(resolveApiUrl('blob:http://127.0.0.1/1', '/branch-lens/')).toBe(
      'blob:http://127.0.0.1/1',
    );
    expect(resolveApiUrl('/assets/app.js', '/branch-lens/')).toBe('/assets/app.js');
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

  it('BL-QA-28: 非 JSON 的 HTML 网关页、英文堆栈与英文错误回退为清晰简体中文文案，同时保留合法中文纯文本', async () => {
    // 1. 网关 502 HTML 页面不原样透出
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response('<html><body><h1>502 Bad Gateway</h1></body></html>', { status: 502 }),
    ) as unknown as typeof fetch;
    await expect(request('/api/repo/tree')).rejects.toThrow('服务暂时不可用（HTTP 502），请稍后重试');

    // 2. 服务端英文堆栈不透出给 UI
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response('TypeError: Cannot read properties of undefined\n    at handler (/app/server.js:42:10)', {
        status: 500,
      }),
    ) as unknown as typeof fetch;
    await expect(request('/api/repo/tree')).rejects.toThrow('服务暂时不可用（HTTP 500），请稍后重试');

    // 3. 4xx 纯英文文本（如 Express Cannot POST）回退清晰中文
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response('Cannot POST /api/unknown', { status: 404 }),
    ) as unknown as typeof fetch;
    await expect(request('/api/unknown')).rejects.toThrow('请求处理失败（HTTP 404），请稍后重试');

    // 4. 合法简体中文纯文本原样保留
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response('当前分支尚未初始化，请先创建首次提交', { status: 400 }),
    ) as unknown as typeof fetch;
    await expect(request('/api/repo/select')).rejects.toThrow('当前分支尚未初始化，请先创建首次提交');
  });
});
