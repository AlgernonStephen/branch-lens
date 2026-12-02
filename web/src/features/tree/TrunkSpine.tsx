import React, { useState } from 'react';
import { Clock } from 'lucide-react';
import { TiltGlass } from '../../ui/TiltGlass';
import type { AgentTask, BranchNode, PreviewInstance } from '../../types';
import { BranchNodeCard } from './BranchNodeCard';
import { BranchTaskTimeline } from './BranchTaskTimeline';
import { compareSiblingBranches, type TrunkSegment } from './lib/trunkSegments';

interface TrunkSpineProps {
  active?: boolean;
  segments: TrunkSegment[];
  baseBranch: string;
  baseNode: BranchNode | null;
  workingNode: BranchNode | null;
  workingMatches: boolean;
  isGlass: boolean;
  indexMap: Map<string, number>;
  childrenMap: Map<string, BranchNode[]>;
  instances: Record<string, PreviewInstance>;
  selectedA: string | null;
  selectedB: string | null;
  showThumbs: boolean;
  thumbnailVersions?: Record<string, number>;
  chromeMissing?: boolean;
  snapshottingRef: string | null;
  batchSnapshotting: boolean;
  analyzingRefs: Record<string, boolean>;
  expandedAnalysis: Record<string, boolean>;
  aiHasKey: boolean;
  aiModel: string;
  taskSourceByBranch?: Record<string, string>;
  tasksByBranch?: Record<string, AgentTask[]>;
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

export const TrunkSpine: React.FC<TrunkSpineProps> = ({
  active = true,
  segments,
  baseBranch,
  baseNode,
  workingNode,
  workingMatches,
  isGlass,
  indexMap,
  childrenMap,
  instances,
  selectedA,
  selectedB,
  showThumbs,
  thumbnailVersions,
  chromeMissing = false,
  snapshottingRef,
  batchSnapshotting,
  analyzingRefs,
  expandedAnalysis,
  aiHasKey,
  aiModel,
  taskSourceByBranch,
  tasksByBranch,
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
  const [trunkTimelineOpen, setTrunkTimelineOpen] = useState(false);

  const renderBranchSubtree = (branch: BranchNode) => {
    const idxRaw = indexMap.get(branch.ref) ?? 0;
    const idxNum = isGlass ? String(idxRaw) : String(idxRaw).padStart(2, '0');
    const subChildren = (childrenMap.get(branch.ref) || [])
      .filter((c) => !c.isWorkingTree)
      .sort(compareSiblingBranches);

    return (
      <div className="flex flex-col items-stretch w-full min-w-0">
        <BranchNodeCard
          active={active}
          branch={branch}
          baseBranch={baseBranch}
          isGlass={isGlass}
          idxNum={idxNum}
          instance={instances[branch.ref]}
          isA={selectedA === branch.ref}
          isB={selectedB === branch.ref}
          showThumbs={showThumbs}
          thumbnailVersion={thumbnailVersions?.[branch.ref] ?? 0}
          chromeMissing={chromeMissing}
          isSnapshotting={snapshottingRef === branch.ref}
          batchSnapshotting={batchSnapshotting}
          isAnalyzing={!!analyzingRefs[branch.ref]}
          isExpanded={!!expandedAnalysis[branch.ref]}
          aiHasKey={aiHasKey}
          aiModel={aiModel}
          codexSourceRef={taskSourceByBranch?.[branch.ref]}
          branchTasks={tasksByBranch?.[branch.ref]}
          onOpenTask={onOpenTask}
          onTogglePick={onTogglePick}
          onToggleExpandAnalysis={onToggleExpandAnalysis}
          onCollapseAnalysis={onCollapseAnalysis}
          onQuickCompareWithBase={onQuickCompareWithBase}
          onComparePair={onComparePair}
          onOpenFileDiff={onOpenFileDiff}
          onSnapshotSingle={onSnapshotSingle}
          onAnalyzeBranch={onAnalyzeBranch}
          onRequestDeleteBranch={onRequestDeleteBranch}
        />

        {/* 若该支线还有子分支，以垂直直线向下延续 */}
        {subChildren.length > 0 && (
          <div className="flex flex-col items-center w-full">
            {subChildren.map((child) => {
              const childAccent = selectedB === child.ref;
              return (
                <div key={child.ref} className="w-full flex flex-col items-center">
                  <div className="bl-child-line h-7" data-accent={childAccent ? 'true' : undefined} />
                  {renderBranchSubtree(child)}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="relative flex flex-col items-stretch">
      {/* 顶部优先展示：当前工作区，首屏无需翻页即可立即选中对比 */}
      {workingNode && workingMatches && (
        <div className="bl-stagger-item relative z-10 flex flex-col items-center">
          <div className="w-[400px] max-w-full">{renderBranchSubtree(workingNode)}</div>
          {segments.length > 0 && (
            <div className="relative h-8 flex justify-center pointer-events-none">
              <div className="bl-spine-line h-full" />
            </div>
          )}
        </div>
      )}

      {segments.map((seg, segIdx) => {
        const segRef = seg.isHead && baseNode ? baseNode.ref : seg.commitSha;
        const isSegA = !!segRef && selectedA === segRef;
        const isSegB = !!segRef && selectedB === segRef;
        const segPick = isSegB ? 'b' : isSegA ? 'a' : undefined;
        const hasNextSeg = segIdx < segments.length - 1;
        const hasAnythingAfterSeg = hasNextSeg;
        const hasBelowTrunk = seg.pairs.length > 0 || hasAnythingAfterSeg;

        return (
          <div
            key={seg.id}
            className="bl-stagger-item relative flex flex-col items-stretch"
            style={{ animationDelay: isGlass ? `${segIdx * 70}ms` : undefined }}
          >
            {/* 居中主干节点（主干竖线在卡片外起止，绝不穿透毛玻璃卡片内部） */}
            <div className="relative z-10 flex justify-center">
              <TiltGlass
                enabled={isGlass}
                maxTilt={3.2}
                className="bl-trunk-node text-center min-w-[270px] max-w-[390px] group"
                data-head={seg.isHead ? 'true' : undefined}
                data-pick={segPick}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (segRef) onTogglePick(segRef);
                  }}
                  className="w-full relative z-10 text-center"
                >
                  <div className="flex items-center justify-center gap-2 min-w-0">
                    <span
                      className="inline-block w-2.5 h-2.5 shrink-0"
                      style={{
                        borderRadius: '999px',
                        background: seg.isHead ? 'var(--accent)' : 'var(--bg)',
                        border: `1.5px solid ${seg.isHead ? 'var(--accent)' : 'var(--ink)'}`,
                        boxShadow: seg.isHead && isGlass ? '0 0 8px rgba(0, 113, 227, 0.45)' : undefined,
                      }}
                    />
                    <span
                      className="mono text-[15px] font-semibold truncate max-w-[190px]"
                      title={baseBranch}
                    >
                      {baseBranch}
                    </span>
                    <span className="mono text-[12px] shrink-0" style={{ color: 'var(--faint)' }}>
                      {seg.shortSha}
                    </span>
                    {isSegA && <span className="mono bl-badge-a whitespace-nowrap shrink-0">A 原版</span>}
                    {isSegB && <span className="mono bl-badge-b whitespace-nowrap shrink-0">B 对比</span>}
                    {seg.isHead && !isSegA && !isSegB && (
                      <span
                        className="mono text-[11.5px] font-medium whitespace-nowrap shrink-0"
                        style={{ color: 'var(--accent)' }}
                      >
                        主线最新
                      </span>
                    )}
                  </div>
                  <div
                    className="text-[13.5px] font-normal truncate mt-1 group-hover:underline underline-offset-4"
                    style={{ color: 'var(--muted)' }}
                  >
                    {seg.subject}
                  </div>
                </button>
                {seg.isHead && tasksByBranch?.[baseBranch] && tasksByBranch[baseBranch].length > 0 && (
                  <div
                    className="mt-2 pt-2 flex flex-col items-center relative z-10"
                    style={{ borderTop: '1px solid var(--hair)' }}
                  >
                    <button
                      type="button"
                      data-branch-tasks-toggle={baseBranch}
                      aria-expanded={trunkTimelineOpen}
                      onClick={(e) => {
                        e.stopPropagation();
                        setTrunkTimelineOpen((v) => !v);
                      }}
                      className="bl-card-action inline-flex items-center gap-1 font-medium text-[11.5px]"
                      style={{ color: trunkTimelineOpen ? 'var(--accent)' : 'var(--muted)' }}
                    >
                      <Clock size={11} />
                      <span>任务 {tasksByBranch[baseBranch].length}</span>
                    </button>
                    {trunkTimelineOpen && (
                      <div className="w-full">
                        <BranchTaskTimeline
                          tasks={tasksByBranch[baseBranch]}
                          onOpenTask={onOpenTask}
                        />
                      </div>
                    )}
                  </div>
                )}
              </TiltGlass>
            </div>

            {/* 从主干卡片下沿向下引出的主线分段 */}
            {hasBelowTrunk && (
              <div className="relative h-8 flex justify-center pointer-events-none">
                <div className="bl-spine-line h-full" />
              </div>
            )}

            {/* 左右对称直线分叉行 */}
            {seg.pairs.map((pair, pairIdx) => {
              const leftPicked =
                !!pair.left && (selectedA === pair.left.ref || selectedB === pair.left.ref);
              const rightPicked =
                !!pair.right && (selectedA === pair.right.ref || selectedB === pair.right.ref);
              const leftIsB = !!pair.left && selectedB === pair.left.ref;
              const rightIsB = !!pair.right && selectedB === pair.right.ref;
              const isLastPairInSeg = pairIdx === seg.pairs.length - 1;
              const hasBelowPair = !isLastPairInSeg || hasAnythingAfterSeg;

              return (
                <div key={`${seg.id}-${pairIdx}`} className="bl-spine-row relative grid items-stretch">
                  <div
                    className={`bl-spine-cell min-w-0 ${hasBelowPair ? 'pb-8' : ''} ${
                      !pair.left ? 'bl-spine-cell-empty' : ''
                    }`}
                  >
                    {pair.left ? renderBranchSubtree(pair.left) : <div />}
                  </div>

                  {/* 中央主线分段 + 交点珠 + 向左/向右水平直线 */}
                  <div className="bl-spine-center-arm relative">
                    <div
                      className="bl-spine-line pointer-events-none absolute left-1/2 -translate-x-1/2 top-0"
                      style={hasBelowPair ? { bottom: 0 } : { height: '32px' }}
                    />
                    {pair.left && (
                      <div
                        className="bl-arm-line absolute left-0 right-1/2 top-[31px]"
                        data-picked={leftPicked ? 'true' : undefined}
                        data-accent={leftIsB ? 'true' : undefined}
                      />
                    )}
                    {pair.right && (
                      <div
                        className="bl-arm-line absolute left-1/2 right-0 top-[31px]"
                        data-picked={rightPicked ? 'true' : undefined}
                        data-accent={rightIsB ? 'true' : undefined}
                      />
                    )}
                    <div
                      className="bl-junction absolute top-[25px] left-1/2 -translate-x-1/2 z-10"
                      data-accent={leftIsB || rightIsB ? 'true' : undefined}
                    />
                  </div>

                  <div
                    className={`bl-spine-cell min-w-0 ${hasBelowPair ? 'pb-8' : ''} ${
                      !pair.right ? 'bl-spine-cell-empty' : ''
                    }`}
                  >
                    {pair.right ? renderBranchSubtree(pair.right) : <div />}
                  </div>
                </div>
              );
            })}

            {/* 段间留白主线，连接到下一主干卡片顶沿 */}
            {hasNextSeg && seg.pairs.length > 0 && (
              <div className="relative h-4 flex justify-center pointer-events-none">
                <div className="bl-spine-line h-full" />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
