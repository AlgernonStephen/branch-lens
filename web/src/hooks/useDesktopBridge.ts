import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useCompareStore, useRepoStore, useTaskStore, useUiStore } from '../stores';
import { storeBridge } from '../stores/shared';
import { useHost, type DesktopMenuAction } from './useHost';

function hasDraggedFiles(ev: DragEvent): boolean {
  const types = ev.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes('Files'));
}

export function handleDesktopAction(action: DesktopMenuAction): void {
  const ui = useUiStore.getState();

  switch (action.type) {
    case 'open-repo': {
      void (async () => {
        try {
          storeBridge.resetSnapshotState?.();
          storeBridge.resetAnalysisState?.();
          storeBridge.resetChronicleState?.();
          storeBridge.resetTaskState?.();
          storeBridge.clearAnnotation?.();
          const cfg = await api.getConfig();
          useRepoStore.getState().setConfig(cfg);
          storeBridge.syncMockAuthEnabled?.(!!cfg.repoConfig?.auth?.mockAuthEnabled);
          if (cfg.repoConfig?.defaultRoute) {
            storeBridge.setDefaultRoute?.(cfg.repoConfig.defaultRoute);
          }
          await useRepoStore.getState().loadRepoTree();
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
  const { isDesktop, isDesktopBridgeAvailable, desktopBridge } = useHost();
  const [dropActive, setDropActive] = useState(false);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    if (!isDesktop || !isDesktopBridgeAvailable || !desktopBridge) {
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
  }, [isDesktop, isDesktopBridgeAvailable, desktopBridge]);

  return { dropActive };
}
