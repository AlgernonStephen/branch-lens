import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Check, Copy } from 'lucide-react';
import { useUiStore } from '../../stores';
import { copyText } from '../../ui/clipboard';
import { AGENT_INTEGRATION_GUIDE_MARKDOWN } from './presets';

export const AgentGuideCard: React.FC = () => {
  const pushToast = useUiStore((s) => s.pushToast);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const handleCopyGuide = async () => {
    const ok = await copyText(AGENT_INTEGRATION_GUIDE_MARKDOWN);
    if (ok) {
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
      }, 2000);
      pushToast({
        tone: 'success',
        title: '已复制 Agent 联动规范',
        detail: '可直接粘贴到业务仓库的 AGENTS.md、CLAUDE.md 或 Cursor Rules 中。',
        durationMs: 4500,
      });
    } else {
      pushToast({
        tone: 'warning',
        title: '复制失败',
        detail: '请展开下方模板手动全选复制。',
        durationMs: 4000,
      });
    }
  };

  return (
    <div
      data-agent-guide-card="true"
      className="p-3 rounded-lg space-y-2.5 text-xs"
      style={{
        background: 'var(--surface)',
        border: '1px solid var(--hair-strong)',
      }}
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="space-y-0.5 min-w-0 flex-1">
          <div className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--ink)' }}>
            <BookOpen size={13} style={{ color: 'var(--accent)' }} />
            <span>外部开发 Agent 联动规范（AGENTS.md / CLAUDE.md）</span>
          </div>
          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--muted)' }}>
            贴入仓库协作规范后，Claude Code / Codex / Cursor 完成开发即可通过 MCP、CLI 或仓库文件自动向 BranchLens 上报通俗说明，零额外 API 费用。
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleCopyGuide()}
          className="sheet-btn shrink-0"
          style={{ height: 30, padding: '0 10px', fontSize: 11.5 }}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? '已复制规范' : '一键复制 Agent 联动规范'}</span>
        </button>
      </div>

      <details className="text-[11px]">
        <summary
          className="cursor-pointer select-none font-medium"
          style={{ color: 'var(--muted)' }}
        >
          预览 Markdown 联动指令模板
        </summary>
        <pre
          className="mt-2 p-2.5 rounded-lg mono text-[10.5px] leading-relaxed whitespace-pre-wrap break-words max-h-[220px] overflow-y-auto"
          style={{
            background: 'var(--bg)',
            border: '1px solid var(--hair)',
            color: 'var(--ink)',
          }}
        >
          {AGENT_INTEGRATION_GUIDE_MARKDOWN}
        </pre>
      </details>
    </div>
  );
};
