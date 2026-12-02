import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolveApiUrl } from '../../api';
import { useCompareStore, useRepoStore, useTaskStore, useUiStore } from '../../stores';
import type { BranchNode, ChronicleNode, ChroniclePhase } from '../../types';
import { SafeMarkdown } from '../tasks/SafeMarkdown';
import {
  IMPACT_META,
  STATUS_META,
  formatChronicleDate,
  formatOriginBadgeText,
  hasRecordedNodeRequirement,
  resolveOriginTone,
} from './chronicleMeta';
import { useChronicleViewStore } from './chronicleViewStore';

const MAX_SELECTION_LEN = 4000;
const EMPTY_BRANCHES: BranchNode[] = [];

const SECTION_HEADER_TITLES =
  '(?:本轮用户需求原文|需求由来|AI\\s*改进结论与说明|核心结论与改善要点|技术溯源与提交明细|视觉验收与页面快照)';
const SECTION_HEADER_LINE_RE = new RegExp(
  `^\\s*(?:0?\\d+\\s*[·•.．、-]\\s*)?${SECTION_HEADER_TITLES}\\s*$`,
);
const SECTION_HEADER_PREFIX_RE = new RegExp(
  `^\\s*0?\\d+\\s*[·•.．、-]\\s*${SECTION_HEADER_TITLES}\\s*`,
);

/**
 * Strips drawer chapter heading labels (e.g. "01 · 本轮用户需求原文", "02 · AI 改进结论与说明")
 * when a drag selection starts on or crosses section headers.
 */
