import React, { useState, useRef, useEffect } from 'react';
import {
  FolderGit2,
  GitCompareArrows,
  Sparkles,
  LayoutGrid,
  Monitor,
  Tablet,
  Smartphone,
  Maximize2,
  Terminal,
  Settings,
  Trash2,
  RefreshCw,
  ChevronDown,
  CornerDownLeft,
  Check,
  FolderOpen,
} from 'lucide-react';
import type { AppConfigResponse, PreviewInstance, RepoTreeResponse } from '../types';

export type WorkspaceMode = 'compare' | 'annotate' | 'gallery';

export interface ViewportPreset {
  id: 'auto' | 'desktop' | 'laptop' | 'tablet' | 'mobile';
  label: string;
  width: number;
  height: number;
}

export const VIEWPORT_PRESETS: ViewportPreset[] = [
  { id: 'auto', label: '自适应', width: 1280, height: 800 },
  { id: 'desktop', label: '桌面 1440', width: 1440, height: 900 },
  { id: 'laptop', label: '笔记本 1280', width: 1280, height: 800 },
  { id: 'tablet', label: '平板 768', width: 768, height: 1024 },
  { id: 'mobile', label: '手机 375', width: 375, height: 812 },
];

interface TopBarProps {
  repo: RepoTreeResponse | null;
  config: AppConfigResponse | null;
  mode: WorkspaceMode;
  onModeChange: (m: WorkspaceMode) => void;
  route: string;
  onRouteApply: (r: string) => void;
  viewport: ViewportPreset;
  onViewportChange: (v: ViewportPreset) => void;
  instances: Record<string, PreviewInstance>;
  logOpen: boolean;
  onToggleLogs: () => void;
  onOpenSettings: () => void;
  onCleanWorktrees: () => void;
  onRefreshRepo: () => void;
  onSelectRepo: (repoPath: string) => Promise<void>;
  refreshing: boolean;
  cleaning: boolean;
}

