import type {
  AcceptTaskRequest,
  AcceptTaskResult,
  AgentEventBrief,
  AgentStatusResponse,
  AgentTask,
  ApproveTaskPlanRequest,
  CodexSessionsResponse,
  CreateRaceRequest,
  CreateRaceResponse,
  CreateTaskRequest,
  FollowUpTaskRequest,
  PrDraftRequest,
  PrDraftResult,
  RejectTaskPlanRequest,
} from '../types';
import { request } from './client';

export const tasksApi = {
  getAgentStatus: () => request<AgentStatusResponse>('/api/agent/status'),

  getCodexSessions: (opts?: { projectId?: string; all?: boolean }) => {
    const params = new URLSearchParams();
    if (opts?.projectId) params.set('projectId', opts.projectId);
    if (opts?.all) params.set('all', '1');
    const qs = params.toString();
    return request<CodexSessionsResponse>(`/api/agent/codex-sessions${qs ? `?${qs}` : ''}`);
  },

  listTasks: () => request<AgentTask[]>('/api/tasks'),

  getTask: (id: string) => request<AgentTask>(`/api/tasks/${encodeURIComponent(id)}`),

  createTask: (body: CreateTaskRequest) =>
    request<AgentTask>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  createRace: (body: CreateRaceRequest) =>
    request<CreateRaceResponse>('/api/tasks/race', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  approveTask: (id: string, body: ApproveTaskPlanRequest = {}) =>
    request<AgentTask>(`/api/tasks/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  rejectTaskPlan: (id: string, body: RejectTaskPlanRequest) =>
    request<AgentTask>(`/api/tasks/${encodeURIComponent(id)}/reject-plan`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  followUpTask: (id: string, body: FollowUpTaskRequest) =>
    request<AgentTask>(`/api/tasks/${encodeURIComponent(id)}/follow-up`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  acceptTask: (id: string, body: AcceptTaskRequest = { strategy: 'squash' }) =>
    request<AcceptTaskResult>(`/api/tasks/${encodeURIComponent(id)}/accept`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  rejectTask: (id: string) =>
    request<AgentTask>(`/api/tasks/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
    }),

  cancelTask: (id: string) =>
    request<AgentTask>(`/api/tasks/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    }),

  cleanupTask: (id: string, opts?: { force?: boolean }) =>
    request<AgentTask>(
      `/api/tasks/${encodeURIComponent(id)}/cleanup${opts?.force ? '?force=1' : ''}`,
      { method: 'POST' },
    ),

  getTaskEvents: (id: string) =>
    request<AgentEventBrief[]>(`/api/tasks/${encodeURIComponent(id)}/events`),

  generatePrDraft: (body: PrDraftRequest) =>
    request<PrDraftResult>('/api/pr-draft', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
