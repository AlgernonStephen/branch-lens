import type {
  AnnotationResult,
  ResponsiveMatrixRequest,
  ResponsiveMatrixResult,
} from '../types';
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

  runResponsiveMatrix: (payload: ResponsiveMatrixRequest) =>
    request<ResponsiveMatrixResult>('/api/annotate/matrix', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
