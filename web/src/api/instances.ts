import type { PreviewInstance } from '../types';
import { request } from './client';

export const instancesApi = {
  startInstance: (payload: { ref: string; sha?: string; label?: string; waitReady?: boolean }) =>
    request<PreviewInstance>('/api/instances/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  stopInstance: (payload: { ref?: string; all?: boolean }) =>
    request<{ stopped: string[] }>('/api/instances/stop', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getInstances: () => request<Record<string, PreviewInstance>>('/api/instances'),

  cleanWorktrees: () =>
    request<{ cleaned: number }>('/api/worktrees/clean', {
      method: 'POST',
    }),
};
