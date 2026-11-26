import { analysisApi } from './analysis';
import { annotateApi } from './annotate';
import { configApi } from './config';
import { instancesApi } from './instances';
import { repoApi } from './repo';
import { snapshotsApi } from './snapshots';

export { request } from './client';
export { subscribeEvents } from './events';
export { analysisApi, annotateApi, configApi, instancesApi, repoApi, snapshotsApi };

export const api = {
  ...configApi,
  ...repoApi,
  ...instancesApi,
  ...annotateApi,
  ...snapshotsApi,
  ...analysisApi,
};
