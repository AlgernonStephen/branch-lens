import React, { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { api } from '../../api';
import type {
  AiConfigInput,
  AiProviderType,
  AppConfigResponse,
  ExplainSourceMode,
} from '../../types';
import { AgentGuideCard } from './AgentGuideCard';
import {
  AI_PROVIDER_OPTIONS,
  EXPLAIN_SOURCE_MODE_OPTIONS,
  GEMINI_MODEL_PRESETS,
  INVALID_AI_BASE_URL_MESSAGE,
  OPENAI_MODEL_PRESETS,
  PROVIDER_DEFAULTS,
  validateAiBaseUrl,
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

export const AiSettingsTab = forwardRef<AiSettingsTabHandle, AiSettingsTabProps>(
  ({ open, hidden, config }, ref) => {
    const [explainSourceMode, setExplainSourceMode] = useState<ExplainSourceMode>('agent-first');
    const [provider, setProvider] = useState<AiProviderType>('gemini');
    const [baseUrl, setBaseUrl] = useState('');
    const [model, setModel] = useState('');
    const [apiKey, setApiKey] = useState('');
    const [clearKey, setClearKey] = useState(false);
    const [autoAnalyzeNewBranches, setAutoAnalyzeNewBranches] = useState(true);
    const [autoPreloadAi, setAutoPreloadAi] = useState(true);
    const [testingAi, setTestingAi] = useState(false);
    const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
    const [baseUrlError, setBaseUrlError] = useState<string | null>(null);

    useEffect(() => {
      if (!config || !open) return;
      const effectiveProvider: AiProviderType =
        config.ai.provider === 'none' && !config.ai.hasApiKey ? 'gemini' : config.ai.provider;
      setExplainSourceMode(config.ai.explainSourceMode ?? 'agent-first');
      setProvider(effectiveProvider);
      setBaseUrl(config.ai.baseUrl || PROVIDER_DEFAULTS[effectiveProvider].baseUrl);
      setModel(config.ai.model || PROVIDER_DEFAULTS[effectiveProvider].model);
      setApiKey('');
      setClearKey(false);
      setAutoAnalyzeNewBranches(config.ai.autoAnalyzeNewBranches !== false);
      setAutoPreloadAi(config.ai.autoPreloadAi !== false);
      setTestResult(null);
      setBaseUrlError(null);
    }, [config, open]);

    useImperativeHandle(
      ref,
      () => ({
        getPayload: () => {
          if (provider !== 'none' && provider !== 'codex-agent') {
            const urlErr = validateAiBaseUrl(baseUrl);
            if (urlErr) {
              setBaseUrlError(urlErr);
              throw new Error(urlErr);
            }
          }
          setBaseUrlError(null);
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
        autoAnalyzeNewBranches,
        autoPreloadAi,
        clearKey,
        apiKey,
      ],
    );

    const handleProviderChange = (next: AiProviderType) => {
      setProvider(next);
      setBaseUrl(PROVIDER_DEFAULTS[next].baseUrl);
      setModel(PROVIDER_DEFAULTS[next].model);
      setTestResult(null);
      setBaseUrlError(null);
    };

    const codexModelLabel = config?.agent?.codexModel || 'gpt-6.2-astra';
    const codexEffortLabel = config?.agent?.codexReasoningEffort || 'high';

    const handleTestAi = async () => {
      if (provider !== 'codex-agent' && provider !== 'none') {
        const urlErr = validateAiBaseUrl(baseUrl);
        if (urlErr) {
          setBaseUrlError(urlErr);
          setTestResult({ ok: false, text: urlErr });
          return;
        }
      }
      setBaseUrlError(null);
      setTestingAi(true);
      setTestResult(null);
      try {
        const res = await api.testAi(
          provider === 'codex-agent'
            ? { provider: 'codex-agent', model: codexModelLabel }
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

    const activeStrategyHint =
      EXPLAIN_SOURCE_MODE_OPTIONS.find((item) => item.id === explainSourceMode)?.hint || '';

    return (
      <div
        data-settings-tab="ai"
        className={hidden ? 'hidden' : 'space-y-4'}
        aria-hidden={hidden || undefined}
      >
        {/* 优先展示服务商、API Key 与模型配置 */}
        <div>
          <div className="caps mb-2">服务商</div>
          <div className="grid grid-cols-2 gap-2">
            {AI_PROVIDER_OPTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                data-ai-provider={item.id}
                onClick={() => handleProviderChange(item.id)}
                className="bl-choice-btn"
                data-active={provider === item.id ? 'true' : undefined}
              >
                {item.label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-[11px]" style={{ color: 'var(--muted)' }}>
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

        {provider !== 'none' && provider !== 'codex-agent' && (
          <>
            <div>
              <div className="flex items-baseline justify-between mb-1">
                <label className="caps">API KEY</label>
                {config?.ai.hasApiKey && !clearKey ? (
                  <div className="flex items-baseline gap-2.5 text-[11px]">
                    <span className="mono" style={{ color: 'var(--muted)' }}>
                      已存 {config.ai.apiKeyMasked}
                    </span>
                    <button
                      type="button"
                      onClick={() => setClearKey(true)}
                      className="hover:underline"
                      style={{ color: 'var(--accent)' }}
                    >
                      清除
                    </button>
                  </div>
                ) : provider === 'gemini' ? (
                  <a
                    href="https://aistudio.google.com/apikey"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] hover:underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    获取 Google AI Studio Key ↗
                  </a>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => {
                    setApiKey(e.target.value);
                    setClearKey(false);
                    setTestResult(null);
                  }}
                  placeholder={
                    config?.ai.hasApiKey && !clearKey
                      ? '留空保持不变，或输入新 Key 替换'
                      : provider === 'gemini'
                        ? '粘贴 AIza...（仅存本机 ~/.branch-lens/config.json）'
                        : '仅保存在本机 ~/.branch-lens/config.json'
                  }
                  className="sheet-input flex-1 h-8 text-xs mono"
                />
                <button
                  type="button"
                  onClick={() => void handleTestAi()}
                  disabled={testingAi || (!apiKey.trim() && !config?.ai.hasApiKey)}
                  className="sheet-btn shrink-0"
                  style={{ height: 32, padding: '0 12px', fontSize: 12 }}
                >
                  {testingAi ? '测试中…' : '测试连通'}
                </button>
              </div>
              {testResult && (
                <div
                  className="mt-1.5 text-[11.5px] mono"
                  style={{ color: testResult.ok ? '#15803d' : 'var(--redline, var(--accent))' }}
                >
                  {testResult.text}
                </div>
              )}
            </div>

            <div>
              <label className="caps block mb-1">模型名称 (MODEL)</label>
              <input
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={PROVIDER_DEFAULTS[provider].model}
                className="sheet-input w-full h-8 text-xs mono"
              />
              {provider === 'gemini' && (
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {GEMINI_MODEL_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setModel(p.id)}
                      className="text-[11px] px-2 py-0.5 rounded-full transition-colors"
                      style={{
                        border: `1px solid ${model === p.id ? 'var(--accent)' : 'var(--hair-strong)'}`,
                        color: model === p.id ? 'var(--accent)' : 'var(--muted)',
                        background: model === p.id ? 'var(--accent-soft)' : 'transparent',
                      }}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              )}
              {provider === 'openai' && (
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {OPENAI_MODEL_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setModel(p.id);
                        setBaseUrl(p.baseUrl);
                        setBaseUrlError(null);
                      }}
                      className="text-[11px] px-2 py-0.5 rounded-full transition-colors"
                      style={{
                        border: `1px solid ${model === p.id ? 'var(--accent)' : 'var(--hair-strong)'}`,
                        color: model === p.id ? 'var(--accent)' : 'var(--muted)',
                        background: model === p.id ? 'var(--accent-soft)' : 'transparent',
                      }}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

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
                  if (baseUrlError && !validateAiBaseUrl(next)) {
                    setBaseUrlError(null);
                  }
                  setTestResult(null);
                }}
                onBlur={() => setBaseUrlError(validateAiBaseUrl(baseUrl))}
                placeholder={PROVIDER_DEFAULTS[provider].baseUrl}
                className="sheet-input w-full h-8 text-xs mono"
              />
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
