import type { VisualDiffReportRequest, VisualDiffReportResponse } from '../types';
import { request } from './client';

export const reportApi = {
  exportVisualDiffHtml: (body: VisualDiffReportRequest, signal?: AbortSignal) =>
    request<VisualDiffReportResponse>('/api/report/visual-diff-html', {
      method: 'POST',
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    }),
};
