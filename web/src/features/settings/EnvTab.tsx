import React from 'react';
import { Check, ExternalLink } from 'lucide-react';
import { useDshSwitchStyle } from '../../hooks/useDshSwitchStyle';
import { useHost } from '../../hooks/useHost';
import { useRepoStore, useUiStore, type SettingsTabId } from '../../stores';
import type { AppConfigResponse } from '../../types';
import { BrandMark } from '../../ui/BrandMark';
import { DoctorChecklist } from '../doctor/DoctorChecklist';
import { SessionSourcesCard } from './SessionSourcesCard';

interface EnvTabProps {
  hidden: boolean;
  config: AppConfigResponse | null;
  onCleanWorktrees: () => Promise<void>;
}

const DshSwitchStyleSection: React.FC = () => {
  const { switchStyle, setSwitchStyle } = useDshSwitchStyle();
  const branchCount = useRepoStore((s) => s.repo?.branches.length ?? 0);

  return (
    <div
      className="pb-4"
      style={{ borderBottom: '1px solid var(--hair)' }}
      data-testid="dsh-switch-style-section"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2.5">
        <div className="font-semibold text-[12.5px]" style={{ color: 'var(--ink)' }}>
          DeepSeek Harness 顶栏入口样式
        </div>
        <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
          即时生效 · 也可直接右键点击 DSH 顶栏胶囊切换
        </span>
      </div>

      <div
        role="radiogroup"
        aria-label="DeepSeek Harness 顶栏入口样式"
        className="grid grid-cols-1 sm:grid-cols-2 gap-2.5"
      >
        {/* 方案 02：极简单键（默认） */}
        <button
          type="button"
          role="radio"
          aria-checked={switchStyle === 'compact-badge'}
          data-testid="dsh-switch-style-compact-badge"
          data-active={switchStyle === 'compact-badge' ? 'true' : 'false'}
          onClick={() => setSwitchStyle('compact-badge')}
          className="bl-dsh-style-card"
        >
          <div className="bl-dsh-preview-stage" aria-hidden="true">
            <span className="bl-dsh-mini-compact">
              <span className="bl-dsh-mini-icon-badge">
                <BrandMark size={13} />
              </span>
              <span className="bl-dsh-mini-label">打开枝镜</span>
              <span className="bl-dsh-mini-kbd mono">⌥⇧B</span>
            </span>
          </div>

          <div className="bl-dsh-style-meta">
            <div className="flex items-center justify-between gap-2 w-full">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="bl-dsh-style-title">极简单键</span>
                <span className="bl-dsh-style-tag">默认</span>
              </div>
              <span
                className="bl-dsh-style-check"
                data-active={switchStyle === 'compact-badge' ? 'true' : 'false'}
                aria-hidden="true"
              >
                {switchStyle === 'compact-badge' && <Check size={11} strokeWidth={2.8} />}
              </span>
            </div>
            <p className="bl-dsh-style-desc">
              宽度精简，与 Synapse 并排不再重复出现两个「对话」
            </p>
          </div>
        </button>

        {/* 方案 04：内凹白键（含分支角标） */}
        <button
          type="button"
          role="radio"
          aria-checked={switchStyle === 'recessed-segmented'}
          data-testid="dsh-switch-style-recessed-segmented"
          data-active={switchStyle === 'recessed-segmented' ? 'true' : 'false'}
          onClick={() => setSwitchStyle('recessed-segmented')}
          className="bl-dsh-style-card"
        >
          <div className="bl-dsh-preview-stage" aria-hidden="true">
            <span className="bl-dsh-mini-recessed">
              <span className="bl-dsh-mini-seg-idle">对话</span>
              <span className="bl-dsh-mini-seg-cap">
                <BrandMark size={13} />
                <span>枝镜</span>
                {branchCount > 0 && (
                  <span
                    className="bl-dsh-mini-count mono"
                    data-testid="dsh-preview-branch-count"
                  >
                    {branchCount}
                  </span>
                )}
              </span>
            </span>
          </div>

          <div className="bl-dsh-style-meta">
            <div className="flex items-center justify-between gap-2 w-full">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="bl-dsh-style-title">内凹白键</span>
                <span className="bl-dsh-style-tag">含分支角标</span>
              </div>
              <span
                className="bl-dsh-style-check"
                data-active={switchStyle === 'recessed-segmented' ? 'true' : 'false'}
                aria-hidden="true"
              >
                {switchStyle === 'recessed-segmented' && <Check size={11} strokeWidth={2.8} />}
              </span>
            </div>
            <p className="bl-dsh-style-desc">轻盈去黑块，实时显示当前仓库分支数量</p>
          </div>
        </button>
      </div>
    </div>
  );
};

