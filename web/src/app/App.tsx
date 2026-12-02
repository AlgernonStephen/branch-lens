/// <reference types="vite/client" />
import React, { Suspense, useEffect, useRef, useState } from 'react';
import { AmbientBackdrop } from '../ui/AmbientBackdrop';
import { ToastStack } from '../ui/ToastStack';
import { DiffModal } from '../components/DiffModal';
import { TopBar } from '../features/shell/TopBar';
import { BranchDeleteModal } from '../features/tree/BranchDeleteModal';
import { StaleBranchesModal } from '../features/tree/StaleBranchesModal';
import { useDesktopBridge } from '../hooks/useDesktopBridge';
import { useHarnessPageBridge } from '../hooks/useDshSwitchStyle';
import { useServerEvents } from '../hooks/useServerEvents';
import {
  useCompareStore,
  useRepoStore,
  useTaskStore,
  useUiStore,
  type WorkspaceMode,
} from '../stores';
import { useBootstrap } from './useBootstrap';
import {
  isWorkspaceModeReady,
  loadWorkspaceMode,
  prefetchWorkspaceMode,
} from './workspaceLoaders';
import {
  AiAnnotatorContainer,
  BranchTreeContainer,
  ChronicleStageContainer,
  CompareStageContainer,
  EmptyRepoView,
} from './WorkspaceViews';

// 离开实时对比 ModeTab 后的最大后台保活空闲时间（5 分钟），超时自动卸载释放 iframe 内存
export const COMPARE_KEEP_ALIVE_TTL_MS = 5 * 60 * 1000;

const LazyLogDrawer = React.lazy(() =>
  Promise.all([
    import('../styles/features/logs.css'),
    import('../components/LogDrawer'),
  ]).then(([, m]) => ({ default: m.LogDrawer })),
);
const LazyTaskPanel = React.lazy(() =>
  Promise.all([
    import('../styles/features/tasks.css'),
    import('../features/tasks/TaskPanel'),
  ]).then(([, m]) => ({ default: m.TaskPanel })),
);
const LazySettingsModal = React.lazy(() =>
  Promise.all([
    import('../styles/features/settings.css'),
    import('../styles/features/doctor.css'),
    import('../features/settings/SettingsModal'),
  ]).then(([, , m]) => ({ default: m.SettingsModal })),
);
const LazyTaskComposer = React.lazy(() =>
  Promise.all([
    import('../styles/features/tasks.css'),
    import('../styles/features/settings.css'),
    import('../features/tasks/TaskComposer'),
  ]).then(([, , m]) => ({ default: m.TaskComposer })),
);
const LazyVerificationModal = React.lazy(() =>
  Promise.all([
    import('../styles/features/tasks.css'),
    import('../features/tasks/VerificationView'),
  ]).then(([, m]) => ({ default: m.VerificationModal })),
);
const LazyPrDraftModalHost = React.lazy(() =>
  Promise.all([
    import('../styles/features/tasks.css'),
    import('../features/tasks/PrDraftModal'),
  ]).then(([, m]) => ({ default: m.PrDraftModalHost })),
);
const LazyVisualDiffReportModalHost = React.lazy(() =>
  Promise.all([
    import('../styles/features/tasks.css'),
    import('../features/tasks/VisualDiffReportModal'),
  ]).then(([, m]) => ({ default: m.VisualDiffReportModalHost })),
);
const LazyFeedbackModal = React.lazy(() =>
  Promise.all([
    import('../styles/features/feedback.css'),
    import('../features/feedback/FeedbackModal'),
  ]).then(([, m]) => ({ default: m.FeedbackModal })),
);

