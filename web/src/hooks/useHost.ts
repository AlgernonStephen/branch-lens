import { useEffect, useState } from 'react';
import { api } from '../api';
import { useRepoStore } from '../stores';
import { BRANCH_LENS_HOSTS, type BranchLensHost, type DesktopShellType } from '../types';

export interface DesktopVersionInfo {
  appVersion: string;
  coreVersion: string;
  electronVersion?: string;
  chromeVersion?: string;
  nodeVersion: string;
  platform: string;
  arch: string;
  packaged: boolean;
  shellType?: DesktopShellType;
  appBundlePath?: string | null;
  canAutoInstall?: boolean;
  dataHome?: string;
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
  /** 'http-shell' 为原生 Swift 6 Chrome 轻壳（经 /api/desktop/*），缺省或 'legacy-preload' 为旧版 preload */
  readonly kind?: 'http-shell' | 'legacy-preload';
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
  desktop: 'macOS 原生 Chrome 轻壳',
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

function inferDesktopPlatform(): string {
  if (typeof navigator === 'undefined') return 'darwin';
  const hint = `${navigator.platform || ''} ${navigator.userAgent || ''}`;
  if (/win/i.test(hint)) return 'win32';
  if (/linux/i.test(hint) && !/android/i.test(hint)) return 'linux';
  return 'darwin';
}

export function createHttpDesktopBridge(): BranchLensDesktopBridge {
  return {
    kind: 'http-shell',
    get platform() {
      return inferDesktopPlatform();
    },
    // 新版原生 Swift Chrome --app 窗口使用系统原生标题栏，不再预留旧 Electron hiddenInset 左侧红绿灯留白
    isMac: false,
    pickFolder: async () => {
      const res = await api.pickDesktopFolder();
      return res.path ?? null;
    },
    resolveDroppedPath: () => null,
    notify: async () => false,
    getVersions: async () => {
      const info = await api.getDesktopInfo();
      return {
        appVersion: info.appVersion,
        coreVersion: info.coreVersion,
        nodeVersion: info.nodeVersion,
        platform: info.platform,
        arch: info.arch,
        packaged: info.packaged,
        shellType: info.shellType,
        appBundlePath: info.appBundlePath,
        canAutoInstall: info.canAutoInstall,
        dataHome: info.dataHome,
      };
    },
    checkForUpdates: async () => {
      const res = await api.checkDesktopUpdate();
      return {
        status: res.status,
        message: res.message,
        latestVersion: res.latestVersion,
      };
    },
    openDataDir: async () => {
      await api.openDesktopDataDir();
      return true;
    },
    onAction: () => () => {},
  };
}

const HTTP_DESKTOP_BRIDGE = createHttpDesktopBridge();

export function getLegacyElectronBridge(): BranchLensDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.branchLensDesktop;
  return bridge && typeof bridge === 'object' ? bridge : null;
}

export function getDesktopBridge(host?: BranchLensHost): BranchLensDesktopBridge | null {
  const legacy = getLegacyElectronBridge();
  if (legacy) return legacy;
  if (host === 'desktop') return HTTP_DESKTOP_BRIDGE;
  return null;
}

export function detectDesktopBridge(host?: BranchLensHost): boolean {
  return Boolean(getDesktopBridge(host));
}

export interface HostState {
  host: BranchLensHost;
  label: string;
  isBrowser: boolean;
  isDesktop: boolean;
  /** 仅在检测到旧版 Electron preload 且为 macOS hiddenInset 窗口时为 true；新版 Chrome --app 轻壳恒为 false */
  isMacDesktop: boolean;
  /** 是否运行在无 Electron preload 的原生 Swift Chrome 轻壳（经 /api/desktop/* 通信） */
  isLightShell: boolean;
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
  const legacyBridge = getLegacyElectronBridge();
  const isDesktop = host === 'desktop';
  const isLightShell = isDesktop && !legacyBridge;
  const desktopBridge = isDesktop ? (legacyBridge ?? HTTP_DESKTOP_BRIDGE) : legacyBridge;
  const desktopPlatform =
    isDesktop && typeof desktopBridge?.platform === 'string' ? desktopBridge.platform : null;

  return {
    host,
    label: HOST_LABELS[host],
    isBrowser: host === 'browser',
    isDesktop,
    isMacDesktop: isDesktop && Boolean(legacyBridge?.isMac),
    isLightShell,
    desktopPlatform,
    isHarnessPanel: host === 'harness-panel',
    isHarnessPage: host === 'harness-page',
    isCompact: host === 'harness-panel',
    isDesktopBridgeAvailable: Boolean(desktopBridge),
    desktopBridge,
  };
}
