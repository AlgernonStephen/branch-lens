import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api } from '../../api';
import { useTaskStore } from '../../stores';
import {
  TASK_AGENT_IDS,
  type AgentConfig,
  type AgentPerConfig,
  type AppConfigResponse,
  type CodexReasoningEffort,
  type CodexSessionMode,
  type CodexSessionsResponse,
  type RepoOverrideConfig,
  type TaskAgentId,
} from '../../types';
import { LiquidSelect, type LiquidSelectOption } from '../../ui/LiquidSelect';
import { copyText } from '../../ui/clipboard';
import {
  AGENT_CAPABILITY_LABELS,
  CLAUDE_CODE_COMPLIANCE_NOTICE,
  countInstalledAgents,
  formatShortAgentVersion,
  getAgentMeta,
  getEffectiveDefaultAgent,
  isSafeAgentDocsUrl,
  resolveAgentStatuses,
} from '../../ui/taskAgentsMeta';
import { CodexSessionBindingFields } from '../tasks/CodexSessionBindingFields';
import {
  CODEX_MODEL_PRESETS,
  CODEX_REASONING_EFFORT_OPTIONS,
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_REASONING_EFFORT,
} from './codexPresets';

export {
  CODEX_MODEL_PRESETS,
  CODEX_REASONING_EFFORT_OPTIONS,
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_REASONING_EFFORT,
};

export interface AgentSettingsTabHandle {
  getPayload: () => Partial<AgentConfig>;
  getRepoCodexPayload: () => Pick<
    RepoOverrideConfig,
    'codexProjectId' | 'codexSessionMode' | 'codexSessionId' | 'codexSessionTitle'
  >;
}

interface AgentSettingsTabProps {
  open: boolean;
  hidden: boolean;
  config: AppConfigResponse | null;
}

type NonCodexAgentId = Exclude<TaskAgentId, 'codex'>;

interface PerAgentDraft {
  model: string;
  reasoningEffort: '' | CodexReasoningEffort;
  allowWorkspaceWrite: boolean;
}

function createInitialPerAgentDrafts(
  config: AppConfigResponse | null,
): Record<NonCodexAgentId, PerAgentDraft> {
  const agents = config?.agent?.agents;
  const make = (id: NonCodexAgentId): PerAgentDraft => ({
    model: agents?.[id]?.model ?? '',
    reasoningEffort: agents?.[id]?.reasoningEffort ?? '',
    allowWorkspaceWrite: Boolean(agents?.[id]?.allowWorkspaceWrite),
  });
  return {
    antigravity: make('antigravity'),
    'gemini-cli': make('gemini-cli'),
    opencode: make('opencode'),
    'claude-code': make('claude-code'),
  };
}

