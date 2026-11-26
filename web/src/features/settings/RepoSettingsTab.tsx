import React, { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import type { AppConfigResponse, RepoOverrideConfig } from '../../types';

export interface RepoSettingsTabHandle {
  getPayload: () => RepoOverrideConfig;
}

interface RepoSettingsTabProps {
  open: boolean;
  hidden: boolean;
  config: AppConfigResponse | null;
}

export const RepoSettingsTab = forwardRef<RepoSettingsTabHandle, RepoSettingsTabProps>(
  ({ open, hidden, config }, ref) => {
    const [devCommand, setDevCommand] = useState('');
    const [installCommand, setInstallCommand] = useState('');
    const [baseBranch, setBaseBranch] = useState('');
    const [copyFilesText, setCopyFilesText] = useState('');
    const [maxConcurrent, setMaxConcurrent] = useState(4);

    useEffect(() => {
      if (!config || !open) return;
      setDevCommand(config.repoConfig.devCommand || '');
      setInstallCommand(config.repoConfig.installCommand || '');
      setBaseBranch(config.repoConfig.baseBranch || '');
      setCopyFilesText((config.repoConfig.copyFiles || []).join(', '));
      setMaxConcurrent(config.repoConfig.maxConcurrentInstances ?? 4);
    }, [config, open]);

    useImperativeHandle(
      ref,
      () => ({
        getPayload: () => {
          const copyFiles = copyFilesText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          return {
            devCommand: devCommand.trim() || undefined,
            installCommand: installCommand.trim() || undefined,
            baseBranch: baseBranch.trim() || undefined,
            copyFiles: copyFiles.length > 0 ? copyFiles : undefined,
            maxConcurrentInstances: Math.max(1, Math.min(8, Number(maxConcurrent) || 4)),
          };
        },
      }),
      [devCommand, installCommand, baseBranch, copyFilesText, maxConcurrent],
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
      </div>
    );
  },
);

RepoSettingsTab.displayName = 'RepoSettingsTab';
