import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  RefreshCw,
  Settings,
  XCircle,
} from 'lucide-react';
import { api } from '../../api';
import { useHost } from '../../hooks/useHost';
import type { SettingsTabId } from '../../stores';
import type { DoctorCheck, DoctorResponse } from '../../types';
import { copyTextToClipboard } from '../../ui/clipboard';

interface CheckMeta {
  label: string;
  tier: '核心' | '可选';
  settingsTab?: SettingsTabId;
  settingsLabel?: string;
}

const CHECK_META: Record<DoctorCheck['id'], CheckMeta> = {
  node: { label: 'Node.js 运行时', tier: '核心' },
  git: { label: 'Git 版本控制', tier: '核心' },
  packageManager: { label: '包管理器', tier: '核心' },
  chrome: {
    label: 'Chrome / Chromium',
    tier: '可选',
    settingsTab: 'env',
    settingsLabel: '本机环境',
  },
  codex: {
    label: 'Codex CLI',
    tier: '可选',
    settingsTab: 'agent',
    settingsLabel: 'Agent 设置',
  },
  ai: {
    label: 'AI 模型配置',
    tier: '可选',
    settingsTab: 'ai',
    settingsLabel: 'AI 设置',
  },
  repo: { label: 'Git 工作仓库', tier: '可选' },
};

const STATUS_LABELS: Record<DoctorCheck['status'], string> = {
  ok: '就绪',
  warn: '可选缺项',
  missing: '必需缺失',
};

export function isSafeHttpsUrl(raw?: string): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function formatPlatformLabel(platform?: NodeJS.Platform): string {
  switch (platform) {
    case 'darwin':
      return 'macOS';
    case 'win32':
      return 'Windows';
    case 'linux':
      return 'Linux';
    default:
      return platform || '未知系统';
  }
}

export interface DoctorChecklistProps {
  /** 受控传入已加载的检查报告；省略时组件自行请求 /api/doctor */
  report?: DoctorResponse | null;
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void | Promise<void>;
  /** 仅在非受控模式下生效：延迟至可见时再发请求 */
  enabled?: boolean;
  /** 紧凑排版（用于设置弹窗 EnvTab） */
  compact?: boolean;
  /** 当前所在设置 Tab，避免渲染指向自身的重复快捷入口 */
  currentSettingsTab?: SettingsTabId;
  onOpenSettingsTab?: (tab: SettingsTabId) => void;
  title?: string;
  subtitle?: string;
}

