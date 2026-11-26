import type { BranchAnalysis } from '../types';
import { request } from './client';

export const analysisApi = {
  analyzeBranches: (payload: { refs?: string[]; forceRefresh?: boolean }) =>
    request<BranchAnalysis[]>('/api/branches/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
