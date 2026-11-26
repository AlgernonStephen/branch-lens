import { useEffect, useLayoutEffect } from 'react';
import {
  STYLE_STORAGE_KEY,
  THEME_STORAGE_KEY,
  useRepoStore,
  useUiStore,
} from '../stores';

export function useBootstrap(): void {
  const theme = useUiStore((s) => s.theme);
  const visualStyle = useUiStore((s) => s.visualStyle);

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-style', visualStyle);
    localStorage.setItem(STYLE_STORAGE_KEY, visualStyle);
  }, [visualStyle]);

  useEffect(() => {
    void useRepoStore.getState().loadInitial();
  }, []);
}
