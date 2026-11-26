import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
  const [switchingPath, setSwitchingPath] = useState<string | null>(null);
  const [repoSwitchError, setRepoSwitchError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const navRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<Record<WorkspaceMode, HTMLButtonElement | null>>({
    tree: null,
    compare: null,
    annotate: null,
  });
  const [glider, setGlider] = useState<{ left: number; width: number; ready: boolean }>({
    left: 4,
    width: 0,
    ready: false,
  });
  const [gliderAnimate, setGliderAnimate] = useState(false);

  useEffect(() => {
    setRouteInput(route);
  }, [route]);

  const branchTotal = repo?.branches.length ?? 0;

  // 使用 ResizeObserver + 字体就绪监听实时锁定激活 Tab 的精确尺寸，首帧直接落位不闪烁
  useLayoutEffect(() => {
    let rafId = 0;
    const measure = () => {
      const btn = tabRefs.current[mode];
      if (!btn || btn.offsetWidth === 0) return;
      setGlider({ left: btn.offsetLeft, width: btn.offsetWidth, ready: true });
    };

    measure();
    // 下一帧开启平滑弹簧动画，避免首次挂载产生从 0 滑入的残影
    rafId = requestAnimationFrame(() => {
      measure();
      setGliderAnimate(true);
    });

    const ro = new ResizeObserver(() => measure());
    if (navRef.current) ro.observe(navRef.current);
    (Object.values(tabRefs.current) as Array<HTMLButtonElement | null>).forEach((el) => {
      if (el) ro.observe(el);
    });

    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => measure());
    }
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [mode, branchTotal, annotationCount, visualStyle]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setRepoMenuOpen(false);
      }
    };
    const keyHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRepoMenuOpen(false);
    };
    document.addEventListener('mousedown', handler);
    window.addEventListener('keydown', keyHandler);
    return () => {
      document.removeEventListener('mousedown', handler);
      window.removeEventListener('keydown', keyHandler);
    };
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
    const trimmed = targetPath.trim();
    if (!trimmed || switchingRepo) return;
    setSwitchingRepo(true);
    setSwitchingPath(trimmed);
    setRepoSwitchError(null);
    try {
      await onSelectRepo(trimmed);
      setCustomRepoPath('');
      setRepoMenuOpen(false);
    } catch (err) {
      setRepoSwitchError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitchingRepo(false);
      setSwitchingPath(null);
    }
  };

  return (
    <header className="bl-topbar shrink-0 px-6 flex items-center justify-between gap-4 select-none z-30">
      {/* 左：品牌 + 仓库选择 */}
      <div className="flex items-center gap-3 shrink-0" ref={menuRef}>
        <button
          type="button"
          onClick={() => onModeChange('tree')}
          className="flex items-baseline gap-2 text-left transition-opacity hover:opacity-80"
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
            className="bl-pill-action text-[13.5px] font-medium flex items-center gap-1.5 max-w-[190px]"
            title={repo?.repoPath || '切换项目'}
          >
            <span className="truncate">{repo ? repo.repoName : '选择仓库'}</span>
            <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>▾</span>
          </button>

          {repoMenuOpen && (
            <div className="bl-popover absolute left-0 top-10 w-[420px] max-w-[calc(100vw-32px)] p-4 z-50">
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

              {repoSwitchError && (
                <div
                  className="mb-3 px-3 py-2 text-xs rounded-lg"
                  style={{
                    color: 'var(--redline, var(--accent))',
                    background: 'var(--redline-soft, var(--accent-soft))',
                  }}
                >
                  切换失败：{repoSwitchError}
                </div>
              )}

              {config && config.recentRepos.length > 0 && (
                <div>
                  <div className="caps mb-2">最近打开</div>
                  <div style={{ borderTop: '1px solid var(--hair)' }}>
                    {config.recentRepos.map((item) => {
                      const active = repo?.repoPath === item.path;
                      const isSwitchingThis = switchingPath === item.path;
                      return (
                        <button
                          key={item.path}
                          type="button"
                          disabled={switchingRepo}
                          onClick={() => void handleSwitchRepo(item.path)}
                          className="w-full text-left py-2.5 flex items-baseline justify-between gap-3 hover:underline underline-offset-4 disabled:opacity-60"
                          style={{ borderBottom: '1px solid var(--hair)' }}
                          title={item.path}
                        >
                          <div className="min-w-0">
                            <div
                              className="text-[13.5px] truncate"
                              style={{ fontWeight: active || isSwitchingThis ? 600 : 450 }}
                            >
                              {item.name}
                            </div>
                            <div className="mono text-[11px] truncate" style={{ color: 'var(--faint)' }}>
                              {item.path}
                            </div>
                          </div>
                          {isSwitchingThis ? (
                            <span className="mono text-[11px] shrink-0" style={{ color: 'var(--accent)' }}>
                              切换中…
                            </span>
                          ) : active ? (
                            <span className="mono text-[11px] shrink-0" style={{ color: 'var(--accent)' }}>
                              当前
                            </span>
                          ) : null}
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
            className="mono text-[13px] hover:opacity-100 opacity-65 transition-transform active:scale-90"
          >
            {refreshing ? '…' : '↻'}
          </button>
        )}
      </div>

      {/* 中：带苹果阻尼弹簧滑动玻璃块的分段控制器 */}
      <nav ref={navRef} className="bl-nav-tabs" role="tablist" aria-label="工作模式">
        <div
          aria-hidden="true"
          className="bl-nav-glider"
          data-animate={gliderAnimate ? 'true' : 'false'}
          style={{
            left: `${glider.left}px`,
            width: `${glider.width}px`,
            opacity: glider.ready ? 1 : 0,
          }}
        />
        <button
          ref={(el) => {
            tabRefs.current.tree = el;
          }}
          type="button"
          role="tab"
          aria-selected={mode === 'tree'}
          onClick={() => onModeChange('tree')}
          className="sheet-tab"
        >
          <span>分支树</span>
          {branchTotal > 0 && (
            <span className="bl-count-badge">
              {visualStyle === 'sheet' ? String(branchTotal).padStart(2, '0') : branchTotal}
            </span>
          )}
        </button>
        <button
          ref={(el) => {
            tabRefs.current.compare = el;
          }}
          type="button"
          role="tab"
          aria-selected={mode === 'compare'}
          onClick={() => onModeChange('compare')}
          className="sheet-tab"
        >
          <span>实时对比</span>
        </button>
        <button
          ref={(el) => {
            tabRefs.current.annotate = el;
          }}
          type="button"
          role="tab"
          aria-selected={mode === 'annotate'}
          onClick={() => onModeChange('annotate')}
          className="sheet-tab"
        >
          <span>红框批注</span>
          {annotationCount > 0 && (
            <span className="bl-count-badge bl-count-badge-accent">
              {visualStyle === 'sheet' ? String(annotationCount).padStart(2, '0') : annotationCount}
            </span>
          )}
        </button>
      </nav>

      {/* 右：路由 + 日志 + 设置 + 风格切换 + 明暗 */}
      <div className="flex items-center gap-2.5 shrink-0">
        <form onSubmit={submitRoute} className="hidden xl:flex items-center gap-1.5 mr-1">
          <span className="caps">路由</span>
          <input
            type="text"
            value={routeInput}
            onChange={(e) => setRouteInput(e.target.value)}
            placeholder="/"
            aria-label="同步路由路径"
            className="sheet-input w-28 h-8 text-xs mono"
          />
        </form>

        <button
          type="button"
          onClick={onToggleLogs}
          className="bl-pill-action inline-flex items-center text-[13px] font-medium whitespace-nowrap"
          style={{ color: logOpen ? 'var(--accent)' : undefined }}
        >
          <span>日志</span>
          {runningCount > 0 && (
            <span className="bl-count-badge bl-count-badge-accent">
              {runningCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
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
          onClick={onToggleStyle}
          className="bl-style-pill whitespace-nowrap"
          title="在「苹果液态玻璃 3D」与「图纸纸墨」两套保留版本之间一键切换"
        >
          {visualStyle === 'glass' ? '切换图纸风' : '切换液态玻璃'}
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          className="bl-pill-action text-[13px] font-medium whitespace-nowrap"
          title="切换浅色 / 深色"
        >
          {theme === 'light' ? '深色' : '浅色'}
        </button>
      </div>
    </header>
  );
};