export const TopBar: React.FC<TopBarProps> = ({
  repo,
  config,
  mode,
  onModeChange,
  route,
  onRouteApply,
  viewport,
  onViewportChange,
  instances,
  logOpen,
  onToggleLogs,
  onOpenSettings,
  onCleanWorktrees,
  onRefreshRepo,
  onSelectRepo,
  refreshing,
  cleaning,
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

  return (
    <header className="h-14 shrink-0 border-b border-slate-800/90 bg-slate-950/95 backdrop-blur-md px-3 flex items-center gap-2.5 select-none z-30">
      {/* 品牌与仓库切换 */}
      <div className="flex items-center gap-2 shrink-0" ref={menuRef}>
        <div className="flex items-center gap-2 pr-2 border-r border-slate-800">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-indigo-500 via-violet-500 to-fuchsia-500 flex items-center justify-center shadow-md shadow-indigo-500/20">
            <GitCompareArrows className="w-4 h-4 text-white" />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-bold tracking-tight text-slate-100 flex items-center gap-1">
              枝镜 <span className="text-[10px] font-medium text-indigo-400 bg-indigo-500/10 px-1.5 py-0.5 rounded">BranchLens</span>
            </div>
          </div>
        </div>

        {/* 仓库下拉 */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setRepoMenuOpen((v) => !v)}
            className="flex items-center gap-2 h-8 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs text-slate-200 transition-colors max-w-[200px]"
            title={repo?.repoPath || '选择本地 Git 项目'}
          >
            <FolderGit2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="truncate font-medium">{repo ? repo.repoName : '选择项目仓库'}</span>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          </button>

          {repoMenuOpen && (
            <div className="absolute left-0 top-10 w-96 rounded-xl bg-slate-900 border border-slate-700/80 shadow-2xl shadow-black/60 p-3 z-50">
              <div className="text-xs font-medium text-slate-400 mb-2 flex items-center justify-between">
                <span>切换本地前端 Git 仓库</span>
                {repo && (
                  <span className="text-[11px] text-emerald-400/90 bg-emerald-500/10 px-1.5 py-0.5 rounded">
                    {repo.framework.toUpperCase()} · {repo.packageManager}
                  </span>
                )}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSwitchRepo(customRepoPath);
                }}
                className="flex gap-1.5 mb-3"
              >
                <input
                  type="text"
                  value={customRepoPath}
                  onChange={(e) => setCustomRepoPath(e.target.value)}
                  placeholder="输入本地仓库绝对路径，如 /Users/.../my-app"
                  className="flex-1 h-8 px-2.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                />
                <button
                  type="submit"
                  disabled={switchingRepo || !customRepoPath.trim()}
                  className="h-8 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-medium text-white flex items-center gap-1 shrink-0"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  打开
                </button>
              </form>

              {config && config.recentRepos.length > 0 && (
                <div>
                  <div className="text-[11px] text-slate-500 mb-1.5">最近打开的项目</div>
                  <div className="space-y-1 max-h-48 overflow-y-auto">
                    {config.recentRepos.map((item) => {
                      const active = repo?.repoPath === item.path;
                      return (
                        <button
                          key={item.path}
                          type="button"
                          onClick={() => void handleSwitchRepo(item.path)}
                          className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors flex items-center justify-between gap-2 ${
                            active
                              ? 'bg-indigo-500/15 text-indigo-200 border border-indigo-500/30'
                              : 'hover:bg-slate-800 text-slate-300'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-medium truncate">{item.name}</div>
                            <div className="text-[10px] text-slate-500 truncate">{item.path}</div>
                          </div>
                          {active && <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onRefreshRepo}
          disabled={refreshing || !repo}
          title="刷新 Git 分支树状态"
          className="h-8 w-8 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 flex items-center justify-center text-slate-400 hover:text-slate-100 disabled:opacity-40 transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-indigo-400' : ''}`} />
        </button>
      </div>

      {/* 同步路由栏 */}
      <form onSubmit={submitRoute} className="flex items-center flex-1 max-w-xs min-w-[160px]">
        <div className="relative w-full flex items-center">
          <span className="absolute left-2.5 text-[11px] text-slate-500 font-mono">路由</span>
          <input
            type="text"
            value={routeInput}
            onChange={(e) => setRouteInput(e.target.value)}
            placeholder="/"
            className="w-full h-8 pl-11 pr-8 rounded-lg bg-slate-900 border border-slate-800 focus:border-indigo-500 text-xs font-mono text-slate-200 focus:outline-none"
          />
          <button
            type="submit"
            title="双屏同步跳转到此路由"
            className="absolute right-1.5 h-5 w-5 rounded bg-slate-800 hover:bg-indigo-600 text-slate-300 hover:text-white flex items-center justify-center transition-colors"
          >
            <CornerDownLeft className="w-3 h-3" />
          </button>
        </div>
      </form>

      {/* 模式切换 */}
      <div className="flex items-center bg-slate-900 p-0.5 rounded-lg border border-slate-800 shrink-0">
        <button
          type="button"
          onClick={() => onModeChange('compare')}
          className={`h-7 px-2.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-all ${
            mode === 'compare'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <GitCompareArrows className="w-3.5 h-3.5" />
          实时同屏对比
        </button>
        <button
          type="button"
          onClick={() => onModeChange('annotate')}
          className={`h-7 px-2.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-all ${
            mode === 'annotate'
              ? 'bg-rose-600 text-white shadow-sm'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5" />
          AI 视觉批注
        </button>
        <button
          type="button"
          onClick={() => onModeChange('gallery')}
          className={`h-7 px-2.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-all ${
            mode === 'gallery'
              ? 'bg-emerald-600 text-white shadow-sm'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <LayoutGrid className="w-3.5 h-3.5" />
          全景缩略图
        </button>
      </div>

      {/* 视口预设 */}
      <div className="hidden xl:flex items-center bg-slate-900 p-0.5 rounded-lg border border-slate-800 shrink-0">
        {VIEWPORT_PRESETS.map((preset) => {
          const active = viewport.id === preset.id;
          const Icon =
            preset.id === 'auto'
              ? Maximize2
              : preset.id === 'mobile'
                ? Smartphone
                : preset.id === 'tablet'
                  ? Tablet
                  : Monitor;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onViewportChange(preset)}
              title={`${preset.label} (${preset.width}×${preset.height})`}
              className={`h-7 px-2 rounded-md text-[11px] flex items-center gap-1 transition-colors ${
                active
                  ? 'bg-slate-700 text-slate-100 font-medium'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="w-3 h-3" />
              <span className="hidden 2xl:inline">{preset.label}</span>
            </button>
          );
        })}
      </div>

      {/* 右侧工具按钮 */}
      <div className="flex items-center gap-1.5 ml-auto shrink-0">
        <button
          type="button"
          onClick={onToggleLogs}
          className={`h-8 px-2.5 rounded-lg border text-xs flex items-center gap-1.5 transition-colors ${
            logOpen
              ? 'bg-slate-800 border-indigo-500/50 text-indigo-300'
              : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-300'
          }`}
          title="展开/收起分支构建与服务日志"
        >
          <Terminal className="w-3.5 h-3.5" />
          <span className="hidden md:inline">日志</span>
          {runningCount > 0 && (
            <span className="px-1.5 py-0.2 rounded-full text-[10px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
              {runningCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onCleanWorktrees}
          disabled={cleaning || !repo}
          title="停止全部预览并清理临时 Worktree 释放磁盘"
          className="h-8 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs text-slate-300 hover:text-amber-300 disabled:opacity-40 flex items-center gap-1.5 transition-colors"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">{cleaning ? '清理中...' : '清理'}</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title="AI 模型配置与项目启动设置"
          className="h-8 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs text-slate-300 hover:text-white flex items-center gap-1.5 transition-colors"
        >
          <Settings className="w-3.5 h-3.5" />
          <span className="hidden md:inline">设置</span>
          {config?.ai.hasApiKey && (
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" title="已配置 AI 模型 Key" />
          )}
        </button>
      </div>
    </header>
  );
};
