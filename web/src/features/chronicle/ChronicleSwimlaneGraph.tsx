import React, { useMemo } from 'react';
import type { ChronicleEdge, ChronicleNode, ChroniclePhase } from '../../types';
import {
  IMPACT_META,
  ORIGIN_META,
  STATUS_META,
  SWIMLANE_LEFT_RAIL,
  SWIMLANE_NODE_H,
  SWIMLANE_NODE_W,
  SWIMLANE_PHASE_HEADER_H,
  SWIMLANE_ROW_GAP,
  computeConnectedLineage,
  computeSwimlaneLayout,
  formatOriginBadgeText,
  formatShortDate,
} from './chronicleMeta';

interface ChronicleSwimlaneGraphProps {
  baseBranch: string;
  phases: ChroniclePhase[];
  nodes: ChronicleNode[];
  edges: ChronicleEdge[];
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
}

export const ChronicleSwimlaneGraph: React.FC<ChronicleSwimlaneGraphProps> = ({
  baseBranch,
  phases,
  nodes,
  edges,
  selectedNodeId,
  onSelectNode,
}) => {
  const layout = useMemo(
    () => computeSwimlaneLayout(phases, nodes, edges, baseBranch),
    [phases, nodes, edges, baseBranch],
  );

  const lineage = useMemo(
    () =>
      computeConnectedLineage(
        selectedNodeId,
        layout.edges.map((item) => item.edge),
      ),
    [selectedNodeId, layout.edges],
  );

  const hasSelection = Boolean(selectedNodeId);

  return (
    <div className="bl-ch-canvas-wrap" data-testid="chronicle-swimlane-view">
      <div
        className="bl-ch-canvas-stage"
        style={{ width: `${layout.width}px`, height: `${layout.height}px` }}
      >
        {/* 左侧泳道标尺 */}
        <div
          className="bl-ch-lane-rail"
          style={{ width: `${SWIMLANE_LEFT_RAIL - 10}px`, height: `${layout.height}px` }}
          aria-hidden="true"
        >
          {layout.laneLabels.map((label, idx) => {
            const top = SWIMLANE_PHASE_HEADER_H + 20 + idx * (SWIMLANE_NODE_H + SWIMLANE_ROW_GAP);
            return (
              <div
                key={label}
                className="bl-ch-lane-label"
                data-trunk={idx === 0 ? 'true' : 'false'}
                style={{ top: `${top + SWIMLANE_NODE_H / 2 - 14}px` }}
                title={label}
              >
                <span className="bl-ch-lane-dot" />
                <span className="truncate">{label}</span>
              </div>
            );
          })}
        </div>

        {/* 阶段头卡片（按阶段列对齐） */}
        {layout.phaseBands.map((band, idx) => (
          <div
            key={band.phase.id}
            className="bl-ch-phase-head"
            style={{ left: `${band.x}px`, width: `${band.width}px` }}
            data-phase-band={band.phase.id}
          >
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="bl-ch-phase-ord mono">
                  {String(band.phase.order || idx + 1).padStart(2, '0')}
                </span>
                <span className="bl-ch-phase-title truncate" title={band.phase.title}>
                  {band.phase.title}
                </span>
              </div>
              <span className="bl-ch-phase-count mono shrink-0">{band.nodeCount} 节点</span>
            </div>
            {band.phase.goal && (
              <p className="bl-ch-phase-goal truncate" title={band.phase.goal}>
                {band.phase.goal}
              </p>
            )}
          </div>
        ))}

        {/* SVG 背景带、泳道导轨与拓扑贝塞尔连线 */}
        <svg
          className="bl-ch-svg"
          data-testid="chronicle-swimlane-svg"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          aria-label="软件开发历程演进泳道图"
        >
          <defs>
            <marker
              id="bl-ch-arrow-trunk"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 2 L 9 5 L 1 8 z" fill="currentColor" />
            </marker>
            <marker
              id="bl-ch-arrow-accent"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 2 L 9 5 L 1 8 z" fill="var(--accent)" />
            </marker>
          </defs>

          {/* 阶段列背景带 */}
          {layout.phaseBands.map((band, idx) => (
            <rect
              key={`band-${band.phase.id}`}
              x={band.x}
              y={SWIMLANE_PHASE_HEADER_H + 6}
              width={band.width}
              height={layout.height - SWIMLANE_PHASE_HEADER_H - 18}
              rx={14}
              className="bl-ch-svg-phase-band"
              data-alt={idx % 2 === 1 ? 'true' : 'false'}
            />
          ))}

          {/* 水平泳道导轨线 */}
          {Array.from({ length: layout.laneCount }, (_, idx) => {
            const y =
              SWIMLANE_PHASE_HEADER_H +
              20 +
              idx * (SWIMLANE_NODE_H + SWIMLANE_ROW_GAP) +
              SWIMLANE_NODE_H / 2;
            return (
              <line
                key={`guide-${idx}`}
                x1={SWIMLANE_LEFT_RAIL}
                y1={y}
                x2={layout.width - 20}
                y2={y}
                className="bl-ch-svg-lane-guide"
                data-trunk={idx === 0 ? 'true' : 'false'}
              />
            );
          })}

          {/* 拓扑连线（trunk / fork / merge） */}
          {layout.edges.map(({ edge, path, from, to }) => {
            const highlighted = lineage.edgeIds.has(edge.id);
            const dimmed = hasSelection && !highlighted;
            const useAccentMarker = highlighted || edge.kind === 'merge';
            return (
              <g
                key={edge.id}
                className="bl-ch-svg-edge-group"
                data-edge-kind={edge.kind}
                data-highlighted={highlighted ? 'true' : 'false'}
                data-dimmed={dimmed ? 'true' : 'false'}
              >
                <path
                  d={path}
                  fill="none"
                  className="bl-ch-svg-edge"
                  markerEnd={
                    useAccentMarker ? 'url(#bl-ch-arrow-accent)' : 'url(#bl-ch-arrow-trunk)'
                  }
                />
                {edge.kind === 'fork' && (
                  <circle
                    cx={from.x + SWIMLANE_NODE_W}
                    cy={from.cy}
                    r={highlighted ? 4 : 3}
                    className="bl-ch-svg-anchor"
                  />
                )}
                {edge.kind === 'merge' && (
                  <circle
                    cx={to.x}
                    cy={to.cy}
                    r={highlighted ? 4.2 : 3.2}
                    className="bl-ch-svg-anchor bl-ch-svg-anchor-merge"
                  />
                )}
              </g>
            );
          })}
        </svg>

        {/* 节点交互卡片层 */}
        {layout.nodes.map(({ node, x, y }) => {
          const selected = selectedNodeId === node.id;
          const related = !hasSelection || lineage.nodeIds.has(node.id);
          const originMeta = ORIGIN_META[node.origin.kind];
          const statusMeta = STATUS_META[node.status];
          const impactMeta = IMPACT_META[node.impactCategory];

          return (
            <button
              key={node.id}
              type="button"
              data-chronicle-node-id={node.id}
              data-selected={selected ? 'true' : 'false'}
              data-dimmed={related ? 'false' : 'true'}
              data-status={node.status}
              data-origin-tone={originMeta.tone}
              aria-pressed={selected}
              onClick={() => onSelectNode(node.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectNode(node.id);
                }
              }}
              className="bl-ch-node-card"
              style={{
                left: `${x}px`,
                top: `${y}px`,
                width: `${SWIMLANE_NODE_W}px`,
                height: `${SWIMLANE_NODE_H}px`,
              }}
            >
              {/* 行 1：来源徽标 + 旧提交提示 + 状态 */}
              <div className="flex items-center justify-between gap-1.5 w-full min-w-0 shrink-0">
                <div className="flex items-center gap-1 min-w-0 flex-1">
                  <span
                    className="bl-ch-badge bl-ch-badge-clip"
                    data-tone={originMeta.tone}
                    title={formatOriginBadgeText(node.origin)}
                  >
                    <span className="truncate block">{formatOriginBadgeText(node.origin)}</span>
                  </span>
                  {node.origin.stale && (
                    <span
                      className="bl-ch-badge shrink-0"
                      data-tone="stale"
                      data-stale-badge="true"
                      title="该 Agent 说明基于旧提交生成"
                    >
                      旧提交
                    </span>
                  )}
                </div>
                <span className="bl-ch-status shrink-0" data-tone={statusMeta.tone}>
                  {statusMeta.label}
                </span>
              </div>

              {/* 行 2：标题与 Git 引用 */}
              <div className="w-full min-w-0 text-left">
                <div className="bl-ch-node-title truncate" title={node.title}>
                  {node.title}
                </div>
                <div className="bl-ch-node-ref mono truncate">
                  <span>{node.ref}</span>
                  <span className="mx-1 opacity-45">·</span>
                  <span>{node.shortSha || '无提交'}</span>
                </div>
              </div>

              {/* 行 3：需求由来摘要 */}
              <p className="bl-ch-node-origin" title={node.requirementOrigin}>
                <span className="bl-ch-origin-prefix">由来</span>
                <span>{node.requirementOrigin}</span>
              </p>

              {/* 行 4：前后端分类 + 文件数 + 日期 */}
              <div className="flex items-center justify-between gap-2 w-full mt-auto pt-1 text-[11px]">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="bl-ch-impact" data-impact={impactMeta.tone}>
                    {impactMeta.label}
                  </span>
                  <span className="mono" style={{ color: 'var(--faint)' }}>
                    {node.evidence.changedFilesCount} 文件
                  </span>
                </div>
                <span className="mono shrink-0" style={{ color: 'var(--faint)' }}>
                  {formatShortDate(node.timestamp)}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* 图例栏 */}
      <div className="bl-ch-legend">
        <span className="bl-ch-legend-item">
          <span className="bl-ch-legend-line bl-ch-legend-trunk" />
          主干演进
        </span>
        <span className="bl-ch-legend-item">
          <span className="bl-ch-legend-line bl-ch-legend-fork" />
          分支分叉
        </span>
        <span className="bl-ch-legend-item">
          <span className="bl-ch-legend-line bl-ch-legend-merge" />
          合入 / 采纳回流
        </span>
        <span className="ml-auto text-[11px]" style={{ color: 'var(--faint)' }}>
          点击任意节点高亮上下游脉络并在右侧展开全程溯源抽屉
        </span>
      </div>
    </div>
  );
};
