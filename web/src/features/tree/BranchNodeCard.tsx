import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Clock, MoreHorizontal, Server, Sparkles, Trash2 } from 'lucide-react';
import { resolveApiUrl } from '../../api';
import { prefetchWorkspaceMode } from '../../app/workspaceLoaders';
import { TiltGlass } from '../../ui/TiltGlass';
import { REPORT_SOURCE_LABELS } from '../../ui/explainSource';
import { getAgentBadgeLabel, getAgentMeta } from '../../ui/taskAgentsMeta';
import type { AgentTask, BranchNode, PreviewInstance } from '../../types';
import { BranchAnalysisPanel } from './BranchAnalysisPanel';
import { BranchTaskTimeline } from './BranchTaskTimeline';

export interface BranchNodeCardProps {
  active?: boolean;
  branch: BranchNode;
  baseBranch: string;
  isGlass: boolean;
  idxNum: string;
  instance: PreviewInstance | undefined;
  isA: boolean;
  isB: boolean;
  showThumbs: boolean;
  thumbnailVersion?: number;
  chromeMissing?: boolean;
  isSnapshotting: boolean;
  batchSnapshotting: boolean;
  isAnalyzing: boolean;
  isExpanded: boolean;
  aiHasKey: boolean;
  aiModel: string;
  /** 若该分支是由 Codex 任务生成（bl/task-*），传入源分支名以提供一键对比 */
  codexSourceRef?: string;
  /** 与该分支关联的任务列表（按创建时间由新到旧），用于展示数量与展开时间线 */
  branchTasks?: AgentTask[];
  onOpenTask?: (taskId: string) => void;
  onTogglePick: (ref: string) => void;
  onToggleExpandAnalysis: (ref: string, hasAnalysis: boolean, isAnalyzing: boolean) => void;
  onCollapseAnalysis: (ref: string) => void;
  onQuickCompareWithBase: (branch: BranchNode, openAnnotate?: boolean) => void;
  onComparePair: (baseRef: string, targetRef: string) => void;
  onOpenFileDiff: (baseRef: string, targetRef: string, filePath?: string) => void;
  onSnapshotSingle: (ref: string) => void;
  onAnalyzeBranch: (ref: string, forceRefresh?: boolean) => void;
  onRequestDeleteBranch?: (ref: string) => void;
}

