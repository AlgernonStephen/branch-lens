import type {
  AgentChronicleInput,
  ChronicleGranularity,
  ProjectChronicle,
  StoredAgentChronicle,
} from '../types';
import { request } from './client';

export interface GetProjectChronicleOptions {
  /** 是否在历程接口内嵌返回完整 fullMarkdown（默认 false，追加 omitMarkdown=1 瘦身传输） */
  includeMarkdown?: boolean;
  signal?: AbortSignal;
}

function isAbortSignalLike(value: unknown): value is AbortSignal {
  return Boolean(value && typeof value === 'object' && typeof (value as AbortSignal).aborted === 'boolean');
}

export const chronicleApi = {
  getProjectChronicle: (
    refresh = false,
    granularity: ChronicleGranularity = 'branch',
    options?: GetProjectChronicleOptions | AbortSignal,
  ) => {
    const opts: GetProjectChronicleOptions = isAbortSignalLike(options)
      ? { signal: options }
      : (options ?? {});
    const params = new URLSearchParams();
    params.set('granularity', granularity);
    if (refresh) params.set('refresh', '1');
    if (!opts.includeMarkdown) params.set('omitMarkdown', '1');
    return request<ProjectChronicle>(
      `/api/repo/chronicle?${params.toString()}`,
      opts.signal ? { signal: opts.signal } : undefined,
    );
  },

  getProjectChronicleMarkdown: (
    granularity: ChronicleGranularity = 'branch',
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams();
    params.set('granularity', granularity);
    return request<{ markdown: string }>(
      `/api/repo/chronicle/markdown?${params.toString()}`,
      signal ? { signal } : undefined,
    );
  },

  submitProjectChronicle: (body: AgentChronicleInput) =>
    request<{ ok: boolean; chronicle: StoredAgentChronicle }>('/api/repo/chronicle', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deleteProjectChronicle: () =>
    request<{ ok: boolean; deleted: boolean }>('/api/repo/chronicle', {
      method: 'DELETE',
    }),
};