export const DoctorChecklist: React.FC<DoctorChecklistProps> = ({
  report: controlledReport,
  loading: controlledLoading,
  error: controlledError,
  onRefresh,
  enabled = true,
  compact = false,
  currentSettingsTab,
  onOpenSettingsTab,
  title = '本机环境自检',
  subtitle,
}) => {
  const { isDesktop } = useHost();
  const isControlled = controlledReport !== undefined || onRefresh !== undefined;

  const [internalReport, setInternalReport] = useState<DoctorResponse | null>(null);
  const [internalLoading, setInternalLoading] = useState(false);
  const [internalError, setInternalError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const copyTimerRef = useRef<number | null>(null);
  const fetchedOnceRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const fetchInternalDoctor = useCallback(async () => {
    setInternalLoading(true);
    setInternalError(null);
    try {
      const res = await api.getDoctor();
      if (!mountedRef.current) return;
      setInternalReport(res);
    } catch (err) {
      if (!mountedRef.current) return;
      setInternalError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) {
        setInternalLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (isControlled || !enabled || fetchedOnceRef.current) return;
    fetchedOnceRef.current = true;
    void fetchInternalDoctor();
  }, [isControlled, enabled, fetchInternalDoctor]);

  const report = isControlled ? controlledReport ?? null : internalReport;
  const loading = isControlled ? Boolean(controlledLoading) : internalLoading;
  const error = isControlled ? controlledError ?? null : internalError;

  const handleRefresh = useCallback(() => {
    if (onRefresh) {
      void onRefresh();
    } else {
      void fetchInternalDoctor();
    }
  }, [onRefresh, fetchInternalDoctor]);

  const handleCopyCommand = useCallback(async (id: string, command: string) => {
    const ok = await copyTextToClipboard(command);
    if (!ok || !mountedRef.current) return;
    setCopiedId(id);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setCopiedId(null);
    }, 1800);
  }, []);

  const checks = report?.checks ?? [];
  const okCount = checks.filter((c) => c.status === 'ok').length;
  const missingCount = checks.filter((c) => c.status === 'missing').length;
  const warnCount = checks.filter((c) => c.status === 'warn').length;

  return (
    <section data-testid="doctor-checklist" className="space-y-2.5">
      {/* 标题与复检操作栏：顶部单行左右对齐，副标题独占下方一行 */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <h2 className={compact ? 'text-[13px] font-semibold' : 'text-[15.5px] font-semibold'}>
              {title}
            </h2>
            {checks.length > 0 && (
              <span
                className="mono text-[11px] px-2 py-0.5 rounded-full"
                style={{
                  background: 'var(--surface)',
                  color: 'var(--muted)',
                  border: '1px solid var(--hair)',
                }}
              >
                {okCount}/{checks.length} 就绪
              </span>
            )}
            {missingCount > 0 && (
              <span className="bl-status-badge" data-status="missing">
                {missingCount} 项核心缺失
              </span>
            )}
            {missingCount === 0 && warnCount > 0 && (
              <span className="bl-status-badge" data-status="warn">
                {warnCount} 项可选待配
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {report?.platform && (
              <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>
                {formatPlatformLabel(report.platform)}
                {report.version ? ` · v${report.version}` : ''}
              </span>
            )}
            <button
              type="button"
              onClick={handleRefresh}
              disabled={loading}
              data-testid="doctor-refresh-btn"
              className="bl-doctor-mini-btn disabled:opacity-50"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : undefined} />
              <span>{loading ? '检测中…' : '重新检测'}</span>
            </button>
          </div>
        </div>

        {subtitle && (
          <p className="text-[11.5px] leading-snug m-0" style={{ color: 'var(--muted)' }}>
            {subtitle}
          </p>
        )}
      </div>

      {/* 错误提示 */}
      {error && (
        <div
          role="alert"
          className="px-3 py-2 text-xs rounded-lg flex items-center justify-between gap-2"
          style={{
            background: 'var(--bl-missing-bg)',
            color: 'var(--bl-missing-ink)',
            border: '1px solid var(--bl-missing-border)',
          }}
        >
          <span className="break-all">环境检查失败：{error}</span>
          <button type="button" onClick={handleRefresh} className="underline shrink-0">
            重试
          </button>
        </div>
      )}

      {/* 初次加载占位 */}
      {loading && checks.length === 0 ? (
        <div className="py-8 flex items-center justify-center gap-2.5 text-xs" style={{ color: 'var(--muted)' }}>
          <div className="bl-spinner" />
          <span>正在探测 Node.js、Git、Chrome 与 Agent 环境…</span>
        </div>
      ) : checks.length === 0 && !error ? (
        <div className="py-6 text-center text-xs" style={{ color: 'var(--faint)' }}>
          暂未获取到环境检查结果，点击「重新检测」开始探测。
        </div>
      ) : (
        <ul className="bl-doctor-list m-0 p-0 list-none">
          {checks.map((check) => {
            const meta = CHECK_META[check.id] ?? { label: check.id, tier: '可选' as const };
            const isDesktopChrome = isDesktop && check.id === 'chrome';
            const tierLabel = isDesktopChrome ? '桌面轻壳核心依赖' : meta.tier;
            const rawDocsUrl =
              isDesktopChrome && check.status !== 'ok' && !check.docsUrl
                ? 'https://www.google.com/chrome/'
                : check.docsUrl;
            const safeDocsUrl = isSafeHttpsUrl(rawDocsUrl) ? rawDocsUrl : null;
            const showSettingsShortcut =
              Boolean(onOpenSettingsTab && meta.settingsTab) &&
              meta.settingsTab !== currentSettingsTab;
            const isCopied = copiedId === check.id;

            const StatusIcon =
              check.status === 'ok'
                ? CheckCircle2
                : check.status === 'warn'
                  ? AlertTriangle
                  : XCircle;

            return (
              <li
                key={check.id}
                data-doctor-check={check.id}
                data-doctor-status={check.status}
                data-compact={compact ? 'true' : undefined}
                className="bl-doctor-row"
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      <StatusIcon
                        size={14}
                        className="shrink-0"
                        style={{
                          color:
                            check.status === 'ok'
                              ? 'var(--bl-ok-ink)'
                              : check.status === 'warn'
                                ? 'var(--bl-warn-ink)'
                                : 'var(--bl-missing-ink)',
                        }}
                      />
                      <span className="font-semibold text-[12.5px]" style={{ color: 'var(--ink)' }}>
                        {meta.label}
                      </span>
                      <span
                        className="mono text-[10px] px-1.5 py-0.5 rounded"
                        style={{
                          background: 'var(--surface)',
                          color: 'var(--faint)',
                          border: '1px solid var(--hair)',
                        }}
                      >
                        {tierLabel}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {showSettingsShortcut && meta.settingsTab && (
                        <button
                          type="button"
                          onClick={() => onOpenSettingsTab?.(meta.settingsTab!)}
                          data-doctor-settings={meta.settingsTab}
                          className="bl-doctor-mini-btn"
                        >
                          <Settings size={11} />
                          <span>{meta.settingsLabel || '去设置'}</span>
                        </button>
                      )}

                      <span
                        className="bl-status-badge shrink-0"
                        data-status={check.status}
                      >
                        {STATUS_LABELS[check.status]}
                      </span>
                    </div>
                  </div>

                  {isDesktopChrome && (
                    <p
                      className="text-[11px] leading-snug m-0"
                      style={{ color: 'var(--faint)' }}
                    >
                      桌面轻壳核心依赖（支持 Chrome / Canary / Edge / Brave / Arc），用于驱动独立桌面应用窗口与红框抓图。
                    </p>
                  )}

                  <p
                    className="text-[11.5px] leading-snug break-words m-0"
                    style={{ color: 'var(--muted)' }}
                  >
                    {check.detail}
                  </p>

                  {(check.fixCommand || safeDocsUrl) && (
                    <div className="pt-1 flex items-center gap-2 flex-wrap">
                      {check.fixCommand && (
                        <div className="bl-doctor-cmd">
                          <code className="truncate max-w-[260px] sm:max-w-[340px]">
                            {check.fixCommand}
                          </code>
                          <button
                            type="button"
                            onClick={() => void handleCopyCommand(check.id, check.fixCommand!)}
                            data-copy-command={check.id}
                            className="bl-doctor-mini-btn"
                            title={`复制命令：${check.fixCommand}`}
                          >
                            {isCopied ? <Check size={11} /> : <Copy size={11} />}
                            <span>{isCopied ? '已复制' : '复制'}</span>
                          </button>
                        </div>
                      )}

                      {safeDocsUrl && (
                        <a
                          href={safeDocsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-doctor-docs={check.id}
                          className="bl-doctor-mini-btn no-underline"
                        >
                          <span>安装指引</span>
                          <ExternalLink size={11} />
                        </a>
                      )}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
