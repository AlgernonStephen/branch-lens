import React, { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import type { AppConfigResponse, RepoAuthConfig, RepoOverrideConfig } from '../../types';

export interface RepoSettingsTabHandle {
  getPayload: () => RepoOverrideConfig;
}

interface RepoSettingsTabProps {
  open: boolean;
  hidden: boolean;
  config: AppConfigResponse | null;
}

function parseKeyValueMap(text: string, fieldLabel: string): Record<string, string> {
  const trimmed = text.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(`${fieldLabel} 必须为合法 JSON 对象或每行 key=value`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${fieldLabel} 必须为 JSON 对象`);
    }
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>)
        .filter(([k]) => k.trim().length > 0)
        .map(([k, v]) => [k.trim(), typeof v === 'string' ? v : JSON.stringify(v)]),
    );
  }
  const out: Record<string, string> = {};
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function formatKeyValueMap(map?: Record<string, string>): string {
  if (!map) return '';
  return Object.entries(map)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

export const RepoSettingsTab = forwardRef<RepoSettingsTabHandle, RepoSettingsTabProps>(
  ({ open, hidden, config }, ref) => {
    const [devCommand, setDevCommand] = useState('');
    const [installCommand, setInstallCommand] = useState('');
    const [baseBranch, setBaseBranch] = useState('');
    const [copyFilesText, setCopyFilesText] = useState('');
    const [maxConcurrent, setMaxConcurrent] = useState(4);

    // 免登录（双保险）与参数化路由配置
    const [presetLocalStorageText, setPresetLocalStorageText] = useState('');
    const [autoLoginUrl, setAutoLoginUrl] = useState('');
    const [autoLoginBodyJson, setAutoLoginBodyJson] = useState('');
    const [autoLoginTokenPath, setAutoLoginTokenPath] = useState('');
    const [autoLoginStorageKey, setAutoLoginStorageKey] = useState('');
    const [mockAuthEnabled, setMockAuthEnabled] = useState(false);
    const [mockAuthPathsText, setMockAuthPathsText] = useState('');
    const [mockUserJson, setMockUserJson] = useState('');
    const [routeParamsText, setRouteParamsText] = useState('');

    useEffect(() => {
      if (!config || !open) return;
      const rc = config.repoConfig;
      const auth = rc.auth;
      setDevCommand(rc.devCommand || '');
      setInstallCommand(rc.installCommand || '');
      setBaseBranch(rc.baseBranch || '');
      setCopyFilesText((rc.copyFiles || []).join(', '));
      setMaxConcurrent(rc.maxConcurrentInstances ?? 4);

      setPresetLocalStorageText(formatKeyValueMap(auth?.presetLocalStorage));
      setAutoLoginUrl(auth?.autoLogin?.url || '');
      setAutoLoginBodyJson(auth?.autoLogin?.bodyJson || '');
      setAutoLoginTokenPath(auth?.autoLogin?.tokenPath || '');
      setAutoLoginStorageKey(auth?.autoLogin?.storageKey || '');
      setMockAuthEnabled(!!auth?.mockAuthEnabled);
      setMockAuthPathsText((auth?.mockAuthPaths || []).join(', '));
      setMockUserJson(auth?.mockUserJson || '');
      setRouteParamsText(formatKeyValueMap(rc.routeParams));
    }, [config, open]);

    useImperativeHandle(
      ref,
      () => ({
        getPayload: () => {
          const copyFiles = copyFilesText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);

          const presetLocalStorage = parseKeyValueMap(presetLocalStorageText, '预置 localStorage');
          const routeParams = parseKeyValueMap(routeParamsText, '参数化路由默认参数');
          const mockAuthPaths = mockAuthPathsText
            .split(/[,\n]/)
            .map((s) => s.trim())
            .filter(Boolean);
          const trimmedDevCommand = devCommand.trim();
          const trimmedInstallCommand = installCommand.trim();
          const trimmedBaseBranch = baseBranch.trim();
          const trimmedAutoUrl = autoLoginUrl.trim();
          const trimmedMockUser = mockUserJson.trim();

          const hasPresetStorage = Object.keys(presetLocalStorage).length > 0;
          const hasRouteParams = Object.keys(routeParams).length > 0;
          const hadAuth = Boolean(config?.repoConfig?.auth);
          const hadAutoLogin = Boolean(config?.repoConfig?.auth?.autoLogin);
          const hadRouteParams = Boolean(config?.repoConfig?.routeParams);
          const hadDevCommand = config?.repoConfig?.devCommand !== undefined;
          const hadInstallCommand = config?.repoConfig?.installCommand !== undefined;
          const hadBaseBranch = config?.repoConfig?.baseBranch !== undefined;
          const hadCopyFiles = config?.repoConfig?.copyFiles !== undefined;

          let auth: RepoAuthConfig | undefined;
          if (
            hadAuth ||
            mockAuthEnabled ||
            hasPresetStorage ||
            mockAuthPaths.length > 0 ||
            trimmedMockUser ||
            trimmedAutoUrl
          ) {
            auth = {
              mockAuthEnabled,
              ...(mockAuthPaths.length > 0 || hadAuth ? { mockAuthPaths } : {}),
              ...(trimmedMockUser || hadAuth ? { mockUserJson: trimmedMockUser } : {}),
              ...(hasPresetStorage || hadAuth ? { presetLocalStorage } : {}),
              ...(trimmedAutoUrl
                ? {
                    autoLogin: {
                      url: trimmedAutoUrl,
                      bodyJson: autoLoginBodyJson.trim() || '{}',
                      ...(autoLoginTokenPath.trim() ? { tokenPath: autoLoginTokenPath.trim() } : {}),
                      ...(autoLoginStorageKey.trim()
                        ? { storageKey: autoLoginStorageKey.trim() }
                        : {}),
                    },
                  }
                : hadAutoLogin
                  ? {
                      autoLogin: {
                        url: '',
                        bodyJson: '{}',
                      },
                    }
                  : {}),
            };
          }

          return {
            ...(trimmedDevCommand || hadDevCommand ? { devCommand: trimmedDevCommand } : {}),
            ...(trimmedInstallCommand || hadInstallCommand
              ? { installCommand: trimmedInstallCommand }
              : {}),
            ...(trimmedBaseBranch || hadBaseBranch ? { baseBranch: trimmedBaseBranch } : {}),
            ...(copyFiles.length > 0 || hadCopyFiles ? { copyFiles } : {}),
            maxConcurrentInstances: Math.max(1, Math.min(8, Number(maxConcurrent) || 4)),
            ...(hasRouteParams || hadRouteParams ? { routeParams } : {}),
            ...(auth ? { auth } : {}),
          };
        },
      }),
      [
        config,
        devCommand,
        installCommand,
        baseBranch,
        copyFilesText,
        maxConcurrent,
        presetLocalStorageText,
        autoLoginUrl,
        autoLoginBodyJson,
        autoLoginTokenPath,
        autoLoginStorageKey,
        mockAuthEnabled,
        mockAuthPathsText,
        mockUserJson,
        routeParamsText,
      ],
    );

    return (
      <div
        data-settings-tab="repo"
        className={hidden ? 'hidden' : 'space-y-4'}
        aria-hidden={hidden || undefined}
      >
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

        {/* 免登录与路由参数（双保险） */}
        <div
          className="pt-4 space-y-3"
          style={{ borderTop: '1px solid var(--hair)' }}
        >
          <div className="text-xs font-semibold" style={{ color: 'var(--ink)' }}>
            免登录与路由参数（双保险）
          </div>

          {/* 保险一 */}
          <div
            className="p-3 rounded-lg space-y-2.5"
            style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
          >
            <div className="caps">保险一 · 预置存储与测试账号自动登录</div>

            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--muted)' }}>
                预置 localStorage（每行 key=value 或 JSON 对象）
              </label>
              <textarea
                rows={2}
                aria-label="预置 localStorage"
                value={presetLocalStorageText}
                onChange={(e) => setPresetLocalStorageText(e.target.value)}
                placeholder={'token=demo-token\nrole=admin'}
                className="sheet-input w-full py-1.5 text-xs mono resize-y"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] mb-1" style={{ color: 'var(--muted)' }}>
                  自动登录接口路径（以 / 开头）
                </label>
                <input
                  type="text"
                  aria-label="自动登录接口路径"
                  value={autoLoginUrl}
                  onChange={(e) => setAutoLoginUrl(e.target.value)}
                  placeholder="/api/auth/login"
                  className="sheet-input w-full h-8 text-xs mono"
                />
              </div>
              <div>
                <label className="block text-[11px] mb-1" style={{ color: 'var(--muted)' }}>
                  Token 字段路径（可选）
                </label>
                <input
                  type="text"
                  aria-label="Token JSON 路径"
                  value={autoLoginTokenPath}
                  onChange={(e) => setAutoLoginTokenPath(e.target.value)}
                  placeholder="data.token"
                  className="sheet-input w-full h-8 text-xs mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] mb-1" style={{ color: 'var(--muted)' }}>
                  自动登录请求体 JSON
                </label>
                <input
                  type="text"
                  aria-label="自动登录请求体 JSON"
                  value={autoLoginBodyJson}
                  onChange={(e) => setAutoLoginBodyJson(e.target.value)}
                  placeholder='{"username":"demo","password":"123"}'
                  className="sheet-input w-full h-8 text-xs mono"
                />
              </div>
              <div>
                <label className="block text-[11px] mb-1" style={{ color: 'var(--muted)' }}>
                  写入 localStorage 键名（默认 token）
                </label>
                <input
                  type="text"
                  aria-label="写入 localStorage 键名"
                  value={autoLoginStorageKey}
                  onChange={(e) => setAutoLoginStorageKey(e.target.value)}
                  placeholder="token"
                  className="sheet-input w-full h-8 text-xs mono"
                />
              </div>
            </div>
          </div>

          {/* 保险二 */}
          <div
            className="p-3 rounded-lg space-y-2.5"
            style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="caps">保险二 · 代理层 Mock 免登</span>
              <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  aria-label="启用 Mock 免登模式"
                  checked={mockAuthEnabled}
                  onChange={(e) => setMockAuthEnabled(e.target.checked)}
                />
                <span>开启 Mock 免登</span>
              </label>
            </div>

            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--muted)' }}>
                自定义鉴权探针路径（逗号分隔，每项以 / 开头）
              </label>
              <input
                type="text"
                aria-label="自定义鉴权探针路径"
                value={mockAuthPathsText}
                onChange={(e) => setMockAuthPathsText(e.target.value)}
                placeholder="/api/auth/me, /api/user/profile"
                className="sheet-input w-full h-8 text-xs mono"
              />
            </div>

            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--muted)' }}>
                Mock 用户信息 JSON（可选）
              </label>
              <textarea
                rows={2}
                aria-label="Mock 用户信息 JSON"
                value={mockUserJson}
                onChange={(e) => setMockUserJson(e.target.value)}
                placeholder='{"id":1,"name":"Demo User","role":"admin"}'
                className="sheet-input w-full py-1.5 text-xs mono resize-y"
              />
            </div>
          </div>

          {/* 参数化路由默认参数 */}
          <div>
            <label className="caps block mb-1">
              参数化路由默认参数（每行 key=value 或 JSON，如 id=42 或 /orders/:id=/orders/42）
            </label>
            <textarea
              rows={2}
              aria-label="参数化路由默认参数"
              value={routeParamsText}
              onChange={(e) => setRouteParamsText(e.target.value)}
              placeholder={'id=1\n/orders/:id=/orders/42'}
              className="sheet-input w-full py-1.5 text-xs mono resize-y"
            />
          </div>
        </div>
      </div>
    );
  },
);

RepoSettingsTab.displayName = 'RepoSettingsTab';
