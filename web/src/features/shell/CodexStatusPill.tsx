import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { AgentStatusResponse, CodexReasoningEffort } from '../../types';
import { copyText } from '../../ui/clipboard';
import {
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_REASONING_EFFORT,
} from '../settings/codexPresets';

const CODEX_INSTALL_CMD = 'npm install -g @openai/codex';

export interface CodexStatusPillProps {
  agentStatus: AgentStatusResponse | null;
  configuredModel: string;
  configuredEffort?: CodexReasoningEffort;
  modelErrorMessage: string | null;
  onOpenAgentSettings: () => void;
}

export const CodexStatusPill: React.FC<CodexStatusPillProps> = ({
  agentStatus,
  configuredModel,
  configuredEffort,
  modelErrorMessage,
  onOpenAgentSettings,
}) => {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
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
      setCopiedCmd(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedCmd(false);
      }, 1800);
    }
  };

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

  const codexInstalled = agentStatus?.codex.installed ?? false;
  const codexVersion = agentStatus?.codex.version;
  const shortCodexVersion = codexVersion
    ? codexVersion.replace(/^codex(?:-cli)?\s+/i, '').trim()
    : '';
  const codexModel = agentStatus?.codex.model || configuredModel || DEFAULT_CODEX_MODEL;
  const codexEffort =
    agentStatus?.codex.reasoningEffort || configuredEffort || DEFAULT_CODEX_REASONING_EFFORT;

  if (agentStatus && !codexInstalled) {
    return (
      <div className="relative" ref={containerRef}>
        <button
          type="button"
          onClick={() => setPopoverOpen((v) => !v)}
          className="bl-pill-action bl-codex-pill inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap"
          data-codex-state="missing"
          aria-expanded={popoverOpen}
          aria-haspopup="dialog"
          title="本机未检测到 Codex CLI，点击查看安装指引"
        >
          <span className="inline-block w-1.5 h-1.5 rounded-full" style={{ background: '#d97706' }} />
          <span>Codex 未安装</span>
        </button>

        {popoverOpen && (
          <div
            className="bl-popover absolute right-0 top-full mt-1.5 w-72 max-w-[calc(100vw-24px)] p-3.5 text-xs space-y-2 z-50"
            role="dialog"
            aria-label="Codex 安装指引"
          >
            <div className="font-semibold">未检测到本机 Codex CLI</div>
            <p className="leading-relaxed" style={{ color: 'var(--muted)' }}>
              安装并登录 Codex CLI 后，即可在批注模式中一键派发自动修复任务：
            </p>
            <div
              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg"
              style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
            >
              <code className="mono text-[11px] select-all truncate">{CODEX_INSTALL_CMD}</code>
              <button
                type="button"
                onClick={() => void handleCopyInstallCmd()}
                data-testid="codex-pill-copy-install"
                className="bl-card-action shrink-0 inline-flex items-center gap-1 text-[11px] font-medium"
                style={{ color: 'var(--accent)' }}
                title="复制安装命令"
              >
                {copiedCmd ? <Check size={11} /> : <Copy size={11} />}
                <span>{copiedCmd ? '已复制' : '复制'}</span>
              </button>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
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
                Agent 设置
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (modelErrorMessage) {
    return (
      <div className="relative" ref={containerRef}>
        <button
          type="button"
          onClick={onOpenAgentSettings}
          className="bl-pill-action bl-codex-pill inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap"
          data-codex-state="model-error"
          style={{ color: 'var(--redline, var(--accent))' }}
          title={`最近任务因模型不可用失败：${modelErrorMessage}。点击前往设置更换模型`}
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

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => {
          if (codexInstalled) setPopoverOpen((v) => !v);
          else onOpenAgentSettings();
        }}
        className="bl-pill-action bl-codex-pill inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap"
        data-codex-state={codexInstalled ? 'ready' : 'loading'}
        aria-expanded={codexInstalled ? popoverOpen : undefined}
        aria-haspopup={codexInstalled ? 'dialog' : undefined}
        title={
          codexInstalled
            ? `Codex ${shortCodexVersion || 'CLI'} · ${codexModel} · 推理强度 ${codexEffort}（点击查看详情或切换模型）`
            : '正在检测 Codex CLI 状态'
        }
      >
        <span
          className="inline-block w-1.5 h-1.5 rounded-full"
          style={{ background: codexInstalled ? '#30d158' : 'var(--faint)' }}
        />
        <span className="mono">{codexInstalled ? 'Codex' : 'Codex…'}</span>
      </button>

      {codexInstalled && popoverOpen && (
        <div
          className="bl-popover absolute right-0 top-full mt-1.5 w-64 max-w-[calc(100vw-24px)] p-3.5 text-xs space-y-2.5 z-50"
          role="dialog"
          aria-label="Codex 状态详情"
        >
          <div className="flex items-center gap-2 font-semibold">
            <span className="inline-block w-2 h-2 rounded-full" style={{ background: '#30d158' }} />
            <span>Codex CLI 已就绪</span>
          </div>

          <div
            className="space-y-1.5 py-2"
            style={{ borderTop: '1px solid var(--hair)', borderBottom: '1px solid var(--hair)' }}
          >
            <div className="flex items-center justify-between gap-3">
              <span style={{ color: 'var(--muted)' }}>版本</span>
              <span className="mono font-medium">{shortCodexVersion || codexVersion || '已安装'}</span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span style={{ color: 'var(--muted)' }}>模型</span>
              <span className="mono font-medium truncate" title={codexModel}>
                {codexModel}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span style={{ color: 'var(--muted)' }}>推理强度</span>
              <span className="mono font-medium">{codexEffort}</span>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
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
