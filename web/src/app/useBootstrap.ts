import { useEffect, useLayoutEffect, useRef } from 'react';
import { hasDeepLinkParams, parseDeepLinkParams, useDeepLink } from '../hooks/useDeepLink';
import { useHost } from '../hooks/useHost';
import {
  STYLE_STORAGE_KEY,
  THEME_STORAGE_KEY,
  isNoGitCommitsRepo,
  useChronicleStore,
  useRepoStore,
  useUiStore,
} from '../stores';

export function useBootstrap(): void {
  const theme = useUiStore((s) => s.theme);
  const visualStyle = useUiStore((s) => s.visualStyle);
  const booting = useRepoStore((s) => s.booting);
  const repo = useRepoStore((s) => s.repo);
  const dshContext = useRepoStore((s) => s.dshContext);
  const { host, isHarnessPage, desktopPlatform } = useHost();
  const autoLandedRepoRef = useRef<string | null>(null);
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

  // REQ-027 Sub-item D: Smart context default landing (strictly respects manual user selection & URL deep links)
  useEffect(() => {
    if (booting || !repo) return;
    if (autoLandedRepoRef.current === repo.repoPath) return;

    const ui = useUiStore.getState();
    const search = typeof window !== 'undefined' ? window.location.search : '';
    const deepLink = parseDeepLinkParams(search);
    if (ui.userSelectedMode || (hasDeepLinkParams(deepLink) && deepLink.mode)) {
      autoLandedRepoRef.current = repo.repoPath;
      return;
    }

    const noGitCommits = isNoGitCommitsRepo(repo);
    const activeSessionId = dshContext?.sessionId || repo.activeDshSessionId;

    if (noGitCommits) {
      autoLandedRepoRef.current = repo.repoPath;
      useChronicleStore.getState().setGranularity('requirement', { persist: false });
      ui.setMode('chronicle', { userInitiated: false });
      return;
    }

    if (isHarnessPage && activeSessionId) {
      autoLandedRepoRef.current = repo.repoPath;
      useChronicleStore.getState().setGranularity('requirement', { persist: false });
      ui.setMode('chronicle', { userInitiated: false });
      return;
    }

    autoLandedRepoRef.current = repo.repoPath;
  }, [booting, repo, dshContext?.sessionId, isHarnessPage]);
}
