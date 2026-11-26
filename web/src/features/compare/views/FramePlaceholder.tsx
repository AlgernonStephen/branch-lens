import React from 'react';
import type { BranchNode, PreviewInstance } from '../../../types';

interface FramePlaceholderProps {
  role: string;
  branchRef: string | null;
  inst: PreviewInstance | undefined;
  isTargetSlot?: boolean;
  branches: BranchNode[];
  baseRef: string | null;
  targetRef: string | null;
  onBaseChange: (ref: string) => void;
  onTargetChange: (ref: string) => void;
  onRetryStart: (ref: string) => void;
  onBackToTree: () => void;
  onOpenLogs: () => void;
}

export const FramePlaceholder: React.FC<FramePlaceholderProps> = ({
  role,
  branchRef,
  inst,
  isTargetSlot = false,
  branches,
  baseRef,
  targetRef,
  onBaseChange,
  onTargetChange,
  onRetryStart,
  onBackToTree,
  onOpenLogs,
}) => {
  if (!branchRef) {
    const candidates = branches.filter((b) => b.ref !== (isTargetSlot ? baseRef : targetRef));
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center max-w-md mx-auto">
        <div className="text-[20px] font-semibold tracking-tight mb-2">请选择{role}</div>
        <p className="text-[13px] mb-5" style={{ color: 'var(--muted)' }}>
          可直接点选下方分支立即开启对比，或返回分支树全景挑选。
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2 mb-5">
          {candidates.slice(0, 6).map((b) => (
            <button
              key={b.ref}
              type="button"
              onClick={() => (isTargetSlot ? onTargetChange(b.ref) : onBaseChange(b.ref))}
              className="bl-pill-action text-[13px] font-medium"
            >
              {b.label}
            </button>
          ))}
        </div>
        <button type="button" onClick={onBackToTree} className="sheet-link text-[13px]">
          ← 返回分支树挑选
        </button>
      </div>
    );
  }

  if (inst?.status === 'error') {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center max-w-md mx-auto">
        <div className="caps mb-2" style={{ color: 'var(--redline, var(--accent))' }}>
          ■ 启动失败
        </div>
        <p className="text-[13px] mb-4 break-all" style={{ color: 'var(--muted)' }}>
          {inst.error || inst.statusMessage}
        </p>
        <div className="flex items-center gap-4 text-[13px]">
          <button
            type="button"
            onClick={() => onRetryStart(branchRef)}
            className="sheet-btn sheet-btn-primary"
          >
            重试启动 →
          </button>
          <button
            type="button"
            onClick={onOpenLogs}
            className="hover:underline underline-offset-4"
            style={{ color: 'var(--muted)' }}
          >
            查看日志
          </button>
        </div>
      </div>
    );
  }

  const busy =
    inst?.status === 'preparing' || inst?.status === 'installing' || inst?.status === 'starting';

  return (
    <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
      {busy ? (
        <>
          <div className="bl-spinner mb-3.5" />
          <div className="text-[13.5px] font-medium mb-2" style={{ color: 'var(--ink)' }}>
            {inst?.statusMessage || '正在启动预览…'}
          </div>
          {inst && inst.logs.length > 0 && (
            <div
              className="mt-2 w-full max-w-sm p-2.5 text-left mono text-[11px] max-h-20 overflow-hidden"
              style={{ borderTop: '1px solid var(--hair)', color: 'var(--faint)' }}
            >
              {inst.logs.slice(-3).map((l, i) => (
                <div key={i} className="truncate">
                  {l}
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="text-[13.5px] mb-3.5" style={{ color: 'var(--muted)' }}>
            分支{' '}
            <span className="mono font-medium" style={{ color: 'var(--ink)' }}>
              {branchRef}
            </span>{' '}
            尚未启动预览服务
          </div>
          <button
            type="button"
            onClick={() => onRetryStart(branchRef)}
            className="sheet-btn sheet-btn-primary"
          >
            启动预览 →
          </button>
        </>
      )}
    </div>
  );
};
