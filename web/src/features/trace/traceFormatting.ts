import {
  LOCAL_SESSION_SOURCES,
  type TraceLane,
  type TraceSessionSummary,
  type TraceSource,
  type TraceStep,
  type TraceStepKind,
  type TraceTokenUsage,
} from '../../types';

export type TraceTimelineMode = 'duration' | 'turn' | 'call';
export type TraceInspectorTab = 'overview' | 'preview' | 'raw';

export interface TraceSourceMeta {
  label: string;
  badge: string;
  colorToken: string;
}

export const TRACE_SOURCE_META: Record<TraceSource, TraceSourceMeta> = {
  codex: { label: 'Codex 会话', badge: 'Codex', colorToken: 'var(--bl-src-codex)' },
  dsh: { label: 'DSH 对话', badge: 'DSH', colorToken: 'var(--bl-src-dsh)' },
  'claude-code': {
    label: 'Claude Code 会话',
    badge: 'Claude Code',
    colorToken: 'var(--bl-src-claude-code)',
  },
  antigravity: {
    label: 'Antigravity 对话',
    badge: 'Antigravity',
    colorToken: 'var(--bl-src-antigravity)',
  },
  'gemini-cli': {
    label: 'Gemini CLI 会话',
    badge: 'Gemini CLI',
    colorToken: 'var(--bl-src-gemini-cli)',
  },
  cursor: { label: 'Cursor 对话', badge: 'Cursor', colorToken: 'var(--bl-src-cursor)' },
  't3-code': { label: 'T3 Code 会话', badge: 'T3 Code', colorToken: 'var(--bl-src-t3-code)' },
  opencode: { label: 'OpenCode 会话', badge: 'OpenCode', colorToken: 'var(--bl-src-opencode)' },
  orca: { label: 'Orca 会话', badge: 'Orca', colorToken: 'var(--bl-src-orca)' },
  'branch-lens-task': {
    label: 'BranchLens 任务',
    badge: '任务',
    colorToken: 'var(--bl-src-task)',
  },
  git: { label: 'Git 记录', badge: 'Git', colorToken: 'var(--muted)' },
};

export const TRACE_SOURCE_ORDER: ReadonlyArray<TraceSource> = [
  ...LOCAL_SESSION_SOURCES,
  'branch-lens-task',
  'git',
];

export interface AvailableTraceSource {
  source: TraceSource;
  label: string;
  badge: string;
  colorToken: string;
  count: number;
}

export function getAvailableTraceSources(
  sessions: ReadonlyArray<TraceSessionSummary>,
): AvailableTraceSource[] {
  const counts = new Map<TraceSource, number>();
  for (const session of sessions) {
    if (!session.source || !TRACE_SOURCE_META[session.source]) continue;
    counts.set(session.source, (counts.get(session.source) ?? 0) + 1);
  }
  const result: AvailableTraceSource[] = [];
  for (const source of TRACE_SOURCE_ORDER) {
    const count = counts.get(source) ?? 0;
    if (count > 0) {
      const meta = TRACE_SOURCE_META[source];
      result.push({
        source,
        label: meta.label,
        badge: meta.badge,
        colorToken: meta.colorToken,
        count,
      });
    }
  }
  return result;
}

export const TRACE_LANE_META: Record<TraceLane, { label: string }> = {
  input: { label: '输入' },
  model: { label: '模型' },
  tool: { label: '工具' },
};

export const TRACE_STEP_KIND_META: Record<TraceStepKind, { label: string }> = {
  system: { label: '系统' },
  user: { label: '用户' },
  thinking: { label: '思考' },
  assistant: { label: '助手' },
  tool_call: { label: '工具调用' },
  tool_result: { label: '工具结果' },
  commit: { label: '提交' },
};

export const TRACE_STATUS_LABELS: Record<TraceStep['status'], string> = {
  ok: '正常',
  error: '失败',
  running: '进行中',
  unknown: '未知',
};

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Format duration strictly from real values; returns null when missing/invalid (never fabricates 0).
 */
