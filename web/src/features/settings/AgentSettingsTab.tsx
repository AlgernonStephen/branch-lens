import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { api } from '../../api';
import { useTaskStore } from '../../stores';
import type {
  AgentConfig,
  AppConfigResponse,
  CodexReasoningEffort,
  CodexSessionMode,
  CodexSessionsResponse,
  RepoOverrideConfig,
} from '../../types';
import { copyText } from '../../ui/clipboard';
import { CodexSessionBindingFields } from '../tasks/CodexSessionBindingFields';

const CODEX_INSTALL_CMD = 'npm install -g @openai/codex';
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

export const AgentSettingsTab = forwardRef<AgentSettingsTabHandle, AgentSettingsTabProps>(
  ({ open, hidden, config }, ref) => {
    const agentStatus = useTaskStore((s) => s.agentStatus);
    const [codexModel, setCodexModel] = useState(DEFAULT_CODEX_MODEL);
    const [codexReasoningEffort, setCodexReasoningEffort] = useState<CodexReasoningEffort>(
      DEFAULT_CODEX_REASONING_EFFORT,
    );
    const [maxConcurrentTasks, setMaxConcurrentTasks] = useState(2);
    const [timeoutMinutes, setTimeoutMinutes] = useState(20);

    const [codexProjectId, setCodexProjectId] = useState('');
    const [codexSessionMode, setCodexSessionMode] = useState<CodexSessionMode>('new');
    const [codexSessionId, setCodexSessionId] = useState('');
    const [codexSessionTitle, setCodexSessionTitle] = useState('');
    const [sessionsData, setSessionsData] = useState<CodexSessionsResponse | null>(null);
    const [loadingSessions, setLoadingSessions] = useState(false);
    const [sessionsError, setSessionsError] = useState<string | null>(null);
    const [refreshNonce, setRefreshNonce] = useState(0);
    const [copiedInstallCmd, setCopiedInstallCmd] = useState(false);
    const copiedTimerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
      };
    }, []);

    const handleCopyInstallCmd = async () => {
      const ok = await copyText(CODEX_INSTALL_CMD);
      if (ok) {
        setCopiedInstallCmd(true);
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = null;
          setCopiedInstallCmd(false);
        }, 1800);
      }
    };

    useEffect(() => {
      if (!config || !open) return;
      setCodexModel(config.agent?.codexModel || DEFAULT_CODEX_MODEL);
      setCodexReasoningEffort(
        config.agent?.codexReasoningEffort || DEFAULT_CODEX_REASONING_EFFORT,
      );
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

    useImperativeHandle(
      ref,
      () => ({
        getPayload: () => ({
          codexModel: codexModel.trim() || DEFAULT_CODEX_MODEL,
          codexReasoningEffort,
          maxConcurrentTasks: Math.max(1, Math.min(8, Math.round(Number(maxConcurrentTasks) || 2))),
          timeoutMinutes: Math.max(1, Math.min(120, Math.round(Number(timeoutMinutes) || 20))),
        }),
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
        codexModel,
        codexReasoningEffort,
        maxConcurrentTasks,
        timeoutMinutes,
        codexProjectId,
        codexSessionMode,
        codexSessionId,
        codexSessionTitle,
      ],
    );

    const activeModelDisplay = agentStatus?.codex.model || codexModel || DEFAULT_CODEX_MODEL;
    const activeEffortDisplay = agentStatus?.codex.reasoningEffort || codexReasoningEffort;

    return (
      <div
        data-settings-tab="agent"
        className={hidden ? 'hidden' : 'space-y-4'}
        aria-hidden={hidden || undefined}
      >
        <div
          className="p-3 rounded-xl text-xs flex items-center justify-between gap-3"
          style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
        >
          <div className="space-y-0.5 min-w-0">
            <div className="caps">本机 CODEX CLI 状态</div>
            <div className="mono text-[12px]" style={{ color: 'var(--ink)' }}>
              {agentStatus
                ? agentStatus.codex.installed
                  ? `已安装 · ${agentStatus.codex.version || 'codex'}`
                  : '未检测到 codex 命令'
                : '正在检测…'}
            </div>
            <div className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
              当前模型：{activeModelDisplay} · 推理强度：{activeEffortDisplay}
            </div>
          </div>
          <span
            className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
            style={{
              background: agentStatus?.codex.installed ? '#30d158' : '#d97706',
            }}
          />
        </div>

        {agentStatus && !agentStatus.codex.installed && (
          <div
            className="p-3 rounded-lg text-[11.5px] space-y-1.5"
            style={{
              background: 'var(--redline-soft, var(--accent-soft))',
              color: 'var(--redline, var(--accent))',
            }}
          >
            <div>请先在本机安装 Codex CLI 后再派发自动修改任务：</div>
            <div
              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md"
              style={{ background: 'var(--bg)', border: '1px solid var(--hair-strong)', color: 'var(--ink)' }}
            >
              <code className="mono text-[11px] select-all truncate">{CODEX_INSTALL_CMD}</code>
              <button
                type="button"
                onClick={() => void handleCopyInstallCmd()}
                data-testid="agent-settings-copy-install"
                className="bl-card-action shrink-0 inline-flex items-center gap-1 text-[11px] font-medium"
                style={{ color: 'var(--accent)' }}
                title="复制 Codex CLI 安装命令"
              >
                {copiedInstallCmd ? <Check size={11} /> : <Copy size={11} />}
                <span>{copiedInstallCmd ? '已复制' : '复制'}</span>
              </button>
            </div>
          </div>
        )}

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
                  background: codexModel === preset ? 'var(--accent-soft)' : 'transparent',
                }}
              >
                {preset}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[11px]" style={{ color: 'var(--muted)' }}>
            通过 <code className="mono">-m</code> 传给 Codex CLI。若任务报错提示当前账号不支持该模型，请在此切换可用模型。
          </p>
        </div>

        <div>
          <label className="caps block mb-1.5" htmlFor="bl-agent-reasoning-effort">
            CODEX 推理强度（reasoning_effort）
          </label>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Codex 推理强度">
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
      </div>
    );
  },
);

AgentSettingsTab.displayName = 'AgentSettingsTab';
