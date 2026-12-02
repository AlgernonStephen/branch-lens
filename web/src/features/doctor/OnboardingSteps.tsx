import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  RefreshCw,
  Sparkles,
  Terminal,
  XCircle,
} from 'lucide-react';
import { api } from '../../api';
import { useHost } from '../../hooks/useHost';
import {
  TASK_AGENT_IDS,
  type AiApiProtocol,
  type AiAuthHeaderMode,
  type AiConfigInput,
  type AiProviderType,
  type AppConfigResponse,
  type DoctorCheck,
  type DoctorResponse,
} from '../../types';
import { copyTextToClipboard } from '../../ui/clipboard';
import { LiquidSelect, type LiquidSelectOption } from '../../ui/LiquidSelect';
import {
  countInstalledAgents,
  getAgentMeta,
  resolveDoctorAgentStatuses,
} from '../../ui/taskAgentsMeta';
import {
  CUSTOM_API_PROTOCOL_OPTIONS,
  CUSTOM_AUTH_HEADER_OPTIONS,
  isAiPublicConfigured,
  validateAiBaseUrl,
} from '../settings/presets';
import { isSafeHttpsUrl } from './DoctorChecklist';
import {
  AI_ONBOARDING_PRESETS,
  formatAiProviderLabel,
  getAiPresetById,
  repoBasename,
  type AiPresetId,
} from './onboardingStorage';

const CORE_CHECK_META: ReadonlyArray<{ id: 'node' | 'git' | 'packageManager'; label: string }> = [
  { id: 'node', label: 'Node.js 20+' },
  { id: 'git', label: 'Git' },
  { id: 'packageManager', label: '包管理器' },
];

const DEFAULT_CHROME_DOWNLOAD_URL = 'https://www.google.com/chrome/';
const DEFAULT_MACOS_CHROME_CMD = 'brew install --cask google-chrome';

function findCheck(checks: DoctorCheck[], id: DoctorCheck['id']): DoctorCheck | undefined {
  return checks.find((c) => c.id === id);
}

/* ============================================================================
   Step 1 · 核心环境快检（必需 3 项 + Chrome 可选轻提示）
   ============================================================================ */

export interface Step1EnvCheckProps {
  report: DoctorResponse | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void | Promise<void>;
  onNext: () => void;
}