export const EnvTab: React.FC<EnvTabProps> = ({ hidden, config, onCleanWorktrees }) => {
  const setSettingsTab = useUiStore((s) => s.setSettingsTab);
  const openOnboarding = useUiStore((s) => s.openOnboarding);
  const { isDesktop, isHarnessPage } = useHost();

  return (
    <div
      data-settings-tab="env"
      className={hidden ? 'hidden' : 'space-y-4 text-xs'}
      aria-hidden={hidden || undefined}
    >
      {isHarnessPage && <DshSwitchStyleSection />}

      <div className="pb-3" style={{ borderBottom: '1px solid var(--hair)' }}>
        <div className="caps mb-1">当前工作仓库</div>
        <div className="mono break-all">{config?.activeRepoPath || '尚未选择'}</div>
      </div>
      <div className="pb-3" style={{ borderBottom: '1px solid var(--hair)' }}>
        <div className="flex items-center justify-between gap-2 flex-wrap mb-1">
          <div className="caps">本机 CHROME / CHROMIUM 路径</div>
          {isDesktop && (
            <span
              className="bl-status-badge"
              data-status={config?.chromePath ? 'ok' : 'warn'}
              data-testid="env-desktop-chrome-badge"
            >
              {config?.chromePath ? '轻壳内核就绪' : '建议安装 Chrome'}
            </span>
          )}
        </div>
        {isDesktop && (
          <p className="text-[11px] mb-1.5 m-0 leading-relaxed" style={{ color: 'var(--muted)' }}>
            桌面轻壳核心依赖（支持 Chrome / Canary / Edge / Brave / Arc），用于驱动独立桌面应用窗口与红框视觉批注。
          </p>
        )}
        <div className="mono break-all" style={{ color: 'var(--muted)' }}>
          {config?.chromePath || '未检测到（可通过 BRANCH_LENS_CHROME_PATH 指定）'}
        </div>
        {isDesktop && !config?.chromePath && (
          <div className="mt-2 flex items-center gap-2 flex-wrap">
            <a
              href="https://www.google.com/chrome/"
              target="_blank"
              rel="noopener noreferrer"
              data-testid="env-chrome-download-link"
              className="bl-doctor-mini-btn no-underline"
            >
              <span>下载 Chrome 官方版</span>
              <ExternalLink size={11} />
            </a>
          </div>
        )}
      </div>

      {/* 本地对话记录来源（9 大 AI 编程工具只读日志开关与探测状态） */}
      <SessionSourcesCard config={config} />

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

      <div
        className="flex items-center justify-between gap-4 pb-3"
        style={{ borderBottom: '1px solid var(--hair)' }}
      >
        <div>
          <div className="font-medium">首次使用引导向导</div>
          <div className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>
            重新查看环境快检、项目选择、AI 解读与编程助手 4 步引导。
          </div>
        </div>
        <button
          type="button"
          onClick={openOnboarding}
          data-testid="settings-rerun-onboarding-btn"
          className="sheet-btn shrink-0"
        >
          重新运行新手引导
        </button>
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