export function stripChronicleSectionHeaders(rawText: string): string {
  const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
  const cleaned: string[] = [];
  for (const rawLine of lines) {
    if (SECTION_HEADER_LINE_RE.test(rawLine)) continue;
    const stripped = rawLine.replace(SECTION_HEADER_PREFIX_RE, '');
    if (stripped.trim().length === 0 && rawLine.trim().length > 0) continue;
    cleaned.push(stripped);
  }
  return cleaned.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function nodeToElement(node: Node | null): Element | null {
  if (!node) return null;
  return node instanceof Element ? node : node.parentElement;
}

function selectionIntersectsSelectableZone(
  drawer: HTMLElement,
  body: HTMLElement,
  range: Range,
): boolean {
  const startEl = nodeToElement(range.startContainer);
  const endEl = nodeToElement(range.endContainer);
  if (!startEl || !endEl) return false;
  if (!drawer.contains(startEl) || !drawer.contains(endEl)) return false;

  const zones = Array.from(body.querySelectorAll('[data-chronicle-selectable="true"]'));
  if (zones.length === 0) return false;

  const startZone = startEl.closest('[data-chronicle-selectable="true"]');
  const endZone = endEl.closest('[data-chronicle-selectable="true"]');
  if ((startZone && body.contains(startZone)) || (endZone && body.contains(endZone))) {
    return true;
  }

  if (typeof range.intersectsNode === 'function') {
    try {
      if (zones.some((zone) => range.intersectsNode(zone))) {
        return true;
      }
    } catch {
      // Ignore synthetic Range objects without full DOM Range support.
    }
  }

  const ancestor = range.commonAncestorContainer;
  if (ancestor && typeof ancestor.contains === 'function') {
    return zones.some((zone) => ancestor.contains(zone));
  }
  return false;
}

function resolveLiveBranchForNode(
  node: ChronicleNode,
  baseBranch: string,
  repoBranches: ReadonlyArray<BranchNode>,
): BranchNode | null {
  if (repoBranches.length === 0) return null;
  const candidateRefs = Array.from(
    new Set(
      [...(node.requirementMeta?.linkedRefs ?? []), node.ref]
        .map((r) => r?.trim())
        .filter((r): r is string => Boolean(r)),
    ),
  );
  if (candidateRefs.length === 0) return null;

  const byRef = new Map<string, BranchNode>();
  for (const b of repoBranches) {
    byRef.set(b.ref, b);
  }

  // Prefer a live non-base branch (so comparePair diffs feature branch vs baseBranch).
  for (const ref of candidateRefs) {
    const branch = byRef.get(ref);
    if (branch && !branch.isBase && branch.ref !== baseBranch) {
      return branch;
    }
  }
  for (const ref of candidateRefs) {
    const branch = byRef.get(ref);
    if (branch) return branch;
  }
  return null;
}

interface ChronicleDetailDrawerProps {
  node: ChronicleNode;
  baseBranch: string;
  phase?: ChroniclePhase;
  hasForkChildren?: boolean;
  isFocused?: boolean;
  onFocusNode?: (nodeId: string | null) => void;
  onOpenTrace?: (node: ChronicleNode) => void;
  onClose: () => void;
}

function resolveNodeSourceRef(node: ChronicleNode, baseBranch: string): string {
  if (node.ref && node.ref !== '__working__') return node.ref;
  return baseBranch || 'main';
}

function resolveNodeSourceSha(node: ChronicleNode): string | undefined {
  const sha = node.sha?.trim() || '';
  if (!sha || sha.startsWith('working-')) return undefined;
  return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : undefined;
}

function buildNodeTaskInstruction(
  node: ChronicleNode,
  mode: 'continue' | 'fork',
  sourceRef: string,
  sourceSha?: string,
): string {
  const shortSha = sourceSha ? sourceSha.slice(0, 7) : node.shortSha || 'HEAD';
  const header =
    mode === 'fork'
      ? `请基于节点「${node.title}」（基准分支 ${sourceRef}，提交 ${shortSha}）派生新分支进行探索与实现：`
      : `请基于节点「${node.title}」（分支 ${sourceRef}，提交 ${shortSha}）继续推进迭代：`;
  const parts = [header];
  if (hasRecordedNodeRequirement(node)) {
    const reqText = node.requirementMeta?.userPrompt?.trim() || node.requirementOrigin;
    parts.push(`\n【需求由来】\n${reqText}`);
  } else if (node.summary) {
    parts.push(`\n【改动说明】\n${node.summary}`);
  }
  if (node.improvements.length > 0) {
    parts.push(
      `\n【已有改进点】\n${node.improvements.map((item, idx) => `${idx + 1}. ${item}`).join('\n')}`,
    );
  } else if (hasRecordedNodeRequirement(node) && node.summary) {
    parts.push(`\n【阶段摘要】\n${node.summary}`);
  }
  return parts.join('\n');
}

export const ChronicleDetailDrawer: React.FC<ChronicleDetailDrawerProps> = ({
  node,
  baseBranch,
  phase,
  hasForkChildren = false,
  isFocused = false,
  onFocusNode,
  onOpenTrace,
  onClose,
}) => {
  const repoBranches = useRepoStore((s) => s.repo?.branches ?? EMPTY_BRANCHES);
  const liveBranch = useMemo(
    () => resolveLiveBranchForNode(node, baseBranch, repoBranches),
    [node, baseBranch, repoBranches],
  );
  const effectiveComparePair = useMemo(() => {
    if (node.evidence.comparePair) return node.evidence.comparePair;
    if (!liveBranch) return undefined;
    const fallbackBase =
      liveBranch.parentBranch ||
      (node.parentRef && node.parentRef !== liveBranch.ref ? node.parentRef : baseBranch) ||
      baseBranch;
    if (!fallbackBase || fallbackBase === liveBranch.ref) return undefined;
    return { baseRef: fallbackBase, targetRef: liveBranch.ref };
  }, [node.evidence.comparePair, node.parentRef, liveBranch, baseBranch]);

  const hasReadableContent = Boolean(
    node.summary?.trim() || node.improvements.length > 0 || node.evidence.reportMarkdown,
  );
  const [markdownExpanded, setMarkdownExpanded] = useState(true);
  const [reqExpanded, setReqExpanded] = useState(false);
  const [techDetailsOpen, setTechDetailsOpen] = useState(
    !hasReadableContent || (!node.sha && !liveBranch),
  );
  const [showAllFiles, setShowAllFiles] = useState(false);
  const [showAllCommits, setShowAllCommits] = useState(false);
  const [selectedQuote, setSelectedQuote] = useState<string | null>(null);
  const [phraseEditorOpen, setPhraseEditorOpen] = useState(false);
  const [newPhrase, setNewPhrase] = useState('');
  const drawerRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const selectionBarRef = useRef<HTMLDivElement | null>(null);
  const isPointerDraggingRef = useRef(false);
  const prevNodeIdRef = useRef(node.id);

  useEffect(() => {
    if (prevNodeIdRef.current === node.id) return;
    prevNodeIdRef.current = node.id;
    setReqExpanded(false);
    setShowAllFiles(false);
    setShowAllCommits(false);
    setSelectedQuote(null);
    setPhraseEditorOpen(false);
    setTechDetailsOpen(!hasReadableContent || (!node.sha && !liveBranch));
  }, [node.id, hasReadableContent, node.sha, liveBranch]);

  const quickPhrases = useChronicleViewStore((s) => s.quickPhrases);
  const addQuickPhrase = useChronicleViewStore((s) => s.addQuickPhrase);
  const removeQuickPhrase = useChronicleViewStore((s) => s.removeQuickPhrase);
  const resetQuickPhrases = useChronicleViewStore((s) => s.resetQuickPhrases);

  const originTone = resolveOriginTone(node.origin);
  const statusMeta = STATUS_META[node.status];
  const impactMeta = IMPACT_META[node.impactCategory];
  const recordedReq = hasRecordedNodeRequirement(node);
  const branchMeta = node.branchMeta;
  const reqMeta = node.requirementMeta;
  const hasPromptTitle =
    recordedReq && Boolean(reqMeta) && node.origin.conversationSource !== 'git-inferred';
  const cleanSubtitle = node.subtitle?.trim() || '';
  const showRawTitle = Boolean(node.rawTitle && node.rawTitle.trim() && node.rawTitle.trim() !== node.title.trim());
  const fullRequirementText = reqMeta?.userPrompt?.trim() || node.requirementOrigin || '';
  const requirementLineCount = fullRequirementText ? fullRequirementText.split(/\r?\n/).length : 0;
  const isLongRequirement = fullRequirementText.length > 180 || requirementLineCount > 4;
  const isRequirementClamped = isLongRequirement && !reqExpanded;
  const primaryHeaderRef = reqMeta?.linkedRefs?.[0] || node.ref;

  const changedFiles = node.evidence.changedFiles ?? [];
  const visibleFiles = showAllFiles ? changedFiles : changedFiles.slice(0, 10);
  const commitPairs = node.evidence.commitShas.map((sha, idx) => ({
    sha,
    message: node.evidence.commitMessages?.[idx] || '',
  }));
  const visibleCommits = showAllCommits ? commitPairs : commitPairs.slice(0, 8);

  const readSelectionQuote = useCallback(() => {
    const drawer = drawerRef.current;
    const body = bodyRef.current;
    const sel = window.getSelection?.();
    if (!drawer || !body || !sel || sel.rangeCount === 0 || sel.isCollapsed) {
      setSelectedQuote(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!selectionIntersectsSelectableZone(drawer, body, range)) {
      setSelectedQuote(null);
      return;
    }
    const cleaned = stripChronicleSectionHeaders(sel.toString());
    if (cleaned.length === 0 || cleaned.length > MAX_SELECTION_LEN) {
      setSelectedQuote(null);
      return;
    }
    setSelectedQuote(cleaned);
  }, []);

  useEffect(() => {
    const onSelectionChange = () => {
      // BL-P1-07: Never mutate selection state mid-drag (defer commit until pointerup/mouseup).
      if (isPointerDraggingRef.current) return;
      if (
        selectionBarRef.current &&
        document.activeElement instanceof Node &&
        selectionBarRef.current.contains(document.activeElement)
      ) {
        return;
      }
      readSelectionQuote();
    };

    const onPointerEnd = () => {
      if (!isPointerDraggingRef.current) return;
      isPointerDraggingRef.current = false;
      readSelectionQuote();
    };

    const onGlobalPointerDown = (e: Event) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (selectionBarRef.current?.contains(target)) return;
      if (bodyRef.current?.contains(target)) return;
      isPointerDraggingRef.current = false;
      setSelectedQuote(null);
      setPhraseEditorOpen(false);
    };

    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('pointerdown', onGlobalPointerDown, true);
    document.addEventListener('mousedown', onGlobalPointerDown, true);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('mouseup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    window.addEventListener('blur', onPointerEnd);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('pointerdown', onGlobalPointerDown, true);
      document.removeEventListener('mousedown', onGlobalPointerDown, true);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('mouseup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      window.removeEventListener('blur', onPointerEnd);
    };
  }, [readSelectionQuote]);

  const jumpToCompare = (displayMode: 'plain' | 'code') => {
    const pair = effectiveComparePair;
    if (!pair) return;
    const compare = useCompareStore.getState();
    compare.setCompareBaseRef(pair.baseRef);
    compare.setCompareTargetRef(pair.targetRef);
    if (node.evidence.route) {
      compare.setRoute(node.evidence.route);
    }
    compare.openBackendDiff(displayMode);
    void compare.resolveTargetsForPair(pair.baseRef, pair.targetRef, !node.evidence.route);
  };

  const jumpToTask = () => {
    const taskId = node.evidence.taskId;
    if (!taskId) return;
    void useTaskStore.getState().selectTask(taskId);
    useUiStore.getState().setTaskPanelOpen(true);
  };

  const launchNodeTask = (launchMode: 'continue' | 'fork') => {
    const sourceRef = resolveNodeSourceRef(node, baseBranch);
    const sourceSha = resolveNodeSourceSha(node);
    useTaskStore.getState().openComposer({
      sourceRef,
      sourceSha,
      regions: [],
      route: node.evidence.route,
      defaultKind: 'code-change',
      defaultTitle:
        launchMode === 'fork' ? `派生新分支：${node.title}` : `基于 ${node.title} 继续迭代`,
      defaultInstruction: buildNodeTaskInstruction(node, launchMode, sourceRef, sourceSha),
    });
  };

  const launchSelectionTask = (phrase?: string) => {
    if (!selectedQuote) return;
    const sourceRef = resolveNodeSourceRef(node, baseBranch);
    const sourceSha = resolveNodeSourceSha(node);
    const shortSha = sourceSha ? sourceSha.slice(0, 7) : node.shortSha || 'HEAD';
    const suffix = phrase ? `\n\n请重点：${phrase}` : '\n\n请基于以上引用内容继续分析并落实修改。';
    useTaskStore.getState().openComposer({
      sourceRef,
      sourceSha,
      regions: [],
      route: node.evidence.route,
      defaultKind: 'code-change',
      defaultTitle: phrase ? `${phrase}：${node.title}` : `引用追问：${node.title}`,
      defaultInstruction: `引用自节点「${node.title}」（${sourceRef} @ ${shortSha}）：\n\n> ${selectedQuote.replace(/\n/g, '\n> ')}${suffix}`,
    });
    setSelectedQuote(null);
    setPhraseEditorOpen(false);
    try {
      window.getSelection?.()?.removeAllRanges();
    } catch {
      // Ignore selection clear failures in non-browser environments.
    }
  };

  const handleAddPhrase = (e: React.FormEvent) => {
    e.preventDefault();
    if (addQuickPhrase(newPhrase)) {
      setNewPhrase('');
    }
  };

  return (
    <aside
      ref={drawerRef}
      className="bl-ch-drawer"
      data-testid="chronicle-detail-drawer"
      aria-label="节点溯源详情"
    >
      {/* 精简头部（96–125px）：单行轻元信息 + 最多 2 行主标题 + 单行坐标时间；原始标题/会话/完整分支列表收归下方技术溯源 */}
      <div className="bl-ch-drawer-head">
        <div className="min-w-0 flex-1">
          <div className="bl-ch-drawer-meta-row">
            {reqMeta && (
              <>
                <span className="bl-ch-drawer-turn mono shrink-0" data-testid="chronicle-drawer-turn-badge">
                  #{reqMeta.turnIndex}
                </span>
                <span className="bl-ch-meta-sep shrink-0" aria-hidden="true">
                  ·
                </span>
              </>
            )}
            <span
              className="bl-ch-drawer-origin truncate"
              data-tone={originTone}
              data-conversation-source={node.origin.conversationSource || undefined}
            >
              {formatOriginBadgeText(node.origin)}
            </span>
            {node.origin.stale && (
              <span className="bl-ch-badge bl-ch-stale-chip shrink-0" data-tone="stale" data-stale-badge="true">
                旧提交
              </span>
            )}
            <span className="bl-ch-meta-sep shrink-0" aria-hidden="true">
              ·
            </span>
            <span className="bl-ch-status-inline shrink-0" data-tone={statusMeta.tone}>
              <span className="bl-ch-status-dot" aria-hidden="true" />
              <span>{statusMeta.label}</span>
            </span>
            <span className="bl-ch-meta-sep shrink-0" aria-hidden="true">
              ·
            </span>
            <span className="bl-ch-impact bl-ch-impact-plain shrink-0" data-impact={impactMeta.tone}>
              {impactMeta.label}
            </span>
          </div>
          <h2
            className="bl-ch-drawer-title"
            title={hasPromptTitle ? fullRequirementText || node.title : node.title}
          >
            {node.title}
          </h2>
          {cleanSubtitle && (
            <p
              className="bl-ch-drawer-subtitle truncate"
              data-testid="chronicle-drawer-subtitle"
              title={cleanSubtitle}
            >
              <span className="bl-ch-subtitle-prefix">做了 · </span>
              <span>{cleanSubtitle}</span>
            </p>
          )}
          <div className="bl-ch-drawer-submeta mono truncate">
            {phase && (
              <>
                <span>阶段 {phase.order}</span>
                <span className="bl-ch-meta-sep" aria-hidden="true">
                  ·
                </span>
              </>
            )}
            <span>{primaryHeaderRef}</span>
            {node.timestamp && (
              <>
                <span className="bl-ch-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span>{formatChronicleDate(node.timestamp)}</span>
              </>
            )}
            {node.origin.sourceChannel && (
              <>
                <span className="bl-ch-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span>{node.origin.sourceChannel}</span>
              </>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {onOpenTrace && (
            <button
              type="button"
              data-testid="chronicle-open-trace-btn"
              onClick={() => onOpenTrace(node)}
              className="bl-pill-action text-[11.5px] whitespace-nowrap"
              title="在执行轨迹检查器中查看该节点的详细步骤与工具调用"
            >
              查看执行轨迹
            </button>
          )}
          {(hasForkChildren || isFocused) && onFocusNode && (
            <button
              type="button"
              data-testid="chronicle-drawer-focus-btn"
              onClick={() => onFocusNode(isFocused ? null : node.id)}
              className="bl-pill-action text-[11.5px] whitespace-nowrap"
              style={{ color: isFocused ? 'var(--accent)' : undefined }}
            >
              {isFocused ? '退出聚焦' : '聚焦子树'}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭溯源详情"
            className="bl-pill-action bl-icon-pill flex items-center justify-center shrink-0 text-[15px]"
          >
            ×
          </button>
        </div>
      </div>

      {/* 滚动正文（P1-4 / REQ-026 阅读优先：弱化需求原文框并默认折叠长原文，首屏直出改进结论；完整原文保留可划词引用） */}
      <div
        ref={bodyRef}
        className="bl-ch-drawer-body"
        onPointerDown={() => {
          isPointerDraggingRef.current = true;
        }}
        onMouseDown={() => {
          isPointerDraggingRef.current = true;
        }}
        onKeyUp={readSelectionQuote}
      >
        {recordedReq ? (
          <>
            <section className="bl-ch-drawer-section">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="caps">
                  {reqMeta ? '01 · 本轮用户需求原文' : '01 · 需求由来'}
                </div>
                {isLongRequirement && (
                  <button
                    type="button"
                    data-testid="chronicle-req-expand-btn"
                    aria-expanded={reqExpanded}
                    onClick={() => setReqExpanded((v) => !v)}
                    className="bl-ch-req-expand-btn"
                  >
                    {reqExpanded ? '收起原文' : '展开全文'}
                  </button>
                )}
              </div>
              <div
                className="bl-ch-callout text-[12.5px] leading-relaxed"
                data-clamped={isRequirementClamped ? 'true' : 'false'}
                data-chronicle-selectable="true"
                data-testid="chronicle-drawer-requirement-text"
              >
                <div className="bl-ch-callout-text whitespace-pre-wrap">{fullRequirementText}</div>
              </div>
            </section>

            <section
              className="bl-ch-drawer-section"
              data-chronicle-selectable="true"
              data-testid="chronicle-drawer-core-summary"
            >
              <div className="caps mb-1.5">
                {reqMeta ? '02 · AI 改进结论与说明' : '02 · 核心结论与改善要点'}
              </div>
              {reqMeta?.outcomeSummary && reqMeta.outcomeSummary.trim() !== node.summary.trim() && (
                <p className="text-[12.5px] leading-relaxed mb-1.5 font-medium" style={{ color: 'var(--ink)' }}>
                  {reqMeta.outcomeSummary}
                </p>
              )}
              <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--ink)' }}>
                {node.summary}
              </p>

              {node.improvements.length > 0 && (
                <ul className="bl-ch-tl-bullets mt-2.5">
                  {node.improvements.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              )}

              {node.evidence.reportMarkdown && (
                <div className="bl-ch-doc-box mt-3">
                  <div className="flex items-center justify-between gap-2 pb-2 mb-2" style={{ borderBottom: '1px solid var(--hair)' }}>
                    <span className="text-[11.5px] font-semibold">
                      原开发 Agent 详尽文档
                      {node.evidence.reportSource ? `（${node.evidence.reportSource}）` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => setMarkdownExpanded((v) => !v)}
                      className="text-[11px] sheet-link"
                    >
                      {markdownExpanded ? '收起' : '展开'}
                    </button>
                  </div>
                  {markdownExpanded && (
                    <div data-testid="chronicle-report-markdown">
                      <SafeMarkdown content={node.evidence.reportMarkdown} />
                    </div>
                  )}
                </div>
              )}
            </section>
          </>
        ) : (
          <>
            <section
              className="bl-ch-drawer-section"
              data-chronicle-selectable="true"
              data-testid="chronicle-drawer-core-summary"
            >
              <div className="caps mb-1.5">01 · 核心结论与改善要点</div>
              <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--ink)' }}>
                {node.summary}
              </p>

              {node.improvements.length > 0 && (
                <ul className="bl-ch-tl-bullets mt-2.5">
                  {node.improvements.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              )}

              {node.evidence.reportMarkdown && (
                <div className="bl-ch-doc-box mt-3">
                  <div className="flex items-center justify-between gap-2 pb-2 mb-2" style={{ borderBottom: '1px solid var(--hair)' }}>
                    <span className="text-[11.5px] font-semibold">
                      原开发 Agent 详尽文档
                      {node.evidence.reportSource ? `（${node.evidence.reportSource}）` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => setMarkdownExpanded((v) => !v)}
                      className="text-[11px] sheet-link"
                    >
                      {markdownExpanded ? '收起' : '展开'}
                    </button>
                  </div>
                  {markdownExpanded && (
                    <div data-testid="chronicle-report-markdown">
                      <SafeMarkdown content={node.evidence.reportMarkdown} />
                    </div>
                  )}
                </div>
              )}

              <p
                className="bl-ch-unrecorded-footnote"
                data-testid="chronicle-unrecorded-requirement-hint"
              >
                原始需求未记录；上方标题与说明由系统结合提交记录与改动文件自动整理
              </p>
            </section>
          </>
        )}

        {/* 技术溯源与提交明细（默认单行摘要折叠，按需展开；无可读摘要或无 SHA 历史任务默认展开） */}
        <section className="bl-ch-drawer-section bl-ch-tech-section">
          <button
            type="button"
            className="bl-ch-tech-toggle"
            data-testid="chronicle-tech-details-toggle"
            aria-expanded={techDetailsOpen}
            onClick={() => setTechDetailsOpen((v) => !v)}
          >
            <div className="min-w-0 flex-1 text-left">
              <div className="caps">技术溯源与提交明细</div>
              <div className="bl-ch-tech-summary mono truncate">
                {node.ref}
                {node.mergeBaseSha ? ` · ${node.mergeBaseSha.slice(0, 7)} → ` : ' · '}
                {node.shortSha ||
                  (node.sha
                    ? node.sha.slice(0, 7)
                    : liveBranch
                      ? `分支 ${liveBranch.shortSha || liveBranch.ref}`
                      : '无提交')}
                {` · ${node.evidence.changedFilesCount} 文件`}
                {commitPairs.length > 0 ? ` · ${commitPairs.length} 提交` : ''}
              </div>
            </div>
            <span className="bl-ch-tech-chevron mono shrink-0" aria-hidden="true">
              {techDetailsOpen ? '▾' : '▸'}
            </span>
          </button>

          {techDetailsOpen && (
            <div className="mt-2" data-testid="chronicle-tech-details-panel">
              {node.sha ? (
                <div className="bl-ch-coord-card">
                  {showRawTitle && (
                    <div className="bl-ch-coord-row" data-testid="chronicle-raw-title" title={node.rawTitle}>
                      <span className="bl-ch-coord-label">原始标题</span>
                      <span className="mono text-[11.5px] break-all text-right">{node.rawTitle}</span>
                    </div>
                  )}
                  {reqMeta?.sessionTitle && (
                    <div className="bl-ch-coord-row" data-testid="chronicle-drawer-session-title">
                      <span className="bl-ch-coord-label">来源会话</span>
                      <span className="mono text-[11.5px] break-all text-right">{reqMeta.sessionTitle}</span>
                    </div>
                  )}
                  <div className="bl-ch-coord-row">
                    <span className="bl-ch-coord-label">分叉基线</span>
                    <span className="mono text-[11.5px] break-all">
                      {node.parentRef} · <code>{node.mergeBaseSha.slice(0, 7) || '—'}</code>
                    </span>
                  </div>
                  <div className="bl-ch-coord-row">
                    <span className="bl-ch-coord-label">当前目标</span>
                    <span className="mono text-[11.5px] break-all">
                      {node.ref} · <code>{node.shortSha || node.sha.slice(0, 7)}</code>
                    </span>
                  </div>
                  {node.mergedIntoRef && (
                    <div className="bl-ch-coord-row">
                      <span className="bl-ch-coord-label">合入去向</span>
                      <span className="mono text-[11.5px]">{node.mergedIntoRef}</span>
                    </div>
                  )}
                  {reqMeta && reqMeta.linkedRefs.length > 0 && (
                    <div className="bl-ch-coord-row" data-testid="chronicle-drawer-linked-refs">
                      <span className="bl-ch-coord-label">关联分支</span>
                      <span className="mono text-[11.5px] break-all text-right">
                        {reqMeta.linkedRefs.join(' · ')}
                      </span>
                    </div>
                  )}
                  {branchMeta && (
                    <div className="bl-ch-coord-row" data-testid="chronicle-drawer-branch-meta">
                      <span className="bl-ch-coord-label">聚合规模</span>
                      <span className="mono text-[11.5px] text-right">
                        {branchMeta.commitCount} 次提交
                        {branchMeta.absorbedTrunkCommits && branchMeta.absorbedTrunkCommits > 0
                          ? `（含 ${branchMeta.absorbedTrunkCommits} 历史提交）`
                          : ''}
                      </span>
                    </div>
                  )}
                  {branchMeta?.tagNames && branchMeta.tagNames.length > 0 && (
                    <div className="bl-ch-coord-row">
                      <span className="bl-ch-coord-label">版本标签</span>
                      <span className="mono text-[11.5px]">{branchMeta.tagNames.join(', ')}</span>
                    </div>
                  )}
                  {node.evidence.route && (
                    <div className="bl-ch-coord-row">
                      <span className="bl-ch-coord-label">关联页面</span>
                      <span className="mono text-[11.5px]">{node.evidence.route}</span>
                    </div>
                  )}
                  <div className="bl-ch-coord-row">
                    <span className="bl-ch-coord-label">改动规模</span>
                    <span className="mono text-[11.5px]">
                      {node.evidence.changedFilesCount} 个文件
                      {commitPairs.length > 0
                        ? ` · ${commitPairs.length} 次提交`
                        : reqMeta && reqMeta.linkedCommitCount > 0
                          ? ` · 关联 ${reqMeta.linkedCommitCount} 次提交`
                          : ''}
                    </span>
                  </div>
                </div>
              ) : liveBranch ? (
                <div
                  className="bl-ch-coord-card text-[12px]"
                  data-testid="chronicle-live-branch-coord"
                >
                  {showRawTitle && (
                    <div className="bl-ch-coord-row" data-testid="chronicle-raw-title" title={node.rawTitle}>
                      <span className="bl-ch-coord-label">原始标题</span>
                      <span className="mono text-[11.5px] break-all text-right">{node.rawTitle}</span>
                    </div>
                  )}
                  {reqMeta?.sessionTitle && (
                    <div className="bl-ch-coord-row" data-testid="chronicle-drawer-session-title">
                      <span className="bl-ch-coord-label">来源会话</span>
                      <span className="mono text-[11.5px] break-all text-right">{reqMeta.sessionTitle}</span>
                    </div>
                  )}
                  <div className="bl-ch-coord-row">
                    <span className="bl-ch-coord-label">关联分支</span>
                    <span className="mono text-[11.5px] break-all">
                      {liveBranch.ref}
                      {liveBranch.shortSha ? (
                        <>
                          {' '}
                          · <code>{liveBranch.shortSha}</code>
                        </>
                      ) : null}
                    </span>
                  </div>
                  <div className="bl-ch-coord-row">
                    <span className="bl-ch-coord-label">对比基线</span>
                    <span className="mono text-[11.5px] break-all">
                      {effectiveComparePair?.baseRef || node.parentRef || baseBranch}
                    </span>
                  </div>
                  {reqMeta && reqMeta.linkedRefs.length > 0 && (
                    <div className="bl-ch-coord-row" data-testid="chronicle-drawer-linked-refs">
                      <span className="bl-ch-coord-label">全部关联分支</span>
                      <span className="mono text-[11.5px] break-all text-right">
                        {reqMeta.linkedRefs.join(' · ')}
                      </span>
                    </div>
                  )}
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>
                    该节点未绑定独立提交 SHA，当前关联分支仍在仓库中有效，可直接查看差异。
                  </div>
                </div>
              ) : (
                <div className="bl-ch-coord-card text-[12px]" style={{ color: 'var(--muted)' }}>
                  {showRawTitle && (
                    <div className="bl-ch-coord-row" data-testid="chronicle-raw-title" title={node.rawTitle}>
                      <span className="bl-ch-coord-label">原始标题</span>
                      <span className="mono text-[11.5px] break-all text-right">{node.rawTitle}</span>
                    </div>
                  )}
                  {reqMeta?.sessionTitle && (
                    <div className="bl-ch-coord-row" data-testid="chronicle-drawer-session-title">
                      <span className="bl-ch-coord-label">来源会话</span>
                      <span className="mono text-[11.5px] break-all text-right">{reqMeta.sessionTitle}</span>
                    </div>
                  )}
                  <div className="font-medium" style={{ color: 'var(--ink)' }}>
                    历史分支与提交已不可用
                  </div>
                  <div className="mono text-[11px] mt-1" style={{ color: 'var(--faint)' }}>
                    原分支：{node.ref} · 基准：{node.parentRef}
                  </div>
                  {reqMeta && reqMeta.linkedRefs.length > 0 && (
                    <div
                      className="mono text-[11px] mt-1"
                      style={{ color: 'var(--faint)' }}
                      data-testid="chronicle-drawer-linked-refs"
                    >
                      关联分支：{reqMeta.linkedRefs.join(' · ')}
                      {reqMeta.linkedCommitCount > 0 ? ` · 关联 ${reqMeta.linkedCommitCount} 提交` : ''}
                    </div>
                  )}
                </div>
              )}

              {commitPairs.length > 0 && (
                <div className="mt-2.5">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--muted)' }}>
                      提交记录（{commitPairs.length}）
                    </span>
                    {commitPairs.length > 8 && (
                      <button
                        type="button"
                        onClick={() => setShowAllCommits((v) => !v)}
                        className="text-[11px] sheet-link"
                      >
                        {showAllCommits ? '收起' : `展开全部 ${commitPairs.length} 条`}
                      </button>
                    )}
                  </div>
                  <ul className="bl-ch-commit-list">
                    {visibleCommits.map((c) => (
                      <li key={c.sha} className="bl-ch-commit-item">
                        <code className="mono shrink-0">{c.sha.slice(0, 7)}</code>
                        <span className="truncate" title={c.message || c.sha}>
                          {c.message || '（无提交说明）'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {changedFiles.length > 0 && (
                <div className="mt-2.5">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--muted)' }}>
                      变动文件清单（{changedFiles.length}）
                    </span>
                    {changedFiles.length > 10 && (
                      <button
                        type="button"
                        onClick={() => setShowAllFiles((v) => !v)}
                        className="text-[11px] sheet-link"
                      >
                        {showAllFiles ? '收起' : `展开全部 ${changedFiles.length} 个`}
                      </button>
                    )}
                  </div>
                  <ul className="bl-ch-file-list mono">
                    {visibleFiles.map((file) => (
                      <li key={file} className="truncate" title={file}>
                        {file}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>

        {/* 视觉缩略图 */}
        {node.evidence.previewThumbnails && node.evidence.previewThumbnails.length > 0 && (
          <section className="bl-ch-drawer-section">
            <div className="caps mb-1.5">视觉验收与页面快照</div>
            <div className="grid grid-cols-2 gap-2">
              {node.evidence.previewThumbnails.slice(0, 4).map((url, idx) => {
                const resolvedUrl = resolveApiUrl(url);
                return (
                  <a
                    key={url}
                    href={resolvedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="bl-ch-thumb-link"
                  >
                    <img
                      src={resolvedUrl}
                      alt={`${node.title} 快照 ${idx + 1}`}
                      loading="lazy"
                      className="w-full h-24 object-cover"
                    />
                  </a>
                );
              })}
            </div>
          </section>
        )}
      </div>

      {/* BL-P1-07：选区带入任务浮动条停靠在底栏正上方，弹出/收起时正文顶部 0px 零跳动 */}
      {selectedQuote && (
        <div
          ref={selectionBarRef}
          className="bl-ch-selection-bar"
          data-testid="chronicle-selection-bar"
          onMouseDown={(e) => {
            // Keep text selection alive when clicking toolbar buttons (except phrase input).
            if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] truncate" style={{ color: 'var(--muted)' }}>
              已选 {selectedQuote.length} 字：「{selectedQuote.slice(0, 28)}
              {selectedQuote.length > 28 ? '…' : ''}」
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                data-testid="chronicle-selection-to-task"
                onClick={() => launchSelectionTask()}
                className="sheet-btn sheet-btn-primary h-6 px-2.5 text-[11.5px]"
              >
                带入任务
              </button>
              <button
                type="button"
                data-testid="chronicle-quick-phrases-edit-btn"
                onClick={() => setPhraseEditorOpen((v) => !v)}
                className="bl-pill-action text-[11px] px-2 py-0.5"
              >
                {phraseEditorOpen ? '完成' : '词条'}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
            {quickPhrases.map((phrase, idx) => (
              <span key={phrase} className="inline-flex items-center gap-0.5">
                <button
                  type="button"
                  data-testid={`chronicle-quick-phrase-${idx}`}
                  onClick={() => launchSelectionTask(phrase)}
                  className="bl-ch-phrase-chip"
                >
                  + {phrase}
                </button>
                {phraseEditorOpen && (
                  <button
                    type="button"
                    aria-label={`删除快捷词 ${phrase}`}
                    onClick={() => removeQuickPhrase(idx)}
                    className="text-[11px] px-1 opacity-70 hover:opacity-100"
                  >
                    ×
                  </button>
                )}
              </span>
            ))}
          </div>

          {phraseEditorOpen && (
            <form onSubmit={handleAddPhrase} className="flex items-center gap-1.5 mt-2">
              <input
                type="text"
                value={newPhrase}
                onChange={(e) => setNewPhrase(e.target.value)}
                placeholder="新增快捷补充词（最多16字）"
                data-testid="chronicle-quick-phrase-input"
                className="sheet-input h-7 text-[11.5px] flex-1"
              />
              <button
                type="submit"
                data-testid="chronicle-quick-phrase-add-btn"
                className="sheet-btn h-7 px-2 text-[11px]"
              >
                添加
              </button>
              <button
                type="button"
                onClick={resetQuickPhrases}
                className="text-[11px] sheet-link shrink-0"
              >
                恢复默认
              </button>
            </form>
          )}
        </div>
      )}

      {/* 固定紧凑单行底栏（<= 64px）：左侧轻量次级操作，右侧唯一主 CTA */}
      <div className="bl-ch-drawer-foot" data-testid="chronicle-drawer-foot">
        <div className="bl-ch-drawer-foot-secondary">
          {effectiveComparePair && (
            <button
              type="button"
              data-testid="chronicle-launch-task-btn"
              onClick={() => launchNodeTask('continue')}
              className="bl-pill-action bl-ch-foot-btn"
              title="基于此节点发起任务"
            >
              发起任务
            </button>
          )}
          <button
            type="button"
            data-testid="chronicle-fork-task-btn"
            onClick={() => launchNodeTask('fork')}
            className="bl-pill-action bl-ch-foot-btn"
            title="从此节点创建新分支继续开发"
          >
            创建分支
          </button>
          {effectiveComparePair && (
            <button
              type="button"
              data-testid="chronicle-goto-code-diff"
              onClick={() => jumpToCompare('code')}
              className="bl-pill-action bl-ch-foot-btn"
              title="查看代码差异"
            >
              代码差异
            </button>
          )}
          {node.evidence.taskId && (
            <button
              type="button"
              data-testid="chronicle-goto-task"
              onClick={jumpToTask}
              className="bl-pill-action bl-ch-foot-btn"
              title={`查看关联任务${node.evidence.taskStatus ? `（${node.evidence.taskStatus}）` : ''}`}
            >
              关联任务
            </button>
          )}
        </div>

        <div className="bl-ch-drawer-foot-primary">
          {effectiveComparePair ? (
            <button
              type="button"
              data-testid="chronicle-goto-plain-diff"
              onClick={() => jumpToCompare('plain')}
              className="sheet-btn sheet-btn-primary bl-ch-foot-cta"
              title="查看此次对比（AI 通俗总结）"
            >
              AI 对比
            </button>
          ) : (
            <button
              type="button"
              data-testid="chronicle-launch-task-btn"
              onClick={() => launchNodeTask('continue')}
              className="sheet-btn sheet-btn-primary bl-ch-foot-cta"
              title="基于此节点发起任务"
            >
              发起任务
            </button>
          )}
        </div>
      </div>
    </aside>
  );
};
