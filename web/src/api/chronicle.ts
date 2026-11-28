import type { AgentChronicleInput, ProjectChronicle, StoredAgentChronicle } from '../types';
import { request } from './client';

export const chronicleApi = {
  getProjectChronicle: (refresh = false) =>
    request<ProjectChronicle>(`/api/repo/chronicle${refresh ? '?refresh=1' : ''}`),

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
