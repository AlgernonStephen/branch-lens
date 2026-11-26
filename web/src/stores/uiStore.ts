import { create } from 'zustand';
import type { VisualStyle, WorkspaceMode } from './shared';

export const THEME_STORAGE_KEY = 'branch-lens-theme';
export const STYLE_STORAGE_KEY = 'branch-lens-style';

function readInitialTheme(): 'light' | 'dark' {
  if (typeof window !== 'undefined' && window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark') {
    return 'dark';
  }
  return 'light';
}

// 默认展示全新「苹果液态玻璃 3D」版本，随时可一键切回保留的「图纸」版本
function readInitialVisualStyle(): VisualStyle {
  if (typeof window !== 'undefined' && window.localStorage.getItem(STYLE_STORAGE_KEY) === 'sheet') {
    return 'sheet';
  }
  return 'glass';
}

export interface UiState {
  theme: 'light' | 'dark';
  visualStyle: VisualStyle;
  mode: WorkspaceMode;
  logOpen: boolean;
  settingsOpen: boolean;
  globalError: string | null;
  initRepoInput: string;
  setTheme: (theme: 'light' | 'dark') => void;
  toggleTheme: () => void;
  setVisualStyle: (visualStyle: VisualStyle) => void;
  toggleStyle: () => void;
  setMode: (mode: WorkspaceMode) => void;
  setLogOpen: (open: boolean) => void;
  toggleLogs: () => void;
  setSettingsOpen: (open: boolean) => void;
  setGlobalError: (error: string | null) => void;
  setInitRepoInput: (value: string) => void;
}

export const useUiStore = create<UiState>((set) => ({
  theme: readInitialTheme(),
  visualStyle: readInitialVisualStyle(),
  // 默认主界面就是全屏居中分支树
  mode: 'tree',
  logOpen: false,
  settingsOpen: false,
  globalError: null,
  initRepoInput: '',

  setTheme: (theme) => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
    set({ theme });
  },

  toggleTheme: () =>
    set((state) => {
      const next = state.theme === 'light' ? 'dark' : 'light';
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      }
      return { theme: next };
    }),

  setVisualStyle: (visualStyle) => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STYLE_STORAGE_KEY, visualStyle);
    }
    set({ visualStyle });
  },

  toggleStyle: () =>
    set((state) => {
      const next = state.visualStyle === 'glass' ? 'sheet' : 'glass';
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(STYLE_STORAGE_KEY, next);
      }
      return { visualStyle: next };
    }),

  setMode: (mode) => set({ mode }),
  setLogOpen: (logOpen) => set({ logOpen }),
  toggleLogs: () => set((state) => ({ logOpen: !state.logOpen })),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setGlobalError: (globalError) => set({ globalError }),
  setInitRepoInput: (initRepoInput) => set({ initRepoInput }),
}));
