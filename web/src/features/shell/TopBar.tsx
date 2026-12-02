import React, { useEffect, useRef, useState } from 'react';
import { MessageSquarePlus, MoreHorizontal, Terminal } from 'lucide-react';
import { useHost } from '../../hooks/useHost';
import { BrandMark } from '../../ui/BrandMark';
import {
  VIEWPORT_PRESETS,
  useAnnotationStore,
  useCompareStore,
  useRepoStore,
  useTaskStore,
  useUiStore,
  type ViewportPreset,
  type VisualStyle,
  type WorkspaceMode,
} from '../../stores';
import {
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_REASONING_EFFORT,
} from '../settings/codexPresets';
import { isAiPublicConfigured } from '../settings/presets';
import { findLatestModelErrorTask, isTaskActive } from '../tasks/taskStatusMeta';
import { AppearanceControls, AppearanceMenu } from './AppearanceMenu';
import { AgentStatusPill } from './CodexStatusPill';
import { ModeTabs } from './ModeTabs';
import { RepoSwitcher } from './RepoSwitcher';

export { VIEWPORT_PRESETS, type ViewportPreset, type VisualStyle, type WorkspaceMode };

interface CompactMoreMenuProps {
  logOpen: boolean;
  feedbackOpen: boolean;
  runningCount: number;
  onToggleLogs: () => void;
  onOpenFeedback: () => void;
}

const CompactMoreMenu: React.FC<CompactMoreMenuProps> = ({
  logOpen,
  feedbackOpen,
  runningCount,
  onToggleLogs,
  onOpenFeedback,
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="bl-pill-action bl-icon-pill relative inline-flex items-center justify-center shrink-0"
        aria-label="更多工具与外观"
        aria-expanded={open}
        aria-haspopup="menu"
        data-testid="compact-more-trigger"
        title="更多工具（日志、反馈与外观）"
      >
        <MoreHorizontal size={15} />
        {(runningCount > 0 || logOpen) && (
          <span
            className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full"
            style={{ background: 'var(--accent)' }}
            aria-hidden="true"
          />
        )}
      </button>

      {open && (
        <div
          className="bl-popover absolute right-0 top-full mt-1.5 w-60 max-w-[calc(100vw-24px)] p-3.5 text-xs space-y-3 z-50"
          role="menu"
          aria-label="更多工具与外观设置"
        >
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => {
                onToggleLogs();
                setOpen(false);
              }}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg transition-colors text-left"
              style={{
                background: logOpen ? 'var(--accent-soft)' : 'var(--surface)',
                color: logOpen ? 'var(--accent)' : 'var(--ink)',
                border: `1px solid ${logOpen ? 'var(--accent)' : 'var(--hair)'}`,
              }}
            >
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Terminal size={13} />
                <span>运行日志</span>
              </span>
              {runningCount > 0 ? (
                <span className="bl-count-badge bl-count-badge-accent">{runningCount}</span>
              ) : (
                <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
                  {logOpen ? '已展开' : '查看'}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                onOpenFeedback();
                setOpen(false);
              }}
              data-testid="compact-more-feedback-btn"
              className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg transition-colors text-left"
              style={{
                background: feedbackOpen ? 'var(--accent-soft)' : 'var(--surface)',
                color: feedbackOpen ? 'var(--accent)' : 'var(--ink)',
                border: `1px solid ${feedbackOpen ? 'var(--accent)' : 'var(--hair)'}`,
              }}
            >
              <span className="inline-flex items-center gap-1.5 font-medium">
                <MessageSquarePlus size={13} aria-hidden="true" />
                <span>反馈</span>
              </span>
              <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
                提交建议
              </span>
            </button>
          </div>

          <div style={{ borderTop: '1px solid var(--hair)' }} className="pt-3">
            <AppearanceControls />
          </div>
        </div>
      )}
    </div>
  );
};

