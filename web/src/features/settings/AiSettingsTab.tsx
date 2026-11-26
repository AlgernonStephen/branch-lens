import React, { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { api } from '../../api';
import type { AiConfigInput, AiProviderType, AppConfigResponse } from '../../types';
import {
  AI_PROVIDER_OPTIONS,
  GEMINI_MODEL_PRESETS,
  OPENAI_MODEL_PRESETS,
  PROVIDER_DEFAULTS,
} from './presets';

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
    const [provider, setProvider] = useState<AiProviderType>('gemini');
    const [baseUrl, setBaseUrl] = useState('');
    const [model, setModel] = useState('');
    const [apiKey, setApiKey] = useState('');
    const [clearKey, setClearKey] = useState(false);
    const [autoAnalyzeNewBranches, setAutoAnalyzeNewBranches] = useState(true);
    const [testingAi, setTestingAi] = useState(false);
    const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

    useEffect(() => {
      if (!config || !open) return;
      const effectiveProvider: AiProviderType =
        config.ai.provider === 'none' && !config.ai.hasApiKey ? 'gemini' : config.ai.provider;
      setProvider(effectiveProvider);
      setBaseUrl(config.ai.baseUrl || PROVIDER_DEFAULTS[effectiveProvider].baseUrl);
      setModel(config.ai.model || PROVIDER_DEFAULTS[effectiveProvider].model);
      setApiKey('');
      setClearKey(false);
      setAutoAnalyzeNewBranches(config.ai.autoAnalyzeNewBranches !== false);
      setTestResult(null);
    }, [config, open]);

    useImperativeHandle(
      ref,
      () => ({
        getPayload: () => ({
          provider,
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          autoAnalyzeNewBranches,
          ...(clearKey ? { apiKey: '' } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        }),
        resetAfterSave: () => {
          setApiKey('');
          setClearKey(false);
        },
      }),
      [provider, baseUrl, model, autoAnalyzeNewBranches, clearKey, apiKey],
    );

    const handleProviderChange = (next: AiProviderType) => {
      setProvider(next);
      setBaseUrl(PROVIDER_DEFAULTS[next].baseUrl);
      setModel(PROVIDER_DEFAULTS[next].model);
    };

    const handleTestAi = async () => {
      setTestingAi(true);
      setTestResult(null);
      try {
        const res = await api.testAi({
          provider,
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        });
        setTestResult({ ok: true, text: `✓ 连通成功 · ${res.model} (${res.latencyMs}ms)` });
      } catch (err) {
        setTestResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
      } finally {
        setTestingAi(false);
      }
    };

    return (
      <div
        data-settings-tab="ai"
        className={hidden ? 'hidden' : 'space-y-4'}
        aria-hidden={hidden || undefined}
      >
        <div>
          <div className="caps mb-2">服务商</div>
          <div className="grid grid-cols-2 gap-2">
            {AI_PROVIDER_OPTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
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

        {provider !== 'none' && (
          <>
            <div>
              <label className="caps block mb-1">API BASE URL</label>
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={PROVIDER_DEFAULTS[provider].baseUrl}
                className="sheet-input w-full h-8 text-xs mono"
              />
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

            <label className="flex items-center gap-2.5 text-xs cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={autoAnalyzeNewBranches}
                onChange={(e) => setAutoAnalyzeNewBranches(e.target.checked)}
                style={{ accentColor: 'var(--accent)' }}
              />
              <span>新分支进来时，自动调用 AI 分析它与前置版本的差别（结果按分支 SHA 本地缓存）</span>
            </label>
          </>
        )}
      </div>
    );
  },
);

AiSettingsTab.displayName = 'AiSettingsTab';
