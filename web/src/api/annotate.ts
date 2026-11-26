import type { AnnotationResult } from '../types';
import { request } from './client';

export const annotateApi = {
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
};
