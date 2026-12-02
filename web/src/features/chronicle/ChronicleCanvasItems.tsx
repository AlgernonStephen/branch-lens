import React, { useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import { connectorPath } from './canvas/edges';
import type { Point } from './canvas/regionIndex';
import {
  IMPACT_META,
  STATUS_META,
  SWIMLANE_NODE_H,
  SWIMLANE_NODE_W,
  formatOriginBadgeText,
  formatShortDate,
  hasRecordedNodeRequirement,
  resolveOriginTone,
  sanitizeChroniclePreviewText,
  type LayoutCollapsedSegment,
  type LayoutEdge,
  type LayoutNode,
} from './chronicleMeta';

export type EdgeDragUpdater = (nodeId: string, livePosition: Point) => void;

export interface ChronicleCardProps {
  item: LayoutNode;
  overview: boolean;
  selected: boolean;
  isLatest?: boolean;
  dimmed: boolean;
  searchMatch?: boolean;
  childCount: number;
  descendantCount: number;
  isCollapsed: boolean;
  isFocusedRoot: boolean;
  hasToggleCollapseBranch: boolean;
  hasFocusNode: boolean;
  suppressClickRef: RefObject<boolean>;
  onBeginPointerDown: (
    ev: React.PointerEvent<HTMLElement>,
    nodeId: string,
    originPosition: Point,
  ) => void;
  onSelectNode: (nodeId: string) => void;
  onToggleCollapseBranch: (nodeId: string) => void;
  onFocusNode: (nodeId: string | null) => void;
}

export const ChronicleCard: React.FC<ChronicleCardProps> = React.memo(
  ({
    item,
    overview,
    selected,
    isLatest = false,
    dimmed,
    searchMatch = false,
    childCount,
    descendantCount,
    isCollapsed,
    isFocusedRoot,
    hasToggleCollapseBranch,
    hasFocusNode,
    suppressClickRef,
    onBeginPointerDown,
    onSelectNode,
    onToggleCollapseBranch,
    onFocusNode,
  }) => {
    const { node } = item;
    const originTone = resolveOriginTone(node.origin);
    const statusMeta = STATUS_META[node.status];
    const impactMeta = IMPACT_META[node.impactCategory];
    const recordedReq = hasRecordedNodeRequirement(node);
    const branchMeta = node.branchMeta;
    const reqMeta = node.requirementMeta;

    const handleCardClick = () => {
      if (suppressClickRef.current) return;
      onSelectNode(node.id);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onSelectNode(node.id);
      }
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      onBeginPointerDown(e, node.id, item.position);
    };

    if (overview) {
      return (
        <div
          role="button"
          tabIndex={0}
          data-chronicle-node-id={node.id}
          data-overview-card="true"
          data-selected={selected ? 'true' : 'false'}
          data-latest-node={isLatest ? 'true' : 'false'}
          data-dimmed={dimmed ? 'true' : 'false'}
          data-search-match={searchMatch ? 'true' : 'false'}
          data-status={node.status}
          data-origin-tone={originTone}
          data-dragging="false"
          data-locked={item.positionLocked ? 'true' : 'false'}
          aria-pressed={selected}
          onPointerDown={handlePointerDown}
          onClick={handleCardClick}
          onKeyDown={handleKeyDown}
          className="bl-ch-node-card bl-ch-node-card-overview"
          style={{
            left: `${item.x}px`,
            top: `${item.y}px`,
            width: `${SWIMLANE_NODE_W}px`,
            height: `${SWIMLANE_NODE_H}px`,
          }}
        >
          <div className="bl-ch-node-card-inner bl-ch-node-card-inner-overview">
            <div className="flex items-center gap-2 w-full min-w-0">
              <span className="bl-ch-overview-dot" data-tone={statusMeta.tone} />
              {reqMeta && (
                <span className="bl-ch-turn-badge mono shrink-0" data-testid="chronicle-turn-badge">
                  #{reqMeta.turnIndex}
                </span>
              )}
              <span className="bl-ch-node-title truncate flex-1 text-left" title={node.title}>
                {node.title}
              </span>
              {isCollapsed && descendantCount > 0 && (
                <span className="bl-ch-fold-count mono shrink-0">+{descendantCount}</span>
              )}
            </div>
            <div className="bl-ch-node-ref mono truncate w-full text-left">{node.ref}</div>
          </div>
        </div>
      );
    }

    const originText = formatOriginBadgeText(node.origin);
    const hasPromptTitle =
      recordedReq && Boolean(reqMeta) && node.origin.conversationSource !== 'git-inferred';
    const cleanSubtitle = node.subtitle?.trim() || '';
    const fullPromptText = reqMeta?.userPrompt?.trim() || node.requirementOrigin?.trim() || node.title;
    const displayTitle = hasPromptTitle
      ? sanitizeChroniclePreviewText(node.title) || node.title
      : node.title;
    const primaryDescText = hasPromptTitle
      ? node.summary?.trim() || reqMeta?.outcomeSummary?.trim() || ''
      : recordedReq
        ? reqMeta?.userPrompt?.trim() || node.requirementOrigin
        : node.summary?.trim() || node.title;
    const previewDescText = primaryDescText
      ? sanitizeChroniclePreviewText(primaryDescText) || primaryDescText.trim()
      : '';
    const isAiSummary = node.origin.kind === 'ai-synthesis' && (!recordedReq || hasPromptTitle);
    const descTone = hasPromptTitle
      ? isAiSummary
        ? 'ai'
        : 'summary'
      : recordedReq
        ? 'origin'
        : isAiSummary
          ? 'ai'
          : 'summary';
    const suppressRedundantChangePrefix =
      descTone === 'summary' && /^改动/.test(previewDescText);
    const descPrefix =
      descTone === 'origin'
        ? '由来 · '
        : descTone === 'ai'
          ? 'AI 解读 · '
          : suppressRedundantChangePrefix
            ? ''
            : '改动 · ';
    const absorbedCount = branchMeta?.absorbedTrunkCommits ?? 0;
    const reqPrimaryRef = reqMeta?.linkedRefs?.[0] || node.ref;
    const reqExtraRefsCount =
      reqMeta && reqMeta.linkedRefs.length > 1 ? reqMeta.linkedRefs.length - 1 : 0;
    const hasBranchCommits = Boolean(branchMeta && branchMeta.commitCount > 0);
    const hasReqCommits = Boolean(!branchMeta && reqMeta && reqMeta.linkedCommitCount > 0);

    return (
      <div
        role="button"
        tabIndex={0}
        data-chronicle-node-id={node.id}
        data-overview-card="false"
        data-selected={selected ? 'true' : 'false'}
        data-latest-node={isLatest ? 'true' : 'false'}
        data-dimmed={dimmed ? 'true' : 'false'}
        data-search-match={searchMatch ? 'true' : 'false'}
        data-status={node.status}
        data-origin-tone={originTone}
        data-dragging="false"
        data-locked={item.positionLocked ? 'true' : 'false'}
        aria-pressed={selected}
        onPointerDown={handlePointerDown}
        onClick={handleCardClick}
        onKeyDown={handleKeyDown}
        className="bl-ch-node-card"
        style={{
          left: `${item.x}px`,
          top: `${item.y}px`,
          width: `${SWIMLANE_NODE_W}px`,
          height: `${SWIMLANE_NODE_H}px`,
        }}
      >
        <div
          className="bl-ch-node-card-inner"
          data-has-prompt-title={hasPromptTitle ? 'true' : undefined}
          data-has-subtitle={cleanSubtitle ? 'true' : undefined}
        >
          {/* 行 1：轻元信息（轮次号 + 来源）+ 旧提交告警 + 极简色点状态 */}
          <div className="bl-ch-card-row1 flex items-center justify-between gap-1.5 w-full min-w-0 shrink-0">
            <div className="bl-ch-card-meta-line flex items-center min-w-0 flex-1">
              {reqMeta && (
                <>
                  <span
                    className="bl-ch-card-turn mono shrink-0"
                    data-testid="chronicle-turn-badge"
                    title={reqMeta.sessionTitle ? `会话：${reqMeta.sessionTitle}` : `第 ${reqMeta.turnIndex} 轮需求`}
                  >
                    #{reqMeta.turnIndex}
                  </span>
                  <span className="bl-ch-meta-sep shrink-0" aria-hidden="true">
                    ·
                  </span>
                </>
              )}
              <span
                className="bl-ch-card-origin truncate"
                data-tone={originTone}
                data-conversation-source={node.origin.conversationSource || undefined}
                title={originText}
              >
                {originText}
              </span>
              {node.origin.stale && (
                <span
                  className="bl-ch-badge bl-ch-stale-chip shrink-0 ml-1"
                  data-tone="stale"
                  data-stale-badge="true"
                  title="该 Agent 说明基于旧提交生成"
                >
                  旧提交
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {isLatest && (
                <span
                  className="bl-ch-latest-pill shrink-0"
                  data-testid="chronicle-latest-badge"
                  title="当前最新演进节点"
                >
                  最新
                </span>
              )}
              <span className="bl-ch-status-inline shrink-0" data-tone={statusMeta.tone}>
                <span className="bl-ch-status-dot" aria-hidden="true" />
                <span>{statusMeta.label}</span>
              </span>
            </div>
          </div>

          {/* 行 2：主标题（对话节点 2 行用户原话 / 其他 1 行）+ 可选副标题（「做了 · 具体改动」）+ 单行等宽 Git 坐标 */}
          <div className="w-full min-w-0 text-left shrink-0">
            <div
              className={
                hasPromptTitle
                  ? 'bl-ch-node-title bl-ch-node-title-prompt'
                  : 'bl-ch-node-title truncate'
              }
              title={hasPromptTitle ? fullPromptText : node.title}
            >
              {displayTitle}
            </div>
            {cleanSubtitle && (
              <div
                className="bl-ch-node-subtitle truncate"
                data-testid="chronicle-node-subtitle"
                title={cleanSubtitle}
              >
                <span className="bl-ch-subtitle-prefix">做了 · </span>
                <span>{cleanSubtitle}</span>
              </div>
            )}
            <div className="bl-ch-node-ref mono flex items-center min-w-0">
              <span className="truncate">
                {reqMeta ? reqPrimaryRef : node.ref}
                {reqExtraRefsCount > 0 ? ` +${reqExtraRefsCount}` : ''}
              </span>
              {node.shortSha ? (
                <>
                  <span className="bl-ch-meta-sep shrink-0" aria-hidden="true">
                    ·
                  </span>
                  <span className="shrink-0">{node.shortSha}</span>
                </>
              ) : !hasBranchCommits && !hasReqCommits ? (
                <>
                  <span className="bl-ch-meta-sep shrink-0" aria-hidden="true">
                    ·
                  </span>
                  <span className="shrink-0">无提交</span>
                </>
              ) : null}
              {hasBranchCommits && branchMeta && (
                <>
                  <span className="bl-ch-meta-sep shrink-0" aria-hidden="true">
                    ·
                  </span>
                  <span
                    className="shrink-0"
                    data-testid="chronicle-branch-commits"
                    title={
                      absorbedCount > 0
                        ? `本分支/里程碑共 ${branchMeta.commitCount} 次提交（含 ${absorbedCount} 次历史主干提交）`
                        : `共聚合 ${branchMeta.commitCount} 次提交`
                    }
                  >
                    {branchMeta.commitCount} 提交
                  </span>
                </>
              )}
              {hasReqCommits && reqMeta && (
                <>
                  <span className="bl-ch-meta-sep shrink-0" aria-hidden="true">
                    ·
                  </span>
                  <span
                    className="shrink-0"
                    data-testid="chronicle-req-commits"
                    title={`本轮需求关联 ${reqMeta.linkedCommitCount} 次代码提交`}
                  >
                    {reqMeta.linkedCommitCount} 提交
                  </span>
                </>
              )}
            </div>
          </div>

          {/* 行 3：去 Markdown 噪声的清爽正文 + 极轻行内前缀（对话节点展示 summary 绝不重复原话；含副标题时优雅单行防裁切底栏） */}
          {previewDescText && (
            <p
              className="bl-ch-node-origin min-h-0"
              data-single-line={hasPromptTitle && cleanSubtitle ? 'true' : undefined}
              title={previewDescText}
            >
              {descPrefix && (
                <span className="bl-ch-origin-prefix-inline" data-tone={descTone}>
                  {descPrefix}
                </span>
              )}
              <span>{previewDescText}</span>
            </p>
          )}

          {/* 行 4：极简底栏（无框影响分类 + 文件数/吸收主干提交）+ hover/focus-within 渐进清晰快捷按钮 + 日期 */}
          <div className="flex items-center justify-between gap-1.5 w-full mt-auto pt-1 text-[11px] shrink-0">
            <div className="bl-ch-card-foot-meta flex items-center min-w-0">
              <span className="bl-ch-impact bl-ch-impact-plain shrink-0" data-impact={impactMeta.tone}>
                {impactMeta.label}
              </span>
              <span className="bl-ch-meta-sep shrink-0" aria-hidden="true">
                ·
              </span>
              {absorbedCount > 0 ? (
                <span
                  className="mono truncate"
                  data-testid="chronicle-absorbed-commits"
                  title={`此里程碑节点吸收了 ${absorbedCount} 个前置裸主干提交`}
                >
                  含 {absorbedCount} 历史提交
                </span>
              ) : (
                <span className="mono truncate">
                  {node.evidence.changedFilesCount} 文件
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {childCount > 0 && hasToggleCollapseBranch && (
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
              {(childCount > 0 || isFocusedRoot) && hasFocusNode && (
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
      </div>
    );
  },
);

ChronicleCard.displayName = 'ChronicleCard';

export interface TrunkSegmentPillProps {
  item: LayoutCollapsedSegment;
  onExpandTrunkSegment: (segmentId: string) => void;
}

export const TrunkSegmentPill: React.FC<TrunkSegmentPillProps> = React.memo(
  ({ item, onExpandTrunkSegment }) => {
    const { segment, x, y, kind } = item;
    return (
      <button
        type="button"
        data-testid="chronicle-trunk-segment"
        data-segment-id={segment.id}
        data-segment-kind={kind}
        onClick={(e) => {
          e.stopPropagation();
          onExpandTrunkSegment(segment.id);
        }}
        className="bl-ch-trunk-segment-pill"
        style={{ left: `${x}px`, top: `${y}px` }}
        title={`已折叠 ${segment.count} 个常规主干提交，点击原位展开`}
      >
        <span className="opacity-65">···</span>
        <span className="mono">{segment.count} 个提交</span>
      </button>
    );
  },
);

TrunkSegmentPill.displayName = 'TrunkSegmentPill';

interface EdgeDomRefs {
  path: SVGPathElement | null;
  forkCircle: SVGCircleElement | null;
  mergeCircle: SVGCircleElement | null;
}

export interface EdgesLayerProps {
  mountedEdges: ReadonlyArray<LayoutEdge>;
  highlightedEdgeIds: ReadonlySet<string>;
  hasSelection: boolean;
  edgeDragUpdaterRef: MutableRefObject<EdgeDragUpdater | null>;
}

/**
 * Memoized SVG edge layer maintaining a cardId -> mounted incident edge DOM ref
 * map so single-card dragging updates ONLY incident <path> / <circle> nodes in
 * O(degree) without triggering any React re-render.
 */
export const EdgesLayer: React.FC<EdgesLayerProps> = React.memo(
  ({ mountedEdges, highlightedEdgeIds, hasSelection, edgeDragUpdaterRef }) => {
    const domByEdgeIdRef = useRef<Map<string, EdgeDomRefs>>(new Map());
    const edgesByNodeIdRef = useRef<Map<string, LayoutEdge[]>>(new Map());

    useLayoutEffect(() => {
      const byNode = new Map<string, LayoutEdge[]>();
      const activeIds = new Set<string>();
      for (const item of mountedEdges) {
        activeIds.add(item.id);
        let fromList = byNode.get(item.fromId);
        if (!fromList) {
          fromList = [];
          byNode.set(item.fromId, fromList);
        }
        fromList.push(item);

        if (item.toId !== item.fromId) {
          let toList = byNode.get(item.toId);
          if (!toList) {
            toList = [];
            byNode.set(item.toId, toList);
          }
          toList.push(item);
        }
      }
      edgesByNodeIdRef.current = byNode;

      // Prune unmounted edge DOM refs
      for (const key of domByEdgeIdRef.current.keys()) {
        if (!activeIds.has(key)) {
          domByEdgeIdRef.current.delete(key);
        }
      }

      edgeDragUpdaterRef.current = (nodeId: string, livePos: Point) => {
        const incident = edgesByNodeIdRef.current.get(nodeId);
        if (!incident || incident.length === 0) return;
        for (const item of incident) {
          const dom = domByEdgeIdRef.current.get(item.id);
          if (!dom) continue;
          const fromPos = item.fromId === nodeId ? livePos : item.from.position;
          const toPos = item.toId === nodeId ? livePos : item.to.position;
          if (dom.path) {
            dom.path.setAttribute(
              'd',
              connectorPath(fromPos, toPos, SWIMLANE_NODE_W, SWIMLANE_NODE_H),
            );
          }
          if (dom.forkCircle && item.fromId === nodeId) {
            dom.forkCircle.setAttribute('cx', String(fromPos.x + SWIMLANE_NODE_W));
            dom.forkCircle.setAttribute('cy', String(fromPos.y + SWIMLANE_NODE_H / 2));
          }
          if (dom.mergeCircle && item.toId === nodeId) {
            dom.mergeCircle.setAttribute('cx', String(toPos.x));
            dom.mergeCircle.setAttribute('cy', String(toPos.y + SWIMLANE_NODE_H / 2));
          }
        }
      };

      return () => {
        edgeDragUpdaterRef.current = null;
      };
    }, [mountedEdges, edgeDragUpdaterRef]);

    const ensureDomEntry = (edgeId: string): EdgeDomRefs => {
      let entry = domByEdgeIdRef.current.get(edgeId);
      if (!entry) {
        entry = { path: null, forkCircle: null, mergeCircle: null };
        domByEdgeIdRef.current.set(edgeId, entry);
      }
      return entry;
    };

    return (
      <>
        {mountedEdges.map((item) => {
          const { edge, from, to, spanning } = item;
          const highlighted = highlightedEdgeIds.has(edge.id);
          const dimmed = hasSelection && !highlighted;
          const useAccentMarker = highlighted || edge.kind === 'merge';

          return (
            <g
              key={edge.id}
              className="bl-ch-svg-edge-group"
              data-edge-id={edge.id}
              data-edge-kind={edge.kind}
              data-spanning={spanning ? 'true' : 'false'}
              data-highlighted={highlighted ? 'true' : 'false'}
              data-dimmed={dimmed ? 'true' : 'false'}
            >
              <path
                ref={(el) => {
                  const entry = ensureDomEntry(edge.id);
                  entry.path = el;
                }}
                d={item.path}
                fill="none"
                className="bl-ch-svg-edge"
                markerEnd={
                  useAccentMarker ? 'url(#bl-ch-arrow-accent)' : 'url(#bl-ch-arrow-trunk)'
                }
              />
              {edge.kind === 'fork' && !spanning && (
                <circle
                  ref={(el) => {
                    const entry = ensureDomEntry(edge.id);
                    entry.forkCircle = el;
                  }}
                  cx={from.position.x + SWIMLANE_NODE_W}
                  cy={from.position.y + SWIMLANE_NODE_H / 2}
                  r={highlighted ? 4 : 3}
                  className="bl-ch-svg-anchor"
                />
              )}
              {edge.kind === 'merge' && !spanning && (
                <circle
                  ref={(el) => {
                    const entry = ensureDomEntry(edge.id);
                    entry.mergeCircle = el;
                  }}
                  cx={to.position.x}
                  cy={to.position.y + SWIMLANE_NODE_H / 2}
                  r={highlighted ? 4.2 : 3.2}
                  className="bl-ch-svg-anchor bl-ch-svg-anchor-merge"
                />
              )}
            </g>
          );
        })}
      </>
    );
  },
);

EdgesLayer.displayName = 'EdgesLayer';
