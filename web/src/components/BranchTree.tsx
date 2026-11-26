import React, { useMemo, useState } from 'react';
import type { BranchNode, CommitBrief, PreviewInstance } from '../types';

interface BranchTreeProps {
  branches: BranchNode[];
  trunkCommits?: CommitBrief[];
  baseBranch: string;
  instances: Record<string, PreviewInstance>;
  compareBaseRef: string | null;
  compareTargetRef: string | null;
  useMergeBaseDefault: boolean;
  onToggleMergeBaseDefault: (v: boolean) => void;
  onQuickCompareOriginal: (branch: BranchNode, openAnnotate?: boolean) => void;
  onSelectAsBase: (ref: string) => void;
  onStopBranch: (ref: string) => void;
  onOpenFileDiff: (baseRef: string, targetRef: string, filePath?: string) => void;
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
  branches,
  trunkCommits,
  baseBranch,
  instances,
  compareBaseRef,
  compareTargetRef,
  useMergeBaseDefault,
  onToggleMergeBaseDefault,
  onQuickCompareOriginal,
  onSelectAsBase,
  onStopBranch,
  onOpenFileDiff,
  onCleanWorktrees,
  cleaning,
}) => {
  const [keyword, setKeyword] = useState('');
  const [wide, setWide] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  const kw = keyword.trim().toLowerCase();

  // 建立序号映射（固定等宽编号 01, 02...）
  const indexMap = useMemo(() => {
    const map = new Map<string, number>();
    branches.forEach((b, i) => map.set(b.ref, i + 1));
    return map;
  }, [branches]);

  const workingNode = useMemo(() => branches.find((b) => b.isWorkingTree) ?? null, [branches]);
  const baseNode = useMemo(() => branches.find((b) => b.isBase) ?? null, [branches]);

  // 子分支映射：parentRef -> child branches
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

  // 按主线提交（由旧到新，主线向下延伸）构建对称左右分叉段
  const segments = useMemo<TrunkSegment[]>(() => {
    const directChildren = (childrenMap.get(baseBranch) || []).filter((b) => {
      if (!kw) return true;
      const matchSelf =
        b.label.toLowerCase().includes(kw) ||
        b.subject.toLowerCase().includes(kw) ||
        b.ref.toLowerCase().includes(kw);
      const matchDescendant = (childrenMap.get(b.ref) || []).some(
        (c) =>
          c.label.toLowerCase().includes(kw) ||
          c.subject.toLowerCase().includes(kw),
      );
      return matchSelf || matchDescendant;
    });

    // 主干提交时间顺序：由旧到新（trunkCommits 默认由新到旧）
    const orderedTrunk = (trunkCommits && trunkCommits.length > 0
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
        : []);

    const trunkOrderMap = new Map<string, number>();
    const trunkInfoMap = new Map<string, CommitBrief>();
    orderedTrunk.forEach((c, idx) => {
      trunkOrderMap.set(c.sha, idx);
      trunkInfoMap.set(c.sha, c);
    });

    // 按 mergeBaseSha 分组
    const groups = new Map<string, BranchNode[]>();
    for (const child of directChildren) {
      const key = child.mergeBaseSha || baseNode?.sha || 'root';
      const arr = groups.get(key) || [];
      arr.push(child);
      groups.set(key, arr);
    }

    // 确保主干最新提交总有落点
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
          // 单个分支交替左右分布，不堆在同一边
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

  const runningCount = Object.values(instances).filter((i) => i.status === 'ready').length;

  const renderBranchCard = (branch: BranchNode, side: 'left' | 'right' | 'center') => {
    const inst = instances[branch.ref];
    const isTarget = compareTargetRef === branch.ref;
    const isBase = compareBaseRef === branch.ref;
    const isActive = isTarget || (branch.isBase && isBase && !compareTargetRef);
    const isRunning = inst?.status === 'ready';
    const isBusy =
      inst?.status === 'preparing' ||
      inst?.status === 'installing' ||
      inst?.status === 'starting';
    const isErr = inst?.status === 'error';
    const idxNum = String(indexMap.get(branch.ref) ?? 0).padStart(2, '0');
    const subChildren = (childrenMap.get(branch.ref) || []).filter((c) => !c.isWorkingTree);

    return (
      <div className="flex flex-col items-stretch w-full min-w-0">
        <div
          className="w-full min-w-0 px-2.5 py-2 transition-colors relative"
          style={{
            background: isActive ? 'var(--accent-soft)' : 'var(--bg)',
            border: isActive
              ? '1.5px solid var(--accent)'
              : isBase
                ? '1.5px solid var(--rule)'
                : '1px solid var(--hair-strong)',
          }}
        >
          <button
            type="button"
            onClick={() => onQuickCompareOriginal(branch, false)}
            className="w-full text-left block min-w-0 group"
            title={`${branch.label}\n${branch.subject}`}
          >
            <div className="flex items-baseline justify-between gap-1.5 min-w-0">
              <div className="flex items-baseline gap-1.5 min-w-0">
                <span
                  className="mono text-[10px] shrink-0"
                  style={{ color: isActive ? 'var(--accent)' : 'var(--faint)' }}
                >
                  {idxNum}
                </span>
                <span
                  className="text-[12px] truncate group-hover:underline underline-offset-4"
                  style={{
                    fontWeight: isActive || branch.isBase ? 600 : 500,
                    color: 'var(--ink)',
                  }}
                >
                  {branch.label}
                </span>
              </div>

              {(isRunning || isBusy || isErr || (isBase && !isTarget)) && (
                <span
                  className="mono text-[9.5px] shrink-0"
                  style={{
                    color: isErr || isActive ? 'var(--accent)' : 'var(--faint)',
                  }}
                >
                  {isErr ? '错' : isBusy ? '启' : isRunning ? '●' : '原版'}
                </span>
              )}
            </div>

            <div className="flex items-baseline justify-between gap-1.5 mt-0.5">
              <span className="text-[11px] truncate" style={{ color: 'var(--muted)' }}>
                {branch.subject || '无提交说明'}
              </span>
              {branch.changedFrontendFilesCount > 0 && (
                <span className="mono text-[10px] shrink-0" style={{ color: 'var(--faint)' }}>
                  {branch.changedFrontendFilesCount}f
                </span>
              )}
            </div>
          </button>

          {/* 选中时展开紧凑单行操作 */}
          {isActive && (
            <div
              className="mt-2 pt-1.5 flex items-center flex-wrap gap-x-2.5 gap-y-1 text-[11px]"
              style={{ borderTop: '1px dashed var(--hair)' }}
            >
              {!branch.isBase && (
                <button
                  type="button"
                  onClick={() => onQuickCompareOriginal(branch, true)}
                  className="sheet-link"
                  style={{ color: 'var(--accent)', borderColor: 'var(--accent)' }}
                >
                  批注 →
                </button>
              )}
              {!branch.isBase && (
                <button
                  type="button"
                  onClick={() => onSelectAsBase(branch.ref)}
                  className="hover:underline underline-offset-4"
                  style={{ color: 'var(--muted)' }}
                >
                  设原版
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
              {(isRunning || isBusy) && (
                <button
                  type="button"
                  onClick={() => onStopBranch(branch.ref)}
                  className="hover:underline underline-offset-4"
                  style={{ color: 'var(--muted)' }}
                >
                  停
                </button>
              )}
            </div>
          )}
        </div>

        {/* 若该侧支线还有子分支，以直线垂直向下延续 */}
        {subChildren.length > 0 && (
          <div className="flex flex-col items-center w-full">
            {subChildren.map((child) => {
              const childActive = compareTargetRef === child.ref;
              return (
                <div key={child.ref} className="w-full flex flex-col items-center">
                  <div
                    className="h-4 w-[1.5px]"
                    style={{
                      background: childActive ? 'var(--accent)' : 'var(--ink)',
                      opacity: childActive ? 0.9 : 0.35,
                    }}
                  />
                  {renderBranchCard(child, side)}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  if (collapsed) {
    return (
      <aside
        className="w-10 shrink-0 flex flex-col items-center py-3 select-none"
        style={{ borderRight: '1px solid var(--hair)', background: 'var(--bg)' }}
      >
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          title="展开竖向分支树"
          className="mono text-xs px-1 py-2 hover:opacity-100 opacity-70"
          style={{ writingMode: 'vertical-rl' }}
        >
          展开分支树 →
        </button>
      </aside>
    );
  }

  return (
    <aside
      className={`${wide ? 'w-[540px]' : 'w-[368px] xl:w-[408px]'} shrink-0 flex flex-col h-full select-none transition-[width] duration-150`}
      style={{ borderRight: '1px solid var(--hair)', background: 'var(--bg)' }}
    >
      {/* 顶栏 */}
      <div className="px-4 pt-3.5 pb-3 space-y-2.5" style={{ borderBottom: '1px solid var(--hair)' }}>
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <span className="caps">分支树 · SPINE</span>
            <span className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
              {String(branches.length).padStart(2, '0')}
            </span>
          </div>
          <div className="flex items-center gap-3 text-[11px]" style={{ color: 'var(--muted)' }}>
            <button
              type="button"
              onClick={() => setWide((w) => !w)}
              className="hover:underline underline-offset-4"
            >
              {wide ? '还原宽度' : '加宽'}
            </button>
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              className="hover:underline underline-offset-4"
            >
              收起
            </button>
          </div>
        </div>

        <div className="flex items-baseline gap-3">
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="筛选分支…"
            className="sheet-input flex-1 h-7 text-xs"
          />
          <button
            type="button"
            onClick={() => onToggleMergeBaseDefault(!useMergeBaseDefault)}
            className="text-[11px] shrink-0 hover:underline underline-offset-4"
            style={{ color: 'var(--muted)' }}
            title="切换点击分支时默认对比的“原版”基准"
          >
            原版：{useMergeBaseDefault ? '分叉点' : baseBranch} ↻
          </button>
        </div>
      </div>

      {/* 居中主干 + 左右直线分叉画布 */}
      <div className="flex-1 overflow-y-auto px-3 py-5">
        <div className="relative flex flex-col items-stretch">
          {/* 贯穿整棵树的中央主线（从首段主干一直延伸到末端） */}
          <div
            className="pointer-events-none absolute top-3 bottom-3 left-1/2 -translate-x-1/2 w-[1.5px]"
            style={{ background: 'var(--ink)', opacity: 0.28 }}
          />

          {segments.map((seg, segIdx) => {
            const isBaseActive =
              seg.isHead && baseNode && (compareBaseRef === baseNode.ref || compareTargetRef === baseNode.ref);

            return (
              <div key={seg.id} className="relative flex flex-col items-stretch">
                {/* 主干里程碑节点（居中坐落在主线上） */}
                <div className="relative z-10 flex justify-center mb-3.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (seg.isHead && baseNode) {
                        onQuickCompareOriginal(baseNode, false);
                      } else if (seg.commitSha) {
                        onSelectAsBase(seg.commitSha);
                      }
                    }}
                    title={`${baseBranch} · ${seg.shortSha}\n${seg.subject}`}
                    className="px-3 py-1.5 text-center max-w-[230px] transition-colors group"
                    style={{
                      background: 'var(--bg)',
                      border: seg.isHead
                        ? `1.5px solid ${isBaseActive ? 'var(--accent)' : 'var(--rule)'}`
                        : '1px solid var(--hair-strong)',
                    }}
                  >
                    <div className="flex items-center justify-center gap-1.5">
                      <span
                        className="inline-block w-2 h-2 shrink-0"
                        style={{
                          background: seg.isHead ? 'var(--ink)' : 'var(--bg)',
                          border: '1.5px solid var(--ink)',
                        }}
                      />
                      <span className="mono text-[11px] font-semibold">
                        {baseBranch}
                      </span>
                      <span className="mono text-[10px]" style={{ color: 'var(--faint)' }}>
                        {seg.shortSha}
                      </span>
                      {seg.isHead && (
                        <span className="mono text-[9.5px]" style={{ color: 'var(--accent)' }}>
                          主线
                        </span>
                      )}
                    </div>
                    <div
                      className="text-[10.5px] truncate mt-0.5 group-hover:underline underline-offset-4"
                      style={{ color: 'var(--muted)' }}
                    >
                      {seg.subject}
                    </div>
                  </button>
                </div>

                {/* 该段主干分出的左右对称支线行（每行左 1 条 + 右 1 条，由中央主线左右直连） */}
                {seg.pairs.map((pair, pairIdx) => {
                  const leftActive = !!pair.left && compareTargetRef === pair.left.ref;
                  const rightActive = !!pair.right && compareTargetRef === pair.right.ref;

                  return (
                    <div
                      key={`${seg.id}-${pairIdx}`}
                      className="relative grid items-start mb-4"
                      style={{ gridTemplateColumns: 'minmax(0, 1fr) 36px minmax(0, 1fr)' }}
                    >
                      {/* 左侧支线 */}
                      <div className="min-w-0">
                        {pair.left ? renderBranchCard(pair.left, 'left') : <div />}
                      </div>

                      {/* 中央主线十字交点 + 向左/向右水平直线 */}
                      <div className="relative h-[44px] flex items-center justify-center">
                        {/* 向左直线 */}
                        {pair.left && (
                          <div
                            className="absolute left-0 right-1/2 top-[22px] h-[1.5px]"
                            style={{
                              background: leftActive ? 'var(--accent)' : 'var(--ink)',
                              opacity: leftActive ? 0.95 : 0.4,
                            }}
                          />
                        )}
                        {/* 向右直线 */}
                        {pair.right && (
                          <div
                            className="absolute left-1/2 right-0 top-[22px] h-[1.5px]"
                            style={{
                              background: rightActive ? 'var(--accent)' : 'var(--ink)',
                              opacity: rightActive ? 0.95 : 0.4,
                            }}
                          />
                        )}
                        {/* 中心交点圆点 */}
                        <div
                          className="absolute top-[18.5px] left-1/2 -translate-x-1/2 w-[8px] h-[8px] z-10"
                          style={{
                            background: leftActive || rightActive ? 'var(--accent)' : 'var(--bg)',
                            border: `1.5px solid ${leftActive || rightActive ? 'var(--accent)' : 'var(--ink)'}`,
                          }}
                        />
                      </div>

                      {/* 右侧支线 */}
                      <div className="min-w-0">
                        {pair.right ? renderBranchCard(pair.right, 'right') : <div />}
                      </div>
                    </div>
                  );
                })}

                {/* 段间主线向下延伸留白 */}
                {segIdx < segments.length - 1 && <div className="h-3" />}
              </div>
            );
          })}

          {/* 末端居中：当前工作区（实时编辑态） */}
          {workingNode && (!kw || workingNode.label.toLowerCase().includes(kw)) && (
            <div className="relative z-10 flex flex-col items-center mt-2">
              <div className="w-[220px] max-w-full">
                {renderBranchCard(workingNode, 'center')}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 页脚 */}
      <div
        className="px-4 py-2.5 flex items-center justify-between text-[11px]"
        style={{ borderTop: '1px solid var(--hair)', color: 'var(--faint)' }}
      >
        <span className="mono">运行 {String(runningCount).padStart(2, '0')}</span>
        <button
          type="button"
          onClick={onCleanWorktrees}
          disabled={cleaning}
          className="hover:underline underline-offset-4"
          style={{ color: 'var(--muted)' }}
        >
          {cleaning ? '清理中…' : '清理缓存'}
        </button>
      </div>
    </aside>
  );
};
