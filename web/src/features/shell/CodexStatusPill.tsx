import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  TASK_AGENT_IDS,
  type AgentConfig,
  type AgentStatusResponse,
  type CodexReasoningEffort,
} from '../../types';
import {
  formatShortAgentVersion,
  getAgentMeta,
  getEffectiveDefaultAgent,
  listInstalledAgents,
  resolveAgentStatuses,
} from '../../ui/taskAgentsMeta';
import {
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_REASONING_EFFORT,
} from '../settings/codexPresets';

export interface AgentStatusPillProps {
  agentStatus: AgentStatusResponse | null;
  agentConfig?: AgentConfig;
  configuredModel: string;
  configuredEffort?: CodexReasoningEffort;
  modelErrorMessage: string | null;
  onOpenAgentSettings: () => void;
}

export type CodexStatusPillProps = AgentStatusPillProps;

export const AgentStatusPill: React.FC<AgentStatusPillProps> = ({
  agentStatus,
  agentConfig,
  configuredModel,
  configuredEffort,
  modelErrorMessage,
  onOpenAgentSettings,
}) => {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!popoverOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopoverOpen(false);
    };
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [popoverOpen]);

  const effectiveConfig = useMemo<AgentConfig>(
    () => ({
      ...agentConfig,
      codexModel: agentConfig?.codexModel || configuredModel || DEFAULT_CODEX_MODEL,
      codexReasoningEffort:
        agentConfig?.codexReasoningEffort || configuredEffort || DEFAULT_CODEX_REASONING_EFFORT,
    }),
    [agentConfig, configuredEffort, configuredModel],
  );

  const statuses = useMemo(
    () => resolveAgentStatuses(agentStatus, effectiveConfig),
    [agentStatus, effectiveConfig],
  );
  const defaultAgent = getEffectiveDefaultAgent(agentStatus, effectiveConfig);
  const installedAgents = useMemo(() => listInstalledAgents(statuses), [statuses]);
  const installedCount = installedAgents.length;

  const defaultStatus = statuses[defaultAgent];
  const primaryStatus = defaultStatus.installed
    ? defaultStatus
    : installedAgents[0] ?? defaultStatus;
  const primaryMeta = getAgentMeta(primaryStatus.id);
  const shortVersion = formatShortAgentVersion(primaryStatus.version);
  const primaryModel =
    primaryStatus.model ||
    (primaryStatus.id === 'codex'
      ? configuredModel || DEFAULT_CODEX_MODEL
      : 'CLI 默认模型');
  const primaryEffort = primaryStatus.capabilities.reasoningEffort
    ? primaryStatus.reasoningEffort ||
      (primaryStatus.id === 'codex'
        ? configuredEffort || DEFAULT_CODEX_REASONING_EFFORT
        : undefined)
    : undefined;

  if (modelErrorMessage) {
    return (
      <div className="relative" ref={containerRef}>
        <button
          type="button"
          onClick={onOpenAgentSettings}
          className="bl-pill-action bl-codex-pill inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap"
          data-codex-state="model-error"
          data-agent-state="model-error"
          style={{ color: 'var(--redline, var(--accent))' }}
          title={`最近任务因模型不可用失败：${modelErrorMessage}。点击前往「设置 → 编程助手」更换模型`}
        >
          <span
            className="inline-block w-1.5 h-1.5 rounded-full"
            style={{ background: 'var(--redline, var(--accent))' }}
          />
          <span>模型不可用</span>
        </button>
      </div>
    );
  }

  if (agentStatus && installedCount === 0) {
    return (
      <div className="relative" ref={containerRef}>
        <button
          type="button"
          onClick={onOpenAgentSettings}
          className="bl-pill-action bl-codex-pill inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap"
          data-codex-state="missing"
          data-agent-state="missing"
          data-installed-count="0"
          title="本机未检测到已安装的编程助手 CLI（支持 Codex / Antigravity / Gemini CLI / OpenCode / Claude Code），点击前往设置查看安装指引"
        >
          <span
            className="inline-block w-1.5 h-1.5 rounded-full"
            style={{ background: '#d97706' }}
          />
          <span>未检测到 Agent CLI</span>
        </button>
      </div>
    );
  }

  const isReady = Boolean(agentStatus && installedCount > 0);
  const pillLabel = isReady
    ? installedCount > 1
      ? `${primaryMeta.shortLabel} · ${installedCount} 可用`
      : primaryMeta.shortLabel
    : 'Agent…';

  const readyNamesSummary = installedAgents
    .map((item) => getAgentMeta(item.id).shortLabel)
    .join(' / ');

  const hoverTitle = isReady
    ? `${primaryMeta.label}${shortVersion ? ` ${shortVersion}` : ''} · ${primaryModel}${
        primaryEffort ? ` · 推理强度 ${primaryEffort}` : ''
      } · 已就绪 ${installedCount}/5（${readyNamesSummary}）· 点击查看详情或前往编程助手设置`
    : '正在检测本机编程助手 CLI 状态';

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => {
          if (isReady) setPopoverOpen((v) => !v);
          else onOpenAgentSettings();
        }}
        className="bl-pill-action bl-codex-pill inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap"
        data-codex-state={isReady ? 'ready' : 'loading'}
        data-agent-state={isReady ? 'ready' : 'loading'}
        data-default-agent={defaultAgent}
        data-installed-count={isReady ? String(installedCount) : undefined}
        aria-expanded={isReady ? popoverOpen : undefined}
        aria-haspopup={isReady ? 'dialog' : undefined}
        title={hoverTitle}
      >
        <span
          className="inline-block w-1.5 h-1.5 rounded-full"
          style={{ background: isReady ? '#30d158' : 'var(--faint)' }}
        />
        <span className="mono">{pillLabel}</span>
      </button>

      {isReady && popoverOpen && (
        <div
          className="bl-popover absolute right-0 top-full mt-1.5 w-72 max-w-[calc(100vw-24px)] p-3.5 text-xs space-y-2.5 z-50"
          role="dialog"
          aria-label="编程助手状态详情"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold min-w-0">
              <span
                className="inline-block w-2 h-2 rounded-full shrink-0"
                style={{ background: '#30d158' }}
              />
              <span className="truncate">{primaryMeta.label} 已就绪</span>
            </div>
            <span
              className="mono text-[10.5px] px-1.5 py-0.5 rounded-full shrink-0"
              style={{ background: 'var(--surface)', color: 'var(--muted)', border: '1px solid var(--hair)' }}
            >
              {installedCount} / {TASK_AGENT_IDS.length} 可用
            </span>
          </div>

          <div
            className="space-y-1.5 py-2"
            style={{ borderTop: '1px solid var(--hair)', borderBottom: '1px solid var(--hair)' }}
          >
            <div className="flex items-center justify-between gap-3">
              <span style={{ color: 'var(--muted)' }}>版本</span>
              <span className="mono font-medium">
                {shortVersion || primaryStatus.version || '已安装'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span style={{ color: 'var(--muted)' }}>模型</span>
              <span className="mono font-medium truncate" title={primaryModel}>
                {primaryModel}
              </span>
            </div>
            {primaryEffort && (
              <div className="flex items-center justify-between gap-3">
                <span style={{ color: 'var(--muted)' }}>推理强度</span>
                <span className="mono font-medium">{primaryEffort}</span>
              </div>
            )}
          </div>

          <div className="space-y-1">
            <div className="caps text-[10px]" style={{ color: 'var(--faint)' }}>
              已检测编程助手 CLI
            </div>
            <ul className="space-y-1 m-0 p-0 list-none">
              {TASK_AGENT_IDS.map((id) => {
                const st = statuses[id];
                const meta = getAgentMeta(id);
                const ver = formatShortAgentVersion(st.version);
                return (
                  <li
                    key={id}
                    className="flex items-center justify-between gap-2 text-[11px]"
                    style={{ opacity: st.installed ? 1 : 0.56 }}
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                      <span
                        className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ background: st.installed ? meta.colorToken : 'var(--faint)' }}
                      />
                      <span className="truncate font-medium">{meta.label}</span>
                      {id === defaultAgent && (
                        <span
                          className="mono text-[9.5px] px-1 rounded shrink-0"
                          style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                        >
                          默认
                        </span>
                      )}
                    </span>
                    <span
                      className="mono text-[10.5px] shrink-0"
                      style={{ color: st.installed ? 'var(--diff-add-ink)' : 'var(--faint)' }}
                    >
                      {st.installed ? ver || '已就绪' : '未安装'}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="flex items-center justify-end gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => setPopoverOpen(false)}
              className="sheet-btn"
              style={{ height: 26, padding: '0 10px', fontSize: 11 }}
            >
              关闭
            </button>
            <button
              type="button"
              onClick={() => {
                setPopoverOpen(false);
                onOpenAgentSettings();
              }}
              className="sheet-btn sheet-btn-primary"
              style={{ height: 26, padding: '0 10px', fontSize: 11 }}
            >
              Agent 设置 →
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export const CodexStatusPill = AgentStatusPill;
