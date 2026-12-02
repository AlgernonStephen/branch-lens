import React, { useEffect, useMemo, useState } from 'react';
import { Flame, GitCompare } from 'lucide-react';
import { normalizeVerification, type AgentTask } from '../../types';
import { LiquidSelect } from '../../ui/LiquidSelect';
import { getAgentMeta } from '../../ui/taskAgentsMeta';
import { getTaskStatusMeta } from './taskStatusMeta';

export interface RaceComparisonStripProps {
  attempts: AgentTask[];
  selectedTaskId: string;
  onSelectTask: (taskId: string) => void;
  onCompareAttempts: (branchA: string, branchB: string) => void;
}

export function formatRaceLabel(task: AgentTask, fallbackIndex: number): string {
  if (task.raceLabel?.trim()) return task.raceLabel.trim();
  const idx = typeof task.raceIndex === 'number' ? task.raceIndex : fallbackIndex;
  return `方案 ${String.fromCharCode(65 + idx)}`;
}

function verificationBadgeText(task: AgentTask): { text: string; tone: 'success' | 'danger' | 'neutral' } | null {
  const v = normalizeVerification(task.verification);
  if (!v) return null;
  if (v.skipped) return { text: '跳过验收', tone: 'neutral' };
  if (v.passed === true) return { text: '验收通过', tone: 'success' };
  if (v.passed === false) return { text: '未通过', tone: 'danger' };
  return { text: '待判定', tone: 'neutral' };
}

