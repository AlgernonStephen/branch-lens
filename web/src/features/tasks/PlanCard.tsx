import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  FileCode2,
  HelpCircle,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import type { AgentTask, TaskPlanFile } from '../../types';
import { getAgentMeta } from '../../ui/taskAgentsMeta';
import { SafeMarkdown } from './SafeMarkdown';
import { getTaskStatusMeta } from './taskStatusMeta';

export interface PlanCardProps {
  task: AgentTask;
  onApprove: (taskId: string, editedPlan?: string) => Promise<void>;
  onRejectPlan: (taskId: string, feedback: string) => Promise<void>;
}

const CONFIDENCE_META: Record<'high' | 'medium' | 'low', { label: string; tone: string }> = {
  high: { label: '高置信', tone: 'var(--diff-add-ink)' },
  medium: { label: '中置信', tone: '#d97706' },
  low: { label: '低置信', tone: 'var(--redline, var(--accent))' },
};

const FILE_CHANGE_META: Record<TaskPlanFile['change'], { label: string; color: string }> = {
  modify: { label: '修改', color: 'var(--accent)' },
  create: { label: '新增', color: 'var(--diff-add-ink)' },
  delete: { label: '删除', color: 'var(--redline, var(--accent))' },
};

export const PlanCard: React.FC<PlanCardProps> = ({ task, onApprove, onRejectPlan }) => {
  const plan = task.planStructured;
  const rawMarkdown = task.plan?.trim() || '';
  const hasPlan = !!plan || !!rawMarkdown;

  const [subMode, setSubMode] = useState<'none' | 'edit' | 'reject'>('none');
  const [editedPlan, setEditedPlan] = useState('');
  const [rejectFeedback, setRejectFeedback] = useState('');
  const [busyAction, setBusyAction] = useState<'approve' | 'edit' | 'reject' | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [rawMarkdownOpen, setRawMarkdownOpen] = useState(false);

  useEffect(() => {
    setSubMode('none');
    setEditedPlan(task.editedPlan || task.plan || '');
    setRejectFeedback('');
    setBusyAction(null);
    setLocalError(null);
    setRawMarkdownOpen(false);
  }, [task.id, task.version]);

  if (!hasPlan) return null;

  const canAct = task.status === 'awaiting' && busyAction === null;
  const statusMeta = getTaskStatusMeta(task.status);
  const agentShortLabel = getAgentMeta(task.agent).shortLabel;
  const disabledHint =
    task.status !== 'awaiting'
      ? `当前状态为「${statusMeta.label}」，仅「待确认」状态可操作方案`
      : undefined;

  const handleApproveDirect = async () => {
    if (!canAct) return;
    setBusyAction('approve');
    setLocalError(null);
    try {
      await onApprove(task.id);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveEdited = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAct) return;
    const trimmed = editedPlan.trim();
    if (!trimmed) {
      setLocalError('修改后的方案内容不能为空');
      return;
    }
    setBusyAction('edit');
    setLocalError(null);
    try {
      await onApprove(task.id, trimmed);
      setSubMode('none');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAct) return;
    const trimmed = rejectFeedback.trim();
    if (!trimmed) {
      setLocalError(`请填写打回反馈或回答 ${agentShortLabel} 的疑问`);
      return;
    }
    setBusyAction('reject');
    setLocalError(null);
    try {
      await onRejectPlan(task.id, trimmed);
      setSubMode('none');
      setRejectFeedback('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const prefillQuestionsToFeedback = () => {
    if (!canAct || !plan?.questions?.length) return;
    const template = plan.questions
      .map((q, i) => `问题 ${i + 1}：${q}\n回答：`)
      .join('\n\n');
    setRejectFeedback(template);
    setSubMode('reject');
  };

  const confidenceMeta = plan ? CONFIDENCE_META[plan.confidence] ?? CONFIDENCE_META.medium : null;

  return (
    <section
      aria-label="修改方案确认卡片"
      data-plan-card={task.id}
      className="bl-plan-card p-2.5 space-y-2 text-xs"
    >
      {/* 卡片顶栏 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="caps" style={{ color: 'var(--accent)' }}>
            修改方案
          </span>
          {confidenceMeta && (
            <span
              className="mono text-[10.5px] font-semibold px-1.5 py-0.5 rounded"
              style={{
                border: `1px solid ${confidenceMeta.tone}`,
                color: confidenceMeta.tone,
              }}
            >
              {confidenceMeta.label}
            </span>
          )}
        </div>
        {task.status === 'awaiting' ? (
          <span className="mono text-[10.5px] font-medium" style={{ color: '#d97706' }}>
            等待确认执行
          </span>
        ) : (
          <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
            已锁定 · {statusMeta.label}
          </span>
        )}
      </div>

      {/* Codex 疑问醒目提示 */}
      {plan && plan.questions.length > 0 && (
        <div
          role="note"
          data-plan-questions="true"
          className="bl-plan-questions p-2.5 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="bl-plan-questions-title flex items-center gap-1.5 font-semibold text-[12px]">
              <HelpCircle size={14} className="shrink-0" />
              <span>{agentShortLabel} 有疑问，建议先回答再执行</span>
            </div>
            {canAct && (
              <button
                type="button"
                onClick={prefillQuestionsToFeedback}
                className="text-[11px] font-medium underline underline-offset-2 shrink-0"
                style={{ color: 'var(--accent)' }}
              >
                填入反馈回答 →
              </button>
            )}
          </div>
          <ol className="list-decimal pl-4 space-y-1 text-[11.5px]">
            {plan.questions.map((q, idx) => (
              <li key={idx} className="break-words leading-relaxed">
                {q}
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* 结构化方案内容 */}
      {plan ? (
        <div className="space-y-2">
          {plan.summary && (
            <div className="font-medium leading-relaxed break-words" style={{ color: 'var(--ink)' }}>
              {plan.summary}
            </div>
          )}

          {plan.steps.length > 0 && (
            <div className="space-y-1">
              <div className="caps text-[10px]">修改步骤（{plan.steps.length}）</div>
              <ol className="space-y-1">
                {plan.steps.map((step, idx) => (
                  <li
                    key={idx}
                    className="px-2 py-1.5 rounded-lg space-y-0.5"
                    style={{ background: 'var(--bg)', border: '1px solid var(--hair)' }}
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="mono text-[10.5px] font-semibold" style={{ color: 'var(--accent)' }}>
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      {step.regionId !== null && step.regionId !== undefined && (
                        <span
                          className="mono text-[10px] px-1.5 py-0.5 rounded"
                          style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                        >
                          区域 #{step.regionId}
                        </span>
                      )}
                      <span className="font-medium break-words">{step.action}</span>
                    </div>
                    <p className="text-[11.5px] leading-relaxed break-words" style={{ color: 'var(--muted)' }}>
                      {step.detail}
                    </p>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {plan.files.length > 0 && (
            <div className="space-y-1">
              <div className="caps text-[10px] flex items-center gap-1">
                <FileCode2 size={11} />
                <span>计划修改的文件（{plan.files.length}）</span>
              </div>
              <div className="space-y-1">
                {plan.files.map((file) => {
                  const meta = FILE_CHANGE_META[file.change] ?? FILE_CHANGE_META.modify;
                  return (
                    <div
                      key={`${file.change}-${file.path}`}
                      className="flex items-center justify-between gap-2 px-2 py-1 rounded text-[11px] mono"
                      style={{ background: 'var(--bg)', border: '1px solid var(--hair)' }}
                    >
                      <span className="truncate" title={file.path}>
                        {file.path}
                      </span>
                      <span
                        className="shrink-0 text-[10px] font-semibold"
                        style={{ color: meta.color }}
                      >
                        {meta.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {plan.risks.length > 0 && (
            <div className="space-y-1">
              <div className="caps text-[10px] flex items-center gap-1" style={{ color: '#d97706' }}>
                <ShieldAlert size={11} />
                <span>潜在风险（{plan.risks.length}）</span>
              </div>
              <ul className="space-y-1 pl-3.5 list-disc text-[11.5px]" style={{ color: 'var(--muted)' }}>
                {plan.risks.map((risk, idx) => (
                  <li key={idx} className="break-words leading-relaxed">
                    {risk}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {rawMarkdown && (
            <details
              open={rawMarkdownOpen}
              onToggle={(e) => setRawMarkdownOpen(e.currentTarget.open)}
              className="pt-1"
              style={{ borderTop: '1px dashed var(--hair)' }}
            >
              <summary
                onClick={(e) => {
                  e.preventDefault();
                  setRawMarkdownOpen((v) => !v);
                }}
                className="cursor-pointer select-none text-[11px] font-medium"
                style={{ color: 'var(--muted)' }}
              >
                查看 Markdown 方案原文
              </summary>
              {rawMarkdownOpen && (
                <div className="mt-1.5">
                  <SafeMarkdown content={rawMarkdown} />
                </div>
              )}
            </details>
          )}
        </div>
      ) : (
        <SafeMarkdown content={rawMarkdown} />
      )}

      {/* 上次修改或打回记录 */}
      {task.planRejectFeedback && (
        <div
          className="text-[11px] px-2 py-1.5 rounded"
          style={{ background: 'var(--bg)', border: '1px dashed var(--hair-strong)', color: 'var(--muted)' }}
        >
          上次打回反馈：{task.planRejectFeedback}
        </div>
      )}

      {localError && (
        <div
          role="alert"
          className="p-2 rounded text-[11.5px] flex items-start gap-1.5"
          style={{
            background: 'var(--redline-soft, var(--accent-soft))',
            color: 'var(--redline, var(--accent))',
          }}
        >
          <AlertTriangle size={13} className="shrink-0 mt-0.5" />
          <span className="break-words">{localError}</span>
        </div>
      )}

      {/* 修改后执行编辑器 */}
      {subMode === 'edit' && task.status === 'awaiting' && (
        <form onSubmit={(e) => void handleApproveEdited(e)} className="space-y-2 pt-1">
          <label className="caps block text-[10px]" htmlFor={`bl-edit-plan-${task.id}`}>
            编辑方案（提交后将以修改版为准执行）
          </label>
          <textarea
            id={`bl-edit-plan-${task.id}`}
            aria-label="编辑修改方案"
            value={editedPlan}
            onChange={(e) => setEditedPlan(e.target.value)}
            rows={5}
            className="w-full p-2.5 text-[11.5px] mono leading-relaxed rounded-lg outline-none resize-y"
            style={{
              background: 'var(--bg)',
              border: '1px solid var(--hair-strong)',
              color: 'var(--ink)',
            }}
          />
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={!canAct || !editedPlan.trim()}
              className="sheet-btn sheet-btn-primary disabled:opacity-40"
              style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
            >
              {busyAction === 'edit' ? '提交中…' : '提交修改并执行'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => setSubMode('none')}
              className="sheet-btn"
              style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
            >
              取消
            </button>
          </div>
        </form>
      )}

      {/* 打回重写反馈输入 */}
      {subMode === 'reject' && task.status === 'awaiting' && (
        <form onSubmit={(e) => void handleRejectSubmit(e)} className="space-y-2 pt-1">
          <label className="caps block text-[10px]" htmlFor={`bl-reject-plan-${task.id}`}>
            打回重写反馈（可填写修正要求或回答上方疑问）
          </label>
          <textarea
            id={`bl-reject-plan-${task.id}`}
            aria-label="打回重写反馈"
            value={rejectFeedback}
            onChange={(e) => setRejectFeedback(e.target.value)}
            rows={4}
            placeholder={`请说明方案需要调整的地方，或回答 ${agentShortLabel} 提出的问题…`}
            className="w-full p-2.5 text-[11.5px] leading-relaxed rounded-lg outline-none resize-y"
            style={{
              background: 'var(--bg)',
              border: '1px solid var(--hair-strong)',
              color: 'var(--ink)',
            }}
          />
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={!canAct || !rejectFeedback.trim()}
              className="sheet-btn sheet-btn-accent disabled:opacity-40"
              style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
            >
              {busyAction === 'reject' ? '提交中…' : '提交反馈并重新规划'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => setSubMode('none')}
              className="sheet-btn"
              style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
            >
              取消
            </button>
          </div>
        </form>
      )}

      {/* 三个核心方案操作按钮（仅 awaiting 状态可点击） */}
      <div className="flex items-center gap-2 flex-wrap pt-1">
        <button
          type="button"
          disabled={!canAct}
          title={disabledHint || '直接按当前方案开始修改'}
          onClick={() => void handleApproveDirect()}
          className="sheet-btn sheet-btn-primary disabled:opacity-40"
          style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
        >
          <CheckCircle2 size={12} />
          <span>{busyAction === 'approve' ? '启动执行中…' : '确认执行'}</span>
        </button>

        <button
          type="button"
          disabled={!canAct}
          title={disabledHint || '修改方案正文后再提交执行'}
          onClick={() => {
            setEditedPlan(task.editedPlan || task.plan || '');
            setSubMode((m) => (m === 'edit' ? 'none' : 'edit'));
            setLocalError(null);
          }}
          className="sheet-btn disabled:opacity-40"
          style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
        >
          <Edit3 size={12} />
          <span>修改后执行</span>
        </button>

        <button
          type="button"
          disabled={!canAct}
          title={disabledHint || `填写反馈让 ${agentShortLabel} 重新输出方案`}
          onClick={() => {
            setSubMode((m) => (m === 'reject' ? 'none' : 'reject'));
            setLocalError(null);
          }}
          className="sheet-btn sheet-btn-accent disabled:opacity-40"
          style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
        >
          <RotateCcw size={12} />
          <span>打回重写</span>
        </button>
      </div>

      {disabledHint && (
        <div className="text-[11px]" style={{ color: 'var(--faint)' }}>
          {disabledHint}
        </div>
      )}
    </section>
  );
};
