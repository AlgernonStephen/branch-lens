import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { api } from '../../api';
import type {
  AiApiProtocol,
  AiAuthHeaderMode,
  AiConfigInput,
  AiProviderType,
  AppConfigResponse,
  ExplainSourceMode,
} from '../../types';
import { LiquidSelect } from '../../ui/LiquidSelect';
import { AgentGuideCard } from './AgentGuideCard';
import {
  AI_PROVIDER_OPTIONS,
  CUSTOM_API_PROTOCOL_OPTIONS,
  CUSTOM_AUTH_HEADER_OPTIONS,
  CUSTOM_VENDOR_TEMPLATES,
  DEEPSEEK_MODEL_PRESETS,
  EXPLAIN_SOURCE_MODE_OPTIONS,
  GEMINI_MODEL_PRESETS,
  INVALID_AI_BASE_URL_MESSAGE,
  MAX_CUSTOM_EXTRA_HEADERS,
  MISSING_CUSTOM_BASE_URL_MESSAGE,
  OPENAI_MODEL_PRESETS,
  PROVIDER_DEFAULTS,
  validateAiBaseUrl,
  validateCustomHeaderName,
  validateCustomHeaderValue,
  type CustomVendorTemplate,
} from './presets';

export { INVALID_AI_BASE_URL_MESSAGE, validateAiBaseUrl };

export interface AiSettingsTabHandle {
  getPayload: () => AiConfigInput;
  resetAfterSave: () => void;
}

interface AiSettingsTabProps {
  open: boolean;
  hidden: boolean;
  config: AppConfigResponse | null;
}

interface ExtraHeaderRow {
  uid: number;
  name: string;
  value: string;
}

function buildRowsFromRecord(
  headers: Record<string, string> | undefined,
  nextUid: () => number,
): ExtraHeaderRow[] {
  if (!headers) return [];
  return Object.entries(headers).map(([name, value]) => ({
    uid: nextUid(),
    name,
    value,
  }));
}

function buildExtraHeadersPatch(
  rows: ReadonlyArray<ExtraHeaderRow>,
  savedHeaders: Record<string, string> | undefined,
): { patch?: Record<string, string>; error: string | null } {
  const patch: Record<string, string> = {};
  const activeLower = new Set<string>();
  let activeCount = 0;

  for (const row of rows) {
    const trimmedName = row.name.trim();
    const hasName = trimmedName.length > 0;
    const hasValue = row.value.length > 0;

    if (!hasName && !hasValue) continue;
    if (!hasName && hasValue) {
      return { error: '请为已填写值的自定义请求头补充名称（Header Name），或删除该行' };
    }

    const nameErr = validateCustomHeaderName(row.name);
    if (nameErr) return { error: nameErr };

    if (!hasValue) {
      return { error: `请为请求头「${trimmedName}」填写值，或点击右侧按钮删除该行` };
    }

    const valErr = validateCustomHeaderValue(row.value);
    if (valErr) return { error: valErr };

    const lower = trimmedName.toLowerCase();
    if (activeLower.has(lower)) {
      return { error: `存在重复的自定义请求头名称：${trimmedName}` };
    }
    activeLower.add(lower);
    activeCount += 1;
    if (activeCount > MAX_CUSTOM_EXTRA_HEADERS) {
      return { error: `自定义请求头最多支持 ${MAX_CUSTOM_EXTRA_HEADERS} 项` };
    }
    patch[trimmedName] = row.value;
  }

  if (savedHeaders) {
    for (const savedName of Object.keys(savedHeaders)) {
      const trimmedSaved = savedName.trim();
      if (!trimmedSaved) continue;
      if (!activeLower.has(trimmedSaved.toLowerCase())) {
        patch[trimmedSaved] = '';
      }
    }
  }

  const totalKeys = Object.keys(patch).length;
  if (totalKeys > MAX_CUSTOM_EXTRA_HEADERS) {
    return {
      error: `单次提交的自定义请求头变更（含删除旧项）超过 ${MAX_CUSTOM_EXTRA_HEADERS} 项，请先保存删除后再新增`,
    };
  }

  return {
    patch: totalKeys > 0 ? patch : undefined,
    error: null,
  };
}

