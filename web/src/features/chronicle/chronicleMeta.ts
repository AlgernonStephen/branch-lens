import type {
  ChronicleEdge,
  ChronicleImpactCategory,
  ChronicleNode,
  ChronicleNodeOrigin,
  ChronicleNodeStatus,
  ChronicleOriginKind,
  ChroniclePhase,
} from '../../types';

export type ChronicleViewMode = 'swimlane' | 'timeline';
export type ChronicleOriginFilter = 'all' | 'agent' | 'task' | 'ai-git';
export type ChronicleStatusFilter = 'all' | 'merged' | 'active' | 'trunk' | 'working' | 'archived';
export type ChronicleImpactFilter = 'all' | 'frontend' | 'backend' | 'fullstack' | 'config' | 'docs';

export interface ChronicleFilters {
  phaseId: string;
  originGroup: ChronicleOriginFilter;
  statusGroup: ChronicleStatusFilter;
  impact: ChronicleImpactFilter;
}

export const DEFAULT_CHRONICLE_FILTERS: ChronicleFilters = {
  phaseId: 'all',
  originGroup: 'all',
  statusGroup: 'all',
  impact: 'all',
};

export interface OriginMeta {
  shortLabel: string;
  group: Exclude<ChronicleOriginFilter, 'all'>;
  tone: 'agent' | 'task' | 'ai' | 'git';
}

export const ORIGIN_META: Record<ChronicleOriginKind, OriginMeta> = {
  'agent-chronicle': { shortLabel: '✦ 开发 Agent 历程', group: 'agent', tone: 'agent' },
  'agent-report': { shortLabel: '✦ 开发 Agent 说明', group: 'agent', tone: 'agent' },
  'branch-lens-task': { shortLabel: 'BranchLens 任务', group: 'task', tone: 'task' },
  'ai-synthesis': { shortLabel: 'AI 综合整理', group: 'ai-git', tone: 'ai' },
  'git-static': { shortLabel: 'Git 拓扑', group: 'ai-git', tone: 'git' },
};

export const STATUS_META: Record<
  ChronicleNodeStatus,
  { label: string; tone: 'merged' | 'active' | 'trunk' | 'working' | 'archived' }
> = {
  merged: { label: '已合入', tone: 'merged' },
  accepted: { label: '已采纳', tone: 'merged' },
  active: { label: '进行中', tone: 'active' },
  trunk: { label: '主干', tone: 'trunk' },
  working: { label: '未提交', tone: 'working' },
  archived: { label: '已归档', tone: 'archived' },
};

export const IMPACT_META: Record<ChronicleImpactCategory, { label: string; tone: string }> = {
  frontend: { label: '前端', tone: 'frontend' },
  backend: { label: '后端', tone: 'backend' },
  fullstack: { label: '全栈', tone: 'fullstack' },
  config: { label: '配置', tone: 'config' },
  docs: { label: '文档', tone: 'docs' },
  unknown: { label: '其他', tone: 'unknown' },
};

export function formatOriginBadgeText(origin: ChronicleNodeOrigin): string {
  const base = origin.label || ORIGIN_META[origin.kind]?.shortLabel || origin.kind;
  const prefix = origin.kind === 'agent-chronicle' || origin.kind === 'agent-report' ? '✦ ' : '';
  const suffix = origin.agentName ? ` · ${origin.agentName}` : '';
  return `${prefix}${base}${suffix}`;
}

