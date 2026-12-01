import type {
  BranchDeletePlan,
  BranchDeleteRequest,
  BranchDeleteResult,
  BranchUndoDeleteResult,
  StaleBranchItem,
} from '../types';
import { request } from './client';

export const branchesApi = {
  getDeletePlan: (ref: string, signal?: AbortSignal) =>
    request<BranchDeletePlan>(
      `/api/branches/${encodeURIComponent(ref)}/delete-plan`,
      signal ? { signal } : undefined,
    ),

  deleteBranch: (body: BranchDeleteRequest) =>
    request<BranchDeleteResult>('/api/branches/delete', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  undoBranchDelete: (undoToken: string) =>
    request<BranchUndoDeleteResult>('/api/branches/undo-delete', {
      method: 'POST',
      body: JSON.stringify({ undoToken }),
    }),

  getStaleBranches: (params?: { days?: number; behind?: number }, signal?: AbortSignal) => {
    const qs = new URLSearchParams();
    if (params?.days !== undefined) qs.set('days', String(params.days));
    if (params?.behind !== undefined) qs.set('behind', String(params.behind));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<StaleBranchItem[]>(`/api/branches/stale${suffix}`, signal ? { signal } : undefined);
  },
};
