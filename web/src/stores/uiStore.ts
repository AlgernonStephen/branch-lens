import { create } from 'zustand';
import type { DesktopUpdateCheckResponse } from '../types';
import type { SettingsTabId, VisualStyle, WorkspaceMode } from './shared';

export const THEME_STORAGE_KEY = 'branch-lens-theme';
export const STYLE_STORAGE_KEY = 'branch-lens-style';

export interface ToastItem {
  id: string;
  tone?: 'info' | 'success' | 'warning' | 'error';
  title: string;
  detail?: string;
  /** 可选命令文本（如远程分支恢复命令），提供一键复制 */
  copyCommand?: string;
  /** 可选撤销动作（如 10 秒内撤销分支删除） */
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
  /** 过期时间戳（ms），为空则不自动关闭 */
  expiresAt?: number;
}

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
  userSelectedMode: boolean;
  logOpen: boolean;
  taskPanelOpen: boolean;
  staleBranchesOpen: boolean;
  deleteBranchQueue: { refs: string[]; index: number } | null;
  settingsOpen: boolean;
  settingsTab: SettingsTabId;
  feedbackOpen: boolean;
  onboardingOpen: boolean;
  onboardingRunSeq: number;
  globalError: string | null;
  initRepoInput: string;
  desktopUpdateCheckSeq: number;
  desktopUpdateAvailable: boolean;
  latestDesktopUpdate: DesktopUpdateCheckResponse | null;
  toasts: ToastItem[];
  setTheme: (theme: 'light' | 'dark') => void;
  toggleTheme: () => void;
  setVisualStyle: (visualStyle: VisualStyle) => void;
  toggleStyle: () => void;
  setMode: (mode: WorkspaceMode, options?: { userInitiated?: boolean }) => void;
  setLogOpen: (open: boolean) => void;
  toggleLogs: () => void;
  setTaskPanelOpen: (open: boolean) => void;
  toggleTaskPanel: () => void;
  setStaleBranchesOpen: (open: boolean) => void;
  requestDeleteBranch: (ref: string) => void;
  startDeleteBranchQueue: (refs: string[]) => void;
  advanceDeleteBranchQueue: () => void;
  closeDeleteBranchModal: () => void;
  setSettingsOpen: (open: boolean, tab?: SettingsTabId) => void;
  setSettingsTab: (tab: SettingsTabId) => void;
  setFeedbackOpen: (open: boolean) => void;
  openFeedback: () => void;
  setOnboardingOpen: (open: boolean) => void;
  openOnboarding: () => void;
  setGlobalError: (error: string | null) => void;
  setInitRepoInput: (value: string) => void;
  requestDesktopUpdateCheck: () => void;
  setLatestDesktopUpdate: (update: DesktopUpdateCheckResponse | null) => void;
  pushToast: (toast: Omit<ToastItem, 'id'> & { durationMs?: number }) => string;
  dismissToast: (id: string) => void;
}

let toastSeq = 0;

export const useUiStore = create<UiState>((set) => ({
  theme: readInitialTheme(),
  visualStyle: readInitialVisualStyle(),
  // 默认主界面就是全屏居中分支树
  mode: 'tree',
  userSelectedMode: false,
  logOpen: false,
  taskPanelOpen: false,
  staleBranchesOpen: false,
  deleteBranchQueue: null,
  settingsOpen: false,
  settingsTab: 'ai',
  feedbackOpen: false,
  onboardingOpen: false,
  onboardingRunSeq: 0,
  globalError: null,
  initRepoInput: '',
  desktopUpdateCheckSeq: 0,
  desktopUpdateAvailable: false,
  latestDesktopUpdate: null,
  toasts: [],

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

  setMode: (mode, options) =>
    set((state) => ({
      mode,
      userSelectedMode: options?.userInitiated ? true : state.userSelectedMode,
    })),
  setLogOpen: (logOpen) => set({ logOpen }),
  toggleLogs: () => set((state) => ({ logOpen: !state.logOpen })),
  setTaskPanelOpen: (taskPanelOpen) => set({ taskPanelOpen }),
  toggleTaskPanel: () => set((state) => ({ taskPanelOpen: !state.taskPanelOpen })),
  setStaleBranchesOpen: (staleBranchesOpen) => set({ staleBranchesOpen }),
  requestDeleteBranch: (ref) => set({ deleteBranchQueue: { refs: [ref], index: 0 } }),
  startDeleteBranchQueue: (refs) => {
    if (refs.length === 0) return;
    set({ deleteBranchQueue: { refs, index: 0 } });
  },
  advanceDeleteBranchQueue: () =>
    set((state) => {
      const prev = state.deleteBranchQueue;
      if (!prev) return { deleteBranchQueue: null };
      const nextIndex = prev.index + 1;
      if (nextIndex >= prev.refs.length) return { deleteBranchQueue: null };
      return { deleteBranchQueue: { refs: prev.refs, index: nextIndex } };
    }),
  closeDeleteBranchModal: () => set({ deleteBranchQueue: null }),
  setSettingsOpen: (settingsOpen, tab) =>
    set((state) => ({
      settingsOpen,
      settingsTab: tab ?? state.settingsTab,
      ...(settingsOpen ? { feedbackOpen: false } : {}),
    })),
  setSettingsTab: (settingsTab) => set({ settingsTab }),
  setFeedbackOpen: (feedbackOpen) => set({ feedbackOpen }),
  openFeedback: () => set({ settingsOpen: false, feedbackOpen: true }),
  setOnboardingOpen: (onboardingOpen) => set({ onboardingOpen }),
  openOnboarding: () =>
    set((state) => ({
      settingsOpen: false,
      onboardingOpen: true,
      onboardingRunSeq: state.onboardingRunSeq + 1,
    })),
  setGlobalError: (globalError) => set({ globalError }),
  setInitRepoInput: (initRepoInput) => set({ initRepoInput }),
  requestDesktopUpdateCheck: () =>
    set((state) => ({ desktopUpdateCheckSeq: state.desktopUpdateCheckSeq + 1 })),
  setLatestDesktopUpdate: (update) =>
    set({
      latestDesktopUpdate: update,
      desktopUpdateAvailable: Boolean(
        update && update.status === 'available' && Boolean(update.latestVersion),
      ),
    }),
  pushToast: ({ durationMs, ...rest }) => {
    const id = `toast-${++toastSeq}-${Date.now()}`;
    const expiresAt = durationMs && durationMs > 0 ? Date.now() + durationMs : rest.expiresAt;
    const item: ToastItem = { ...rest, id, expiresAt };
    set((state) => ({
      toasts: [...state.toasts.slice(-4), item],
    }));
    return id;
  },
  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),
}));
