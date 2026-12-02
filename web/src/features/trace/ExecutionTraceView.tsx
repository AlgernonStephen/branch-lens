import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  GitCommitHorizontal,
  Search,
  Settings2,
  Sparkles,
  Terminal,
  User,
  Wrench,
  X,
} from 'lucide-react';
import '../../styles/features/trace.css';
import { api } from '../../api';
import { useRepoStore } from '../../stores';
import type {
  ExecutionTrace,
  TraceLane,
  TraceSessionSummary,
  TraceSource,
  TraceStep,
  TraceStepKind,
} from '../../types';
import { LiquidSelect, type LiquidSelectOption } from '../../ui/LiquidSelect';
import { copyTextToClipboard } from '../../ui/clipboard';
import { SafeMarkdown } from '../tasks/SafeMarkdown';
import {
  TRACE_LANE_META,
  TRACE_SOURCE_META,
  TRACE_STATUS_LABELS,
  TRACE_STEP_KIND_META,
  computeWaterfallLayout,
  formatRawPayload,
  formatTraceCount,
  formatTraceDuration,
  formatTraceTimestamp,
  formatTraceTps,
  getAvailableTraceSources,
  groupStepsByTurn,
  hasStepTiming,
  hasTokenUsage,
  isFiniteNumber,
  stepMatchesTraceSearch,
  type TraceInspectorTab,
  type TraceTimelineMode,
} from './traceFormatting';

export interface ChronicleTraceTarget {
  source?: TraceSource;
  sessionId?: string;
  taskId?: string;
  nodeId?: string;
  turnIndex?: number;
}

export interface ExecutionTraceViewProps {
  mode: 'chronicle' | 'task';
  repoKey?: string;
  target?: ChronicleTraceTarget | null;
  onTargetChange?: (next: ChronicleTraceTarget | null) => void;
  onBackToCanvas?: () => void;
  taskId?: string;
  compact?: boolean;
}

const LANE_ORDER: readonly TraceLane[] = ['input', 'model', 'tool'];

const TRACE_VIRTUALIZE_STEP_THRESHOLD = 80;
const TRACE_TURN_HEAD_HEIGHT = 28;
const TRACE_STEP_ROW_HEIGHT = 34;
const TRACE_DEFAULT_VIEWPORT_HEIGHT = 600;
const TRACE_OVERSCAN_ROWS = 12;

type VirtualTraceRow =
  | { kind: 'turn-head'; key: string; turnIndex: number; stepCount: number; height: number }
  | { kind: 'step'; key: string; step: TraceStep; height: number };

