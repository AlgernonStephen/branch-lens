import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  FolderGit2,
  FolderOpen,
  GitCommitHorizontal,
  RefreshCw,
} from 'lucide-react';
import type { DoctorResponse, RecentRepoItem } from '../../types';
import { copyTextToClipboard } from '../../ui/clipboard';
import {
  INIT_COMMIT_COMMAND,
  isEmptyRepoErrorMessage,
  repoBasename,
} from './onboardingStorage';

export interface RepoSelectorSectionProps {
  report: DoctorResponse | null;
  doctorLoading: boolean;
  onRecheckDoctor: () => Promise<DoctorResponse | null>;
  canPickFolder: boolean;
  onPickFolder: () => void | Promise<void>;
  initRepoInput: string;
  onInitRepoInputChange: (value: string) => void;
  onOpenRepo: (targetPath: string) => void | Promise<void>;
  openingPath: string | null;
  openError: string | null;
  recentRepos: RecentRepoItem[];
  cwdPrimaryLabel: string;
  cwdOpeningLabel?: string;
  prewarmAllBranches?: boolean;
  onPrewarmAllBranchesChange?: (checked: boolean) => void;
}

export const RepoSelectorSection: React.FC<RepoSelectorSectionProps> = ({
  report,
  doctorLoading,
  onRecheckDoctor,
  canPickFolder,
  onPickFolder,
  initRepoInput,
  onInitRepoInputChange,
  onOpenRepo,
  openingPath,
  openError,
  recentRepos,
  cwdPrimaryLabel,
  cwdOpeningLabel = '正在加载项目…',
  prewarmAllBranches = false,
  onPrewarmAllBranchesChange,
}) => {
  const [copiedTarget, setCopiedTarget] = useState<'empty-cwd' | 'error-hint' | null>(null);
  const [recheckingEmpty, setRecheckingEmpty] = useState(false);
  const [stillEmptyHint, setStillEmptyHint] = useState(false);

  const mountedRef = useRef(true);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const hasCwdRepoWithCommits = Boolean(
    report?.cwdIsGitRepo && report?.cwdRepoPath && report.cwdHasGitCommits !== false,
  );
  const hasCwdEmptyRepo = Boolean(
    report?.cwdIsGitRepo && report?.cwdRepoPath && report.cwdHasGitCommits === false,
  );
  const cwdRepoPath = report?.cwdRepoPath ?? null;
  const repoCheck = report?.checks.find((c) => c.id === 'repo');
  const initCommitCommand = repoCheck?.fixCommand || INIT_COMMIT_COMMAND;

  useEffect(() => {
    if (!hasCwdEmptyRepo) {
      setStillEmptyHint(false);
    }
  }, [hasCwdEmptyRepo]);

  const handleCopyCommand = useCallback(
    async (target: 'empty-cwd' | 'error-hint', cmd: string) => {
      const ok = await copyTextToClipboard(cmd);
      if (!ok || !mountedRef.current) return;
      setCopiedTarget(target);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setCopiedTarget(null);
      }, 1800);
    },
    [],
  );

  const handleRecheckEmpty = useCallback(async () => {
    if (recheckingEmpty || doctorLoading) return;
    setRecheckingEmpty(true);
    setStillEmptyHint(false);
    try {
      const next = await onRecheckDoctor();
      if (!mountedRef.current) return;
      if (next && next.cwdIsGitRepo && next.cwdHasGitCommits === false) {
        setStillEmptyHint(true);
      }
    } finally {
      if (mountedRef.current) {
        setRecheckingEmpty(false);
      }
    }
  }, [doctorLoading, onRecheckDoctor, recheckingEmpty]);

  const isErrorEmptyRepo = openError ? isEmptyRepoErrorMessage(openError) : false;
  const cappedRecent = recentRepos.slice(0, 5);

  return (
    <div className="space-y-4">
      {/* 情形 A：当前启动目录是已有提交的 Git 仓库 */}
      {hasCwdRepoWithCommits && cwdRepoPath && (
        <div className="bl-doctor-cwd-card space-y-3" data-testid="welcome-cwd-repo-card">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="min-w-0 space-y-1 flex-1">
              <div
                className="flex items-center gap-1.5 text-[12px] font-semibold"
                style={{ color: 'var(--accent)' }}
              >
                <FolderGit2 size={14} className="shrink-0" />
                <span>检测到当前启动目录是 Git 仓库</span>
              </div>
              <div className="text-[15px] font-semibold truncate" style={{ color: 'var(--ink)' }}>
                {repoBasename(cwdRepoPath)}
              </div>
              <div className="mono text-[11.5px] break-all" style={{ color: 'var(--muted)' }}>
                {cwdRepoPath}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={Boolean(openingPath)}
            onClick={() => void onOpenRepo(cwdRepoPath)}
            data-testid="open-cwd-repo-btn"
            className="sheet-btn sheet-btn-primary w-full"
          >
            <span>{openingPath === cwdRepoPath ? cwdOpeningLabel : cwdPrimaryLabel}</span>
            <ArrowRight size={14} />
          </button>
        </div>
      )}

      {/* 情形 B：当前启动目录是 0-Commit 空仓库（不展示会报错的打开按钮） */}
      {hasCwdEmptyRepo && cwdRepoPath && (
        <div className="bl-empty-repo-card space-y-3" data-testid="welcome-empty-repo-card">
          <div className="space-y-1">
            <div
              className="flex items-center gap-1.5 text-[12.5px] font-semibold"
              style={{ color: 'var(--bl-warn-ink)' }}
            >
              <GitCommitHorizontal size={15} className="shrink-0" />
              <span>当前目录还没有第一条 Git 提交</span>
            </div>
            <div className="text-[14px] font-semibold truncate" style={{ color: 'var(--ink)' }}>
              {repoBasename(cwdRepoPath)}
            </div>
            <div className="mono text-[11.5px] break-all" style={{ color: 'var(--muted)' }}>
              {cwdRepoPath}
            </div>
          </div>

          <p className="text-[12.5px] leading-relaxed m-0" style={{ color: 'var(--ink)' }}>
            这个文件夹刚初始化 Git，还没有第一条提交记录，所以暂时读不到分支。请先在终端运行下面的命令完成首次提交：
          </p>

          <div className="bl-onboard-cmd-block">
            <code className="mono text-[12px] break-all flex-1 min-w-0">{initCommitCommand}</code>
            <button
              type="button"
              onClick={() => void handleCopyCommand('empty-cwd', initCommitCommand)}
              data-testid="copy-init-commit-cmd-btn"
              className="bl-doctor-mini-btn shrink-0"
              title={`复制命令：${initCommitCommand}`}
            >
              {copiedTarget === 'empty-cwd' ? <Check size={12} /> : <Copy size={12} />}
              <span>{copiedTarget === 'empty-cwd' ? '已复制' : '复制命令'}</span>
            </button>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap pt-0.5">
            <button
              type="button"
              onClick={() => void handleRecheckEmpty()}
              disabled={recheckingEmpty || doctorLoading}
              data-testid="recheck-empty-repo-btn"
              className="sheet-btn sheet-btn-primary"
            >
              <RefreshCw
                size={13}
                className={recheckingEmpty || doctorLoading ? 'animate-spin' : undefined}
              />
              <span>
                {recheckingEmpty || doctorLoading ? '正在重新检测…' : '我提交好了，重新检测'}
              </span>
            </button>
            <span className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
              不会自动改动你的仓库文件
            </span>
          </div>

          {stillEmptyHint && (
            <div
              role="status"
              className="text-[12px] pt-1"
              style={{ color: 'var(--bl-warn-ink)' }}
            >
              还没检测到提交记录，请确认已在上面这个目录跑完提交命令后再点一次。
            </div>
          )}
        </div>
      )}

      {/* 其他选仓方式分隔提示 */}
      {(hasCwdRepoWithCommits || hasCwdEmptyRepo) && (
        <div className="bl-onboard-divider">
          <span>或者选择其他本地项目</span>
        </div>
      )}

      {/* 桌面原生文件夹选择器 + 手动路径输入 */}
      <div className="space-y-3">
        {canPickFolder && (
          <button
            type="button"
            disabled={Boolean(openingPath)}
            onClick={() => void onPickFolder()}
            data-testid="welcome-pick-folder-btn"
            className="sheet-btn sheet-btn-accent w-full"
          >
            <FolderOpen size={14} />
            <span>选择文件夹…</span>
          </button>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void onOpenRepo(initRepoInput);
          }}
          className="space-y-1.5"
        >
          <label
            htmlFor="bl-welcome-repo-input"
            className="block text-[12px] font-medium"
            style={{ color: 'var(--muted)' }}
          >
            手动输入仓库绝对路径
          </label>
          <div className="flex items-center gap-2">
            <input
              id="bl-welcome-repo-input"
              type="text"
              value={initRepoInput}
              onChange={(e) => onInitRepoInputChange(e.target.value)}
              placeholder="/Users/you/my-vite-app"
              className="sheet-input flex-1 h-9 text-xs mono min-w-0"
            />
            <button
              type="submit"
              disabled={!initRepoInput.trim() || Boolean(openingPath)}
              className="sheet-btn sheet-btn-primary shrink-0"
            >
              {openingPath && openingPath === initRepoInput.trim() ? '打开中…' : '打开 →'}
            </button>
          </div>
        </form>

        {/* 手动输入或选中目录失败时的柔和提示 */}
        {openError && (
          <div
            role="alert"
            data-testid={isErrorEmptyRepo ? 'manual-empty-repo-hint' : 'repo-open-error'}
            className="px-3.5 py-2.5 text-[12px] rounded-xl space-y-2 break-words"
            style={
              isErrorEmptyRepo
                ? {
                    background: 'var(--bl-warn-bg)',
                    color: 'var(--ink)',
                    border: '1px solid var(--bl-warn-border)',
                  }
                : {
                    background: 'var(--bl-missing-bg)',
                    color: 'var(--bl-missing-ink)',
                    border: '1px solid var(--bl-missing-border)',
                  }
            }
          >
            <div style={isErrorEmptyRepo ? { color: 'var(--bl-warn-ink)', fontWeight: 600 } : undefined}>
              {isErrorEmptyRepo ? openError : `打开仓库失败：${openError}`}
            </div>
            {isErrorEmptyRepo && (
              <div className="bl-onboard-cmd-block">
                <code className="mono text-[11.5px] break-all flex-1 min-w-0">
                  {INIT_COMMIT_COMMAND}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyCommand('error-hint', INIT_COMMIT_COMMAND)}
                  data-testid="copy-error-init-commit-cmd-btn"
                  className="bl-doctor-mini-btn shrink-0"
                >
                  {copiedTarget === 'error-hint' ? <Check size={11} /> : <Copy size={11} />}
                  <span>{copiedTarget === 'error-hint' ? '已复制' : '复制'}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 可选：后台预加载所有分支依赖（默认不勾选，充分尊重用户选择权） */}
      {onPrewarmAllBranchesChange && (
        <label
          className="bl-prewarm-optin"
          data-checked={prewarmAllBranches ? 'true' : undefined}
        >
          <input
            type="checkbox"
            checked={prewarmAllBranches}
            disabled={Boolean(openingPath)}
            onChange={(e) => onPrewarmAllBranchesChange(e.target.checked)}
            data-testid="onboarding-prewarm-checkbox"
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
      )}

      {/* 最近打开列表（最多 5 项，有记录时展示） */}
      {cappedRecent.length > 0 && (
        <div className="space-y-1.5 pt-1" data-testid="recent-repos-section">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium" style={{ color: 'var(--muted)' }}>
              最近打开
            </span>
            <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>
              最多 5 项
            </span>
          </div>
          <div className="bl-onboard-recent-list">
            {cappedRecent.map((item, idx) => {
              const isOpeningThis = openingPath === item.path;
              return (
                <button
                  key={item.path}
                  type="button"
                  disabled={Boolean(openingPath)}
                  onClick={() => void onOpenRepo(item.path)}
                  className="bl-onboard-recent-row group disabled:opacity-60"
                  title={item.path}
                >
                  <div className="flex items-baseline gap-2.5 min-w-0">
                    <span className="mono text-[11px] shrink-0" style={{ color: 'var(--faint)' }}>
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span className="text-[13px] font-medium group-hover:underline underline-offset-4 truncate">
                      {item.name}
                    </span>
                  </div>
                  <span
                    className="mono text-[11px] truncate max-w-[46%] shrink-0"
                    style={{ color: isOpeningThis ? 'var(--accent)' : 'var(--faint)' }}
                  >
                    {isOpeningThis ? '正在加载…' : item.path}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
