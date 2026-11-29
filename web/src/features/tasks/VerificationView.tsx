import React, { useEffect } from 'react';
import { History, Info, X } from 'lucide-react';
import { useDiffStore, useRepoStore, useTaskStore } from '../../stores';
import { normalizeVerification, type AgentTask, type BranchNode } from '../../types';
import { AiAnnotator } from '../annotate/AiAnnotator';
import type { VerificationOverlayConfig } from '../annotate/RegionOverlay';

export { VerificationSummaryCard, type VerificationSummaryCardProps } from './VerificationSummaryCard';

const EMPTY_BRANCHES: BranchNode[] = [];

export interface VerificationViewProps {
  task: AgentTask;
  onClose: () => void;
  onOpenFileDiff?: (baseRef: string, targetRef: string, filePath?: string) => void;
}

/**
 * 完整视觉验收视图：复用 AiAnnotator 渲染 TaskVerification.annotation，
 * 叠加原批注实线框（命中绿色 / 未命中琥珀色）与副作用红色虚线框，
 * 同时完整支持 skipped 与 legacy 状态的清晰展示。
 */
export const VerificationView: React.FC<VerificationViewProps> = ({
  task,
  onClose,
  onOpenFileDiff,
}) => {
  const branches = useRepoStore((s) => s.repo?.branches ?? EMPTY_BRANCHES);
  const verification = normalizeVerification(task.verification);

  if (!verification) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-3">
        <Info size={24} style={{ color: 'var(--faint)' }} />
        <div className="text-sm font-semibold">该任务暂无视觉验收结果</div>
        <button type="button" onClick={onClose} className="sheet-btn">
          关闭
        </button>
      </div>
    );
  }

  const isLegacy = !!verification.legacy;
  const isSkipped = !!verification.skipped;
  const isPassed = verification.passed === true;

  if (isSkipped && !verification.annotation) {
    return (
      <div
        data-verification-view="skipped"
        className="flex-1 flex flex-col items-center justify-center p-8"
      >
        <div className="bl-empty-card max-w-lg w-full space-y-3 text-center">
          <div className="caps" style={{ color: '#d97706' }}>
            VERIFICATION SKIPPED
          </div>
          <h2 className="text-[22px] font-semibold">视觉验收已跳过</h2>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
            {verification.reason || verification.note || '该任务未关联视觉批注区域，已跳过自动视觉验收。'}
          </p>
          <div className="pt-2">
            <button type="button" onClick={onClose} className="sheet-btn sheet-btn-primary">
              返回任务面板
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!verification.annotation) {
    return (
      <div
        data-verification-view={isLegacy ? 'legacy' : 'no-annotation'}
        className="flex-1 flex flex-col items-center justify-center p-8"
      >
        <div className="bl-empty-card max-w-lg w-full space-y-3 text-center">
          <div className="caps" style={{ color: 'var(--muted)' }}>
            {isLegacy ? 'LEGACY VERIFICATION' : 'VERIFICATION SUMMARY'}
          </div>
          <h2 className="text-[22px] font-semibold">
            {isLegacy ? '历史数据，无法判定' : isPassed ? '视觉验收通过' : '视觉验收未通过'}
          </h2>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
            {verification.note || '未包含可视化截图批注数据。'}
          </p>
          <div className="pt-2">
            <button type="button" onClick={onClose} className="sheet-btn sheet-btn-primary">
              返回任务面板
            </button>
          </div>
        </div>
      </div>
    );
  }

  const filteredOtherRoutes = (verification.otherRouteEffects ?? []).filter(
    (r) => typeof r.totalDiffRatio === 'number' && r.totalDiffRatio >= 0.0001,
  );

  const overlay: VerificationOverlayConfig = {
    targetRegions: task.context?.regions ?? [],
    hitRegions: verification.hitRegions,
    sideEffects: verification.sideEffects,
    otherRouteEffects: filteredOtherRoutes,
    insideChanged: verification.insideChanged,
    outsideChanged: verification.outsideChanged,
    outsideRatio: verification.outsideRatio,
    hitRate: verification.hitRate,
    passed: verification.passed,
    skipped: verification.skipped,
    reason: verification.reason,
    legacy: verification.legacy,
    note: verification.note,
  };

  const badgeColor = isLegacy
    ? 'var(--muted)'
    : isSkipped
      ? '#d97706'
      : isPassed
        ? '#16a34a'
        : 'var(--diff-del-ink, var(--redline, #ef4444))';

  const headerNode = (
    <>
      <button
        type="button"
        onClick={onClose}
        className="hover:underline underline-offset-4 font-medium shrink-0"
        style={{ color: 'var(--ink)' }}
      >
        ← 关闭验收视图
      </button>
      <span style={{ color: 'var(--hair-strong)' }}>|</span>
      <span
        className="mono text-[11px] font-semibold px-2 py-0.5 rounded shrink-0"
        style={{ border: `1px solid ${badgeColor}`, color: badgeColor }}
      >
        {isLegacy
          ? '历史数据，无法判定'
          : isSkipped
            ? '视觉验收已跳过'
            : isPassed
              ? '视觉验收通过'
              : '视觉验收未通过'}
      </span>
      <span className="font-medium truncate">{task.title}</span>
      <span className="mono text-[11px] truncate hidden sm:inline" style={{ color: 'var(--muted)' }}>
        {verification.annotation.baseRef} → {verification.annotation.targetRef}
      </span>
      {!isLegacy && !isSkipped && verification.insideChanged !== undefined && (
        <span className="mono text-[11px] shrink-0 hidden md:inline" style={{ color: 'var(--muted)' }}>
          区内 {verification.insideChanged} px · 区外 {verification.outsideChanged ?? 0} px
        </span>
      )}
    </>
  );

  return (
    <div
      data-verification-view={isLegacy ? 'legacy' : isPassed ? 'passed' : 'failed'}
      className="flex-1 min-h-0 flex flex-col overflow-hidden"
    >
      {isLegacy && (
        <div
          className="px-6 py-2 text-xs flex items-center gap-2 shrink-0"
          style={{
            background: 'var(--surface)',
            borderBottom: '1px solid var(--hair-strong)',
            color: 'var(--muted)',
          }}
        >
          <History size={14} className="shrink-0" />
          <span className="font-semibold">历史数据，无法判定</span>
          <span>— 该记录来自旧版格式，下方仅展示历史视觉批注截图。</span>
        </div>
      )}

      <AiAnnotator
        branches={branches}
        baseRef={verification.annotation.baseRef}
        targetRef={verification.annotation.targetRef}
        route={verification.annotation.route}
        onRouteChange={() => {}}
        compareTargets={[]}
        result={verification.annotation}
        verificationOverlay={overlay}
        verificationHeader={headerNode}
        loading={false}
        progressText=""
        error={null}
        onBaseChange={() => {}}
        onTargetChange={() => {}}
        onRunAnnotate={() => {}}
        onOpenSettings={() => {}}
        onOpenFileDiff={(base, target, file) => onOpenFileDiff?.(base, target, file)}
        onBackToLiveCompare={onClose}
        onBackToTree={onClose}
      />
    </div>
  );
};

