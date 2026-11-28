import React, { useMemo, useRef } from 'react';
import type { ChronicleEdge, ChronicleNode, ChroniclePhase } from '../../types';
import { worldBounds, type CameraState } from './canvas/camera';
import { connectorPath } from './canvas/edges';
import type { Point } from './canvas/regionIndex';
import { planCanvasRegion } from './canvas/regionPlan';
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
  type ChronicleFilters,
} from './chronicleMeta';
import { useCanvasCamera } from './useCanvasCamera';

export interface ChronicleSwimlaneGraphProps {
  baseBranch: string;
  phases: ChroniclePhase[];
  nodes: ChronicleNode[];
  edges: ChronicleEdge[];
  filters?: ChronicleFilters;
  selectedNodeId: string | null;
  focusedNodeId?: string | null;
  trunkCollapseEnabled?: boolean;
  expandedTrunkSegmentIds?: ReadonlySet<string>;
  collapsedBranchIds?: ReadonlySet<string>;
  lockedPositions?: Readonly<Record<string, Point>>;
  savedCamera?: CameraState | null;
  cameraInitialized?: boolean;
  arrangeSeq?: number;
  onSelectNode: (nodeId: string) => void;
  onFocusNode?: (nodeId: string | null) => void;
  onToggleCollapseBranch?: (nodeId: string) => void;
  onExpandTrunkSegment?: (segmentId: string) => void;
  onPersistCamera?: (camera: CameraState, initialized?: boolean) => void;
  onCommitCardDrag?: (nodeId: string, position: Point) => void;
}

const EMPTY_SET = new Set<string>();
const EMPTY_POSITIONS: Record<string, Point> = {};

