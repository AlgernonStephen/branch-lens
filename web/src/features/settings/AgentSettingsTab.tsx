import React, { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { useTaskStore } from '../../stores';
import type { AgentConfig, AppConfigResponse } from '../../types';

export interface AgentSettingsTabHandle {
  getPayload: () => Partial<AgentConfig>;
}

interface AgentSettingsTabProps {
  open: boolean;
  hidden: boolean;
  config: AppConfigResponse | null;
}

const CODEX_MODEL_PRESETS = ['gpt-6.1-terra', 'gpt-5-codex', 'o3'];

export const AgentSettingsTab = forwardRef<AgentSettingsTabHandle, AgentSettingsTabProps>(
  ({ open, hidden, config }, ref) => {
    const agentStatus = useTaskStore((s) => s.agentStatus);
    const [codexModel, setCodexModel] = useState('gpt-6.1-terra');
    const [maxConcurrentTasks, setMaxConcurrentTasks] = useState(2);
    const [timeoutMinutes, setTimeoutMinutes] = useState(20);

    useEffect(() => {
      if (!config || !open) return;
      setCodexModel(config.agent?.codexModel || 'gpt-6.1-terra');
      setMaxConcurrentTasks(config.agent?.maxConcurrentTasks ?? 2);
      setTimeoutMinutes(config.agent?.timeoutMinutes ?? 20);
    }, [config, open]);

    useImperativeHandle(
      ref,
      () => ({
        getPayload: () => ({
          codexModel: codexModel.trim() || 'gpt-6.1-terra',
          maxConcurrentTasks: Math.max(1, Math.min(8, Math.round(Number(maxConcurrentTasks) || 2))),
          timeoutMinutes: Math.max(1, Math.min(120, Math.round(Number(timeoutMinutes) || 20))),
        }),
      }),
      [codexModel, maxConcurrentTasks, timeoutMinutes],
    );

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
          <div className="space-y-0.5">
            <div className="caps">本机 CODEX CLI 状态</div>
            <div className="mono text-[12px]" style={{ color: 'var(--ink)' }}>
              {agentStatus
                ? agentStatus.codex.installed
                  ? `已安装 · ${agentStatus.codex.version || 'codex'}`
                  : '未检测到 codex 命令'
                : '正在检测…'}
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
            className="p-3 rounded-lg text-[11.5px] space-y-1"
            style={{
              background: 'var(--redline-soft, var(--accent-soft))',
              color: 'var(--redline, var(--accent))',
            }}
          >
            <div>请先在本机安装 Codex CLI 后再派发自动修改任务：</div>
            <code className="mono block">npm install -g @openai/codex</code>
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
            placeholder="gpt-6.1-terra"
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
      </div>
    );
  },
);

AgentSettingsTab.displayName = 'AgentSettingsTab';
