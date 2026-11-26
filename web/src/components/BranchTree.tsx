import React, { useMemo, useState } from 'react';
import type { BranchNode, CommitBrief, PreviewInstance } from '../types';

interface BranchTreeProps {
  repoName: string;
  branches: BranchNode[];
  trunkCommits?: CommitBrief[];
  baseBranch: string;
  instances: Record<string, PreviewInstance>;
  selectedA: string | null;
  selectedB: string | null;
  onTogglePick: (ref: string) => void;
  onClearSelection: () => void;
  onSwapSelection: () => void;
  onEnterCompare: () => void;
  onEnterAnnotate: () => void;
  onQuickCompareWithBase: (branch: BranchNode, openAnnotate?: boolean) => void;
  onOpenFileDiff: (baseRef: string, targetRef: string, filePath?: string) => void;
  onBatchSnapshot: () => void;
  batchSnapshotting: boolean;
  snapshotProgress: string;
  onCleanWorktrees: () => void;
  cleaning: boolean;
}

interface TrunkSegment {
  id: string;
  commitSha: string | null;
  shortSha: string;
  subject: string;
  isHead: boolean;
  pairs: Array<{ left: BranchNode | null; right: BranchNode | null }>;
}

export const BranchTree: React.FC<BranchTreeProps> = ({
  repoName,
  branches,
  trunkCommits,
  baseBranch,
  instances,
  selectedA,
  selectedB,
  onTogglePick,
  onClearSelection,
  onSwapSelection,
  onEnterCompare,
  onEnterAnnotate,
  onQuickCompareWithBase,
  onOpenFileDiff,
  onBatchSnapshot,
  batchSnapshotting,
  snapshotProgress,
  onCleanWorktrees,
  cleaning,
}) => {
  const [keyword, setKeyword] = useState('');
  const [showThumbs, setShowThumbs] = useState(false);

  const kw = keyword.trim().toLowerCase();

  const indexMap = useMemo(() => {
    const map = new Map<string, number>();
    branches.forEach((b, i) => map.set(b.ref, i + 1));
    return map;
  }, [branches]);

  const branchByRef = useMemo(() => {
    const map = new Map<string, BranchNode>();
    branches.forEach((b) => map.set(b.ref, b));
    return map;
  }, [branches]);

  const workingNode = useMemo(() => branches.find((b) => b.isWorkingTree) ?? null, [branches]);
  const baseNode = useMemo(() => branches.find((b) => b.isBase) ?? null, [branches]);

  const childrenMap = useMemo(() => {
    const map = new Map<string, BranchNode[]>();
    for (const b of branches) {
      if (b.isWorkingTree || b.isBase) continue;
      const parent = b.parentBranch || baseBranch;
      const list = map.get(parent) || [];
      list.push(b);
      map.set(parent, list);
    }
    return map;
  }, [branches, baseBranch]);

  const segments = useMemo<TrunkSegment[]>(() => {
    const directChildren = (childrenMap.get(baseBranch) || []).filter((b) => {
      if (!kw) return true;
      const matchSelf =
        b.label.toLowerCase().includes(kw) ||
        b.subject.toLowerCase().includes(kw) ||
        b.ref.toLowerCase().includes(kw);
      const matchDescendant = (childrenMap.get(b.ref) || []).some(
        (c) => c.label.toLowerCase().includes(kw) || c.subject.toLowerCase().includes(kw),
      );
      return matchSelf || matchDescendant;
    });

    const orderedTrunk =
      trunkCommits && trunkCommits.length > 0
        ? [...trunkCommits].reverse()
        : baseNode
          ? [
              {
                sha: baseNode.sha,
                shortSha: baseNode.shortSha,
                subject: baseNode.subject,
                author: baseNode.author,
                date: baseNode.date,
                relativeDate: baseNode.relativeDate,
              },
            ]
          : [];

    const trunkOrderMap = new Map<string, number>();
    const trunkInfoMap = new Map<string, CommitBrief>();
    orderedTrunk.forEach((c, idx) => {
      trunkOrderMap.set(c.sha, idx);
      trunkInfoMap.set(c.sha, c);
    });

    const groups = new Map<string, BranchNode[]>();
    for (const child of directChildren) {
      const key = child.mergeBaseSha || baseNode?.sha || 'root';
      const arr = groups.get(key) || [];
      arr.push(child);
      groups.set(key, arr);
    }

    const headSha = baseNode?.sha || orderedTrunk[orderedTrunk.length - 1]?.sha || null;
    if (headSha && !groups.has(headSha)) {
      groups.set(headSha, []);
    }

    const sortedKeys = [...groups.keys()].sort((a, b) => {
      const ia = trunkOrderMap.get(a);
      const ib = trunkOrderMap.get(b);
      if (ia !== undefined && ib !== undefined) return ia - ib;
      if (ia !== undefined) return 1;
      if (ib !== undefined) return -1;
      const da = groups.get(a)?.[0]?.date || '';
      const db = groups.get(b)?.[0]?.date || '';
      return da.localeCompare(db);
    });

    const out: TrunkSegment[] = [];
    let singleToggleSide: 'left' | 'right' = 'left';

    for (const sha of sortedKeys) {
      const list = (groups.get(sha) || []).sort(
        (a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref),
      );
      const info = trunkInfoMap.get(sha);
      const isHead = !!headSha && sha === headSha;
      const pairs: Array<{ left: BranchNode | null; right: BranchNode | null }> = [];

      for (let i = 0; i < list.length; i += 2) {
        const first = list[i] ?? null;
        const second = list[i + 1] ?? null;
        if (first && second) {
          pairs.push({ left: first, right: second });
        } else if (first) {
          if (singleToggleSide === 'left') {
            pairs.push({ left: first, right: null });
            singleToggleSide = 'right';
          } else {
            pairs.push({ left: null, right: first });
            singleToggleSide = 'left';
          }
        }
      }

      out.push({
        id: sha,
        commitSha: sha === 'root' ? null : sha,
        shortSha: info?.shortSha || (sha === 'root' ? baseBranch : sha.slice(0, 7)),
        subject: info?.subject || (isHead ? baseNode?.subject || '主干最新' : '主干分叉点'),
        isHead,
        pairs,
      });
    }

    return out;
  }, [childrenMap, baseBranch, trunkCommits, baseNode, kw]);

  const labelOf = (ref: string | null) => {
    if (!ref) return null;
    const node = branchByRef.get(ref);
    if (node) return node.label;
    return `${baseBranch}@${ref.slice(0, 7)}`;
  };

  const canCompare = !!selectedA && !!selectedB && selectedA !== selectedB;

  const renderBranchNode = (branch: BranchNode, align: 'left' | 'right' | 'center') => {
    const inst = instances[branch.ref];
    const isA = selectedA === branch.ref;
    const isB = selectedB === branch.ref;
    const isPicked = isA || isB;
    const isRunning = inst?.status === 'ready';
    const idxNum = String(indexMap.get(branch.ref) ?? 0).padStart(2, '0');
    const subChildren = (childrenMap.get(branch.ref) || []).filter((c) => !c.isWorkingTree);

    return (
      <div className="flex flex-col items-stretch w-full min-w-0">
        <div
          className="w-full min-w-0 px-4 py-3 transition-colors group"
          style={{
            background: isB
              ? 'var(--accent-soft)'
              : isA
                ? 'var(--surface)'
                : 'var(--bg)',
            border: isB
              ? '1.5px solid var(--accent)'
              : isA
                ? '1.5px solid var(--rule)'
                : '1px solid var(--hair-strong)',
          }}
        >
          {/* 主点击区：选中 / 取消选中此分支用于对比 */}
          <button
            type="button"
            onClick={() => onTogglePick(branch.ref)}
            className="w-full text-left block min-w-0"
          >
            <div className="flex items-baseline justify-between gap-2 min-w-0">
              <div className="flex items-baseline gap-2 min-w-0">
                <span
                  className="mono text-[11px] shrink-0"
                  style={{ color: isB ? 'var(--accent)' : isA ? 'var(--ink)' : 'var(--faint)' }}
                >
                  {idxNum}
                </span>
                <span
                  className="text-[14px] truncate group-hover:underline underline-offset-4"
                  style={{ fontWeight: isPicked || branch.isBase ? 600 : 500 }}
                >
                  {branch.label}
                </span>
              </div>

              <div className="flex items-baseline gap-2 shrink-0">
                {isRunning && (
                  <span className="mono text-[10px]" style={{ color: 'var(--faint)' }}>
                    :{inst.proxyPort}
                  </span>
                )}
                {isA && (
                  <span
                    className="mono text-[10.5px] font-semibold px-1.5 py-0.2"
                    style={{ background: 'var(--ink)', color: 'var(--bg)' }}
                  >
                    A 原版
                  </span>
                )}
                {isB && (
                  <span
                    className="mono text-[10.5px] font-semibold px-1.5 py-0.2 text-white"
                    style={{ background: 'var(--accent)' }}
                  >
                    B 对比
                  </span>
                )}
              </div>
            </div>

            <p className="text-[12.5px] mt-1.5 truncate" style={{ color: 'var(--muted)' }}>
              {branch.aiSummary || branch.subject || '无提交说明'}
            </p>

            {/* 可选缩略图预览（开启缩略图模式时展现） */}
            {showThumbs && branch.thumbnailUrl && (
              <div
                className="mt-2.5 aspect-[16/10] overflow-hidden"
                style={{ border: '1px solid var(--hair-strong)', background: 'var(--surface)' }}
              >
                <img
                  src={branch.thumbnailUrl}
                  alt={branch.label}
                  className="w-full h-full object-cover object-top block"
                />
              </div>
            )}
          </button>

          {/* 极简底部元信息与悬停快捷操作 */}
          <div
            className="mt-2.5 pt-2 flex items-center justify-between gap-2 text-[11px]"
            style={{ borderTop: '1px solid var(--hair)' }}
          >
            <span className="mono truncate" style={{ color: 'var(--faint)' }}>
              {branch.shortSha} · {branch.relativeDate}
              {branch.changedFrontendFilesCount > 0 ? ` · ${branch.changedFrontendFilesCount} 文件` : ''}
            </span>

            <div className="flex items-center gap-3 shrink-0 opacity-75 group-hover:opacity-100 transition-opacity">
              {!branch.isBase && (
                <button
                  type="button"
                  onClick={() => onQuickCompareWithBase(branch, false)}
                  className="hover:underline underline-offset-4"
                  style={{ color: 'var(--ink)' }}
                  title={`直接对比 ${baseBranch} 与 ${branch.label}`}
                >
                  对比原版 →
                </button>
              )}
              {!branch.isBase && (
                <button
                  type="button"
                  onClick={() => onQuickCompareWithBase(branch, true)}
                  className="hover:underline underline-offset-4"
                  style={{ color: 'var(--accent)' }}
                >
                  批注
                </button>
              )}
              {branch.changedFilesCount > 0 && (
                <button
                  type="button"
                  onClick={() => onOpenFileDiff(baseBranch, branch.ref)}
                  className="hover:underline underline-offset-4"
                  style={{ color: 'var(--muted)' }}
                >
                  Diff
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 若该支线还有子分支，以垂直直线向下延续 */}
        {subChildren.length > 0 && (
          <div className="flex flex-col items-center w-full">
            {subChildren.map((child) => {
              const childActive = selectedB === child.ref || selectedA === child.ref;
              return (
                <div key={child.ref} className="w-full flex flex-col items-center">
                  <div
                    className="h-6 w-[1.5px]"
                    style={{
                      background: childActive ? 'var(--accent)' : 'var(--ink)',
                      opacity: childActive ? 0.9 : 0.35,
                    }}
                  />
                  {renderBranchNode(child, align)}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
      {/* 居中滚动主画布 */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-[960px] mx-auto px-6 sm:px-10 pt-8 pb-12">
          {/* 顶部图纸标题区（2px 墨黑底线） */}
          <div
            className="pb-4 mb-10 flex items-end justify-between gap-6 flex-wrap"
            style={{ borderBottom: '2px solid var(--rule)' }}
          >
            <div>
              <div className="caps mb-1.5">
                {repoName} · BRANCH TREE · {String(branches.length).padStart(2, '0')}
              </div>
              <h1 className="text-[24px] font-semibold tracking-tight leading-tight">
                分支树
              </h1>
              <p className="text-xs mt-1.5" style={{ color: 'var(--muted)' }}>
                在树上点选任意两个分支开启全屏对比，或直接点击节点右侧「对比原版」。
              </p>
            </div>

            <div className="flex items-baseline gap-4 flex-wrap text-xs">
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="筛选分支或提交…"
                className="sheet-input w-40 h-7 text-xs"
              />
              <button
                type="button"
                onClick={() => setShowThumbs((v) => !v)}
                className="hover:underline underline-offset-4"
                style={{ color: showThumbs ? 'var(--ink)' : 'var(--muted)', fontWeight: showThumbs ? 600 : 400 }}
              >
                缩略图：{showThumbs ? '开' : '关'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowThumbs(true);
                  onBatchSnapshot();
                }}
                disabled={batchSnapshotting}
                className="hover:underline underline-offset-4 disabled:opacity-40"
                style={{ color: 'var(--muted)' }}
              >
                {batchSnapshotting ? '抓图中…' : '刷新快照'}
              </button>
              <button
                type="button"
                onClick={onCleanWorktrees}
                disabled={cleaning}
                className="hover:underline underline-offset-4 disabled:opacity-40"
                style={{ color: 'var(--muted)' }}
              >
                {cleaning ? '清理中…' : '清理缓存'}
              </button>
            </div>
          </div>

          {snapshotProgress && (
            <div className="mb-6 text-center mono text-xs" style={{ color: 'var(--accent)' }}>
              {snapshotProgress}
            </div>
          )}

          {/* 正中央竖直主线 + 左右对称直线分叉 */}
          <div className="relative flex flex-col items-stretch">
            {/* 贯穿中央的主干竖线 */}
            <div
              className="pointer-events-none absolute top-4 bottom-4 left-1/2 -translate-x-1/2 w-[1.5px]"
              style={{ background: 'var(--ink)', opacity: 0.3 }}
            />

            {segments.map((seg, segIdx) => {
              const segRef = seg.isHead && baseNode ? baseNode.ref : seg.commitSha;
              const isSegA = !!segRef && selectedA === segRef;
              const isSegB = !!segRef && selectedB === segRef;

              return (
                <div key={seg.id} className="relative flex flex-col items-stretch">
                  {/* 居中主干节点 */}
                  <div className="relative z-10 flex justify-center mb-7">
                    <button
                      type="button"
                      onClick={() => {
                        if (segRef) onTogglePick(segRef);
                      }}
                      className="px-5 py-2.5 text-center min-w-[240px] max-w-[340px] transition-colors group"
                      style={{
                        background: isSegB
                          ? 'var(--accent-soft)'
                          : isSegA
                            ? 'var(--surface)'
                            : 'var(--bg)',
                        border: isSegB
                          ? '1.5px solid var(--accent)'
                          : seg.isHead || isSegA
                            ? '1.5px solid var(--rule)'
                            : '1px solid var(--hair-strong)',
                      }}
                    >
                      <div className="flex items-center justify-center gap-2">
                        <span
                          className="inline-block w-2.5 h-2.5 shrink-0"
                          style={{
                            background: seg.isHead ? 'var(--ink)' : 'var(--bg)',
                            border: '1.5px solid var(--ink)',
                          }}
                        />
                        <span className="mono text-[13px] font-semibold">{baseBranch}</span>
                        <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>
                          {seg.shortSha}
                        </span>
                        {isSegA && (
                          <span
                            className="mono text-[10px] px-1.5 py-0.2"
                            style={{ background: 'var(--ink)', color: 'var(--bg)' }}
                          >
                            A 原版
                          </span>
                        )}
                        {isSegB && (
                          <span
                            className="mono text-[10px] px-1.5 py-0.2 text-white"
                            style={{ background: 'var(--accent)' }}
                          >
                            B 对比
                          </span>
                        )}
                        {seg.isHead && !isSegA && !isSegB && (
                          <span className="mono text-[10px]" style={{ color: 'var(--accent)' }}>
                            主线最新
                          </span>
                        )}
                      </div>
                      <div
                        className="text-xs truncate mt-1 group-hover:underline underline-offset-4"
                        style={{ color: 'var(--muted)' }}
                      >
                        {seg.subject}
                      </div>
                    </button>
                  </div>

                  {/* 左右对称直线分叉行 */}
                  {seg.pairs.map((pair, pairIdx) => {
                    const leftPicked = !!pair.left && (selectedA === pair.left.ref || selectedB === pair.left.ref);
                    const rightPicked = !!pair.right && (selectedA === pair.right.ref || selectedB === pair.right.ref);
                    const leftIsB = !!pair.left && selectedB === pair.left.ref;
                    const rightIsB = !!pair.right && selectedB === pair.right.ref;

                    return (
                      <div
                        key={`${seg.id}-${pairIdx}`}
                        className="relative grid items-start mb-7"
                        style={{ gridTemplateColumns: 'minmax(0, 1fr) 88px minmax(0, 1fr)' }}
                      >
                        {/* 左侧分支 */}
                        <div className="min-w-0">
                          {pair.left ? renderBranchNode(pair.left, 'left') : <div />}
                        </div>

                        {/* 中央主线交点 + 向左/向右水平直线 */}
                        <div className="relative h-[52px]">
                          {pair.left && (
                            <div
                              className="absolute left-0 right-1/2 top-[26px] h-[1.5px]"
                              style={{
                                background: leftIsB ? 'var(--accent)' : 'var(--ink)',
                                opacity: leftPicked ? 0.95 : 0.42,
                              }}
                            />
                          )}
                          {pair.right && (
                            <div
                              className="absolute left-1/2 right-0 top-[26px] h-[1.5px]"
                              style={{
                                background: rightIsB ? 'var(--accent)' : 'var(--ink)',
                                opacity: rightPicked ? 0.95 : 0.42,
                              }}
                            />
                          )}
                          <div
                            className="absolute top-[21.5px] left-1/2 -translate-x-1/2 w-[10px] h-[10px] z-10"
                            style={{
                              background: leftIsB || rightIsB ? 'var(--accent)' : 'var(--bg)',
                              border: `1.5px solid ${leftIsB || rightIsB ? 'var(--accent)' : 'var(--ink)'}`,
                            }}
                          />
                        </div>

                        {/* 右侧分支 */}
                        <div className="min-w-0">
                          {pair.right ? renderBranchNode(pair.right, 'right') : <div />}
                        </div>
                      </div>
                    );
                  })}

                  {segIdx < segments.length - 1 && <div className="h-5" />}
                </div>
              );
            })}

            {/* 末端居中：当前工作区 */}
            {workingNode && (!kw || workingNode.label.toLowerCase().includes(kw)) && (
              <div className="relative z-10 flex justify-center mt-4">
                <div className="w-[340px] max-w-full">
                  {renderBranchNode(workingNode, 'center')}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 底部固定对比启动栏（选好 A & B 一键开启全屏对比 / 红框批注） */}
      <div
        className="shrink-0 px-6 py-3 flex items-center justify-between gap-4 flex-wrap select-none"
        style={{ borderTop: '2px solid var(--rule)', background: 'var(--bg)' }}
      >
        <div className="flex items-baseline gap-3 text-xs flex-wrap">
          <span className="caps">已选对比</span>

          <span
            className="px-2 py-0.5 mono text-xs"
            style={{
              border: `1px solid ${selectedA ? 'var(--rule)' : 'var(--hair-strong)'}`,
              color: selectedA ? 'var(--ink)' : 'var(--faint)',
            }}
          >
            A · {labelOf(selectedA) || '请在树上点选第 1 个分支'}
          </span>

          <button
            type="button"
            onClick={onSwapSelection}
            disabled={!selectedA && !selectedB}
            title="互换 A 与 B"
            className="mono px-1 opacity-60 hover:opacity-100 disabled:opacity-25"
          >
            ⇄
          </button>

          <span
            className="px-2 py-0.5 mono text-xs"
            style={{
              border: `1px solid ${selectedB ? 'var(--accent)' : 'var(--hair-strong)'}`,
              color: selectedB ? 'var(--accent)' : 'var(--faint)',
            }}
          >
            B · {labelOf(selectedB) || '请在树上点选第 2 个分支'}
          </span>

          {(selectedA || selectedB) && (
            <button
              type="button"
              onClick={onClearSelection}
              className="text-[11.5px] hover:underline underline-offset-4 ml-1"
              style={{ color: 'var(--muted)' }}
            >
              清空
            </button>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onEnterCompare}
            disabled={!canCompare}
            className="sheet-btn sheet-btn-primary"
          >
            开启实时对比 →
          </button>
          <button
            type="button"
            onClick={onEnterAnnotate}
            disabled={!canCompare}
            className="sheet-btn sheet-btn-accent"
          >
            开启红框批注 →
          </button>
        </div>
      </div>
    </main>
  );
};
