import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRepoStore, useUiStore, type DshLayoutMode } from '../stores';
import { storeBridge } from '../stores/shared';
import type { DshActiveContext } from '../types';
import { useHost } from './useHost';

export const DSH_SWITCH_STYLE_KEY = 'branch-lens:dsh-switch-style';

export type DshSwitchStyle = 'compact-badge' | 'recessed-segmented';

export const DEFAULT_DSH_SWITCH_STYLE: DshSwitchStyle = 'compact-badge';

const localStyleListeners = new Set<(style: DshSwitchStyle) => void>();

export function isDshSwitchStyle(value: unknown): value is DshSwitchStyle {
  return value === 'compact-badge' || value === 'recessed-segmented';
}

export function readDshSwitchStyle(): DshSwitchStyle {
  if (typeof window === 'undefined') return DEFAULT_DSH_SWITCH_STYLE;
  try {
    const raw = window.localStorage.getItem(DSH_SWITCH_STYLE_KEY);
    return isDshSwitchStyle(raw) ? raw : DEFAULT_DSH_SWITCH_STYLE;
  } catch {
    return DEFAULT_DSH_SWITCH_STYLE;
  }
}

function notifyLocalListeners(style: DshSwitchStyle): void {
  for (const listener of localStyleListeners) {
    listener(style);
  }
}

type DshWebOutboundMessage =
  | { source: 'branch-lens-web'; type: 'bl:switch-style'; style: DshSwitchStyle }
  | { source: 'branch-lens-web'; type: 'bl:branch-count'; count: number };

function postToDshParent(payload: DshWebOutboundMessage): boolean {
  if (typeof window === 'undefined') return false;
  const parentWin = window.parent;
  const origin = window.location?.origin;
  if (!parentWin || parentWin === window || !origin || origin === 'null') {
    return false;
  }
  try {
    parentWin.postMessage(payload, origin);
    return true;
  } catch {
    return false;
  }
}

export function writeDshSwitchStyle(style: DshSwitchStyle): DshSwitchStyle {
  const next: DshSwitchStyle = isDshSwitchStyle(style) ? style : DEFAULT_DSH_SWITCH_STYLE;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(DSH_SWITCH_STYLE_KEY, next);
    } catch {
      // Ignore storage quota or private-mode access errors.
    }
  }
  notifyLocalListeners(next);
  postToDshParent({
    source: 'branch-lens-web',
    type: 'bl:switch-style',
    style: next,
  });
  return next;
}

export function useDshSwitchStyle(): {
  switchStyle: DshSwitchStyle;
  setSwitchStyle: (next: DshSwitchStyle) => void;
} {
  const [switchStyle, setStyleState] = useState<DshSwitchStyle>(() => readDshSwitchStyle());

  useEffect(() => {
    setStyleState(readDshSwitchStyle());

    const handleLocal = (next: DshSwitchStyle) => {
      setStyleState(next);
    };
    localStyleListeners.add(handleLocal);

    if (typeof window === 'undefined') {
      return () => {
        localStyleListeners.delete(handleLocal);
      };
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== DSH_SWITCH_STYLE_KEY) return;
      const next = isDshSwitchStyle(event.newValue) ? event.newValue : DEFAULT_DSH_SWITCH_STYLE;
      setStyleState(next);
    };

    const handleMessage = (event: MessageEvent) => {
      const expectedOrigin = window.location?.origin;
      if (!expectedOrigin || expectedOrigin === 'null' || event.origin !== expectedOrigin) {
        return;
      }
      const data = event.data as Record<string, unknown> | null | undefined;
      if (
        !data ||
        data.source !== 'branch-lens-dsh' ||
        data.type !== 'bl:switch-style' ||
        !isDshSwitchStyle(data.style)
      ) {
        return;
      }
      try {
        window.localStorage.setItem(DSH_SWITCH_STYLE_KEY, data.style);
      } catch {
        // Ignore storage write errors.
      }
      notifyLocalListeners(data.style);
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener('message', handleMessage);
    return () => {
      localStyleListeners.delete(handleLocal);
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('message', handleMessage);
    };
  }, []);

  const setSwitchStyle = useCallback((next: DshSwitchStyle) => {
    writeDshSwitchStyle(next);
  }, []);

  return { switchStyle, setSwitchStyle };
}

