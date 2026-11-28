import React, { useState } from 'react';
import type { AgentChronicleInput } from '../../types';

/**
 * Matches `server/store/chronicleStore.ts` `parseMarkdown`:
 * - `## 阶段标题` starts a phase section (body lines become phase summary)
 * - `- 分支或标题：内容` creates an entry attached to the matching branch/commit node
 */
export const CHRONICLE_MARKDOWN_PLACEHOLDER = `## 阶段一：核心架构搭建
建立仓库主干与基础认证闭环

- feat/auth：实现本地 Mock 免登与会话同步，解决多分支预览频繁跳登录问题
- main：初始化基础工程骨架并建立基线标签`;

interface ChronicleSubmitFormProps {
  submitting: boolean;
  canClearPrivate: boolean;
  isRepoFileSource?: boolean;
  onSubmit: (payload: AgentChronicleInput) => Promise<boolean>;
  onClear: () => Promise<void>;
  onClose: () => void;
}

export const ChronicleSubmitForm: React.FC<ChronicleSubmitFormProps> = ({
  submitting,
  canClearPrivate,
  isRepoFileSource = false,
  onSubmit,
  onClear,
  onClose,
}) => {
  const [agentName, setAgentName] = useState('开发 Agent / 手动补充');
  const [overview, setOverview] = useState('');
  const [markdown, setMarkdown] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedOverview = overview.trim();
    const trimmedMd = markdown.trim();
    if (!trimmedOverview && !trimmedMd) {
      setFormError('请至少填写「项目总览」或「历程 Markdown 文档」中的一项。');
      return;
    }
    setFormError(null);
    const ok = await onSubmit({
      agentName: agentName.trim() || undefined,
      overview: trimmedOverview || undefined,
      markdown: trimmedMd || undefined,
    });
    if (ok) {
      setOverview('');
      setMarkdown('');
      onClose();
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="bl-ch-submit-panel"
      data-testid="chronicle-submit-form"
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <div>
          <div className="text-[13.5px] font-semibold">录入 / 更新原开发 Agent 历程档案</div>
          <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--muted)' }}>
            写入本地私有存储（不污染业务仓库），优先于内置 AI 与静态 Git 展示；支持直接粘贴 Markdown 阶段脉络（`##` 阶段 + `- 分支/标题：内容`）。
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="收起录入表单"
          className="bl-pill-action bl-icon-pill flex items-center justify-center shrink-0"
        >
          ×
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="caps">来源 Agent 名称</span>
          <input
            type="text"
            value={agentName}
            onChange={(e) => setAgentName(e.target.value)}
            placeholder="例如：Claude Code / Codex / 产品负责人"
            className="sheet-input h-8 text-[12.5px]"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="caps">项目演进总览（可选）</span>
          <input
            type="text"
            value={overview}
            onChange={(e) => setOverview(e.target.value)}
            placeholder="一句话概括从初始版本到当前的演进脉络"
            className="sheet-input h-8 text-[12.5px]"
          />
        </label>
      </div>

      <label className="flex flex-col gap-1 mt-3">
        <span className="caps">阶段与分支历程（Markdown）</span>
        <textarea
          rows={5}
          value={markdown}
          onChange={(e) => setMarkdown(e.target.value)}
          placeholder={CHRONICLE_MARKDOWN_PLACEHOLDER}
          className="bl-ch-textarea mono text-[12px]"
        />
      </label>

      {formError && (
        <div className="text-[12px] mt-2" style={{ color: 'var(--accent)' }}>
          {formError}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 mt-3">
        <div>
          {canClearPrivate ? (
            <button
              type="button"
              disabled={submitting}
              onClick={() => void onClear()}
              data-testid="chronicle-clear-private-btn"
              className="bl-pill-action text-[12px] font-medium"
              style={{ color: 'var(--accent)' }}
            >
              清除私有提交
            </button>
          ) : isRepoFileSource ? (
            <span
              className="text-[11.5px]"
              style={{ color: 'var(--muted)' }}
              data-testid="chronicle-repo-file-readonly-hint"
            >
              当前历程来自仓内 `.branch-lens/chronicle.*` 文件（只读）；此处保存将写入本地私有覆盖。
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={onClose} className="sheet-btn">
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            data-testid="chronicle-submit-btn"
            className="sheet-btn sheet-btn-primary"
          >
            {submitting ? '保存中…' : '保存并刷新历程'}
          </button>
        </div>
      </div>
    </form>
  );
};