export function formatTraceDuration(ms?: number): string | null {
  if (!isFiniteNumber(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  const mins = Math.floor(ms / 60_000);
  const secs = (ms % 60_000) / 1000;
  return `${mins}m ${secs.toFixed(1)}s`;
}

/**
 * Format integer counts/tokens strictly from real values; returns null when missing.
 */
export function formatTraceCount(value?: number): string | null {
  if (!isFiniteNumber(value) || value < 0) return null;
  return Math.round(value).toLocaleString('en-US');
}

export function formatTraceTps(tps?: number): string | null {
  if (!isFiniteNumber(tps) || tps < 0) return null;
  return `${tps.toFixed(1)} tok/s`;
}

export function formatTraceTimestamp(iso?: string): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`;
}

export function hasTokenUsage(tokens?: TraceTokenUsage): boolean {
  if (!tokens) return false;
  return (
    isFiniteNumber(tokens.inputTokens) ||
    isFiniteNumber(tokens.outputTokens) ||
    isFiniteNumber(tokens.cacheReadTokens) ||
    isFiniteNumber(tokens.cacheWriteTokens) ||
    isFiniteNumber(tokens.reasoningTokens) ||
    isFiniteNumber(tokens.totalTokens)
  );
}

export function hasStepTiming(step: TraceStep): boolean {
  return Boolean(
    step.startedAt ||
      isFiniteNumber(step.durationMs) ||
      isFiniteNumber(step.ttftMs) ||
      isFiniteNumber(step.generationMs) ||
      isFiniteNumber(step.tps),
  );
}

export function formatRawPayload(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return raw;
    }
  }
  return raw;
}

export function stepMatchesTraceSearch(step: TraceStep, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  const fields = [
    step.title,
    step.summary,
    step.previewText,
    step.thinkingText,
    step.toolName,
    step.toolArgs,
    step.toolOutput,
    step.model,
  ];
  return fields.some((val) => typeof val === 'string' && val.toLowerCase().includes(normalizedQuery));
}

export interface WaterfallBlock {
  step: TraceStep;
  leftPct: number;
  widthPct: number;
}

export interface WaterfallLayoutResult {
  steps: TraceStep[];
  blocksByLane: Record<TraceLane, WaterfallBlock[]>;
  degradedToEven: boolean;
  turnMarkers: Array<{ turnIndex: number; leftPct: number; widthPct: number }>;
}

const MIN_BLOCK_WIDTH_PCT = 1.6;

/**
 * Filter steps by timeline view mode ('call' removes pure system noise) and compute normalized
 * [0..100%] waterfall coordinates per lane ('input' / 'model' / 'tool').
 */
export function computeWaterfallLayout(
  allSteps: TraceStep[],
  mode: TraceTimelineMode,
): WaterfallLayoutResult {
  const steps = mode === 'call' ? allSteps.filter((s) => s.kind !== 'system') : allSteps;
  const blocksByLane: Record<TraceLane, WaterfallBlock[]> = {
    input: [],
    model: [],
    tool: [],
  };
  const turnMarkers: Array<{ turnIndex: number; leftPct: number; widthPct: number }> = [];

  if (steps.length === 0) {
    return { steps, blocksByLane, degradedToEven: false, turnMarkers };
  }

  if (mode === 'turn') {
    const turnOrder: number[] = [];
    const byTurn = new Map<number, TraceStep[]>();
    for (const s of steps) {
      const list = byTurn.get(s.turnIndex);
      if (list) {
        list.push(s);
      } else {
        turnOrder.push(s.turnIndex);
        byTurn.set(s.turnIndex, [s]);
      }
    }
    const turnWidth = 100 / turnOrder.length;
    turnOrder.forEach((turnIndex, tIdx) => {
      const turnLeft = tIdx * turnWidth;
      turnMarkers.push({ turnIndex, leftPct: turnLeft, widthPct: turnWidth });
      const group = byTurn.get(turnIndex) ?? [];
      const pad = Math.min(0.6, turnWidth * 0.06);
      const innerWidth = Math.max(0.5, turnWidth - pad * 2);
      const slotW = innerWidth / Math.max(1, group.length);
      group.forEach((step, idx) => {
        const rawW = Math.max(MIN_BLOCK_WIDTH_PCT, slotW * 0.88);
        const left = Math.min(100 - rawW, turnLeft + pad + idx * slotW);
        blocksByLane[step.lane].push({ step, leftPct: left, widthPct: Math.min(rawW, 100 - left) });
      });
    });
    return { steps, blocksByLane, degradedToEven: false, turnMarkers };
  }

  if (mode === 'call') {
    const slotW = 100 / steps.length;
    steps.forEach((step, idx) => {
      const widthPct = Math.max(MIN_BLOCK_WIDTH_PCT, Math.min(slotW * 0.86, 100));
      const leftPct = Math.min(100 - widthPct, idx * slotW + slotW * 0.06);
      blocksByLane[step.lane].push({ step, leftPct, widthPct });
    });
    return { steps, blocksByLane, degradedToEven: false, turnMarkers };
  }

  // mode === 'duration': proportional to real offsetMs + durationMs when available
  let hasRealDuration = false;
  let maxEndMs = 0;
  for (const s of steps) {
    const start = isFiniteNumber(s.offsetMs) && s.offsetMs >= 0 ? s.offsetMs : 0;
    const dur = isFiniteNumber(s.durationMs) && s.durationMs > 0 ? s.durationMs : 0;
    if (dur > 0) hasRealDuration = true;
    if (start + dur > maxEndMs) maxEndMs = start + dur;
  }

  if (!hasRealDuration || maxEndMs <= 0) {
    const slotW = 100 / steps.length;
    steps.forEach((step, idx) => {
      const widthPct = Math.max(MIN_BLOCK_WIDTH_PCT, Math.min(slotW * 0.86, 100));
      const leftPct = Math.min(100 - widthPct, idx * slotW + slotW * 0.06);
      blocksByLane[step.lane].push({ step, leftPct, widthPct });
    });
    return { steps, blocksByLane, degradedToEven: true, turnMarkers };
  }

  for (const step of steps) {
    const start = isFiniteNumber(step.offsetMs) && step.offsetMs >= 0 ? step.offsetMs : 0;
    const dur = isFiniteNumber(step.durationMs) && step.durationMs > 0 ? step.durationMs : 0;
    const rawLeft = (start / maxEndMs) * 100;
    const rawWidth = dur > 0 ? (dur / maxEndMs) * 100 : MIN_BLOCK_WIDTH_PCT;
    const widthPct = Math.min(100, Math.max(MIN_BLOCK_WIDTH_PCT, rawWidth));
    const leftPct = Math.max(0, Math.min(100 - widthPct, rawLeft));
    blocksByLane[step.lane].push({ step, leftPct, widthPct });
  }

  return { steps, blocksByLane, degradedToEven: false, turnMarkers };
}

export interface TraceTurnGroup {
  turnIndex: number;
  steps: TraceStep[];
}

export function groupStepsByTurn(steps: TraceStep[]): TraceTurnGroup[] {
  const groups: TraceTurnGroup[] = [];
  const map = new Map<number, TraceTurnGroup>();
  for (const step of steps) {
    let g = map.get(step.turnIndex);
    if (!g) {
      g = { turnIndex: step.turnIndex, steps: [] };
      map.set(step.turnIndex, g);
      groups.push(g);
    }
    g.steps.push(step);
  }
  return groups;
}
