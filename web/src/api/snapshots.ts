import type { BatchSnapshotItem } from '../types';
import { request } from './client';

export const snapshotsApi = {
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
};
