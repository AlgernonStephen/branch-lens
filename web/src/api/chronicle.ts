import type {
  AgentChronicleInput,
  ChronicleGranularity,
  ProjectChronicle,
  StoredAgentChronicle,
} from '../types';
import { request } from './client';

export const chronicleApi = {
  getProjectChronicle: (refresh = false, granularity: ChronicleGranularity = 'branch') => {
    const params = new URLSearchParams();
    params.set('granularity', granularity);
    if (refresh) params.set('refresh', '1');
    return request<ProjectChronicle>(`/api/repo/chronicle?${params.toString()}`);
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