export type DshHostThemeMode = 'light' | 'dark';

export function isDshHostThemeMode(value: unknown): value is DshHostThemeMode {
  return value === 'light' || value === 'dark';
}

export function isDshLayoutMode(value: unknown): value is DshLayoutMode {
  return value === 'split' || value === 'fullscreen';
}

export function normalizeFsPath(p: string): string {
  const unified = p.trim().replace(/\\/g, '/');
  if (unified === '/' || /^[A-Za-z]:\/$/.test(unified)) {
    return unified;
  }
  return unified.replace(/\/+$/, '');
}

export function isSameOrSubdirPath(candidatePath: string, repoRootPath: string): boolean {
  const normCandidate = normalizeFsPath(candidatePath);
  const normRoot = normalizeFsPath(repoRootPath);
  if (!normCandidate || !normRoot) return false;
  if (normCandidate === normRoot) return true;
  if (normRoot === '/') return normCandidate.startsWith('/');
  return normCandidate.startsWith(`${normRoot}/`);
}

function parseDshActiveContext(raw: unknown): DshActiveContext | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const pickStr = (v: unknown): string | undefined =>
    typeof v === 'string' && v.trim() ? v.trim() : undefined;
  const ctx: DshActiveContext = {
    cwd: pickStr(obj.cwd),
    sessionId: pickStr(obj.sessionId),
    sessionTitle: pickStr(obj.sessionTitle),
    workspaceId: pickStr(obj.workspaceId),
    workspaceTitle: pickStr(obj.workspaceTitle),
  };
  if (!ctx.cwd && !ctx.sessionId && !ctx.sessionTitle && !ctx.workspaceId && !ctx.workspaceTitle) {
    return null;
  }
  return ctx;
}

function readSameOriginDshHostTheme(): DshHostThemeMode | null {
  if (typeof window === 'undefined') return null;
  const parentWin = window.parent;
  if (!parentWin || parentWin === window) return null;
  try {
    const parentDoc = parentWin.document;
    const body = parentDoc?.body;
    if (!body) return null;
    if (body.hasAttribute('data-ds-dark-theme')) return 'dark';
    if (parentDoc.querySelector('.bl-dsh-host, .bl-dsh-overlay')) return 'light';
    return null;
  } catch {
    return null;
  }
}

function applyDshHostTheme(mode: DshHostThemeMode): void {
  const ui = useUiStore.getState();
  if (ui.theme !== mode) {
    ui.setTheme(mode);
  }
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', mode);
  }
}

function readSameOriginDshLayoutMode(): DshLayoutMode | null {
  if (typeof window === 'undefined') return null;
  const parentWin = window.parent;
  if (!parentWin || parentWin === window) return null;
  try {
    const parentDoc = parentWin.document;
    const layout = parentDoc?.querySelector('.bl-dsh-overlay')?.getAttribute('data-layout');
    return isDshLayoutMode(layout) ? layout : null;
  } catch {
    return null;
  }
}

function applyDshLayoutMode(mode: DshLayoutMode): void {
  const repoStore = useRepoStore.getState();
  if (repoStore.dshLayoutMode !== mode) {
    repoStore.setDshLayoutMode(mode);
  }
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.dshLayout = mode;
  }
}

