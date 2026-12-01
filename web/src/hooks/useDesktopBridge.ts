import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useCompareStore, useRepoStore, useTaskStore, useUiStore } from '../stores';
import { storeBridge } from '../stores/shared';
import { useHost, type DesktopMenuAction } from './useHost';

export const DESKTOP_SILENT_UPDATE_CHECK_DELAY_MS = 1500;

function hasDraggedFiles(ev: DragEvent): boolean {
  const types = ev.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes('Files'));
}

function normalizeRepoPath(repoPath: string | null | undefined): string {
  if (!repoPath) return '';
  const unified = repoPath.trim().replace(/\\/g, '/');
  if (unified.length <= 1) return unified;
  return unified.replace(/\/+$/, '');
}

function isSameRepoPath(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizeRepoPath(a);
  const nb = normalizeRepoPath(b);
  return Boolean(na && nb && na === nb);
}

/**
 * 识别并消费 macOS 菜单栏轻壳深链 `?action=check-updates`：
 * 自动打开「设置 → 关于」并递增更新检查信号，同时用 history.replaceState 清理 URL 中的 action 参数，防止刷新重复触发。
 */
export function consumeCheckUpdatesDeepLink(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get('action') !== 'check-updates') {
      return false;
    }
    url.searchParams.delete('action');
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(window.history.state, '', nextUrl);
    return true;
  } catch {
    return false;
  }
}

export function handleDesktopAction(action: DesktopMenuAction): void {
  const ui = useUiStore.getState();

  switch (action.type) {
    case 'open-repo': {
      void (async () => {
        try {
          const prevRepoPath = useRepoStore.getState().repo?.repoPath;
          const alreadyOnTargetRepo = isSameRepoPath(prevRepoPath, action.repoPath);
          if (!alreadyOnTargetRepo) {
            storeBridge.resetSnapshotState?.();
            storeBridge.resetAnalysisState?.();
            storeBridge.resetChronicleState?.();
            storeBridge.resetTaskState?.();
            storeBridge.clearAnnotation?.();
          }
          const cfg = await api.getConfig();
          useRepoStore.getState().setConfig(cfg);
          storeBridge.syncMockAuthEnabled?.(!!cfg.repoConfig?.auth?.mockAuthEnabled);
          // 主进程 POST /api/repo/select 成功后已通过 SSE 广播 repo:update 水合树；
          // 若当前 repoStore 已处于同一 repoPath（或刚在 getConfig 期间收到 SSE 同仓更新），不再重复拉树
          const latestRepoPath = useRepoStore.getState().repo?.repoPath;
          const targetRepoPath = action.repoPath || cfg.activeRepoPath || '';
          const alreadyHydrated = isSameRepoPath(latestRepoPath, targetRepoPath);
          if (!alreadyHydrated) {
            await useRepoStore.getState().loadRepoTree();
          }
          // 放在 loadRepoTree 之后，避免切仓触发 resetCompareSelection 把新仓 defaultRoute 冲回 '/'
          if (cfg.repoConfig?.defaultRoute) {
            storeBridge.setDefaultRoute?.(cfg.repoConfig.defaultRoute);
          }
          ui.setMode('tree');
          void storeBridge.loadTasks?.();
          void storeBridge.refreshAgentStatus?.();
        } catch (err) {
          ui.setGlobalError(err instanceof Error ? err.message : String(err));
        }
      })();
      break;
    }
    case 'navigate-mode': {
      const compare = useCompareStore.getState();
      if (action.mode === 'tree' || action.mode === 'chronicle') {
        compare.changeMode(action.mode);
      } else if (compare.compareBaseRef && compare.compareTargetRef) {
        if (action.mode === 'compare') {
          compare.changeMode('compare');
        } else {
          void storeBridge.enterAnnotate?.(compare.compareBaseRef, compare.compareTargetRef);
        }
      } else {
        ui.setMode('tree');
      }
      break;
    }
    case 'open-settings': {
      ui.setSettingsOpen(true, action.tab ?? 'ai');
      break;
    }
    case 'open-task': {
      ui.setTaskPanelOpen(true);
      void (async () => {
        const taskStore = useTaskStore.getState();
        if (!taskStore.tasks.some((t) => t.id === action.taskId)) {
          await taskStore.loadTasks();
        }
        await useTaskStore.getState().selectTask(action.taskId);
      })();
      break;
    }
    case 'toggle-theme': {
      ui.toggleTheme();
      break;
    }
    case 'check-updates': {
      ui.setSettingsOpen(true, 'about');
      ui.requestDesktopUpdateCheck();
      break;
    }
  }
}