export const AgentSettingsTab = forwardRef<AgentSettingsTabHandle, AgentSettingsTabProps>(
  ({ open, hidden, config }, ref) => {
    const agentStatus = useTaskStore((s) => s.agentStatus);
    const loadAgentStatus = useTaskStore((s) => s.loadAgentStatus);

    const [defaultAgent, setDefaultAgent] = useState<TaskAgentId>('codex');
    const [codexModel, setCodexModel] = useState(DEFAULT_CODEX_MODEL);
    const [codexReasoningEffort, setCodexReasoningEffort] = useState<CodexReasoningEffort>(
      DEFAULT_CODEX_REASONING_EFFORT,
    );
    const [perAgentDrafts, setPerAgentDrafts] = useState<Record<NonCodexAgentId, PerAgentDraft>>(
      () => createInitialPerAgentDrafts(config),
    );
    const [maxConcurrentTasks, setMaxConcurrentTasks] = useState(2);
    const [timeoutMinutes, setTimeoutMinutes] = useState(20);
    const [refreshingStatus, setRefreshingStatus] = useState(false);

    const [codexProjectId, setCodexProjectId] = useState('');
    const [codexSessionMode, setCodexSessionMode] = useState<CodexSessionMode>('new');
    const [codexSessionId, setCodexSessionId] = useState('');
    const [codexSessionTitle, setCodexSessionTitle] = useState('');
    const [sessionsData, setSessionsData] = useState<CodexSessionsResponse | null>(null);
    const [loadingSessions, setLoadingSessions] = useState(false);
    const [sessionsError, setSessionsError] = useState<string | null>(null);
    const [refreshNonce, setRefreshNonce] = useState(0);
    const [copiedAgentId, setCopiedAgentId] = useState<TaskAgentId | null>(null);
    const copiedTimerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
      };
    }, []);

    const statuses = useMemo(
      () => resolveAgentStatuses(agentStatus, config),
      [agentStatus, config],
    );
    const installedCount = useMemo(() => countInstalledAgents(statuses), [statuses]);

    const handleCopyInstallCmd = async (agentId: TaskAgentId, cmd: string) => {
      const ok = await copyText(cmd);
      if (ok) {
        setCopiedAgentId(agentId);
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = null;
          setCopiedAgentId(null);
        }, 1800);
      }
    };

    const handleRefreshAgentStatus = async () => {
      if (refreshingStatus) return;
      setRefreshingStatus(true);
      try {
        await loadAgentStatus();
      } finally {
        setRefreshingStatus(false);
      }
    };

    useEffect(() => {
      if (!config || !open) return;
      setDefaultAgent(getEffectiveDefaultAgent(useTaskStore.getState().agentStatus, config));
      setCodexModel(
        config.agent?.agents?.codex?.model || config.agent?.codexModel || DEFAULT_CODEX_MODEL,
      );
      setCodexReasoningEffort(
        config.agent?.agents?.codex?.reasoningEffort ||
          config.agent?.codexReasoningEffort ||
          DEFAULT_CODEX_REASONING_EFFORT,
      );
      setPerAgentDrafts(createInitialPerAgentDrafts(config));
      setMaxConcurrentTasks(config.agent?.maxConcurrentTasks ?? 2);
      setTimeoutMinutes(config.agent?.timeoutMinutes ?? 20);

      const rc = config.repoConfig || {};
      const nextMode: CodexSessionMode =
        rc.codexSessionMode === 'fork' || rc.codexSessionMode === 'resume'
          ? rc.codexSessionMode
          : 'new';
      setCodexProjectId(rc.codexProjectId || '');
      setCodexSessionMode(nextMode);
      setCodexSessionId(rc.codexSessionId || '');
      setCodexSessionTitle(rc.codexSessionTitle || '');
    }, [config, open]);

    useEffect(() => {
      if (!open || hidden || !config?.activeRepoPath) return;
      let cancelled = false;
      setLoadingSessions(true);
      setSessionsError(null);
      api
        .getCodexSessions({
          projectId: codexProjectId.trim() || undefined,
        })
        .then((res) => {
          if (cancelled) return;
          setSessionsData(res);
        })
        .catch((err) => {
          if (cancelled) return;
          setSessionsError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setLoadingSessions(false);
        });
      return () => {
        cancelled = true;
      };
    }, [open, hidden, config?.activeRepoPath, codexProjectId, refreshNonce]);

    const updatePerAgent = (id: NonCodexAgentId, patch: Partial<PerAgentDraft>) => {
      setPerAgentDrafts((prev) => ({
        ...prev,
        [id]: { ...prev[id], ...patch },
      }));
    };

    useImperativeHandle(
      ref,
      () => ({
        getPayload: () => {
          const cleanCodexModel = codexModel.trim() || DEFAULT_CODEX_MODEL;
          const agentsPayload: Partial<Record<TaskAgentId, AgentPerConfig>> = {
            codex: {
              model: cleanCodexModel,
              reasoningEffort: codexReasoningEffort,
              allowWorkspaceWrite: true,
            },
          };
          for (const id of TASK_AGENT_IDS) {
            if (id === 'codex') continue;
            const draft = perAgentDrafts[id];
            const canEffort = statuses[id].capabilities.reasoningEffort;
            agentsPayload[id] = {
              model: draft.model.trim(),
              ...(canEffort && draft.reasoningEffort
                ? { reasoningEffort: draft.reasoningEffort }
                : {}),
              allowWorkspaceWrite: Boolean(draft.allowWorkspaceWrite),
            };
          }
          return {
            defaultAgent,
            codexModel: cleanCodexModel,
            codexReasoningEffort,
            agents: agentsPayload,
            maxConcurrentTasks: Math.max(
              1,
              Math.min(8, Math.round(Number(maxConcurrentTasks) || 2)),
            ),
            timeoutMinutes: Math.max(1, Math.min(120, Math.round(Number(timeoutMinutes) || 20))),
          };
        },
        getRepoCodexPayload: () => {
          const project = codexProjectId.trim();
          const trimmedId = codexSessionId.trim();
          if (codexSessionMode === 'new') {
            return {
              codexProjectId: project,
              codexSessionMode: 'new',
              codexSessionId: '',
              codexSessionTitle: '',
            };
          }
          return {
            codexProjectId: project,
            codexSessionMode,
            codexSessionId: trimmedId,
            codexSessionTitle: codexSessionTitle.trim(),
          };
        },
      }),
      [
        defaultAgent,
        codexModel,
        codexReasoningEffort,
        perAgentDrafts,
        statuses,
        maxConcurrentTasks,
        timeoutMinutes,
        codexProjectId,
        codexSessionMode,
        codexSessionId,
        codexSessionTitle,
      ],
    );

    const defaultAgentOptions = useMemo<ReadonlyArray<LiquidSelectOption<TaskAgentId>>>(
      () =>
        TASK_AGENT_IDS.map((id) => {
          const st = statuses[id];
          const meta = getAgentMeta(id);
          const ver = formatShortAgentVersion(st.version);
          return {
            value: id,
            label: meta.label,
            hint: agentStatus ? (st.installed ? ver || '已安装' : '未安装') : undefined,
          };
        }),
      [agentStatus, statuses],
    );

    const secondaryEffortOptions = useMemo<
      ReadonlyArray<LiquidSelectOption<'' | CodexReasoningEffort>>
    >(
      () => [
        { value: '', label: '沿用 CLI 默认' },
        ...CODEX_REASONING_EFFORT_OPTIONS.map((opt) => ({ value: opt.id, label: opt.label })),
      ],
      [],
    );

    return (
      <div
        data-settings-tab="agent"
        className={hidden ? 'hidden' : 'space-y-4'}
        aria-hidden={hidden || undefined}
      >
        {/* 1. 总览与默认任务 Agent 选择 */}
        <div
          className="p-3.5 rounded-xl text-xs space-y-3"
          style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
          data-testid="agent-settings-overview"
        >
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="space-y-0.5 min-w-0">
              <div className="caps">本机官方编程助手 CLI 探测汇总</div>
              <div className="mono text-[12.5px] font-semibold" style={{ color: 'var(--ink)' }}>
                {agentStatus
                  ? `已检测到 ${installedCount} / ${TASK_AGENT_IDS.length} 个官方编程助手 CLI`
                  : '正在检测本机编程助手 CLI…'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleRefreshAgentStatus()}
              disabled={refreshingStatus}
              data-testid="agent-settings-refresh"
              className="bl-doctor-mini-btn shrink-0 disabled:opacity-50"
              title="重新探测本机 5 个官方 CLI 安装状态"
            >
              <RefreshCw size={12} className={refreshingStatus ? 'animate-spin' : undefined} />
              <span>{refreshingStatus ? '检测中…' : '刷新检测'}</span>
            </button>
          </div>

          <div className="space-y-1">
            <label className="caps block">默认任务 Agent</label>
            <LiquidSelect
              value={defaultAgent}
              options={defaultAgentOptions}
              onChange={setDefaultAgent}
              ariaLabel="默认任务 Agent"
              testId="agent-default-select"
              size="md"
              fullWidth
              maxMenuWidth={460}
              className="text-xs"
            />
            <p className="text-[11px] m-0" style={{ color: 'var(--muted)' }}>
              批注派单与快捷任务默认预选此编程助手；在派单弹窗内仍可随时切换其他已安装 CLI 或发起跨 Agent 多方案赛马。
            </p>
          </div>
        </div>

        {/* 2. 5 个官方 Agent 独立检测与配置列表 */}
        <div className="bl-agent-cfg-list" data-testid="agent-settings-list">
          {TASK_AGENT_IDS.map((id) => {
            const st = statuses[id];
            const meta = getAgentMeta(id);
            const isDefault = defaultAgent === id;
            const installCmd = st.installCommand || meta.installCommand;
            const safeDocsUrl = isSafeAgentDocsUrl(st.docsUrl) ? st.docsUrl : null;
            const isCopied = copiedAgentId === id;
            const supportedCaps = AGENT_CAPABILITY_LABELS.filter((c) => st.capabilities[c.key]);

            return (
              <section
                key={id}
                data-agent-config-card={id}
                data-default={isDefault ? 'true' : undefined}
                data-installed={agentStatus ? (st.installed ? 'true' : 'false') : undefined}
                aria-label={`${meta.label} 配置`}
                className="bl-agent-cfg-card text-xs"
              >
                {/* 头部：名称、状态点、版本号 */}
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0 flex-wrap">
                    <span
                      className="bl-agent-dot"
                      style={{ background: meta.colorToken }}
                      aria-hidden="true"
                    />
                    <span className="font-semibold text-[12.5px]" style={{ color: 'var(--ink)' }}>
                      {st.label}
                    </span>
                    <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
                      {meta.binaryName}
                    </span>
                    {isDefault && (
                      <span
                        className="mono text-[10px] px-1.5 py-0.5 rounded-full font-medium"
                        style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                      >
                        默认
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className="inline-block w-2 h-2 rounded-full"
                      style={{
                        background: agentStatus
                          ? st.installed
                            ? '#30d158'
                            : 'var(--faint)'
                          : 'var(--faint)',
                      }}
                      aria-hidden="true"
                    />
                    <span
                      className="mono text-[11px]"
                      style={{
                        color:
                          agentStatus && st.installed ? 'var(--diff-add-ink)' : 'var(--muted)',
                      }}
                    >
                      {agentStatus
                        ? st.installed
                          ? st.version || '已安装'
                          : '未检测到命令'
                        : '检测中…'}
                    </span>
                  </div>
                </div>

                {/* 能力声明 pills */}
                <div className="flex flex-wrap gap-1" aria-label={`${meta.label} 支持能力`}>
                  {supportedCaps.map((cap) => (
                    <span key={cap.key} className="bl-agent-cap-pill mono">
                      {cap.label}
                    </span>
                  ))}
                </div>

                {/* 未安装时：官方安装命令一键复制 + 官方文档链接 */}
                {agentStatus && !st.installed && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <div
                      className="flex-1 min-w-[200px] flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md"
                      style={{
                        background: 'var(--bg)',
                        border: '1px solid var(--hair-strong)',
                        color: 'var(--ink)',
                      }}
                    >
                      <code className="mono text-[11px] select-all truncate">{installCmd}</code>
                      <button
                        type="button"
                        onClick={() => void handleCopyInstallCmd(id, installCmd)}
                        data-testid={
                          id === 'codex'
                            ? 'agent-settings-copy-install'
                            : `agent-settings-copy-install-${id}`
                        }
                        className="bl-card-action shrink-0 inline-flex items-center gap-1 text-[11px] font-medium"
                        style={{ color: 'var(--accent)' }}
                        title={`复制 ${meta.label} 安装命令`}
                      >
                        {isCopied ? <Check size={11} /> : <Copy size={11} />}
                        <span>{isCopied ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                    {safeDocsUrl && (
                      <a
                        href={safeDocsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="bl-doctor-mini-btn no-underline shrink-0"
                      >
                        <span>官方文档</span>
                        <ExternalLink size={11} />
                      </a>
                    )}
                  </div>
                )}

                {/* 模型与推理强度配置 */}
                {id === 'codex' ? (
                  <div className="space-y-3">
                    <div>
                      <label className="caps block mb-1" htmlFor="bl-agent-codex-model">
                        CODEX 模型名称（-m）
                      </label>
                      <input
                        id="bl-agent-codex-model"
                        type="text"
                        value={codexModel}
                        onChange={(e) => setCodexModel(e.target.value)}
                        placeholder={DEFAULT_CODEX_MODEL}
                        className="sheet-input w-full h-8 text-xs mono"
                      />
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        {CODEX_MODEL_PRESETS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setCodexModel(preset)}
                            className="text-[11px] px-2 py-0.5 rounded-full transition-colors mono"
                            style={{
                              border: `1px solid ${codexModel === preset ? 'var(--accent)' : 'var(--hair-strong)'}`,
                              color: codexModel === preset ? 'var(--accent)' : 'var(--muted)',
                              background:
                                codexModel === preset ? 'var(--accent-soft)' : 'transparent',
                            }}
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                      <p className="mt-1.5 text-[11px] m-0" style={{ color: 'var(--muted)' }}>
                        通过 <code className="mono">-m</code> 传给 Codex CLI。若任务报错提示当前账号不支持该模型，请在此切换可用模型。
                      </p>
                    </div>

                    <div>
                      <label className="caps block mb-1.5" htmlFor="bl-agent-reasoning-effort">
                        CODEX 推理强度（reasoning_effort）
                      </label>
                      <div
                        className="flex flex-wrap gap-1.5"
                        role="radiogroup"
                        aria-label="Codex 推理强度"
                      >
                        {CODEX_REASONING_EFFORT_OPTIONS.map((opt) => {
                          const active = codexReasoningEffort === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              data-reasoning-effort={opt.id}
                              onClick={() => setCodexReasoningEffort(opt.id)}
                              className="text-[11.5px] px-2.5 py-1 rounded-full transition-colors mono"
                              style={{
                                border: `1px solid ${active ? 'var(--accent)' : 'var(--hair-strong)'}`,
                                color: active ? 'var(--accent)' : 'var(--muted)',
                                background: active ? 'var(--accent-soft)' : 'transparent',
                                fontWeight: active ? 600 : 450,
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <div
                      className={`grid gap-2.5 ${
                        st.capabilities.reasoningEffort ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'
                      }`}
                    >
                      <div>
                        <label
                          className="block text-[11px] mb-1"
                          style={{ color: 'var(--muted)' }}
                          htmlFor={`bl-agent-model-${id}`}
                        >
                          默认模型（留空使用 CLI 默认）
                        </label>
                        <input
                          id={`bl-agent-model-${id}`}
                          type="text"
                          aria-label={`${meta.label} 模型`}
                          value={perAgentDrafts[id].model}
                          onChange={(e) => updatePerAgent(id, { model: e.target.value })}
                          placeholder={`如 ${meta.modelPlaceholder}`}
                          className="sheet-input w-full h-7.5 text-xs mono"
                        />
                      </div>

                      {st.capabilities.reasoningEffort && (
                        <div>
                          <label
                            className="block text-[11px] mb-1"
                            style={{ color: 'var(--muted)' }}
                          >
                            推理强度（可选）
                          </label>
                          <LiquidSelect
                            value={perAgentDrafts[id].reasoningEffort}
                            options={secondaryEffortOptions}
                            onChange={(val) => updatePerAgent(id, { reasoningEffort: val })}
                            ariaLabel={`${meta.label} 推理强度`}
                            testId={`agent-effort-select-${id}`}
                            size="sm"
                            fullWidth
                            className="text-[11.5px] mono"
                          />
                        </div>
                      )}
                    </div>

                    {/* 显式工作区写入授权开关 */}
                    <div className="bl-agent-write-row">
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-medium text-[11.5px]" style={{ color: 'var(--ink)' }}>
                          工作区写入授权（allowWorkspaceWrite）
                        </div>
                        <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--muted)' }}>
                          允许在 BranchLens 隔离的 <code className="mono">bl/task-*</code> git worktree 内自动批准文件编辑（绝不跳过全局安全校验，不影响主工作区）。
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={perAgentDrafts[id].allowWorkspaceWrite}
                        aria-label={`${meta.label} 工作区写入授权`}
                        data-testid={`agent-write-switch-${id}`}
                        data-checked={perAgentDrafts[id].allowWorkspaceWrite ? 'true' : 'false'}
                        onClick={() =>
                          updatePerAgent(id, {
                            allowWorkspaceWrite: !perAgentDrafts[id].allowWorkspaceWrite,
                          })
                        }
                        className="bl-ss-switch"
                      >
                        <span className="bl-ss-switch-thumb" aria-hidden="true" />
                      </button>
                    </div>
                  </>
                )}

                {/* Claude Code 专属合规与计费提示卡（REQ-053） */}
                {id === 'claude-code' && (
                  <div
                    role="note"
                    data-testid="agent-settings-claude-compliance"
                    className="bl-compliance-notice"
                  >
                    <ShieldAlert
                      size={14}
                      className="shrink-0 mt-0.5"
                      style={{ color: '#d97706' }}
                    />
                    <div className="space-y-0.5 min-w-0">
                      <div className="bl-compliance-notice-title">Anthropic 合规与成本建议</div>
                      <p className="m-0 text-[11px]" style={{ color: 'var(--muted)' }}>
                        {st.capabilities.complianceNotice || CLAUDE_CODE_COMPLIANCE_NOTICE}
                      </p>
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>

        {/* 3. 全局执行上限 */}
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="caps block mb-1" htmlFor="bl-agent-max-concurrent">
              最大并行任务数（1–8）
            </label>
            <input
              id="bl-agent-max-concurrent"
              type="number"
              min={1}
              max={8}
              value={maxConcurrentTasks}
              onChange={(e) => setMaxConcurrentTasks(Number(e.target.value))}
              className="sheet-input w-full h-8 text-xs mono"
            />
          </div>
          <div>
            <label className="caps block mb-1" htmlFor="bl-agent-timeout-min">
              单任务超时时间（分钟）
            </label>
            <input
              id="bl-agent-timeout-min"
              type="number"
              min={1}
              max={120}
              value={timeoutMinutes}
              onChange={(e) => setTimeoutMinutes(Number(e.target.value))}
              className="sheet-input w-full h-8 text-xs mono"
            />
          </div>
        </div>

        {/* 4. 当前仓库 Codex 历史对话关联 */}
        {config?.activeRepoPath ? (
          <CodexSessionBindingFields
            data={sessionsData}
            loading={loadingSessions}
            error={sessionsError}
            projectId={codexProjectId}
            sessionMode={codexSessionMode}
            sessionId={codexSessionId}
            sessionTitle={codexSessionTitle}
            onProjectIdChange={setCodexProjectId}
            onSessionModeChange={setCodexSessionMode}
            onSelectSession={(id, title) => {
              setCodexSessionId(id);
              setCodexSessionTitle(title);
            }}
            onRefresh={() => setRefreshNonce((n) => n + 1)}
          />
        ) : (
          <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
            选择仓库后，可在此配置当前仓库默认关联的 Codex 项目与历史对话。
          </div>
        )}

        {/* 5. 合规与安全边界说明卡片 */}
        <div
          data-testid="agent-compliance-boundary-card"
          className="bl-agent-boundary-card text-xs"
        >
          <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--diff-add-ink)' }}>
            <ShieldCheck size={14} className="shrink-0" />
            <span>合规与安全边界说明</span>
          </div>
          <ul
            className="m-0 pl-4 list-disc space-y-1 text-[11px] leading-relaxed"
            style={{ color: 'var(--muted)' }}
          >
            <li>
              100% 仅通过 <code className="mono">shell: false</code> 直接调用用户本机未修改的官方 CLI，绝不拼接 Shell 命令。
            </li>
            <li>
              绝不读取任何 OAuth Token、Cookie 或系统 Keychain 凭证，绝不充当模型中转代理。
            </li>
            <li>
              所有代码修改严格隔离在独立 <code className="mono">bl/task-*</code> git worktree 内，经人工审阅后才可 squash 合入源分支。
            </li>
            <li>任务事件日志落盘自动执行密钥与敏感字段脱敏。</li>
          </ul>
        </div>
      </div>
    );
  },
);

AgentSettingsTab.displayName = 'AgentSettingsTab';
