import { useEffect, useLayoutEffect } from 'react';
import { useDeepLink } from '../hooks/useDeepLink';
import { useHost } from '../hooks/useHost';
import {
  STYLE_STORAGE_KEY,
  THEME_STORAGE_KEY,
  useRepoStore,
  useUiStore,
} from '../stores';

export function useBootstrap(): void {
  const theme = useUiStore((s) => s.theme);
  const visualStyle = useUiStore((s) => s.visualStyle);
  const { host, desktopPlatform } = useHost();
  useDeepLink();

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-style', visualStyle);
    localStorage.setItem(STYLE_STORAGE_KEY, visualStyle);
  }, [visualStyle]);

  useLayoutEffect(() => {
    document.documentElement.dataset.host = host;
    if (desktopPlatform) {
      document.documentElement.dataset.desktopPlatform = desktopPlatform;
    } else {
      delete document.documentElement.dataset.desktopPlatform;
    }
  }, [host, desktopPlatform]);

  useEffect(() => {
    void useRepoStore.getState().loadInitial();
  }, []);
}
