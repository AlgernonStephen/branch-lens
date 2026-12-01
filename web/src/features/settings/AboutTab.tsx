import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Info,
  MessageSquarePlus,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { api } from '../../api';
import { HOST_LABELS, useHost } from '../../hooks/useHost';
import { useUiStore } from '../../stores';
import type {
  AppConfigResponse,
  DesktopInfoResponse,
  DesktopUpdateCheckResponse,
  DesktopUpdatePhase,
  DesktopUpdateStatus,
  HealthResponse,
} from '../../types';
import { BrandMark } from '../../ui/BrandMark';
import { copyTextToClipboard } from '../../ui/clipboard';
import { isSafeHttpsUrl } from '../doctor/DoctorChecklist';

const NPM_LATEST_URL = 'https://registry.npmjs.org/branch-lens/latest';
const GITHUB_RELEASES_URL = 'https://github.com/AlgernonStephen/branch-lens/releases';
const UPDATE_CHECK_TIMEOUT_MS = 4500;
export const DESKTOP_UPDATE_POLL_INTERVAL_MS = 300;
const UPGRADE_COMMAND = 'npx branch-lens@latest';
const RELEASE_NOTES_COLLAPSE_CHARS = 260;

type BrowserUpdateState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date'; latest: string }
  | { kind: 'update-available'; latest: string }
  | { kind: 'not-published'; detail: string }
  | { kind: 'offline'; detail: string };

function parseSemver(version: string): { nums: [number, number, number]; pre: string } | null {
  const cleaned = version.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(cleaned);
  if (!match) return null;
  return {
    nums: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ?? '',
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] > pb.nums[i] ? 1 : -1;
  }
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre);
}

export function formatUpdateBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isTerminalUpdatePhase(phase: DesktopUpdatePhase): boolean {
  return phase === 'idle' || phase === 'completed' || phase === 'manual-dmg' || phase === 'error';
}

function isProgressPhase(phase: DesktopUpdatePhase): boolean {
  return (
    phase === 'checking' ||
    phase === 'downloading' ||
    phase === 'verifying' ||
    phase === 'installing' ||
    phase === 'restarting'
  );
}

function formatPublishedDate(raw?: string): string | null {
  if (!raw) return null;
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return null;
  try {
    return new Date(ts).toISOString().slice(0, 10);
  } catch {
    return null;
  }
}

function resolveReleaseHref(url?: string): string {
  return isSafeHttpsUrl(url) ? url : GITHUB_RELEASES_URL;
}

function computeProgressPercent(status: DesktopUpdateStatus): number {
  if (
    status.phase === 'verifying' ||
    status.phase === 'installing' ||
    status.phase === 'restarting' ||
    status.phase === 'completed'
  ) {
    return 100;
  }
  if (typeof status.percent === 'number' && Number.isFinite(status.percent)) {
    return Math.max(0, Math.min(100, Math.round(status.percent)));
  }
  if (status.totalBytes > 0 && status.downloadedBytes > 0) {
    return Math.max(0, Math.min(99, Math.round((status.downloadedBytes / status.totalBytes) * 100)));
  }
  return 0;
}

function formatInstallPhaseCopy(status: DesktopUpdateStatus): string {
  const percent = computeProgressPercent(status);
  switch (status.phase) {
    case 'checking':
      return '正在检查更新信息…';
    case 'downloading': {
      const dl = formatUpdateBytes(status.downloadedBytes);
      const total = formatUpdateBytes(status.totalBytes);
      if (total) {
        return `正在下载安装包（已下载 ${dl || '0 B'} / ${total} · ${percent}%）`;
      }
      if (dl) {
        return `正在下载安装包（已下载 ${dl}）`;
      }
      return '正在下载安装包…';
    }
    case 'verifying':
      return '正在校验 SHA-256 完整性与签名身份…';
    case 'installing':
      return '正在安全替换应用文件（失败将自动回滚）…';
    case 'restarting':
      return '更新完成！正在重启枝镜…';
    case 'completed':
      return status.targetVersion
        ? `已成功升级至新版本 v${status.targetVersion}！`
        : '已成功升级至新版本！';
    case 'manual-dmg':
      return '已校验并挂载安装包，请在 Finder 窗口中将 BranchLens.app 拖入「应用程序」完成覆盖';
    case 'error':
      return status.error || status.message || '下载或安装更新失败，请重试或前往 GitHub Releases 手动下载。';
    default:
      return status.message || '';
  }
}

interface AboutTabProps {
  hidden: boolean;
  config: AppConfigResponse | null;
}

