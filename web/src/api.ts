import type {
  AiConfigInput,
  AnnotationResult,
  AppConfigResponse,
  BatchSnapshotItem,
  BranchAnalysis,
  BranchDiffResponse,
  CompareTargetsResponse,
  PreviewInstance,
  RepoOverrideConfig,
  RepoSessionData,
  RepoTreeResponse,
  SseEventPayload,
} from './types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    const msg =
      (data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : null) || `请求失败 (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export const api = {
  getConfig: () => request<AppConfigResponse>('/api/config'),

  updateConfig: (body: { ai?: AiConfigInput; repoConfig?: RepoOverrideConfig }) =>
    request<AppConfigResponse>('/api/config', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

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

  runAnnotation: (payload: {
    baseRef: string;
    targetRef: string;
    route?: string;
    width?: number;
    height?: number;
    forceRefresh?: boolean;
  }) =>
    request<AnnotationResult>('/api/annotate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  batchSnapshots: (payload: {
    refs?: string[];
    route?: string;
    width?: number;
    height?: number;
  }) =>
    request<BatchSnapshotItem[]>('/api/snapshots/batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  analyzeBranches: (payload: { refs?: string[]; forceRefresh?: boolean }) =>
    request<BranchAnalysis[]>('/api/branches/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  testAi: (payload: Partial<AiConfigInput>) =>
    request<{ ok: true; provider: string; model: string; latencyMs: number }>('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

export function subscribeEvents(onEvent: (event: SseEventPayload) => void): () => void {
  let es: EventSource | null = null;
  let closed = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    if (closed) return;
    es = new EventSource('/api/events');
    const types: SseEventPayload['type'][] = [
      'instance:update',
      'instance:log',
      'ai:progress',
      'snapshot:update',
      'analysis:update',
      'repo:update',
    ];
    for (const type of types) {
      es.addEventListener(type, (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data);
          onEvent({ type, data: parsed });
        } catch {
          // ignore malformed event
        }
      });
    }
    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data);
        if (parsed && parsed.type) {
          onEvent(parsed as SseEventPayload);
        }
      } catch {
        // ignore heartbeat
      }
    };
    es.onerror = () => {
      es?.close();
      es = null;
      if (!closed) {
        retryTimer = setTimeout(connect, 2500);
      }
    };
  };

  connect();
  return () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    es?.close();
  };
}
