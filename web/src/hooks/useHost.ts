import { useEffect, useState } from 'react';
import { useRepoStore } from '../stores';
import { BRANCH_LENS_HOSTS, type BranchLensHost } from '../types';

declare global {
  interface Window {
    branchLensDesktop?: Record<string, unknown>;
  }
}

export const HOST_LABELS: Record<BranchLensHost, string> = {
  browser: '浏览器',
  desktop: '桌面客户端',
  'harness-panel': 'Harness 嵌入面板',
};

export function isBranchLensHost(value: unknown): value is BranchLensHost {
  return typeof value === 'string' && (BRANCH_LENS_HOSTS as readonly string[]).includes(value);
}

/**
 * 宿主解析优先级：
 * 1) URL 查询参数 ?host=browser|desktop|harness-panel（严格白名单）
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

export function detectDesktopBridge(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.branchLensDesktop);
}

export interface HostState {
  host: BranchLensHost;
  label: string;
  isBrowser: boolean;
  isDesktop: boolean;
  isHarnessPanel: boolean;
  isCompact: boolean;
  isDesktopBridgeAvailable: boolean;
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
  const isDesktopBridgeAvailable = detectDesktopBridge();

  return {
    host,
    label: HOST_LABELS[host],
    isBrowser: host === 'browser',
    isDesktop: host === 'desktop',
    isHarnessPanel: host === 'harness-panel',
    isCompact: host === 'harness-panel',
    isDesktopBridgeAvailable,
  };
}
