import React from 'react';
import {
  VIEWPORT_PRESETS,
  useAnnotationStore,
  useCompareStore,
  useRepoStore,
  useUiStore,
  type ViewportPreset,
  type VisualStyle,
  type WorkspaceMode,
} from '../../stores';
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
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const theme = useUiStore((s) => s.theme);
  const toggleTheme = useUiStore((s) => s.toggleTheme);
  const visualStyle = useUiStore((s) => s.visualStyle);
  const toggleStyle = useUiStore((s) => s.toggleStyle);

  const route = useCompareStore((s) => s.route);
  const changeMode = useCompareStore((s) => s.changeMode);
  const applyRoute = useCompareStore((s) => s.applyRoute);

  const annotationCount = useAnnotationStore((s) => s.annotation?.regions.length ?? 0);

  const runningCount = Object.values(instances).filter(
    (i) =>
      i.status === 'ready' ||
      i.status === 'starting' ||
      i.status === 'installing' ||
      i.status === 'preparing',
  ).length;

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

      {/* 右：路由 + 日志 + 设置 + 风格切换 + 明暗 */}
      <div className="flex items-center gap-2.5 shrink-0">
        <RouteBar route={route} onRouteApply={applyRoute} />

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
