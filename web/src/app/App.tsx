import React, { Suspense } from 'react';
import { AmbientBackdrop } from '../ui/AmbientBackdrop';
import { ToastStack } from '../ui/ToastStack';
import { DiffModal } from '../components/DiffModal';
import { LogDrawer } from '../components/LogDrawer';
import { TopBar } from '../features/shell/TopBar';
import { TaskPanel } from '../features/tasks/TaskPanel';
import { BranchDeleteModal } from '../features/tree/BranchDeleteModal';
import { StaleBranchesModal } from '../features/tree/StaleBranchesModal';
import { useDesktopBridge } from '../hooks/useDesktopBridge';
import { useHarnessPageBridge } from '../hooks/useDshSwitchStyle';
import { useServerEvents } from '../hooks/useServerEvents';
import { useRepoStore, useTaskStore, useUiStore } from '../stores';
import { useBootstrap } from './useBootstrap';
import {
  AiAnnotatorContainer,
  BranchTreeContainer,
  ChronicleStageContainer,
  CompareStageContainer,
  EmptyRepoView,
} from './WorkspaceViews';

const LazySettingsModal = React.lazy(() =>
  import('../features/settings/SettingsModal').then((m) => ({ default: m.SettingsModal })),
);
const LazyTaskComposer = React.lazy(() =>
  import('../features/tasks/TaskComposer').then((m) => ({ default: m.TaskComposer })),
);
const LazyVerificationModal = React.lazy(() =>
  import('../features/tasks/VerificationView').then((m) => ({ default: m.VerificationModal })),
);
const LazyPrDraftModalHost = React.lazy(() =>
  import('../features/tasks/PrDraftModal').then((m) => ({ default: m.PrDraftModalHost })),
);

export default function App() {
  useBootstrap();
  useServerEvents();
  const { dropActive } = useDesktopBridge();
  useHarnessPageBridge();

  const visualStyle = useUiStore((s) => s.visualStyle);
  const mode = useUiStore((s) => s.mode);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const onboardingOpen = useUiStore((s) => s.onboardingOpen);
  const composerDraft = useTaskStore((s) => s.composerDraft);
  const verificationTaskId = useTaskStore((s) => s.verificationTaskId);
  const prDraftRequest = useTaskStore((s) => s.prDraftRequest);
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
          {mode === 'tree' && <BranchTreeContainer />}
          {mode === 'compare' && <CompareStageContainer />}
          {mode === 'annotate' && <AiAnnotatorContainer />}
          {mode === 'chronicle' && <ChronicleStageContainer />}
          <LogDrawer />
        </div>
      )}

      <DiffModal />
      {settingsOpen && (
        <Suspense fallback={null}>
          <LazySettingsModal />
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
      <TaskPanel />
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