const BranchNodeCardInner: React.FC<BranchNodeCardProps> = ({
  active = true,
  branch,
  baseBranch,
  isGlass,
  idxNum,
  instance,
  isA,
  isB,
  showThumbs,
  thumbnailVersion = 0,
  chromeMissing = false,
  isSnapshotting,
  batchSnapshotting,
  isAnalyzing,
  isExpanded,
  aiHasKey,
  aiModel,
  codexSourceRef,
  branchTasks,
  onOpenTask,
  onTogglePick,
  onToggleExpandAnalysis,
  onCollapseAnalysis,
  onQuickCompareWithBase,
  onComparePair,
  onOpenFileDiff,
  onSnapshotSingle,
  onAnalyzeBranch,
  onRequestDeleteBranch,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; placement: 'bottom' | 'top' } | null>(null);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuPortalRef = useRef<HTMLDivElement>(null);

  const computeMenuPosition = useCallback(() => {
    const trigger = menuTriggerRef.current;
    if (!trigger) return null;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth || 1440;
    const vh = window.innerHeight || 900;
    const gap = 6;
    const edge = 10;
    const menuEl = menuPortalRef.current;
    const menuW = menuEl && menuEl.offsetWidth > 0 ? Math.max(136, Math.ceil(menuEl.offsetWidth)) : 136;
    const menuH = menuEl && menuEl.offsetHeight > 0 ? Math.ceil(menuEl.offsetHeight) : 40;

    let left = rect.right - menuW;
    left = Math.max(edge, Math.min(left, vw - menuW - edge));

    const spaceBelow = vh - rect.bottom - gap - edge;
    const spaceAbove = rect.top - gap - edge;
    const openUpward = spaceBelow < menuH && spaceAbove > spaceBelow;
    const top = openUpward
      ? Math.max(edge, rect.top - gap - menuH)
      : Math.max(edge, rect.bottom + gap);

    return {
      left: Math.round(left),
      top: Math.round(top),
      placement: (openUpward ? 'top' : 'bottom') as 'bottom' | 'top',
    };
  }, []);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const next = computeMenuPosition();
    if (next) setMenuPos(next);
  }, [menuOpen, computeMenuPosition]);

  useEffect(() => {
    if (!active && menuOpen) {
      setMenuOpen(false);
    }
  }, [active, menuOpen]);

  useEffect(() => {
    if (!active || !menuOpen) return;
    const onOutside = (e: Event) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (menuTriggerRef.current?.contains(target) || menuPortalRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setMenuOpen(false);
        menuTriggerRef.current?.focus();
      }
    };
    const onScrollOrResize = () => setMenuOpen(false);
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScrollOrResize, { passive: true, capture: true });
    window.addEventListener('resize', onScrollOrResize, { passive: true });
    return () => {
      document.removeEventListener('mousedown', onOutside, true);
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [menuOpen]);

  const pickState = isB ? 'b' : isA ? 'a' : undefined;
  const isRunning = instance?.status === 'ready';
  const analysis = branch.aiAnalysis ?? null;
  const isTaskBranch = branch.ref.startsWith('bl/task-') || !!codexSourceRef;
  const compareSourceRef = codexSourceRef || branch.parentBranch || baseBranch;
  const ownerTask = branchTasks?.find((t) => t.taskBranch === branch.ref);
  const taskAgentId = ownerTask?.agent;
  const taskAgentMeta = taskAgentId ? getAgentMeta(taskAgentId) : null;
  const taskBadgeLabel = getAgentBadgeLabel(taskAgentId);
  const canDelete = !branch.isBase && !branch.isWorkingTree && !branch.isCurrent && !!onRequestDeleteBranch;

  const backendCount = branch.changedBackendFilesCount ?? 0;
  const frontendCount = branch.changedFrontendFilesCount;
  const isPureBackend =
    !branch.isBase &&
    (branch.changeKind === 'backend' ||
      (branch.changeKind === undefined &&
        branch.changedFilesCount > 0 &&
        frontendCount === 0 &&
        backendCount > 0));
  const isNonFrontendOther =
    !branch.isBase &&
    !isPureBackend &&
    (branch.changeKind === 'other' ||
      (branch.changeKind === undefined && branch.changedFilesCount > 0 && frontendCount === 0));
  const isMixedChange = !branch.isBase && branch.changeKind === 'mixed';

  const fileCountSummary = isMixedChange
    ? `${frontendCount} 前端 · ${backendCount} 后端`
    : isPureBackend
      ? `${backendCount || branch.changedFilesCount} 后端`
      : isNonFrontendOther
        ? `${branch.changedFilesCount} 文件`
        : frontendCount > 0
          ? `${frontendCount} 文件`
          : branch.changedFilesCount > 0
            ? `${branch.changedFilesCount} 文件`
            : '';

  return (
    <TiltGlass
      enabled={isGlass}
      maxTilt={4.2}
      className="bl-branch-node w-full min-w-0 group"
      data-pick={pickState}
      data-card-ref={branch.ref}
    >
      <button
        type="button"
        onClick={() => onTogglePick(branch.ref)}
        className="w-full text-left block min-w-0 relative z-10"
      >
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="mono bl-node-index shrink-0"
              style={{ color: isB ? 'var(--accent)' : isA ? 'var(--ink)' : 'var(--faint)' }}
            >
              {idxNum}
            </span>
            <span
              className="bl-node-name truncate group-hover:underline underline-offset-4"
              style={{ fontWeight: isA || isB || branch.isBase ? 600 : undefined }}
            >
              {branch.label}
            </span>
            {isTaskBranch && (
              <span
                className="bl-codex-badge mono shrink-0 inline-flex items-center gap-1"
                data-task-agent={taskAgentId ?? 'agent'}
                title={`由 ${taskAgentMeta ? taskAgentMeta.label : 'Agent'} 任务生成（源分支：${compareSourceRef}）`}
              >
                {taskAgentMeta ? (
                  <span
                    className="bl-agent-dot"
                    style={{ background: taskAgentMeta.colorToken }}
                    aria-hidden="true"
                  />
                ) : (
                  <Sparkles size={10} />
                )}
                <span>{taskBadgeLabel}</span>
              </span>
            )}
            {isPureBackend && (
              <span
                className="mono text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0 inline-flex items-center gap-1"
                style={{
                  background: 'var(--surface)',
                  color: 'var(--muted)',
                  border: '1px solid var(--hair-strong)',
                }}
                title="仅包含后端代码改动，对比时直接打开代码对比与 AI 讲解（无需启动预览）"
              >
                <Server size={10} />
                纯后端
              </span>
            )}
            {isNonFrontendOther && (
              <span
                className="mono text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0"
                style={{
                  background: 'var(--surface)',
                  color: 'var(--muted)',
                  border: '1px solid var(--hair-strong)',
                }}
                title="非前端界面改动，对比时直接打开代码对比与 AI 讲解"
              >
                非前端改动
              </span>
            )}
            {isMixedChange && (
              <span
                className="mono text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0"
                style={{
                  background: 'var(--accent-soft)',
                  color: 'var(--accent)',
                }}
                title="同时包含前端与后端代码改动，可在界面对比与代码对比之间一键切换"
              >
                前后端
              </span>
            )}
            {branch.agentReport && (
              <span
                data-agent-report-badge={branch.agentReport.stale ? 'stale' : 'fresh'}
                className="mono text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0"
                style={
                  branch.agentReport.stale
                    ? {
                        background: 'rgba(217, 119, 6, 0.14)',
                        color: '#b45309',
                        border: '1px solid rgba(217, 119, 6, 0.35)',
                      }
                    : {
                        background: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }
                }
                title={
                  branch.agentReport.stale
                    ? `外部 Agent 说明基于旧提交 ${branch.agentReport.headSha.slice(0, 7)}（${branch.agentReport.agentName}），已落后当前分支`
                    : `开发 Agent 说明（${REPORT_SOURCE_LABELS[branch.agentReport.source] ?? branch.agentReport.source} · ${branch.agentReport.headSha.slice(0, 7)}）：${branch.agentReport.headline}`
                }
              >
                {branch.agentReport.stale
                  ? `旧说明 ${branch.agentReport.headSha.slice(0, 7)}`
                  : `✦ ${branch.agentReport.agentName}`}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isRunning && (
              <span className="mono text-[11px] flex items-center gap-1" style={{ color: 'var(--faint)' }}>
                <span
                  className="inline-block w-1.5 h-1.5 rounded-full"
                  style={{ background: '#30d158', boxShadow: '0 0 6px rgba(48, 209, 88, 0.7)' }}
                />
                :{instance.proxyPort}
              </span>
            )}
            {isA && <span className="mono bl-badge-a">A 原版</span>}
            {isB && <span className="mono bl-badge-b">B 对比</span>}
          </div>
        </div>
      </button>

        <div className="mt-2 flex items-center justify-between gap-2 min-w-0 relative z-10">
          <button
            type="button"
            onClick={() => onTogglePick(branch.ref)}
            className="flex items-center gap-1.5 min-w-0 flex-1 text-left"
          >
            {analysis?.aiPowered && (
              <span
                className="mono text-[10px] font-semibold px-1.5 py-0.5 rounded-full shrink-0"
                style={{
                  background: 'var(--accent-soft)',
                  color: 'var(--accent)',
                }}
                title={analysis.usedScreenshots ? 'Gemini 多模态（画面+代码）分析' : 'AI 代码差异分析'}
              >
                ✦ AI
              </span>
            )}
            <p className="bl-node-subject truncate min-w-0">
              {analysis?.summary ||
                branch.aiSummary ||
                (!branch.agentReport?.stale ? branch.agentReport?.headline : '') ||
                branch.subject ||
                '无提交说明'}
            </p>
          </button>
          {!branch.isBase && (
            <button
              type="button"
              role="button"
              onClick={(e) => {
                e.stopPropagation();
                if (!isAnalyzing) onToggleExpandAnalysis(branch.ref, !!analysis, isAnalyzing);
              }}
              className="bl-card-action shrink-0 font-medium text-[11px] whitespace-nowrap"
              style={{ color: analysis?.aiPowered || isExpanded ? 'var(--accent)' : 'var(--muted)' }}
              title="查看 AI 分析此分支与前置版本的具体差别"
            >
              {isAnalyzing ? '分析中…' : isExpanded ? '收起' : '✦ 解读'}
            </button>
          )}
        </div>

      {/* 展开的「与前置版本差别」AI 解析面板 */}
      {(isExpanded || isAnalyzing) && (
        <BranchAnalysisPanel
          branchRef={branch.ref}
          isGlass={isGlass}
          isAnalyzing={isAnalyzing}
          analysis={analysis}
          aiHasKey={aiHasKey}
          aiModel={aiModel}
          onComparePair={onComparePair}
          onAnalyzeBranch={onAnalyzeBranch}
          onCollapse={onCollapseAnalysis}
        />
      )}

      {showThumbs &&
        (branch.thumbnailUrl ? (
          <button
            type="button"
            onClick={() => onTogglePick(branch.ref)}
            className="mt-3 block w-full aspect-[16/10] overflow-hidden relative z-10"
            style={{
              border: '1px solid var(--hair-strong)',
              background: 'var(--surface)',
              borderRadius: isGlass ? '12px' : '0px',
            }}
          >
            <img
              src={(() => {
                const resolved = resolveApiUrl(branch.thumbnailUrl);
                if (thumbnailVersion <= 0) return resolved;
                return `${resolved}${resolved.includes('?') ? '&' : '?'}v=${thumbnailVersion}`;
              })()}
              alt={branch.label}
              className="w-full h-full object-cover object-top block transition-transform duration-500 group-hover:scale-[1.03]"
            />
            {isSnapshotting && (
              <div
                data-testid="thumb-updating-overlay"
                className="absolute inset-0 flex items-center justify-center px-3"
                style={{
                  background: 'rgba(15, 23, 42, 0.44)',
                }}
              >
                <span
                  className="inline-flex items-center gap-2 px-3 py-1.5 text-[11.5px] font-medium mono"
                  style={{
                    background: 'var(--bg)',
                    color: 'var(--ink)',
                    border: '1px solid var(--hair-strong)',
                    borderRadius: isGlass ? '999px' : '0px',
                  }}
                >
                  <span
                    className="bl-spinner"
                    style={{ width: 13, height: 13, borderWidth: 1.5 }}
                    aria-hidden="true"
                  />
                  <span>正在更新快照…</span>
                </span>
              </div>
            )}
          </button>
        ) : !isPureBackend && !chromeMissing ? (
          <button
            type="button"
            disabled={batchSnapshotting || isSnapshotting}
            onClick={() => onSnapshotSingle(branch.ref)}
            data-thumb-state={
              isSnapshotting ? 'capturing' : batchSnapshotting ? 'queued' : 'idle'
            }
            className="mt-3 w-full aspect-[16/10] flex flex-col items-center justify-center gap-2 text-center px-3 relative z-10 cursor-pointer disabled:cursor-default"
            style={{
              border: '1px dashed var(--hair-strong)',
              background: 'var(--surface)',
              borderRadius: isGlass ? '12px' : '0px',
            }}
          >
            {isSnapshotting ? (
              <>
                <div className="bl-spinner" />
                <span className="text-[11.5px] mono" style={{ color: 'var(--muted)' }}>
                  正在抓取此分支快照…
                </span>
              </>
            ) : batchSnapshotting ? (
              <span className="text-[12px] mono" style={{ color: 'var(--muted)' }}>
                排队抓取中…
              </span>
            ) : (
              <>
                <span className="text-[12px]" style={{ color: 'var(--faint)' }}>
                  尚未抓取页面缩略图
                </span>
                <span
                  className="text-[11.5px] font-medium underline underline-offset-4"
                  style={{ color: 'var(--accent)' }}
                >
                  点击单独抓图 →
                </span>
              </>
            )}
          </button>
        ) : null)}

      <div
        className="mt-3.5 pt-2.5 flex items-center justify-between gap-2 bl-node-meta relative z-10"
        style={{ borderTop: '1px solid var(--hair)' }}
      >
        <span
          className="mono truncate min-w-0"
          title={`${branch.shortSha} · ${branch.relativeDate}${
            fileCountSummary ? ` · ${fileCountSummary}` : ''
          }`}
        >
          {branch.shortSha} · {branch.relativeDate}
          {fileCountSummary ? ` · ${fileCountSummary}` : ''}
        </span>

        <div className="flex items-center gap-1.5 shrink-0">
          {branchTasks && branchTasks.length > 0 && (
            <button
              type="button"
              data-branch-tasks-toggle={branch.ref}
              aria-expanded={timelineOpen}
              onClick={(e) => {
                e.stopPropagation();
                setTimelineOpen((v) => !v);
              }}
              className="bl-card-action inline-flex items-center gap-1 font-medium"
              style={{ color: timelineOpen ? 'var(--accent)' : 'var(--muted)' }}
              title={`查看该分支关联的 ${branchTasks.length} 个 Agent 任务时间线`}
            >
              <Clock size={11} />
              <span>任务 {branchTasks.length}</span>
            </button>
          )}
          {isTaskBranch && (
            <button
              type="button"
              onClick={() => onComparePair(compareSourceRef, branch.ref)}
              onMouseEnter={() => prefetchWorkspaceMode('compare')}
              onFocus={() => prefetchWorkspaceMode('compare')}
              className="bl-card-action font-medium"
              style={{ color: 'var(--accent)' }}
              title={`对比源分支 ${compareSourceRef} 与任务分支 ${branch.ref}`}
            >
              和源分支对比
            </button>
          )}
          {!branch.isBase && !isTaskBranch && (
            <button
              type="button"
              onClick={() => onQuickCompareWithBase(branch, false)}
              onMouseEnter={() => prefetchWorkspaceMode('compare')}
              onFocus={() => prefetchWorkspaceMode('compare')}
              className="bl-card-action font-medium"
              style={{ color: isPureBackend ? 'var(--accent)' : 'var(--ink)' }}
              title={
                isPureBackend
                  ? `查看 ${baseBranch} 与 ${branch.label} 的代码差异与 AI 解读`
                  : `直接对比 ${baseBranch} 与 ${branch.label}`
              }
            >
              {isPureBackend ? '看代码与 AI 解读 →' : '对比 →'}
            </button>
          )}
          {!branch.isBase && !isPureBackend && (
            <button
              type="button"
              onClick={() => onQuickCompareWithBase(branch, true)}
              onMouseEnter={() => prefetchWorkspaceMode('annotate')}
              onFocus={() => prefetchWorkspaceMode('annotate')}
              className="bl-card-action font-medium"
              style={{ color: 'var(--accent)' }}
            >
              批注
            </button>
          )}
          {branch.changedFilesCount > 0 && (
            <button
              type="button"
              onClick={() => onOpenFileDiff(baseBranch, branch.ref)}
              className="bl-card-action font-medium"
              style={{ color: 'var(--muted)' }}
            >
              Diff
            </button>
          )}
          {canDelete && (
            <div className="relative">
              <button
                ref={menuTriggerRef}
                type="button"
                aria-label={`更多操作：${branch.label}`}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                onClick={(e) => {
                  e.stopPropagation();
                  if (menuOpen) {
                    setMenuOpen(false);
                  } else {
                    setMenuPos(computeMenuPosition());
                    setMenuOpen(true);
                  }
                }}
                className="bl-card-action inline-flex items-center justify-center"
                style={{ color: 'var(--muted)' }}
                title="更多分支操作"
              >
                <MoreHorizontal size={13} />
              </button>
              {active &&
                menuOpen &&
                menuPos &&
                typeof document !== 'undefined' &&
                createPortal(
                  <div
                    ref={menuPortalRef}
                    role="menu"
                    aria-label={`更多操作：${branch.label}`}
                    data-testid="branch-card-more-menu"
                    data-placement={menuPos.placement}
                    className="bl-popover fixed min-w-[136px] max-w-[calc(100vw-20px)] py-1"
                    style={{
                      left: `${menuPos.left}px`,
                      top: `${menuPos.top}px`,
                      zIndex: 200,
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onRequestDeleteBranch(branch.ref);
                      }}
                      className="w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 hover:opacity-100 opacity-90"
                      style={{ color: 'var(--redline, var(--accent))' }}
                    >
                      <Trash2 size={12} />
                      <span>删除分支…</span>
                    </button>
                  </div>,
                  document.body,
                )}
            </div>
          )}
        </div>
      </div>

      {timelineOpen && branchTasks && branchTasks.length > 0 && (
        <BranchTaskTimeline tasks={branchTasks} onOpenTask={onOpenTask} />
      )}
    </TiltGlass>
  );
};

export const BranchNodeCard = React.memo(BranchNodeCardInner);
