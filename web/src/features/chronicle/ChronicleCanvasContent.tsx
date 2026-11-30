import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from 'react';
import { worldBounds, type CameraState, type ViewportSize } from './canvas/camera';
import type { Point, WorldBounds } from './canvas/regionIndex';
import {
  OVERVIEW_ZOOM,
  REGION_MARGIN,
  computeRegionBucketKey,
  planCanvasRegion,
  type RegionPlanResult,
} from './canvas/regionPlan';
import {
  ChronicleCard,
  EdgesLayer,
  TrunkSegmentPill,
  type EdgeDragUpdater,
} from './ChronicleCanvasItems';
import {
  SWIMLANE_LEFT_RAIL,
  SWIMLANE_NODE_H,
  SWIMLANE_NODE_W,
  SWIMLANE_ROW_GAP,
  type LayoutCollapsedSegment,
  type LayoutEdge,
  type LayoutNode,
  type LayoutPhaseBand,
  type SwimlaneLayout,
} from './chronicleMeta';

const REGION_THROTTLE_MS = 90;
const VELOCITY_LOOKAHEAD_MS = 110;
const PREPARED_EDGE_MARGIN_PX = 80;

export interface CameraNotifyOptions {
  immediate?: boolean;
  zooming?: boolean;
  vx?: number;
  vy?: number;
}

export interface RegionBadgeSnapshot {
  overview: boolean;
  limited: boolean;
  mountedCount: number;
  totalCount: number;
}

export interface RegionSchedulerHandle {
  notifyCamera: (cam: CameraState, opts?: CameraNotifyOptions) => void;
  notifyViewportSize: (size: ViewportSize) => void;
  setPinnedCardId: (nodeId: string | null) => void;
}

interface RegionSnapshot {
  layoutRef: SwimlaneLayout;
  plan: RegionPlanResult<LayoutNode, LayoutEdge>;
  visiblePhaseBands: LayoutPhaseBand[];
  visibleCollapsedSegments: LayoutCollapsedSegment[];
  showLaneRail: boolean;
  guideX1: number;
  guideX2: number;
}

function sameIdOrder<T extends { id: string }>(a: ReadonlyArray<T>, b: ReadonlyArray<T>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].id !== b[i].id) return false;
  }
  return true;
}

function samePhaseBands(
  a: ReadonlyArray<LayoutPhaseBand>,
  b: ReadonlyArray<LayoutPhaseBand>,
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].phase.id !== b[i].phase.id) return false;
  }
  return true;
}

function sameSegments(
  a: ReadonlyArray<LayoutCollapsedSegment>,
  b: ReadonlyArray<LayoutCollapsedSegment>,
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].segment.id !== b[i].segment.id) return false;
  }
  return true;
}