export const Step1EnvCheck: React.FC<Step1EnvCheckProps> = ({
  report,
  loading,
  error,
  onRefresh,
  onNext,
}) => {
  const { isDesktop } = useHost();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [chromeExpanded, setChromeExpanded] = useState(false);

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

  const handleCopy = useCallback(async (id: string, cmd: string) => {
    const ok = await copyTextToClipboard(cmd);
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
  const coreItems = useMemo(
    () =>
      CORE_CHECK_META.map((meta) => ({
        ...meta,
        check: findCheck(checks, meta.id),
      })),
    [checks],
  );
  const chromeCheck = findCheck(checks, 'chrome');
  const chromeDocsUrl = isSafeHttpsUrl(chromeCheck?.docsUrl) ? chromeCheck?.docsUrl : null;
  const chromeDownloadUrl = chromeDocsUrl ?? DEFAULT_CHROME_DOWNLOAD_URL;
  const chromeInstallCmd = chromeCheck?.fixCommand || DEFAULT_MACOS_CHROME_CMD;
  const chromeReady = chromeCheck?.status === 'ok';

  const hasReport = checks.length > 0;
  const missingCount = coreItems.filter((item) => item.check && item.check.status !== 'ok').length;
  const allCoreReady = hasReport && coreItems.every((item) => item.check?.status === 'ok');

  return (
    <section
      data-testid="onboarding-step-1"
      aria-labelledby="bl-step1-heading"
      className="bl-onboard-step-body space-y-5"
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="space-y-1 min-w-0">
          <h1 id="bl-step1-heading" className="bl-onboard-title">
            {isDesktop ? '先确认本机核心与 Chrome 环境' : '先确认 3 项核心环境'}
          </h1>
          <p className="bl-onboard-subtitle">
            {isDesktop
              ? 'Node.js、Git、包管理器与本机 Chrome / Chromium 内核就绪后，即可获得独立桌面应用窗口、实时双预览与红框批注体验。'
              : 'Node.js、Git 和包管理器就绪后，就能正常看分支树、代码差异和实时双预览。'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void onRefresh()}
          disabled={loading}
          data-testid="doctor-refresh-btn"
          className="bl-doctor-mini-btn shrink-0 disabled:opacity-50"
        >
          <RefreshCw size={12} className={loading ? 'animate-spin' : undefined} />
          <span>{loading ? '检测中…' : '重新检测'}</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="px-3.5 py-2.5 text-xs rounded-xl flex items-center justify-between gap-2"
          style={{
            background: 'var(--bl-missing-bg)',
            color: 'var(--bl-missing-ink)',
            border: '1px solid var(--bl-missing-border)',
          }}
        >
          <span className="break-words">环境检测失败：{error}</span>
          <button
            type="button"
            onClick={() => void onRefresh()}
            className="underline shrink-0 font-medium"
          >
            重试
          </button>
        </div>
      )}

      {loading && !hasReport ? (
        <div
          className="py-10 flex items-center justify-center gap-2.5 text-[13px]"
          style={{ color: 'var(--muted)' }}
        >
          <div className="bl-spinner" />
          <span>正在快速检测本机核心环境…</span>
        </div>
      ) : (
        <div className="space-y-3.5">
          {/* 必需 3 项清单 */}
          <ul className="bl-onboard-core-list m-0 p-0 list-none" data-testid="onboarding-core-list">
            {coreItems.map(({ id, label, check }) => {
              const status = check?.status ?? 'warn';
              const isOk = status === 'ok';
              const safeDocsUrl = isSafeHttpsUrl(check?.docsUrl) ? check?.docsUrl : null;
              const isCopied = copiedId === id;

              return (
                <li
                  key={id}
                  data-onboarding-core-check={id}
                  data-doctor-status={status}
                  className="bl-onboard-core-row"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <span className="mt-0.5 shrink-0" aria-hidden="true">
                        {isOk ? (
                          <CheckCircle2 size={16} style={{ color: 'var(--bl-ok-ink)' }} />
                        ) : (
                          <XCircle size={16} style={{ color: 'var(--bl-missing-ink)' }} />
                        )}
                      </span>
                      <div className="min-w-0 space-y-0.5 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[13.5px] font-semibold" style={{ color: 'var(--ink)' }}>
                            {label}
                          </span>
                          <span className="text-[11px]" style={{ color: 'var(--faint)' }}>
                            必需
                          </span>
                        </div>
                        <p
                          className="text-[12px] leading-relaxed break-words m-0"
                          style={{ color: 'var(--muted)' }}
                        >
                          {check?.detail ?? '等待检测结果'}
                        </p>
                      </div>
                    </div>

                    <span
                      className="bl-status-badge shrink-0"
                      data-status={isOk ? 'ok' : 'missing'}
                    >
                      {isOk ? '已就绪' : '需补齐'}
                    </span>
                  </div>

                  {!isOk && (check?.fixCommand || safeDocsUrl) && (
                    <div className="mt-2.5 pl-[26px] flex items-center gap-2 flex-wrap">
                      {check?.fixCommand && (
                        <div className="bl-doctor-cmd">
                          <code className="truncate max-w-[230px] sm:max-w-[340px]">
                            {check.fixCommand}
                          </code>
                          <button
                            type="button"
                            onClick={() => void handleCopy(id, check.fixCommand!)}
                            data-copy-command={id}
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
                          data-doctor-docs={id}
                          className="bl-doctor-mini-btn no-underline"
                        >
                          <span>安装指引</span>
                          <ExternalLink size={11} />
                        </a>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {/* Chrome 环境确认：桌面轻壳模式直接明确展示，非桌面模式保留清爽可选轻提示 */}
          {hasReport && isDesktop && (
            <div
              data-testid="onboarding-chrome-check"
              data-chrome-ready={chromeReady ? 'true' : 'false'}
              data-ready={chromeReady ? 'true' : 'false'}
              className="bl-onboard-chrome-card space-y-2.5"
            >
              {chromeReady ? (
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <CheckCircle2
                      size={16}
                      className="mt-0.5 shrink-0"
                      style={{ color: 'var(--bl-ok-ink)' }}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 space-y-1 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[13.5px] font-semibold" style={{ color: 'var(--ink)' }}>
                          本机 Chrome / Chromium 内核
                        </span>
                        <span className="text-[11px]" style={{ color: 'var(--bl-ok-ink)' }}>
                          桌面轻壳驱动
                        </span>
                      </div>
                      <p
                        className="text-[12px] leading-relaxed m-0"
                        style={{ color: 'var(--muted)' }}
                      >
                        用于驱动桌面独立应用窗口、红框视觉批注与离线报告抓图（支持 Chrome / Canary / Edge / Brave / Arc）。
                      </p>
                      {chromeCheck?.detail && (
                        <p
                          className="mono text-[11px] leading-snug break-all m-0"
                          style={{ color: 'var(--faint)' }}
                        >
                          {chromeCheck.detail}
                        </p>
                      )}
                    </div>
                  </div>
                  <span className="bl-status-badge shrink-0" data-status="ok">
                    已就绪
                  </span>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <AlertTriangle
                        size={16}
                        className="mt-0.5 shrink-0"
                        style={{ color: 'var(--bl-warn-ink)' }}
                        aria-hidden="true"
                      />
                      <div className="min-w-0 space-y-1 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[13.5px] font-semibold" style={{ color: 'var(--ink)' }}>
                            本机 Chrome / Chromium 内核
                          </span>
                          <span className="text-[11px]" style={{ color: 'var(--bl-warn-ink)' }}>
                            推荐安装
                          </span>
                        </div>
                        <p
                          className="text-[12px] leading-relaxed m-0"
                          style={{ color: 'var(--ink)' }}
                        >
                          未检测到本机 Chrome / Edge / Brave / Arc，当前已临时回退到系统默认浏览器；分支树与代码对比可照常使用，装好 Chrome 后即可获得独立应用窗口与红框抓图。
                        </p>
                      </div>
                    </div>
                    <span className="bl-status-badge shrink-0" data-status="warn">
                      已回退默认浏览器
                    </span>
                  </div>

                  <div className="pl-[26px] flex items-center gap-2 flex-wrap">
                    <a
                      href={chromeDownloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="onboarding-chrome-download-btn"
                      data-doctor-docs="chrome"
                      className="bl-doctor-mini-btn no-underline"
                    >
                      <span>下载 Chrome 官方版</span>
                      <ExternalLink size={11} />
                    </a>

                    <div className="bl-doctor-cmd">
                      <code className="truncate max-w-[230px] sm:max-w-[320px]">
                        {chromeInstallCmd}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopy('chrome', chromeInstallCmd)}
                        data-copy-command="chrome"
                        data-testid="onboarding-chrome-copy-btn"
                        className="bl-doctor-mini-btn"
                        title={`复制命令：${chromeInstallCmd}`}
                      >
                        {copiedId === 'chrome' ? <Check size={11} /> : <Copy size={11} />}
                        <span>{copiedId === 'chrome' ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {hasReport && !isDesktop && (
            <div
              data-testid="onboarding-chrome-hint"
              data-chrome-ready={chromeReady ? 'true' : 'false'}
              className="bl-onboard-chrome-hint"
            >
              {chromeReady ? (
                <div className="flex items-center gap-2 text-[12.5px]">
                  <CheckCircle2 size={14} className="shrink-0" style={{ color: 'var(--bl-ok-ink)' }} />
                  <span style={{ color: 'var(--muted)' }}>
                    可选增强 · Chrome 截图与批注已就绪（兼容 Canary / Edge / Brave / Arc）
                  </span>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="text-[12px] leading-relaxed" style={{ color: 'var(--muted)' }}>
                      可选增强 · 未检测到 Chrome / Edge / Brave / Arc（不影响代码差异、开发历程与实时预览，截图批注稍后补齐即可）
                    </div>
                    {(chromeCheck?.fixCommand || chromeDocsUrl) && (
                      <button
                        type="button"
                        onClick={() => setChromeExpanded((prev) => !prev)}
                        aria-expanded={chromeExpanded}
                        data-testid="onboarding-chrome-toggle"
                        className="bl-doctor-mini-btn shrink-0"
                      >
                        <span>{chromeExpanded ? '收起' : '安装方式'}</span>
                        {chromeExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                      </button>
                    )}
                  </div>

                  {chromeExpanded && (
                    <div
                      className="pt-2 space-y-2"
                      style={{ borderTop: '1px solid var(--hair)' }}
                      data-testid="onboarding-chrome-details"
                    >
                      {chromeCheck?.detail && (
                        <p
                          className="text-[11.5px] leading-relaxed m-0"
                          style={{ color: 'var(--muted)' }}
                        >
                          {chromeCheck.detail}
                        </p>
                      )}
                      <div className="flex items-center gap-2 flex-wrap">
                        {chromeCheck?.fixCommand && (
                          <div className="bl-doctor-cmd">
                            <code className="truncate max-w-[230px] sm:max-w-[340px]">
                              {chromeCheck.fixCommand}
                            </code>
                            <button
                              type="button"
                              onClick={() => void handleCopy('chrome', chromeCheck.fixCommand!)}
                              data-copy-command="chrome"
                              className="bl-doctor-mini-btn"
                              title={`复制命令：${chromeCheck.fixCommand}`}
                            >
                              {copiedId === 'chrome' ? <Check size={11} /> : <Copy size={11} />}
                              <span>{copiedId === 'chrome' ? '已复制' : '复制'}</span>
                            </button>
                          </div>
                        )}
                        {chromeDocsUrl && (
                          <a
                            href={chromeDocsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-doctor-docs="chrome"
                            className="bl-doctor-mini-btn no-underline"
                          >
                            <span>下载 Chrome</span>
                            <ExternalLink size={11} />
                          </a>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 底部统一操作栏 */}
      <footer className="bl-onboard-footer">
        <div className="text-[12px]" style={{ color: 'var(--muted)' }}>
          {!hasReport
            ? '正在检测…'
            : allCoreReady
              ? isDesktop && !chromeReady
                ? '3 项核心环境已就绪（可先继续使用，稍后补装 Chrome）'
                : isDesktop
                  ? '核心环境与本机 Chrome 已全部就绪'
                  : '3 项核心环境已全部就绪'
              : `有 ${missingCount} 项核心环境待补齐，也可先继续浏览`}
        </div>
        <div className="flex items-center gap-2.5 flex-wrap justify-end">
          {!allCoreReady && hasReport && (
            <button
              type="button"
              onClick={() => void onRefresh()}
              disabled={loading}
              className="sheet-btn"
            >
              重新检测
            </button>
          )}
          <button
            type="button"
            onClick={onNext}
            data-testid="onboarding-next-btn"
            className={allCoreReady ? 'sheet-btn sheet-btn-primary' : 'sheet-btn'}
          >
            <span>{allCoreReady ? '下一步：选择项目' : '仍要继续'}</span>
            <ArrowRight size={14} />
          </button>
        </div>
      </footer>
    </section>
  );
};

/* ============================================================================
   Step 3 · 配置 AI 解读（可选 · 卡片内直接配置 + LiquidSelect）
   ============================================================================ */

export interface AiOnboardingDraft {
  presetId: AiPresetId;
  provider: Exclude<AiProviderType, 'none' | 'codex-agent'>;
  baseUrl: string;
  model: string;
  apiProtocol: AiApiProtocol;
  authHeader: AiAuthHeaderMode;
  apiKey: string;
  dirty: boolean;
}

export interface Step3AiConfigProps {
  config: AppConfigResponse | null;
  draft: AiOnboardingDraft;
  onDraftChange: (patch: Partial<AiOnboardingDraft>) => void;
  onSaveAi: (payload: AiConfigInput) => Promise<void>;
  onPrev: () => void;
  onSkip: () => void;
  onSavedNext: () => void;
}

export const Step3AiConfig: React.FC<Step3AiConfigProps> = ({
  config,
  draft,
  onDraftChange,
  onSaveAi,
  onPrev,
  onSkip,
  onSavedNext,
}) => {
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [baseUrlError, setBaseUrlError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const presetOptions = useMemo<ReadonlyArray<LiquidSelectOption<AiPresetId>>>(
    () =>
      AI_ONBOARDING_PRESETS.map((item) => ({
        value: item.id,
        label: item.label,
        hint: item.hint,
      })),
    [],
  );

  const currentPreset = getAiPresetById(draft.presetId);
  const isCustomProvider = draft.provider === 'custom';
  const isNoKeyCustom = isCustomProvider && draft.authHeader === 'none';
  const isSameSavedProvider = config?.ai.provider === draft.provider;
  const hasExistingKeyForCurrent = Boolean(isSameSavedProvider && config?.ai.hasApiKey);
  const hasCodexAgentAi = config?.ai.provider === 'codex-agent';
  const hasExistingNoKeyCustom = Boolean(
    config?.ai.provider === 'custom' &&
      (config.ai.requiresApiKey === false || config.ai.authHeader === 'none') &&
      config.ai.baseUrl?.trim(),
  );
  const hasAnyExistingAi = isAiPublicConfigured(config?.ai);
  const keepExistingOnly = hasAnyExistingAi && !draft.dirty && !draft.apiKey.trim();

  const validateCurrentBaseUrl = useCallback((): string | null => {
    const trimmed = draft.baseUrl.trim();
    if (draft.presetId === 'custom' && !trimmed) {
      return '请填写自定义服务商的 Base URL（以 http:// 或 https:// 开头）';
    }
    return validateAiBaseUrl(trimmed);
  }, [draft.baseUrl, draft.presetId]);

  const handlePresetChange = useCallback(
    (nextPresetId: AiPresetId) => {
      const preset = getAiPresetById(nextPresetId);
      onDraftChange({
        presetId: nextPresetId,
        provider: preset.provider,
        baseUrl: preset.baseUrl,
        model: preset.model,
        apiProtocol: preset.apiProtocol ?? 'openai-chat',
        authHeader: preset.authHeader ?? 'auto',
        dirty: true,
      });
      setBaseUrlError(null);
      setTestResult(null);
      setSaveError(null);
    },
    [onDraftChange],
  );

  const handleTest = useCallback(async () => {
    const urlErr = validateCurrentBaseUrl();
    if (urlErr) {
      setBaseUrlError(urlErr);
      setTestResult({ ok: false, text: urlErr });
      return;
    }
    setBaseUrlError(null);
    setSaveError(null);
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testAi({
        provider: draft.provider,
        baseUrl: draft.baseUrl.trim(),
        model: draft.model.trim(),
        ...(draft.provider === 'custom'
          ? {
              apiProtocol: draft.apiProtocol,
              authHeader: draft.authHeader,
            }
          : {}),
        ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
      });
      if (!mountedRef.current) return;
      setTestResult({
        ok: true,
        text: `✓ 连通成功 · ${res.model} (${res.latencyMs}ms)`,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setTestResult({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current) {
        setTesting(false);
      }
    }
  }, [
    draft.apiKey,
    draft.apiProtocol,
    draft.authHeader,
    draft.baseUrl,
    draft.model,
    draft.provider,
    validateCurrentBaseUrl,
  ]);

  const handleSaveAndContinue = useCallback(async () => {
    if (keepExistingOnly) {
      onSavedNext();
      return;
    }
    const urlErr = validateCurrentBaseUrl();
    if (urlErr) {
      setBaseUrlError(urlErr);
      return;
    }
    if (!isNoKeyCustom && !draft.apiKey.trim() && !hasExistingKeyForCurrent) {
      setSaveError('请先填写 API Key，或点击「先跳过，以后再配」。');
      return;
    }
    setBaseUrlError(null);
    setSaveError(null);
    setSaving(true);
    try {
      await onSaveAi({
        provider: draft.provider,
        baseUrl: draft.baseUrl.trim(),
        model: draft.model.trim(),
        ...(draft.provider === 'custom'
          ? {
              apiProtocol: draft.apiProtocol,
              authHeader: draft.authHeader,
            }
          : {}),
        ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
      });
      if (!mountedRef.current) return;
      onDraftChange({ apiKey: '', dirty: false });
      onSavedNext();
    } catch (err) {
      if (!mountedRef.current) return;
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  }, [
    draft.apiKey,
    draft.apiProtocol,
    draft.authHeader,
    draft.baseUrl,
    draft.model,
    draft.provider,
    hasExistingKeyForCurrent,
    isNoKeyCustom,
    keepExistingOnly,
    onDraftChange,
    onSaveAi,
    onSavedNext,
    validateCurrentBaseUrl,
  ]);

  const canTest =
    (isNoKeyCustom
      ? Boolean(draft.baseUrl.trim())
      : Boolean(draft.apiKey.trim() || hasExistingKeyForCurrent)) &&
    !testing &&
    !saving;
  const canSave =
    (keepExistingOnly ||
      (isNoKeyCustom
        ? Boolean(draft.baseUrl.trim())
        : Boolean(draft.apiKey.trim() || hasExistingKeyForCurrent))) &&
    !saving;

  return (
    <section
      data-testid="onboarding-step-3"
      aria-labelledby="bl-step3-heading"
      className="bl-onboard-step-body space-y-4"
    >
      <div className="space-y-2">
        <div className="space-y-1">
          <h1 id="bl-step3-heading" className="bl-onboard-title">
            配置 AI 解读
          </h1>
          <p className="bl-onboard-subtitle">
            配置后，枝镜可以帮你用大白话总结每个分支改了什么，并辅助生成视觉差异说明。
          </p>
        </div>

        <div
          className="bl-onboard-optional-note"
          data-testid="onboarding-ai-optional-banner"
        >
          <Sparkles size={14} className="shrink-0" style={{ color: 'var(--accent)' }} />
          <span>可选 · 不配也能正常看分支树、代码差异和实时对比</span>
        </div>
      </div>

      {/* 本机已有 AI 配置时清晰提示 */}
      {hasAnyExistingAi && (
        <div
          className="bl-onboard-existing-bar"
          data-testid="onboarding-ai-configured-status"
        >
          <CheckCircle2 size={14} className="shrink-0" style={{ color: 'var(--bl-ok-ink)' }} />
          <span className="min-w-0 break-words">
            {hasCodexAgentAi
              ? '本机已配置复用 Codex CLI 解读分支差异，可直接保留或下方切换 API。'
              : hasExistingNoKeyCustom
                ? `本机已配置 ${formatAiProviderLabel(config?.ai.provider)}（免密模式）${config?.ai.model ? ` · ${config.ai.model}` : ''}，可直接保留或下方替换。`
                : `本机已配置 ${formatAiProviderLabel(config?.ai.provider)}${config?.ai.model ? ` · ${config.ai.model}` : ''}${config?.ai.apiKeyMasked ? `（${config.ai.apiKeyMasked}）` : ''}，可直接保留或下方替换。`}
          </span>
        </div>
      )}

      {/* 卡片内直接表单配置 */}
      <div className="space-y-3.5">
        <div className="space-y-1.5">
          <label
            className="block text-[12px] font-medium"
            style={{ color: 'var(--muted)' }}
          >
            选择服务商预设
          </label>
          <LiquidSelect
            value={draft.presetId}
            options={presetOptions}
            onChange={handlePresetChange}
            ariaLabel="选择 AI 服务商预设"
            size="md"
            fullWidth
            maxMenuWidth={560}
            testId="onboarding-ai-preset-select"
          />
        </div>

        {isCustomProvider && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" data-testid="onboarding-custom-protocol-row">
            <div className="space-y-1.5 min-w-0">
              <label
                className="block text-[12px] font-medium"
                style={{ color: 'var(--muted)' }}
              >
                接口协议
              </label>
              <LiquidSelect
                value={draft.apiProtocol}
                options={CUSTOM_API_PROTOCOL_OPTIONS}
                onChange={(next) => {
                  onDraftChange({ apiProtocol: next, dirty: true });
                  setTestResult(null);
                  setSaveError(null);
                }}
                ariaLabel="选择自定义接口协议"
                size="md"
                fullWidth
                maxMenuWidth={380}
                testId="onboarding-ai-protocol-select"
              />
            </div>
            <div className="space-y-1.5 min-w-0">
              <label
                className="block text-[12px] font-medium"
                style={{ color: 'var(--muted)' }}
              >
                鉴权方式
              </label>
              <LiquidSelect
                value={draft.authHeader}
                options={CUSTOM_AUTH_HEADER_OPTIONS}
                onChange={(next) => {
                  onDraftChange({ authHeader: next, dirty: true });
                  setTestResult(null);
                  setSaveError(null);
                }}
                ariaLabel="选择自定义鉴权方式"
                size="md"
                fullWidth
                maxMenuWidth={360}
                testId="onboarding-ai-auth-select"
              />
            </div>
          </div>
        )}

        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <label
                htmlFor="bl-onboard-ai-key"
                className="text-[12px] font-medium"
                style={{ color: 'var(--muted)' }}
              >
                API Key
              </label>
              {isNoKeyCustom && (
                <span
                  data-testid="onboarding-ai-nokey-badge"
                  className="bl-ai-subtle-pill"
                >
                  可选 · 免密模式
                </span>
              )}
            </div>
            <div className="flex items-baseline gap-3 flex-wrap">
              {draft.presetId === 'deepseek' && !hasExistingKeyForCurrent && (
                <a
                  href="https://platform.deepseek.com/api_keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="onboarding-deepseek-key-link"
                  className="text-[11px] hover:underline"
                  style={{ color: 'var(--accent)' }}
                >
                  获取 DeepSeek API Key ↗
                </a>
              )}
              <span className="text-[11px]" style={{ color: 'var(--faint)' }}>
                仅存本机 ~/.branch-lens/config.json
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              id="bl-onboard-ai-key"
              type="password"
              value={draft.apiKey}
              onChange={(e) => {
                onDraftChange({ apiKey: e.target.value, dirty: true });
                setTestResult(null);
                setSaveError(null);
              }}
              placeholder={
                isNoKeyCustom
                  ? '本地免密服务可留空（如 Ollama / LM Studio）'
                  : hasExistingKeyForCurrent
                    ? `留空保持现有 Key（${config?.ai.apiKeyMasked || '已保存'}），或输入新 Key 替换`
                    : currentPreset.keyPlaceholder
              }
              data-testid="onboarding-ai-key-input"
              className="sheet-input flex-1 h-9 text-xs mono min-w-0"
              autoComplete="off"
            />
            <button
              type="button"
              onClick={() => void handleTest()}
              disabled={!canTest}
              data-testid="onboarding-ai-test-btn"
              className="sheet-btn shrink-0"
            >
              {testing ? '测试中…' : '测试连通性'}
            </button>
          </div>
          {testResult && (
            <div
              role="status"
              aria-live="polite"
              data-testid="onboarding-ai-test-result"
              data-test-ok={testResult.ok ? 'true' : 'false'}
              className="text-[12px] mono pt-0.5 break-words"
              style={{
                color: testResult.ok ? 'var(--bl-ok-ink)' : 'var(--bl-missing-ink)',
              }}
            >
              {testResult.text}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5 min-w-0">
            <label
              htmlFor="bl-onboard-ai-baseurl"
              className="block text-[12px] font-medium"
              style={{ color: 'var(--muted)' }}
            >
              Base URL
            </label>
            <input
              id="bl-onboard-ai-baseurl"
              type="text"
              value={draft.baseUrl}
              aria-invalid={baseUrlError ? 'true' : undefined}
              onChange={(e) => {
                const next = e.target.value;
                onDraftChange({ baseUrl: next, dirty: true });
                if (baseUrlError && !validateAiBaseUrl(next) && (draft.presetId !== 'custom' || next.trim())) {
                  setBaseUrlError(null);
                }
                setTestResult(null);
                setSaveError(null);
              }}
              onBlur={() => setBaseUrlError(validateCurrentBaseUrl())}
              placeholder={
                currentPreset.baseUrl ||
                (isNoKeyCustom ? 'http://127.0.0.1:11434/v1' : 'https://your-endpoint/v1')
              }
              data-testid="onboarding-ai-baseurl-input"
              className="sheet-input w-full h-9 text-xs mono"
            />
            {baseUrlError && (
              <div
                role="alert"
                data-testid="onboarding-ai-baseurl-error"
                className="text-[11.5px] leading-snug"
                style={{ color: 'var(--bl-missing-ink)' }}
              >
                {baseUrlError}
              </div>
            )}
          </div>

          <div className="space-y-1.5 min-w-0">
            <label
              htmlFor="bl-onboard-ai-model"
              className="block text-[12px] font-medium"
              style={{ color: 'var(--muted)' }}
            >
              模型名称
            </label>
            <input
              id="bl-onboard-ai-model"
              type="text"
              value={draft.model}
              onChange={(e) => {
                onDraftChange({ model: e.target.value, dirty: true });
                setTestResult(null);
                setSaveError(null);
              }}
              placeholder={
                currentPreset.model ||
                (isNoKeyCustom ? '例如 qwen2.5:7b' : '例如 deepseek-flash')
              }
              data-testid="onboarding-ai-model-input"
              className="sheet-input w-full h-9 text-xs mono"
            />
          </div>
        </div>

        {saveError && (
          <div
            role="alert"
            className="px-3 py-2 text-xs rounded-xl break-words"
            style={{
              background: 'var(--bl-missing-bg)',
              color: 'var(--bl-missing-ink)',
              border: '1px solid var(--bl-missing-border)',
            }}
          >
            {saveError}
          </div>
        )}
      </div>

      {/* 底部统一操作栏 */}
      <footer className="bl-onboard-footer">
        <button
          type="button"
          onClick={onPrev}
          data-testid="onboarding-prev-btn"
          className="sheet-btn"
        >
          <ArrowLeft size={14} />
          <span>上一步</span>
        </button>

        <div className="flex items-center gap-2.5 flex-wrap justify-end">
          <button
            type="button"
            onClick={onSkip}
            disabled={saving}
            data-testid="onboarding-ai-skip-btn"
            className="bl-onboard-ghost-btn"
          >
            先跳过，以后再配
          </button>
          <button
            type="button"
            onClick={() => void handleSaveAndContinue()}
            disabled={!canSave}
            data-testid="onboarding-ai-save-btn"
            className="sheet-btn sheet-btn-primary"
          >
            <span>
              {saving
                ? '保存中…'
                : keepExistingOnly
                  ? '保留配置并继续'
                  : '保存并继续'}
            </span>
            <ArrowRight size={14} />
          </button>
        </div>
      </footer>
    </section>
  );
};

/* ============================================================================
   Step 4 · 可选 · 编程助手 CLI（多 Agent）& 完成进入
   ============================================================================ */

export interface Step4CodexFinishProps {
  report: DoctorResponse | null;
  config?: AppConfigResponse | null;
  doctorLoading: boolean;
  onRecheckDoctor: () => void | Promise<void>;
  selectedRepoPath: string | null;
  aiConfigured: boolean;
  onPrev: () => void;
  onFinish: () => void;
}

export const Step4CodexFinish: React.FC<Step4CodexFinishProps> = ({
  report,
  config = null,
  doctorLoading,
  onRecheckDoctor,
  selectedRepoPath,
  aiConfigured,
  onPrev,
  onFinish,
}) => {
  const [copiedAgentId, setCopiedAgentId] = useState<string | null>(null);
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

  const agentStatuses = useMemo(
    () => resolveDoctorAgentStatuses(report, config),
    [report, config],
  );
  const installedCount = countInstalledAgents(agentStatuses);
  const anyReady = installedCount > 0;

  const handleCopyAgentCmd = useCallback(async (agentId: string, cmd: string) => {
    const ok = await copyTextToClipboard(cmd);
    if (!ok || !mountedRef.current) return;
    setCopiedAgentId(agentId);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setCopiedAgentId(null);
    }, 1800);
  }, []);

  return (
    <section
      data-testid="onboarding-step-4"
      aria-labelledby="bl-step4-heading"
      className="bl-onboard-step-body space-y-5"
    >
      <div className="space-y-2">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="space-y-1 min-w-0 flex-1">
            <h1 id="bl-step4-heading" className="bl-onboard-title">
              可选 · 编程助手 CLI（多 Agent）
            </h1>
            <p className="bl-onboard-subtitle">
              支持任意已安装的官方 CLI 在隔离 git worktree 内派发改代码任务或跨 Agent 多方案赛马，不影响主工作区。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onRecheckDoctor()}
            disabled={doctorLoading}
            data-testid="recheck-codex-btn"
            className="bl-doctor-mini-btn shrink-0 disabled:opacity-50"
          >
            <RefreshCw size={12} className={doctorLoading ? 'animate-spin' : undefined} />
            <span>{doctorLoading ? '检测中…' : '重新检测'}</span>
          </button>
        </div>

        <div
          className="bl-onboard-optional-note"
          data-testid="onboarding-codex-optional-banner"
        >
          <Terminal size={14} className="shrink-0" style={{ color: 'var(--accent)' }} />
          <span>可选 · 即使暂不安装，也能完整使用分支树、实时双预览、代码对比与开发历程</span>
        </div>
      </div>

      {/* 5 个官方 CLI 探测状态列表 */}
      <div
        data-testid={anyReady ? 'onboarding-codex-ready' : 'onboarding-codex-missing'}
        data-ready={anyReady ? 'true' : 'false'}
        className="space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2 text-[12px]">
          <span className="font-semibold" style={{ color: 'var(--ink)' }}>
            {anyReady
              ? `已检测到 ${installedCount} / ${TASK_AGENT_IDS.length} 个官方编程助手 CLI`
              : '暂未检测到已安装的编程助手 CLI'}
          </span>
          <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>
            100% 本机官方 CLI · 零凭证读取
          </span>
        </div>

        <ul className="bl-onboard-agent-list m-0 p-0 list-none" data-testid="onboarding-agent-list">
          {TASK_AGENT_IDS.map((id) => {
            const st = agentStatuses[id];
            const meta = getAgentMeta(id);
            const cmd = st.installCommand || meta.installCommand;
            const safeDocs = isSafeHttpsUrl(st.docsUrl) ? st.docsUrl : null;
            const isCopied = copiedAgentId === id;

            return (
              <li
                key={id}
                data-testid={`onboarding-agent-card-${id}`}
                data-onboarding-agent={id}
                data-ready={st.installed ? 'true' : 'false'}
                className="bl-onboard-agent-row"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0">
                    {st.installed ? (
                      <CheckCircle2
                        size={15}
                        className="shrink-0"
                        style={{ color: 'var(--bl-ok-ink)' }}
                        aria-hidden="true"
                      />
                    ) : (
                      <span
                        className="bl-agent-dot shrink-0"
                        style={{ background: meta.colorToken, opacity: 0.7 }}
                        aria-hidden="true"
                      />
                    )}
                    <span className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>
                      {st.label}
                    </span>
                    <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
                      {meta.binaryName}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {st.installed && st.version && (
                      <span
                        className="mono text-[11px] truncate max-w-[180px]"
                        style={{ color: 'var(--muted)' }}
                        title={st.version}
                      >
                        {st.version}
                      </span>
                    )}
                    <span
                      className="bl-status-badge"
                      data-status={st.installed ? 'ok' : 'warn'}
                    >
                      {st.installed ? '已就绪' : '未安装'}
                    </span>
                  </div>
                </div>

                {!st.installed && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="bl-doctor-cmd flex-1 min-w-[200px]">
                      <code className="truncate">{cmd}</code>
                      <button
                        type="button"
                        onClick={() => void handleCopyAgentCmd(id, cmd)}
                        data-testid={id === 'codex' ? 'copy-codex-cmd-btn' : `copy-agent-cmd-${id}`}
                        className="bl-doctor-mini-btn shrink-0"
                        title={`复制命令：${cmd}`}
                      >
                        {isCopied ? <Check size={11} /> : <Copy size={11} />}
                        <span>{isCopied ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                    {safeDocs && (
                      <a
                        href={safeDocs}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-doctor-docs={id}
                        className="bl-doctor-mini-btn no-underline shrink-0"
                      >
                        <span>官方文档</span>
                        <ExternalLink size={11} />
                      </a>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      {/* 三枚当前就绪概况轻胶囊 */}
      <div
        className="bl-onboard-summary-strip"
        data-testid="onboarding-readiness-summary"
      >
        <div className="bl-onboard-summary-pill" data-ready={selectedRepoPath ? 'true' : 'false'}>
          <span className="bl-onboard-summary-dot" aria-hidden="true" />
          <span className="truncate">
            项目：{selectedRepoPath ? repoBasename(selectedRepoPath) : '稍后选择'}
          </span>
        </div>
        <div className="bl-onboard-summary-pill" data-ready={aiConfigured ? 'true' : 'false'}>
          <span className="bl-onboard-summary-dot" aria-hidden="true" />
          <span>AI 解读：{aiConfigured ? '已配置' : '稍后配置'}</span>
        </div>
        <div className="bl-onboard-summary-pill" data-ready={anyReady ? 'true' : 'false'}>
          <span className="bl-onboard-summary-dot" aria-hidden="true" />
          <span>
            编程助手：{anyReady ? `${installedCount}/${TASK_AGENT_IDS.length} 已就绪` : '暂未安装'}
          </span>
        </div>
      </div>

      {/* 底部统一操作栏 */}
      <footer className="bl-onboard-footer">
        <button
          type="button"
          onClick={onPrev}
          data-testid="onboarding-prev-btn"
          className="sheet-btn"
        >
          <ArrowLeft size={14} />
          <span>上一步</span>
        </button>

        <button
          type="button"
          onClick={onFinish}
          data-testid="onboarding-finish-btn"
          className="sheet-btn sheet-btn-primary"
        >
          <span>完成并进入工作台</span>
          <ArrowRight size={14} />
        </button>
      </footer>
    </section>
  );
};

export const Step4AgentsFinish = Step4CodexFinish;