export const AiSettingsTab = forwardRef<AiSettingsTabHandle, AiSettingsTabProps>(
  ({ open, hidden, config }, ref) => {
    const rowUidRef = useRef(1);
    const nextRowUid = () => {
      const id = rowUidRef.current;
      rowUidRef.current += 1;
      return id;
    };

    const [explainSourceMode, setExplainSourceMode] = useState<ExplainSourceMode>('agent-first');
    const [provider, setProvider] = useState<AiProviderType>('deepseek');
    const [baseUrl, setBaseUrl] = useState(PROVIDER_DEFAULTS.deepseek.baseUrl);
    const [model, setModel] = useState(PROVIDER_DEFAULTS.deepseek.model);
    const [apiKey, setApiKey] = useState('');
    const [clearKey, setClearKey] = useState(false);
    const [apiProtocol, setApiProtocol] = useState<AiApiProtocol>('openai-chat');
    const [authHeader, setAuthHeader] = useState<AiAuthHeaderMode>('auto');
    const [extraHeaderRows, setExtraHeaderRows] = useState<ExtraHeaderRow[]>([]);
    const [headersOpen, setHeadersOpen] = useState(false);
    const [headersError, setHeadersError] = useState<string | null>(null);
    const [autoAnalyzeNewBranches, setAutoAnalyzeNewBranches] = useState(true);
    const [autoPreloadAi, setAutoPreloadAi] = useState(true);
    const [testingAi, setTestingAi] = useState(false);
    const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
    const [baseUrlError, setBaseUrlError] = useState<string | null>(null);

    useEffect(() => {
      if (!config || !open) return;
      const effectiveProvider: AiProviderType =
        config.ai.provider === 'none' && !config.ai.hasApiKey ? 'deepseek' : config.ai.provider;
      const isSavedCustom = config.ai.provider === 'custom';
      setExplainSourceMode(config.ai.explainSourceMode ?? 'agent-first');
      setProvider(effectiveProvider);
      setBaseUrl(config.ai.baseUrl || PROVIDER_DEFAULTS[effectiveProvider].baseUrl);
      setModel(config.ai.model || PROVIDER_DEFAULTS[effectiveProvider].model);
      setApiKey('');
      setClearKey(false);
      setApiProtocol(isSavedCustom ? (config.ai.apiProtocol ?? 'openai-chat') : 'openai-chat');
      setAuthHeader(isSavedCustom ? (config.ai.authHeader ?? 'auto') : 'auto');
      setExtraHeaderRows(
        isSavedCustom ? buildRowsFromRecord(config.ai.extraHeaders, nextRowUid) : [],
      );
      setHeadersOpen(false);
      setHeadersError(null);
      setAutoAnalyzeNewBranches(config.ai.autoAnalyzeNewBranches !== false);
      setAutoPreloadAi(config.ai.autoPreloadAi !== false);
      setTestResult(null);
      setBaseUrlError(null);
    }, [config, open]);

    const savedCustomHeaders =
      config?.ai.provider === 'custom' ? config.ai.extraHeaders : undefined;
    const isSameSavedProvider = config?.ai.provider === provider;
    const hasSavedKeyForProvider = Boolean(
      isSameSavedProvider && config?.ai.hasApiKey && !clearKey,
    );
    const isNoKeyCustom = provider === 'custom' && authHeader === 'none';

    const validateCurrentBaseUrl = (): string | null => {
      const trimmed = baseUrl.trim();
      if (provider === 'custom' && !trimmed) {
        return MISSING_CUSTOM_BASE_URL_MESSAGE;
      }
      return validateAiBaseUrl(trimmed);
    };

    useImperativeHandle(
      ref,
      () => ({
        getPayload: () => {
          if (provider !== 'none' && provider !== 'codex-agent') {
            const urlErr = validateCurrentBaseUrl();
            if (urlErr) {
              setBaseUrlError(urlErr);
              throw new Error(urlErr);
            }
          }
          setBaseUrlError(null);

          if (provider === 'custom') {
            const { patch, error } = buildExtraHeadersPatch(extraHeaderRows, savedCustomHeaders);
            if (error) {
              setHeadersError(error);
              setHeadersOpen(true);
              throw new Error(error);
            }
            setHeadersError(null);

            return {
              provider: 'custom',
              explainSourceMode,
              baseUrl: baseUrl.trim(),
              model: model.trim(),
              apiProtocol,
              authHeader,
              ...(clearKey ? { apiKey: '' } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
              ...(patch ? { extraHeaders: patch } : {}),
              autoAnalyzeNewBranches,
              autoPreloadAi,
            };
          }

          setHeadersError(null);
          return {
            provider,
            explainSourceMode,
            ...(provider === 'codex-agent'
              ? {}
              : {
                  baseUrl: baseUrl.trim(),
                  model: model.trim(),
                  ...(clearKey ? { apiKey: '' } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
                }),
            autoAnalyzeNewBranches,
            autoPreloadAi,
          };
        },
        resetAfterSave: () => {
          setApiKey('');
          setClearKey(false);
        },
      }),
      [
        provider,
        explainSourceMode,
        baseUrl,
        model,
        apiProtocol,
        authHeader,
        extraHeaderRows,
        savedCustomHeaders,
        autoAnalyzeNewBranches,
        autoPreloadAi,
        clearKey,
        apiKey,
      ],
    );

    const handleProviderChange = (next: AiProviderType) => {
      setProvider(next);
      if (config && config.ai.provider === next) {
        setBaseUrl(config.ai.baseUrl || PROVIDER_DEFAULTS[next].baseUrl);
        setModel(config.ai.model || PROVIDER_DEFAULTS[next].model);
        if (next === 'custom') {
          setApiProtocol(config.ai.apiProtocol ?? 'openai-chat');
          setAuthHeader(config.ai.authHeader ?? 'auto');
          setExtraHeaderRows(buildRowsFromRecord(config.ai.extraHeaders, nextRowUid));
        } else {
          setApiProtocol('openai-chat');
          setAuthHeader('auto');
          setExtraHeaderRows([]);
        }
      } else {
        setBaseUrl(PROVIDER_DEFAULTS[next].baseUrl);
        setModel(PROVIDER_DEFAULTS[next].model);
        setApiProtocol('openai-chat');
        setAuthHeader('auto');
        setExtraHeaderRows([]);
      }
      setApiKey('');
      setClearKey(false);
      setHeadersOpen(false);
      setHeadersError(null);
      setTestResult(null);
      setBaseUrlError(null);
    };

    const handleApplyVendorTemplate = (tpl: CustomVendorTemplate) => {
      setBaseUrl(tpl.baseUrl);
      setModel(tpl.model);
      setApiProtocol(tpl.apiProtocol);
      setAuthHeader(tpl.authHeader);
      setBaseUrlError(null);
      setTestResult(null);
    };

    const handleAddHeaderRow = () => {
      if (extraHeaderRows.length >= MAX_CUSTOM_EXTRA_HEADERS) return;
      setExtraHeaderRows((prev) => [...prev, { uid: nextRowUid(), name: '', value: '' }]);
      setHeadersOpen(true);
      setHeadersError(null);
      setTestResult(null);
    };

    const handleUpdateHeaderRow = (uid: number, field: 'name' | 'value', nextVal: string) => {
      setExtraHeaderRows((prev) =>
        prev.map((row) => (row.uid === uid ? { ...row, [field]: nextVal } : row)),
      );
      if (headersError) setHeadersError(null);
      setTestResult(null);
    };

    const handleRemoveHeaderRow = (uid: number) => {
      setExtraHeaderRows((prev) => prev.filter((row) => row.uid !== uid));
      if (headersError) setHeadersError(null);
      setTestResult(null);
    };

    const codexModelLabel = config?.agent?.codexModel || 'gpt-6.2-astra';
    const codexEffortLabel = config?.agent?.codexReasoningEffort || 'high';

    const handleTestAi = async () => {
      if (provider !== 'codex-agent' && provider !== 'none') {
        const urlErr = validateCurrentBaseUrl();
        if (urlErr) {
          setBaseUrlError(urlErr);
          setTestResult({ ok: false, text: urlErr });
          return;
        }
      }
      setBaseUrlError(null);

      let extraHeadersPatch: Record<string, string> | undefined;
      if (provider === 'custom') {
        const built = buildExtraHeadersPatch(extraHeaderRows, savedCustomHeaders);
        if (built.error) {
          setHeadersError(built.error);
          setHeadersOpen(true);
          setTestResult({ ok: false, text: built.error });
          return;
        }
        setHeadersError(null);
        extraHeadersPatch = built.patch;
      }

      setTestingAi(true);
      setTestResult(null);
      try {
        const res = await api.testAi(
          provider === 'codex-agent'
            ? { provider: 'codex-agent', model: codexModelLabel }
            : provider === 'custom'
              ? {
                  provider: 'custom',
                  baseUrl: baseUrl.trim(),
                  model: model.trim(),
                  apiProtocol,
                  authHeader,
                  ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
                  ...(extraHeadersPatch ? { extraHeaders: extraHeadersPatch } : {}),
                }
              : {
                  provider,
                  baseUrl: baseUrl.trim(),
                  model: model.trim(),
                  ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
                },
        );
        setTestResult({ ok: true, text: `✓ 连通成功 · ${res.model} (${res.latencyMs}ms)` });
      } catch (err) {
        setTestResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
      } finally {
        setTestingAi(false);
      }
    };

    const canTestApi = isNoKeyCustom
      ? Boolean(baseUrl.trim())
      : Boolean(apiKey.trim() || hasSavedKeyForProvider);

    const savedHeaderCount = savedCustomHeaders ? Object.keys(savedCustomHeaders).length : 0;
    const activeNonEmptyHeaderCount = extraHeaderRows.filter(
      (row) => row.name.trim().length > 0 || row.value.length > 0,
    ).length;
    const headerBadgeCount = activeNonEmptyHeaderCount > 0 ? activeNonEmptyHeaderCount : savedHeaderCount;

    const activeStrategyHint =
      EXPLAIN_SOURCE_MODE_OPTIONS.find((item) => item.id === explainSourceMode)?.hint || '';

    const apiKeySection = (
      <div>
        <div className="flex items-baseline justify-between gap-2 mb-1 flex-wrap">
          <div className="flex items-center gap-2">
            <label htmlFor="bl-ai-api-key" className="caps">
              API KEY
            </label>
            {isNoKeyCustom && (
              <span
                data-testid="ai-nokey-badge"
                className="bl-ai-subtle-pill"
              >
                可选 · 免密模式
              </span>
            )}
          </div>
          {hasSavedKeyForProvider ? (
            <div className="flex items-baseline gap-2.5 text-[11px]">
              <span className="mono" style={{ color: 'var(--muted)' }}>
                已存 {config?.ai.apiKeyMasked}
              </span>
              <button
                type="button"
                onClick={() => {
                  setClearKey(true);
                  setTestResult(null);
                }}
                className="hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                清除
              </button>
            </div>
          ) : provider === 'deepseek' ? (
            <a
              href="https://platform.deepseek.com/api_keys"
              target="_blank"
              rel="noopener noreferrer"
              data-testid="deepseek-apikey-link"
              className="text-[11px] hover:underline"
              style={{ color: 'var(--accent)' }}
            >
              获取 DeepSeek API Key ↗
            </a>
          ) : provider === 'gemini' ? (
            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[11px] hover:underline"
              style={{ color: 'var(--accent)' }}
            >
              获取 Google AI Studio Key ↗
            </a>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <input
            id="bl-ai-api-key"
            type="password"
            value={apiKey}
            onChange={(e) => {
              setApiKey(e.target.value);
              setClearKey(false);
              setTestResult(null);
            }}
            placeholder={
              isNoKeyCustom
                ? '本地免密服务可留空（如 Ollama / LM Studio）'
                : hasSavedKeyForProvider
                  ? '留空保持不变，或输入新 Key 替换'
                  : provider === 'deepseek'
                    ? '粘贴 sk-...（仅存本机 ~/.branch-lens/config.json）'
                    : provider === 'gemini'
                      ? '粘贴 AIza...（仅存本机 ~/.branch-lens/config.json）'
                      : '仅保存在本机 ~/.branch-lens/config.json'
            }
            className="sheet-input flex-1 h-8 text-xs mono min-w-0"
          />
          <button
            type="button"
            onClick={() => void handleTestAi()}
            disabled={testingAi || !canTestApi}
            data-testid="ai-test-btn"
            className="sheet-btn shrink-0"
            style={{ height: 32, padding: '0 12px', fontSize: 12 }}
          >
            {testingAi ? '测试中…' : '测试连通'}
          </button>
        </div>
        {testResult && (
          <div
            data-testid="ai-test-result"
            className="mt-1.5 text-[11.5px] mono break-words"
            style={{ color: testResult.ok ? '#15803d' : 'var(--redline, var(--accent))' }}
          >
            {testResult.text}
          </div>
        )}
      </div>
    );

    const baseUrlSection = (
      <div>
        <label htmlFor="bl-ai-base-url" className="caps block mb-1">
          API BASE URL
        </label>
        <input
          id="bl-ai-base-url"
          type="text"
          aria-label="API BASE URL"
          aria-invalid={baseUrlError ? 'true' : undefined}
          value={baseUrl}
          onChange={(e) => {
            const next = e.target.value;
            setBaseUrl(next);
            if (baseUrlError) {
              const nextErr =
                provider === 'custom' && !next.trim()
                  ? MISSING_CUSTOM_BASE_URL_MESSAGE
                  : validateAiBaseUrl(next);
              if (!nextErr) setBaseUrlError(null);
            }
            setTestResult(null);
          }}
          onBlur={() => setBaseUrlError(validateCurrentBaseUrl())}
          placeholder={
            provider === 'custom'
              ? 'https://api.example.com/v1 或 http://127.0.0.1:11434/v1'
              : PROVIDER_DEFAULTS[provider].baseUrl
          }
          className="sheet-input w-full h-8 text-xs mono"
        />
        {provider === 'custom' && !baseUrlError && (
          <p className="mt-1 text-[11px] leading-relaxed" style={{ color: 'var(--muted)' }}>
            支持基础地址、完整接口后缀或带查询参数（如 Azure <code>?api-version=...</code>）。
          </p>
        )}
        {baseUrlError && (
          <div
            role="alert"
            data-testid="ai-baseurl-error"
            className="mt-1 text-[11.5px]"
            style={{ color: 'var(--redline, #dc2626)' }}
          >
            {baseUrlError}
          </div>
        )}
      </div>
    );

    const modelSection = (
      <div>
        <label htmlFor="bl-ai-model-name" className="caps block mb-1">
          模型名称 (MODEL)
        </label>
        <input
          id="bl-ai-model-name"
          type="text"
          value={model}
          onChange={(e) => {
            setModel(e.target.value);
            setTestResult(null);
          }}
          placeholder={
            provider === 'custom'
              ? '例如 openai/gpt-4o-mini、qwen2.5:7b 或部署名'
              : PROVIDER_DEFAULTS[provider].model
          }
          className="sheet-input w-full h-8 text-xs mono"
        />
        {provider === 'deepseek' && (
          <div className="flex flex-wrap gap-1.5 mt-2" data-testid="deepseek-model-presets">
            {DEEPSEEK_MODEL_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                data-model-preset={p.id}
                onClick={() => {
                  setModel(p.id);
                  setTestResult(null);
                }}
                className="bl-ai-chip"
                data-active={model === p.id ? 'true' : undefined}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}
        {provider === 'gemini' && (
          <div className="flex flex-wrap gap-1.5 mt-2">
            {GEMINI_MODEL_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                data-model-preset={p.id}
                onClick={() => {
                  setModel(p.id);
                  setTestResult(null);
                }}
                className="bl-ai-chip"
                data-active={model === p.id ? 'true' : undefined}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}
        {provider === 'openai' && (
          <div className="flex flex-wrap gap-1.5 mt-2" data-testid="openai-model-presets">
            {OPENAI_MODEL_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                data-model-preset={p.id}
                onClick={() => {
                  setModel(p.id);
                  setBaseUrl(p.baseUrl);
                  setBaseUrlError(null);
                  setTestResult(null);
                }}
                className="bl-ai-chip"
                data-active={model === p.id ? 'true' : undefined}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );

    return (
      <div
        data-settings-tab="ai"
        className={hidden ? 'hidden' : 'space-y-4'}
        aria-hidden={hidden || undefined}
      >
        {/* 优先展示服务商、API Key 与模型配置 */}
        <div>
          <div className="caps mb-2">服务商</div>
          <div className="grid grid-cols-2 gap-2" data-testid="ai-provider-grid">
            {AI_PROVIDER_OPTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                data-ai-provider={item.id}
                onClick={() => handleProviderChange(item.id)}
                className={`bl-choice-btn${item.id === 'custom' ? ' col-span-2' : ''}`}
                data-active={provider === item.id ? 'true' : undefined}
              >
                {item.label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-[11px] leading-relaxed" style={{ color: 'var(--muted)' }}>
            {PROVIDER_DEFAULTS[provider].hint}
          </p>
        </div>

        {provider === 'codex-agent' && (
          <div
            data-codex-agent-panel="true"
            className="p-3 rounded-lg space-y-2.5 text-xs"
            style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
          >
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="space-y-0.5 min-w-0">
                <div className="font-medium" style={{ color: 'var(--ink)' }}>
                  无需填写 API Key · 复用本机 Codex CLI
                </div>
                <div className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
                  当前模型：{codexModelLabel} · 推理强度：{codexEffortLabel}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleTestAi()}
                disabled={testingAi}
                className="sheet-btn shrink-0"
                style={{ height: 32, padding: '0 12px', fontSize: 12 }}
              >
                {testingAi ? '测试中…' : '测试连通'}
              </button>
            </div>
            {testResult && (
              <div
                className="text-[11.5px] mono"
                style={{ color: testResult.ok ? '#15803d' : 'var(--redline, var(--accent))' }}
              >
                {testResult.text}
              </div>
            )}
          </div>
        )}

        {provider === 'custom' && (
          <div className="bl-custom-ai-card space-y-3.5" data-testid="ai-custom-panel">
            {/* 一键常见服务商模板芯片条 */}
            <div>
              <div className="flex items-baseline justify-between gap-2 mb-1.5 flex-wrap">
                <span className="caps">常见服务商一键填充</span>
                <span className="text-[10.5px]" style={{ color: 'var(--faint)' }}>
                  点击即回填地址、模型与协议
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5" data-testid="custom-vendor-templates">
                {CUSTOM_VENDOR_TEMPLATES.map((tpl) => {
                  const matched =
                    baseUrl.trim() === tpl.baseUrl &&
                    apiProtocol === tpl.apiProtocol &&
                    authHeader === tpl.authHeader;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      data-custom-vendor={tpl.id}
                      data-active={matched ? 'true' : undefined}
                      onClick={() => handleApplyVendorTemplate(tpl)}
                      className="bl-ai-chip"
                    >
                      {tpl.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 接口协议 + 鉴权方式（严格 LiquidSelect，0 原生 select） */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="min-w-0">
                <label className="caps block mb-1">接口协议</label>
                <LiquidSelect
                  value={apiProtocol}
                  options={CUSTOM_API_PROTOCOL_OPTIONS}
                  onChange={(next) => {
                    setApiProtocol(next);
                    setTestResult(null);
                  }}
                  ariaLabel="自定义接口协议"
                  size="md"
                  fullWidth
                  maxMenuWidth={380}
                  testId="ai-custom-protocol-select"
                />
              </div>
              <div className="min-w-0">
                <label className="caps block mb-1">鉴权方式</label>
                <LiquidSelect
                  value={authHeader}
                  options={CUSTOM_AUTH_HEADER_OPTIONS}
                  onChange={(next) => {
                    setAuthHeader(next);
                    setTestResult(null);
                  }}
                  ariaLabel="自定义鉴权方式"
                  size="md"
                  fullWidth
                  maxMenuWidth={360}
                  testId="ai-custom-auth-select"
                />
              </div>
            </div>

            {baseUrlSection}
            {modelSection}
            {apiKeySection}

            {/* 默认收起的自定义请求头（可选）折叠区 */}
            <div className="bl-custom-headers-box" data-testid="ai-custom-headers-section">
              <button
                type="button"
                onClick={() => setHeadersOpen((prev) => !prev)}
                aria-expanded={headersOpen}
                data-testid="ai-custom-headers-toggle"
                className="bl-custom-headers-toggle"
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  {headersOpen ? (
                    <ChevronDown size={13} className="shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronRight size={13} className="shrink-0" aria-hidden="true" />
                  )}
                  <span className="text-xs font-medium">自定义请求头（可选）</span>
                </span>
                {headerBadgeCount > 0 && (
                  <span
                    data-testid="ai-custom-headers-badge"
                    className="bl-ai-subtle-pill mono shrink-0"
                  >
                    {activeNonEmptyHeaderCount === 0 && savedHeaderCount > 0
                      ? `已清空（保存后移除 ${savedHeaderCount} 项）`
                      : `已配置 ${headerBadgeCount} 项`}
                  </span>
                )}
              </button>

              {headersOpen && (
                <div className="bl-custom-headers-body space-y-2.5" data-testid="ai-custom-headers-body">
                  <p className="text-[11px] leading-relaxed m-0" style={{ color: 'var(--muted)' }}>
                    最多 {MAX_CUSTOM_EXTRA_HEADERS}{' '}
                    项；已有敏感头已脱敏回传，未修改该行值时后端自动保留原密文。禁止覆写 Host / Content-Type 等保留头。
                  </p>

                  {extraHeaderRows.length === 0 ? (
                    <div
                      className="text-[11px] py-1"
                      style={{ color: 'var(--faint)' }}
                    >
                      暂未添加自定义请求头（例如 OpenRouter 的 <code className="mono">HTTP-Referer</code> /{' '}
                      <code className="mono">X-Title</code> 或网关自定义鉴权头）。
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {extraHeaderRows.map((row, idx) => (
                        <div
                          key={row.uid}
                          data-testid={`ai-custom-header-row-${idx}`}
                          className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_auto] gap-2 items-center"
                        >
                          <input
                            type="text"
                            value={row.name}
                            onChange={(e) => handleUpdateHeaderRow(row.uid, 'name', e.target.value)}
                            aria-label={`请求头名称 ${idx + 1}`}
                            placeholder="Header Name（如 X-Title）"
                            className="sheet-input h-8 text-xs mono min-w-0"
                          />
                          <input
                            type="text"
                            value={row.value}
                            onChange={(e) => handleUpdateHeaderRow(row.uid, 'value', e.target.value)}
                            aria-label={`请求头值 ${idx + 1}`}
                            placeholder="Header Value"
                            className="sheet-input h-8 text-xs mono min-w-0"
                          />
                          <button
                            type="button"
                            onClick={() => handleRemoveHeaderRow(row.uid)}
                            aria-label={`删除请求头 ${row.name.trim() || idx + 1}`}
                            data-testid={`ai-remove-header-btn-${idx}`}
                            className="bl-header-del-btn"
                            title="删除该请求头"
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {headersError && (
                    <div
                      role="alert"
                      data-testid="ai-custom-headers-error"
                      className="text-[11.5px]"
                      style={{ color: 'var(--redline, #dc2626)' }}
                    >
                      {headersError}
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={handleAddHeaderRow}
                      disabled={extraHeaderRows.length >= MAX_CUSTOM_EXTRA_HEADERS}
                      data-testid="ai-add-header-btn"
                      className="bl-doctor-mini-btn disabled:opacity-50"
                    >
                      <Plus size={12} aria-hidden="true" />
                      <span>
                        {extraHeaderRows.length >= MAX_CUSTOM_EXTRA_HEADERS
                          ? `已达 ${MAX_CUSTOM_EXTRA_HEADERS} 项上限`
                          : '添加请求头'}
                      </span>
                    </button>
                    <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
                      {extraHeaderRows.length} / {MAX_CUSTOM_EXTRA_HEADERS}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {provider !== 'none' && provider !== 'codex-agent' && provider !== 'custom' && (
          <>
            {apiKeySection}
            {modelSection}
            {baseUrlSection}
          </>
        )}

        {/* 差异说明来源策略（进阶协作策略放在模型与密钥配置下方） */}
        <div className="pt-2" style={{ borderTop: '1px solid var(--hair)' }}>
          <div className="caps mb-2">差异说明来源策略</div>
          <div
            className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-stretch"
            role="radiogroup"
            aria-label="差异说明来源策略"
          >
            {EXPLAIN_SOURCE_MODE_OPTIONS.map((item) => {
              const active = explainSourceMode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-explain-source-mode={item.id}
                  data-active={active ? 'true' : undefined}
                  onClick={() => setExplainSourceMode(item.id)}
                  className="bl-choice-btn bl-strategy-card w-full"
                >
                  <span className="bl-strategy-title">{item.title}</span>
                  <span className="bl-strategy-badge">{item.badge}</span>
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed" style={{ color: 'var(--muted)' }}>
            {activeStrategyHint}
          </p>
        </div>

        {provider !== 'none' && (
          <div className="space-y-3 pt-1">
            <div className="space-y-1">
              <label className="flex items-center gap-2.5 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoAnalyzeNewBranches}
                  onChange={(e) => setAutoAnalyzeNewBranches(e.target.checked)}
                  style={{ accentColor: 'var(--accent)' }}
                />
                <span>新分支进来时，自动调用 AI 分析它与前置版本的差别（结果按分支 SHA 本地缓存）</span>
              </label>
              {explainSourceMode === 'agent-only' && (
                <p className="text-[11px] pl-6" style={{ color: 'var(--muted)' }}>
                  当前策略为「仅外部 Agent」，自动分析将仅读取外部 Agent 报告与本地摘要，跳过外部 API 调用。
                </p>
              )}
            </div>

            <div className="space-y-1">
              <label className="flex items-center gap-2.5 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  aria-label="进入对比页后台静默预加载 AI 讲解"
                  data-testid="ai-auto-preload-checkbox"
                  checked={autoPreloadAi}
                  onChange={(e) => setAutoPreloadAi(e.target.checked)}
                  style={{ accentColor: 'var(--accent)' }}
                />
                <span>进入对比页后后台静默预加载 AI 讲解（推荐）</span>
              </label>
              <p className="text-[11px] pl-6 leading-relaxed" style={{ color: 'var(--muted)' }}>
                后台低优先级预热代码差异讲解与红框批量讲解，不阻塞页面交互；切换分支或离开对比页时自动取消。
              </p>
            </div>
          </div>
        )}

        <AgentGuideCard />
      </div>
    );
  },
);

AiSettingsTab.displayName = 'AiSettingsTab';
