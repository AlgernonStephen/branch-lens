import React, { useEffect, useRef, useState } from 'react';
import { useHost } from '../../hooks/useHost';
import type { AppConfigResponse, RepoTreeResponse } from '../../types';

interface RepoSwitcherProps {
  repo: RepoTreeResponse | null;
  config: AppConfigResponse | null;
  onSelectRepo: (repoPath: string, options?: { prewarmAllBranches?: boolean }) => Promise<void>;
}

export const RepoSwitcher: React.FC<RepoSwitcherProps> = ({ repo, config, onSelectRepo }) => {
  const [repoMenuOpen, setRepoMenuOpen] = useState(false);
  const [customRepoPath, setCustomRepoPath] = useState('');
  const [prewarmAllBranches, setPrewarmAllBranches] = useState(false);
  const [switchingRepo, setSwitchingRepo] = useState(false);
  const [switchingPath, setSwitchingPath] = useState<string | null>(null);
  const [repoSwitchError, setRepoSwitchError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const { isDesktop, isDesktopBridgeAvailable, desktopBridge } = useHost();
  const canPickFolder = isDesktop && isDesktopBridgeAvailable && typeof desktopBridge?.pickFolder === 'function';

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

  const handleSwitchRepo = async (targetPath: string) => {
    const trimmed = targetPath.trim();
    if (!trimmed || switchingRepo) return;
    setSwitchingRepo(true);
    setSwitchingPath(trimmed);
    setRepoSwitchError(null);
    try {
      if (prewarmAllBranches) {
        await onSelectRepo(trimmed, { prewarmAllBranches: true });
      } else {
        await onSelectRepo(trimmed);
      }
      setCustomRepoPath('');
      setPrewarmAllBranches(false);
      setRepoMenuOpen(false);
    } catch (err) {
      setRepoSwitchError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitchingRepo(false);
      setSwitchingPath(null);
    }
  };

  const handlePickFolder = async () => {
    if (!canPickFolder || switchingRepo || !desktopBridge) return;
    setRepoSwitchError(null);
    try {
      const picked = await desktopBridge.pickFolder();
      if (picked) {
        await handleSwitchRepo(picked);
      }
    } catch (err) {
      setRepoSwitchError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="relative min-w-0" ref={menuRef}>
      <button
        type="button"
        onClick={() => setRepoMenuOpen((v) => !v)}
        className="bl-pill-action text-[13.5px] font-medium flex items-center gap-1.5 max-w-[150px] xl:max-w-[185px]"
        title={repo?.repoPath || '切换项目'}
      >
        <span className="truncate">{repo ? repo.repoName : '选择仓库'}</span>
        <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
          ▾
        </span>
      </button>

      {repoMenuOpen && (
        <div className="bl-popover absolute left-0 top-full mt-1.5 w-[420px] max-w-[calc(100vw-24px)] p-4 z-50">
          <div className="flex items-center justify-between gap-2 mb-3">
            <span className="caps">切换本地仓库</span>
            <div className="flex items-center gap-2">
              {repo && (
                <span className="mono text-xs" style={{ color: 'var(--muted)' }}>
                  {repo.framework} · {repo.packageManager}
                </span>
              )}
              {canPickFolder && (
                <button
                  type="button"
                  disabled={switchingRepo}
                  onClick={() => void handlePickFolder()}
                  data-testid="repo-switcher-pick-folder"
                  className="bl-pill-action text-[12px] font-medium whitespace-nowrap disabled:opacity-50"
                >
                  选择文件夹…
                </button>
              )}
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSwitchRepo(customRepoPath);
            }}
            className="flex items-center gap-2 mb-3"
          >
            <input
              type="text"
              value={customRepoPath}
              onChange={(e) => setCustomRepoPath(e.target.value)}
              placeholder="/Users/.../my-vite-app"
              className="sheet-input flex-1 h-9 text-xs mono min-w-0"
            />
            <button
              type="submit"
              disabled={switchingRepo || !customRepoPath.trim()}
              className="sheet-btn sheet-btn-primary shrink-0"
            >
              打开 →
            </button>
          </form>

          <label
            className="bl-prewarm-optin mb-3.5"
            data-compact="true"
            data-checked={prewarmAllBranches ? 'true' : undefined}
          >
            <input
              type="checkbox"
              checked={prewarmAllBranches}
              disabled={switchingRepo}
              onChange={(e) => setPrewarmAllBranches(e.target.checked)}
              data-testid="repo-switcher-prewarm-checkbox"
              className="bl-prewarm-optin-check"
            />
            <span className="min-w-0 flex-1 space-y-0.5">
              <span className="bl-prewarm-optin-title block">
                后台预加载该项目所有分支依赖（对比任意分支基本秒开）
              </span>
              <span className="bl-prewarm-optin-desc block">
                按锁文件自动去重缓存，不常驻后台服务，可在设置随时开关
              </span>
            </span>
          </label>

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
  );
};