export const AboutTab: React.FC<AboutTabProps> = ({ hidden, config }) => {
  const { host, isDesktop, isDesktopBridgeAvailable, desktopBridge } = useHost();
  const desktopUpdateCheckSeq = useUiStore((s) => s.desktopUpdateCheckSeq);
  const latestDesktopUpdate = useUiStore((s) => s.latestDesktopUpdate);
  const setLatestDesktopUpdate = useUiStore((s) => s.setLatestDesktopUpdate);
  const openOnboarding = useUiStore((s) => s.openOnboarding);
  const openFeedback = useUiStore((s) => s.openFeedback);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [desktopInfo, setDesktopInfo] = useState<DesktopInfoResponse | null>(null);
  const [desktopChecking, setDesktopChecking] = useState(false);
  const [desktopCheckResult, setDesktopCheckResult] = useState<DesktopUpdateCheckResponse | null>(
    null,
  );
  const [installStatus, setInstallStatus] = useState<DesktopUpdateStatus | null>(null);
  const [notesExpanded, setNotesExpanded] = useState(false);
  const [browserUpdateState, setBrowserUpdateState] = useState<BrowserUpdateState>({ kind: 'idle' });
  const [copiedUpgrade, setCopiedUpgrade] = useState(false);
  const [copiedDmgPath, setCopiedDmgPath] = useState(false);

  const mountedRef = useRef(true);
  const fetchedHealthRef = useRef(false);
  const fetchedDesktopInfoRef = useRef(false);
  const lastHandledUpdateSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const dmgCopyTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const installPhaseRef = useRef<DesktopUpdatePhase>('idle');

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      clearPollTimer();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (dmgCopyTimerRef.current !== null) {
        window.clearTimeout(dmgCopyTimerRef.current);
      }
    };
  }, [clearPollTimer]);

  useEffect(() => {
    if (hidden || fetchedHealthRef.current) return;
    fetchedHealthRef.current = true;
    void api
      .getHealth()
      .then((res) => {
        if (mountedRef.current) setHealth(res);
      })
      .catch(() => {
        // 降级使用 config 中已携带的版本、数据目录与端口字段
      });
  }, [hidden]);

  useEffect(() => {
    if (hidden || !isDesktop || fetchedDesktopInfoRef.current) {
      return;
    }
    fetchedDesktopInfoRef.current = true;
    void api
      .getDesktopInfo()
      .then((info) => {
        if (mountedRef.current) setDesktopInfo(info);
      })
      .catch(() => {
        // 降级显示共享内核版本
      });
  }, [hidden, isDesktop]);

  const coreVersion = desktopInfo?.coreVersion || health?.version || config?.version || '0.4.0';
  const appVersion = desktopInfo?.appVersion || coreVersion;
  const dataHome = desktopInfo?.dataHome || health?.dataHome || config?.dataHome || '~/.branch-lens';
  const port = health?.port ?? config?.port ?? null;
  const isLightShellInfo =
    isDesktop && (!desktopInfo || desktopInfo.shellType === 'macos-chrome-shell');
  const hostDisplay = isLightShellInfo
    ? 'macOS 原生 Chrome 轻壳 · 本机 Chrome 内核'
    : `${HOST_LABELS[host]} (${host})`;

  // 优先展示本次显式检查结果，否则复用启动静默检查缓存的更新结果（秒开展示，无需重复等待网络）
  const effectiveDesktopCheck = desktopCheckResult ?? latestDesktopUpdate;
  const activeInstallPhase = installStatus?.phase ?? 'idle';
  const isInstalling = isProgressPhase(activeInstallPhase);

  const schedulePollStatus = useCallback(() => {
    clearPollTimer();
    pollTimerRef.current = window.setTimeout(() => {
      pollTimerRef.current = null;
      void api
        .getDesktopUpdateStatus()
        .then((next) => {
          if (!mountedRef.current) return;
          installPhaseRef.current = next.phase;
          setInstallStatus(next);
          if (next.phase === 'completed') {
            setLatestDesktopUpdate(null);
            return;
          }
          if (!isTerminalUpdatePhase(next.phase)) {
            schedulePollStatus();
          }
        })
        .catch((err) => {
          if (!mountedRef.current) return;
          // restarting 阶段服务端正准备平滑退出并拉起新版本，此时网络断开属于预期重启行为
          if (installPhaseRef.current === 'restarting') {
            return;
          }
          const message =
            err instanceof Error ? err.message : '读取更新进度中断，请重试或前往 GitHub Releases 手动下载。';
          installPhaseRef.current = 'error';
          setInstallStatus((prev) => ({
            phase: 'error',
            targetVersion: prev?.targetVersion ?? effectiveDesktopCheck?.latestVersion,
            downloadedBytes: prev?.downloadedBytes ?? 0,
            totalBytes: prev?.totalBytes ?? effectiveDesktopCheck?.assetSize ?? 0,
            percent: prev?.percent ?? 0,
            message,
            error: message,
            releaseUrl: prev?.releaseUrl ?? effectiveDesktopCheck?.releaseUrl,
            dmgPath: prev?.dmgPath,
            updatedAt: new Date().toISOString(),
          }));
        });
    }, DESKTOP_UPDATE_POLL_INTERVAL_MS);
  }, [clearPollTimer, effectiveDesktopCheck, setLatestDesktopUpdate]);

  const handleCheckUpdate = useCallback(async () => {
    if (isDesktop) {
      if (isInstalling) return;
      clearPollTimer();
      installPhaseRef.current = 'idle';
      setInstallStatus(null);
      setDesktopChecking(true);
      setNotesExpanded(false);
      try {
        const result = await api.checkDesktopUpdate();
        if (!mountedRef.current) return;
        setDesktopCheckResult(result);
        setLatestDesktopUpdate(result.status === 'available' ? result : null);
      } catch (err) {
        if (!mountedRef.current) return;
        setDesktopCheckResult({
          status: 'error',
          currentVersion: appVersion,
          canAutoInstall: desktopInfo?.canAutoInstall ?? false,
          message: err instanceof Error ? err.message : '检查桌面端更新失败，请检查网络连接后重试。',
        });
      } finally {
        if (mountedRef.current) setDesktopChecking(false);
      }
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBrowserUpdateState({ kind: 'checking' });

    const timeoutId = window.setTimeout(() => controller.abort(), UPDATE_CHECK_TIMEOUT_MS);
    try {
      const res = await fetch(NPM_LATEST_URL, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!mountedRef.current) return;
      if (res.status === 404) {
        setBrowserUpdateState({
          kind: 'not-published',
          detail: 'npm 仓库尚未发布公开版本的 branch-lens（404），当前为本地或预发布版本。',
        });
        return;
      }
      if (!res.ok) {
        setBrowserUpdateState({
          kind: 'offline',
          detail: `检查更新失败（HTTP ${res.status}），请稍后重试。`,
        });
        return;
      }
      const data = (await res.json()) as { version?: unknown };
      if (!mountedRef.current) return;
      const latest = typeof data?.version === 'string' ? data.version.trim() : '';
      if (!latest) {
        setBrowserUpdateState({
          kind: 'offline',
          detail: 'npm 响应中未包含有效版本号，请稍后重试。',
        });
        return;
      }
      if (compareSemver(latest, coreVersion) > 0) {
        setBrowserUpdateState({ kind: 'update-available', latest });
      } else {
        setBrowserUpdateState({ kind: 'up-to-date', latest });
      }
    } catch {
      if (!mountedRef.current) return;
      setBrowserUpdateState({
        kind: 'offline',
        detail: '无法连接 npm 仓库（当前网络离线或请求超时），请稍后重试。',
      });
    } finally {
      window.clearTimeout(timeoutId);
    }
  }, [
    appVersion,
    clearPollTimer,
    coreVersion,
    desktopInfo?.canAutoInstall,
    isDesktop,
    isInstalling,
    setLatestDesktopUpdate,
  ]);

  const handleInstallUpdate = useCallback(async () => {
    if (!isDesktop || isInstalling) return;
    clearPollTimer();
    const payload = effectiveDesktopCheck
      ? {
          ...(effectiveDesktopCheck.downloadUrl
            ? { downloadUrl: effectiveDesktopCheck.downloadUrl }
            : {}),
          ...(effectiveDesktopCheck.sha256 ? { sha256: effectiveDesktopCheck.sha256 } : {}),
          ...(effectiveDesktopCheck.latestVersion
            ? { latestVersion: effectiveDesktopCheck.latestVersion }
            : {}),
          ...(effectiveDesktopCheck.releaseUrl
            ? { releaseUrl: effectiveDesktopCheck.releaseUrl }
            : {}),
        }
      : undefined;

    const initialStatus: DesktopUpdateStatus = {
      phase: 'downloading',
      targetVersion: effectiveDesktopCheck?.latestVersion,
      downloadedBytes: 0,
      totalBytes: effectiveDesktopCheck?.assetSize ?? 0,
      percent: 0,
      message: '正在下载安装包…',
      releaseUrl: effectiveDesktopCheck?.releaseUrl,
      updatedAt: new Date().toISOString(),
    };
    installPhaseRef.current = 'downloading';
    setInstallStatus(initialStatus);

    try {
      const next = await api.installDesktopUpdate(payload);
      if (!mountedRef.current) return;
      installPhaseRef.current = next.phase;
      setInstallStatus(next);
      if (next.phase === 'completed') {
        setLatestDesktopUpdate(null);
        return;
      }
      if (!isTerminalUpdatePhase(next.phase)) {
        schedulePollStatus();
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const message =
        err instanceof Error ? err.message : '启动桌面端更新失败，请重试或前往 GitHub Releases 手动下载。';
      installPhaseRef.current = 'error';
      setInstallStatus({
        phase: 'error',
        targetVersion: effectiveDesktopCheck?.latestVersion,
        downloadedBytes: 0,
        totalBytes: effectiveDesktopCheck?.assetSize ?? 0,
        percent: 0,
        message,
        error: message,
        releaseUrl: effectiveDesktopCheck?.releaseUrl,
        updatedAt: new Date().toISOString(),
      });
    }
  }, [
    clearPollTimer,
    effectiveDesktopCheck,
    isDesktop,
    isInstalling,
    schedulePollStatus,
    setLatestDesktopUpdate,
  ]);

  // 响应 Swift 菜单栏深链 `?action=check-updates` 或原生菜单触发的 check-updates 动作
  useEffect(() => {
    if (
      hidden ||
      !isDesktop ||
      desktopUpdateCheckSeq === 0 ||
      desktopUpdateCheckSeq <= lastHandledUpdateSeqRef.current
    ) {
      return;
    }
    lastHandledUpdateSeqRef.current = desktopUpdateCheckSeq;
    void handleCheckUpdate();
  }, [hidden, isDesktop, desktopUpdateCheckSeq, handleCheckUpdate]);

  const handleCopyUpgrade = useCallback(async () => {
    const ok = await copyTextToClipboard(UPGRADE_COMMAND);
    if (!ok || !mountedRef.current) return;
    setCopiedUpgrade(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setCopiedUpgrade(false);
    }, 1800);
  }, []);

  const handleCopyDmgPath = useCallback(async (dmgPath: string) => {
    const ok = await copyTextToClipboard(dmgPath);
    if (!ok || !mountedRef.current) return;
    setCopiedDmgPath(true);
    if (dmgCopyTimerRef.current !== null) {
      window.clearTimeout(dmgCopyTimerRef.current);
    }
    dmgCopyTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setCopiedDmgPath(false);
    }, 1800);
  }, []);

  const handleOpenDataDir = useCallback(() => {
    if (desktopBridge && typeof desktopBridge.openDataDir === 'function') {
      void desktopBridge.openDataDir().catch(() => {
        // 静默兜底，不崩溃
      });
      return;
    }
    void api.openDesktopDataDir().catch(() => {
      // 静默兜底，不崩溃
    });
  }, [desktopBridge]);

  const isChecking = isDesktop ? desktopChecking : browserUpdateState.kind === 'checking';
  const showDesktopInstallCard = isDesktop && Boolean(installStatus && installStatus.phase !== 'idle');
  const showDesktopCheckCard = isDesktop && !showDesktopInstallCard && Boolean(effectiveDesktopCheck);
  const desktopAssetSizeLabel = formatUpdateBytes(effectiveDesktopCheck?.assetSize);
  const desktopPublishedLabel = formatPublishedDate(effectiveDesktopCheck?.publishedAt);
  const rawReleaseNotes = effectiveDesktopCheck?.releaseNotes?.trim() || '';
  const shouldTruncateNotes =
    rawReleaseNotes.length > RELEASE_NOTES_COLLAPSE_CHARS ||
    rawReleaseNotes.split(/\r?\n/).length > 5;
  const visibleReleaseNotes =
    shouldTruncateNotes && !notesExpanded
      ? `${rawReleaseNotes.slice(0, RELEASE_NOTES_COLLAPSE_CHARS).trimEnd()}…`
      : rawReleaseNotes;

  return (
    <div
      data-settings-tab="about"
      className={hidden ? 'hidden' : 'space-y-4 text-xs'}
      aria-hidden={hidden || undefined}
    >
      {/* 品牌与版本摘要 */}
      <div
        className="pb-3.5 flex items-start justify-between gap-3 flex-wrap"
        style={{ borderBottom: '1px solid var(--hair)' }}
      >
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <BrandMark size={24} />
            <span className="text-[16px] font-semibold">枝镜 · BranchLens</span>
            <span
              className="mono text-[11px] px-2 py-0.5 rounded-full font-semibold"
              data-testid="about-version-badge"
              style={{
                background: 'var(--accent-soft)',
                color: 'var(--accent)',
              }}
            >
              {isDesktop ? `客户端 v${appVersion}` : `v${coreVersion}`}
            </span>
            {isDesktop && (
              <span
                className="mono text-[10.5px] px-2 py-0.5 rounded-full font-medium"
                data-testid="about-core-version-badge"
                style={{
                  background: 'var(--surface)',
                  color: 'var(--muted)',
                  border: '1px solid var(--hair-strong)',
                }}
              >
                内核 v{coreVersion}
              </span>
            )}
          </div>
          <p className="text-[11.5px] leading-relaxed m-0" style={{ color: 'var(--muted)' }}>
            面向前端团队的本地 Git 多分支视觉校图、代码评审与 Agent 协作工作台。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={openFeedback}
            data-testid="about-feedback-btn"
            className="sheet-btn shrink-0"
          >
            <MessageSquarePlus size={12} aria-hidden="true" />
            <span>提交反馈</span>
          </button>

          <button
            type="button"
            onClick={() => void handleCheckUpdate()}
            disabled={isChecking || isInstalling}
            data-testid="about-check-update-btn"
            className="sheet-btn shrink-0"
          >
            <RefreshCw
              size={12}
              className={isChecking || isInstalling ? 'animate-spin' : undefined}
            />
            <span>
              {isChecking
                ? '检查中…'
                : isInstalling
                  ? '更新中…'
                  : effectiveDesktopCheck
                    ? '重新检查'
                    : '检查更新'}
            </span>
          </button>
        </div>
      </div>

      {/* 桌面轻壳：安装与进度态卡片 */}
      {showDesktopInstallCard && installStatus && (
        <div
          role="status"
          aria-live="polite"
          data-testid="about-update-status"
          data-desktop-update-phase={installStatus.phase}
          className="bl-update-card p-3.5 rounded-xl space-y-2.5"
          style={
            installStatus.phase === 'completed'
              ? {
                  background: 'var(--bl-ok-bg)',
                  border: '1px solid var(--bl-ok-border)',
                }
              : installStatus.phase === 'error'
                ? {
                    background: 'var(--bl-missing-bg)',
                    border: '1px solid var(--bl-missing-border)',
                  }
                : installStatus.phase === 'manual-dmg'
                  ? {
                      background: 'var(--bl-warn-bg)',
                      border: '1px solid var(--bl-warn-border)',
                    }
                  : {
                      background: 'var(--accent-soft)',
                      border: '1px solid color-mix(in srgb, var(--accent) 34%, transparent)',
                    }
          }
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div
              className="flex items-center gap-1.5 font-semibold text-[12.5px]"
              style={{
                color:
                  installStatus.phase === 'completed'
                    ? 'var(--bl-ok-ink)'
                    : installStatus.phase === 'error'
                      ? 'var(--bl-missing-ink)'
                      : installStatus.phase === 'manual-dmg'
                        ? 'var(--bl-warn-ink)'
                        : 'var(--accent)',
              }}
            >
              {installStatus.phase === 'completed' ? (
                <CheckCircle2 size={14} />
              ) : installStatus.phase === 'error' ? (
                <AlertTriangle size={14} />
              ) : installStatus.phase === 'manual-dmg' ? (
                <FolderOpen size={14} />
              ) : (
                <Download size={14} />
              )}
              <span>
                {installStatus.phase === 'completed'
                  ? '更新已完成'
                  : installStatus.phase === 'error'
                    ? '更新未能完成'
                    : installStatus.phase === 'manual-dmg'
                      ? '请在访达完成拖入覆盖'
                      : installStatus.targetVersion
                        ? `正在更新至 v${installStatus.targetVersion}`
                        : '正在更新枝镜'}
              </span>
            </div>

            {isProgressPhase(installStatus.phase) && (
              <span className="mono text-[11px] font-semibold" style={{ color: 'var(--accent)' }}>
                {computeProgressPercent(installStatus)}%
              </span>
            )}
          </div>

          {/* 实时进度条（下载 / 校验 / 安装 / 重启阶段） */}
          {isProgressPhase(installStatus.phase) && (
            <div
              className="bl-update-progress-track"
              role="progressbar"
              aria-label="桌面端更新进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={computeProgressPercent(installStatus)}
              data-testid="desktop-update-progress"
              data-phase={installStatus.phase}
            >
              <div
                className="bl-update-progress-fill"
                style={{ width: `${computeProgressPercent(installStatus)}%` }}
              />
            </div>
          )}

          <p className="text-[12px] leading-relaxed m-0" style={{ color: 'var(--ink)' }}>
            {formatInstallPhaseCopy(installStatus)}
          </p>

          {/* manual-dmg：本地已校验 DMG 路径 + 复制 + 重试 + Release 兜底 */}
          {installStatus.phase === 'manual-dmg' && (
            <div className="space-y-2 pt-0.5">
              {installStatus.dmgPath && (
                <div className="bl-doctor-cmd">
                  <code className="truncate max-w-[300px] sm:max-w-[380px]">
                    {installStatus.dmgPath}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyDmgPath(installStatus.dmgPath!)}
                    data-testid="desktop-update-copy-dmg-btn"
                    className="bl-doctor-mini-btn"
                  >
                    {copiedDmgPath ? <Check size={11} /> : <Copy size={11} />}
                    <span>{copiedDmgPath ? '已复制' : '复制路径'}</span>
                  </button>
                </div>
              )}
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => void handleInstallUpdate()}
                  data-testid="desktop-update-retry-btn"
                  className="bl-doctor-mini-btn"
                >
                  <RefreshCw size={11} />
                  <span>重试</span>
                </button>
                <a
                  href={resolveReleaseHref(installStatus.releaseUrl ?? effectiveDesktopCheck?.releaseUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="desktop-update-manual-link"
                  className="bl-doctor-mini-btn no-underline"
                >
                  <span>打开 GitHub Releases</span>
                  <ExternalLink size={11} />
                </a>
              </div>
            </div>
          )}

          {/* error：清晰人话报错 + 重试 + GitHub Releases 手动下载兜底 */}
          {installStatus.phase === 'error' && (
            <div className="flex items-center gap-2 flex-wrap pt-0.5">
              <button
                type="button"
                onClick={() => void handleInstallUpdate()}
                data-testid="desktop-update-retry-btn"
                className="sheet-btn"
              >
                <RefreshCw size={12} />
                <span>重试</span>
              </button>
              <a
                href={resolveReleaseHref(installStatus.releaseUrl ?? effectiveDesktopCheck?.releaseUrl)}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="desktop-update-manual-link"
                className="bl-doctor-mini-btn no-underline"
              >
                <span>前往 GitHub Releases 手动下载</span>
                <ExternalLink size={11} />
              </a>
            </div>
          )}
        </div>
      )}

      {/* 桌面轻壳：检查结果区（已是最新 / 发现新版本卡片 / 检查报错） */}
      {showDesktopCheckCard && effectiveDesktopCheck && (
        <div
          role="status"
          aria-live="polite"
          data-testid="about-update-status"
          data-desktop-update-status={effectiveDesktopCheck.status}
          className="rounded-xl"
        >
          {effectiveDesktopCheck.status === 'up-to-date' && (
            <div
              className="p-3 rounded-xl flex items-center gap-2 font-medium"
              style={{
                background: 'var(--bl-ok-bg)',
                border: '1px solid var(--bl-ok-border)',
                color: 'var(--bl-ok-ink)',
              }}
            >
              <CheckCircle2 size={14} className="shrink-0" />
              <span>
                当前已是最新版本（v{effectiveDesktopCheck.currentVersion || appVersion}）。
              </span>
            </div>
          )}

          {effectiveDesktopCheck.status === 'available' && (
            <div
              data-testid="desktop-update-card"
              className="bl-update-card p-3.5 rounded-xl space-y-2.5"
              style={{
                background: 'var(--accent-soft)',
                border: '1px solid color-mix(in srgb, var(--accent) 34%, transparent)',
              }}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div
                  className="flex items-center gap-1.5 font-semibold text-[13px]"
                  style={{ color: 'var(--accent)' }}
                >
                  <Sparkles size={14} />
                  <span>
                    发现新版本
                    {effectiveDesktopCheck.latestVersion
                      ? ` v${effectiveDesktopCheck.latestVersion}`
                      : ''}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {desktopAssetSizeLabel && (
                    <span
                      className="mono text-[10.5px] px-2 py-0.5 rounded-full"
                      data-testid="desktop-update-asset-size"
                      style={{
                        background: 'var(--bg)',
                        color: 'var(--ink)',
                        border: '1px solid var(--hair-strong)',
                      }}
                    >
                      {desktopAssetSizeLabel}
                    </span>
                  )}
                  {desktopPublishedLabel && (
                    <span className="mono text-[10.5px]" style={{ color: 'var(--muted)' }}>
                      {desktopPublishedLabel}
                    </span>
                  )}
                </div>
              </div>

              {rawReleaseNotes && (
                <div className="space-y-1">
                  <div
                    data-testid="desktop-update-notes"
                    className="bl-update-notes text-[11.5px] leading-relaxed whitespace-pre-wrap break-words"
                  >
                    {visibleReleaseNotes}
                  </div>
                  {shouldTruncateNotes && (
                    <button
                      type="button"
                      onClick={() => setNotesExpanded((prev) => !prev)}
                      data-testid="desktop-update-notes-toggle"
                      className="bl-doctor-mini-btn"
                    >
                      <span>{notesExpanded ? '收起说明' : '展开完整说明'}</span>
                      {notesExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                    </button>
                  )}
                </div>
              )}

              {!effectiveDesktopCheck.canAutoInstall && (
                <p className="text-[11px] leading-relaxed m-0" style={{ color: 'var(--muted)' }}>
                  当前应用目录不可直接覆写；下载并校验 SHA-256 后将在访达自动挂载安装包，拖入「应用程序」即可完成更新。
                </p>
              )}

              <div className="flex items-center gap-2.5 flex-wrap pt-0.5">
                <button
                  type="button"
                  onClick={() => void handleInstallUpdate()}
                  data-testid="desktop-update-install-btn"
                  className="sheet-btn sheet-btn-primary"
                >
                  <Download size={13} />
                  <span>
                    {effectiveDesktopCheck.canAutoInstall ? '立即下载并更新' : '下载并打开安装包'}
                  </span>
                </button>

                <a
                  href={resolveReleaseHref(effectiveDesktopCheck.releaseUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="desktop-update-release-link"
                  className="bl-doctor-mini-btn no-underline"
                >
                  <span>查看 Release 说明</span>
                  <ExternalLink size={11} />
                </a>
              </div>
            </div>
          )}

          {effectiveDesktopCheck.status === 'error' && (
            <div
              className="p-3 rounded-xl space-y-2"
              style={{
                background: 'var(--bl-missing-bg)',
                border: '1px solid var(--bl-missing-border)',
              }}
            >
              <div
                className="flex items-center gap-1.5 font-semibold"
                style={{ color: 'var(--bl-missing-ink)' }}
              >
                <AlertTriangle size={13} />
                <span>检查更新失败</span>
              </div>
              <div className="text-[11.5px] leading-relaxed" style={{ color: 'var(--muted)' }}>
                {effectiveDesktopCheck.message}
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => void handleCheckUpdate()}
                  data-testid="desktop-update-retry-btn"
                  className="bl-doctor-mini-btn"
                >
                  <RefreshCw size={11} />
                  <span>重试</span>
                </button>
                <a
                  href={resolveReleaseHref(effectiveDesktopCheck.releaseUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="desktop-update-manual-link"
                  className="bl-doctor-mini-btn no-underline"
                >
                  <span>前往 GitHub Releases 手动下载</span>
                  <ExternalLink size={11} />
                </a>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 浏览器/CLI 模式检查更新结果区 */}
      {!isDesktop &&
        browserUpdateState.kind !== 'idle' &&
        browserUpdateState.kind !== 'checking' && (
          <div
            role="status"
            data-testid="about-update-status"
            className="p-3 rounded-xl space-y-2"
            style={
              browserUpdateState.kind === 'update-available'
                ? {
                    background: 'var(--accent-soft)',
                    border: '1px solid color-mix(in srgb, var(--accent) 34%, transparent)',
                  }
                : browserUpdateState.kind === 'up-to-date'
                  ? {
                      background: 'var(--bl-ok-bg)',
                      border: '1px solid var(--bl-ok-border)',
                    }
                  : {
                      background: 'var(--surface)',
                      border: '1px solid var(--hair-strong)',
                    }
            }
          >
            {browserUpdateState.kind === 'update-available' && (
              <>
                <div
                  className="flex items-center gap-1.5 font-semibold"
                  style={{ color: 'var(--accent)' }}
                >
                  <Sparkles size={13} />
                  <span>
                    发现新版本 v{browserUpdateState.latest}（当前 v{coreVersion}）
                  </span>
                </div>
                <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                  可在终端运行以下命令立即体验最新版：
                </div>
                <div className="bl-doctor-cmd">
                  <code>{UPGRADE_COMMAND}</code>
                  <button
                    type="button"
                    onClick={() => void handleCopyUpgrade()}
                    data-testid="about-copy-upgrade-btn"
                    className="bl-doctor-mini-btn"
                  >
                    {copiedUpgrade ? <Check size={11} /> : <Copy size={11} />}
                    <span>{copiedUpgrade ? '已复制' : '复制'}</span>
                  </button>
                </div>
              </>
            )}

            {browserUpdateState.kind === 'up-to-date' && (
              <div
                className="flex items-center gap-1.5 font-medium"
                style={{ color: 'var(--bl-ok-ink)' }}
              >
                <CheckCircle2 size={13} />
                <span>
                  当前已是最新版本（v{coreVersion}，npm 最新 v{browserUpdateState.latest}）。
                </span>
              </div>
            )}

            {(browserUpdateState.kind === 'not-published' ||
              browserUpdateState.kind === 'offline') && (
              <div className="flex items-start gap-1.5" style={{ color: 'var(--muted)' }}>
                <Info size={13} className="shrink-0 mt-0.5" />
                <span>{browserUpdateState.detail}</span>
              </div>
            )}
          </div>
        )}

      {/* 运行时元数据卡片 */}
      <div className="bl-about-grid" data-testid="about-runtime-grid">
        <div className="bl-about-cell space-y-1">
          <div className="caps">{isDesktop ? '客户端与内核版本' : '当前版本'}</div>
          <div className="mono text-[13px] font-semibold" data-testid="about-field-version">
            {isDesktop ? `客户端 v${appVersion}` : `v${coreVersion}`}
          </div>
          {isDesktop && (
            <div className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
              共享内核 v{coreVersion}
            </div>
          )}
          {health?.apiLevel !== undefined && (
            <div className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
              API Level {health.apiLevel}
              {health.pid ? ` · PID ${health.pid}` : ''}
            </div>
          )}
        </div>

        <div className="bl-about-cell space-y-1">
          <div className="caps">运行端口</div>
          <div className="mono text-[13px] font-semibold" data-testid="about-field-port">
            {port ? `127.0.0.1:${port}` : '未知'}
          </div>
          <div className="text-[10.5px]" style={{ color: 'var(--faint)' }}>
            仅本机回环监听
          </div>
        </div>

        <div className="bl-about-cell space-y-1">
          <div className="caps">运行形态</div>
          <div className="text-[12.5px] font-semibold" data-testid="about-field-host">
            {hostDisplay}
          </div>
          {isDesktop && (
            <div className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
              原生桌面接口：{isDesktopBridgeAvailable ? '已就绪' : '不可用'}
            </div>
          )}
        </div>

        <div className="bl-about-cell space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="caps">数据目录</span>
            {isDesktop && (
              <button
                type="button"
                onClick={handleOpenDataDir}
                data-testid="about-open-data-dir-btn"
                className="bl-doctor-mini-btn"
              >
                <FolderOpen size={11} />
                <span>打开目录</span>
              </button>
            )}
          </div>
          <div
            className="mono text-[11.5px] break-all leading-snug"
            data-testid="about-field-data-home"
          >
            {dataHome}
          </div>
        </div>
      </div>

      {/* 桌面轻壳运行环境卡片（原生 Swift Chrome 轻壳 · 本机 Chrome 内核 · Node · 架构 · 打包态） */}
      {isDesktop && desktopInfo && (
        <div className="bl-about-cell space-y-1.5" data-testid="about-desktop-runtime">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="caps">桌面运行环境</span>
            <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
              {desktopInfo.platform} / {desktopInfo.arch} ·{' '}
              {desktopInfo.packaged ? '已打包发布版' : '本地开发版'}
            </span>
          </div>
          <div className="mono text-[12px] font-medium" style={{ color: 'var(--ink)' }}>
            {desktopInfo.shellType === 'macos-chrome-shell'
              ? 'macOS 原生 Chrome 轻壳 · 本机 Chrome 内核'
              : '桌面浏览器形态'}{' '}
            · Node {desktopInfo.nodeVersion}
          </div>
          <div className="text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>
            远程更新：
            {desktopInfo.canAutoInstall
              ? '支持应用内一键自动替换并重启（SHA-256 校验，失败自动回滚）'
              : '下载并校验 SHA-256 后自动在访达挂载 DMG 覆盖安装'}
          </div>
        </div>
      )}

      {/* 本地数据隐私说明 + 快捷重开新手引导 */}
      <div
        className="pt-2.5 flex items-center justify-between gap-3 flex-wrap text-[11px] leading-relaxed"
        style={{ borderTop: '1px solid var(--hair)', color: 'var(--faint)' }}
      >
        <span>
          配置、快照缓存、任务与交付报告默认全部保存在本地数据目录，可通过环境变量{' '}
          <span className="mono">BRANCH_LENS_HOME</span> 自定义。
        </span>
        <button
          type="button"
          onClick={openOnboarding}
          data-testid="about-rerun-onboarding-btn"
          className="sheet-link shrink-0 text-[11.5px]"
        >
          重新运行新手引导
        </button>
      </div>
    </div>
  );
};