export const RaceComparisonStrip: React.FC<RaceComparisonStripProps> = ({
  attempts,
  selectedTaskId,
  onSelectTask,
  onCompareAttempts,
}) => {
  const sorted = useMemo(
    () =>
      [...attempts].sort(
        (a, b) => (a.raceIndex ?? 0) - (b.raceIndex ?? 0) || a.id.localeCompare(b.id),
      ),
    [attempts],
  );

  const comparable = useMemo(
    () => sorted.filter((t) => t.status === 'done' && Boolean(t.taskBranch)),
    [sorted],
  );

  const [pairAId, setPairAId] = useState('');
  const [pairBId, setPairBId] = useState('');

  useEffect(() => {
    if (comparable.length < 2) {
      setPairAId('');
      setPairBId('');
      return;
    }
    const preferredA = comparable.some((t) => t.id === selectedTaskId)
      ? selectedTaskId
      : comparable[0].id;
    const preferredB = comparable.find((t) => t.id !== preferredA)?.id ?? comparable[1].id;
    setPairAId((prev) => (comparable.some((t) => t.id === prev) ? prev : preferredA));
    setPairBId((prev) =>
      comparable.some((t) => t.id === prev) && prev !== preferredA ? prev : preferredB,
    );
  }, [comparable, selectedTaskId]);

  if (sorted.length === 0) return null;

  const hasMultiAgents =
    new Set(sorted.map((t) => getAgentMeta(t.agent).id)).size > 1;

  const taskA = comparable.find((t) => t.id === pairAId) ?? comparable[0];
  const taskB =
    comparable.find((t) => t.id === pairBId && t.id !== taskA?.id) ??
    comparable.find((t) => t.id !== taskA?.id);

  return (
    <section
      aria-label="多方案赛马对比条"
      data-race-strip={sorted[0].raceId}
      className="bl-race-strip p-3 space-y-2.5 text-xs"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5">
          <Flame size={13} style={{ color: 'var(--accent)' }} />
          <span className="caps" style={{ color: 'var(--accent)' }}>
            {hasMultiAgents ? '跨 Agent 赛马对比' : '多方案赛马对比'}
          </span>
          <span className="mono text-[10.5px]" style={{ color: 'var(--muted)' }}>
            {sorted.length} 路
          </span>
        </div>

        {comparable.length >= 2 && taskA && taskB && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {comparable.length >= 3 && (
              <>
                <LiquidSelect
                  ariaLabel="对比方案 A"
                  size="xs"
                  minMenuWidth={128}
                  value={taskA.id}
                  options={comparable.map((t, idx) => {
                    const label = formatRaceLabel(t, idx);
                    return {
                      value: t.id,
                      label: hasMultiAgents
                        ? `${label} (${getAgentMeta(t.agent).shortLabel})`
                        : label,
                    };
                  })}
                  onChange={(nextA) => {
                    setPairAId(nextA);
                    if (nextA === pairBId) {
                      const fallback = comparable.find((t) => t.id !== nextA);
                      if (fallback) setPairBId(fallback.id);
                    }
                  }}
                />
                <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
                  vs
                </span>
                <LiquidSelect
                  ariaLabel="对比方案 B"
                  size="xs"
                  minMenuWidth={128}
                  value={taskB.id}
                  options={comparable
                    .filter((t) => t.id !== taskA.id)
                    .map((t, idx) => {
                      const label = formatRaceLabel(t, idx);
                      return {
                        value: t.id,
                        label: hasMultiAgents
                          ? `${label} (${getAgentMeta(t.agent).shortLabel})`
                          : label,
                      };
                    })}
                  onChange={setPairBId}
                />
              </>
            )}
            <button
              type="button"
              onClick={() => onCompareAttempts(taskA.taskBranch, taskB.taskBranch)}
              className="sheet-btn sheet-btn-primary"
              style={{ height: 26, padding: '0 10px', fontSize: 11 }}
              title={`在对比舞台并排比较 ${taskA.taskBranch} 与 ${taskB.taskBranch}`}
            >
              <GitCompare size={11} />
              <span>对比两方案</span>
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        {sorted.map((attempt, idx) => {
          const active = attempt.id === selectedTaskId;
          const statusMeta = getTaskStatusMeta(attempt.status);
          const agentMeta = getAgentMeta(attempt.agent);
          const verifyBadge = verificationBadgeText(attempt);
          const filesCount = attempt.changedFiles?.length ?? 0;

          return (
            <button
              key={attempt.id}
              type="button"
              data-race-compare-card={attempt.id}
              data-race-agent={agentMeta.id}
              data-active={active ? 'true' : undefined}
              onClick={() => onSelectTask(attempt.id)}
              className="bl-race-card text-left p-2 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-1.5 min-w-0">
                <span
                  className="font-semibold text-[11.5px] truncate"
                  style={{ color: active ? 'var(--accent)' : 'var(--ink)' }}
                >
                  {formatRaceLabel(attempt, idx)}
                </span>
                <span
                  className="bl-task-badge mono shrink-0"
                  data-tone={statusMeta.tone}
                  data-task-status={attempt.status}
                >
                  {statusMeta.label}
                </span>
              </div>

              <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                <span
                  className="bl-agent-pill-badge mono"
                  data-race-agent-badge={agentMeta.id}
                  title={`执行 Agent：${agentMeta.label}`}
                >
                  <span
                    className="bl-agent-dot"
                    style={{ background: agentMeta.colorToken }}
                  />
                  <span>{agentMeta.shortLabel}</span>
                </span>
                {(attempt.modelOverride || attempt.reasoningEffortOverride) && (
                  <span className="mono text-[10px] truncate" style={{ color: 'var(--muted)' }}>
                    {[attempt.modelOverride, attempt.reasoningEffortOverride]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between gap-1.5 text-[10.5px] mono">
                <span style={{ color: 'var(--faint)' }}>
                  {filesCount > 0 ? `${filesCount} 文件` : '待产出'}
                </span>
                {verifyBadge && (
                  <span
                    style={{
                      color:
                        verifyBadge.tone === 'success'
                          ? 'var(--diff-add-ink)'
                          : verifyBadge.tone === 'danger'
                            ? 'var(--redline, var(--accent))'
                            : 'var(--muted)',
                    }}
                  >
                    {verifyBadge.text}
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};
