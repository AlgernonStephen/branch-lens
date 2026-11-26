import React, { useEffect, useState } from 'react';
import { api } from '../api';
import type { AiProviderType, AppConfigResponse, RepoOverrideConfig } from '../types';

interface SettingsModalProps {
  open: boolean;
  config: AppConfigResponse | null;
  onSave: (payload: {
    ai?: {
      provider: AiProviderType;
      apiKey?: string;
      baseUrl?: string;
      model?: string;
      autoAnalyzeNewBranches?: boolean;
    };
    repoConfig?: RepoOverrideConfig;
  }) => Promise<void>;
  onCleanWorktrees: () => Promise<void>;
  onClose: () => void;
}

const PROVIDER_DEFAULTS: Record<AiProviderType, { baseUrl: string; model: string; hint: string }> = {
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
    hint: 'Google Gemini 原生多模态接口（支持 Google AI Studio 免费额度与赠额，自动同时读取前后版本截图 + Git Diff）。',
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    hint: '兼容 OpenAI、通义千问 VL、DeepSeek、OpenRouter 及各类兼容中转接口。',
  },
  anthropic: {
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-3-5-sonnet-latest',
    hint: 'Anthropic Claude 原生多模态接口。',
  },
  none: {
    baseUrl: '',
    model: '',
    hint: '不调用外部大模型，仅使用本地像素差红框与 Git 提交差异摘要。',
  },
};

