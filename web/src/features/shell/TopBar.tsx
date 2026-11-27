import React, { useState } from 'react';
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
import { findLatestModelErrorTask, isTaskActive } from '../tasks/taskStatusMeta';
import { ModeTabs } from './ModeTabs';
import { RepoSwitcher } from './RepoSwitcher';
import { RouteBar } from './RouteBar';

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
  const theme = useUiStore((s) => s.theme);
  const toggleTheme = useUiStore((s) => s.toggleTheme);
  const visualStyle = useUiStore((s) => s.visualStyle);
  const toggleStyle = useUiStore((s) => s.toggleStyle);

  const route = useCompareStore((s) => s.route);
  const changeMode = useCompareStore((s) => s.changeMode);
  const applyRoute = useCompareStore((s) => s.applyRoute);

  const annotationCount = useAnnotationStore((s) => s.annotation?.regions.length ?? 0);
  const tasks = useTaskStore((s) => s.tasks);
  const agentStatus = useTaskStore((s) => s.agentStatus);
  const [installTipOpen, setInstallTipOpen] = useState(false);

  const runningCount = Object.values(instances).filter(
    (i) =>
      i.status === 'ready' ||
      i.status === 'starting' ||
      i.status === 'installing' ||
      i.status === 'preparing',
  ).length;
  const activeTaskCount = tasks.filter((t) => isTaskActive(t.status)).length;
  const modelErrorTask = findLatestModelErrorTask(tasks);
  const codexInstalled = agentStatus?.codex.installed ?? false;
  const codexModel = agentStatus?.codex.model || config?.agent?.codexModel || 'gpt-6.2-astra';
  const codexEffort = agentStatus?.codex.reasoningEffort || config?.agent?.codexReasoningEffort;
  const codexVersion = agentStatus?.codex.version;
  const shortCodexVersion = codexVersion
    ? codexVersion.replace(/^codex(?:-cli)?\s+/i, '').trim()
    : '';

  return (
    <header className="bl-topbar shrink-0 px-6 flex items-center justify-between gap-4 select-none z-30">
      {/* 左：品牌 + 仓库选择 */}
      <div className="flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={() => changeMode('tree')}
          className="flex items-baseline gap-2 text-left transition-opacity hover:opacity-80"
          title="返回分支树首页"
        >
          <span className="bl-brand-title">枝镜</span>
          <span className="caps hidden sm:inline">BRANCHLENS</span>
        </button>

        <span style={{ color: 'var(--hair-strong)' }}>/</span>

        <RepoSwitcher repo={repo} config={config} onSelectRepo={selectRepo} />

        {repo && (
          <button
            type="button"
            onClick={() => void loadRepoTree(true)}
            disabled={refreshing}
            title="刷新 Git 分支状态"
            className="mono text-[13px] hover:opacity-100 opacity-65 transition-transform active:scale-90"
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

      {/* 右：路由 + Codex 状态 + 任务 + 日志 + 设置 + 风格切换 + 明暗 */}
      <div className="flex items-center gap-2 shrink-0">
        <RouteBar route={route} onRouteApply={applyRoute} />

        {/* Codex 状态指示器：未安装 / 模型不可用 / 已安装（版本与模型） */}
        <div className="relative">
          {agentStatus && !codexInstalled ? (
            <button
              type="button"
              onClick={() => setInstallTipOpen((v) => !v)}
              className="bl-pill-action bl-codex-pill inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap"
              data-codex-state="missing"
              title="本机未检测到 Codex CLI，点击查看安装指引"
            >
              <span className="inline-block w-1.5 h-1.5 rounded-full" style={{ background: '#d97706' }} />
              <span>Codex 未安装</span>
            </button>
          ) : modelErrorTask ? (
            <button
              type="button"
              onClick={() => setSettingsOpen(true, 'agent')}
              className="bl-pill-action bl-codex-pill inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap"
              data-codex-state="model-error"
              style={{ color: 'var(--redline, var(--accent))' }}
              title={`最近任务因模型不可用失败：${modelErrorTask.error}。点击前往设置更换模型`}
            >
              <span
                className="inline-block w-1.5 h-1.5 rounded-full"
                style={{ background: 'var(--redline, var(--accent))' }}
              />
              <span>模型不可用 · 去更换</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setSettingsOpen(true, 'agent')}
              className="bl-pill-action bl-codex-pill inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap"
              data-codex-state={codexInstalled ? 'ready' : 'loading'}
              title={
                codexInstalled
                  ? `Codex 已安装（${codexVersion || 'codex'}）· 模型 ${codexModel}${codexEffort ? ` · 推理强度 ${codexEffort}` : ''}`
                  : '正在检测 Codex CLI 状态'
              }
            >
              <span
                className="inline-block w-1.5 h-1.5 rounded-full"
                style={{ background: codexInstalled ? '#30d158' : 'var(--faint)' }}
              />
              <span className="mono">
                {codexInstalled
                  ? shortCodexVersion
                    ? `Codex ${shortCodexVersion} · ${codexModel}`
                    : `Codex · ${codexModel}`
                  : 'Codex 检测中'}
              </span>
            </button>
          )}

          {installTipOpen && agentStatus && !codexInstalled && (
            <div className="bl-popover absolute right-0 top-full mt-2 w-72 p-3.5 text-xs space-y-2 z-50">
              <div className="font-semibold">未检测到本机 Codex CLI</div>
              <p className="leading-relaxed" style={{ color: 'var(--muted)' }}>
                安装并登录 Codex CLI 后，即可在批注模式中一键派发自动修复任务：
              </p>
              <code
                className="mono block px-2.5 py-1.5 rounded-lg text-[11px] select-all"
                style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
              >
                npm install -g @openai/codex
              </code>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setInstallTipOpen(false)}
                  className="sheet-btn"
                  style={{ height: 26, padding: '0 10px', fontSize: 11 }}
                >
                  关闭
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInstallTipOpen(false);
                    setSettingsOpen(true, 'agent');
                  }}
                  className="sheet-btn sheet-btn-primary"
                  style={{ height: 26, padding: '0 10px', fontSize: 11 }}
                >
                  Agent 设置
                </button>
              </div>
            </div>
          )}
        </div>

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
          {config?.ai.hasApiKey && (
            <span
              className="inline-block w-1.5 h-1.5 rounded-full"
              style={{ background: 'var(--accent)' }}
              title="已配置 AI 模型"
            />
          )}
        </button>

        <button
          type="button"
          onClick={toggleStyle}
          className="bl-style-pill whitespace-nowrap"
          title="在「苹果液态玻璃 3D」与「图纸纸墨」两套保留版本之间一键切换"
        >
          {visualStyle === 'glass' ? '切换图纸风' : '切换液态玻璃'}
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          className="bl-pill-action text-[13px] font-medium whitespace-nowrap"
          title="切换浅色 / 深色"
        >
          {theme === 'light' ? '深色' : '浅色'}
        </button>
      </div>
    </header>
  );
};
