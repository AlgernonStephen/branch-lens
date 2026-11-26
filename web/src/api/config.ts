import type { AgentConfig, AiConfigInput, AppConfigResponse, RepoOverrideConfig } from '../types';
import { request } from './client';

export const configApi = {
  getConfig: () => request<AppConfigResponse>('/api/config'),

  updateConfig: (body: {
    ai?: AiConfigInput;
    repoConfig?: RepoOverrideConfig;
    agent?: Partial<AgentConfig>;
  }) =>
    request<AppConfigResponse>('/api/config', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  testAi: (payload: Partial<AiConfigInput>) =>
    request<{ ok: true; provider: string; model: string; latencyMs: number }>('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