export default function App() {
  useBootstrap();
  useServerEvents();
  const { dropActive } = useDesktopBridge();
  useHarnessPageBridge();

  const visualStyle = useUiStore((s) => s.visualStyle);
  const mode = useUiStore((s) => s.mode);
  const logOpen = useUiStore((s) => s.logOpen);
  const taskPanelOpen = useUiStore((s) => s.taskPanelOpen);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const feedbackOpen = useUiStore((s) => s.feedbackOpen);
  const onboardingOpen = useUiStore((s) => s.onboardingOpen);
  const composerDraft = useTaskStore((s) => s.composerDraft);
  const verificationTaskId = useTaskStore((s) => s.verificationTaskId);
  const prDraftRequest = useTaskStore((s) => s.prDraftRequest);
  const visualReportRequest = useTaskStore((s) => s.visualReportRequest);
  const globalError = useUiStore((s) => s.globalError);
  const setGlobalError = useUiStore((s) => s.setGlobalError);
  const staleBranchesOpen = useUiStore((s) => s.staleBranchesOpen);
  const setStaleBranchesOpen = useUiStore((s) => s.setStaleBranchesOpen);
  const deleteBranchQueue = useUiStore((s) => s.deleteBranchQueue);
  const startDeleteBranchQueue = useUiStore((s) => s.startDeleteBranchQueue);
  const advanceDeleteBranchQueue = useUiStore((s) => s.advanceDeleteBranchQueue);
  const closeDeleteBranchModal = useUiStore((s) => s.closeDeleteBranchModal);
  const booting = useRepoStore((s) => s.booting);
  const repo = useRepoStore((s) => s.repo);
  const compareBaseRef = useCompareStore((s) => s.compareBaseRef);
  const compareTargetRef = useCompareStore((s) => s.compareTargetRef);

  // 二级保活状态：记录已懒挂载 CompareStage 的 repoHash；切仓、清空对比分支对或离场满 5 分钟即卸载
  const repoHash = repo?.repoHash ?? null;
  const hasRepo = Boolean(repo);
  const hasComparePair = Boolean(compareBaseRef && compareTargetRef);
  const [warmCompareRepoHash, setWarmCompareRepoHash] = useState<string | null>(null);

  // 首屏稳态后静默空闲预取 CompareStage JS 与 compare.css，消除首次点击「实时对比」的冷加载
  useEffect(() => {
    if (booting || !hasRepo || onboardingOpen || isWorkspaceModeReady('compare')) return;
    const win = window as Window & {
      requestIdleCallback?: (cb: IdleRequestCallback, options?: IdleRequestOptions) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(
        () => {
          prefetchWorkspaceMode('compare');
        },
        { timeout: 250 },
      );
      return () => {
        win.cancelIdleCallback?.(idleId);
      };
    }
    const timerId = window.setTimeout(() => {
      prefetchWorkspaceMode('compare');
    }, 120);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [booting, hasRepo, onboardingOpen]);

  // 极速冷切（抢在空闲预取前点击）用 startTransition 包装未就绪懒舞台切换，避免触发 React 19 300ms Suspense 节流
  const lastCommittedStageModeRef = useRef<WorkspaceMode>(mode);
  const [transitionTarget, setTransitionTarget] = useState<WorkspaceMode | null>(null);
  const modeReady = isWorkspaceModeReady(mode);
  const stageMode: WorkspaceMode =
    modeReady || transitionTarget === mode ? mode : lastCommittedStageModeRef.current;

  useEffect(() => {
    lastCommittedStageModeRef.current = stageMode;
  }, [stageMode]);

  useEffect(() => {
    if (modeReady || stageMode === mode) return;
    let cancelled = false;
    void loadWorkspaceMode(mode)
      .then(() => {
        if (cancelled) return;
        React.startTransition(() => {
          setTransitionTarget(mode);
        });
      })
      .catch(() => {
        if (cancelled) return;
        React.startTransition(() => {
          setTransitionTarget(mode);
        });
      });
    return () => {
      cancelled = true;
    };
  }, [mode, modeReady, stageMode]);

  useEffect(() => {
    if (!repoHash || booting || onboardingOpen) {
      setWarmCompareRepoHash(null);
      return;
    }
    if (stageMode === 'compare') {
      setWarmCompareRepoHash(repoHash);
      return;
    }
    if (warmCompareRepoHash !== repoHash || !hasComparePair) {
      if (warmCompareRepoHash !== null) {
        setWarmCompareRepoHash(null);
      }
      return;
    }
    const timer = window.setTimeout(() => {
      setWarmCompareRepoHash(null);
    }, COMPARE_KEEP_ALIVE_TTL_MS);
    return () => window.clearTimeout(timer);
  }, [repoHash, booting, onboardingOpen, stageMode, hasComparePair, warmCompareRepoHash]);

  const shouldMountCompare = Boolean(
    repoHash &&
      !booting &&
      !onboardingOpen &&
      (stageMode === 'compare' || (warmCompareRepoHash === repoHash && hasComparePair)),
  );

  const activeDeleteRef = deleteBranchQueue
    ? deleteBranchQueue.refs[deleteBranchQueue.index] ?? null
    : null;
  const deleteBatchProgress = deleteBranchQueue
    ? { current: deleteBranchQueue.index + 1, total: deleteBranchQueue.refs.length }
    : null;

  return (
    <div className="bl-root h-screen w-screen flex flex-col overflow-hidden" data-mode={mode}>
      <AmbientBackdrop active={visualStyle === 'glass'} staticMode={mode === 'chronicle'} />
      <TopBar />

      {globalError && (
        <div
          className="px-6 py-2 text-xs flex items-center justify-between gap-3 shrink-0"
          style={{
            borderBottom: '1px solid var(--accent)',
            color: 'var(--accent)',
            background: 'var(--accent-soft)',
          }}
        >
          <span>■ {globalError}</span>
          <button type="button" onClick={() => setGlobalError(null)} className="mono">
            ×
          </button>
        </div>
      )}

      {booting ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 relative z-10">
          <div className="bl-spinner" />
          <span className="text-[13.5px] font-medium" style={{ color: 'var(--muted)' }}>
            正在读取分支树…
          </span>
        </div>
      ) : !repo || onboardingOpen ? (
        <EmptyRepoView />
      ) : (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden relative z-10">
          <div
            key={`tree-${repo.repoHash}`}
            data-testid="tree-keepalive-host"
            data-active={stageMode === 'tree' ? 'true' : 'false'}
            aria-hidden={stageMode !== 'tree' ? 'true' : undefined}
            className={
              stageMode === 'tree' ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'hidden'
            }
          >
            <BranchTreeContainer active={stageMode === 'tree'} />
          </div>
          {shouldMountCompare && (
            <div
              key={`compare-${repo.repoHash}`}
              data-testid="compare-keepalive-host"
              data-active={stageMode === 'compare' ? 'true' : 'false'}
              aria-hidden={stageMode !== 'compare' ? 'true' : undefined}
              className={
                stageMode === 'compare' ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'hidden'
              }
            >
              <CompareStageContainer active={stageMode === 'compare'} />
            </div>
          )}
          {stageMode === 'annotate' && <AiAnnotatorContainer />}
          {stageMode === 'chronicle' && <ChronicleStageContainer />}
          {logOpen && (
            <Suspense fallback={null}>
              <LazyLogDrawer />
            </Suspense>
          )}
        </div>
      )}

      <DiffModal />
      {settingsOpen && (
        <Suspense fallback={null}>
          <LazySettingsModal />
        </Suspense>
      )}
      {feedbackOpen && (
        <Suspense fallback={null}>
          <LazyFeedbackModal />
        </Suspense>
      )}
      <StaleBranchesModal
        open={staleBranchesOpen}
        onClose={() => setStaleBranchesOpen(false)}
        onStartDeleteQueue={startDeleteBranchQueue}
      />
      <BranchDeleteModal
        branchRef={activeDeleteRef}
        batchProgress={deleteBatchProgress}
        onClose={closeDeleteBranchModal}
        onDeleted={advanceDeleteBranchQueue}
      />
      {composerDraft && (
        <Suspense fallback={null}>
          <LazyTaskComposer />
        </Suspense>
      )}
      {taskPanelOpen && (
        <Suspense fallback={null}>
          <LazyTaskPanel />
        </Suspense>
      )}
      {verificationTaskId && (
        <Suspense fallback={null}>
          <LazyVerificationModal />
        </Suspense>
      )}
      {prDraftRequest && (
        <Suspense fallback={null}>
          <LazyPrDraftModalHost />
        </Suspense>
      )}
      {visualReportRequest && (
        <Suspense fallback={null}>
          <LazyVisualDiffReportModalHost />
        </Suspense>
      )}
      {dropActive && (
        <div
          className="bl-drop-overlay"
          data-testid="desktop-drop-overlay"
          role="status"
          aria-live="polite"
        >
          <div className="bl-drop-overlay-card">
            <div className="caps mb-1.5">DROP LOCAL GIT REPOSITORY</div>
            <div className="text-[17px] font-semibold">松开鼠标即可打开本地 Git 仓库</div>
            <div className="text-xs mt-1.5" style={{ color: 'var(--muted)' }}>
              仅在本机读取 Git 分支与预览，绝不上传代码
            </div>
          </div>
        </div>
      )}
      <ToastStack />
    </div>
  );
}