const GEMINI_MODEL_PRESETS = [
  { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash（推荐 · 免费额度高）' },
  { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro（深度分析）' },
  { id: 'gemini-2.0-flash', label: 'gemini-2.0-flash（极速）' },
];

const OPENAI_MODEL_PRESETS = [
  { id: 'deepseek-flash', baseUrl: 'https://api.deepseek.com/v1', label: 'DeepSeek-V4.1-Flash（多模态）' },
  { id: 'deepseek-v4-pro', baseUrl: 'https://api.deepseek.com/v1', label: 'DeepSeek-V4-Pro' },
  { id: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1', label: 'gpt-4o-mini' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  config,
  onSave,
  onCleanWorktrees,
  onClose,
}) => {
  const [tab, setTab] = useState<'ai' | 'repo' | 'env'>('ai');
  const [provider, setProvider] = useState<AiProviderType>('gemini');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [autoAnalyzeNewBranches, setAutoAnalyzeNewBranches] = useState(true);
  const [testingAi, setTestingAi] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const [devCommand, setDevCommand] = useState('');
  const [installCommand, setInstallCommand] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [copyFilesText, setCopyFilesText] = useState('');
  const [maxConcurrent, setMaxConcurrent] = useState(4);

  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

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

    setDevCommand(config.repoConfig.devCommand || '');
    setInstallCommand(config.repoConfig.installCommand || '');
    setBaseBranch(config.repoConfig.baseBranch || '');
    setCopyFilesText((config.repoConfig.copyFiles || []).join(', '));
    setMaxConcurrent(config.repoConfig.maxConcurrentInstances ?? 4);
    setSavedNotice(false);
  }, [config, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleProviderChange = (next: AiProviderType) => {
    setProvider(next);
    setBaseUrl(PROVIDER_DEFAULTS[next].baseUrl);
    setModel(PROVIDER_DEFAULTS[next].model);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const copyFiles = copyFilesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      await onSave({
        ai: {
          provider,
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          autoAnalyzeNewBranches,
          ...(clearKey ? { apiKey: '' } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        },
        repoConfig: {
          devCommand: devCommand.trim() || undefined,
          installCommand: installCommand.trim() || undefined,
          baseBranch: baseBranch.trim() || undefined,
          copyFiles: copyFiles.length > 0 ? copyFiles : undefined,
          maxConcurrentInstances: Math.max(1, Math.min(8, Number(maxConcurrent) || 4)),
        },
      });
      setSavedNotice(true);
      setApiKey('');
      setClearKey(false);
    } finally {
      setSaving(false);
    }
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
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm"
      style={{ background: 'rgba(15, 20, 30, 0.36)' }}
      onClick={onClose}
    >
      <div
        className="bl-modal w-full max-w-lg flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="bl-modal-head h-13 px-6 flex items-center justify-between">
          <span className="text-sm font-semibold">设置 · SETTINGS</span>
          <button
            type="button"
            onClick={onClose}
            className="mono text-sm px-1 opacity-60 hover:opacity-100"
            aria-label="关闭设置"
          >
            ×
          </button>
        </div>

        {/* Tab */}
        <div className="px-5 flex gap-6" style={{ borderBottom: '1px solid var(--hair)' }}>
          {(
            [
              { id: 'ai', label: 'AI 批注模型' },
              { id: 'repo', label: '项目启动参数' },
              { id: 'env', label: '本机环境' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className="sheet-tab bl-subtab text-[13px] py-2.5"
              aria-selected={tab === item.id}
            >
              {item.label}
            </button>
          ))}
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4">
          {tab === 'ai' && (
            <div className="space-y-4">
              <div>
                <div className="caps mb-2">服务商</div>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: 'gemini', label: 'Google Gemini（推荐）' },
                      { id: 'openai', label: 'OpenAI 兼容' },
                      { id: 'anthropic', label: 'Claude' },
                      { id: 'none', label: '仅本地像素' },
                    ] as const
                  ).map((item) => (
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
          )}

          {tab === 'repo' && (
            <div className="space-y-4">
              <div>
                <label className="caps block mb-1">自定义启动命令（留空自动识别 Vite）</label>
                <input
                  type="text"
                  value={devCommand}
                  onChange={(e) => setDevCommand(e.target.value)}
                  placeholder="npx vite --port {port} --host 127.0.0.1 --strictPort"
                  className="sheet-input w-full h-8 text-xs mono"
                />
              </div>

              <div>
                <label className="caps block mb-1">自定义依赖安装命令</label>
                <input
                  type="text"
                  value={installCommand}
                  onChange={(e) => setInstallCommand(e.target.value)}
                  placeholder="pnpm install --prefer-offline"
                  className="sheet-input w-full h-8 text-xs mono"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="caps block mb-1">默认主干分支</label>
                  <input
                    type="text"
                    value={baseBranch}
                    onChange={(e) => setBaseBranch(e.target.value)}
                    placeholder="自动检测 main"
                    className="sheet-input w-full h-8 text-xs mono"
                  />
                </div>
                <div>
                  <label className="caps block mb-1">最大保活实例数</label>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={maxConcurrent}
                    onChange={(e) => setMaxConcurrent(Number(e.target.value))}
                    className="sheet-input w-full h-8 text-xs mono"
                  />
                </div>
              </div>

              <div>
                <label className="caps block mb-1">自动复制到 Worktree 的文件（逗号分隔）</label>
                <input
                  type="text"
                  value={copyFilesText}
                  onChange={(e) => setCopyFilesText(e.target.value)}
                  placeholder=".env, .env.local"
                  className="sheet-input w-full h-8 text-xs mono"
                />
              </div>
            </div>
          )}

          {tab === 'env' && (
            <div className="space-y-4 text-xs">
              <div className="pb-3" style={{ borderBottom: '1px solid var(--hair)' }}>
                <div className="caps mb-1">当前工作仓库</div>
                <div className="mono break-all">{config?.activeRepoPath || '尚未选择'}</div>
              </div>
              <div className="pb-3" style={{ borderBottom: '1px solid var(--hair)' }}>
                <div className="caps mb-1">本机 CHROME 路径</div>
                <div className="mono break-all" style={{ color: 'var(--muted)' }}>
                  {config?.chromePath || '未检测到'}
                </div>
              </div>
              <div className="flex items-center justify-between gap-4 pt-1">
                <div>
                  <div className="font-medium">清理临时 Worktree 缓存</div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>
                    停止全部预览进程并释放磁盘空间，不影响主仓库。
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void onCleanWorktrees()}
                  className="sheet-btn sheet-btn-accent shrink-0"
                >
                  立即清理
                </button>
              </div>
            </div>
          )}

          <div
            className="pt-3 flex items-center justify-between"
            style={{ borderTop: '1px solid var(--hair)' }}
          >
            <div className="text-xs" style={{ color: 'var(--accent)' }}>
              {savedNotice ? '已保存生效' : ''}
            </div>
            <div className="flex items-center gap-3">
              <button type="button" onClick={onClose} className="sheet-btn">
                关闭
              </button>
              {tab !== 'env' && (
                <button type="submit" disabled={saving} className="sheet-btn sheet-btn-primary">
                  {saving ? '保存中…' : '保存配置'}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
