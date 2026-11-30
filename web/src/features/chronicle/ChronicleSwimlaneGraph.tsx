import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { ChronicleEdge, ChronicleNode, ChroniclePhase } from '../../types';
import type { CameraState } from './canvas/camera';
import type { TrunkCollapseResult } from './canvas/graphView';
import type { Point } from './canvas/regionIndex';
import {
  ChronicleCanvasContent,
  ChronicleRegionBadge,
  type RegionBadgeSnapshot,
  type RegionSchedulerHandle,
} from './ChronicleCanvasContent';
import type { EdgeDragUpdater } from './ChronicleCanvasItems';
import {
  SWIMLANE_LEFT_RAIL,
  SWIMLANE_NODE_H,
  SWIMLANE_NODE_W,
  computeConnectedLineage,
  computeSwimlaneLayout,
  type ChronicleFilters,
} from './chronicleMeta';
import { useChronicleViewStore } from './chronicleViewStore';
import { useCanvasCamera } from './useCanvasCamera';

export interface ChronicleCanvasHandle {
  getCamera: () => CameraState;
  restoreCamera: (camera: CameraState) => void;
  focusNodeInView: (nodeId: string) => void;
}

export interface ChronicleSwimlaneGraphProps {
  repoKey?: string;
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
  /** Optional precomputed trunk collapse result shared with ChronicleStage toolbar. */
  trunkFold?: TrunkCollapseResult;
  /** Optional explicit initial/controlled camera (primarily for standalone callers/tests). */
  savedCamera?: CameraState | null;
  cameraInitialized?: boolean;
  arrangeSeq?: number;
  /** Optional imperative handle ref for search-to-focus & camera snapshot/restore (P1-6). */
  canvasHandleRef?: React.RefObject<ChronicleCanvasHandle | null>;
  /** Optional active search match node IDs for card highlighting (P1-6). */
  searchMatchIds?: ReadonlySet<string>;
  /** Optional active DSH conversation sessionId (REQ-027 Sub-item D focus priority). */
  activeDshSessionId?: string | null;
  /** Whether to display human-readable phase/day summaries under each phase banner (REQ-036, default true). */
  showPhaseSummary?: boolean;
  onSelectNode: (nodeId: string) => void;
  onFocusNode?: (nodeId: string | null) => void;
  onToggleCollapseBranch?: (nodeId: string) => void;
  onExpandTrunkSegment?: (segmentId: string) => void;
  onPersistCamera?: (camera: CameraState, initialized?: boolean) => void;
  onCommitCardDrag?: (nodeId: string, position: Point) => void;
}

const SHORTCUT_ITEMS: ReadonlyArray<{ label: string; keys: string }> = [
  { label: '平移画布', keys: '滚轮 / 拖空白区 / Space+拖' },
  { label: '缩放画布', keys: '⌘/Ctrl+滚轮 · + / − · 0(100%)' },
  { label: '适配视角', keys: 'Shift+1 全部 · Shift+2 选中 · F 居中' },
  { label: '快速搜索定位', keys: '/ 搜索 · Enter 定位 · Esc 复原' },
  { label: '快捷键帮助', keys: '? 打开 / 切换 · Esc 关闭' },
  { label: '关闭与取消', keys: 'Esc 关抽屉 / 取消拖卡' },
];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest('input, textarea, select') !== null ||
    target.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}

const EMPTY_SET = new Set<string>();
const EMPTY_POSITIONS: Record<string, Point> = {};
const NOOP_PERSIST_CAMERA = (_camera: CameraState, _initialized?: boolean): void => {};
const NOOP_COMMIT_DRAG = (_nodeId: string, _position: Point): void => {};
const NOOP_FOCUS_NODE = (_nodeId: string | null): void => {};
const NOOP_TOGGLE_BRANCH = (_nodeId: string): void => {};
const NOOP_EXPAND_SEGMENT = (_segmentId: string): void => {};