/**
 * Harness 全屏工作台宿主桥接（仅在 host === 'harness-page' 时激活）：
 * - 首帧绘制前同步读取同源 DSH 父窗口主题与 .bl-dsh-overlay[data-layout]，消除首帧高度/明暗跳动
 * - 在仓库启动就绪后及后续分支刷新时，向同源 DSH 父窗口推送实时分支数量 bl:branch-count
 * - booting 阶段绝不提前推送 0，同值自动去重避免刷屏
 * - 接收同源 DSH 宿主同步的 bl:host-theme（light / dark）与 bl:layout-mode（split / fullscreen）
 */
export function useHarnessPageBridge(): void {
  const { isHarnessPage } = useHost();
  const booting = useRepoStore((s) => s.booting);
  const branchCount = useRepoStore((s) => (s.repo ? s.repo.branches.length : null));
  const lastSentCountRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (!isHarnessPage || typeof window === 'undefined') {
      return;
    }

    const initialHostTheme = readSameOriginDshHostTheme();
    if (initialHostTheme) {
      applyDshHostTheme(initialHostTheme);
    }

    const initialLayoutMode = readSameOriginDshLayoutMode();
    if (initialLayoutMode) {
      applyDshLayoutMode(initialLayoutMode);
    }
  }, [isHarnessPage]);

  useEffect(() => {
    if (!isHarnessPage) {
      lastSentCountRef.current = null;
      return;
    }
    if (booting) {
      return;
    }
    const count = branchCount ?? 0;
    if (lastSentCountRef.current === count) {
      return;
    }
    if (
      postToDshParent({
        source: 'branch-lens-web',
        type: 'bl:branch-count',
        count,
      })
    ) {
      lastSentCountRef.current = count;
    }
  }, [isHarnessPage, booting, branchCount]);

  useEffect(() => {
    if (!isHarnessPage || typeof window === 'undefined') {
      return;
    }

    const handleHostMessage = (event: MessageEvent) => {
      const expectedOrigin = window.location?.origin;
      if (!expectedOrigin || expectedOrigin === 'null' || event.origin !== expectedOrigin) {
        return;
      }
      const parentWin = window.parent;
      if (
        event.source &&
        parentWin &&
        parentWin !== window &&
        event.source !== parentWin &&
        event.source !== window
      ) {
        return;
      }
      const data = event.data as Record<string, unknown> | null | undefined;
      if (!data || data.source !== 'branch-lens-dsh') {
        return;
      }

      if (data.type === 'bl:host-theme' && isDshHostThemeMode(data.mode)) {
        applyDshHostTheme(data.mode);
        return;
      }

      if (data.type === 'bl:layout-mode' && isDshLayoutMode(data.mode)) {
        applyDshLayoutMode(data.mode);
        return;
      }

      if (data.type === 'bl:dsh-context') {
        const ctx = parseDshActiveContext(data.context);
        if (!ctx) return;
        const repoStore = useRepoStore.getState();
        const prevSessionId = repoStore.dshContext?.sessionId || repoStore.repo?.activeDshSessionId;
        const prevRepoPath = repoStore.repo?.repoPath;
        const prevCwd = repoStore.dshContext?.cwd;
        repoStore.setDshContext(ctx);
        const sameRepoOrSubdir = Boolean(
          ctx.cwd && prevRepoPath && isSameOrSubdirPath(ctx.cwd, prevRepoPath),
        );
        const sameSyncedCwd = Boolean(
          ctx.cwd && prevCwd && normalizeFsPath(ctx.cwd) === normalizeFsPath(prevCwd),
        );
        if (ctx.cwd && prevRepoPath && !sameRepoOrSubdir && !sameSyncedCwd) {
          storeBridge.markChronicleStale?.();
          void repoStore.loadRepoTree(true);
        } else if (ctx.sessionId && ctx.sessionId !== prevSessionId) {
          storeBridge.markChronicleStale?.();
        }
      }
    };

    window.addEventListener('message', handleHostMessage);
    return () => {
      window.removeEventListener('message', handleHostMessage);
    };
  }, [isHarnessPage]);
}