function findTraceRowIndex(offsets: number[], targetOffset: number): number {
  const count = offsets.length - 1;
  if (count <= 0 || targetOffset <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= targetOffset) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

function computeTraceVirtualRange(
  offsets: number[],
  scrollTop: number,
  viewportHeight: number,
): { start: number; end: number } {
  const count = offsets.length - 1;
  if (count <= 0) return { start: 0, end: 0 };
  const safeTop = Math.max(0, scrollTop);
  const safeHeight = viewportHeight > 0 ? viewportHeight : TRACE_DEFAULT_VIEWPORT_HEIGHT;
  const firstVisible = findTraceRowIndex(offsets, safeTop);
  const lastVisible = findTraceRowIndex(offsets, safeTop + safeHeight);
  return {
    start: Math.max(0, firstVisible - TRACE_OVERSCAN_ROWS),
    end: Math.min(count, lastVisible + 1 + TRACE_OVERSCAN_ROWS),
  };
}

const StepKindIcon: React.FC<{ kind: TraceStepKind }> = ({ kind }) => {
  switch (kind) {
    case 'system':
      return <Settings2 size={13} className="bl-tr-step-icon" aria-hidden="true" />;
    case 'user':
      return <User size={13} className="bl-tr-step-icon" aria-hidden="true" />;
    case 'thinking':
      return <Brain size={13} className="bl-tr-step-icon" aria-hidden="true" />;
    case 'assistant':
      return <Sparkles size={13} className="bl-tr-step-icon" aria-hidden="true" />;
    case 'tool_call':
      return <Wrench size={13} className="bl-tr-step-icon" aria-hidden="true" />;
    case 'tool_result':
      return <Terminal size={13} className="bl-tr-step-icon" aria-hidden="true" />;
    case 'commit':
      return <GitCommitHorizontal size={13} className="bl-tr-step-icon" aria-hidden="true" />;
  }
};

function makeSessionKey(s: TraceSessionSummary): string {
  return `${s.source}::${s.id}`;
}

export const ExecutionTraceView: React.FC<ExecutionTraceViewProps> = ({
  mode,
  repoKey,
  target = null,
  onTargetChange,
  onBackToCanvas,
  taskId,
  compact = false,
}) => {
  const [trace, setTrace] = useState<ExecutionTrace | null>(null);
  const [sessions, setSessions] = useState<TraceSessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [timelineMode, setTimelineMode] = useState<TraceTimelineMode>('duration');
  const [sourceFilter, setSourceFilter] = useState<'all' | TraceSource>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<TraceInspectorTab>('overview');
  const [thinkingExpanded, setThinkingExpanded] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const sessionSources = useRepoStore((s) => s.config?.sessionSources);
  const sessionSourcesKey = useMemo(
    () => (sessionSources ? JSON.stringify(sessionSources) : ''),
    [sessionSources],
  );
  const prevSessionSourcesKeyRef = useRef(sessionSourcesKey);

  const reqSeqRef = useRef(0);
  const stepListRef = useRef<HTMLDivElement>(null);
  const stepButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const copyTimerRef = useRef<number>(0);
  const [stepListViewportHeight, setStepListViewportHeight] = useState(
    TRACE_DEFAULT_VIEWPORT_HEIGHT,
  );

  const targetSource = target?.source;
  const targetSessionId = target?.sessionId;
  const targetTaskId = target?.taskId;
  const targetNodeId = target?.nodeId;
  const targetTurnIndex = target?.turnIndex;

  const loadTrace = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res =
        mode === 'task'
          ? taskId
            ? await api.getTaskTrace(taskId)
            : { repoPath: '', trace: null, sessions: [] }
          : await api.getChronicleTrace({
              source: targetSource,
              sessionId: targetSessionId,
              taskId: targetTaskId,
              nodeId: targetNodeId,
              turnIndex: targetTurnIndex,
            });
      if (seq !== reqSeqRef.current) return;
      setTrace(res.trace ?? null);
      setSessions(Array.isArray(res.sessions) ? res.sessions : []);

      const nextSteps = res.trace?.steps ?? [];
      const preferredTurn =
        typeof res.focusTurnIndex === 'number'
          ? res.focusTurnIndex
          : typeof targetTurnIndex === 'number'
            ? targetTurnIndex
            : undefined;
      let initialStep: TraceStep | undefined;
      if (preferredTurn !== undefined) {
        initialStep = nextSteps.find((s) => s.turnIndex === preferredTurn);
      }
      if (!initialStep) {
        initialStep = nextSteps[0];
      }
      setSelectedStepId(initialStep?.id ?? null);
      setThinkingExpanded(false);
      setLoading(false);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
      setLoading(false);
    }
  }, [mode, taskId, targetSource, targetSessionId, targetTaskId, targetNodeId, targetTurnIndex]);

  useEffect(() => {
    void loadTrace();
  }, [loadTrace, repoKey]);

  useEffect(() => {
    setSourceFilter('all');
  }, [repoKey]);

  useEffect(() => {
    if (
      prevSessionSourcesKeyRef.current &&
      sessionSourcesKey &&
      prevSessionSourcesKeyRef.current !== sessionSourcesKey &&
      mode === 'chronicle'
    ) {
      void loadTrace();
    }
    prevSessionSourcesKeyRef.current = sessionSourcesKey;
  }, [sessionSourcesKey, mode, loadTrace]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== 0) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  const deferredSearchQuery = useDeferredValue(searchQuery);
  const normalizedQuery = deferredSearchQuery.trim().toLowerCase();

  const waterfall = useMemo(
    () => computeWaterfallLayout(trace?.steps ?? [], timelineMode),
    [trace?.steps, timelineMode],
  );

  const filteredSteps = useMemo(() => {
    if (!normalizedQuery) return waterfall.steps;
    return waterfall.steps.filter((step) => stepMatchesTraceSearch(step, normalizedQuery));
  }, [waterfall.steps, normalizedQuery]);

  const matchedStepIds = useMemo(() => {
    if (!normalizedQuery) return null;
    return new Set(filteredSteps.map((s) => s.id));
  }, [filteredSteps, normalizedQuery]);

  const turnGroups = useMemo(() => groupStepsByTurn(filteredSteps), [filteredSteps]);

  const isStepListVirtualized = filteredSteps.length > TRACE_VIRTUALIZE_STEP_THRESHOLD;

  const virtualStepRows = useMemo(() => {
    const rows: VirtualTraceRow[] = [];
    const stepOffsetById = new Map<string, { top: number; height: number }>();
    let offset = 0;
    const offsets: number[] = [0];
    for (const group of turnGroups) {
      rows.push({
        kind: 'turn-head',
        key: `turn-${group.turnIndex}`,
        turnIndex: group.turnIndex,
        stepCount: group.steps.length,
        height: TRACE_TURN_HEAD_HEIGHT,
      });
      offset += TRACE_TURN_HEAD_HEIGHT;
      offsets.push(offset);
      for (const step of group.steps) {
        stepOffsetById.set(step.id, { top: offset, height: TRACE_STEP_ROW_HEIGHT });
        rows.push({
          kind: 'step',
          key: step.id,
          step,
          height: TRACE_STEP_ROW_HEIGHT,
        });
        offset += TRACE_STEP_ROW_HEIGHT;
        offsets.push(offset);
      }
    }
    return { rows, offsets, totalHeight: offset, stepOffsetById };
  }, [turnGroups]);

  const virtualStepWindowKey = `${trace?.id ?? ''}::${timelineMode}::${normalizedQuery}::${virtualStepRows.rows.length}::${stepListViewportHeight}`;
  const [stepRangeState, setStepRangeState] = useState<{
    key: string;
    start: number;
    end: number;
  }>({ key: '', start: 0, end: 0 });

  const activeStepRange = useMemo(() => {
    if (!isStepListVirtualized) {
      return { start: 0, end: virtualStepRows.rows.length };
    }
    if (stepRangeState.key === virtualStepWindowKey) {
      return {
        start: Math.min(stepRangeState.start, virtualStepRows.rows.length),
        end: Math.min(stepRangeState.end, virtualStepRows.rows.length),
      };
    }
    return computeTraceVirtualRange(virtualStepRows.offsets, 0, stepListViewportHeight);
  }, [
    isStepListVirtualized,
    stepRangeState,
    virtualStepWindowKey,
    virtualStepRows,
    stepListViewportHeight,
  ]);

  useEffect(() => {
    if (loading || !trace || trace.steps.length === 0) return;
    const el = stepListRef.current;
    if (!el) return;
    const syncHeight = () => {
      const next = el.clientHeight > 0 ? el.clientHeight : TRACE_DEFAULT_VIEWPORT_HEIGHT;
      setStepListViewportHeight((prev) => (Math.abs(prev - next) >= 4 ? next : prev));
    };
    syncHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [loading, trace]);

  useEffect(() => {
    if (stepListRef.current) {
      stepListRef.current.scrollTop = 0;
    }
  }, [trace?.id, timelineMode, normalizedQuery]);

  const handleStepListScroll = useCallback(() => {
    if (!isStepListVirtualized) return;
    const el = stepListRef.current;
    if (!el) return;
    const vpHeight = el.clientHeight > 0 ? el.clientHeight : TRACE_DEFAULT_VIEWPORT_HEIGHT;
    const next = computeTraceVirtualRange(virtualStepRows.offsets, el.scrollTop, vpHeight);
    setStepRangeState((prev) =>
      prev.key === virtualStepWindowKey && prev.start === next.start && prev.end === next.end
        ? prev
        : { key: virtualStepWindowKey, start: next.start, end: next.end },
    );
  }, [isStepListVirtualized, virtualStepRows.offsets, virtualStepWindowKey]);

  const selectedStep = useMemo(() => {
    const all = trace?.steps ?? [];
    if (selectedStepId) {
      const hit = all.find((s) => s.id === selectedStepId);
      if (hit) return hit;
    }
    return filteredSteps[0] ?? all[0] ?? null;
  }, [trace?.steps, selectedStepId, filteredSteps]);

  useEffect(() => {
    setThinkingExpanded(false);
  }, [selectedStep?.id]);

  const selectStep = useCallback(
    (stepId: string, scrollIntoView = false) => {
      setSelectedStepId(stepId);
      if (!scrollIntoView) return;
      const el = stepButtonRefs.current.get(stepId);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }
      if (isStepListVirtualized) {
        const listEl = stepListRef.current;
        const pos = virtualStepRows.stepOffsetById.get(stepId);
        if (listEl && pos) {
          const vpHeight =
            listEl.clientHeight > 0 ? listEl.clientHeight : TRACE_DEFAULT_VIEWPORT_HEIGHT;
          const nextTop = Math.max(0, pos.top - Math.floor(vpHeight / 2));
          listEl.scrollTop = nextTop;
          const next = computeTraceVirtualRange(virtualStepRows.offsets, nextTop, vpHeight);
          setStepRangeState({ key: virtualStepWindowKey, start: next.start, end: next.end });
        }
      }
    },
    [isStepListVirtualized, virtualStepRows, virtualStepWindowKey],
  );

  const handleStepListKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (filteredSteps.length === 0) return;
      e.preventDefault();
      const currentIdx = filteredSteps.findIndex((s) => s.id === selectedStep?.id);
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const nextIdx =
        currentIdx === -1
          ? 0
          : Math.max(0, Math.min(filteredSteps.length - 1, currentIdx + delta));
      const nextStep = filteredSteps[nextIdx];
      if (nextStep) {
        selectStep(nextStep.id, true);
      }
    },
    [filteredSteps, selectedStep?.id, selectStep],
  );

  const handleCopy = useCallback(async (key: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    setCopiedKey(ok ? key : `${key}:failed`);
    if (copyTimerRef.current !== 0) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1800);
  }, []);

  const availableSources = useMemo(() => getAvailableTraceSources(sessions), [sessions]);

  const filteredSessions = useMemo(
    () =>
      sourceFilter === 'all' ? sessions : sessions.filter((s) => s.source === sourceFilter),
    [sessions, sourceFilter],
  );

  useEffect(() => {
    if (
      sourceFilter !== 'all' &&
      (availableSources.length < 2 || !sessions.some((s) => s.source === sourceFilter))
    ) {
      setSourceFilter('all');
    }
  }, [availableSources.length, sessions, sourceFilter]);

  useEffect(() => {
    if (targetSource && sourceFilter !== 'all' && targetSource !== sourceFilter) {
      setSourceFilter('all');
    }
  }, [targetSource, sourceFilter]);

  const sessionOptions = useMemo<LiquidSelectOption<string>[]>(
    () =>
      filteredSessions.map((s) => ({
        value: makeSessionKey(s),
        label: `[${TRACE_SOURCE_META[s.source]?.badge ?? s.source}] ${s.title}`,
        hint: `${s.turnCount} 轮`,
      })),
    [filteredSessions],
  );

  const activeSessionValue = useMemo(() => {
    if (filteredSessions.length === 0) return '';
    if (trace) {
      const byId = filteredSessions.find(
        (s) =>
          (trace.sessionId && s.id === trace.sessionId && s.source === trace.source) ||
          (trace.taskId && s.taskId === trace.taskId) ||
          (s.id === trace.id && s.source === trace.source),
      );
      if (byId) return makeSessionKey(byId);
    }
    if (targetSessionId) {
      const byTarget = filteredSessions.find((s) => s.id === targetSessionId);
      if (byTarget) return makeSessionKey(byTarget);
    }
    return makeSessionKey(filteredSessions[0]);
  }, [filteredSessions, trace, targetSessionId]);

  const handleSessionChange = useCallback(
    (nextKey: string) => {
      const found = sessions.find((s) => makeSessionKey(s) === nextKey);
      if (!found) return;
      const nextTarget: ChronicleTraceTarget = {
        source: found.source,
        sessionId: found.source === 'branch-lens-task' ? undefined : found.id,
        taskId: found.taskId ?? (found.source === 'branch-lens-task' ? found.id : undefined),
      };
      onTargetChange?.(nextTarget);
      if (!onTargetChange) {
        void (async () => {
          const seq = ++reqSeqRef.current;
          setLoading(true);
          try {
            const res = await api.getChronicleTrace(nextTarget);
            if (seq !== reqSeqRef.current) return;
            setTrace(res.trace ?? null);
            setSessions(Array.isArray(res.sessions) ? res.sessions : sessions);
            setSelectedStepId(res.trace?.steps?.[0]?.id ?? null);
            setLoading(false);
          } catch (err) {
            if (seq !== reqSeqRef.current) return;
            setError(err instanceof Error ? err.message : String(err));
            setLoading(false);
          }
        })();
      }
    },
    [onTargetChange, sessions],
  );

  const handleSourceFilterChange = useCallback(
    (nextSource: 'all' | TraceSource) => {
      setSourceFilter(nextSource);
      if (nextSource === 'all') return;
      const nextList = sessions.filter((s) => s.source === nextSource);
      if (nextList.length === 0) return;
      const currentStillVisible = Boolean(
        trace &&
          nextList.some(
            (s) =>
              (trace.sessionId && s.id === trace.sessionId && s.source === trace.source) ||
              (trace.taskId && s.taskId === trace.taskId) ||
              (s.id === trace.id && s.source === trace.source),
          ),
      );
      if (!currentStillVisible) {
        handleSessionChange(makeSessionKey(nextList[0]));
      }
    },
    [handleSessionChange, sessions, trace],
  );

  const summaryDuration = formatTraceDuration(trace?.summary.totalDurationMs);
  const summaryTotalTokens = formatTraceCount(trace?.summary.tokens?.totalTokens);
  // 仅在切到「原始内容」Tab 时惰性解析格式化 JSON，默认概述 Tab 零同步解析阻塞
  const formattedRaw = useMemo(
    () => (inspectorTab === 'raw' ? formatRawPayload(selectedStep?.rawPayload) : ''),
    [inspectorTab, selectedStep?.rawPayload],
  );

  const renderStepButton = (step: TraceStep) => {
    const isSelected = selectedStep?.id === step.id;
    const durText = formatTraceDuration(step.durationMs);
    const hasErrorExit =
      step.status === 'error' || (isFiniteNumber(step.exitCode) && step.exitCode !== 0);
    return (
      <button
        key={step.id}
        ref={(el) => {
          if (el) {
            stepButtonRefs.current.set(step.id, el);
          } else {
            stepButtonRefs.current.delete(step.id);
          }
        }}
        type="button"
        role="option"
        aria-selected={isSelected}
        data-testid={`trace-step-item-${step.id}`}
        data-step-id={step.id}
        data-lane={step.lane}
        data-status={step.status}
        data-selected={isSelected ? 'true' : 'false'}
        onClick={() => selectStep(step.id, false)}
        className="bl-tr-step-item"
      >
        <StepKindIcon kind={step.kind} />
        <span className="bl-tr-step-title truncate" title={step.title}>
          {step.title}
        </span>
        <span className="bl-tr-step-right mono shrink-0">
          {hasErrorExit && (
            <span className="bl-tr-err-tag">
              {isFiniteNumber(step.exitCode) ? `exit ${step.exitCode}` : '错误'}
            </span>
          )}
          {durText && <span className="bl-tr-step-dur">{durText}</span>}
        </span>
      </button>
    );
  };

  const renderSummaryMetrics = () => {
    if (!trace) return null;
    const items: Array<{ key: string; label: string; tone?: 'error' }> = [];
    if (trace.summary.turnCount > 0) {
      items.push({ key: 'turns', label: `${trace.summary.turnCount} 轮` });
    }
    if (trace.summary.stepCount > 0) {
      items.push({ key: 'steps', label: `${trace.summary.stepCount} 步` });
    }
    if (summaryDuration) {
      items.push({ key: 'dur', label: summaryDuration });
    }
    if (summaryTotalTokens) {
      items.push({ key: 'tok', label: `${summaryTotalTokens} tok` });
    }
    if (trace.summary.errorCount > 0) {
      items.push({ key: 'err', label: `${trace.summary.errorCount} 错误`, tone: 'error' });
    }
    if (items.length === 0) return null;
    return (
      <div className="bl-tr-metrics mono" data-testid="trace-summary-metrics">
        {items.map((item, idx) => (
          <React.Fragment key={item.key}>
            {idx > 0 && <span className="bl-tr-sep" aria-hidden="true">·</span>}
            <span data-tone={item.tone}>{item.label}</span>
          </React.Fragment>
        ))}
      </div>
    );
  };

  return (
    <div
      className="bl-tr-root"
      data-testid="execution-trace-view"
      data-compact={compact ? 'true' : 'false'}
      data-mode={mode}
    >
      {/* 顶部控制条 + 三轨彩色瀑布时间轴 */}
      <div className="bl-tr-top">
        <div className="bl-tr-controls">
          <div className="bl-tr-controls-left">
            {onBackToCanvas && (
              <button
                type="button"
                onClick={onBackToCanvas}
                data-testid="trace-back-to-canvas"
                className="bl-pill-action bl-tr-back-btn"
                title="返回开发历程画布"
              >
                <ArrowLeft size={12} aria-hidden="true" />
                <span>画布</span>
              </button>
            )}

            {mode === 'chronicle' && filteredSessions.length > 0 && (
              <LiquidSelect
                ariaLabel="选择执行轨迹会话"
                testId="trace-session-select"
                value={activeSessionValue}
                options={sessionOptions}
                minMenuWidth={240}
                onChange={handleSessionChange}
                className="bl-tr-session-select"
              />
            )}

            {trace && (
              <span
                className="bl-tr-source-badge"
                data-testid="trace-active-source-badge"
                data-trace-source={trace.source}
                title={TRACE_SOURCE_META[trace.source]?.label ?? trace.source}
              >
                <span
                  className="bl-tr-source-dot"
                  style={{
                    background: TRACE_SOURCE_META[trace.source]?.colorToken ?? 'var(--muted)',
                  }}
                  aria-hidden="true"
                />
                <span>{TRACE_SOURCE_META[trace.source]?.badge ?? trace.source}</span>
              </span>
            )}

            <div className="bl-tr-mode-switch" role="tablist" aria-label="轨迹时间轴视角">
              {(
                [
                  { id: 'duration', label: '时长' },
                  { id: 'turn', label: '轮次' },
                  { id: 'call', label: '调用' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={timelineMode === item.id}
                  data-testid={`trace-mode-${item.id}`}
                  data-active={timelineMode === item.id ? 'true' : 'false'}
                  onClick={() => setTimelineMode(item.id)}
                  className="bl-tr-switch-btn"
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="bl-tr-controls-right">
            <div className="bl-tr-search" data-active={normalizedQuery ? 'true' : 'false'}>
              <Search size={12} className="bl-tr-search-icon" aria-hidden="true" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索步骤 / 工具 / 内容…"
                aria-label="搜索执行轨迹步骤"
                data-testid="trace-search-input"
                className="bl-tr-search-input"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="清空轨迹搜索"
                  data-testid="trace-search-clear"
                  className="bl-tr-search-clear"
                >
                  <X size={11} />
                </button>
              )}
            </div>
            {renderSummaryMetrics()}
          </div>
        </div>

        {/* REQ-051：存在 >= 2 种来源时按需呈现动态来源筛选条 */}
        {mode === 'chronicle' && availableSources.length >= 2 && (
          <div
            className="bl-tr-source-bar"
            data-testid="trace-source-filter-bar"
            role="group"
            aria-label="按来源筛选执行轨迹会话"
          >
            <button
              type="button"
              data-testid="trace-source-filter-all"
              data-active={sourceFilter === 'all' ? 'true' : 'false'}
              aria-pressed={sourceFilter === 'all'}
              onClick={() => handleSourceFilterChange('all')}
              className="bl-tr-source-pill"
            >
              <span>全部</span>
              <span className="bl-tr-source-count mono">({sessions.length})</span>
            </button>
            {availableSources.map((item) => {
              const active = sourceFilter === item.source;
              return (
                <button
                  key={item.source}
                  type="button"
                  data-testid={`trace-source-filter-${item.source}`}
                  data-trace-source={item.source}
                  data-active={active ? 'true' : 'false'}
                  aria-pressed={active}
                  onClick={() => handleSourceFilterChange(item.source)}
                  className="bl-tr-source-pill"
                  title={`仅查看 ${item.label}`}
                >
                  <span
                    className="bl-tr-source-dot"
                    style={{ background: item.colorToken }}
                    aria-hidden="true"
                  />
                  <span>{item.badge}</span>
                  <span className="bl-tr-source-count mono">({item.count})</span>
                </button>
              );
            })}
          </div>
        )}

        {/* 纯 Git 节点或截断温和提示条 */}
        {trace?.emptyReason && (
          <div className="bl-tr-notice" data-testid="trace-empty-reason-banner" role="status">
            <span>{trace.emptyReason}</span>
          </div>
        )}
        {trace?.truncated && (
          <div className="bl-tr-notice" data-tone="subtle">
            <span>日志步骤较多，已展示关键截断片段。</span>
          </div>
        )}

        {/* 三轨彩色瀑布时间条（输入 / 模型 / 工具） */}
        {!loading && !error && trace && waterfall.steps.length > 0 && (
          <div className="bl-tr-waterfall" data-testid="trace-waterfall" data-timeline-mode={timelineMode}>
            {timelineMode === 'duration' && waterfall.degradedToEven && (
              <div className="bl-tr-waterfall-hint" data-testid="trace-duration-degraded-hint">
                当前日志未记录精细耗时，已按执行顺序等宽展示
              </div>
            )}
            <div className="bl-tr-waterfall-lanes">
              {LANE_ORDER.map((lane) => {
                const blocks = waterfall.blocksByLane[lane];
                return (
                  <div key={lane} className="bl-tr-lane-row" data-lane={lane}>
                    <span className="bl-tr-lane-label">{TRACE_LANE_META[lane].label}</span>
                    <div className="bl-tr-lane-track">
                      {timelineMode === 'turn' &&
                        waterfall.turnMarkers.map((tm) => (
                          <span
                            key={`tm-${lane}-${tm.turnIndex}`}
                            className="bl-tr-turn-slot-bg"
                            style={{ left: `${tm.leftPct}%`, width: `${tm.widthPct}%` }}
                            aria-hidden="true"
                          />
                        ))}
                      {blocks.map((b) => {
                        const isSelected = selectedStep?.id === b.step.id;
                        const isDimmed = Boolean(matchedStepIds && !matchedStepIds.has(b.step.id));
                        const durText = formatTraceDuration(b.step.durationMs);
                        return (
                          <button
                            key={b.step.id}
                            type="button"
                            data-testid={`trace-waterfall-block-${b.step.id}`}
                            data-step-id={b.step.id}
                            data-lane={b.step.lane}
                            data-status={b.step.status}
                            data-selected={isSelected ? 'true' : 'false'}
                            data-dimmed={isDimmed ? 'true' : 'false'}
                            onClick={() => selectStep(b.step.id, true)}
                            className="bl-tr-wf-block"
                            style={{
                              left: `${b.leftPct}%`,
                              width: `${b.widthPct}%`,
                            }}
                            title={`${TRACE_STEP_KIND_META[b.step.kind]?.label ?? b.step.kind}：${b.step.title}${durText ? ` (${durText})` : ''}`}
                            aria-label={`${b.step.title}${durText ? `，耗时 ${durText}` : ''}`}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* 主体区：加载 / 错误 / 空态 / 左右双栏 */}
      {loading ? (
        <div className="bl-tr-empty" data-testid="trace-loading">
          <div className="bl-spinner" />
          <span>正在加载执行轨迹…</span>
        </div>
      ) : error ? (
        <div className="bl-tr-empty" data-testid="trace-error">
          <AlertCircle size={18} style={{ color: 'var(--accent)' }} />
          <div className="font-medium">加载执行轨迹失败</div>
          <div className="text-[12px] max-w-md text-center" style={{ color: 'var(--muted)' }}>
            {error}
          </div>
          <button type="button" onClick={() => void loadTrace()} className="sheet-btn">
            重试
          </button>
        </div>
      ) : !trace || trace.steps.length === 0 ? (
        <div className="bl-tr-empty" data-testid="trace-empty">
          <div className="text-[13.5px] font-medium">
            {trace?.emptyReason || '当前尚无关联的本地执行轨迹'}
          </div>
          <p className="text-[12px] max-w-md text-center leading-relaxed" style={{ color: 'var(--muted)' }}>
            枝镜会自动只读聚合本机 9 大主流 AI 编程工具（Codex / DSH / Claude Code / Antigravity / Gemini CLI / Cursor / T3 Code / OpenCode / Orca）对话记录与 BranchLens 任务执行日志，可在「设置 → 本机环境」管理启停。
          </p>
        </div>
      ) : (
        <div className="bl-tr-body">
          {/* 左侧：按轮次分组的步骤流（> 80 步自动启用窗口虚拟滚动） */}
          <div
            ref={stepListRef}
            className="bl-tr-step-list"
            data-testid="trace-step-list"
            data-virtualized={isStepListVirtualized ? 'true' : 'false'}
            role="listbox"
            aria-label="执行步骤列表"
            tabIndex={0}
            onKeyDown={handleStepListKeyDown}
            onScroll={isStepListVirtualized ? handleStepListScroll : undefined}
          >
            {turnGroups.length === 0 ? (
              <div className="bl-tr-list-empty">没有匹配「{searchQuery.trim()}」的步骤</div>
            ) : isStepListVirtualized ? (
              <div className="flex flex-col gap-0.5 shrink-0">
                {virtualStepRows.offsets[activeStepRange.start] > 0 && (
                  <div
                    aria-hidden="true"
                    data-virtual-spacer="top"
                    style={{
                      height: virtualStepRows.offsets[activeStepRange.start],
                      flexShrink: 0,
                    }}
                  />
                )}
                {virtualStepRows.rows
                  .slice(activeStepRange.start, activeStepRange.end)
                  .map((row) =>
                    row.kind === 'turn-head' ? (
                      <div key={row.key} className="bl-tr-turn-head mono">
                        <span>{row.turnIndex > 0 ? `#${row.turnIndex} 轮` : '会话前置'}</span>
                        <span className="opacity-60">{row.stepCount} 步</span>
                      </div>
                    ) : (
                      renderStepButton(row.step)
                    ),
                  )}
                {virtualStepRows.totalHeight - virtualStepRows.offsets[activeStepRange.end] > 0 && (
                  <div
                    aria-hidden="true"
                    data-virtual-spacer="bottom"
                    style={{
                      height:
                        virtualStepRows.totalHeight - virtualStepRows.offsets[activeStepRange.end],
                      flexShrink: 0,
                    }}
                  />
                )}
              </div>
            ) : (
              turnGroups.map((group) => (
                <div key={`turn-${group.turnIndex}`} className="bl-tr-turn-group">
                  <div className="bl-tr-turn-head mono">
                    <span>{group.turnIndex > 0 ? `#${group.turnIndex} 轮` : '会话前置'}</span>
                    <span className="opacity-60">{group.steps.length} 步</span>
                  </div>
                  <div className="bl-tr-turn-items">{group.steps.map(renderStepButton)}</div>
                </div>
              ))
            )}
          </div>

          {/* 右侧：单步检查器（概述 | 预览 | 原始内容） */}
          <div className="bl-tr-inspector" data-testid="trace-inspector">
            {selectedStep ? (
              <>
                <div className="bl-tr-inspector-head">
                  <div className="min-w-0 flex-1">
                    <div className="bl-tr-inspector-meta mono">
                      <span className="bl-tr-lane-dot" data-lane={selectedStep.lane} />
                      <span>{TRACE_STEP_KIND_META[selectedStep.kind]?.label ?? selectedStep.kind}</span>
                      {selectedStep.turnIndex > 0 && (
                        <>
                          <span className="bl-tr-sep">·</span>
                          <span>#{selectedStep.turnIndex}</span>
                        </>
                      )}
                      {selectedStep.toolName && (
                        <>
                          <span className="bl-tr-sep">·</span>
                          <span className="truncate">{selectedStep.toolName}</span>
                        </>
                      )}
                    </div>
                    <h3 className="bl-tr-inspector-title" title={selectedStep.title}>
                      {selectedStep.title}
                    </h3>
                  </div>

                  <div className="bl-tr-tab-switch" role="tablist" aria-label="步骤检查器视图">
                    {(
                      [
                        { id: 'overview', label: '概述' },
                        { id: 'preview', label: '预览' },
                        { id: 'raw', label: '原始内容' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={inspectorTab === tab.id}
                        data-testid={`trace-tab-${tab.id}`}
                        data-active={inspectorTab === tab.id ? 'true' : 'false'}
                        onClick={() => setInspectorTab(tab.id)}
                        className="bl-tr-switch-btn"
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="bl-tr-inspector-body">
                  {inspectorTab === 'overview' && (
                    <div className="bl-tr-overview" data-testid="trace-panel-overview">
                      {/* 元信息网格 */}
                      <dl className="bl-tr-kv-grid">
                        <div className="bl-tr-kv">
                          <dt>来源</dt>
                          <dd className="inline-flex items-center gap-1.5" data-testid="trace-inspector-source">
                            <span
                              className="bl-tr-source-dot"
                              style={{
                                background:
                                  TRACE_SOURCE_META[trace.source]?.colorToken ?? 'var(--muted)',
                              }}
                              aria-hidden="true"
                            />
                            <span>{TRACE_SOURCE_META[trace.source]?.label ?? trace.source}</span>
                          </dd>
                        </div>
                        <div className="bl-tr-kv">
                          <dt>类型</dt>
                          <dd>{TRACE_STEP_KIND_META[selectedStep.kind]?.label ?? selectedStep.kind}</dd>
                        </div>
                        <div className="bl-tr-kv">
                          <dt>状态</dt>
                          <dd data-status={selectedStep.status}>
                            {TRACE_STATUS_LABELS[selectedStep.status] ?? selectedStep.status}
                          </dd>
                        </div>
                        {(selectedStep.model || trace.model) && (
                          <div className="bl-tr-kv">
                            <dt>模型</dt>
                            <dd className="mono">{selectedStep.model || trace.model}</dd>
                          </div>
                        )}
                        {selectedStep.toolName && (
                          <div className="bl-tr-kv">
                            <dt>工具</dt>
                            <dd className="mono">{selectedStep.toolName}</dd>
                          </div>
                        )}
                        {isFiniteNumber(selectedStep.exitCode) && (
                          <div className="bl-tr-kv">
                            <dt>退出码</dt>
                            <dd
                              className="mono"
                              data-status={selectedStep.exitCode === 0 ? 'ok' : 'error'}
                            >
                              {selectedStep.exitCode}
                            </dd>
                          </div>
                        )}
                      </dl>

                      {/* 真实 Token 明细（仅存在真实数值时渲染，绝不编造 0） */}
                      {hasTokenUsage(selectedStep.tokens) && selectedStep.tokens && (
                        <section className="bl-tr-card" data-testid="trace-token-section">
                          <div className="caps mb-1.5">Token 用量</div>
                          <dl className="bl-tr-kv-grid">
                            {formatTraceCount(selectedStep.tokens.inputTokens) && (
                              <div className="bl-tr-kv">
                                <dt>输入</dt>
                                <dd className="mono">{formatTraceCount(selectedStep.tokens.inputTokens)}</dd>
                              </div>
                            )}
                            {formatTraceCount(selectedStep.tokens.outputTokens) && (
                              <div className="bl-tr-kv">
                                <dt>输出</dt>
                                <dd className="mono">{formatTraceCount(selectedStep.tokens.outputTokens)}</dd>
                              </div>
                            )}
                            {formatTraceCount(selectedStep.tokens.cacheReadTokens) && (
                              <div className="bl-tr-kv">
                                <dt>缓存读取</dt>
                                <dd className="mono">{formatTraceCount(selectedStep.tokens.cacheReadTokens)}</dd>
                              </div>
                            )}
                            {formatTraceCount(selectedStep.tokens.cacheWriteTokens) && (
                              <div className="bl-tr-kv">
                                <dt>缓存写入</dt>
                                <dd className="mono">{formatTraceCount(selectedStep.tokens.cacheWriteTokens)}</dd>
                              </div>
                            )}
                            {formatTraceCount(selectedStep.tokens.reasoningTokens) && (
                              <div className="bl-tr-kv">
                                <dt>推理</dt>
                                <dd className="mono">{formatTraceCount(selectedStep.tokens.reasoningTokens)}</dd>
                              </div>
                            )}
                            {formatTraceCount(selectedStep.tokens.totalTokens) && (
                              <div className="bl-tr-kv">
                                <dt>总计</dt>
                                <dd className="mono">{formatTraceCount(selectedStep.tokens.totalTokens)}</dd>
                              </div>
                            )}
                          </dl>
                        </section>
                      )}

                      {/* 可折叠思考过程卡片 */}
                      {selectedStep.thinkingText && selectedStep.thinkingText.trim().length > 0 && (
                        <section className="bl-tr-card" data-testid="trace-thinking-card">
                          <button
                            type="button"
                            className="bl-tr-thinking-toggle"
                            data-testid="trace-thinking-toggle"
                            aria-expanded={thinkingExpanded}
                            onClick={() => setThinkingExpanded((v) => !v)}
                          >
                            <span className="inline-flex items-center gap-1.5 font-medium">
                              <Brain size={13} aria-hidden="true" />
                              <span>思考过程</span>
                            </span>
                            <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--faint)' }}>
                              <span>{thinkingExpanded ? '收起' : '展开'}</span>
                              {thinkingExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                            </span>
                          </button>
                          {thinkingExpanded ? (
                            <div
                              className="bl-tr-thinking-body whitespace-pre-wrap break-words"
                              data-testid="trace-thinking-body"
                            >
                              {selectedStep.thinkingText}
                            </div>
                          ) : (
                            <div className="bl-tr-thinking-teaser truncate">
                              {selectedStep.thinkingText.replace(/\s+/g, ' ').trim()}
                            </div>
                          )}
                        </section>
                      )}

                      {/* 工具调用 / 步骤摘要 */}
                      {(selectedStep.toolArgs || selectedStep.toolOutput) ? (
                        <section className="bl-tr-card space-y-2">
                          {selectedStep.toolArgs && (
                            <div>
                              <div className="caps mb-1">调用参数</div>
                              <pre className="bl-tr-pre mono">{selectedStep.toolArgs}</pre>
                            </div>
                          )}
                          {selectedStep.toolOutput && (
                            <div>
                              <div className="caps mb-1">执行输出</div>
                              <pre className="bl-tr-pre mono">{selectedStep.toolOutput}</pre>
                            </div>
                          )}
                        </section>
                      ) : (selectedStep.summary || selectedStep.previewText) ? (
                        <section className="bl-tr-card">
                          <div className="caps mb-1">内容摘要</div>
                          <p className="text-[12.5px] leading-relaxed whitespace-pre-wrap break-words">
                            {selectedStep.summary || selectedStep.previewText}
                          </p>
                        </section>
                      ) : null}

                      {/* 请求计时区块（仅至少一项真实计时存在时才渲染，绝不显示无值字段） */}
                      {hasStepTiming(selectedStep) && (
                        <section className="bl-tr-card" data-testid="trace-timing-section">
                          <div className="caps mb-1.5">请求计时</div>
                          <dl className="bl-tr-kv-grid">
                            {formatTraceTimestamp(selectedStep.startedAt) && (
                              <div className="bl-tr-kv">
                                <dt>开始时间</dt>
                                <dd className="mono">{formatTraceTimestamp(selectedStep.startedAt)}</dd>
                              </div>
                            )}
                            {formatTraceDuration(selectedStep.durationMs) && (
                              <div className="bl-tr-kv">
                                <dt>总耗时</dt>
                                <dd className="mono">{formatTraceDuration(selectedStep.durationMs)}</dd>
                              </div>
                            )}
                            {formatTraceDuration(selectedStep.ttftMs) && (
                              <div className="bl-tr-kv">
                                <dt>首字延迟 (TTFT)</dt>
                                <dd className="mono">{formatTraceDuration(selectedStep.ttftMs)}</dd>
                              </div>
                            )}
                            {formatTraceDuration(selectedStep.generationMs) && (
                              <div className="bl-tr-kv">
                                <dt>生成耗时</dt>
                                <dd className="mono">{formatTraceDuration(selectedStep.generationMs)}</dd>
                              </div>
                            )}
                            {formatTraceTps(selectedStep.tps) && (
                              <div className="bl-tr-kv">
                                <dt>吞吐速度</dt>
                                <dd className="mono">{formatTraceTps(selectedStep.tps)}</dd>
                              </div>
                            )}
                          </dl>
                        </section>
                      )}
                    </div>
                  )}

                  {inspectorTab === 'preview' && (
                    <div className="bl-tr-preview" data-testid="trace-panel-preview">
                      {selectedStep.kind === 'tool_call' || selectedStep.kind === 'tool_result' ? (
                        <div className="space-y-3">
                          {selectedStep.toolArgs && (
                            <div className="bl-tr-code-box">
                              <div className="bl-tr-code-head">
                                <span className="caps">参数</span>
                                <button
                                  type="button"
                                  onClick={() => void handleCopy('args', selectedStep.toolArgs!)}
                                  className="bl-tr-copy-btn"
                                >
                                  {copiedKey === 'args' ? <Check size={11} /> : <Copy size={11} />}
                                  <span>{copiedKey === 'args' ? '已复制' : '复制'}</span>
                                </button>
                              </div>
                              <pre className="bl-tr-pre bl-tr-pre-tall mono">{selectedStep.toolArgs}</pre>
                            </div>
                          )}
                          {selectedStep.toolOutput && (
                            <div className="bl-tr-code-box">
                              <div className="bl-tr-code-head">
                                <span className="caps">输出</span>
                                <button
                                  type="button"
                                  onClick={() => void handleCopy('output', selectedStep.toolOutput!)}
                                  className="bl-tr-copy-btn"
                                >
                                  {copiedKey === 'output' ? <Check size={11} /> : <Copy size={11} />}
                                  <span>{copiedKey === 'output' ? '已复制' : '复制'}</span>
                                </button>
                              </div>
                              <pre className="bl-tr-pre bl-tr-pre-tall mono">{selectedStep.toolOutput}</pre>
                            </div>
                          )}
                          {!selectedStep.toolArgs && !selectedStep.toolOutput && (
                            <div className="bl-tr-muted-empty">该工具步骤未记录可预览的参数或输出。</div>
                          )}
                        </div>
                      ) : selectedStep.previewText || selectedStep.thinkingText || selectedStep.summary ? (
                        <div className="bl-tr-markdown-wrap">
                          <SafeMarkdown
                            content={
                              selectedStep.previewText ||
                              selectedStep.thinkingText ||
                              selectedStep.summary ||
                              ''
                            }
                          />
                        </div>
                      ) : (
                        <div className="bl-tr-muted-empty">该步骤暂无可渲染的预览正文。</div>
                      )}
                    </div>
                  )}

                  {inspectorTab === 'raw' && (
                    <div className="bl-tr-raw" data-testid="trace-panel-raw">
                      {formattedRaw ? (
                        <div className="bl-tr-code-box">
                          <div className="bl-tr-code-head">
                            <span className="caps">RAW PAYLOAD</span>
                            <button
                              type="button"
                              data-testid="trace-raw-copy-btn"
                              onClick={() => void handleCopy('raw', formattedRaw)}
                              className="bl-tr-copy-btn"
                            >
                              {copiedKey === 'raw' ? <Check size={11} /> : <Copy size={11} />}
                              <span>{copiedKey === 'raw' ? '已复制' : '复制'}</span>
                            </button>
                          </div>
                          <pre className="bl-tr-pre bl-tr-pre-tall mono">{formattedRaw}</pre>
                        </div>
                      ) : (
                        <div className="bl-tr-muted-empty">该步骤未附带原始 JSON / 底层事件负载。</div>
                      )}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="bl-tr-muted-empty">在左侧或上方时间轴中选择任意步骤以查看详情。</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
