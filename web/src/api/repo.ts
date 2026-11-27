import type {
  BranchDiffResponse,
  CompareTargetsResponse,
  DiffExplanationResult,
  PickedElement,
  RepoSessionData,
  RepoTreeResponse,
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
};