export const TopBar: React.FC = () => {
  const repo = useRepoStore((s) => s.repo);
  const config = useRepoStore((s) => s.config);
  const runningCount = useRepoStore((s) => {
    let count = 0;
    for (const inst of Object.values(s.instances)) {
      if (
        inst.status === 'ready' ||
        inst.status === 'starting' ||
        inst.status === 'installing' ||
        inst.status === 'preparing'
      ) {
        count += 1;
      }
    }
    return count;
  });
  const refreshing = useRepoStore((s) => s.refreshing);
  const loadRepoTree = useRepoStore((s) => s.loadRepoTree);
  const selectRepo = useRepoStore((s) => s.selectRepo);

  const mode = useUiStore((s) => s.mode);
  const logOpen = useUiStore((s) => s.logOpen);
  const toggleLogs = useUiStore((s) => s.toggleLogs);
  const taskPanelOpen = useUiStore((s) => s.taskPanelOpen);
  const toggleTaskPanel = useUiStore((s) => s.toggleTaskPanel);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const feedbackOpen = useUiStore((s) => s.feedbackOpen);
  const openFeedback = useUiStore((s) => s.openFeedback);
  const visualStyle = useUiStore((s) => s.visualStyle);
  const desktopUpdateAvailable = useUiStore((s) => s.desktopUpdateAvailable);
  const latestDesktopVersion = useUiStore((s) => s.latestDesktopUpdate?.latestVersion ?? null);

  const changeMode = useCompareStore((s) => s.changeMode);

  const annotationCount = useAnnotationStore((s) => s.annotation?.regions.length ?? 0);
  const activeTaskCount = useTaskStore((s) => {
    let count = 0;
    for (const t of s.tasks) {
      if (isTaskActive(t.status)) count += 1;
    }
    return count;
  });
  const totalTaskCount = useTaskStore((s) => s.tasks.length);
  const modelErrorMessage = useTaskStore((s) => findLatestModelErrorTask(s.tasks)?.error ?? null);
  const agentStatus = useTaskStore((s) => s.agentStatus);

  const { host, isHarnessPanel, isDesktop, isMacDesktop, desktopPlatform, isDesktopBridgeAvailable } =
    useHost();

  // REQ-027 Sub-item C: Collapse secondary Logs/Appearance into CompactMoreMenu at <= 860px split-pane widths
  const [isNarrowSplit, setIsNarrowSplit] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.innerWidth === 'number'
      ? window.innerWidth <= 860
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncWidth = () => {
      setIsNarrowSplit(window.innerWidth <= 860);
    };
    syncWidth();
    window.addEventListener('resize', syncWidth, { passive: true });
    return () => window.removeEventListener('resize', syncWidth);
  }, []);

  const collapseSecondaryTools = isHarnessPanel || isNarrowSplit;

  const configuredModel = config?.agent?.codexModel || DEFAULT_CODEX_MODEL;
  const configuredEffort =
    config?.agent?.codexReasoningEffort || DEFAULT_CODEX_REASONING_EFFORT;
  const aiConfigured = isAiPublicConfigured(config?.ai);

  return (
    <header
      className={`bl-topbar shrink-0 flex items-center justify-between select-none z-30 ${
        isHarnessPanel ? 'px-3 gap-2' : 'px-5 gap-3'
      }`}
      data-host={host}
      data-compact={isHarnessPanel ? 'true' : undefined}
      data-desktop-platform={desktopPlatform ?? undefined}
      data-macos-inset={isMacDesktop ? 'true' : undefined}
      data-desktop-bridge={
        isDesktop ? (isDesktopBridgeAvailable ? 'ready' : 'unavailable') : undefined
      }
    >
      {/* 左：品牌（harness-panel 紧凑模式下隐藏）+ 仓库选择 + 刷新 */}
      <div className="bl-topbar-left flex items-center gap-2.5 min-w-0 shrink">
        {!isHarnessPanel && (
          <>
            <button
              type="button"
              onClick={() => changeMode('tree')}
              className="flex items-center gap-2 text-left transition-opacity hover:opacity-80 shrink-0 whitespace-nowrap"
              title="返回分支树首页"
              data-testid="topbar-brand"
            >
              <BrandMark size={20} />
              <span className="inline-flex items-baseline gap-2">
                <span className="bl-brand-title">枝镜</span>
                <span className="caps hidden xl:inline">BRANCHLENS</span>
              </span>
            </button>

            <span style={{ color: 'var(--hair-strong)' }} className="shrink-0">
              /
            </span>
          </>
        )}

        <RepoSwitcher repo={repo} config={config} onSelectRepo={selectRepo} />

        {repo && (
          <button
            type="button"
            onClick={() => void loadRepoTree(true)}
            disabled={refreshing}
            title="刷新 Git 分支状态"
            className="mono text-[13px] hover:opacity-100 opacity-65 transition-transform active:scale-90 shrink-0"
          >
            {refreshing ? '…' : '↻'}
          </button>
        )}
      </div>

      {/* 中：带苹果阻尼弹簧滑动玻璃块的分段控制器 */}
      <div className="bl-topbar-tabs">
        <ModeTabs
          mode={mode}
          visualStyle={visualStyle}
          branchTotal={repo?.branches.length ?? 0}
          annotationCount={annotationCount}
          onModeChange={changeMode}
        />
      </div>

      {/* 右：核心工具入口（harness-panel 紧凑模式下将日志与外观收敛至更多菜单） */}
      <div className="bl-topbar-right flex items-center gap-1.5 shrink-0">
        <AgentStatusPill
          agentStatus={agentStatus}
          agentConfig={config?.agent}
          configuredModel={configuredModel}
          configuredEffort={configuredEffort}
          modelErrorMessage={modelErrorMessage}
          onOpenAgentSettings={() => setSettingsOpen(true, 'agent')}
        />

        <button
          type="button"
          onClick={toggleTaskPanel}
          data-active={taskPanelOpen ? 'true' : undefined}
          className="bl-pill-action inline-flex items-center text-[13px] font-medium whitespace-nowrap"
        >
          <span>任务</span>
          {(activeTaskCount > 0 || totalTaskCount > 0) && (
            <span
              className={`bl-count-badge ${activeTaskCount > 0 ? 'bl-count-badge-accent' : ''}`}
            >
              {activeTaskCount > 0 ? activeTaskCount : totalTaskCount}
            </span>
          )}
        </button>

        {!collapseSecondaryTools && (
          <button
            type="button"
            onClick={toggleLogs}
            data-active={logOpen ? 'true' : undefined}
            className="bl-pill-action inline-flex items-center text-[13px] font-medium whitespace-nowrap"
          >
            <span>日志</span>
            {runningCount > 0 && (
              <span className="bl-count-badge bl-count-badge-accent">{runningCount}</span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="bl-pill-action relative inline-flex items-center gap-1.5 text-[13px] font-medium whitespace-nowrap"
        >
          <span>设置</span>
          {aiConfigured && (
            <span
              data-testid="topbar-ai-dot"
              className="inline-block w-1.5 h-1.5 rounded-full"
              style={{ background: 'var(--accent)' }}
              title="已配置 AI 模型"
            />
          )}
          {desktopUpdateAvailable && (
            <span
              className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full pointer-events-none"
              style={{
                background: 'var(--accent)',
                boxShadow: '0 0 0 2px var(--bg)',
              }}
              data-testid="topbar-update-dot"
              role="status"
              aria-label={
                latestDesktopVersion ? `发现新版本 v${latestDesktopVersion}` : '发现新版本'
              }
              title={
                latestDesktopVersion
                  ? `发现新版本 v${latestDesktopVersion}（可在设置 → 关于一键更新）`
                  : '发现新版本（可在设置 → 关于一键更新）'
              }
            />
          )}
        </button>

        {!collapseSecondaryTools && (
          <button
            type="button"
            onClick={openFeedback}
            data-active={feedbackOpen ? 'true' : undefined}
            data-testid="topbar-feedback-btn"
            title="提交问题反馈或功能建议"
            className="bl-pill-action inline-flex items-center gap-1 text-[13px] font-medium whitespace-nowrap"
          >
            <MessageSquarePlus size={13} aria-hidden="true" />
            <span>反馈</span>
          </button>
        )}

        {collapseSecondaryTools ? (
          <CompactMoreMenu
            logOpen={logOpen}
            feedbackOpen={feedbackOpen}
            runningCount={runningCount}
            onToggleLogs={toggleLogs}
            onOpenFeedback={openFeedback}
          />
        ) : (
          <AppearanceMenu />
        )}
      </div>
    </header>
  );
};