const ShortcutsHelpButton: React.FC = React.memo(() => {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const restorePreviousFocus = useCallback(() => {
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prev && prev !== document.body && prev.isConnected) {
      prev.focus({ preventScroll: true });
      return;
    }
    buttonRef.current?.focus({ preventScroll: true });
  }, []);

  // BL-P1-08: Listen for "?" (and Shift+/) outside editable inputs to toggle shortcuts help
  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const isQuestionKey = e.key === '?' || (e.shiftKey && (e.code === 'Slash' || e.key === '/'));
      if (!isQuestionKey) return;
      if (isEditableTarget(document.activeElement) || isEditableTarget(e.target)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return;
      if (
        e.target instanceof Element &&
        e.target.closest('[role="dialog"]') !== null &&
        !anchorRef.current?.contains(e.target)
      ) {
        return;
      }
      e.preventDefault();
      setOpen((prev) => {
        if (!prev) {
          previousFocusRef.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
          return true;
        }
        window.setTimeout(() => restorePreviousFocus(), 0);
        return false;
      });
    };
    document.addEventListener('keydown', onGlobalKeyDown);
    return () => document.removeEventListener('keydown', onGlobalKeyDown);
  }, [restorePreviousFocus]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (anchorRef.current && e.target instanceof Node && !anchorRef.current.contains(e.target)) {
        setOpen(false);
        previousFocusRef.current = null;
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return;
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        restorePreviousFocus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, restorePreviousFocus]);

  const handleToggleClick = () => {
    setOpen((prev) => {
      if (!prev) {
        previousFocusRef.current = buttonRef.current;
        return true;
      }
      return false;
    });
  };

  return (
    <div ref={anchorRef} className="relative inline-flex items-center">
      <button
        ref={buttonRef}
        type="button"
        onClick={handleToggleClick}
        aria-expanded={open}
        aria-label="画布快捷键帮助"
        title="画布快捷键帮助 (?)"
        data-testid="chronicle-shortcuts-btn"
        data-active={open ? 'true' : 'false'}
        className="bl-ch-zoom-btn bl-ch-shortcuts-btn mono"
      >
        ?
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="画布快捷键列表"
          data-testid="chronicle-shortcuts-popover"
          className="bl-ch-shortcuts-popover"
        >
          <div className="bl-ch-shortcuts-title">画布快捷键</div>
          <dl className="bl-ch-shortcuts-list">
            {SHORTCUT_ITEMS.map((item) => (
              <div key={item.label} className="bl-ch-shortcuts-row">
                <dt>{item.label}</dt>
                <dd className="mono">{item.keys}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
});

ShortcutsHelpButton.displayName = 'ShortcutsHelpButton';

export const ChronicleSwimlaneGraph: React.FC<ChronicleSwimlaneGraphProps> = React.memo(
  ({
    repoKey,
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
    trunkFold,
    savedCamera,
    cameraInitialized,
    arrangeSeq = 0,
    canvasHandleRef,
    searchMatchIds,
    activeDshSessionId = null,
    showPhaseSummary = true,
    onSelectNode,
    onFocusNode,
    onToggleCollapseBranch,
    onExpandTrunkSegment,
    onPersistCamera = NOOP_PERSIST_CAMERA,
    onCommitCardDrag = NOOP_COMMIT_DRAG,
  }) => {
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const viewportRef = useRef<HTMLDivElement | null>(null);
    const stageRef = useRef<HTMLDivElement | null>(null);
    const svgWorldGroupRef = useRef<SVGGElement | null>(null);
    const stickyRailRef = useRef<HTMLDivElement | null>(null);
    const zoomPctTextRef = useRef<HTMLSpanElement | null>(null);
    const zoomPctBtnRef = useRef<HTMLButtonElement | null>(null);
    const schedulerRef = useRef<RegionSchedulerHandle | null>(null);
    const edgeDragUpdaterRef = useRef<EdgeDragUpdater | null>(null);
    const badgeUpdaterRef = useRef<((badge: RegionBadgeSnapshot) => void) | null>(null);

    // Read persisted camera snapshot for this repoKey imperatively (NOT via reactive Zustand selector)
    // so camera flushes NEVER re-render ChronicleStage or ChronicleSwimlaneGraph.
    const initialSnap = useMemo(() => {
      if (savedCamera !== undefined || cameraInitialized !== undefined) {
        return {
          camera: savedCamera ?? null,
          initialized: Boolean(cameraInitialized),
        };
      }
      if (!repoKey) {
        return { camera: null, initialized: false };
      }
      const slice = useChronicleViewStore.getState().byRepo[repoKey];
      return {
        camera: slice?.camera ?? null,
        initialized: Boolean(slice?.cameraInitialized),
      };
      // Only re-read snapshot when switching repos or when standalone caller passes new initial props
    }, [repoKey, savedCamera, cameraInitialized]);

    const layout = useMemo(
      () =>
        computeSwimlaneLayout(phases, nodes, edges, baseBranch, {
          filters,
          focusedNodeId,
          trunkCollapseEnabled,
          expandedTrunkSegmentIds,
          collapsedBranchIds,
          lockedPositions,
          trunkFold,
          showPhaseSummary,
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
        trunkFold,
        showPhaseSummary,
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

    const fitExtraRects = useMemo(() => {
      const rects = layout.collapsedSegments.map((cs) => ({
        x: cs.x - 72,
        y: cs.y - 20,
        width: 144,
        height: 40,
      }));
      // BL-P2-17: Include the left swimlane rail (0..SWIMLANE_LEFT_RAIL) & phase header top
      // so fitAll never clips the leftmost `main` / `01` / `02` lane labels.
      if (layout.nodes.length > 0) {
        let maxBottom = layout.phaseHeaderHeight + 20 + SWIMLANE_NODE_H;
        for (const ln of layout.nodes) {
          maxBottom = Math.max(maxBottom, ln.y + SWIMLANE_NODE_H);
        }
        rects.push({
          x: 0,
          y: 0,
          width: SWIMLANE_LEFT_RAIL,
          height: maxBottom,
        });
      }
      return rects;
    }, [layout.collapsedSegments, layout.nodes, layout.phaseHeaderHeight]);

    const recentFocusNodeId = useMemo(() => {
      if (layout.nodes.length === 0) return null;
      const pickLatest = (candidates: typeof layout.nodes) => {
        let best = candidates[candidates.length - 1];
        let bestTs = Date.parse(best.node.timestamp);
        if (Number.isNaN(bestTs)) bestTs = -Infinity;
        for (const ln of candidates) {
          const ts = Date.parse(ln.node.timestamp);
          const validTs = Number.isNaN(ts) ? -Infinity : ts;
          if (validTs > bestTs || (validTs === bestTs && ln.x >= best.x)) {
            best = ln;
            bestTs = validTs;
          }
        }
        return best;
      };

      // Priority 0 (REQ-027 Sub-item D): latest node belonging to active DSH conversation session
      if (activeDshSessionId) {
        const sessionNodes = layout.nodes.filter(
          (ln) => ln.node.requirementMeta?.sessionId === activeDshSessionId,
        );
        if (sessionNodes.length > 0) return pickLatest(sessionNodes).id;
      }

      // Priority 1: uncommitted working-tree node
      const workingNodes = layout.nodes.filter((ln) => ln.node.status === 'working');
      if (workingNodes.length > 0) return pickLatest(workingNodes).id;

      // Priority 2: latest active in-progress branch node
      const activeNodes = layout.nodes.filter((ln) => ln.node.status === 'active');
      if (activeNodes.length > 0) return pickLatest(activeNodes).id;

      // Priority 3: latest timestamp & rightmost terminal node
      return pickLatest(layout.nodes).id;
    }, [layout.nodes, activeDshSessionId]);

    const {
      cameraRef,
      viewportSizeRef,
      suppressClickRef,
      initialZoomPct,
      syncCameraToDom,
      clearPendingDragTransform,
      zoomIn,
      zoomOut,
      resetZoom100,
      fitAll,
      fitSelected,
      centerCurrent,
      focusNodeInView,
      restoreCamera,
      beginCardPointerDown,
    } = useCanvasCamera({
      viewportRef,
      stageRef,
      svgWorldGroupRef,
      stickyRailRef,
      zoomPctTextRef,
      zoomPctBtnRef,
      schedulerRef,
      edgeDragUpdaterRef,
      repoKey,
      initialCamera: initialSnap.camera,
      initialCameraInitialized: initialSnap.initialized,
      externalCamera: savedCamera !== undefined ? savedCamera : undefined,
      arrangeSeq,
      allCardRects,
      fitExtraRects,
      recentFocusNodeId,
      selectedNodeId,
      phaseHeaderHeight: layout.phaseHeaderHeight,
      onPersistCamera,
      onCommitCardDrag,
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

    const registerBadgeUpdater = useCallback((fn: (badge: RegionBadgeSnapshot) => void) => {
      badgeUpdaterRef.current = fn;
    }, []);

    const handleRegionBadgeChange = useCallback((badge: RegionBadgeSnapshot) => {
      badgeUpdaterRef.current?.(badge);
    }, []);

    useImperativeHandle(
      canvasHandleRef,
      () => ({
        getCamera: () => ({
          x: cameraRef.current.x,
          y: cameraRef.current.y,
          zoom: cameraRef.current.zoom,
        }),
        restoreCamera,
        focusNodeInView,
      }),
      [cameraRef, focusNodeInView, restoreCamera],
    );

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
        ref={wrapRef}
        className="bl-ch-canvas-wrap"
        data-testid="chronicle-swimlane-view"
        data-overview="false"
      >
        <div
          ref={viewportRef}
          tabIndex={0}
          role="region"
          aria-label="软件开发历程交互式画布"
          data-testid="chronicle-canvas-viewport"
          data-panning="false"
          data-space-pan="false"
          data-dragging-card="false"
          data-zoom={(initialSnap.camera?.zoom ?? 1).toFixed(3)}
          data-overview="false"
          data-trunk-columns={layout.keptTrunkColumns}
          className="bl-ch-canvas-viewport"
        >
          <ChronicleCanvasContent
            layout={layout}
            showPhaseSummary={showPhaseSummary}
            selectedNodeId={selectedNodeId}
            latestNodeId={recentFocusNodeId}
            focusedNodeId={focusedNodeId}
            collapsedBranchIds={collapsedBranchIds}
            searchMatchIds={searchMatchIds}
            lineageNodeIds={lineage.nodeIds}
            lineageEdgeIds={lineage.edgeIds}
            wrapRef={wrapRef}
            viewportRef={viewportRef}
            stageRef={stageRef}
            svgWorldGroupRef={svgWorldGroupRef}
            stickyRailRef={stickyRailRef}
            cameraRef={cameraRef}
            viewportSizeRef={viewportSizeRef}
            suppressClickRef={suppressClickRef}
            schedulerRef={schedulerRef}
            edgeDragUpdaterRef={edgeDragUpdaterRef}
            onRegionBadgeChange={handleRegionBadgeChange}
            onSyncCameraToDom={syncCameraToDom}
            onLayoutCommitted={clearPendingDragTransform}
            hasToggleCollapseBranch={Boolean(onToggleCollapseBranch)}
            hasFocusNode={Boolean(onFocusNode)}
            onBeginCardPointerDown={beginCardPointerDown}
            onSelectNode={onSelectNode}
            onFocusNode={onFocusNode ?? NOOP_FOCUS_NODE}
            onToggleCollapseBranch={onToggleCollapseBranch ?? NOOP_TOGGLE_BRANCH}
            onExpandTrunkSegment={onExpandTrunkSegment ?? NOOP_EXPAND_SEGMENT}
          />

          {/* 底部画布图例 + 缩放控制条 */}
          <div className="bl-ch-canvas-bar" data-testid="chronicle-canvas-controls">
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
              <ChronicleRegionBadge registerBadgeUpdater={registerBadgeUpdater} />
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
                ref={zoomPctBtnRef}
                type="button"
                onClick={resetZoom100}
                data-testid="chronicle-zoom-pct"
                aria-label={`当前缩放 ${initialZoomPct}%，点击恢复 100%`}
                title="恢复 100% (0)"
                className="bl-ch-zoom-btn bl-ch-zoom-pct mono"
              >
                <span ref={zoomPctTextRef}>{`${initialZoomPct}%`}</span>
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
              <span className="bl-ch-zoom-sep" aria-hidden="true" />
              <ShortcutsHelpButton />
            </div>
          </div>
        </div>
      </div>
    );
  },
);

ChronicleSwimlaneGraph.displayName = 'ChronicleSwimlaneGraph';
