import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  FileText,
  GitMerge,
  MessageSquarePlus,
  Send,
  Trash2,
  XCircle,
} from 'lucide-react';
import { ApiError } from '../../api';
import { normalizeVerification, type AcceptTaskResult, type AgentTask } from '../../types';
import { ConfirmDialog } from '../../ui/ConfirmDialog';
import { copyText } from '../../ui/clipboard';
import { getAgentMeta } from '../../ui/taskAgentsMeta';
import { getTaskStatusMeta } from './taskStatusMeta';

export interface AcceptConflictDetail {
  message: string;
  conflicts: string[];
  suggestedCommand?: string;
}

export interface TaskActionBarProps {
  task: AgentTask;
  maxFollowUps?: number;
  cleanableRaceSiblingCount?: number;
  onAccept: (taskId: string, opts?: { rejectOtherAttempts?: boolean }) => Promise<AcceptTaskResult>;
  onReject: (taskId: string) => Promise<AgentTask>;
  onFollowUp: (taskId: string, message: string, attachVerification: boolean) => Promise<AgentTask>;
  onOpenPrDraft?: (task: AgentTask) => void;
  onRetryCleanup?: (task: AgentTask) => Promise<void>;
  cleaning?: boolean;
}

export const TaskActionBar: React.FC<TaskActionBarProps> = ({
  task,
  maxFollowUps = 5,
  cleanableRaceSiblingCount = 0,
  onAccept,
  onReject,
  onFollowUp,
  onOpenPrDraft,
  onRetryCleanup,
  cleaning = false,
}) => {
  const verification = normalizeVerification(task.verification);
  const hasVerificationScreenshot = !!verification?.annotation;
  const usedFollowUps = task.followUpCount ?? 0;
  const remainingFollowUps = Math.max(0, maxFollowUps - usedFollowUps);

  const [acceptConfirmOpen, setAcceptConfirmOpen] = useState(false);
  const [rejectOtherAttempts, setRejectOtherAttempts] = useState(true);
  const [rejectConfirmOpen, setRejectConfirmOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<'accept' | 'reject' | 'follow-up' | null>(null);
  const [followUpMsg, setFollowUpMsg] = useState('');
  const [attachVerification, setAttachVerification] = useState(
    hasVerificationScreenshot && verification?.passed === false,
  );
  const [conflict, setConflict] = useState<AcceptConflictDetail | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const verificationCacheKey = verification?.annotation?.cacheKey ?? '';
  const verificationPassed = verification?.passed ?? null;

  useEffect(() => {
    setAcceptConfirmOpen(false);
    setRejectOtherAttempts(true);
    setRejectConfirmOpen(false);
    setBusyAction(null);
    setConflict(null);
    setActionError(null);
    setCopiedCmd(false);
    setFollowUpMsg('');
  }, [task.id]);

  useEffect(() => {
    setAttachVerification(hasVerificationScreenshot && verificationPassed === false);
  }, [task.id, hasVerificationScreenshot, verificationCacheKey, verificationPassed]);

  // 尚未开始执行且尚无结果时（draft / planning / awaiting）不展示结果操作栏
  if (task.status === 'draft' || task.status === 'planning' || task.status === 'awaiting') {
    return null;
  }

  const statusMeta = getTaskStatusMeta(task.status);
  const isBusyTransition =
    task.status === 'running' ||
    task.status === 'committing' ||
    task.status === 'verifying' ||
    task.status === 'accepting' ||
    task.status === 'rejecting';

  const statusBlockReason = (() => {
    switch (task.status) {
      case 'accepting':
        return '正在执行 squash 采纳合入，请稍候';
      case 'rejecting':
        return '正在拒绝任务并清理分支，请稍候';
      case 'running':
        return '任务正在执行中，完成后可采纳、拒绝或追问';
      case 'committing':
        return '任务正在提交代码，完成后可操作';
      case 'verifying':
        return '正在自动视觉验收，完成后可操作';
      case 'accepted':
        return '任务已采纳并合入源分支';
      case 'rejected':
        return '任务已拒绝并清理';
      case 'cancelled':
        return '任务已取消，无法操作结果';
      case 'interrupted':
        return '任务已中断，无法直接采纳或追问';
      default:
        return null;
    }
  })();

  const canAccept = task.status === 'done' && !!task.taskBranch && busyAction === null;
  const canReject =
    (task.status === 'done' || task.status === 'failed') && busyAction === null;
  const canFollowUpBase =
    (task.status === 'done' || task.status === 'failed') &&
    !!task.taskBranch &&
    remainingFollowUps > 0 &&
    busyAction === null;

  const acceptDisabledReason = !canAccept
    ? statusBlockReason ||
      (task.status === 'failed'
        ? '失败任务不可直接采纳，可追问修复或拒绝清理'
        : !task.taskBranch
          ? '该任务未产生代码分支，无需采纳'
          : undefined)
    : undefined;

  const rejectDisabledReason = !canReject ? statusBlockReason || undefined : undefined;

  const followUpDisabledReason = !canFollowUpBase
    ? statusBlockReason ||
      (!task.taskBranch
        ? '该任务尚无任务分支，无法继续追问'
        : remainingFollowUps <= 0
          ? `已达最大追问次数上限（${maxFollowUps} 次）`
          : undefined)
    : undefined;

  const handleConfirmAccept = async () => {
    setBusyAction('accept');
    setConflict(null);
    setActionError(null);
    try {
      await onAccept(
        task.id,
        cleanableRaceSiblingCount > 0 ? { rejectOtherAttempts } : undefined,
      );
      setAcceptConfirmOpen(false);
    } catch (err) {
      setAcceptConfirmOpen(false);
      if (err instanceof ApiError && err.status === 409) {
        const data = err.data ?? {};
        const conflicts = Array.isArray(data.conflicts)
          ? data.conflicts.filter((c): c is string => typeof c === 'string')
          : [];
        const suggestedCommand =
          typeof data.suggestedCommand === 'string' && data.suggestedCommand.trim()
            ? data.suggestedCommand.trim()
            : undefined;
        setConflict({
          message: err.message,
          conflicts,
          suggestedCommand,
        });
      } else {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmReject = async () => {
    setBusyAction('reject');
    setActionError(null);
    try {
      await onReject(task.id);
      setRejectConfirmOpen(false);
    } catch (err) {
      setRejectConfirmOpen(false);
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleFollowUpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canFollowUpBase || !followUpMsg.trim()) return;
    setBusyAction('follow-up');
    setActionError(null);
    setConflict(null);
    try {
      await onFollowUp(
        task.id,
        followUpMsg.trim(),
        hasVerificationScreenshot ? attachVerification : false,
      );
      setFollowUpMsg('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyCommand = async (cmd: string) => {
    const ok = await copyText(cmd);
    if (ok) {
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 2000);
    }
  };

  const showPrDraftButton =
    (task.status === 'done' || task.status === 'accepted') && !!onOpenPrDraft;

  const showAcceptedCleanupRetry =
    (task.status === 'accepted' || task.status === 'rejected') && !!task.cleanupError && !!onRetryCleanup;

  return (
    <section
      aria-label="任务结果操作栏"
      data-task-action-bar={task.id}
      className="bl-action-bar p-3 space-y-2.5 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="caps">结果操作</span>
        <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
          状态：{statusMeta.label}
        </span>
      </div>

      {/* 采纳 / 拒绝按钮行 */}
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          disabled={!canAccept}
          title={acceptDisabledReason || `以 squash 方式合并到 ${task.sourceRef}`}
          onClick={() => {
            setRejectOtherAttempts(true);
            setAcceptConfirmOpen(true);
          }}
          className="sheet-btn sheet-btn-primary disabled:opacity-40"
          style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
        >
          <GitMerge size={12} />
          <span>{busyAction === 'accept' || task.status === 'accepting' ? '采纳中…' : '采纳修改'}</span>
        </button>

        <button
          type="button"
          disabled={!canReject}
          title={rejectDisabledReason || '拒绝任务并清理任务分支与工作区'}
          onClick={() => setRejectConfirmOpen(true)}
          className="sheet-btn sheet-btn-accent disabled:opacity-40"
          style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
        >
          <XCircle size={12} />
          <span>{busyAction === 'reject' || task.status === 'rejecting' ? '拒绝中…' : '拒绝任务'}</span>
        </button>

        {showPrDraftButton && (
          <button
            type="button"
            disabled={busyAction !== null}
            title="汇总改动文件与视觉验收截图生成可复制/导出的 PR 描述"
            onClick={() => onOpenPrDraft(task)}
            className="sheet-btn disabled:opacity-40"
            style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
          >
            <FileText size={12} />
            <span>生成 PR 产物</span>
          </button>
        )}

        {showAcceptedCleanupRetry && (
          <button
            type="button"
            disabled={cleaning}
            onClick={() => void onRetryCleanup(task)}
            className="sheet-btn"
            style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
          >
            <Trash2 size={12} />
            <span>{cleaning ? '清理中…' : '重试清理'}</span>
          </button>
        )}
      </div>

      {/* 置灰原因提示 */}
      {(isBusyTransition || statusBlockReason) && (
        <div className="text-[11px]" style={{ color: 'var(--muted)' }} data-action-disabled-reason="true">
          {statusBlockReason}
        </div>
      )}

      {/* 409 采纳冲突 / 源分支已检出提示 */}
      {conflict && (
        <div
          role="alert"
          data-accept-conflict={conflict.conflicts.length > 0 ? 'merge-conflict' : 'checked-out'}
          className="p-2.5 rounded-lg space-y-2 text-[11.5px]"
          style={{
            background: 'var(--redline-soft, var(--accent-soft))',
            border: '1px solid var(--redline, var(--accent))',
          }}
        >
          <div className="flex items-start gap-1.5 font-medium" style={{ color: 'var(--redline, var(--accent))' }}>
            <AlertTriangle size={13} className="shrink-0 mt-0.5" />
            <span className="break-words">{conflict.message}</span>
          </div>

          {conflict.conflicts.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-medium" style={{ color: 'var(--ink)' }}>
                冲突文件列表（{conflict.conflicts.length}）：
              </div>
              <ul className="space-y-0.5 pl-4 list-disc mono text-[11px]" style={{ color: 'var(--ink)' }}>
                {conflict.conflicts.map((file) => (
                  <li key={file} className="break-all">
                    {file}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {conflict.suggestedCommand && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
                  建议手动执行命令：
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyCommand(conflict.suggestedCommand!)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline underline-offset-2"
                  style={{ color: 'var(--accent)' }}
                >
                  {copiedCmd ? <Check size={11} /> : <Copy size={11} />}
                  <span>{copiedCmd ? '已复制' : '复制命令'}</span>
                </button>
              </div>
              <pre
                className="mono text-[11px] p-2 rounded overflow-x-auto select-all"
                style={{
                  background: 'var(--bg)',
                  border: '1px solid var(--hair-strong)',
                  color: 'var(--ink)',
                }}
              >
                <code>{conflict.suggestedCommand}</code>
              </pre>
            </div>
          )}
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="p-2 rounded text-[11.5px]"
          style={{
            background: 'var(--redline-soft, var(--accent-soft))',
            color: 'var(--redline, var(--accent))',
          }}
        >
          {actionError}
        </div>
      )}

      {/* 追问表单 */}
      <form
        onSubmit={(e) => void handleFollowUpSubmit(e)}
        className="pt-2 space-y-2"
        style={{ borderTop: '1px dashed var(--hair)' }}
      >
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={`bl-followup-input-${task.id}`}
            className="flex items-center gap-1 text-[11px] font-medium"
          >
            <MessageSquarePlus size={12} style={{ color: 'var(--accent)' }} />
            <span>继续追问 {getAgentMeta(task.agent).shortLabel}</span>
          </label>
          <span
            className="mono text-[10.5px]"
            style={{ color: remainingFollowUps > 0 ? 'var(--faint)' : 'var(--redline, var(--accent))' }}
            data-remaining-followups={remainingFollowUps}
          >
            剩余追问次数：{remainingFollowUps}/{maxFollowUps}
          </span>
        </div>

        <textarea
          id={`bl-followup-input-${task.id}`}
          aria-label="追问内容"
          value={followUpMsg}
          onChange={(e) => setFollowUpMsg(e.target.value)}
          disabled={!canFollowUpBase}
          rows={2}
          placeholder={
            followUpDisabledReason || '描述希望继续调整的细节，例如：缩小右侧边距并恢复导航背景色…'
          }
          className="w-full p-2 text-[11.5px] leading-relaxed rounded-lg outline-none resize-y disabled:opacity-50"
          style={{
            background: 'var(--bg)',
            border: '1px solid var(--hair-strong)',
            color: 'var(--ink)',
          }}
        />

        <div className="flex items-center justify-between gap-2 flex-wrap">
          <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={attachVerification}
              disabled={!canFollowUpBase || !hasVerificationScreenshot}
              onChange={(e) => setAttachVerification(e.target.checked)}
              style={{ accentColor: 'var(--accent)' }}
            />
            <span style={{ color: hasVerificationScreenshot ? 'var(--ink)' : 'var(--faint)' }}>
              附上验收截图
            </span>
          </label>

          <button
            type="submit"
            disabled={!canFollowUpBase || !followUpMsg.trim()}
            title={followUpDisabledReason || '在当前任务分支上继续修改并重新验收'}
            className="sheet-btn sheet-btn-primary disabled:opacity-40"
            style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
          >
            <Send size={11} />
            <span>{busyAction === 'follow-up' ? '提交中…' : '发送追问'}</span>
          </button>
        </div>

        {followUpDisabledReason && !statusBlockReason && (
          <div className="text-[11px]" style={{ color: 'var(--faint)' }}>
            {followUpDisabledReason}
          </div>
        )}
      </form>

      {/* 采纳二次确认弹窗 */}
      <ConfirmDialog
        open={acceptConfirmOpen}
        title="确认采纳任务改动"
        description={`将以 squash 方式合并到 ${task.sourceRef}，源分支会前移 1 个压缩提交，随后自动清理任务分支 ${task.taskBranch} 与临时工作区。`}
        warnings={
          verification && verification.passed === false
            ? ['当前视觉验收未通过，请确认仍要采纳此任务分支的改动。']
            : undefined
        }
        checkboxLabel={
          cleanableRaceSiblingCount > 0
            ? `采纳后自动清理同组其余 ${cleanableRaceSiblingCount} 个候选方案`
            : undefined
        }
        checkboxChecked={rejectOtherAttempts}
        onCheckboxChange={cleanableRaceSiblingCount > 0 ? setRejectOtherAttempts : undefined}
        confirmLabel="确认 squash 采纳"
        loading={busyAction === 'accept'}
        onClose={() => setAcceptConfirmOpen(false)}
        onConfirm={handleConfirmAccept}
      />

      {/* 拒绝二次确认弹窗 */}
      <ConfirmDialog
        open={rejectConfirmOpen}
        title="确认拒绝并清理任务"
        description={`将删除任务分支 ${task.taskBranch || '（无代码分支）'} 与残留临时工作区，源分支 ${task.sourceRef} 不会受到任何影响。`}
        warnings={['拒绝后任务分支将被永久删除，状态标记为已拒绝。']}
        confirmLabel="确认拒绝并删除"
        danger
        loading={busyAction === 'reject'}
        onClose={() => setRejectConfirmOpen(false)}
        onConfirm={handleConfirmReject}
      />
    </section>
  );
};
