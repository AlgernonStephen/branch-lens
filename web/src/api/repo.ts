import type {
  BranchChangeReport,
  BranchDiffResponse,
  CompareTargetsResponse,
  DiffExplanationResult,
  PickedElement,
  RepoSessionData,
  RepoTreeResponse,
  SpotlightExplainRequest,
  SpotlightExplainResponse,
} from '../types';
import { request } from './client';

export const repoApi = {
  selectRepo: (repoPath: string) =>
    request<RepoTreeResponse>('/api/repo/select', {
      method: 'POST',
      body: JSON.stringify({ repoPath }),
    }),

  getRepoTree: (refresh = false) =>
    request<RepoTreeResponse>(refresh ? '/api/repo/tree?refresh=1' : '/api/repo/tree'),

  getBranchDiff: (baseRef: string, targetRef: string, file?: string) => {
    const params = new URLSearchParams({ base: baseRef, target: targetRef });
    if (file) params.set('file', file);
    return request<BranchDiffResponse>(`/api/repo/diff?${params.toString()}`);
  },

  explainBranchDiff: (payload: {
    baseRef: string;
    targetRef: string;
    forceRefresh?: boolean;
  }) =>
    request<DiffExplanationResult>('/api/repo/diff-explain', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  explainSpotlightDiff: (payload: SpotlightExplainRequest, signal?: AbortSignal) =>
    request<SpotlightExplainResponse>('/api/repo/spotlight-explain', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),

  getCompareTargets: (baseRef: string, targetRef: string) => {
    const params = new URLSearchParams({ base: baseRef, target: targetRef });
    return request<CompareTargetsResponse>(`/api/repo/compare-targets?${params.toString()}`);
  },

  getRepoSession: () =>
    request<{ hasSession: boolean; session: RepoSessionData }>('/api/repo/session'),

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

  sanitizePickedElements: (payload: {
    ref?: string;
    instanceId?: string;
    elements: PickedElement[];
  }) =>
    request<{ elements: PickedElement[] }>('/api/repo/sanitize-picked-elements', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getBranchReports: ((ref?: string) => {
    if (ref) {
      const params = new URLSearchParams({ ref });
      return request<BranchChangeReport | null>(`/api/repo/branch-reports?${params.toString()}`);
    }
    return request<{ reports: BranchChangeReport[] }>('/api/repo/branch-reports');
  }) as {
    (ref: string): Promise<BranchChangeReport | null>;
    (): Promise<{ reports: BranchChangeReport[] }>;
    (ref?: string): Promise<BranchChangeReport | null | { reports: BranchChangeReport[] }>;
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
