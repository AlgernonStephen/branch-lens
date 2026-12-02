import {
  LOCAL_SESSION_SOURCES,
  type ChronicleConversationSource,
  type ChronicleEdge,
  type ChronicleImpactCategory,
  type ChronicleNode,
  type ChronicleNodeOrigin,
  type ChronicleNodeStatus,
  type ChronicleOriginKind,
  type ChroniclePhase,
  type TraceSource,
} from '../../types';
import { isLocalSessionSource } from '../../ui/sessionSourcesMeta';
import { connectorPath } from './canvas/edges';
import {
  buildGraphAdjacency,
  buildSpanningEdges,
  collapseTrunkMilestones,
  computeBranchCollapseView,
  computeFocusScope,
  computeLineage,
  type CollapsedTrunkSegment,
  type GraphAdjacency,
  type SpanningEdge,
  type TrunkCollapseResult,
} from './canvas/graphView';
import { placeCards } from './canvas/placement';
import { RegionIndex, type Point } from './canvas/regionIndex';

export type ChronicleViewMode = 'swimlane' | 'timeline' | 'trace';
export type ChronicleOriginFilter = 'all' | 'agent' | 'task' | 'ai-git';
export type ChronicleConversationSourceFilter = 'all' | ChronicleConversationSource;
export type ChronicleStatusFilter = 'all' | 'merged' | 'active' | 'trunk' | 'working' | 'archived';
export type ChronicleImpactFilter = 'all' | 'frontend' | 'backend' | 'fullstack' | 'config' | 'docs';

export interface ChronicleFilters {
  phaseId: string;
  originGroup: ChronicleOriginFilter;
  conversationSource: ChronicleConversationSourceFilter;
  statusGroup: ChronicleStatusFilter;
  impact: ChronicleImpactFilter;
}

