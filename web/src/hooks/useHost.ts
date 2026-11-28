import { useEffect, useState } from 'react';
import { useRepoStore } from '../stores';
import { BRANCH_LENS_HOSTS, type BranchLensHost } from '../types';

export interface DesktopVersionInfo {
  appVersion: string;
  coreVersion: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  platform: string;
  arch: string;
  packaged: boolean;
}

export interface DesktopUpdateResult {
  status: 'disabled' | 'checking' | 'available' | 'up-to-date' | 'error';
  message: string;
  latestVersion?: string;
}

export type DesktopMenuAction =
  | { type: 'open-repo'; repoPath: string }
  | { type: 'navigate-mode'; mode: 'tree' | 'compare' | 'annotate' | 'chronicle' }
  | { type: 'open-settings'; tab?: 'ai' | 'repo' | 'agent' | 'env' | 'about' }
  | { type: 'open-task'; taskId: string }
  | { type: 'toggle-theme' }
  | { type: 'check-updates' };

export interface DesktopNotification {
  title: string;
  body: string;
  taskId?: string;
}

export interface BranchLensDesktopBridge {
  readonly platform: string;
  readonly isMac: boolean;
  pickFolder: () => Promise<string | null>;
  resolveDroppedPath: (file: File) => string | null;
  notify: (payload: DesktopNotification) => Promise<boolean>;
  getVersions: () => Promise<DesktopVersionInfo>;
  checkForUpdates: () => Promise<DesktopUpdateResult>;
  openDataDir: () => Promise<boolean>;
  onAction: (listener: (action: DesktopMenuAction) => void) => () => void;
}

declare global {
  interface Window {
    branchLensDesktop?: BranchLensDesktopBridge;
  }
}

export const HOST_LABELS: Record<BranchLensHost, string> = {
  browser: '浏览器',
  desktop: '桌面客户端',
  'harness-panel': 'Harness 嵌入面板',
  'harness-page': 'Harness 全屏工作台',
};

export function isBranchLensHost(value: unknown): value is BranchLensHost {
  return typeof value === 'string' && (BRANCH_LENS_HOSTS as readonly string[]).includes(value);
}

/**
 * 宿主解析优先级：
 * 1) URL 查询参数 ?host=browser|desktop|harness-panel|harness-page（严格白名单）
 * 2) 服务端配置 config.host（同样校验白名单）
 * 3) 默认 'browser'
 */
export function resolveHost(search: string | undefined, configHost: unknown): BranchLensHost {
  if (search) {
    try {
      const params = new URLSearchParams(search);
      const fromQuery = params.get('host');
      if (isBranchLensHost(fromQuery)) {
        return fromQuery;
      }
    } catch {
      // 忽略异常查询串，回落到配置宿主
    }
  }
  if (isBranchLensHost(configHost)) {
    return configHost;
  }
  return 'browser';
}

export function getDesktopBridge(): BranchLensDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.branchLensDesktop;
  return bridge && typeof bridge === 'object' ? bridge : null;
}

export function detectDesktopBridge(): boolean {
  return Boolean(getDesktopBridge());
}

export interface HostState {
  host: BranchLensHost;
  label: string;
  isBrowser: boolean;
  isDesktop: boolean;
  isMacDesktop: boolean;
  desktopPlatform: string | null;
  isHarnessPanel: boolean;
  isHarnessPage: boolean;
  isCompact: boolean;
  isDesktopBridgeAvailable: boolean;
  desktopBridge: BranchLensDesktopBridge | null;
}

export function useHost(): HostState {
  const configHost = useRepoStore((s) => s.config?.host);
  const [search, setSearch] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.search : '',
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncSearch = () => setSearch(window.location.search);
    syncSearch();
    window.addEventListener('popstate', syncSearch);
    return () => window.removeEventListener('popstate', syncSearch);
  }, []);

  const currentSearch = typeof window !== 'undefined' ? window.location.search : search;
  const host = resolveHost(currentSearch, configHost);
  const desktopBridge = getDesktopBridge();
  const isDesktop = host === 'desktop';
  const desktopPlatform =
    isDesktop && typeof desktopBridge?.platform === 'string' ? desktopBridge.platform : null;

  return {
    host,
    label: HOST_LABELS[host],
    isBrowser: host === 'browser',
    isDesktop,
    isMacDesktop: isDesktop && Boolean(desktopBridge?.isMac),
    desktopPlatform,
    isHarnessPanel: host === 'harness-panel',
    isHarnessPage: host === 'harness-page',
    isCompact: host === 'harness-panel',
    isDesktopBridgeAvailable: Boolean(desktopBridge),
    desktopBridge,
  };
}
