import React from 'react';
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
import { findLatestModelErrorTask, isTaskActive } from '../tasks/taskStatusMeta';
import { AppearanceMenu } from './AppearanceMenu';
import { CodexStatusPill } from './CodexStatusPill';
import { ModeTabs } from './ModeTabs';
import { RepoSwitcher } from './RepoSwitcher';

export { VIEWPORT_PRESETS, type ViewportPreset, type VisualStyle, type WorkspaceMode };

export const TopBar: React.FC = () => {
  const repo = useRepoStore((s) => s.repo);
  const config = useRepoStore((s) => s.config);
  const instances = useRepoStore((s) => s.instances);
  const refreshing = useRepoStore((s) => s.refreshing);
  const loadRepoTree = useRepoStore((s) => s.loadRepoTree);
  const selectRepo = useRepoStore((s) => s.selectRepo);

  const mode = useUiStore((s) => s.mode);
  const logOpen = useUiStore((s) => s.logOpen);
  const toggleLogs = useUiStore((s) => s.toggleLogs);
  const taskPanelOpen = useUiStore((s) => s.taskPanelOpen);
  const toggleTaskPanel = useUiStore((s) => s.toggleTaskPanel);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const visualStyle = useUiStore((s) => s.visualStyle);

  const changeMode = useCompareStore((s) => s.changeMode);

  const annotationCount = useAnnotationStore((s) => s.annotation?.regions.length ?? 0);
  const tasks = useTaskStore((s) => s.tasks);
  const agentStatus = useTaskStore((s) => s.agentStatus);

  const runningCount = Object.values(instances).filter(
    (i) =>
      i.status === 'ready' ||
      i.status === 'starting' ||
      i.status === 'installing' ||
      i.status === 'preparing',
  ).length;
  const activeTaskCount = tasks.filter((t) => isTaskActive(t.status)).length;
  const modelErrorTask = findLatestModelErrorTask(tasks);
  const configuredModel = config?.agent?.codexModel || DEFAULT_CODEX_MODEL;
  const configuredEffort =
    config?.agent?.codexReasoningEffort || DEFAULT_CODEX_REASONING_EFFORT;
  const aiConfigured = Boolean(config?.ai.hasApiKey || config?.ai.provider === 'codex-agent');

  return (
    <header className="bl-topbar shrink-0 px-5 flex items-center justify-between gap-3 select-none z-30">
      {/* 左：品牌 + 仓库选择 + 刷新 */}
      <div className="flex items-center gap-2.5 min-w-0 shrink">
        <button
          type="button"
          onClick={() => changeMode('tree')}
          className="flex items-baseline gap-2 text-left transition-opacity hover:opacity-80 shrink-0"
          title="返回分支树首页"
        >
          <span className="bl-brand-title">枝镜</span>
          <span className="caps hidden xl:inline">BRANCHLENS</span>
        </button>

        <span style={{ color: 'var(--hair-strong)' }} className="shrink-0">
          /
        </span>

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
      <ModeTabs
        mode={mode}
        visualStyle={visualStyle}
        branchTotal={repo?.branches.length ?? 0}
        annotationCount={annotationCount}
        onModeChange={changeMode}
      />

      {/* 右：瘦身收敛后的核心工具入口（Codex 状态 + 任务 + 日志 + 设置 + 外观菜单） */}
      <div className="flex items-center gap-1.5 shrink-0">
        <CodexStatusPill
          agentStatus={agentStatus}
          configuredModel={configuredModel}
          configuredEffort={configuredEffort}
          modelErrorMessage={modelErrorTask?.error ?? null}
          onOpenAgentSettings={() => setSettingsOpen(true, 'agent')}
        />

        <button
          type="button"
          onClick={toggleTaskPanel}
          className="bl-pill-action inline-flex items-center text-[13px] font-medium whitespace-nowrap"
          style={{ color: taskPanelOpen ? 'var(--accent)' : undefined }}
        >
          <span>任务</span>
          {(activeTaskCount > 0 || tasks.length > 0) && (
            <span
              className={`bl-count-badge ${activeTaskCount > 0 ? 'bl-count-badge-accent' : ''}`}
            >
              {activeTaskCount > 0 ? activeTaskCount : tasks.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={toggleLogs}
          className="bl-pill-action inline-flex items-center text-[13px] font-medium whitespace-nowrap"
          style={{ color: logOpen ? 'var(--accent)' : undefined }}
        >
          <span>日志</span>
          {runningCount > 0 && (
            <span className="bl-count-badge bl-count-badge-accent">{runningCount}</span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="bl-pill-action inline-flex items-center gap-1.5 text-[13px] font-medium whitespace-nowrap"
        >
          <span>设置</span>
          {aiConfigured && (
            <span
              className="inline-block w-1.5 h-1.5 rounded-full"
              style={{ background: 'var(--accent)' }}
              title="已配置 AI 模型"
            />
          )}
        </button>

        <AppearanceMenu />
      </div>
    </header>
  );
};
