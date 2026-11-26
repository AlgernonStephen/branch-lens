import React, { useEffect, useRef, useState } from 'react';
import type { AppConfigResponse, PreviewInstance, RepoTreeResponse } from '../types';

export type WorkspaceMode = 'tree' | 'compare' | 'annotate';
export type VisualStyle = 'glass' | 'sheet';

export interface ViewportPreset {
  id: 'auto' | 'desktop' | 'laptop' | 'tablet' | 'mobile';
  label: string;
  width: number;
  height: number;
}

export const VIEWPORT_PRESETS: ViewportPreset[] = [
  { id: 'auto', label: '满屏', width: 1280, height: 800 },
  { id: 'desktop', label: '1440', width: 1440, height: 900 },
  { id: 'laptop', label: '1280', width: 1280, height: 800 },
  { id: 'tablet', label: '768', width: 768, height: 1024 },
  { id: 'mobile', label: '375', width: 375, height: 812 },
];

interface TopBarProps {
  repo: RepoTreeResponse | null;
  config: AppConfigResponse | null;
  mode: WorkspaceMode;
  onModeChange: (m: WorkspaceMode) => void;
  route: string;
  onRouteApply: (r: string) => void;
  instances: Record<string, PreviewInstance>;
  logOpen: boolean;
  onToggleLogs: () => void;
  onOpenSettings: () => void;
  onRefreshRepo: () => void;
  onSelectRepo: (repoPath: string) => Promise<void>;
  refreshing: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  visualStyle: VisualStyle;
  onToggleStyle: () => void;
  annotationCount: number;
}

