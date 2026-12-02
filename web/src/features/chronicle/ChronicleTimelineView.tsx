import React from 'react';
import type { ChronicleNode, ChroniclePhase } from '../../types';
import {
  IMPACT_META,
  STATUS_META,
  formatChronicleDate,
  formatOriginBadgeText,
  formatShortDate,
  hasRecordedNodeRequirement,
  resolveOriginTone,
} from './chronicleMeta';

interface ChronicleTimelineViewProps {
  phases: ChroniclePhase[];
  nodes: ChronicleNode[];
  selectedNodeId: string | null;
  showPhaseSummary?: boolean;
  onSelectNode: (nodeId: string) => void;
}

export const ChronicleTimelineView: React.FC<ChronicleTimelineViewProps> = ({
  phases,
  nodes,
  selectedNodeId,
  showPhaseSummary = true,
  onSelectNode,
}) => {
  const orderedPhases = [...phases].sort((a, b) => a.order - b.order);
  const knownPhaseIds = new Set(orderedPhases.map((p) => p.id));
  const grouped: Array<{ phase: ChroniclePhase; items: ChronicleNode[] }> = [];

  for (const phase of orderedPhases) {
    const items = nodes
      .filter((n) => n.phaseId === phase.id)
      .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    if (items.length > 0) grouped.push({ phase, items });
  }

  const orphans = nodes.filter((n) => !knownPhaseIds.has(n.phaseId));
  if (orphans.length > 0) {
    grouped.push({
      phase: {
        id: '__other__',
        order: orderedPhases.length + 1,
        title: '其他演进记录',
        goal: '未归入阶段的提交与任务',
        summary: '',
        nodeIds: orphans.map((n) => n.id),
      },
      items: orphans,
    });
  }

  return (
    <div className="bl-ch-timeline-wrap" data-testid="chronicle-timeline-view">
      <div className="bl-ch-timeline-inner">
        {grouped.map(({ phase, items }, phaseIdx) => {
          const spanLabel =
            phase.startAt && phase.endAt
              ? `${formatShortDate(phase.startAt)} — ${formatShortDate(phase.endAt)}`
              : formatShortDate(phase.startAt || phase.endAt);

          return (
            <section
              key={phase.id}
              className="bl-ch-tl-phase"
              data-timeline-phase={phase.id}
            >
              <header className="bl-ch-tl-phase-head">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex items-baseline gap-2.5 min-w-0">
                    <span className="bl-ch-phase-ord mono">
                      STAGE {String(phase.order || phaseIdx + 1).padStart(2, '0')}
                    </span>
                    <h2 className="text-[17px] font-semibold tracking-tight">{phase.title}</h2>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] mono" style={{ color: 'var(--faint)' }}>
                    {spanLabel && <span>{spanLabel}</span>}
                    <span>{items.length} 个迭代节点</span>
                  </div>
                </div>
                {phase.goal && (
                  <p className="text-[12.5px] font-medium mt-1.5" style={{ color: 'var(--ink)' }}>
                    阶段目标：{phase.goal}
                  </p>
                )}
                {showPhaseSummary && phase.summary?.trim() && (
                  <p
                    className="bl-ch-tl-phase-summary mt-1.5"
                    data-testid="chronicle-phase-summary"
                  >
                    <span className="bl-ch-phase-summary-spark" aria-hidden="true">✦</span>
                    <span>{phase.summary.trim()}</span>
                  </p>
                )}
              </header>

              <ol className="bl-ch-tl-list">
                {items.map((node) => {
                  const selected = selectedNodeId === node.id;
                  const originTone = resolveOriginTone(node.origin);
                  const statusMeta = STATUS_META[node.status];
                  const impactMeta = IMPACT_META[node.impactCategory];
                  const recordedReq = hasRecordedNodeRequirement(node);
                  const branchMeta = node.branchMeta;
                  const reqMeta = node.requirementMeta;
                  const hasPromptTitle =
                    recordedReq &&
                    Boolean(reqMeta) &&
                    node.origin.conversationSource !== 'git-inferred';
                  const cleanSubtitle = node.subtitle?.trim() || '';
                  const fullPromptText =
                    reqMeta?.userPrompt?.trim() || node.requirementOrigin?.trim() || node.title;
                  const hasDistinctRawTitle = Boolean(
                    node.rawTitle && node.rawTitle.trim() && node.rawTitle.trim() !== node.title.trim(),
                  );

                  return (
                    <li key={node.id} className="bl-ch-tl-item">
                      <span
                        className="bl-ch-tl-dot"
                        data-status={node.status}
                        data-selected={selected ? 'true' : 'false'}
                        aria-hidden="true"
                      />
                      <article
                        className="bl-ch-tl-card"
                        data-selected={selected ? 'true' : 'false'}
                        data-timeline-node-id={node.id}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            {reqMeta && (
                              <span className="bl-ch-turn-badge mono">#{reqMeta.turnIndex}</span>
                            )}
                            <span
                              className="bl-ch-badge"
                              data-tone={originTone}
                              data-conversation-source={node.origin.conversationSource || undefined}
                            >
                              {formatOriginBadgeText(node.origin)}
                            </span>
                            {node.origin.stale && (
                              <span
                                className="bl-ch-badge"
                                data-tone="stale"
                                data-stale-badge="true"
                              >
                                旧提交
                              </span>
                            )}
                            <span className="bl-ch-status" data-tone={statusMeta.tone}>
                              {statusMeta.label}
                            </span>
                            <span className="bl-ch-impact" data-impact={impactMeta.tone}>
                              {impactMeta.label}
                            </span>
                          </div>
                          <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>
                            {formatChronicleDate(node.timestamp)}
                          </span>
                        </div>

                        <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
                          <h3
                            className="text-[14.5px] font-semibold leading-snug"
                            title={
                              hasPromptTitle
                                ? fullPromptText
                                : hasDistinctRawTitle
                                  ? `原始标题：${node.rawTitle}`
                                  : node.title
                            }
                          >
                            {node.title}
                          </h3>
                          <span
                            className="mono text-[11px]"
                            style={{ color: 'var(--faint)' }}
                            title={hasDistinctRawTitle ? `原始标题：${node.rawTitle}` : undefined}
                          >
                            {node.ref} · {node.shortSha || '无提交坐标'}
                            {branchMeta && branchMeta.commitCount > 0
                              ? ` · ${branchMeta.commitCount} 次提交`
                              : reqMeta && reqMeta.linkedCommitCount > 0
                                ? ` · 关联 ${reqMeta.linkedCommitCount} 提交`
                                : ''}
                          </span>
                        </div>

                        {cleanSubtitle && (
                          <p
                            className="bl-ch-tl-subtitle mt-1"
                            data-testid="chronicle-timeline-subtitle"
                            title={cleanSubtitle}
                          >
                            <span className="bl-ch-subtitle-prefix">做了 · </span>
                            <span>{cleanSubtitle}</span>
                          </p>
                        )}

                        {recordedReq && !hasPromptTitle && (
                          <div className="bl-ch-tl-origin mt-2">
                            <span className="bl-ch-origin-prefix">需求由来</span>
                            <span>{reqMeta?.userPrompt?.trim() || node.requirementOrigin}</span>
                          </div>
                        )}

                        <p className="text-[12.5px] leading-relaxed mt-2" style={{ color: 'var(--ink)' }}>
                          {node.summary}
                        </p>

                        {node.improvements.length > 0 && (
                          <ul className="bl-ch-tl-bullets mt-2">
                            {node.improvements.slice(0, 4).map((imp, idx) => (
                              <li key={idx}>{imp}</li>
                            ))}
                          </ul>
                        )}

                        <div className="mt-3 pt-2 flex flex-wrap items-center justify-between gap-2" style={{ borderTop: '1px solid var(--hair)' }}>
                          <div className="flex flex-wrap items-center gap-3 text-[11px] mono" style={{ color: 'var(--faint)' }}>
                            <span>变动 {node.evidence.changedFilesCount} 个文件</span>
                            {branchMeta?.absorbedTrunkCommits && branchMeta.absorbedTrunkCommits > 0 && (
                              <span>含 {branchMeta.absorbedTrunkCommits} 历史提交</span>
                            )}
                            {node.mergedIntoRef && <span>合入 → {node.mergedIntoRef}</span>}
                          </div>
                          <button
                            type="button"
                            onClick={() => onSelectNode(node.id)}
                            className="sheet-link text-[12px]"
                          >
                            查看溯源详情 →
                          </button>
                        </div>
                      </article>
                    </li>
                  );
                })}
              </ol>
            </section>
          );
        })}
      </div>
    </div>
  );
};
