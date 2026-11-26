import { analysisApi } from './analysis';
import { annotateApi } from './annotate';
import { branchesApi } from './branches';
import { configApi } from './config';
import { instancesApi } from './instances';
import { repoApi } from './repo';
import { snapshotsApi } from './snapshots';
import { tasksApi } from './tasks';

export { ApiError, request } from './client';
export { subscribeEvents } from './events';
export {
  analysisApi,
  annotateApi,
  branchesApi,
  configApi,
  instancesApi,
  repoApi,
  snapshotsApi,
  tasksApi,
};

export const api = {
  ...configApi,
  ...repoApi,
  ...instancesApi,
  ...annotateApi,
  ...snapshotsApi,
  ...analysisApi,
  ...branchesApi,
  ...tasksApi,
};