function buildSnapshot(
  layout: SwimlaneLayout,
  layoutRev: number,
  stableOrderById: ReadonlyMap<string, number>,
  cam: CameraState,
  vp: ViewportSize,
  selectedNodeId: string | null,
  pinnedCardId: string | null,
  vxPxPerMs: number,
  vyPxPerMs: number,
): { snapshot: RegionSnapshot; bucketKey: string; queryBounds: WorldBounds } {
  const vb: WorldBounds = worldBounds(cam, vp, 0) ?? {
    left: 0,
    right: layout.width,
    top: 0,
    bottom: layout.height,
  };
  const revisionKey = `${layoutRev}:${pinnedCardId ?? ''}`;
  const bucketKey = computeRegionBucketKey(
    vb,
    cam.zoom,
    selectedNodeId,
    revisionKey,
    OVERVIEW_ZOOM,
  );

  // Asymmetric velocity lookahead in the recent movement direction, capped at 1 viewport world span.
  const z = Math.max(0.2, cam.zoom);
  const vpWorldW = Math.max(1, vp.width / z);
  const vpWorldH = Math.max(1, vp.height / z);
  const worldVx = -vxPxPerMs / z;
  const worldVy = -vyPxPerMs / z;
  const leadX = Math.max(-vpWorldW, Math.min(vpWorldW, worldVx * VELOCITY_LOOKAHEAD_MS));
  const leadY = Math.max(-vpWorldH, Math.min(vpWorldH, worldVy * VELOCITY_LOOKAHEAD_MS));

  const queryBounds: WorldBounds = {
    left: vb.left - REGION_MARGIN + Math.min(0, leadX),
    right: vb.right + REGION_MARGIN + Math.max(0, leadX),
    top: vb.top - REGION_MARGIN + Math.min(0, leadY),
    bottom: vb.bottom + REGION_MARGIN + Math.max(0, leadY),
  };

  const plan = planCanvasRegion({
    index: layout.regionIndex,
    viewportBounds: vb,
    queryBounds,
    zoom: cam.zoom,
    cardWidth: SWIMLANE_NODE_W,
    cardHeight: SWIMLANE_NODE_H,
    edges: layout.edges,
    selectedId: selectedNodeId,
    revision: revisionKey,
    includePrefetch: false,
    pinnedIds: pinnedCardId ? new Set([pinnedCardId]) : undefined,
    stableOrderById,
  });

  // Clip phase bands, lane guides, rail labels, and trunk pills to viewport + overscan bounds.
  const visiblePhaseBands = layout.phaseBands.filter(
    (b) => b.x + b.width >= queryBounds.left && b.x <= queryBounds.right,
  );
  const visibleCollapsedSegments = layout.collapsedSegments.filter(
    (s) =>
      s.x + 140 >= queryBounds.left &&
      s.x - 140 <= queryBounds.right &&
      s.y + 48 >= queryBounds.top &&
      s.y - 48 <= queryBounds.bottom,
  );
  const showLaneRail = queryBounds.left <= SWIMLANE_LEFT_RAIL + 48;
  // Quantize lane guide line endpoints to 1024px world chunks (matching RegionIndex cells)
  // so crossing a 128px bucket without card/edge/band changes causes ZERO React commits.
  const guideX1 = Math.max(
    SWIMLANE_LEFT_RAIL,
    Math.floor(queryBounds.left / 1024) * 1024,
  );
  const guideX2 = Math.min(
    Math.max(SWIMLANE_LEFT_RAIL, layout.width - 20),
    Math.ceil(queryBounds.right / 1024) * 1024,
  );

  return {
    snapshot: {
      layoutRef: layout,
      plan,
      visiblePhaseBands,
      visibleCollapsedSegments,
      showLaneRail,
      guideX1,
      guideX2,
    },
    bucketKey,
    queryBounds,
  };
}

export interface ChronicleCanvasContentProps {
  layout: SwimlaneLayout;
  showPhaseSummary?: boolean;
  selectedNodeId: string | null;
  latestNodeId?: string | null;
  focusedNodeId: string | null;
  collapsedBranchIds: ReadonlySet<string>;
  searchMatchIds?: ReadonlySet<string>;
  lineageNodeIds: ReadonlySet<string>;
  lineageEdgeIds: ReadonlySet<string>;
  wrapRef: RefObject<HTMLDivElement | null>;
  viewportRef: RefObject<HTMLDivElement | null>;
  stageRef: RefObject<HTMLDivElement | null>;
  svgWorldGroupRef: RefObject<SVGGElement | null>;
  stickyRailRef: RefObject<HTMLDivElement | null>;
  cameraRef: RefObject<CameraState>;
  viewportSizeRef: RefObject<ViewportSize>;
  suppressClickRef: RefObject<boolean>;
  schedulerRef: MutableRefObject<RegionSchedulerHandle | null>;
  edgeDragUpdaterRef: MutableRefObject<EdgeDragUpdater | null>;
  onRegionBadgeChange: (badge: RegionBadgeSnapshot) => void;
  onSyncCameraToDom: () => void;
  onLayoutCommitted: () => void;
  hasToggleCollapseBranch: boolean;
  hasFocusNode: boolean;
  onBeginCardPointerDown: (
    ev: React.PointerEvent<HTMLElement>,
    nodeId: string,
    originPosition: Point,
  ) => void;
  onSelectNode: (nodeId: string) => void;
  onFocusNode: (nodeId: string | null) => void;
  onToggleCollapseBranch: (nodeId: string) => void;
  onExpandTrunkSegment: (segmentId: string) => void;
}

