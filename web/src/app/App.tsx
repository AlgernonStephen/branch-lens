import React from 'react';
import { AmbientBackdrop } from '../ui/AmbientBackdrop';
import { ToastStack } from '../ui/ToastStack';
import { DiffModal } from '../components/DiffModal';
import { LogDrawer } from '../components/LogDrawer';
import { SettingsModal } from '../features/settings/SettingsModal';
import { TopBar } from '../features/shell/TopBar';
import { TaskComposer } from '../features/tasks/TaskComposer';
import { TaskPanel } from '../features/tasks/TaskPanel';
import { VerificationModal } from '../features/tasks/VerificationView';
import { BranchDeleteModal } from '../features/tree/BranchDeleteModal';
import { StaleBranchesModal } from '../features/tree/StaleBranchesModal';
import { useServerEvents } from '../hooks/useServerEvents';
import { useRepoStore, useUiStore } from '../stores';
import { useBootstrap } from './useBootstrap';
import {
  AiAnnotatorContainer,
  BranchTreeContainer,
  CompareStageContainer,
  EmptyRepoView,
} from './WorkspaceViews';

export default function App() {
  useBootstrap();
  useServerEvents();

  const visualStyle = useUiStore((s) => s.visualStyle);
  const mode = useUiStore((s) => s.mode);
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
    <div className="bl-root h-screen w-screen flex flex-col overflow-hidden">
      <AmbientBackdrop active={visualStyle === 'glass'} />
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
      ) : !repo ? (
        <EmptyRepoView />
      ) : (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden relative z-10">
          {mode === 'tree' && <BranchTreeContainer />}
          {mode === 'compare' && <CompareStageContainer />}
          {mode === 'annotate' && <AiAnnotatorContainer />}
          <LogDrawer />
        </div>
      )}

      <DiffModal />
      <SettingsModal />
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
      <TaskComposer />
      <TaskPanel />
      <VerificationModal />
      <ToastStack />
    </div>
  );
}
