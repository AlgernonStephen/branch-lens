import React, { useEffect, useState } from 'react';
import { X, Sparkles, Sliders, Wrench, Save, Trash2, CheckCircle2 } from 'lucide-react';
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
    hint: '兼容 OpenAI、通义千问 VL (DashScope)、DeepSeek、OpenRouter 及各类中转站',
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
    hint: 'Google Gemini 原生多模态接口，视觉理解与中文批注性价比高',
  },
  anthropic: {
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-3-5-sonnet-latest',
    hint: 'Anthropic Claude 原生多模态接口',
  },
  none: {
    baseUrl: '',
    model: '',
    hint: '不调用外部大模型，纯本地像素差精准红框 + DOM 差异摘要',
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
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-slate-950 border border-slate-700/80 shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="h-12 px-4 border-b border-slate-800 flex items-center justify-between">
          <span className="text-sm font-semibold text-slate-100">枝镜 BranchLens 设置</span>
          <button
            type="button"
            onClick={onClose}
            className="h-7 w-7 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab 导航 */}
        <div className="px-4 pt-3 flex gap-1 border-b border-slate-800/80">
          {(
            [
              { id: 'ai', label: 'AI 视觉批注模型', icon: Sparkles },
              { id: 'repo', label: '当前项目启动配置', icon: Sliders },
              { id: 'env', label: '本机环境与清理', icon: Wrench },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`px-3 py-2 text-xs font-medium flex items-center gap-1.5 border-b-2 transition-colors ${
                  active
                    ? 'border-indigo-500 text-indigo-300'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-4">
          {tab === 'ai' && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  模型服务商
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: 'openai', label: 'OpenAI 兼容接口' },
                      { id: 'gemini', label: 'Google Gemini' },
                      { id: 'anthropic', label: 'Anthropic Claude' },
                      { id: 'none', label: '仅本地像素分析' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleProviderChange(item.id)}
                      className={`h-9 px-3 rounded-lg border text-xs font-medium text-left transition-colors ${
                        provider === item.id
                          ? 'bg-indigo-600/20 border-indigo-500 text-indigo-200'
                          : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-[11px] text-slate-500">
                  {PROVIDER_DEFAULTS[provider].hint}
                </p>
              </div>

              {provider !== 'none' && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      API Base URL
                    </label>
                    <input
                      type="text"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder={PROVIDER_DEFAULTS[provider].baseUrl}
                      className="w-full h-9 px-3 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      视觉模型名称 (Model)
                    </label>
                    <input
                      type="text"
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      placeholder={PROVIDER_DEFAULTS[provider].model}
                      className="w-full h-9 px-3 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs font-medium text-slate-300">API Key</label>
                      {config?.ai.hasApiKey && !clearKey && (
                        <div className="flex items-center gap-2 text-[11px]">
                          <span className="text-emerald-400 font-mono">
                            已保存：{config.ai.apiKeyMasked}
                          </span>
                          <button
                            type="button"
                            onClick={() => setClearKey(true)}
                            className="text-rose-400 hover:text-rose-300"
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
                          ? '留空保持已保存的 Key 不变，或输入新 Key 替换'
                          : '输入 API Key（仅保存在本机 ~/.branch-lens/config.json）'
                      }
                      className="w-full h-9 px-3 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'repo' && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  自定义前端启动命令（留空则自动识别 Vite）
                </label>
                <input
                  type="text"
                  value={devCommand}
                  onChange={(e) => setDevCommand(e.target.value)}
                  placeholder="例如：npx vite --port {port} --host 127.0.0.1 --strictPort"
                  className="w-full h-9 px-3 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  自定义依赖安装命令（留空则自动识别 pnpm / npm / yarn）
                </label>
                <input
                  type="text"
                  value={installCommand}
                  onChange={(e) => setInstallCommand(e.target.value)}
                  placeholder="例如：pnpm install --prefer-offline"
                  className="w-full h-9 px-3 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    默认主干基准分支
                  </label>
                  <input
                    type="text"
                    value={baseBranch}
                    onChange={(e) => setBaseBranch(e.target.value)}
                    placeholder="自动检测 main / master"
                    className="w-full h-9 px-3 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    最大同时保活预览数
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={maxConcurrent}
                    onChange={(e) => setMaxConcurrent(Number(e.target.value))}
                    className="w-full h-9 px-3 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  自动复制到 Worktree 的未跟踪文件（逗号分隔）
                </label>
                <input
                  type="text"
                  value={copyFilesText}
                  onChange={(e) => setCopyFilesText(e.target.value)}
                  placeholder=".env, .env.local, .env.development"
                  className="w-full h-9 px-3 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>
          )}

          {tab === 'env' && (
            <div className="space-y-3 text-xs">
              <div className="rounded-xl bg-slate-900 border border-slate-800 p-3 space-y-1.5">
                <div className="text-slate-400">当前工作仓库</div>
                <div className="font-mono text-slate-200 break-all">
                  {config?.activeRepoPath || '尚未选择'}
                </div>
              </div>

              <div className="rounded-xl bg-slate-900 border border-slate-800 p-3 space-y-1.5">
                <div className="text-slate-400">本机无头截图 Chrome 路径</div>
                <div className="font-mono text-emerald-300 break-all">
                  {config?.chromePath || '未自动检测到 Chrome（可设置 BRANCH_LENS_CHROME_PATH）'}
                </div>
              </div>

              <div className="rounded-xl bg-amber-500/10 border border-amber-500/25 p-3 flex items-center justify-between gap-3">
                <div>
                  <div className="font-medium text-amber-200">清理临时 Worktree 缓存</div>
                  <div className="text-[11px] text-amber-200/70 mt-0.5">
                    停止当前项目全部运行中的预览实例并释放磁盘空间（不会影响主仓库代码）。
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void onCleanWorktrees()}
                  className="h-8 px-3 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium flex items-center gap-1 shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  立即清理
                </button>
              </div>
            </div>
          )}

          {/* 底部按钮 */}
          <div className="pt-2 border-t border-slate-800 flex items-center justify-between">
            <div>
              {savedNotice && (
                <span className="text-xs text-emerald-400 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  配置已保存生效
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-8 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-300"
              >
                关闭
              </button>
              {tab !== 'env' && (
                <button
                  type="submit"
                  disabled={saving}
                  className="h-8 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-medium text-white flex items-center gap-1.5"
                >
                  <Save className="w-3.5 h-3.5" />
                  {saving ? '保存中...' : '保存配置'}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