export const DEFAULT_CHRONICLE_FILTERS: ChronicleFilters = {
  phaseId: 'all',
  originGroup: 'all',
  conversationSource: 'all',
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

export interface ConversationSourceMeta {
  shortLabel: string;
  badgeLabel: string;
  tone: OriginMeta['tone'];
  colorToken: string;
}

export const CONVERSATION_SOURCE_META: Record<
  ChronicleConversationSource,
  ConversationSourceMeta
> = {
  codex: {
    shortLabel: '✦ Codex 对话',
    badgeLabel: 'Codex',
    tone: 'agent',
    colorToken: 'var(--bl-src-codex)',
  },
  dsh: {
    shortLabel: '✦ DSH 对话',
    badgeLabel: 'DSH',
    tone: 'agent',
    colorToken: 'var(--bl-src-dsh)',
  },
  'claude-code': {
    shortLabel: '✦ Claude Code',
    badgeLabel: 'Claude Code',
    tone: 'agent',
    colorToken: 'var(--bl-src-claude-code)',
  },
  antigravity: {
    shortLabel: '✦ Antigravity',
    badgeLabel: 'Antigravity',
    tone: 'agent',
    colorToken: 'var(--bl-src-antigravity)',
  },
  'gemini-cli': {
    shortLabel: '✦ Gemini CLI',
    badgeLabel: 'Gemini CLI',
    tone: 'agent',
    colorToken: 'var(--bl-src-gemini-cli)',
  },
  cursor: {
    shortLabel: '✦ Cursor',
    badgeLabel: 'Cursor',
    tone: 'agent',
    colorToken: 'var(--bl-src-cursor)',
  },
  't3-code': {
    shortLabel: '✦ T3 Code',
    badgeLabel: 'T3 Code',
    tone: 'agent',
    colorToken: 'var(--bl-src-t3-code)',
  },
  opencode: {
    shortLabel: '✦ OpenCode',
    badgeLabel: 'OpenCode',
    tone: 'agent',
    colorToken: 'var(--bl-src-opencode)',
  },
  orca: {
    shortLabel: '✦ Orca',
    badgeLabel: 'Orca',
    tone: 'agent',
    colorToken: 'var(--bl-src-orca)',
  },
  'branch-lens': {
    shortLabel: 'BranchLens 任务',
    badgeLabel: 'BranchLens 任务',
    tone: 'task',
    colorToken: 'var(--bl-src-task)',
  },
  'agent-report': {
    shortLabel: '✦ 外部 Agent 说明',
    badgeLabel: '外部 Agent',
    tone: 'agent',
    colorToken: 'var(--accent)',
  },
  'git-inferred': {
    shortLabel: 'Git 归纳',
    badgeLabel: 'Git 归纳',
    tone: 'git',
    colorToken: 'var(--muted)',
  },
};

export const CONVERSATION_SOURCE_ORDER: ReadonlyArray<ChronicleConversationSource> = [
  ...LOCAL_SESSION_SOURCES,
  'branch-lens',
  'agent-report',
  'git-inferred',
];

export interface AvailableConversationSource {
  source: ChronicleConversationSource;
  label: string;
  shortLabel: string;
  colorToken: string;
  count: number;
}

export function getAvailableConversationSources(
  nodes: ReadonlyArray<ChronicleNode>,
): AvailableConversationSource[] {
  const counts = new Map<ChronicleConversationSource, number>();
  for (const node of nodes) {
    const src = node.origin.conversationSource;
    if (!src || !CONVERSATION_SOURCE_META[src]) continue;
    counts.set(src, (counts.get(src) ?? 0) + 1);
  }
  const result: AvailableConversationSource[] = [];
  for (const source of CONVERSATION_SOURCE_ORDER) {
    const count = counts.get(source) ?? 0;
    if (count > 0) {
      const meta = CONVERSATION_SOURCE_META[source];
      result.push({
        source,
        label: meta.badgeLabel,
        shortLabel: meta.shortLabel,
        colorToken: meta.colorToken,
        count,
      });
    }
  }
  return result;
}

export function resolveTraceSourceFromChronicleNode(node: ChronicleNode): TraceSource {
  if (node.evidence.taskId) return 'branch-lens-task';
  const reqSrc = node.requirementMeta?.conversationSource;
  if (isLocalSessionSource(reqSrc)) return reqSrc;
  const originSrc = node.origin.conversationSource;
  if (isLocalSessionSource(originSrc)) return originSrc;
  return 'git';
}

export const UNRECORDED_REQUIREMENT_PLACEHOLDER = '原始需求尚未记录';

const AUTO_OVERVIEW_PREFIX_RE =
  /^(?:按对话需求梳理|按分支梳理|按完整提交梳理|完整提交视图|完整提交粒度视图|共梳理|系统梳理)/;

/**
 * REQ-027 Sub-item A: Detect auto-generated statistical overview sentences that merely
 * repeat the right-side stats pill. Keep only genuine human/agent-authored project overviews.
 */
export function isRedundantAutoOverview(chronicle: {
  overview?: string | null;
  primaryOrigin?: ChronicleOriginKind;
}): boolean {
  const text = chronicle.overview?.trim() ?? '';
  if (!text) return true;
  if (AUTO_OVERVIEW_PREFIX_RE.test(text)) return true;
  if (chronicle.primaryOrigin !== 'agent-chronicle') return true;
  return false;
}

export function hasRecordedNodeRequirement(node: ChronicleNode): boolean {
  if (typeof node.hasRecordedRequirement === 'boolean') {
    return node.hasRecordedRequirement;
  }
  const trimmed = node.requirementOrigin?.trim() ?? '';
  return Boolean(trimmed && trimmed !== UNRECORDED_REQUIREMENT_PLACEHOLDER);
}

export function resolveOriginTone(origin: ChronicleNodeOrigin): OriginMeta['tone'] {
  if (origin.conversationSource && CONVERSATION_SOURCE_META[origin.conversationSource]) {
    return CONVERSATION_SOURCE_META[origin.conversationSource].tone;
  }
  return ORIGIN_META[origin.kind]?.tone ?? 'git';
}

export function formatOriginBadgeText(origin: ChronicleNodeOrigin): string {
  if (origin.conversationSource && CONVERSATION_SOURCE_META[origin.conversationSource]) {
    return CONVERSATION_SOURCE_META[origin.conversationSource].shortLabel;
  }
  const base = origin.label || ORIGIN_META[origin.kind]?.shortLabel || origin.kind;
  const prefix = origin.kind === 'agent-chronicle' || origin.kind === 'agent-report' ? '✦ ' : '';
  const suffix = origin.agentName ? ` · ${origin.agentName}` : '';
  return `${prefix}${base}${suffix}`;
}

/**
 * Strip raw Markdown formatting noise for compact 2-line canvas card previews.
 * Strictly for card preview text — never applied to full raw prompts in the detail drawer.
 */
export function sanitizeChroniclePreviewText(text: string): string {
  if (!text) return '';
  const normalized = text.replace(/\r\n?/g, '\n');
  const cleanedLines = normalized
    .split('\n')
    .map((line) => {
      let s = line.trim();
      if (!s) return '';
      if (/^```[\w-]*$/.test(s)) return '';
      let prev = '';
      while (s !== prev) {
        prev = s;
        s = s
          .replace(/^>+\s*/, '')
          .replace(/^#{1,6}\s+/, '')
          .replace(/^[-*+]\s+/, '');
      }
      return s;
    })
    .filter(Boolean);

  let out = cleanedLines.join(' ');
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  out = out.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  out = out.replace(/`+([^`]+)`+/g, '$1');
  out = out.replace(/\*\*((?:(?!\*\*).)+)\*\*/g, '$1');
  out = out.replace(/__((?:(?!__).)+)__/g, '$1');
  out = out.replace(/~~((?:(?!~~).)+)~~/g, '$1');
  out = out.replace(
    /(^|[\s([{"'「（])\*([^*\s][^*]*?)\*(?=[\s)\]}",.!?;:，。！？；：」）、]|$)/g,
    '$1$2',
  );
  out = out.replace(
    /(^|[\s([{"'「（])_([^_\s][^_]*?)_(?=[\s)\]}",.!?;:，。！？；：」）、]|$)/g,
    '$1$2',
  );
  return out.replace(/\s+/g, ' ').trim();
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
    (Boolean(filters.conversationSource) && filters.conversationSource !== 'all') ||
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
    if (filters.conversationSource && filters.conversationSource !== 'all') {
      if (node.origin.conversationSource !== filters.conversationSource) return false;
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
export const SWIMLANE_STICKY_PILL_H = 20;
export const SWIMLANE_STICKY_PILL_GUTTER_OFFSET = 13;
export const SWIMLANE_PHASE_HEADER_H = 70;
export const SWIMLANE_PHASE_HEADER_SUMMARY_H = 108;
export const SWIMLANE_PHASE_PAD_X = 20;
export const SWIMLANE_PHASE_GAP = 18;
export const SWIMLANE_PAD_BOTTOM = 28;
export const COLLAPSED_LEAD_TRAIL_SLOT_W = 156;
export const COLLAPSED_MIDDLE_MIN_GAP = 156;

export interface LayoutNode {
  id: string;
  node: ChronicleNode;
  col: number;
  lane: number;
  x: number;
  y: number;
  cx: number;
  cy: number;
  position: Point;
  positionLocked: boolean;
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
  id: string;
  fromId: string;
  toId: string;
  edge: SpanningEdge;
  from: LayoutNode;
  to: LayoutNode;
  path: string;
  spanning: boolean;
}

export interface LayoutCollapsedSegment {
  segment: CollapsedTrunkSegment;
  kind: 'leading' | 'middle' | 'trailing';
  x: number;
  y: number;
  lineStartX?: number;
  lineEndX?: number;
}

export interface SwimlaneLayoutOptions {
  filters?: ChronicleFilters;
  focusedNodeId?: string | null;
  trunkCollapseEnabled?: boolean;
  expandedTrunkSegmentIds?: ReadonlySet<string>;
  collapsedBranchIds?: ReadonlySet<string>;
  lockedPositions?: Readonly<Record<string, Point>>;
  /** Optional precomputed trunk collapse result shared with toolbar summary to avoid duplicate computation. */
  trunkFold?: TrunkCollapseResult;
  /** Whether to expand phase headers to display human-readable phase/day summaries (REQ-036, default true). */
  showPhaseSummary?: boolean;
}

export interface SwimlaneLayout {
  width: number;
  height: number;
  /** Single source of truth for the vertical band header height (compact 70px or summary-expanded 108px). */
  phaseHeaderHeight: number;
  laneCount: number;
  laneLabels: string[];
  /** True when Lane 0 (`主干 · baseBranch`) has visible nodes or collapsed trunk segments; false when compacted away. */
  hasTrunkLane: boolean;
  phaseBands: LayoutPhaseBand[];
  nodes: LayoutNode[];
  allStructuralNodes: LayoutNode[];
  nodeById: Map<string, LayoutNode>;
  edges: LayoutEdge[];
  regionIndex: RegionIndex<LayoutNode>;
  adjacency: GraphAdjacency;
  childCounts: Map<string, number>;
  descendantCounts: Map<string, number>;
  collapsedSegments: LayoutCollapsedSegment[];
  hiddenTrunkCount: number;
  keptTrunkColumns: number;
}

/**
 * Layout-first, filter-later swimlane engine:
 * 1. Applies structural trunk milestone folding (when enabled).
 * 2. Computes deterministic natural (x, y) coordinates on the full structural
 *    graph (preserving phase bands & lane 0 = trunk) and resolves overlaps via
 *    RegionIndex + user-locked positions.
 * 3. Applies filter, focus scope, and branch subtree collapse strictly as a
 *    visibility mask — remaining node coordinates NEVER shift.
 * 4. Synthesizes dashed spanning edges across hidden intermediate nodes and
 *    computes all paths through the canonical `connectorPath` implementation.
 */
export function computeSwimlaneLayout(
  phases: ChroniclePhase[],
  allNodes: ChronicleNode[],
  allEdges: ChronicleEdge[],
  baseBranch: string,
  options: SwimlaneLayoutOptions = {},
): SwimlaneLayout {
  const emptyIndex = new RegionIndex<LayoutNode>(1024, SWIMLANE_NODE_W, SWIMLANE_NODE_H);
  const emptyAdjacency = buildGraphAdjacency([], []);
  if (allNodes.length === 0) {
    return {
      width: 640,
      height: 260,
      phaseHeaderHeight: SWIMLANE_PHASE_HEADER_H,
      laneCount: 1,
      laneLabels: [`主干 · ${baseBranch}`],
      hasTrunkLane: true,
      phaseBands: [],
      nodes: [],
      allStructuralNodes: [],
      nodeById: new Map(),
      edges: [],
      regionIndex: emptyIndex,
      adjacency: emptyAdjacency,
      childCounts: new Map(),
      descendantCounts: new Map(),
      collapsedSegments: [],
      hiddenTrunkCount: 0,
      keptTrunkColumns: 0,
    };
  }

  // 1. Structural trunk milestone folding (reuse precomputed result when supplied)
  const trunkFold =
    options.trunkFold ??
    collapseTrunkMilestones(allNodes, allEdges, {
      enabled: Boolean(options.trunkCollapseEnabled),
      expandedSegmentIds: options.expandedTrunkSegmentIds,
    });
  const structuralNodes = trunkFold.nodes;
  const structuralEdges = trunkFold.edges;

  const incomingById = new Map<string, ChronicleEdge[]>();
  for (const edge of structuralEdges) {
    const list = incomingById.get(edge.toId) ?? [];
    list.push(edge);
    incomingById.set(edge.toId, list);
  }

  // 2. Group ALL structural nodes by phase (never filtered before layout!)
  const orderedPhases = [...phases].sort((a, b) => a.order - b.order);
  const knownPhaseIds = new Set(orderedPhases.map((p) => p.id));
  const orphanNodes = structuralNodes.filter((n) => !knownPhaseIds.has(n.phaseId));
  const effectivePhases: Array<{ phase: ChroniclePhase; nodes: ChronicleNode[] }> = [];

  for (const phase of orderedPhases) {
    const inPhase = structuralNodes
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
    let set = occupied.get(col);
    if (!set) {
      set = new Set<number>();
      occupied.set(col, set);
    }
    set.add(lane);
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

  // Directly inspect trunkFold.segments to reserve zero-overlap slots for leading, middle (intra & cross-phase), and trailing pills.
  const leadingSlotBeforeCol = new Set<number>();
  const middleFromColByToCol = new Map<number, number>();
  const trailingSlotAfterCol = new Set<number>();

  for (const seg of trunkFold.segments) {
    const fromCol = seg.fromNodeId ? nodeCol.get(seg.fromNodeId) : undefined;
    const toCol = seg.toNodeId ? nodeCol.get(seg.toNodeId) : undefined;
    if (fromCol === undefined && toCol !== undefined) {
      leadingSlotBeforeCol.add(toCol);
    } else if (fromCol !== undefined && toCol !== undefined) {
      const prev = middleFromColByToCol.get(toCol);
      middleFromColByToCol.set(toCol, prev === undefined ? fromCol : Math.max(prev, fromCol));
    } else if (fromCol !== undefined && toCol === undefined) {
      trailingSlotAfterCol.add(fromCol);
    }
  }

  // Compute column X positions with dedicated slots for all collapsed trunk segment pills.
  const colX = new Map<number, number>();
  const phaseBands: LayoutPhaseBand[] = [];
  let currentX = SWIMLANE_LEFT_RAIL;

  for (const span of phaseSpans) {
    // Cross-phase middle collapsed segment: guarantee net gap >= COLLAPSED_MIDDLE_MIN_GAP before span.startCol.
    const crossFromCol = middleFromColByToCol.get(span.startCol);
    if (crossFromCol !== undefined && crossFromCol < span.startCol) {
      const fromColX = colX.get(crossFromCol);
      if (fromColX !== undefined) {
        const projectedToX = currentX + SWIMLANE_PHASE_PAD_X;
        const projectedGap = projectedToX - (fromColX + SWIMLANE_NODE_W);
        if (projectedGap < COLLAPSED_MIDDLE_MIN_GAP) {
          currentX += COLLAPSED_MIDDLE_MIN_GAP - projectedGap;
        }
      }
    }

    const bandX = currentX;
    let cursorX = bandX + SWIMLANE_PHASE_PAD_X;
    for (let c = span.startCol; c <= span.endCol; c += 1) {
      if (c === span.startCol) {
        if (leadingSlotBeforeCol.has(c)) {
          cursorX += COLLAPSED_LEAD_TRAIL_SLOT_W;
        }
      } else {
        let gap = SWIMLANE_COL_GAP;
        if (leadingSlotBeforeCol.has(c)) {
          gap = Math.max(gap, COLLAPSED_LEAD_TRAIL_SLOT_W);
        }
        const intraFromCol = middleFromColByToCol.get(c);
        if (intraFromCol !== undefined) {
          const fromColX = colX.get(intraFromCol);
          if (fromColX !== undefined) {
            const projectedToX = cursorX + gap;
            const projectedGap = projectedToX - (fromColX + SWIMLANE_NODE_W);
            if (projectedGap < COLLAPSED_MIDDLE_MIN_GAP) {
              gap += COLLAPSED_MIDDLE_MIN_GAP - projectedGap;
            }
          }
        }
        cursorX += gap;
      }
      colX.set(c, cursorX);
      cursorX += SWIMLANE_NODE_W;
    }

    // Trailing collapsed segment at the right end of this phase band: reserve full slot inside bandWidth.
    if (trailingSlotAfterCol.has(span.endCol)) {
      cursorX += COLLAPSED_LEAD_TRAIL_SLOT_W;
    }

    const bandWidth = cursorX - bandX + SWIMLANE_PHASE_PAD_X;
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

  // 3. Evaluate visibility masks FIRST (depends strictly on graph structure/options, never on coordinates)
  //    so empty Lane 0 (主干) can be compacted cleanly BEFORE placeCards resolves locked positions.
  const focusScope = computeFocusScope(
    structuralNodes,
    structuralEdges,
    options.focusedNodeId ?? null,
  );
  const branchCollapse = computeBranchCollapseView(
    structuralNodes,
    structuralEdges,
    options.collapsedBranchIds ?? new Set<string>(),
  );
  const filteredSet =
    options.filters && hasActiveFilters(options.filters)
      ? new Set(filterChronicleNodes(structuralNodes, options.filters).map((n) => n.id))
      : null;

  const visibleIdSet = new Set<string>();
  let hasVisibleLane0Node = false;
  let minVisibleLane = Infinity;
  let maxVisibleRawLane = 0;

  for (const node of structuralNodes) {
    if (focusScope !== null && !focusScope.has(node.id)) continue;
    if (branchCollapse.hiddenIds.has(node.id)) continue;
    if (filteredSet !== null && !filteredSet.has(node.id)) continue;
    visibleIdSet.add(node.id);
    const lane = nodeLane.get(node.id) ?? 0;
    if (lane === 0) hasVisibleLane0Node = true;
    if (lane < minVisibleLane) minVisibleLane = lane;
    if (lane > maxVisibleRawLane) maxVisibleRawLane = lane;
  }

  const hasVisibleTrunkSegment = trunkFold.segments.some((seg) => {
    const hasFrom = Boolean(seg.fromNodeId && visibleIdSet.has(seg.fromNodeId));
    const hasTo = Boolean(seg.toNodeId && visibleIdSet.has(seg.toNodeId));
    if (seg.fromNodeId && seg.toNodeId) return hasFrom && hasTo;
    if (!seg.fromNodeId && seg.toNodeId) return hasTo;
    if (seg.fromNodeId && !seg.toNodeId) return hasFrom;
    return false;
  });

  // REQ-024: When Lane 0 has zero visible content (nodes or collapsed trunk segments) and
  // other lanes (lane >= 1) are visible, compact empty leading lane(s) upward so no blank
  // `主干 · baseBranch` row or label remains at the top.
  const compactEmptyTrunk =
    visibleIdSet.size > 0 && !hasVisibleLane0Node && !hasVisibleTrunkSegment && minVisibleLane >= 1;
  const laneShift = compactEmptyTrunk ? minVisibleLane : 0;
  const hasTrunkLane = !compactEmptyTrunk;

  const showPhaseSummary = options.showPhaseSummary !== false;
  const hasAnyPhaseSummary =
    showPhaseSummary && phaseBands.some((band) => Boolean(band.phase.summary?.trim()));
  const phaseHeaderHeight = hasAnyPhaseSummary
    ? SWIMLANE_PHASE_HEADER_SUMMARY_H
    : SWIMLANE_PHASE_HEADER_H;

  // 4. Place nodes with RegionIndex collision resolution + locked user positions.
  //    When empty Lane 0 is compacted away, place only visible items so hidden Lane 0 nodes
  //    never collide with the compacted top iteration row.
  const naturalItems = phaseSpans.flatMap((span) =>
    span.nodes.map((node) => {
      const col = nodeCol.get(node.id) ?? 0;
      const rawLane = nodeLane.get(node.id) ?? 0;
      const effectiveLane = compactEmptyTrunk ? Math.max(0, rawLane - laneShift) : rawLane;
      const x = colX.get(col) ?? SWIMLANE_LEFT_RAIL;
      const y =
        phaseHeaderHeight + 20 + effectiveLane * (SWIMLANE_NODE_H + SWIMLANE_ROW_GAP);
      return {
        id: node.id,
        node,
        col,
        lane: effectiveLane,
        rawLane,
        naturalPosition: { x, y },
      };
    }),
  );

  const itemsForPlacement = compactEmptyTrunk
    ? naturalItems.filter((item) => visibleIdSet.has(item.id))
    : naturalItems;

  const placed = placeCards(itemsForPlacement, options.lockedPositions ?? {}, {
    width: SWIMLANE_NODE_W,
    height: SWIMLANE_NODE_H,
    gapY: SWIMLANE_ROW_GAP,
    minY: phaseHeaderHeight + 20,
  });
  const placedById = new Map(placed.map((item) => [item.id, item]));

  const effectiveMaxLane = compactEmptyTrunk
    ? Math.max(0, maxVisibleRawLane - laneShift)
    : maxLane;

  const allStructuralLayoutNodes: LayoutNode[] = [];
  const structuralLayoutById = new Map<string, LayoutNode>();
  const visibleNodes: LayoutNode[] = [];
  const regionIndex = new RegionIndex<LayoutNode>(1024, SWIMLANE_NODE_W, SWIMLANE_NODE_H);

  let maxRight = currentX + 12;
  let maxBottom =
    phaseHeaderHeight +
    20 +
    (effectiveMaxLane + 1) * SWIMLANE_NODE_H +
    Math.max(0, effectiveMaxLane) * SWIMLANE_ROW_GAP +
    SWIMLANE_PAD_BOTTOM;

  for (const natural of naturalItems) {
    const resolved = placedById.get(natural.id);
    const position = resolved ? resolved.position : natural.naturalPosition;
    const positionLocked = resolved ? resolved.positionLocked : false;
    const layoutNode: LayoutNode = {
      id: natural.id,
      node: natural.node,
      col: natural.col,
      lane: natural.lane,
      x: position.x,
      y: position.y,
      cx: position.x + SWIMLANE_NODE_W / 2,
      cy: position.y + SWIMLANE_NODE_H / 2,
      position,
      positionLocked,
    };
    allStructuralLayoutNodes.push(layoutNode);
    structuralLayoutById.set(natural.id, layoutNode);
    if (visibleIdSet.has(natural.id)) {
      visibleNodes.push(layoutNode);
      regionIndex.set(layoutNode);
      maxRight = Math.max(maxRight, position.x + SWIMLANE_NODE_W + 48);
      maxBottom = Math.max(maxBottom, position.y + SWIMLANE_NODE_H + SWIMLANE_PAD_BOTTOM);
    } else if (!compactEmptyTrunk) {
      maxRight = Math.max(maxRight, position.x + SWIMLANE_NODE_W + 48);
      maxBottom = Math.max(maxBottom, position.y + SWIMLANE_NODE_H + SWIMLANE_PAD_BOTTOM);
    }
  }

  // 5. Spanning edges across hidden intermediate nodes + canonical connectorPath
  const spanningEdges = buildSpanningEdges(structuralEdges, visibleIdSet);
  const layoutEdges: LayoutEdge[] = [];
  for (const edge of spanningEdges) {
    const from = structuralLayoutById.get(edge.fromId);
    const to = structuralLayoutById.get(edge.toId);
    if (!from || !to) continue;
    const path = connectorPath(from.position, to.position, SWIMLANE_NODE_W, SWIMLANE_NODE_H);
    layoutEdges.push({
      id: edge.id,
      fromId: edge.fromId,
      toId: edge.toId,
      edge,
      from,
      to,
      path,
      spanning: edge.spanning,
    });
  }

  // Compute world positions of visible collapsed trunk segment pills (and leading/trailing trunk guide extents)
  const collapsedSegments: LayoutCollapsedSegment[] = [];
  for (const seg of trunkFold.segments) {
    const fromNode = seg.fromNodeId ? structuralLayoutById.get(seg.fromNodeId) : undefined;
    const toNode = seg.toNodeId ? structuralLayoutById.get(seg.toNodeId) : undefined;
    if (fromNode && toNode && visibleIdSet.has(fromNode.id) && visibleIdSet.has(toNode.id)) {
      collapsedSegments.push({
        segment: seg,
        kind: 'middle',
        x: (fromNode.x + SWIMLANE_NODE_W + toNode.x) / 2,
        y: (fromNode.cy + toNode.cy) / 2,
      });
    } else if (!fromNode && toNode && visibleIdSet.has(toNode.id)) {
      const slotLeft = toNode.x - COLLAPSED_LEAD_TRAIL_SLOT_W;
      const pillX = slotLeft + COLLAPSED_LEAD_TRAIL_SLOT_W / 2;
      collapsedSegments.push({
        segment: seg,
        kind: 'leading',
        x: pillX,
        y: toNode.cy,
        lineStartX: Math.max(SWIMLANE_LEFT_RAIL + 8, slotLeft + 10),
        lineEndX: toNode.x,
      });
    } else if (fromNode && !toNode && visibleIdSet.has(fromNode.id)) {
      const slotLeft = fromNode.x + SWIMLANE_NODE_W;
      const pillX = slotLeft + COLLAPSED_LEAD_TRAIL_SLOT_W / 2;
      const slotRight = slotLeft + COLLAPSED_LEAD_TRAIL_SLOT_W;
      collapsedSegments.push({
        segment: seg,
        kind: 'trailing',
        x: pillX,
        y: fromNode.cy,
        lineStartX: slotLeft,
        lineEndX: slotRight - 10,
      });
      maxRight = Math.max(maxRight, slotRight + SWIMLANE_PHASE_PAD_X + 12);
    }
  }

  const laneCount = effectiveMaxLane + 1;
  const laneLabels: string[] = Array.from({ length: laneCount }, (_, idx) => {
    const rawLaneIdx = idx + laneShift;
    if (hasTrunkLane && rawLaneIdx === 0) return `主干 · ${baseBranch}`;
    const laneNodes = (compactEmptyTrunk ? visibleNodes : allStructuralLayoutNodes).filter(
      (n) => n.lane === idx,
    );
    const hasWorking = laneNodes.some((n) => n.node.status === 'working');
    if (hasWorking && laneNodes.length === 1) {
      return '当前工作区';
    }
    return `迭代轨 ${String(rawLaneIdx).padStart(2, '0')}`;
  });

  const adjacency = buildGraphAdjacency(
    visibleNodes.map((ln) => ln.node),
    layoutEdges.map((le) => le.edge),
  );

  return {
    width: Math.max(760, maxRight),
    height: maxBottom,
    phaseHeaderHeight,
    laneCount,
    laneLabels,
    hasTrunkLane,
    phaseBands,
    nodes: visibleNodes,
    allStructuralNodes: allStructuralLayoutNodes,
    nodeById: structuralLayoutById,
    edges: layoutEdges,
    regionIndex,
    adjacency,
    childCounts: branchCollapse.childCounts,
    descendantCounts: branchCollapse.descendantCounts,
    collapsedSegments,
    hiddenTrunkCount: trunkFold.hiddenTrunkIds.size,
    keptTrunkColumns: trunkFold.keptTrunkIds.size,
  };
}

export function computeConnectedLineage(
  selectedNodeId: string | null,
  edges: ChronicleEdge[],
  nodesOrAdjacency?: ReadonlyArray<ChronicleNode> | GraphAdjacency,
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  if (!selectedNodeId) return { nodeIds: new Set(), edgeIds: new Set() };
  if (nodesOrAdjacency && !Array.isArray(nodesOrAdjacency)) {
    return computeLineage(selectedNodeId, nodesOrAdjacency as GraphAdjacency);
  }
  const nodes: ChronicleNode[] = Array.isArray(nodesOrAdjacency)
    ? (nodesOrAdjacency as ChronicleNode[])
    : Array.from(new Set(edges.flatMap((e) => [e.fromId, e.toId]))).map((id) => ({
        id,
        phaseId: '',
        ref: id,
        title: id,
        sha: '',
        shortSha: '',
        parentRef: '',
        mergeBaseSha: '',
        status: id.startsWith('trunk:') ? 'trunk' : 'active',
        timestamp: '',
        requirementOrigin: '',
        summary: '',
        improvements: [],
        impactCategory: 'unknown',
        origin: { kind: 'git-static', label: '' },
        evidence: { commitShas: [], changedFilesCount: 0 },
      }));
  const adjacency = buildGraphAdjacency(nodes, edges);
  return computeLineage(selectedNodeId, adjacency);
}
