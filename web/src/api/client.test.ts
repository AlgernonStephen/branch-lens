import { afterEach, describe, expect, it, vi } from 'vitest';
import { analysisApi } from './analysis';
import { branchesApi } from './branches';
import { chronicleApi } from './chronicle';
import {
  ApiError,
  getAppBasePrefix,
  isAbortError,
  request,
  resolveApiUrl,
  runWithRequestSignal,
} from './client';
import { repoApi } from './repo';
import { traceApi } from './trace';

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

  it('Phase 2: isAbortError 准确识别 AbortError 且不误判普通 Error / ApiError / 超时错误', () => {
    expect(isAbortError(new DOMException('Aborted', 'AbortError'))).toBe(true);
    const customAbort = new Error('cancelled');
    customAbort.name = 'AbortError';
    expect(isAbortError(customAbort)).toBe(true);
    expect(isAbortError({ name: 'AbortError' })).toBe(true);

    expect(isAbortError(new Error('network error'))).toBe(false);
    expect(isAbortError(new ApiError('请求失败', 500))).toBe(false);
    expect(isAbortError(new DOMException('Timeout', 'TimeoutError'))).toBe(false);
    expect(isAbortError(null)).toBe(false);
    expect(isAbortError(undefined)).toBe(false);
    expect(isAbortError('AbortError')).toBe(false);
  });

  it('Phase 2: request() 透传 AbortSignal、支持与 timeoutMs 组合及 runWithRequestSignal 作用域继承', async () => {
    // 1. 显式 signal 取消 -> 抛出 AbortError 且被 isAbortError 识别
    const capturedSignals: Array<AbortSignal | undefined> = [];
    globalThis.fetch = vi.fn((_url, init?: RequestInit) => {
      const sig = init?.signal ?? undefined;
      capturedSignals.push(sig);
      return new Promise<Response>((_resolve, reject) => {
        sig?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    }) as unknown as typeof fetch;

    const ac1 = new AbortController();
    const p1 = request('/api/repo/tree', { signal: ac1.signal });
    expect(capturedSignals[0]).toBe(ac1.signal);
    ac1.abort();
    const err1 = await p1.catch((e) => e);
    expect(isAbortError(err1)).toBe(true);

    // 2. signal + timeoutMs 组合：超时触发中文错误且 isAbortError 为 false
    vi.useFakeTimers();
    try {
      const ac2 = new AbortController();
      const p2 = request('/api/repo/tree', { signal: ac2.signal, timeoutMs: 120 });
      const err2Promise = p2.catch((e) => e);
      await vi.advanceTimersByTimeAsync(150);
      const err2 = await err2Promise;
      expect(err2).toBeInstanceOf(Error);
      expect((err2 as Error).message).toBe('请求超时，请稍后重试');
      expect(isAbortError(err2)).toBe(false);
      expect(ac2.signal.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }

    // 3. runWithRequestSignal 作用域自动注入 signal 到未显式传参的只读 API
    const ac3 = new AbortController();
    const p3 = runWithRequestSignal(ac3.signal, () => repoApi.getRepoTree(false));
    expect(capturedSignals[capturedSignals.length - 1]).toBe(ac3.signal);
    ac3.abort();
    const err3 = await p3.catch((e) => e);
    expect(isAbortError(err3)).toBe(true);
  });

  it('Phase 2: chronicleApi 默认追加 omitMarkdown=1、支持按需拉取 markdown 且只读 API 透传 signal', async () => {
    const mockFetch = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ ok: true, markdown: '# 历程' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = mockFetch as unknown as typeof fetch;

    const ac = new AbortController();

    await chronicleApi.getProjectChronicle(false, 'requirement');
    expect(mockFetch).toHaveBeenLastCalledWith(
      '/api/repo/chronicle?granularity=requirement&omitMarkdown=1',
      expect.any(Object),
    );

    await chronicleApi.getProjectChronicle(true, 'branch', { includeMarkdown: true, signal: ac.signal });
    expect(mockFetch).toHaveBeenLastCalledWith(
      '/api/repo/chronicle?granularity=branch&refresh=1',
      expect.objectContaining({ signal: ac.signal }),
    );

    await chronicleApi.getProjectChronicleMarkdown('commit', ac.signal);
    expect(mockFetch).toHaveBeenLastCalledWith(
      '/api/repo/chronicle/markdown?granularity=commit',
      expect.objectContaining({ signal: ac.signal }),
    );

    await repoApi.getBranchDiff('main', 'feat/a', 'src/App.tsx', ac.signal);
    expect(mockFetch).toHaveBeenLastCalledWith(
      '/api/repo/diff?base=main&target=feat%2Fa&file=src%2FApp.tsx',
      expect.objectContaining({ signal: ac.signal }),
    );

    await repoApi.getCompareTargets('main', 'feat/a', ac.signal);
    expect(mockFetch).toHaveBeenLastCalledWith(
      '/api/repo/compare-targets?base=main&target=feat%2Fa',
      expect.objectContaining({ signal: ac.signal }),
    );

    await traceApi.getChronicleTrace({ source: 'codex', sessionId: 's-1' }, ac.signal);
    expect(mockFetch).toHaveBeenLastCalledWith(
      '/api/repo/chronicle/trace?source=codex&sessionId=s-1',
      expect.objectContaining({ signal: ac.signal }),
    );

    await analysisApi.analyzeBranches({ refs: ['feat/a'] }, ac.signal);
    expect(mockFetch).toHaveBeenLastCalledWith(
      '/api/branches/analyze',
      expect.objectContaining({ method: 'POST', signal: ac.signal }),
    );

    await branchesApi.getDeletePlan('feat/old', ac.signal);
    expect(mockFetch).toHaveBeenLastCalledWith(
      '/api/branches/feat%2Fold/delete-plan',
      expect.objectContaining({ signal: ac.signal }),
    );

    await branchesApi.getStaleBranches({ days: 14 }, ac.signal);
    expect(mockFetch).toHaveBeenLastCalledWith(
      '/api/branches/stale?days=14',
      expect.objectContaining({ signal: ac.signal }),
    );
  });
});