/**
 * 全局全屏验收视图弹窗（挂载于 App 根节点，避免 z-index / 滤镜层叠干扰）
 */
export const VerificationModal: React.FC = () => {
  const verificationTaskId = useTaskStore((s) => s.verificationTaskId);
  const tasks = useTaskStore((s) => s.tasks);
  const closeVerificationView = useTaskStore((s) => s.closeVerificationView);
  const openFileDiff = useDiffStore((s) => s.openFileDiff);

  const task = verificationTaskId ? tasks.find((t) => t.id === verificationTaskId) ?? null : null;

  useEffect(() => {
    if (!task) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeVerificationView();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [task, closeVerificationView]);

  if (!task) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`视觉验收视图：${task.title}`}
      className="fixed inset-0 z-50 flex flex-col"
      style={{ background: 'var(--bg)' }}
    >
      <div
        className="h-11 px-4 flex items-center justify-between shrink-0"
        style={{ borderBottom: '1px solid var(--hair)', background: 'var(--surface)' }}
      >
        <div className="flex items-center gap-2 text-xs min-w-0">
          <span className="caps" style={{ color: 'var(--accent)' }}>
            VERIFICATION INSPECTOR
          </span>
          <span className="mono truncate" style={{ color: 'var(--muted)' }}>
            #{task.id} · {task.title}
          </span>
        </div>
        <button
          type="button"
          onClick={closeVerificationView}
          aria-label="关闭验收视图"
          className="p-1 opacity-70 hover:opacity-100"
        >
          <X size={16} />
        </button>
      </div>

      <VerificationView
        task={task}
        onClose={closeVerificationView}
        onOpenFileDiff={(base, target, file) => void openFileDiff(base, target, file)}
      />
    </div>
  );
};
