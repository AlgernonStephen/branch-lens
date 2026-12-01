import { analysisApi } from './analysis';
import { annotateApi } from './annotate';
import { branchesApi } from './branches';
import { chronicleApi } from './chronicle';
import { configApi } from './config';
import { instancesApi } from './instances';
import { repoApi } from './repo';
import { reportApi } from './report';
import { snapshotsApi } from './snapshots';
import { tasksApi } from './tasks';
import { traceApi } from './trace';

export { ApiError, getAppBasePrefix, request, resolveApiUrl } from './client';
export { subscribeEvents } from './events';
export type { GetChronicleTraceQuery } from './trace';
export {
  analysisApi,
  annotateApi,
  branchesApi,
  chronicleApi,
  configApi,
  instancesApi,
  repoApi,
  reportApi,
  snapshotsApi,
  tasksApi,
  traceApi,
};

export const api = {
  ...configApi,
  ...repoApi,
  ...reportApi,
  ...chronicleApi,
  ...instancesApi,
  ...annotateApi,
  ...snapshotsApi,
  ...analysisApi,
  ...branchesApi,
  ...tasksApi,
  ...traceApi,
};
