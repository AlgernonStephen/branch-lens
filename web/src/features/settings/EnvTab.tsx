import React from 'react';
import { useUiStore, type SettingsTabId } from '../../stores';
import type { AppConfigResponse } from '../../types';
import { DoctorChecklist } from '../doctor/DoctorChecklist';

interface EnvTabProps {
  hidden: boolean;
  config: AppConfigResponse | null;
  onCleanWorktrees: () => Promise<void>;
}

export const EnvTab: React.FC<EnvTabProps> = ({ hidden, config, onCleanWorktrees }) => {
  const setSettingsTab = useUiStore((s) => s.setSettingsTab);

  return (
    <div
      data-settings-tab="env"
      className={hidden ? 'hidden' : 'space-y-4 text-xs'}
      aria-hidden={hidden || undefined}
    >
      <div className="pb-3" style={{ borderBottom: '1px solid var(--hair)' }}>
        <div className="caps mb-1">当前工作仓库</div>
        <div className="mono break-all">{config?.activeRepoPath || '尚未选择'}</div>
      </div>
      <div className="pb-3" style={{ borderBottom: '1px solid var(--hair)' }}>
        <div className="caps mb-1">本机 CHROME 路径</div>
        <div className="mono break-all" style={{ color: 'var(--muted)' }}>
          {config?.chromePath || '未检测到（可通过 BRANCH_LENS_CHROME_PATH 指定）'}
        </div>
      </div>

      {/* 复用 7 项环境自检清单，支持随时复检与快捷跳转 */}
      <div className="pb-3" style={{ borderBottom: '1px solid var(--hair)' }}>
        <DoctorChecklist
          enabled={!hidden}
          compact
          currentSettingsTab="env"
          onOpenSettingsTab={(nextTab: SettingsTabId) => setSettingsTab(nextTab)}
          title="环境自检（7 项）"
        />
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
  );
};
