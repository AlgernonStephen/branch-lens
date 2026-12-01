import React, { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { useRepoStore } from '../../stores';
import type {
  AppConfigResponse,
  DepsPrewarmStatus,
  RepoAuthConfig,
  RepoOverrideConfig,
} from '../../types';

export function formatDepsCacheBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const formatted = value >= 100 ? String(Math.round(value)) : Number(value.toFixed(1)).toString();
  return `${formatted} ${units[unitIdx]}`;
}

function formatDepsCacheStatusText(status: DepsPrewarmStatus | null): string {
  if (status?.running) {
    if (status.currentPhase === 'scanning') {
      return '正在扫描全仓分支锁文件…';
    }
    if (status.currentPhase === 'paused') {
      return `已为前台对比让路暂停（已就绪 ${status.readyLocks}/${status.totalLocks} 个依赖版本）`;
    }
    return `预热中 ${status.readyLocks}/${status.totalLocks} 个依赖版本${status.currentBranch ? ` · 当前：${status.currentBranch}` : ''}…`;
  }
  if (status && status.cacheEntries > 0) {
    return `已就绪 · 已缓存 ${status.cacheEntries} 个依赖快照（约 ${formatDepsCacheBytes(status.cacheBytes)}）`;
  }
  return '暂未缓存依赖快照（对比任意分支时会自动沉淀复用）';
}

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
    const [prewarmAllBranches, setPrewarmAllBranches] = useState(false);
    const [prewarmTouched, setPrewarmTouched] = useState(false);
    const [clearNotice, setClearNotice] = useState<string | null>(null);
    const [clearError, setClearError] = useState<string | null>(null);

    const depsPrewarmStatus = useRepoStore((s) => s.depsPrewarmStatus);
    const clearingDepsCache = useRepoStore((s) => s.clearingDepsCache);
    const refreshDepsPrewarmStatus = useRepoStore((s) => s.refreshDepsPrewarmStatus);
    const clearDepsCache = useRepoStore((s) => s.clearDepsCache);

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
      setPrewarmAllBranches(Boolean(rc.prewarmAllBranches));
      setPrewarmTouched(false);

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

    useEffect(() => {
      if (!open || hidden) return;
      setClearNotice(null);
      setClearError(null);
      void refreshDepsPrewarmStatus();
    }, [open, hidden, refreshDepsPrewarmStatus]);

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
          const hadPrewarmAllBranches = config?.repoConfig?.prewarmAllBranches !== undefined;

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
            ...(prewarmTouched || prewarmAllBranches || hadPrewarmAllBranches
              ? { prewarmAllBranches }
              : {}),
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
        prewarmAllBranches,
        prewarmTouched,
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

    const handleClearDepsCache = async () => {
      if (clearingDepsCache) return;
      setClearNotice(null);
      setClearError(null);
      try {
        const res = await clearDepsCache();
        setClearNotice(
          res.removedEntries > 0
            ? `已清理 ${res.removedEntries} 个依赖快照，释放约 ${formatDepsCacheBytes(res.freedBytes)}`
            : '当前依赖快照池已清空',
        );
      } catch (err) {
        setClearError(err instanceof Error ? err.message : String(err));
      }
    };

    const canClearDepsCache =
      !clearingDepsCache &&
      Boolean(depsPrewarmStatus?.running || (depsPrewarmStatus?.cacheEntries ?? 0) > 0);
    const depsCacheStatusText = formatDepsCacheStatusText(depsPrewarmStatus);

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

        {/* 依赖加速与缓存（REQ-045） */}
        <div
          className="pt-4 space-y-2.5"
          style={{ borderTop: '1px solid var(--hair)' }}
        >
          <div className="text-xs font-semibold" style={{ color: 'var(--ink)' }}>
            依赖加速与缓存
          </div>

          <div
            className="bl-deps-cache-card p-3 rounded-lg space-y-3"
            style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-0.5 flex-1">
                <label
                  htmlFor="bl-repo-prewarm-toggle"
                  className="block text-xs font-medium cursor-pointer"
                  style={{ color: 'var(--ink)' }}
                >
                  后台预加载所有分支依赖
                </label>
                <p className="text-[11px] leading-relaxed m-0" style={{ color: 'var(--muted)' }}>
                  按锁文件去重后台落盘依赖快照，不常驻额外服务；开启保存立即预热，关闭保存立即中止。
                </p>
              </div>
              <input
                id="bl-repo-prewarm-toggle"
                type="checkbox"
                role="switch"
                aria-label="后台预加载所有分支依赖"
                data-testid="repo-prewarm-toggle"
                checked={prewarmAllBranches}
                onChange={(e) => {
                  setPrewarmAllBranches(e.target.checked);
                  setPrewarmTouched(true);
                }}
                className="bl-switch-input shrink-0 mt-0.5"
              />
            </div>

            <div
              className="pt-2.5 flex items-center justify-between gap-3 flex-wrap"
              style={{ borderTop: '1px solid var(--hair)' }}
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="caps">依赖快照池</div>
                <div
                  data-testid="repo-deps-cache-status"
                  className="text-[11.5px] leading-relaxed break-words"
                  style={{ color: depsPrewarmStatus?.running ? 'var(--accent)' : 'var(--muted)' }}
                >
                  {depsCacheStatusText}
                </div>
              </div>
              <button
                type="button"
                data-testid="repo-clear-deps-cache-btn"
                disabled={!canClearDepsCache}
                onClick={() => void handleClearDepsCache()}
                className="sheet-btn shrink-0"
                style={{ height: 30, padding: '0 12px', fontSize: 12 }}
              >
                {clearingDepsCache ? '清理中…' : '清理依赖缓存'}
              </button>
            </div>

            {(clearNotice || clearError) && (
              <div
                role={clearError ? 'alert' : 'status'}
                data-testid="repo-clear-deps-cache-notice"
                className="text-[11.5px] leading-relaxed"
                style={{ color: clearError ? 'var(--redline, #dc2626)' : 'var(--accent)' }}
              >
                {clearError ? `清理失败：${clearError}` : clearNotice}
              </div>
            )}
          </div>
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
