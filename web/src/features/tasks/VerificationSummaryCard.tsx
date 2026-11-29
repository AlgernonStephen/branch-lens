import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  History,
  SkipForward,
} from 'lucide-react';
import { normalizeVerification, type AgentTask } from '../../types';

export interface VerificationSummaryCardProps {
  task: AgentTask;
  onOpenFullView: (taskId: string) => void;
}

/**
 * 任务抽屉内的紧凑视觉验收卡片（轻量无 AiAnnotator 依赖，便于主包瘦身）：
 * 展示通过/不通过/跳过/历史状态、insideChanged/outsideChanged 像素统计、受影响其他路由，
 * 并提供一键打开完整验收视图（按需加载）的入口。
 */
export const VerificationSummaryCard: React.FC<VerificationSummaryCardProps> = ({
  task,
  onOpenFullView,
}) => {
  const verification = normalizeVerification(task.verification);
  if (!verification) return null;

  const isLegacy = !!verification.legacy;
  const isSkipped = !!verification.skipped;
  const isPassed = verification.passed === true;
  const isFailed = verification.passed === false;

  const targetCount = task.context?.regions?.length ?? 0;
  const hitCount = verification.hitRegions.length;
  const sideEffectCount = verification.sideEffects.length;
  const otherRoutes = (verification.otherRouteEffects ?? []).filter(
    (r) => typeof r.totalDiffRatio === 'number' && r.totalDiffRatio >= 0.0001,
  );

  const dangerInk = 'var(--diff-del-ink, var(--redline, #ef4444))';

  const toneColor = isLegacy
    ? 'var(--muted)'
    : isSkipped
      ? '#d97706'
      : isPassed
        ? '#16a34a'
        : dangerInk;

  const statusLabel = isLegacy
    ? '历史数据，无法判定'
    : isSkipped
      ? '视觉验收已跳过'
      : isPassed
        ? '视觉验收通过'
        : isFailed
          ? '视觉验收未通过'
          : '历史数据，无法判定';

  return (
    <div
      data-verification-summary={task.id}
      data-verification-state={
        isLegacy ? 'legacy' : isSkipped ? 'skipped' : isPassed ? 'passed' : 'failed'
      }
      className="bl-verify-card p-2.5 space-y-2 text-[11.5px]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold" style={{ color: toneColor }}>
          {isLegacy ? (
            <History size={13} className="shrink-0" />
          ) : isSkipped ? (
            <SkipForward size={13} className="shrink-0" />
          ) : isPassed ? (
            <CheckCircle2 size={13} className="shrink-0" />
          ) : (
            <AlertTriangle size={13} className="shrink-0" />
          )}
          <span>{statusLabel}</span>
        </div>

        {verification.annotation && (
          <button
            type="button"
            onClick={() => onOpenFullView(task.id)}
            className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline underline-offset-2 shrink-0"
            style={{ color: 'var(--accent)' }}
          >
            <Eye size={12} />
            <span>查看验收视图</span>
          </button>
        )}
      </div>

      {/* 跳过原因 */}
      {isSkipped && (
        <div className="break-words leading-relaxed" style={{ color: 'var(--muted)' }}>
          {verification.reason || verification.note || '已跳过视觉验收'}
        </div>
      )}

      {/* 历史数据提示 */}
      {isLegacy && (
        <div className="break-words leading-relaxed" style={{ color: 'var(--muted)' }}>
          {verification.note || '旧版视觉批注记录，缺少逐像素验收结果。'}
        </div>
      )}

      {/* 逐像素统计（insideChanged / outsideChanged） */}
      {!isSkipped && !isLegacy && (
        <>
          <div className="grid grid-cols-2 gap-1.5 mono text-[10.5px]">
            <div
              className="px-2 py-1.5 rounded"
              style={{ background: 'var(--bg)', border: '1px solid var(--hair)' }}
            >
              <span style={{ color: 'var(--faint)' }}>目标区内变化：</span>
              <strong style={{ color: '#16a34a' }}>
                {verification.insideChanged !== undefined ? `${verification.insideChanged} px` : '—'}
              </strong>
              {typeof verification.hitRate === 'number' && (
                <span className="ml-1" style={{ color: 'var(--muted)' }}>
                  ({(verification.hitRate * 100).toFixed(1)}%)
                </span>
              )}
            </div>
            <div
              className="px-2 py-1.5 rounded"
              style={{ background: 'var(--bg)', border: '1px solid var(--hair)' }}
            >
              <span style={{ color: 'var(--faint)' }}>区域外变化：</span>
              <strong style={{ color: isFailed ? dangerInk : 'var(--ink)' }}>
                {verification.outsideChanged !== undefined
                  ? `${verification.outsideChanged} px`
                  : '—'}
              </strong>
              {typeof verification.outsideRatio === 'number' && (
                <span className="ml-1" style={{ color: 'var(--muted)' }}>
                  ({(verification.outsideRatio * 100).toFixed(2)}%)
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3 text-[11px] mono flex-wrap" style={{ color: 'var(--muted)' }}>
            <span>
              命中区域：{hitCount}/{targetCount || hitCount}
            </span>
            <span style={{ color: sideEffectCount > 0 ? dangerInk : 'var(--muted)' }}>
              副作用区域：{sideEffectCount}
            </span>
          </div>

          {verification.note && (
            <div className="break-words leading-relaxed" style={{ color: 'var(--muted)' }}>
              {verification.note}
            </div>
          )}
        </>
      )}

      {/* 受影响的其他路由 */}
      {otherRoutes.length > 0 && (
        <div
          className="pt-1.5 space-y-1"
          style={{ borderTop: '1px dashed var(--hair)' }}
        >
          <div className="text-[10.5px] font-medium" style={{ color: dangerInk }}>
            受影响的其他路由（{otherRoutes.length}）：
          </div>
          <div className="flex flex-wrap gap-1">
            {otherRoutes.map((r) => (
              <span
                key={r.route}
                className="mono text-[10.5px] px-1.5 py-0.5 rounded"
                style={{
                  background: `color-mix(in srgb, ${dangerInk} 10%, transparent)`,
                  border: `1px dashed color-mix(in srgb, ${dangerInk} 50%, transparent)`,
                  color: dangerInk,
                }}
              >
                {r.route} ({(r.totalDiffRatio * 100).toFixed(2)}%)
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
