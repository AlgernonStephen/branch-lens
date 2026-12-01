import type {
  DesktopInfoResponse,
  DesktopUpdateCheckResponse,
  DesktopUpdateStatus,
} from '../types';
import { request } from './client';

export interface DesktopUpdateInstallPayload {
  downloadUrl?: string;
  sha256?: string;
  latestVersion?: string;
  releaseUrl?: string;
}

export const desktopApi = {
  getDesktopInfo: () => request<DesktopInfoResponse>('/api/desktop/info'),

  pickDesktopFolder: () =>
    request<{ ok: true; path: string | null }>('/api/desktop/pick-folder', {
      method: 'POST',
    }),

  openDesktopDataDir: () =>
    request<{ ok: true; path: string }>('/api/desktop/open-data-dir', {
      method: 'POST',
    }),

  checkDesktopUpdate: () => request<DesktopUpdateCheckResponse>('/api/desktop/update/check'),

  installDesktopUpdate: (payload?: DesktopUpdateInstallPayload) =>
    request<DesktopUpdateStatus>('/api/desktop/update/install', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),

  getDesktopUpdateStatus: () => request<DesktopUpdateStatus>('/api/desktop/update/status'),
};
