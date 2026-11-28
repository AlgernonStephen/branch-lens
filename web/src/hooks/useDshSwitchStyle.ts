import { useCallback, useEffect, useRef, useState } from 'react';
import { useRepoStore } from '../stores';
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

/**
 * Harness 全屏工作台宿主桥接（仅在 host === 'harness-page' 时激活）：
 * - 在仓库启动就绪后及后续分支刷新时，向同源 DSH 父窗口推送实时分支数量 bl:branch-count
 * - booting 阶段绝不提前推送 0，同值自动去重避免刷屏
 */
export function useHarnessPageBridge(): void {
  const { isHarnessPage } = useHost();
  const booting = useRepoStore((s) => s.booting);
  const branchCount = useRepoStore((s) => (s.repo ? s.repo.branches.length : null));
  const lastSentCountRef = useRef<number | null>(null);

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
}
