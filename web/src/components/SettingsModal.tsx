import React, { useEffect, useState } from 'react';
import type { AiProviderType, AppConfigResponse, RepoOverrideConfig } from '../types';

interface SettingsModalProps {
  open: boolean;
  config: AppConfigResponse | null;
  onSave: (payload: {
    ai?: { provider: AiProviderType; apiKey?: string; baseUrl?: string; model?: string };
    repoConfig?: RepoOverrideConfig;
  }) => Promise<void>;
  onCleanWorktrees: () => Promise<void>;
  onClose: () => void;
}

const PROVIDER_DEFAULTS: Record<AiProviderType, { baseUrl: string; model: string; hint: string }> = {
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    hint: '兼容 OpenAI、通义千问 VL、DeepSeek、OpenRouter 及各类兼容中转接口。',
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
    hint: 'Google Gemini 原生多模态接口，适合高性价比中文视觉批注。',
  },
  anthropic: {
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-3-5-sonnet-latest',
    hint: 'Anthropic Claude 原生多模态接口。',
  },
  none: {
    baseUrl: '',
    model: '',
    hint: '不调用外部大模型，仅使用本地像素差红框与 DOM 差异分析。',
  },
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  config,
  onSave,
  onCleanWorktrees,
  onClose,
}) => {
  const [tab, setTab] = useState<'ai' | 'repo' | 'env'>('ai');
  const [provider, setProvider] = useState<AiProviderType>('openai');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);

  const [devCommand, setDevCommand] = useState('');
  const [installCommand, setInstallCommand] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [copyFilesText, setCopyFilesText] = useState('');
  const [maxConcurrent, setMaxConcurrent] = useState(4);

  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    if (!config || !open) return;
    setProvider(config.ai.provider);
    setBaseUrl(config.ai.baseUrl || PROVIDER_DEFAULTS[config.ai.provider].baseUrl);
    setModel(config.ai.model || PROVIDER_DEFAULTS[config.ai.provider].model);
    setApiKey('');
    setClearKey(false);

    setDevCommand(config.repoConfig.devCommand || '');
    setInstallCommand(config.repoConfig.installCommand || '');
    setBaseBranch(config.repoConfig.baseBranch || '');
    setCopyFilesText((config.repoConfig.copyFiles || []).join(', '));
    setMaxConcurrent(config.repoConfig.maxConcurrentInstances ?? 4);
    setSavedNotice(false);
  }, [config, open]);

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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(20, 19, 17, 0.45)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg flex flex-col overflow-hidden"
        style={{ background: 'var(--bg)', border: '1.5px solid var(--rule)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div
          className="h-12 px-5 flex items-center justify-between"
          style={{ borderBottom: '2px solid var(--rule)' }}
        >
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
              className="sheet-tab text-xs py-2.5"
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
                      { id: 'openai', label: 'OpenAI 兼容' },
                      { id: 'gemini', label: 'Google Gemini' },
                      { id: 'anthropic', label: 'Claude' },
                      { id: 'none', label: '仅本地像素' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleProviderChange(item.id)}
                      className="h-8 px-3 text-xs text-left transition-colors"
                      style={{
                        border: `1px solid ${provider === item.id ? 'var(--rule)' : 'var(--hair-strong)'}`,
                        background: provider === item.id ? 'var(--ink)' : 'transparent',
                        color: provider === item.id ? 'var(--bg)' : 'var(--ink)',
                        fontWeight: provider === item.id ? 600 : 400,
                      }}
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
                  </div>

                  <div>
                    <div className="flex items-baseline justify-between mb-1">
                      <label className="caps">API KEY</label>
                      {config?.ai.hasApiKey && !clearKey && (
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
                      )}
                    </div>
                    <input
                      type="password"
                      value={apiKey}
                      onChange={(e) => {
                        setApiKey(e.target.value);
                        setClearKey(false);
                      }}
                      placeholder={
                        config?.ai.hasApiKey && !clearKey
                          ? '留空保持不变，或输入新 Key 替换'
                          : '仅保存在本机 ~/.branch-lens/config.json'
                      }
                      className="sheet-input w-full h-8 text-xs mono"
                    />
                  </div>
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
