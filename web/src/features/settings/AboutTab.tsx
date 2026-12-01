import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FolderOpen,
  Info,
  MessageSquarePlus,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { api } from '../../api';
import {
  HOST_LABELS,
  useHost,
  type DesktopUpdateResult,
  type DesktopVersionInfo,
} from '../../hooks/useHost';
import { useUiStore } from '../../stores';
import type { AppConfigResponse, HealthResponse } from '../../types';
import { BrandMark } from '../../ui/BrandMark';
import { copyTextToClipboard } from '../../ui/clipboard';

const NPM_LATEST_URL = 'https://registry.npmjs.org/branch-lens/latest';
const UPDATE_CHECK_TIMEOUT_MS = 4500;
const UPGRADE_COMMAND = 'npx branch-lens@latest';

type UpdateState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date'; latest: string }
  | { kind: 'update-available'; latest: string }
  | { kind: 'not-published'; detail: string }
  | { kind: 'offline'; detail: string }
  | { kind: 'desktop'; result: DesktopUpdateResult };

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

interface AboutTabProps {
  hidden: boolean;
  config: AppConfigResponse | null;
}

export const AboutTab: React.FC<AboutTabProps> = ({ hidden, config }) => {
  const { host, isDesktop, isDesktopBridgeAvailable, desktopBridge } = useHost();
  const desktopUpdateCheckSeq = useUiStore((s) => s.desktopUpdateCheckSeq);
  const openOnboarding = useUiStore((s) => s.openOnboarding);
  const openFeedback = useUiStore((s) => s.openFeedback);
  const useDesktopApi = isDesktop && isDesktopBridgeAvailable && Boolean(desktopBridge);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [desktopVersions, setDesktopVersions] = useState<DesktopVersionInfo | null>(null);
  const [updateState, setUpdateState] = useState<UpdateState>({ kind: 'idle' });
  const [copiedUpgrade, setCopiedUpgrade] = useState(false);

  const mountedRef = useRef(true);
  const fetchedHealthRef = useRef(false);
  const fetchedDesktopVersionsRef = useRef(false);
  const lastHandledUpdateSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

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
    if (
      hidden ||
      !useDesktopApi ||
      !desktopBridge ||
      typeof desktopBridge.getVersions !== 'function' ||
      fetchedDesktopVersionsRef.current
    ) {
      return;
    }
    fetchedDesktopVersionsRef.current = true;
    void desktopBridge
      .getVersions()
      .then((info) => {
        if (mountedRef.current) setDesktopVersions(info);
      })
      .catch(() => {
        // 降级显示共享内核版本
      });
  }, [hidden, useDesktopApi, desktopBridge]);

  const coreVersion = desktopVersions?.coreVersion || health?.version || config?.version || '0.3.6';
  const appVersion = desktopVersions?.appVersion || coreVersion;
  const dataHome = health?.dataHome || config?.dataHome || '~/.branch-lens';
  const port = health?.port ?? config?.port ?? null;
  const hostDisplay = `${HOST_LABELS[host]} (${host})`;

  const handleCheckUpdate = useCallback(async () => {
    if (useDesktopApi && desktopBridge && typeof desktopBridge.checkForUpdates === 'function') {
      setUpdateState({ kind: 'checking' });
      try {
        const result = await desktopBridge.checkForUpdates();
        if (!mountedRef.current) return;
        setUpdateState({ kind: 'desktop', result });
      } catch (err) {
        if (!mountedRef.current) return;
        setUpdateState({
          kind: 'desktop',
          result: {
            status: 'error',
            message: err instanceof Error ? err.message : '检查桌面客户端更新失败，请稍后重试。',
          },
        });
      }
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setUpdateState({ kind: 'checking' });

    const timeoutId = window.setTimeout(() => controller.abort(), UPDATE_CHECK_TIMEOUT_MS);
    try {
      const res = await fetch(NPM_LATEST_URL, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!mountedRef.current) return;
      if (res.status === 404) {
        setUpdateState({
          kind: 'not-published',
          detail: 'npm 仓库尚未发布公开版本的 branch-lens（404），当前为本地或预发布版本。',
        });
        return;
      }
      if (!res.ok) {
        setUpdateState({
          kind: 'offline',
          detail: `检查更新失败（HTTP ${res.status}），请稍后重试。`,
        });
        return;
      }
      const data = (await res.json()) as { version?: unknown };
      if (!mountedRef.current) return;
      const latest = typeof data?.version === 'string' ? data.version.trim() : '';
      if (!latest) {
        setUpdateState({
          kind: 'offline',
          detail: 'npm 响应中未包含有效版本号，请稍后重试。',
        });
        return;
      }
      if (compareSemver(latest, coreVersion) > 0) {
        setUpdateState({ kind: 'update-available', latest });
      } else {
        setUpdateState({ kind: 'up-to-date', latest });
      }
    } catch {
      if (!mountedRef.current) return;
      setUpdateState({
        kind: 'offline',
        detail: '无法连接 npm 仓库（当前网络离线或请求超时），请稍后重试。',
      });
    } finally {
      window.clearTimeout(timeoutId);
    }
  }, [coreVersion, desktopBridge, useDesktopApi]);

  // 响应原生菜单触发的 check-updates 动作
  useEffect(() => {
    if (
      hidden ||
      !useDesktopApi ||
      desktopUpdateCheckSeq === 0 ||
      desktopUpdateCheckSeq <= lastHandledUpdateSeqRef.current
    ) {
      return;
    }
    lastHandledUpdateSeqRef.current = desktopUpdateCheckSeq;
    void handleCheckUpdate();
  }, [hidden, useDesktopApi, desktopUpdateCheckSeq, handleCheckUpdate]);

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

  const handleOpenDataDir = useCallback(() => {
    if (desktopBridge && typeof desktopBridge.openDataDir === 'function') {
      void desktopBridge.openDataDir();
    }
  }, [desktopBridge]);

  const desktopStatusStyle = (status: DesktopUpdateResult['status']): React.CSSProperties => {
    if (status === 'available') {
      return {
        background: 'var(--accent-soft)',
        border: '1px solid color-mix(in srgb, var(--accent) 34%, transparent)',
      };
    }
    if (status === 'up-to-date') {
      return {
        background: 'var(--bl-ok-bg)',
        border: '1px solid var(--bl-ok-border)',
      };
    }
    if (status === 'error') {
      return {
        background: 'var(--bl-missing-bg)',
        border: '1px solid var(--bl-missing-border)',
      };
    }
    return {
      background: 'var(--surface)',
      border: '1px solid var(--hair-strong)',
    };
  };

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
              {useDesktopApi ? `客户端 v${appVersion}` : `v${coreVersion}`}
            </span>
            {useDesktopApi && (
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
            disabled={updateState.kind === 'checking'}
            data-testid="about-check-update-btn"
            className="sheet-btn shrink-0"
          >
            <RefreshCw
              size={12}
              className={updateState.kind === 'checking' ? 'animate-spin' : undefined}
            />
            <span>{updateState.kind === 'checking' ? '检查中…' : '检查更新'}</span>
          </button>
        </div>
      </div>

      {/* 检查更新结果区 */}
      {updateState.kind !== 'idle' && updateState.kind !== 'checking' && (
        <div
          role="status"
          data-testid="about-update-status"
          data-desktop-update-status={
            updateState.kind === 'desktop' ? updateState.result.status : undefined
          }
          className="p-3 rounded-xl space-y-2"
          style={
            updateState.kind === 'desktop'
              ? desktopStatusStyle(updateState.result.status)
              : updateState.kind === 'update-available'
                ? {
                    background: 'var(--accent-soft)',
                    border: '1px solid color-mix(in srgb, var(--accent) 34%, transparent)',
                  }
                : updateState.kind === 'up-to-date'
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
          {updateState.kind === 'desktop' && (
            <div className="space-y-1">
              <div
                className="flex items-center gap-1.5 font-semibold"
                style={{
                  color:
                    updateState.result.status === 'available'
                      ? 'var(--accent)'
                      : updateState.result.status === 'up-to-date'
                        ? 'var(--bl-ok-ink)'
                        : updateState.result.status === 'error'
                          ? 'var(--bl-missing-ink)'
                          : 'var(--ink)',
                }}
              >
                {updateState.result.status === 'available' ? (
                  <Sparkles size={13} />
                ) : updateState.result.status === 'up-to-date' ? (
                  <CheckCircle2 size={13} />
                ) : updateState.result.status === 'error' ? (
                  <AlertTriangle size={13} />
                ) : (
                  <Info size={13} />
                )}
                <span>
                  {updateState.result.status === 'available'
                    ? `发现桌面客户端新版本${updateState.result.latestVersion ? ` v${updateState.result.latestVersion}` : ''}`
                    : updateState.result.status === 'up-to-date'
                      ? '桌面客户端已是最新版本'
                      : updateState.result.status === 'disabled'
                        ? '自动更新未启用'
                        : updateState.result.status === 'checking'
                          ? '正在检查更新…'
                          : '检查更新失败'}
                </span>
              </div>
              <div className="text-[11.5px] leading-relaxed" style={{ color: 'var(--muted)' }}>
                {updateState.result.message}
              </div>
            </div>
          )}

          {updateState.kind === 'update-available' && (
            <>
              <div
                className="flex items-center gap-1.5 font-semibold"
                style={{ color: 'var(--accent)' }}
              >
                <Sparkles size={13} />
                <span>
                  发现新版本 v{updateState.latest}（当前 v{coreVersion}）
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

          {updateState.kind === 'up-to-date' && (
            <div
              className="flex items-center gap-1.5 font-medium"
              style={{ color: 'var(--bl-ok-ink)' }}
            >
              <CheckCircle2 size={13} />
              <span>
                当前已是最新版本（v{coreVersion}，npm 最新 v{updateState.latest}）。
              </span>
            </div>
          )}

          {(updateState.kind === 'not-published' || updateState.kind === 'offline') && (
            <div className="flex items-start gap-1.5" style={{ color: 'var(--muted)' }}>
              <Info size={13} className="shrink-0 mt-0.5" />
              <span>{updateState.detail}</span>
            </div>
          )}
        </div>
      )}

      {/* 运行时元数据卡片 */}
      <div className="bl-about-grid" data-testid="about-runtime-grid">
        <div className="bl-about-cell space-y-1">
          <div className="caps">{useDesktopApi ? '客户端与内核版本' : '当前版本'}</div>
          <div className="mono text-[13px] font-semibold" data-testid="about-field-version">
            {useDesktopApi ? `客户端 v${appVersion}` : `v${coreVersion}`}
          </div>
          {useDesktopApi && (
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
          <div className="caps">当前宿主</div>
          <div className="text-[12.5px] font-semibold" data-testid="about-field-host">
            {hostDisplay}
          </div>
          {isDesktop && (
            <div className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
              原生桥接：{isDesktopBridgeAvailable ? '已就绪' : '未注入'}
            </div>
          )}
        </div>

        <div className="bl-about-cell space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="caps">数据目录</span>
            {useDesktopApi && typeof desktopBridge?.openDataDir === 'function' && (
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

      {/* 桌面端运行时栈卡片（Electron / Chromium / Node / 架构 / 打包态） */}
      {useDesktopApi && desktopVersions && (
        <div className="bl-about-cell space-y-1.5" data-testid="about-desktop-runtime">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="caps">桌面运行时栈</span>
            <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
              {desktopVersions.platform} / {desktopVersions.arch} ·{' '}
              {desktopVersions.packaged ? '已打包发布版' : '本地开发版'}
            </span>
          </div>
          <div className="mono text-[12px] font-medium" style={{ color: 'var(--ink)' }}>
            Electron {desktopVersions.electronVersion} · Chromium {desktopVersions.chromeVersion} ·
            Node {desktopVersions.nodeVersion}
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