export const ChronicleSwimlaneGraph: React.FC<ChronicleSwimlaneGraphProps> = ({
  baseBranch,
  phases,
  nodes,
  edges,
  filters,
  selectedNodeId,
  focusedNodeId = null,
  trunkCollapseEnabled = false,
  expandedTrunkSegmentIds = EMPTY_SET,
  collapsedBranchIds = EMPTY_SET,
  lockedPositions = EMPTY_POSITIONS,
  savedCamera = null,
  cameraInitialized = false,
  arrangeSeq = 0,
  onSelectNode,
  onFocusNode,
  onToggleCollapseBranch,
  onExpandTrunkSegment,
  onPersistCamera,
  onCommitCardDrag,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const layout = useMemo(
    () =>
      computeSwimlaneLayout(phases, nodes, edges, baseBranch, {
        filters,
        focusedNodeId,
        trunkCollapseEnabled,
        expandedTrunkSegmentIds,
        collapsedBranchIds,
        lockedPositions,
      }),
    [
      phases,
      nodes,
      edges,
      baseBranch,
      filters,
      focusedNodeId,
      trunkCollapseEnabled,
      expandedTrunkSegmentIds,
      collapsedBranchIds,
      lockedPositions,
    ],
  );

  const allCardRects = useMemo(
    () =>
      layout.nodes.map((ln) => ({
        id: ln.id,
        rect: { x: ln.x, y: ln.y, width: SWIMLANE_NODE_W, height: SWIMLANE_NODE_H },
      })),
    [layout.nodes],
  );

  const {
    camera,
    viewportSize,
    isPanning,
    spacePan,
    draggingNodeId,
    dragPosition,
    suppressClickRef,
    zoomIn,
    zoomOut,
    resetZoom100,
    fitAll,
    fitSelected,
    centerCurrent,
    beginCardPointerDown,
  } = useCanvasCamera({
    viewportRef,
    stageRef,
    savedCamera,
    cameraInitialized,
    arrangeSeq,
    allCardRects,
    selectedNodeId,
    onPersistCamera: onPersistCamera ?? (() => {}),
    onCommitCardDrag: onCommitCardDrag ?? (() => {}),
  });

  const lineage = useMemo(
    () =>
      computeConnectedLineage(
        selectedNodeId,
        layout.edges.map((item) => item.edge),
        layout.adjacency,
      ),
    [selectedNodeId, layout.edges, layout.adjacency],
  );

  const regionPlan = useMemo(() => {
    const wb = worldBounds(camera, viewportSize, 0) ?? {
      left: 0,
      right: layout.width,
      top: 0,
      bottom: layout.height,
    };
    return planCanvasRegion({
      index: layout.regionIndex,
      viewportBounds: wb,
      zoom: camera.zoom,
      cardWidth: SWIMLANE_NODE_W,
      cardHeight: SWIMLANE_NODE_H,
      edges: layout.edges,
      selectedId: selectedNodeId,
      revision: `${layout.nodes.length}:${layout.edges.length}:${focusedNodeId ?? ''}`,
    });
  }, [camera, viewportSize, layout, selectedNodeId, focusedNodeId]);

  const hasSelection = Boolean(selectedNodeId);
  const zoomPct = Math.round(camera.zoom * 100);

  if (layout.nodes.length === 0) {
    return (
      <div
        className="bl-ch-canvas-wrap flex items-center justify-center p-10 text-center"
        data-testid="chronicle-swimlane-view"
      >
        <div className="space-y-2">
          <div className="text-[14px] font-medium">当前视图范围内暂无可展示的节点</div>
          <div className="text-[12px]" style={{ color: 'var(--muted)' }}>
            尝试调整筛选条件或退出当前聚焦范围。
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="bl-ch-canvas-wrap"
      data-testid="chronicle-swimlane-view"
      data-overview={regionPlan.overview ? 'true' : 'false'}
    >
      <div
        ref={viewportRef}
        tabIndex={0}
        role="region"
        aria-label="软件开发历程交互式画布"
        data-testid="chronicle-canvas-viewport"
        data-panning={isPanning ? 'true' : 'false'}
        data-space-pan={spacePan ? 'true' : 'false'}
        data-dragging-card={draggingNodeId ? 'true' : 'false'}
        data-zoom={camera.zoom.toFixed(3)}
        data-overview={regionPlan.overview ? 'true' : 'false'}
        data-trunk-columns={layout.keptTrunkColumns}
        className="bl-ch-canvas-viewport"
      >
        <div
          ref={stageRef}
          className="bl-ch-canvas-stage"
          data-testid="chronicle-canvas-transform"
          style={{
            width: `${layout.width}px`,
            height: `${layout.height}px`,
            transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`,
            transformOrigin: '0 0',
          }}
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

          {/* 阶段头卡片 */}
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

          {/* SVG 背景带、泳道导轨与虚拟化拓扑贝塞尔连线 */}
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

            {/* 虚拟化拓扑连线（含正常边与虚线跨越边，上限 640 条） */}
            {regionPlan.mountedEdges.map((item) => {
              const { edge, from, to, spanning } = item;
              const highlighted = lineage.edgeIds.has(edge.id);
              const dimmed = hasSelection && !highlighted;
              const useAccentMarker = highlighted || edge.kind === 'merge';

              const fromPos =
                draggingNodeId === from.id && dragPosition ? dragPosition : from.position;
              const toPos = draggingNodeId === to.id && dragPosition ? dragPosition : to.position;
              const d =
                draggingNodeId === from.id || draggingNodeId === to.id
                  ? connectorPath(fromPos, toPos, SWIMLANE_NODE_W, SWIMLANE_NODE_H)
                  : item.path;

              return (
                <g
                  key={edge.id}
                  className="bl-ch-svg-edge-group"
                  data-edge-kind={edge.kind}
                  data-spanning={spanning ? 'true' : 'false'}
                  data-highlighted={highlighted ? 'true' : 'false'}
                  data-dimmed={dimmed ? 'true' : 'false'}
                >
                  <path
                    d={d}
                    fill="none"
                    className="bl-ch-svg-edge"
                    markerEnd={
                      useAccentMarker ? 'url(#bl-ch-arrow-accent)' : 'url(#bl-ch-arrow-trunk)'
                    }
                  />
                  {edge.kind === 'fork' && !spanning && (
                    <circle
                      cx={fromPos.x + SWIMLANE_NODE_W}
                      cy={fromPos.y + SWIMLANE_NODE_H / 2}
                      r={highlighted ? 4 : 3}
                      className="bl-ch-svg-anchor"
                    />
                  )}
                  {edge.kind === 'merge' && !spanning && (
                    <circle
                      cx={toPos.x}
                      cy={toPos.y + SWIMLANE_NODE_H / 2}
                      r={highlighted ? 4.2 : 3.2}
                      className="bl-ch-svg-anchor bl-ch-svg-anchor-merge"
                    />
                  )}
                </g>
              );
            })}
          </svg>

          {/* 主干里程碑折叠段原位展开胶囊 */}
          {layout.collapsedSegments.map(({ segment, x, y }) => (
            <button
              key={segment.id}
              type="button"
              data-testid="chronicle-trunk-segment"
              data-segment-id={segment.id}
              onClick={(e) => {
                e.stopPropagation();
                onExpandTrunkSegment?.(segment.id);
              }}
              className="bl-ch-trunk-segment-pill"
              style={{ left: `${x}px`, top: `${y}px` }}
              title={`已折叠 ${segment.count} 个常规主干提交，点击原位展开`}
            >
              <span className="opacity-65">···</span>
              <span className="mono">{segment.count} 个提交</span>
            </button>
          ))}

          {/* 虚拟化节点交互卡片层（zoom >= 0.55 详情卡 <=80；zoom < 0.55 远景短卡 <=320） */}
          {regionPlan.mountedCards.map((ln) => {
            const { node } = ln;
            const isDraggingThis = draggingNodeId === node.id && dragPosition !== null;
            const posX = isDraggingThis ? dragPosition.x : ln.x;
            const posY = isDraggingThis ? dragPosition.y : ln.y;
            const selected = selectedNodeId === node.id;
            const related = !hasSelection || lineage.nodeIds.has(node.id);
            const originMeta = ORIGIN_META[node.origin.kind];
            const statusMeta = STATUS_META[node.status];
            const impactMeta = IMPACT_META[node.impactCategory];
            const childCount = layout.childCounts.get(node.id) ?? 0;
            const descendantCount = layout.descendantCounts.get(node.id) ?? 0;
            const isCollapsed = collapsedBranchIds.has(node.id);
            const isFocusedRoot = focusedNodeId === node.id;

            const handleCardClick = () => {
              if (suppressClickRef.current) return;
              onSelectNode(node.id);
            };

            if (regionPlan.overview) {
              return (
                <div
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  data-chronicle-node-id={node.id}
                  data-overview-card="true"
                  data-selected={selected ? 'true' : 'false'}
                  data-dimmed={related ? 'false' : 'true'}
                  data-status={node.status}
                  data-origin-tone={originMeta.tone}
                  data-dragging={isDraggingThis ? 'true' : 'false'}
                  aria-pressed={selected}
                  onPointerDown={(e) => beginCardPointerDown(e, node.id, ln.position)}
                  onClick={handleCardClick}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectNode(node.id);
                    }
                  }}
                  className="bl-ch-node-card bl-ch-node-card-overview"
                  style={{
                    left: `${posX}px`,
                    top: `${posY}px`,
                    width: `${SWIMLANE_NODE_W}px`,
                    height: `${SWIMLANE_NODE_H}px`,
                  }}
                >
                  <div className="flex items-center gap-2 w-full min-w-0">
                    <span className="bl-ch-overview-dot" data-tone={statusMeta.tone} />
                    <span className="bl-ch-node-title truncate flex-1 text-left" title={node.title}>
                      {node.title}
                    </span>
                    {isCollapsed && descendantCount > 0 && (
                      <span className="bl-ch-fold-count mono shrink-0">+{descendantCount}</span>
                    )}
                  </div>
                  <div className="bl-ch-node-ref mono truncate w-full text-left">
                    <span>{node.ref}</span>
                    <span className="mx-1 opacity-45">·</span>
                    <span>{node.shortSha || '无提交'}</span>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={node.id}
                role="button"
                tabIndex={0}
                data-chronicle-node-id={node.id}
                data-overview-card="false"
                data-selected={selected ? 'true' : 'false'}
                data-dimmed={related ? 'false' : 'true'}
                data-status={node.status}
                data-origin-tone={originMeta.tone}
                data-dragging={isDraggingThis ? 'true' : 'false'}
                data-locked={ln.positionLocked ? 'true' : 'false'}
                aria-pressed={selected}
                onPointerDown={(e) => beginCardPointerDown(e, node.id, ln.position)}
                onClick={handleCardClick}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectNode(node.id);
                  }
                }}
                className="bl-ch-node-card"
                style={{
                  left: `${posX}px`,
                  top: `${posY}px`,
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

                {/* 行 4：前后端分类 + 文件数 + 子树聚焦/折叠快捷按钮 + 日期 */}
                <div className="flex items-center justify-between gap-1.5 w-full mt-auto pt-1 text-[11px]">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="bl-ch-impact" data-impact={impactMeta.tone}>
                      {impactMeta.label}
                    </span>
                    <span className="mono truncate" style={{ color: 'var(--faint)' }}>
                      {node.evidence.changedFilesCount} 文件
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {childCount > 0 && onToggleCollapseBranch && (
                      <button
                        type="button"
                        data-card-action="collapse"
                        data-testid={`chronicle-collapse-btn-${node.id}`}
                        aria-expanded={!isCollapsed}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleCollapseBranch(node.id);
                        }}
                        className="bl-ch-card-mini-btn mono"
                        data-active={isCollapsed ? 'true' : 'false'}
                        title={
                          isCollapsed
                            ? `展开已折叠的 ${descendantCount} 个后代分支`
                            : `折叠 ${descendantCount} 个后代分支`
                        }
                      >
                        {isCollapsed ? `+${descendantCount}` : '收起'}
                      </button>
                    )}
                    {(childCount > 0 || isFocusedRoot) && onFocusNode && (
                      <button
                        type="button"
                        data-card-action="focus"
                        data-testid={`chronicle-focus-btn-${node.id}`}
                        aria-pressed={isFocusedRoot}
                        onClick={(e) => {
                          e.stopPropagation();
                          onFocusNode(isFocusedRoot ? null : node.id);
                        }}
                        className="bl-ch-card-mini-btn"
                        data-active={isFocusedRoot ? 'true' : 'false'}
                        title={isFocusedRoot ? '退出子树聚焦' : '聚焦此节点及其派生子树'}
                      >
                        {isFocusedRoot ? '取消聚焦' : '聚焦'}
                      </button>
                    )}
                    <span className="mono shrink-0" style={{ color: 'var(--faint)' }}>
                      {formatShortDate(node.timestamp)}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* 底部画布图例 + 缩放控制条 */}
        <div
          className="bl-ch-canvas-bar"
          data-testid="chronicle-canvas-controls"
        >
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
              合入回流
            </span>
            <span className="bl-ch-legend-item">
              <span className="bl-ch-legend-line bl-ch-legend-span" />
              筛选跨越
            </span>
            {(regionPlan.overview || regionPlan.limited) && (
              <span
                className="bl-ch-region-pill mono"
                data-testid="chronicle-region-status"
              >
                {regionPlan.overview ? '远景短卡' : '视口渲染'} · {regionPlan.mountedCards.length}/
                {layout.nodes.length}
              </span>
            )}
          </div>

          <div className="bl-ch-zoom-controls" role="toolbar" aria-label="画布缩放与视图控制">
            <button
              type="button"
              onClick={zoomOut}
              data-testid="chronicle-zoom-out"
              aria-label="缩小画布"
              title="缩小 (-)"
              className="bl-ch-zoom-btn mono"
            >
              −
            </button>
            <button
              type="button"
              onClick={resetZoom100}
              data-testid="chronicle-zoom-pct"
              aria-label={`当前缩放 ${zoomPct}%，点击恢复 100%`}
              title="恢复 100% (0)"
              className="bl-ch-zoom-btn bl-ch-zoom-pct mono"
            >
              {zoomPct}%
            </button>
            <button
              type="button"
              onClick={zoomIn}
              data-testid="chronicle-zoom-in"
              aria-label="放大画布"
              title="放大 (+)"
              className="bl-ch-zoom-btn mono"
            >
              +
            </button>
            <span className="bl-ch-zoom-sep" aria-hidden="true" />
            <button
              type="button"
              onClick={fitAll}
              data-testid="chronicle-fit-all"
              title="适配全部节点 (Shift+1)"
              className="bl-ch-zoom-btn"
            >
              适配全部
            </button>
            <button
              type="button"
              onClick={fitSelected}
              disabled={!selectedNodeId}
              data-testid="chronicle-fit-selected"
              title="适配选中节点 (Shift+2)"
              className="bl-ch-zoom-btn disabled:opacity-40"
            >
              适配选中
            </button>
            <button
              type="button"
              onClick={centerCurrent}
              data-testid="chronicle-center-current"
              title="居中当前节点 (F)"
              className="bl-ch-zoom-btn"
            >
              定位当前
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
