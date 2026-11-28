import React, { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../api';
import { useRepoStore, useUiStore } from '../../stores';
import type { BranchDeletePlan, BranchDeleteRequest, BranchDeleteResult } from '../../types';
import { ConfirmDialog } from '../../ui/ConfirmDialog';
import { Modal } from '../../ui/Modal';

const STEP_LABELS: Record<string, string> = {
  'write-undo-pending': '写入撤销记录',
  'stop-instance': '停止预览实例',
  'remove-worktree': '移除关联 Worktree',
  'clean-cache': '清理分支缓存',
  'delete-remote-branch': '删除远程分支',
  'delete-local-branch': '删除本地分支',
};

export interface PartialFailureInfo {
  completed: string[];
  failedStep: string;
  reason: string;
  request: BranchDeleteRequest;
}

export interface BranchDeleteModalProps {
  branchRef: string | null;
  batchProgress?: { current: number; total: number } | null;
  onClose: () => void;
  onDeleted?: (result: BranchDeleteResult) => void;
}

export const BranchDeleteModal: React.FC<BranchDeleteModalProps> = ({
  branchRef,
  batchProgress,
  onClose,
  onDeleted,
}) => {
  const [plan, setPlan] = useState<BranchDeletePlan | null>(null);
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [deleteRemote, setDeleteRemote] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [partialFailure, setPartialFailure] = useState<PartialFailureInfo | null>(null);

  const loadRepoTree = useRepoStore((s) => s.loadRepoTree);
  const pushToast = useUiStore((s) => s.pushToast);

  useEffect(() => {
    if (!branchRef) {
      setPlan(null);
      setPlanError(null);
      setDeleteRemote(false);
      setDeleting(false);
      setPartialFailure(null);
      return;
    }

    let cancelled = false;
    setLoadingPlan(true);
    setPlan(null);
    setPlanError(null);
    setDeleteRemote(false);
    setPartialFailure(null);

    api
      .getDeletePlan(branchRef)
      .then((res) => {
        if (!cancelled) setPlan(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setPlanError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPlan(false);
      });

    return () => {
      cancelled = true;
    };
  }, [branchRef]);

  const executeDelete = useCallback(
    async (req: BranchDeleteRequest) => {
      setDeleting(true);
      setPartialFailure(null);
      try {
        const res = await api.deleteBranch(req);
        const warningText =
          res.warnings && res.warnings.length > 0 ? `；提示：${res.warnings.join('；')}` : '';
        pushToast({
          tone: 'success',
          title: `已删除分支「${res.ref}」`,
          detail: `已完成：${res.deleted.join('、')}${warningText}`,
          actionLabel: '撤销',
          durationMs: 10_000,
          onAction: async () => {
            try {
              const undoRes = await api.undoBranchDelete(res.undoToken);
              await loadRepoTree(true);
              pushToast({
                tone: 'info',
                title: `已恢复本地分支「${undoRes.ref}」`,
                detail:
                  undoRes.note ||
                  (undoRes.suggestedPushCommand
                    ? `本地已恢复至 ${undoRes.sha.slice(0, 7)}。远程分支未自动推送，可复制以下命令恢复：`
                    : `已恢复至提交 ${undoRes.sha.slice(0, 7)}`),
                copyCommand: undoRes.suggestedPushCommand,
                durationMs: undoRes.suggestedPushCommand ? undefined : 6_000,
              });
            } catch (undoErr) {
              pushToast({
                tone: 'error',
                title: `撤销删除「${res.ref}」失败`,
                detail: undoErr instanceof Error ? undoErr.message : String(undoErr),
                durationMs: 8_000,
              });
            }
          },
        });
        void loadRepoTree(true);
        onDeleted?.(res);
      } catch (err) {
        const apiErr = err instanceof ApiError ? err : null;
        const data = apiErr?.data ?? null;
        const completed = Array.isArray(data?.completed)
          ? data.completed.filter((item): item is string => typeof item === 'string')
          : [];
        const failedStep =
          typeof data?.failedStep === 'string' && data.failedStep
            ? data.failedStep
            : 'delete-branch';
        const reason =
          (typeof data?.reason === 'string' && data.reason) ||
          (err instanceof Error ? err.message : String(err));
        setPartialFailure({
          completed,
          failedStep,
          reason,
          request: req,
        });
      } finally {
        setDeleting(false);
      }
    },
    [loadRepoTree, onDeleted, pushToast],
  );

  if (!branchRef) return null;

  const progressSuffix =
    batchProgress && batchProgress.total > 1
      ? `（${batchProgress.current}/${batchProgress.total}）`
      : '';

  // 1. 加载计划或获取计划失败
  if (loadingPlan || planError || !plan) {
    return (
      <Modal
        open
        title={`删除分支${progressSuffix}`}
        onClose={onClose}
        footer={
          <button type="button" onClick={onClose} className="sheet-btn">
            关闭
          </button>
        }
      >
        {loadingPlan ? (
          <div className="py-8 flex flex-col items-center gap-3 text-xs" style={{ color: 'var(--muted)' }}>
            <div className="bl-spinner" />
            <span>正在检查分支「{branchRef}」的关联影响…</span>
          </div>
        ) : (
          <div
            className="p-3 rounded-lg text-xs"
            style={{
              background: 'var(--redline-soft, var(--accent-soft))',
              color: 'var(--redline, var(--accent))',
            }}
          >
            无法生成删除计划：{planError || '未知错误'}
          </div>
        )}
      </Modal>
    );
  }

  // 2. 分步部分失败展示 + 重试按钮
  if (partialFailure) {
    const stepText = STEP_LABELS[partialFailure.failedStep] || partialFailure.failedStep;
    return (
      <Modal
        open
        title={`删除分支部分失败${progressSuffix}`}
        onClose={onClose}
        footer={
          <>
            <button type="button" onClick={onClose} disabled={deleting} className="sheet-btn">
              关闭
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={() => void executeDelete(partialFailure.request)}
              className="sheet-btn sheet-btn-primary"
            >
              {deleting ? '重试中…' : '重试'}
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <p style={{ color: 'var(--muted)' }}>
            分支 <span className="mono font-semibold" style={{ color: 'var(--ink)' }}>{plan.ref}</span> 删除未全部完成，可直接重试（已完成步骤具备幂等保护）。
          </p>
          <div
            className="p-3.5 rounded-xl space-y-2"
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--hair-strong)',
            }}
          >
            <div>
              <span className="caps mr-2">已完成：</span>
              <span className="mono" style={{ color: 'var(--ink)' }}>
                {partialFailure.completed.length > 0 ? partialFailure.completed.join('、') : '无'}
              </span>
            </div>
            <div>
              <span className="caps mr-2">失败于：</span>
              <span className="font-semibold" style={{ color: 'var(--redline, var(--accent))' }}>
                {stepText}
              </span>
            </div>
            <div>
              <span className="caps mr-2">原因：</span>
              <span className="break-words" style={{ color: 'var(--redline, var(--accent))' }}>
                {partialFailure.reason}
              </span>
            </div>
          </div>
        </div>
      </Modal>
    );
  }

  // 3. 确认弹窗（未合并强制删除需输入完整分支名）
  const isUnmerged = !plan.isMerged;
  return (
    <ConfirmDialog
      open
      title={`${isUnmerged ? '强制删除未合并分支' : '删除分支'}${progressSuffix}`}
      description={
        isUnmerged
          ? `分支「${plan.ref}」尚未合并进主干，删除后可在 10 秒内通过通知栏撤销（本地记录保留 7 天）。`
          : `确认删除已合并分支「${plan.ref}」？删除后可在 10 秒内通过通知栏撤销。`
      }
      warnings={plan.warnings}
      checkboxLabel={
        plan.hasRemote && plan.remoteRef
          ? `同时删除远程分支（${plan.remoteRef}）`
          : undefined
      }
      checkboxChecked={deleteRemote}
      onCheckboxChange={setDeleteRemote}
      confirmKeyword={isUnmerged ? plan.ref : undefined}
      confirmKeywordPlaceholder={`输入 ${plan.ref} 确认强制删除`}
      confirmLabel={isUnmerged ? '强制删除分支' : '确认删除'}
      danger
      loading={deleting}
      onClose={onClose}
      onConfirm={() =>
        executeDelete({
          ref: plan.ref,
          deleteRemote: plan.hasRemote ? deleteRemote : false,
          force: isUnmerged,
        })
      }
    >
      <div
        className="p-3 rounded-xl space-y-2 text-xs"
        style={{
          background: 'var(--surface)',
          border: '1px solid var(--hair-strong)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="mono font-semibold truncate">{plan.ref}</span>
          <span
            className="mono text-[10.5px] px-2 py-0.5 rounded-full shrink-0"
            style={{
              background: isUnmerged
                ? 'var(--redline-soft, var(--accent-soft))'
                : 'var(--diff-add-bg)',
              color: isUnmerged
                ? 'var(--redline, var(--accent))'
                : 'var(--diff-add-ink)',
            }}
          >
            {isUnmerged ? '未合并' : '已合并'} · {plan.sha.slice(0, 7)}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1 text-[11.5px]" style={{ color: 'var(--muted)' }}>
          <div>关联 Worktree：{plan.worktrees.length} 个</div>
          <div>关联缓存目录：{plan.cacheDirs.length} 项</div>
          <div>预览实例：{plan.runningInstance ? '运行中（将停止）' : '未运行'}</div>
          <div>远程跟踪：{plan.hasRemote ? plan.remoteRef : '无'}</div>
        </div>

        {plan.worktrees.length > 0 && (
          <div className="pt-1 space-y-0.5 text-[11px] mono" style={{ color: 'var(--faint)' }}>
            {plan.worktrees.map((wt) => (
              <div key={wt} className="truncate" title={wt}>
                • {wt}
              </div>
            ))}
          </div>
        )}
      </div>
    </ConfirmDialog>
  );
};
