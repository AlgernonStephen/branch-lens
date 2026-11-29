import type { ExecutionTraceResponse, TraceSessionsResponse, TraceSource } from '../types';
import { request } from './client';

export interface GetChronicleTraceQuery {
  source?: TraceSource;
  sessionId?: string;
  taskId?: string;
  nodeId?: string;
  turnIndex?: number;
}

export const traceApi = {
  listChronicleTraces: () => request<TraceSessionsResponse>('/api/repo/chronicle/traces'),

  getChronicleTrace: (query: GetChronicleTraceQuery = {}) => {
    const params = new URLSearchParams();
    if (query.source) params.set('source', query.source);
    if (query.sessionId) params.set('sessionId', query.sessionId);
    if (query.taskId) params.set('taskId', query.taskId);
    if (query.nodeId) params.set('nodeId', query.nodeId);
    if (typeof query.turnIndex === 'number' && Number.isFinite(query.turnIndex)) {
      params.set('turnIndex', String(query.turnIndex));
    }
    const qs = params.toString();
    return request<ExecutionTraceResponse>(
      qs ? `/api/repo/chronicle/trace?${qs}` : '/api/repo/chronicle/trace',
    );
  },

  getTaskTrace: (taskId: string) =>
    request<ExecutionTraceResponse>(`/api/tasks/${encodeURIComponent(taskId)}/trace`),
};