export function useDesktopBridge(): { dropActive: boolean } {
  const { isDesktop, isLightShell, isDesktopBridgeAvailable, desktopBridge } = useHost();
  const [dropActive, setDropActive] = useState(false);
  const dragDepthRef = useRef(0);
  const silentCheckedRef = useRef(false);

  // REQ-049：响应 Swift 轻壳菜单栏深链 ?action=check-updates
  useEffect(() => {
    if (consumeCheckUpdatesDeepLink()) {
      silentCheckedRef.current = true;
      handleDesktopAction({ type: 'check-updates' });
    }
  }, []);

  // REQ-049：桌面端启动后静默检查更新（不阻塞首屏、失败完全静默不打扰）
  useEffect(() => {
    if (!isDesktop || silentCheckedRef.current) return;
    let cancelled = false;

    const timer = window.setTimeout(() => {
      if (cancelled || silentCheckedRef.current) return;
      const ui = useUiStore.getState();
      if (ui.desktopUpdateCheckSeq > 0 || ui.latestDesktopUpdate !== null) {
        silentCheckedRef.current = true;
        return;
      }
      silentCheckedRef.current = true;
      void api
        .checkDesktopUpdate()
        .then((res) => {
          if (cancelled) return;
          if (res && res.status === 'available' && res.latestVersion) {
            useUiStore.getState().setLatestDesktopUpdate(res);
          }
        })
        .catch(() => {
          // 静默查更新失败不弹窗、不报错
        });
    }, DESKTOP_SILENT_UPDATE_CHECK_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isDesktop]);

  // 兼容旧版 preload 的 IPC 动作订阅与窗口拖拽路径解析；Chrome 轻壳不拦截窗口内文件拖拽
  useEffect(() => {
    if (!isDesktop || isLightShell || !isDesktopBridgeAvailable || !desktopBridge) {
      dragDepthRef.current = 0;
      setDropActive(false);
      return;
    }

    const unsubscribe =
      typeof desktopBridge.onAction === 'function'
        ? desktopBridge.onAction(handleDesktopAction)
        : undefined;

    const resetDrop = () => {
      dragDepthRef.current = 0;
      setDropActive(false);
    };

    const onDragEnter = (ev: DragEvent) => {
      if (!hasDraggedFiles(ev)) return;
      ev.preventDefault();
      dragDepthRef.current += 1;
      setDropActive(true);
    };

    const onDragOver = (ev: DragEvent) => {
      if (!hasDraggedFiles(ev)) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
    };

    const onDragLeave = () => {
      if (dragDepthRef.current <= 0) return;
      dragDepthRef.current -= 1;
      if (dragDepthRef.current === 0) setDropActive(false);
    };

    const onDrop = (ev: DragEvent) => {
      const files = ev.dataTransfer?.files;
      if (!files || files.length === 0) {
        resetDrop();
        return;
      }
      ev.preventDefault();
      resetDrop();

      const firstFile = files[0];
      const resolved =
        typeof desktopBridge.resolveDroppedPath === 'function'
          ? desktopBridge.resolveDroppedPath(firstFile)
          : null;

      if (!resolved) {
        useUiStore.getState().pushToast({
          tone: 'warning',
          title: '未识别到本地文件夹路径',
          detail: '请拖入本地 Git 仓库目录。',
          durationMs: 4000,
        });
        return;
      }

      void useRepoStore
        .getState()
        .selectRepo(resolved)
        .catch((err) => {
          useUiStore.getState().pushToast({
            tone: 'error',
            title: '打开拖入仓库失败',
            detail: err instanceof Error ? err.message : String(err),
            durationMs: 5000,
          });
        });
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && dragDepthRef.current > 0) resetDrop();
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('blur', resetDrop);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      unsubscribe?.();
      resetDrop();
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('blur', resetDrop);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isDesktop, isLightShell, isDesktopBridgeAvailable, desktopBridge]);

  return { dropActive };
}
