import type {
  AiPreloadStatusResponse,
  BranchChangeReport,
  BranchDiffResponse,
  CompareTargetsResponse,
  DepsCacheClearResponse,
  DepsPrewarmStatus,
  DiffExplanationResult,
  PickedElement,
  RepoSessionData,
  RepoTreeResponse,
  SpotlightBatchItemInput,
  SpotlightExplainRequest,
  SpotlightExplainResponse,
} from '../types';
import { streamSsePost, type StreamSseHandlers } from './aiStream';
import { request } from './client';

export type AiPreloadRequest =
  | { kind: 'cancel'; scopeKey?: string; includeForeground?: boolean }
  | { kind: 'diff-explain'; baseRef: string; targetRef: string; scopeKey?: string }
  | {
      kind: 'spotlight-batch';
      baseRef: string;
      targetRef: string;
      route: string;
      spots: SpotlightBatchItemInput[];
      scopeKey?: string;
      priority?: 'background' | 'foreground';
    };

export interface AiPreloadResponse {
  ok: boolean;
  status: 'started' | 'in-flight' | 'cached' | 'skipped' | 'cancelled';
  reason?: string;
  scopeKey?: string;
  totalCount?: number;
  cachedCount?: number;
  cancelled?: number;
}

export const repoApi = {
  selectRepo: (repoPath: string, options?: { prewarmAllBranches?: boolean }) =>
    request<RepoTreeResponse>('/api/repo/select', {
      method: 'POST',
      body: JSON.stringify(
        options?.prewarmAllBranches !== undefined
          ? { repoPath, prewarmAllBranches: options.prewarmAllBranches }
          : { repoPath },
      ),
    }),

  getDepsPrewarmStatus: (signal?: AbortSignal) =>
    request<DepsPrewarmStatus>(
      '/api/repo/deps-prewarm/status',
      signal ? { signal } : undefined,
    ),

  clearDepsCache: () =>
    request<DepsCacheClearResponse>('/api/repo/deps-cache/clear', {
      method: 'POST',
      body: '{}',
    }),

  getRepoTree: (refresh = false, signal?: AbortSignal) =>
    request<RepoTreeResponse>(
      refresh ? '/api/repo/tree?refresh=1' : '/api/repo/tree',
      signal ? { signal } : undefined,
    ),

  getBranchDiff: (baseRef: string, targetRef: string, file?: string, signal?: AbortSignal) => {
    const params = new URLSearchParams({ base: baseRef, target: targetRef });
    if (file) params.set('file', file);
    return request<BranchDiffResponse>(
      `/api/repo/diff?${params.toString()}`,
      signal ? { signal } : undefined,
    );
  },

  explainBranchDiff: (
    payload: {
      baseRef: string;
      targetRef: string;
      forceRefresh?: boolean;
    },
    signal?: AbortSignal,
  ) =>
    request<DiffExplanationResult>('/api/repo/diff-explain', {
      method: 'POST',
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    }),

  streamBranchDiffExplain: (
    payload: {
      baseRef: string;
      targetRef: string;
      forceRefresh?: boolean;
    },
    handlers?: StreamSseHandlers<DiffExplanationResult>,
    signal?: AbortSignal,
  ) =>
    streamSsePost<DiffExplanationResult>(
      '/api/repo/diff-explain/stream',
      payload,
      handlers,
      signal,
    ),

  explainSpotlightDiff: (payload: SpotlightExplainRequest, signal?: AbortSignal) =>
    request<SpotlightExplainResponse>('/api/repo/spotlight-explain', {
      method: 'POST',
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    }),

  streamSpotlightExplain: (
    payload: SpotlightExplainRequest,
    handlers?: StreamSseHandlers<SpotlightExplainResponse>,
    signal?: AbortSignal,
  ) =>
    streamSsePost<SpotlightExplainResponse>(
      '/api/repo/spotlight-explain/stream',
      payload,
      handlers,
      signal,
    ),

  preloadAi: (payload: AiPreloadRequest, signal?: AbortSignal) =>
    request<AiPreloadResponse>('/api/ai/preload', {
      method: 'POST',
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    }),

  getAiPreloadStatus: (
    payload: {
      baseRef: string;
      targetRef: string;
      route?: string;
      spots?: SpotlightBatchItemInput[];
    },
    signal?: AbortSignal,
  ) =>
    request<AiPreloadStatusResponse>('/api/ai/preload/status', {
      method: 'POST',
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    }),

  getCompareTargets: (baseRef: string, targetRef: string, signal?: AbortSignal) => {
    const params = new URLSearchParams({ base: baseRef, target: targetRef });
    return request<CompareTargetsResponse>(
      `/api/repo/compare-targets?${params.toString()}`,
      signal ? { signal } : undefined,
    );
  },

  getRepoSession: (signal?: AbortSignal) =>
    request<{ hasSession: boolean; session: RepoSessionData }>(
      '/api/repo/session',
      signal ? { signal } : undefined,
    ),

  saveRepoSession: (payload: {
    localStorage?: Record<string, string>;
    sessionStorage?: Record<string, string>;
    cookies?: Record<string, string>;
  }) =>
    request<{ hasSession: boolean; session: RepoSessionData }>('/api/repo/session', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  clearRepoSession: () =>
    request<{ hasSession: boolean }>('/api/repo/session', {
      method: 'DELETE',
    }),

  triggerAutoLogin: (ref?: string) =>
    request<{
      ok: true;
      hasSession: boolean;
      capturedCookies: string[];
      capturedStorageKeys: string[];
    }>('/api/repo/session/auto-login', {
      method: 'POST',
      body: JSON.stringify(ref ? { ref } : {}),
    }),

  sanitizePickedElements: (
    payload: {
      ref?: string;
      instanceId?: string;
      elements: PickedElement[];
    },
    signal?: AbortSignal,
  ) =>
    request<{ elements: PickedElement[] }>('/api/repo/sanitize-picked-elements', {
      method: 'POST',
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    }),

  getBranchReports: ((ref?: string, signal?: AbortSignal) => {
    const init = signal ? { signal } : undefined;
    if (ref) {
      const params = new URLSearchParams({ ref });
      return request<BranchChangeReport | null>(`/api/repo/branch-reports?${params.toString()}`, init);
    }
    return request<{ reports: BranchChangeReport[] }>('/api/repo/branch-reports', init);
  }) as {
    (ref: string, signal?: AbortSignal): Promise<BranchChangeReport | null>;
    (ref?: undefined, signal?: AbortSignal): Promise<{ reports: BranchChangeReport[] }>;
    (ref?: string, signal?: AbortSignal): Promise<BranchChangeReport | null | { reports: BranchChangeReport[] }>;
  },

  submitBranchReport: (payload: {
    ref: string;
    baseRef?: string;
    agentName?: string;
    headline?: string;
    markdown?: string;
    [key: string]: unknown;
  }) =>
    request<BranchChangeReport>('/api/repo/branch-reports', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteBranchReport: (ref: string) => {
    const params = new URLSearchParams({ ref });
    return request<{ ok: boolean; deleted?: boolean }>(
      `/api/repo/branch-reports?${params.toString()}`,
      { method: 'DELETE' },
    );
  },
};
