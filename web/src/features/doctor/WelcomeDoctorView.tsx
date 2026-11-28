import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, FolderGit2, FolderOpen, Layers, Sparkles, Eye } from 'lucide-react';
import { api } from '../../api';
import { useHost } from '../../hooks/useHost';
import { useRepoStore, useUiStore } from '../../stores';
import type { DoctorCheck, DoctorResponse } from '../../types';
import { DoctorChecklist, formatPlatformLabel } from './DoctorChecklist';

function repoBasename(repoPath: string): string {
  const normalized = repoPath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] || repoPath;
}

function findCheck(checks: DoctorCheck[], id: DoctorCheck['id']): DoctorCheck | undefined {
  return checks.find((c) => c.id === id);
}

export const WelcomeDoctorView: React.FC = () => {
  const config = useRepoStore((s) => s.config);
  const selectRepo = useRepoStore((s) => s.selectRepo);
  const initRepoInput = useUiStore((s) => s.initRepoInput);
  const setInitRepoInput = useUiStore((s) => s.setInitRepoInput);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const { isDesktop, isDesktopBridgeAvailable, desktopBridge } = useHost();
  const canPickFolder =
    isDesktop && isDesktopBridgeAvailable && typeof desktopBridge?.pickFolder === 'function';

  const [report, setReport] = useState<DoctorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  const mountedRef = useRef(true);

  const loadDoctor = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getDoctor();
      if (!mountedRef.current) return;
      setReport(res);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadDoctor();
    return () => {
      mountedRef.current = false;
    };
  }, [loadDoctor]);

  const handleOpenRepo = useCallback(
    async (targetPath: string) => {
      const trimmed = targetPath.trim();
      if (!trimmed || openingPath) return;
      setOpeningPath(trimmed);
      setOpenError(null);
      try {
        await selectRepo(trimmed);
      } catch (err) {
        if (mountedRef.current) {
          setOpenError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (mountedRef.current) {
          setOpeningPath(null);
        }
      }
    },
    [openingPath, selectRepo],
  );

  const handlePickFolder = useCallback(async () => {
    if (!canPickFolder || openingPath || !desktopBridge) return;
    setOpenError(null);
    try {
      const picked = await desktopBridge.pickFolder();
      if (picked) {
        await handleOpenRepo(picked);
      }
    } catch (err) {
      if (mountedRef.current) {
        setOpenError(err instanceof Error ? err.message : String(err));
      }
    }
  }, [canPickFolder, desktopBridge, handleOpenRepo, openingPath]);

  const capabilitySummary = useMemo(() => {
    const checks = report?.checks ?? [];
    const nodeOk = findCheck(checks, 'node')?.status === 'ok';
    const gitOk = findCheck(checks, 'git')?.status === 'ok';
    const pmOk = findCheck(checks, 'packageManager')?.status === 'ok';
    const chromeCheck = findCheck(checks, 'chrome');
    const codexCheck = findCheck(checks, 'codex');
    const aiCheck = findCheck(checks, 'ai');

    const coreReady = checks.length > 0 && nodeOk && gitOk && pmOk;
    const chromeReady = chromeCheck?.status === 'ok';
    const codexReady = codexCheck?.status === 'ok';
    const aiReady = aiCheck?.status === 'ok';

    const missingOptional: string[] = [];
    if (chromeCheck && !chromeReady) missingOptional.push('Chrome');
    if (codexCheck && !codexReady) missingOptional.push('Codex');
    if (aiCheck && !aiReady) missingOptional.push('AI 模型');

    const degradedGuide =
      checks.length === 0
        ? '正在探测本机依赖与可选能力…'
        : missingOptional.length > 0
          ? `当前缺少 ${missingOptional.join(' / ')} 时仍可直接体验：分支图谱、代码差异、开发历程与实时双预览；按右侧指引补齐后即可解锁截图批注与 Agent 自动修复。`
          : '全部核心与可选能力均已就绪，可直接体验分支图谱、双预览、红框批注与 Codex 任务流。';

    return {
      hasReport: checks.length > 0,
      coreReady,
      chromeReady,
      codexReady,
      aiReady,
      degradedGuide,
    };
  }, [report]);

  const cwdRepoPath = report?.cwdIsGitRepo && report?.cwdRepoPath ? report.cwdRepoPath : null;
  const recentRepos = config?.recentRepos.slice(0, 5) ?? [];
  const versionText = report?.version || config?.version;

  return (
    <main
      className="bl-stage-enter flex-1 min-h-0 overflow-y-auto relative z-10"
      data-testid="welcome-doctor-view"
    >
      <div className="max-w-[1140px] mx-auto px-6 sm:px-10 py-5 space-y-4">
        {/* 头部欢迎定位 + 能力概况 */}
        <header className="bl-doctor-hero space-y-3">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div className="space-y-1 min-w-0">
              <div className="caps flex items-center gap-2 flex-wrap">
                <span>BRANCHLENS · 本地多分支视觉与代码评审工作台</span>
                {versionText && (
                  <span
                    className="mono px-1.5 py-0.5 rounded"
                    style={{
                      background: 'var(--surface)',
                      color: 'var(--muted)',
                      border: '1px solid var(--hair)',
                    }}
                  >
                    v{versionText}
                  </span>
                )}
                {report?.platform && (
                  <span style={{ color: 'var(--faint)' }}>
                    {formatPlatformLabel(report.platform)}
                  </span>
                )}
              </div>
              <h1 className="bl-doctor-hero-title">欢迎使用枝镜</h1>
              <p className="text-[13px] leading-snug max-w-3xl m-0" style={{ color: 'var(--muted)' }}>
                选择一个本地 Git 仓库即可浏览分支拓扑、实时并排预览、核对代码与视觉差异，并将批注任务交付给 Codex 等开发助手。
              </p>
            </div>
          </div>

          {/* 核心 / 可选能力概况三联卡 */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3" data-testid="welcome-capability-overview">
            <div className="bl-doctor-cap-card space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                  <Layers size={13} style={{ color: 'var(--accent)' }} />
                  <span>核心评审流</span>
                </span>
                <span
                  className="bl-status-badge"
                  data-status={
                    !capabilitySummary.hasReport
                      ? 'warn'
                      : capabilitySummary.coreReady
                        ? 'ok'
                        : 'missing'
                  }
                >
                  {!capabilitySummary.hasReport
                    ? '检测中'
                    : capabilitySummary.coreReady
                      ? '立即可用'
                      : '需补核心项'}
                </span>
              </div>
              <p className="text-[11.5px] leading-relaxed m-0" style={{ color: 'var(--muted)' }}>
                分支图谱、逐文件代码差异、开发历程与实时双预览（依赖 Node.js 20+、Git 与包管理器）。
              </p>
            </div>

            <div className="bl-doctor-cap-card space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                  <Eye size={13} style={{ color: 'var(--accent)' }} />
                  <span>视觉批注与截图</span>
                </span>
                <span
                  className="bl-status-badge"
                  data-status={capabilitySummary.chromeReady ? 'ok' : 'warn'}
                >
                  {capabilitySummary.chromeReady ? '已就绪' : '缺 Chrome 可降级'}
                </span>
              </div>
              <p className="text-[11.5px] leading-relaxed m-0" style={{ color: 'var(--muted)' }}>
                {capabilitySummary.chromeReady
                  ? '已检测到本机浏览器，支持分支缩略图、红框批注与响应式断点矩阵。'
                  : '缺少 Chrome 时仍可先使用代码差异、开发历程与实时双预览，稍后再安装即可。'}
              </p>
            </div>

            <div className="bl-doctor-cap-card space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                  <Sparkles size={13} style={{ color: 'var(--accent)' }} />
                  <span>AI 解读与 Agent</span>
                </span>
                <span
                  className="bl-status-badge"
                  data-status={
                    capabilitySummary.aiReady && capabilitySummary.codexReady ? 'ok' : 'warn'
                  }
                >
                  {capabilitySummary.aiReady && capabilitySummary.codexReady
                    ? '全部就绪'
                    : capabilitySummary.aiReady || capabilitySummary.codexReady
                      ? '部分就绪'
                      : '按需配置'}
                </span>
              </div>
              <p className="text-[11.5px] leading-relaxed m-0" style={{ color: 'var(--muted)' }}>
                {capabilitySummary.aiReady && capabilitySummary.codexReady
                  ? 'AI 模型与 Codex CLI 均已就绪，支持自动分支解读与视觉修复任务。'
                  : '未配置时可先使用静态图谱与外部 Agent 报告，随时可在设置中补齐。'}
              </p>
            </div>
          </div>

          <p
            className="text-xs leading-relaxed m-0"
            style={{ color: 'var(--muted)' }}
            data-testid="welcome-degraded-guide"
          >
            {capabilitySummary.degradedGuide}
          </p>
        </header>

        {/* 主体双栏：左仓库接入，右 7 项环境自检 */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* 左栏：仓库接入区 */}
          <section className="bl-doctor-panel lg:col-span-5 space-y-4" aria-label="打开本地 Git 仓库">
            <div className="space-y-1">
              <div className="caps">WORKSPACE ENTRY</div>
              <h2 className="text-[17px] font-semibold">接入本地 Git 仓库</h2>
              <p className="text-xs leading-relaxed m-0" style={{ color: 'var(--muted)' }}>
                所有配置、快照缓存与任务数据均保存在本机数据目录，仅监听 127.0.0.1。
              </p>
            </div>

            {/* 当前目录一键打开高亮卡 */}
            {cwdRepoPath && (
              <div className="bl-doctor-cwd-card space-y-2.5" data-testid="welcome-cwd-repo-card">
                <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--accent)' }}>
                  <FolderGit2 size={14} className="shrink-0" />
                  <span>检测到当前启动目录为 Git 仓库</span>
                </div>
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold truncate">
                    {repoBasename(cwdRepoPath)}
                  </div>
                  <div
                    className="mono text-[11px] break-all mt-0.5"
                    style={{ color: 'var(--muted)' }}
                  >
                    {cwdRepoPath}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={Boolean(openingPath)}
                  onClick={() => void handleOpenRepo(cwdRepoPath)}
                  data-testid="open-cwd-repo-btn"
                  className="sheet-btn sheet-btn-primary w-full"
                >
                  <span>{openingPath === cwdRepoPath ? '正在打开仓库…' : '打开当前目录仓库'}</span>
                  <ArrowRight size={14} />
                </button>
              </div>
            )}

            {/* 桌面客户端原生文件夹选择器 */}
            {canPickFolder && (
              <button
                type="button"
                disabled={Boolean(openingPath)}
                onClick={() => void handlePickFolder()}
                data-testid="welcome-pick-folder-btn"
                className="sheet-btn sheet-btn-accent w-full"
              >
                <FolderOpen size={14} />
                <span>选择文件夹…</span>
              </button>
            )}

            {/* 手动输入仓库绝对路径 */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleOpenRepo(initRepoInput);
              }}
              className="space-y-2.5"
            >
              <label
                htmlFor="bl-welcome-repo-input"
                className="caps block"
              >
                手动输入仓库绝对路径
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="bl-welcome-repo-input"
                  type="text"
                  value={initRepoInput}
                  onChange={(e) => setInitRepoInput(e.target.value)}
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

            {openError && (
              <div
                role="alert"
                className="px-3 py-2 text-xs rounded-lg break-words"
                style={{
                  background: 'var(--bl-missing-bg)',
                  color: 'var(--bl-missing-ink)',
                  border: '1px solid var(--bl-missing-border)',
                }}
              >
                打开仓库失败：{openError}
              </div>
            )}

            {/* 最近打开（最多 5 项） */}
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between">
                <span className="caps">最近打开</span>
                {recentRepos.length > 0 && (
                  <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
                    最多显示 5 项
                  </span>
                )}
              </div>

              {recentRepos.length > 0 ? (
                <div style={{ borderTop: '1px solid var(--hair)' }}>
                  {recentRepos.map((item, idx) => {
                    const isOpeningThis = openingPath === item.path;
                    return (
                      <button
                        key={item.path}
                        type="button"
                        disabled={Boolean(openingPath)}
                        onClick={() => void handleOpenRepo(item.path)}
                        className="w-full text-left py-2.5 flex items-baseline justify-between gap-3 group disabled:opacity-60"
                        style={{ borderBottom: '1px solid var(--hair)' }}
                        title={item.path}
                      >
                        <div className="flex items-baseline gap-2.5 min-w-0">
                          <span className="mono text-[11px] shrink-0" style={{ color: 'var(--faint)' }}>
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <span className="text-[13.5px] font-medium group-hover:underline underline-offset-4 truncate">
                            {item.name}
                          </span>
                        </div>
                        <span
                          className="mono text-[11px] truncate max-w-[180px] shrink-0"
                          style={{ color: isOpeningThis ? 'var(--accent)' : 'var(--faint)' }}
                        >
                          {isOpeningThis ? '正在打开…' : item.path}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div
                  className="py-4 px-3 text-xs flex items-center gap-2"
                  style={{
                    borderTop: '1px solid var(--hair)',
                    color: 'var(--faint)',
                  }}
                >
                  <FolderOpen size={13} className="shrink-0" />
                  <span>暂无最近打开记录，可输入路径或一键打开当前目录仓库。</span>
                </div>
              )}
            </div>

            {/* 快捷设置入口 */}
            <div
              className="pt-3 flex items-center gap-3 flex-wrap text-xs"
              style={{ borderTop: '1px solid var(--hair)' }}
            >
              <button
                type="button"
                onClick={() => setSettingsOpen(true, 'ai')}
                className="sheet-link"
              >
                配置 AI 模型
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true, 'agent')}
                className="sheet-link"
              >
                配置 Agent（Codex）
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true, 'about')}
                className="sheet-link"
              >
                关于枝镜
              </button>
            </div>
          </section>

          {/* 右栏：7 项环境自检清单 */}
          <div className="bl-doctor-panel lg:col-span-7">
            <DoctorChecklist
              report={report}
              loading={loading}
              error={error}
              onRefresh={loadDoctor}
              onOpenSettingsTab={(tab) => setSettingsOpen(true, tab)}
              title="环境自检清单（7 项）"
              subtitle="核心项就绪即可开始浏览与对比；可选增强项缺失时可随时在设置中补齐。"
            />
          </div>
        </div>
      </div>
    </main>
  );
};
