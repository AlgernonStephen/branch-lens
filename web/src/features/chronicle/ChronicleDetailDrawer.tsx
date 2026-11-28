import React, { useCallback, useEffect, useRef, useState } from 'react';
import { resolveApiUrl } from '../../api';
import { useCompareStore, useTaskStore, useUiStore } from '../../stores';
import type { ChronicleNode, ChroniclePhase } from '../../types';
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

interface ChronicleDetailDrawerProps {
  node: ChronicleNode;
  baseBranch: string;
  phase?: ChroniclePhase;
  hasForkChildren?: boolean;
  isFocused?: boolean;
  onFocusNode?: (nodeId: string | null) => void;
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
  onClose,
}) => {
  const [markdownExpanded, setMarkdownExpanded] = useState(true);
  const [showAllFiles, setShowAllFiles] = useState(false);
  const [showAllCommits, setShowAllCommits] = useState(false);
  const [selectedQuote, setSelectedQuote] = useState<string | null>(null);
  const [phraseEditorOpen, setPhraseEditorOpen] = useState(false);
  const [newPhrase, setNewPhrase] = useState('');
  const bodyRef = useRef<HTMLDivElement | null>(null);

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
  const showRawTitle = Boolean(node.rawTitle && node.rawTitle.trim() && node.rawTitle.trim() !== node.title.trim());

  const changedFiles = node.evidence.changedFiles ?? [];
  const visibleFiles = showAllFiles ? changedFiles : changedFiles.slice(0, 10);
  const commitPairs = node.evidence.commitShas.map((sha, idx) => ({
    sha,
    message: node.evidence.commitMessages?.[idx] || '',
  }));
  const visibleCommits = showAllCommits ? commitPairs : commitPairs.slice(0, 8);

  const readSelectionQuote = useCallback(() => {
    const container = bodyRef.current;
    const sel = window.getSelection?.();
    if (!container || !sel || sel.rangeCount === 0 || sel.isCollapsed) {
      setSelectedQuote(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const startEl =
      range.startContainer instanceof Element
        ? range.startContainer
        : range.startContainer.parentElement;
    const endEl =
      range.endContainer instanceof Element
        ? range.endContainer
        : range.endContainer.parentElement;
    if (!startEl || !endEl) {
      setSelectedQuote(null);
      return;
    }
    const startZone = startEl.closest('[data-chronicle-selectable="true"]');
    const endZone = endEl.closest('[data-chronicle-selectable="true"]');
    if (!startZone || !endZone || !container.contains(startZone) || !container.contains(endZone)) {
      setSelectedQuote(null);
      return;
    }
    const text = sel.toString().trim();
    if (text.length === 0 || text.length > MAX_SELECTION_LEN) {
      setSelectedQuote(null);
      return;
    }
    setSelectedQuote(text);
  }, []);

  useEffect(() => {
    const onSelectionChange = () => {
      readSelectionQuote();
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [readSelectionQuote]);

  const jumpToCompare = (displayMode: 'plain' | 'code') => {
    const pair = node.evidence.comparePair;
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
      className="bl-ch-drawer"
      data-testid="chronicle-detail-drawer"
      aria-label="节点溯源详情"
    >
      {/* 头部 */}
      <div className="bl-ch-drawer-head">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
            {reqMeta && (
              <span className="bl-ch-turn-badge mono" data-testid="chronicle-drawer-turn-badge">
                #{reqMeta.turnIndex}
              </span>
            )}
            <span className="bl-ch-badge" data-tone={originTone}>
              {formatOriginBadgeText(node.origin)}
            </span>
            {node.origin.stale && (
              <span className="bl-ch-badge" data-tone="stale" data-stale-badge="true">
                旧提交
              </span>
            )}
            <span className="bl-ch-status" data-tone={statusMeta.tone}>
              {statusMeta.label}
            </span>
            <span className="bl-ch-impact" data-impact={impactMeta.tone}>
              {impactMeta.label}
            </span>
          </div>
          <h2 className="text-[15px] font-semibold leading-snug break-words">{node.title}</h2>
          <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] mono" style={{ color: 'var(--faint)' }}>
            {phase && <span>阶段 {phase.order} · {phase.title}</span>}
            {reqMeta?.sessionTitle && (
              <span data-testid="chronicle-drawer-session-title">会话：{reqMeta.sessionTitle}</span>
            )}
            {node.origin.sourceChannel && <span>渠道：{node.origin.sourceChannel}</span>}
            <span>{formatChronicleDate(node.timestamp)}</span>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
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

      {/* 选区带入任务浮动条（选中 1..4000 字时展示） */}
      {selectedQuote && (
        <div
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

      {/* 滚动正文 */}
      <div
        ref={bodyRef}
        className="bl-ch-drawer-body"
        onMouseUp={readSelectionQuote}
        onKeyUp={readSelectionQuote}
      >
        {/* ① 需求由来（区分一手记录需求 vs 纯 Git 自动整理的诚实说明） */}
        <section className="bl-ch-drawer-section">
          <div className="caps mb-1.5">
            {reqMeta && recordedReq ? '01 · 本轮用户需求原文' : '01 · 需求由来'}
          </div>
          {recordedReq ? (
            <div
              className="bl-ch-callout text-[12.5px] leading-relaxed whitespace-pre-wrap"
              data-chronicle-selectable="true"
              data-testid="chronicle-drawer-requirement-text"
            >
              {reqMeta?.userPrompt?.trim() || node.requirementOrigin}
            </div>
          ) : (
            <div
              className="bl-ch-callout text-[12px] leading-relaxed"
              data-tone="muted"
              data-testid="chronicle-unrecorded-requirement-hint"
            >
              原始需求未记录；上方标题与说明由系统结合提交记录与改动文件自动整理
            </div>
          )}
        </section>

        {/* ② 改善内容与原 Agent 文档 */}
        <section className="bl-ch-drawer-section" data-chronicle-selectable="true">
          <div className="caps mb-1.5">
            {reqMeta ? '02 · AI 改进结论与说明' : '02 · 改善内容与说明'}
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

        {/* ③ 精确 Git 溯源坐标 */}
        <section className="bl-ch-drawer-section">
          <div className="caps mb-1.5">03 · 精确 Git 溯源坐标</div>
          {node.sha ? (
            <div className="bl-ch-coord-card">
              {showRawTitle && (
                <div className="bl-ch-coord-row" data-testid="chronicle-raw-title">
                  <span className="bl-ch-coord-label">原始标题</span>
                  <span className="mono text-[11px] break-all text-right" style={{ color: 'var(--muted)' }}>
                    {node.rawTitle}
                  </span>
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
          ) : (
            <div className="bl-ch-coord-card text-[12px]" style={{ color: 'var(--muted)' }}>
              {showRawTitle && (
                <div className="bl-ch-coord-row mb-1" data-testid="chronicle-raw-title">
                  <span className="bl-ch-coord-label">原始标题</span>
                  <span className="mono text-[11px] break-all text-right" style={{ color: 'var(--muted)' }}>
                    {node.rawTitle}
                  </span>
                </div>
              )}
              <div className="font-medium" style={{ color: 'var(--ink)' }}>
                历史分支与提交已不可用
              </div>
              <div className="mono text-[11px] mt-1" style={{ color: 'var(--faint)' }}>
                原分支：{node.ref} · 基准：{node.parentRef}
              </div>
              {reqMeta && reqMeta.linkedRefs.length > 0 && (
                <div className="mono text-[11px] mt-1" style={{ color: 'var(--faint)' }}>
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
        </section>

        {/* ④ 视觉缩略图 */}
        {node.evidence.previewThumbnails && node.evidence.previewThumbnails.length > 0 && (
          <section className="bl-ch-drawer-section">
            <div className="caps mb-1.5">04 · 视觉验收与页面快照</div>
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

      {/* 固定底栏：从节点继续迭代 / 派生新分支 + 一键直达原始证据 */}
      <div className="bl-ch-drawer-foot">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            data-testid="chronicle-launch-task-btn"
            onClick={() => launchNodeTask('continue')}
            className="sheet-btn sheet-btn-accent w-full justify-center text-[12px]"
          >
            基于此节点发起任务
          </button>
          <button
            type="button"
            data-testid="chronicle-fork-task-btn"
            onClick={() => launchNodeTask('fork')}
            className="sheet-btn w-full justify-center text-[12px]"
          >
            从此节点 fork 新分支
          </button>
        </div>

        {node.evidence.comparePair && (
          <>
            <button
              type="button"
              data-testid="chronicle-goto-plain-diff"
              onClick={() => jumpToCompare('plain')}
              className="sheet-btn sheet-btn-primary w-full justify-center text-[12.5px]"
            >
              查看此次对比（AI 通俗总结）
            </button>
            <div className={node.evidence.taskId ? 'grid grid-cols-2 gap-2' : 'flex'}>
              <button
                type="button"
                data-testid="chronicle-goto-code-diff"
                onClick={() => jumpToCompare('code')}
                className="sheet-btn w-full justify-center text-[12.5px]"
              >
                查看代码差异
              </button>
              {node.evidence.taskId && (
                <button
                  type="button"
                  data-testid="chronicle-goto-task"
                  onClick={jumpToTask}
                  className="sheet-btn sheet-btn-accent w-full justify-center text-[12.5px]"
                >
                  查看关联任务
                </button>
              )}
            </div>
          </>
        )}
        {!node.evidence.comparePair && node.evidence.taskId && (
          <button
            type="button"
            data-testid="chronicle-goto-task"
            onClick={jumpToTask}
            className="sheet-btn sheet-btn-accent w-full justify-center text-[12.5px]"
          >
            查看关联任务{node.evidence.taskStatus ? `（${node.evidence.taskStatus}）` : ''}
          </button>
        )}
      </div>
    </aside>
  );
};