/**
 * Isolated region-virtualization & rendering layer:
 * - Owns the 90ms trailing-throttle, 128px bucket early-exit, velocity lookahead,
 *   and instant 0.550/0.549 LOD transition so neither ChronicleStage nor
 *   ChronicleSwimlaneGraph re-renders during pan/zoom.
 * - Renders a fixed-viewport SVG (sized strictly to viewport width × height) with
 *   a single world-coordinate <g>, alongside a sibling DOM world layer updated in
 *   the exact same rAF by useCanvasCamera.
 */
export const ChronicleCanvasContent: React.FC<ChronicleCanvasContentProps> = React.memo(
  ({
    layout,
    showPhaseSummary = true,
    selectedNodeId,
    latestNodeId = null,
    focusedNodeId,
    collapsedBranchIds,
    searchMatchIds,
    lineageNodeIds,
    lineageEdgeIds,
    wrapRef,
    viewportRef,
    stageRef,
    svgWorldGroupRef,
    stickyRailRef,
    cameraRef,
    viewportSizeRef,
    suppressClickRef,
    schedulerRef,
    edgeDragUpdaterRef,
    onRegionBadgeChange,
    onSyncCameraToDom,
    onLayoutCommitted,
    hasToggleCollapseBranch,
    hasFocusNode,
    onBeginCardPointerDown,
    onSelectNode,
    onFocusNode,
    onToggleCollapseBranch,
    onExpandTrunkSegment,
  }) => {
    const layoutRevRef = useRef(0);
    const prevLayoutObjRef = useRef<SwimlaneLayout | null>(null);
    if (prevLayoutObjRef.current !== layout) {
      prevLayoutObjRef.current = layout;
      layoutRevRef.current += 1;
    }

    const stableOrderById = useMemo(() => {
      const map = new Map<string, number>();
      layout.nodes.forEach((ln, idx) => map.set(ln.id, idx));
      return map;
    }, [layout]);

    const [svgViewport, setSvgViewport] = useState<ViewportSize>(() => ({
      width: viewportSizeRef.current.width,
      height: viewportSizeRef.current.height,
    }));

    const pinnedCardIdRef = useRef<string | null>(null);
    const lastBucketKeyRef = useRef<string>('');
    const preparedBoundsRef = useRef<WorldBounds | null>(null);
    const lastVelocityRef = useRef<{ vx: number; vy: number }>({ vx: 0, vy: 0 });
    const throttleTimerRef = useRef<number>(0);
    const layoutLatestRef = useRef(layout);
    const stableOrderRef = useRef(stableOrderById);
    const selectedIdLatestRef = useRef(selectedNodeId);

    layoutLatestRef.current = layout;
    stableOrderRef.current = stableOrderById;
    selectedIdLatestRef.current = selectedNodeId;

    const [snapshot, setSnapshot] = useState<RegionSnapshot>(() => {
      const initial = buildSnapshot(
        layout,
        layoutRevRef.current,
        stableOrderById,
        cameraRef.current,
        viewportSizeRef.current,
        selectedNodeId,
        null,
        0,
        0,
      );
      lastBucketKeyRef.current = initial.bucketKey;
      preparedBoundsRef.current = initial.queryBounds;
      return initial.snapshot;
    });

    const snapshotRef = useRef(snapshot);
    snapshotRef.current = snapshot;

    const commitRegionPlan = useCallback(
      (cam: CameraState, vp: ViewportSize, force: boolean) => {
        const curLayout = layoutLatestRef.current;
        const vb = worldBounds(cam, vp, 0);
        const revKey = `${layoutRevRef.current}:${pinnedCardIdRef.current ?? ''}`;
        if (!force && vb) {
          const quickKey = computeRegionBucketKey(
            vb,
            cam.zoom,
            selectedIdLatestRef.current,
            revKey,
            OVERVIEW_ZOOM,
          );
          if (quickKey === lastBucketKeyRef.current) {
            return;
          }
        }

        const built = buildSnapshot(
          curLayout,
          layoutRevRef.current,
          stableOrderRef.current,
          cam,
          vp,
          selectedIdLatestRef.current,
          pinnedCardIdRef.current,
          lastVelocityRef.current.vx,
          lastVelocityRef.current.vy,
        );
        lastBucketKeyRef.current = built.bucketKey;
        preparedBoundsRef.current = built.queryBounds;

        const prev = snapshotRef.current;
        const identical =
          prev.layoutRef === built.snapshot.layoutRef &&
          prev.plan.overview === built.snapshot.plan.overview &&
          prev.plan.limited === built.snapshot.plan.limited &&
          prev.showLaneRail === built.snapshot.showLaneRail &&
          prev.guideX1 === built.snapshot.guideX1 &&
          prev.guideX2 === built.snapshot.guideX2 &&
          sameIdOrder(prev.plan.mountedCards, built.snapshot.plan.mountedCards) &&
          sameIdOrder(prev.plan.mountedEdges, built.snapshot.plan.mountedEdges) &&
          samePhaseBands(prev.visiblePhaseBands, built.snapshot.visiblePhaseBands) &&
          sameSegments(prev.visibleCollapsedSegments, built.snapshot.visibleCollapsedSegments);

        if (!identical) {
          snapshotRef.current = built.snapshot;
          setSnapshot(built.snapshot);
        }
      },
      [],
    );

    const scheduleRegionUpdate = useCallback(
      (cam: CameraState, opts: CameraNotifyOptions = {}) => {
        lastVelocityRef.current = { vx: opts.vx ?? 0, vy: opts.vy ?? 0 };
        const vp = viewportSizeRef.current;
        const vb = worldBounds(cam, vp, 0);
        const prevOverview = snapshotRef.current.plan.overview;
        const nextOverview = cam.zoom < OVERVIEW_ZOOM;
        const crossedLod = prevOverview !== nextOverview;

        const prep = preparedBoundsRef.current;
        const exitingPrepared =
          !opts.zooming &&
          vb !== null &&
          prep !== null &&
          (vb.left < prep.left + PREPARED_EDGE_MARGIN_PX ||
            vb.right > prep.right - PREPARED_EDGE_MARGIN_PX ||
            vb.top < prep.top + PREPARED_EDGE_MARGIN_PX ||
            vb.bottom > prep.bottom - PREPARED_EDGE_MARGIN_PX);

        if (opts.immediate || crossedLod || exitingPrepared) {
          if (throttleTimerRef.current !== 0) {
            window.clearTimeout(throttleTimerRef.current);
            throttleTimerRef.current = 0;
          }
          commitRegionPlan(cam, vp, Boolean(opts.immediate || crossedLod));
          return;
        }

        // Cheap 128px bucket check BEFORE even scheduling a timer
        if (vb) {
          const revKey = `${layoutRevRef.current}:${pinnedCardIdRef.current ?? ''}`;
          const quickKey = computeRegionBucketKey(
            vb,
            cam.zoom,
            selectedIdLatestRef.current,
            revKey,
            OVERVIEW_ZOOM,
          );
          if (quickKey === lastBucketKeyRef.current) {
            return;
          }
        }

        // 90ms trailing periodic throttle: do NOT reset an already-armed timer
        if (throttleTimerRef.current === 0) {
          throttleTimerRef.current = window.setTimeout(() => {
            throttleTimerRef.current = 0;
            commitRegionPlan(cameraRef.current, viewportSizeRef.current, false);
          }, REGION_THROTTLE_MS);
        }
      },
      [cameraRef, commitRegionPlan, viewportSizeRef],
    );

    // Expose imperative scheduler handle to useCanvasCamera
    useLayoutEffect(() => {
      schedulerRef.current = {
        notifyCamera: scheduleRegionUpdate,
        notifyViewportSize: (size: ViewportSize) => {
          setSvgViewport((prev) =>
            prev.width === size.width && prev.height === size.height ? prev : size,
          );
          if (throttleTimerRef.current !== 0) {
            window.clearTimeout(throttleTimerRef.current);
            throttleTimerRef.current = 0;
          }
          commitRegionPlan(cameraRef.current, size, true);
        },
        setPinnedCardId: (nodeId: string | null) => {
          if (pinnedCardIdRef.current === nodeId) return;
          pinnedCardIdRef.current = nodeId;
          // Ensure dragged card is pinned immediately if not already mounted
          if (nodeId && !snapshotRef.current.plan.mountIds.has(nodeId)) {
            commitRegionPlan(cameraRef.current, viewportSizeRef.current, true);
          }
        },
      };
      return () => {
        schedulerRef.current = null;
        if (throttleTimerRef.current !== 0) {
          window.clearTimeout(throttleTimerRef.current);
          throttleTimerRef.current = 0;
        }
      };
    }, [cameraRef, commitRegionPlan, scheduleRegionUpdate, schedulerRef, viewportSizeRef]);

    // Synchronously recompute region plan when layout or selectedNodeId changes
    useLayoutEffect(() => {
      if (throttleTimerRef.current !== 0) {
        window.clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = 0;
      }
      commitRegionPlan(cameraRef.current, viewportSizeRef.current, true);
    }, [layout, selectedNodeId, cameraRef, viewportSizeRef, commitRegionPlan]);

    // Sync DOM camera transform on mount and clear any pending card drag transform in the exact layout commit
    useLayoutEffect(() => {
      onSyncCameraToDom();
      onLayoutCommitted();
    }, [layout, onSyncCameraToDom, onLayoutCommitted]);

    // Sync sticky phase-header horizontal offset immediately whenever newly visible bands mount or summary toggles
    useLayoutEffect(() => {
      onSyncCameraToDom();
    }, [snapshot.visiblePhaseBands, showPhaseSummary, onSyncCameraToDom]);

    // Sync overview attributes and bottom status badge without re-rendering ChronicleSwimlaneGraph
    useLayoutEffect(() => {
      const ovStr = snapshot.plan.overview ? 'true' : 'false';
      wrapRef.current?.setAttribute('data-overview', ovStr);
      viewportRef.current?.setAttribute('data-overview', ovStr);
      onRegionBadgeChange({
        overview: snapshot.plan.overview,
        limited: snapshot.plan.limited,
        mountedCount: snapshot.plan.mountedCards.length,
        totalCount: layout.nodes.length,
      });
    }, [
      layout.nodes.length,
      onRegionBadgeChange,
      snapshot.plan.limited,
      snapshot.plan.mountedCards.length,
      snapshot.plan.overview,
      viewportRef,
      wrapRef,
    ]);

    // Ensure unmount cleans up throttle timer
    useEffect(
      () => () => {
        if (throttleTimerRef.current !== 0) {
          window.clearTimeout(throttleTimerRef.current);
          throttleTimerRef.current = 0;
        }
      },
      [],
    );

    const hasSelection = Boolean(selectedNodeId);
    const phaseHeaderH = layout.phaseHeaderHeight;
    const {
      plan,
      visiblePhaseBands,
      visibleCollapsedSegments,
      showLaneRail,
      guideX1,
      guideX2,
    } = snapshot;

    const leadingTrailingGuides = useMemo(
      () =>
        visibleCollapsedSegments.filter(
          (item) =>
            (item.kind === 'leading' || item.kind === 'trailing') &&
            item.lineStartX !== undefined &&
            item.lineEndX !== undefined,
        ),
      [visibleCollapsedSegments],
    );

    return (
      <>
        {/* 固定视口 SVG 层（严格等于 viewport 尺寸，单一世界坐标 <g> 与 DOM 世界层同帧同步矩阵） */}
        <svg
          className="bl-ch-svg"
          data-testid="chronicle-swimlane-svg"
          viewBox={`0 0 ${svgViewport.width} ${svgViewport.height}`}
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

          <g ref={svgWorldGroupRef} className="bl-ch-svg-world">
            {/* 阶段列背景带（按视口 + 缓冲裁剪） */}
            {visiblePhaseBands.map((band) => {
              const bandIdx = layout.phaseBands.indexOf(band);
              return (
                <rect
                  key={`band-${band.phase.id}`}
                  x={band.x}
                  y={phaseHeaderH + 6}
                  width={band.width}
                  height={Math.max(0, layout.height - phaseHeaderH - 18)}
                  rx={14}
                  className="bl-ch-svg-phase-band"
                  data-alt={bandIdx % 2 === 1 ? 'true' : 'false'}
                />
              );
            })}

            {/* 水平泳道导轨线（按视口 + 缓冲有限生成） */}
            {guideX2 > guideX1 &&
              Array.from({ length: layout.laneCount }, (_, idx) => {
                const y =
                  phaseHeaderH +
                  20 +
                  idx * (SWIMLANE_NODE_H + SWIMLANE_ROW_GAP) +
                  SWIMLANE_NODE_H / 2;
                return (
                  <line
                    key={`guide-${idx}`}
                    x1={guideX1}
                    y1={y}
                    x2={guideX2}
                    y2={y}
                    className="bl-ch-svg-lane-guide"
                    data-trunk={layout.hasTrunkLane && idx === 0 ? 'true' : 'false'}
                  />
                );
              })}

            {/* 前置/尾置主干折叠胶囊虚线主干引导线 */}
            {leadingTrailingGuides.map((cs) => (
              <line
                key={`trunk-guide-${cs.segment.id}`}
                x1={cs.lineStartX}
                y1={cs.y}
                x2={cs.lineEndX}
                y2={cs.y}
                className="bl-ch-svg-trunk-guide"
                data-trunk-guide-kind={cs.kind}
                data-segment-id={cs.segment.id}
              />
            ))}

            {/* 虚拟化拓扑连线（含正常边与虚线跨越边，上限 640 条） */}
            <EdgesLayer
              mountedEdges={plan.mountedEdges}
              highlightedEdgeIds={lineageEdgeIds}
              hasSelection={hasSelection}
              edgeDragUpdaterRef={edgeDragUpdaterRef}
            />
          </g>
        </svg>

        {/* DOM 世界层（兄弟节点，无 JSX 响应式 transform，由 useCanvasCamera 单写入者同帧直写） */}
        <div
          ref={stageRef}
          className="bl-ch-canvas-stage"
          data-testid="chronicle-canvas-transform"
          style={{ width: '0px', height: '0px', transformOrigin: '0 0' }}
        >
          {/* 左侧泳道标尺（视口接近左轨时挂载） */}
          {showLaneRail && (
            <div
              className="bl-ch-lane-rail"
              style={{ width: `${SWIMLANE_LEFT_RAIL - 10}px`, height: `${layout.height}px` }}
              aria-hidden="true"
            >
              {layout.laneLabels.map((label, idx) => {
                const top =
                  phaseHeaderH + 20 + idx * (SWIMLANE_NODE_H + SWIMLANE_ROW_GAP);
                return (
                  <div
                    key={label}
                    className="bl-ch-lane-label"
                    data-trunk={layout.hasTrunkLane && idx === 0 ? 'true' : 'false'}
                    style={{ top: `${top + SWIMLANE_NODE_H / 2 - 14}px` }}
                    title={label}
                  >
                    <span className="bl-ch-lane-dot" />
                    <span className="truncate">{label}</span>
                  </div>
                );
              })}
            </div>
          )}

          {/* 阶段头卡片（按视口 + 缓冲裁剪；开启阶段总结时统一使用动态 layout.phaseHeaderHeight） */}
          {visiblePhaseBands.map((band) => {
            const idx = layout.phaseBands.indexOf(band);
            const summaryText = band.phase.summary?.trim() || '';
            const showSummaryLine = showPhaseSummary && Boolean(summaryText);
            const goalText = band.phase.goal?.trim() || '';
            const showGoalLine = Boolean(goalText && (!showSummaryLine || goalText !== summaryText));
            return (
              <div
                key={band.phase.id}
                className="bl-ch-phase-head"
                style={{
                  left: `${band.x}px`,
                  width: `${band.width}px`,
                  height: `${phaseHeaderH - 6}px`,
                }}
                data-phase-band={band.phase.id}
                data-has-summary={showSummaryLine ? 'true' : 'false'}
              >
                <div
                  className="bl-ch-phase-head-inner"
                  data-phase-sticky-inner="true"
                  data-band-x={band.x}
                  data-band-w={band.width}
                >
                  <div className="flex items-center justify-between gap-2 min-w-0 shrink-0">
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
                  {showGoalLine && (
                    <p className="bl-ch-phase-goal truncate shrink-0" title={goalText}>
                      {goalText}
                    </p>
                  )}
                  {showSummaryLine && (
                    <p
                      className="bl-ch-phase-summary"
                      data-testid="chronicle-phase-summary"
                      title={summaryText}
                    >
                      <span className="bl-ch-phase-summary-spark" aria-hidden="true">✦</span>
                      <span>{summaryText}</span>
                    </p>
                  )}
                </div>
              </div>
            );
          })}

          {/* 主干里程碑折叠段原位展开胶囊（按视口 + 缓冲裁剪） */}
          {visibleCollapsedSegments.map((item) => (
            <TrunkSegmentPill
              key={item.segment.id}
              item={item}
              onExpandTrunkSegment={onExpandTrunkSegment}
            />
          ))}

          {/* 虚拟化节点交互卡片层（zoom >= 0.55 详情卡 <=80；zoom < 0.55 远景短卡 <=320） */}
          {plan.mountedCards.map((ln) => {
            const id = ln.id;
            const selected = selectedNodeId === id;
            const dimmed = hasSelection && !lineageNodeIds.has(id);
            return (
              <ChronicleCard
                key={id}
                item={ln}
                overview={plan.overview}
                selected={selected}
                isLatest={latestNodeId === id}
                dimmed={dimmed}
                searchMatch={searchMatchIds ? searchMatchIds.has(id) : false}
                childCount={layout.childCounts.get(id) ?? 0}
                descendantCount={layout.descendantCounts.get(id) ?? 0}
                isCollapsed={collapsedBranchIds.has(id)}
                isFocusedRoot={focusedNodeId === id}
                hasToggleCollapseBranch={hasToggleCollapseBranch}
                hasFocusNode={hasFocusNode}
                suppressClickRef={suppressClickRef}
                onBeginPointerDown={onBeginCardPointerDown}
                onSelectNode={onSelectNode}
                onToggleCollapseBranch={onToggleCollapseBranch}
                onFocusNode={onFocusNode}
              />
            );
          })}
        </div>

        {/* REQ-026 / BL-QA-26：视口左侧粘性轨道标签（停靠在各轨道上方留白带不压卡片主体，由 useCanvasCamera 同帧直写 translate3d，零 React 重渲染） */}
        <div
          ref={stickyRailRef}
          className="bl-ch-sticky-lane-rail"
          data-testid="chronicle-sticky-lane-rail"
          data-visible="false"
          data-placement="lane-gutter"
          aria-hidden="true"
        >
          {layout.laneLabels.map((label, idx) => (
            <div
              key={`${idx}:${label}`}
              className="bl-ch-sticky-lane-pill"
              data-lane-index={idx}
              data-trunk={layout.hasTrunkLane && idx === 0 ? 'true' : 'false'}
              data-in-bounds="true"
            >
              <span className="bl-ch-lane-dot" />
              <span className="truncate">{label}</span>
            </div>
          ))}
        </div>
      </>
    );
  },
);

ChronicleCanvasContent.displayName = 'ChronicleCanvasContent';

export interface ChronicleRegionBadgeProps {
  registerBadgeUpdater: (fn: (badge: RegionBadgeSnapshot) => void) => void;
}

export const ChronicleRegionBadge: React.FC<ChronicleRegionBadgeProps> = React.memo(
  ({ registerBadgeUpdater }) => {
    const [badge, setBadge] = useState<RegionBadgeSnapshot | null>(null);

    useLayoutEffect(() => {
      registerBadgeUpdater((next) => {
        setBadge((prev) =>
          prev &&
          prev.overview === next.overview &&
          prev.limited === next.limited &&
          prev.mountedCount === next.mountedCount &&
          prev.totalCount === next.totalCount
            ? prev
            : next,
        );
      });
    }, [registerBadgeUpdater]);

    if (!badge || (!badge.overview && !badge.limited)) return null;

    return (
      <span className="bl-ch-region-pill mono" data-testid="chronicle-region-status">
        {badge.overview ? '远景短卡' : '视口渲染'} · {badge.mountedCount}/{badge.totalCount}
      </span>
    );
  },
);

ChronicleRegionBadge.displayName = 'ChronicleRegionBadge';