export const TopBar: React.FC<TopBarProps> = ({
  repo,
  config,
  mode,
  onModeChange,
  route,
  onRouteApply,
  instances,
  logOpen,
  onToggleLogs,
  onOpenSettings,
  onRefreshRepo,
  onSelectRepo,
  refreshing,
  theme,
  onToggleTheme,
  visualStyle,
  onToggleStyle,
  annotationCount,
}) => {
  const [routeInput, setRouteInput] = useState(route);
  const [repoMenuOpen, setRepoMenuOpen] = useState(false);
  const [customRepoPath, setCustomRepoPath] = useState('');
  const [switchingRepo, setSwitchingRepo] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setRouteInput(route);
  }, [route]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setRepoMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const runningCount = Object.values(instances).filter(
    (i) => i.status === 'ready' || i.status === 'starting' || i.status === 'installing' || i.status === 'preparing',
  ).length;

  const submitRoute = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = routeInput.trim();
    const normalized = cleaned ? (cleaned.startsWith('/') ? cleaned : `/${cleaned}`) : '/';
    setRouteInput(normalized);
    onRouteApply(normalized);
  };

  const handleSwitchRepo = async (targetPath: string) => {
    if (!targetPath.trim()) return;
    setSwitchingRepo(true);
    try {
      await onSelectRepo(targetPath.trim());
      setCustomRepoPath('');
      setRepoMenuOpen(false);
    } finally {
      setSwitchingRepo(false);
    }
  };

  const branchTotal = repo?.branches.length ?? 0;

  return (
    <header className="bl-topbar shrink-0 px-6 flex items-center justify-between gap-5 select-none z-30">
      {/* 左：品牌 + 仓库选择 */}
      <div className="flex items-center gap-3.5 shrink-0" ref={menuRef}>
        <button
          type="button"
          onClick={() => onModeChange('tree')}
          className="flex items-baseline gap-2 text-left"
          title="返回分支树首页"
        >
          <span className="bl-brand-title">枝镜</span>
          <span className="caps hidden sm:inline">BRANCHLENS</span>
        </button>

        <span style={{ color: 'var(--hair-strong)' }}>/</span>

        <div className="relative">
          <button
            type="button"
            onClick={() => setRepoMenuOpen((v) => !v)}
            className="text-[14px] font-medium hover:underline underline-offset-4 flex items-center gap-1.5 max-w-[200px]"
            title={repo?.repoPath || '切换项目'}
          >
            <span className="truncate">{repo ? repo.repoName : '选择仓库'}</span>
            <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>▾</span>
          </button>

          {repoMenuOpen && (
            <div className="bl-popover absolute left-0 top-9 w-96 p-4 z-50">
              <div className="flex items-baseline justify-between mb-3">
                <span className="caps">切换本地仓库</span>
                {repo && (
                  <span className="mono text-xs" style={{ color: 'var(--muted)' }}>
                    {repo.framework} · {repo.packageManager}
                  </span>
                )}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSwitchRepo(customRepoPath);
                }}
                className="flex items-center gap-2 mb-4"
              >
                <input
                  type="text"
                  value={customRepoPath}
                  onChange={(e) => setCustomRepoPath(e.target.value)}
                  placeholder="/Users/.../my-vite-app"
                  className="sheet-input flex-1 h-9 text-xs mono"
                />
                <button
                  type="submit"
                  disabled={switchingRepo || !customRepoPath.trim()}
                  className="sheet-btn sheet-btn-primary shrink-0"
                >
                  打开 →
                </button>
              </form>

              {config && config.recentRepos.length > 0 && (
                <div>
                  <div className="caps mb-2">最近打开</div>
                  <div style={{ borderTop: '1px solid var(--hair)' }}>
                    {config.recentRepos.map((item) => {
                      const active = repo?.repoPath === item.path;
                      return (
                        <button
                          key={item.path}
                          type="button"
                          onClick={() => void handleSwitchRepo(item.path)}
                          className="w-full text-left py-2.5 flex items-baseline justify-between gap-3 hover:underline underline-offset-4"
                          style={{ borderBottom: '1px solid var(--hair)' }}
                        >
                          <div className="min-w-0">
                            <div
                              className="text-[13.5px] truncate"
                              style={{ fontWeight: active ? 600 : 450 }}
                            >
                              {item.name}
                            </div>
                            <div className="mono text-[11px] truncate" style={{ color: 'var(--faint)' }}>
                              {item.path}
                            </div>
                          </div>
                          {active && (
                            <span className="mono text-[11px] shrink-0" style={{ color: 'var(--accent)' }}>
                              当前
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {repo && (
          <button
            type="button"
            onClick={onRefreshRepo}
            disabled={refreshing}
            title="刷新 Git 分支状态"
            className="mono text-[13px] hover:opacity-100 opacity-65 transition-opacity"
          >
            {refreshing ? '…' : '↻'}
          </button>
        )}
      </div>

      {/* 中：3 个主视图 Tab（液态玻璃下自动呈现 3D 磨砂胶囊分段器） */}
      <nav className="bl-nav-tabs" role="tablist" aria-label="工作模式">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'tree'}
          onClick={() => onModeChange('tree')}
          className="sheet-tab"
        >
          分支树
          {branchTotal > 0 && (
            <sup className="mono text-[11px] ml-1" style={{ color: mode === 'tree' ? 'var(--accent)' : 'var(--faint)' }}>
              {String(branchTotal).padStart(2, '0')}
            </sup>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'compare'}
          onClick={() => onModeChange('compare')}
          className="sheet-tab"
        >
          实时对比
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'annotate'}
          onClick={() => onModeChange('annotate')}
          className="sheet-tab"
        >
          红框批注
          {annotationCount > 0 && (
            <sup className="mono text-[11px] ml-1" style={{ color: 'var(--accent)' }}>
              {String(annotationCount).padStart(2, '0')}
            </sup>
          )}
        </button>
      </nav>

      {/* 右：路由 + 日志 + 设置 + 风格切换 + 明暗 */}
      <div className="flex items-center gap-3.5 shrink-0">
        <form onSubmit={submitRoute} className="hidden lg:flex items-center gap-1.5">
          <span className="caps">路由</span>
          <input
            type="text"
            value={routeInput}
            onChange={(e) => setRouteInput(e.target.value)}
            placeholder="/"
            aria-label="同步路由路径"
            className="sheet-input w-28 xl:w-32 h-8 text-xs mono"
          />
        </form>

        <button
          type="button"
          onClick={onToggleLogs}
          className="text-[13px] font-medium hover:underline underline-offset-4 whitespace-nowrap"
          style={{ color: logOpen ? 'var(--accent)' : 'var(--muted)' }}
        >
          日志
          {runningCount > 0 && (
            <sup className="mono text-[10.5px] ml-0.5" style={{ color: 'var(--accent)' }}>
              {runningCount}
            </sup>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="text-[13px] font-medium hover:underline underline-offset-4 whitespace-nowrap"
          style={{ color: 'var(--muted)' }}
        >
          设置
          {config?.ai.hasApiKey && (
            <span className="mono ml-1 text-[11px]" style={{ color: 'var(--accent)' }}>·AI</span>
          )}
        </button>

        <button
          type="button"
          onClick={onToggleStyle}
          className="bl-style-pill whitespace-nowrap hover:underline underline-offset-4"
          title="在「苹果液态玻璃 3D」与「图纸纸墨」两套保留版本之间一键切换"
        >
          {visualStyle === 'glass' ? '切换图纸风' : '切换液态玻璃'}
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          className="text-[13px] font-medium hover:underline underline-offset-4 whitespace-nowrap"
          style={{ color: 'var(--muted)' }}
          title="切换浅色 / 深色"
        >
          {theme === 'light' ? '深色' : '浅色'}
        </button>
      </div>
    </header>
  );
};