export function formatChronicleDate(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day} ${h}:${min}`;
}

export function formatShortDate(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

export function hasActiveFilters(filters: ChronicleFilters): boolean {
  return (
    filters.phaseId !== 'all' ||
    filters.originGroup !== 'all' ||
    filters.statusGroup !== 'all' ||
    filters.impact !== 'all'
  );
}

export function filterChronicleNodes(
  nodes: ChronicleNode[],
  filters: ChronicleFilters,
): ChronicleNode[] {
  return nodes.filter((node) => {
    if (filters.phaseId !== 'all' && node.phaseId !== filters.phaseId) return false;
    if (filters.originGroup !== 'all') {
      const group = ORIGIN_META[node.origin.kind]?.group ?? 'ai-git';
      if (group !== filters.originGroup) return false;
    }
    if (filters.statusGroup !== 'all') {
      if (filters.statusGroup === 'merged') {
        if (node.status !== 'merged' && node.status !== 'accepted') return false;
      } else if (node.status !== filters.statusGroup) {
        return false;
      }
    }
    if (filters.impact !== 'all' && node.impactCategory !== filters.impact) return false;
    return true;
  });
}

export const SWIMLANE_NODE_W = 268;
export const SWIMLANE_NODE_H = 152;
export const SWIMLANE_COL_GAP = 52;
export const SWIMLANE_ROW_GAP = 28;
export const SWIMLANE_LEFT_RAIL = 114;
export const SWIMLANE_PHASE_HEADER_H = 70;
export const SWIMLANE_PHASE_PAD_X = 20;
export const SWIMLANE_PHASE_GAP = 18;
export const SWIMLANE_PAD_BOTTOM = 28;

export interface LayoutNode {
  node: ChronicleNode;
  col: number;
  lane: number;
  x: number;
  y: number;
  cx: number;
  cy: number;
}

export interface LayoutPhaseBand {
  phase: ChroniclePhase;
  x: number;
  width: number;
  startCol: number;
  endCol: number;
  nodeCount: number;
}

export interface LayoutEdge {
  edge: ChronicleEdge;
  from: LayoutNode;
  to: LayoutNode;
  path: string;
}

export interface SwimlaneLayout {
  width: number;
  height: number;
  laneCount: number;
  laneLabels: string[];
  phaseBands: LayoutPhaseBand[];
  nodes: LayoutNode[];
  edges: LayoutEdge[];
}

export function computeSwimlaneLayout(
  phases: ChroniclePhase[],
  visibleNodes: ChronicleNode[],
  allEdges: ChronicleEdge[],
  baseBranch: string,
): SwimlaneLayout {
  if (visibleNodes.length === 0) {
    return {
      width: 640,
      height: 260,
      laneCount: 1,
      laneLabels: [`主干 · ${baseBranch}`],
      phaseBands: [],
      nodes: [],
      edges: [],
    };
  }

  const visibleById = new Map(visibleNodes.map((n) => [n.id, n]));
  const visibleEdges = allEdges.filter(
    (e) => visibleById.has(e.fromId) && visibleById.has(e.toId),
  );
  const incomingById = new Map<string, ChronicleEdge[]>();
  for (const edge of visibleEdges) {
    const list = incomingById.get(edge.toId) ?? [];
    list.push(edge);
    incomingById.set(edge.toId, list);
  }

  const orderedPhases = [...phases].sort((a, b) => a.order - b.order);
  const knownPhaseIds = new Set(orderedPhases.map((p) => p.id));
  const orphanNodes = visibleNodes.filter((n) => !knownPhaseIds.has(n.phaseId));
  const effectivePhases: Array<{ phase: ChroniclePhase; nodes: ChronicleNode[] }> = [];

  for (const phase of orderedPhases) {
    const inPhase = visibleNodes
      .filter((n) => n.phaseId === phase.id)
      .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    if (inPhase.length > 0) {
      effectivePhases.push({ phase, nodes: inPhase });
    }
  }
  if (orphanNodes.length > 0) {
    effectivePhases.push({
      phase: {
        id: '__other__',
        order: orderedPhases.length + 1,
        title: '其他演进记录',
        goal: '尚未归类的提交与分支节点',
        summary: '',
        nodeIds: orphanNodes.map((n) => n.id),
      },
      nodes: orphanNodes.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)),
    });
  }

  const nodeCol = new Map<string, number>();
  const nodeLane = new Map<string, number>();
  const occupied = new Map<number, Set<number>>();
  const refPreferredLane = new Map<string, number>();

  const markOccupied = (col: number, lane: number) => {
    const set = occupied.get(col) ?? new Set<number>();
    set.add(lane);
    occupied.set(col, set);
  };

  let cursorCol = 0;
  let lastTrunkCol = -1;
  let maxLane = 0;

  const phaseSpans: Array<{
    phase: ChroniclePhase;
    nodes: ChronicleNode[];
    startCol: number;
    endCol: number;
  }> = [];

  for (const group of effectivePhases) {
    const startCol = cursorCol;
    let endCol = startCol;

    for (const node of group.nodes) {
      let col = startCol;
      for (const inc of incomingById.get(node.id) ?? []) {
        const fromCol = nodeCol.get(inc.fromId);
        if (fromCol !== undefined) {
          col = Math.max(col, fromCol + 1);
        }
      }

      let lane = 0;
      if (node.status === 'trunk') {
        if (lastTrunkCol >= col) col = lastTrunkCol + 1;
        lane = 0;
        lastTrunkCol = col;
      } else {
        const preferred = refPreferredLane.get(node.ref);
        if (preferred !== undefined && !occupied.get(col)?.has(preferred)) {
          lane = preferred;
        } else {
          lane = 1;
          while (occupied.get(col)?.has(lane)) {
            lane += 1;
          }
          if (!refPreferredLane.has(node.ref)) {
            refPreferredLane.set(node.ref, lane);
          }
        }
      }

      markOccupied(col, lane);
      nodeCol.set(node.id, col);
      nodeLane.set(node.id, lane);
      if (col > endCol) endCol = col;
      if (lane > maxLane) maxLane = lane;
    }

    phaseSpans.push({
      phase: group.phase,
      nodes: group.nodes,
      startCol,
      endCol,
    });
    cursorCol = endCol + 1;
  }

  // 计算每列对应的 X 坐标，同时给每个阶段块留出清晰边界与内边距
  const colX = new Map<number, number>();
  const phaseBands: LayoutPhaseBand[] = [];
  let currentX = SWIMLANE_LEFT_RAIL;

  for (const span of phaseSpans) {
    const bandX = currentX;
    const colsInBand = span.endCol - span.startCol + 1;
    for (let c = span.startCol; c <= span.endCol; c += 1) {
      const offsetIdx = c - span.startCol;
      colX.set(c, bandX + SWIMLANE_PHASE_PAD_X + offsetIdx * (SWIMLANE_NODE_W + SWIMLANE_COL_GAP));
    }
    const bandWidth =
      SWIMLANE_PHASE_PAD_X * 2 +
      colsInBand * SWIMLANE_NODE_W +
      Math.max(0, colsInBand - 1) * SWIMLANE_COL_GAP;

    phaseBands.push({
      phase: span.phase,
      x: bandX,
      width: bandWidth,
      startCol: span.startCol,
      endCol: span.endCol,
      nodeCount: span.nodes.length,
    });

    currentX = bandX + bandWidth + SWIMLANE_PHASE_GAP;
  }

  const layoutNodes: LayoutNode[] = [];
  const layoutById = new Map<string, LayoutNode>();

  for (const span of phaseSpans) {
    for (const node of span.nodes) {
      const col = nodeCol.get(node.id) ?? 0;
      const lane = nodeLane.get(node.id) ?? 0;
      const x = colX.get(col) ?? SWIMLANE_LEFT_RAIL;
      const y =
        SWIMLANE_PHASE_HEADER_H + 20 + lane * (SWIMLANE_NODE_H + SWIMLANE_ROW_GAP);
      const item: LayoutNode = {
        node,
        col,
        lane,
        x,
        y,
        cx: x + SWIMLANE_NODE_W / 2,
        cy: y + SWIMLANE_NODE_H / 2,
      };
      layoutNodes.push(item);
      layoutById.set(node.id, item);
    }
  }

  const layoutEdges: LayoutEdge[] = [];
  for (const edge of visibleEdges) {
    const from = layoutById.get(edge.fromId);
    const to = layoutById.get(edge.toId);
    if (!from || !to) continue;

    let path: string;
    if (to.x > from.x + SWIMLANE_NODE_W - 8) {
      const sx = from.x + SWIMLANE_NODE_W;
      const sy = from.cy;
      const ex = to.x;
      const ey = to.cy;
      const dx = Math.max(28, (ex - sx) * 0.5);
      path = `M ${sx} ${sy} C ${sx + dx} ${sy}, ${ex - dx} ${ey}, ${ex} ${ey}`;
    } else {
      // 同列或逆序坐标：由底部锚点柔和拐入目标顶部/左侧
      const sx = from.cx;
      const sy = from.lane <= to.lane ? from.y + SWIMLANE_NODE_H : from.y;
      const ex = to.cx;
      const ey = from.lane <= to.lane ? to.y : to.y + SWIMLANE_NODE_H;
      const midY = (sy + ey) / 2;
      path = `M ${sx} ${sy} C ${sx} ${midY}, ${ex} ${midY}, ${ex} ${ey}`;
    }

    layoutEdges.push({ edge, from, to, path });
  }

  const laneCount = maxLane + 1;
  const laneLabels: string[] = Array.from({ length: laneCount }, (_, idx) => {
    if (idx === 0) return `主干 · ${baseBranch}`;
    const hasWorking = layoutNodes.some((n) => n.lane === idx && n.node.status === 'working');
    if (hasWorking && layoutNodes.filter((n) => n.lane === idx).length === 1) {
      return '当前工作区';
    }
    return `迭代轨 ${String(idx).padStart(2, '0')}`;
  });

  const width = Math.max(760, currentX + 12);
  const height =
    SWIMLANE_PHASE_HEADER_H +
    20 +
    laneCount * SWIMLANE_NODE_H +
    Math.max(0, laneCount - 1) * SWIMLANE_ROW_GAP +
    SWIMLANE_PAD_BOTTOM;

  return {
    width,
    height,
    laneCount,
    laneLabels,
    phaseBands,
    nodes: layoutNodes,
    edges: layoutEdges,
  };
}

export function computeConnectedLineage(
  selectedNodeId: string | null,
  edges: ChronicleEdge[],
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  if (!selectedNodeId) return { nodeIds, edgeIds };

  nodeIds.add(selectedNodeId);

  // 上游追溯
  const upQueue = [selectedNodeId];
  while (upQueue.length > 0) {
    const cur = upQueue.shift()!;
    for (const edge of edges) {
      if (edge.toId === cur && !edgeIds.has(edge.id)) {
        edgeIds.add(edge.id);
        if (!nodeIds.has(edge.fromId)) {
          nodeIds.add(edge.fromId);
          upQueue.push(edge.fromId);
        }
      }
    }
  }

  // 下游去向
  const downQueue = [selectedNodeId];
  while (downQueue.length > 0) {
    const cur = downQueue.shift()!;
    for (const edge of edges) {
      if (edge.fromId === cur && !edgeIds.has(edge.id)) {
        edgeIds.add(edge.id);
        if (!nodeIds.has(edge.toId)) {
          nodeIds.add(edge.toId);
          downQueue.push(edge.toId);
        }
      }
    }
  }

  return { nodeIds, edgeIds };
}
