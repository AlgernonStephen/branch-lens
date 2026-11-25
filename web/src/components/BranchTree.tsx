import React, { useMemo, useState } from 'react';
import type { BranchNode, PreviewInstance } from '../types';

interface BranchTreeProps {
  branches: BranchNode[];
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

export const BranchTree: React.FC<BranchTreeProps> = ({
  branches,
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

  const filteredBranches = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return branches;
    return branches.filter(
      (b) =>
        b.label.toLowerCase().includes(kw) ||
        b.ref.toLowerCase().includes(kw) ||
        b.subject.toLowerCase().includes(kw),
    );
  }, [branches, keyword]);

  const maxLane = useMemo(() => {
    return Math.min(4, Math.max(1, ...filteredBranches.map((b) => b.lane)));
  }, [filteredBranches]);

  const refIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    filteredBranches.forEach((b, idx) => map.set(b.ref, idx));
    return map;
  }, [filteredBranches]);

  const laneSpacing = 14;
  const railLeftPad = 10;
  const railWidth = railLeftPad + (maxLane + 1) * laneSpacing + 6;
  const getLaneX = (lane: number) => railLeftPad + Math.min(lane, 4) * laneSpacing;

  const runningCount = Object.values(instances).filter((i) => i.status === 'ready').length;

  return (
    <aside
      className="w-[280px] xl:w-[304px] shrink-0 flex flex-col h-full select-none"
      style={{ borderRight: '1px solid var(--hair)', background: 'var(--bg)' }}
    >
      {/* 顶部标题 + 搜索 + 基准切换 */}
      <div className="px-4 pt-4 pb-3 space-y-3" style={{ borderBottom: '1px solid var(--hair)' }}>
        <div className="flex items-baseline justify-between">
          <span className="caps">分支树 · BRANCH TREE</span>
          <span className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
            {String(branches.length).padStart(2, '0')}
          </span>
        </div>

        <input
          type="text"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="筛选分支或提交说明…"
          className="sheet-input w-full h-7 text-xs"
        />

        <div className="flex items-center justify-between text-[11.5px]">
          <span style={{ color: 'var(--faint)' }}>默认原版</span>
          <button
            type="button"
            onClick={() => onToggleMergeBaseDefault(!useMergeBaseDefault)}
            className="hover:underline underline-offset-4 flex items-center gap-1"
            style={{ color: 'var(--ink)' }}
            title="点击切换“一键对比原版”的基线"
          >
            <span>{useMergeBaseDefault ? '分叉原点' : `主干 ${baseBranch}`}</span>
            <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>↻</span>
          </button>
        </div>
      </div>

      {/* 极简竖向分支树列表（无卡片、无按钮海，点击分支即对比原版） */}
      <div className="flex-1 overflow-y-auto px-3">
        {filteredBranches.length === 0 ? (
          <div className="py-12 text-center text-xs" style={{ color: 'var(--faint)' }}>
            无匹配分支
          </div>
        ) : (
          filteredBranches.map((branch, idx) => {
            const inst = instances[branch.ref];
            const isTarget = compareTargetRef === branch.ref;
            const isBase = compareBaseRef === branch.ref;
            const isActive = isTarget || (branch.isBase && isBase && !compareTargetRef);
            const nodeX = getLaneX(branch.lane);

            const parentIdx = branch.parentBranch ? refIndexMap.get(branch.parentBranch) : undefined;
            const parentNode = parentIdx !== undefined ? filteredBranches[parentIdx] : undefined;
            const parentX = parentNode ? getLaneX(parentNode.lane) : getLaneX(0);

            const hasAbove = idx > 0;
            const hasMoreBelow = idx < filteredBranches.length - 1;
            const hasChildBelow = filteredBranches.some(
              (other, oIdx) => oIdx > idx && other.parentBranch === branch.ref,
            );

            const isRunning = inst?.status === 'ready';
            const isBusy =
              inst?.status === 'preparing' ||
              inst?.status === 'installing' ||
              inst?.status === 'starting';
            const isErr = inst?.status === 'error';

            const statusLabel = isErr
              ? '失败'
              : isBusy
                ? '启动中'
                : isRunning
                  ? '运行'
                  : '';

            return (
              <div
                key={branch.ref}
                className="flex items-stretch group"
                style={{ borderBottom: '1px solid var(--hair)' }}
              >
                {/* 左侧单色墨黑 SVG 竖向树线，仅选中态点亮朱红 */}
                <div className="shrink-0 relative" style={{ width: `${railWidth}px` }}>
                  <svg className="absolute inset-0 w-full h-full overflow-visible">
                    {(hasAbove || hasMoreBelow) && (
                      <line
                        x1={getLaneX(0)}
                        y1={hasAbove ? 0 : 21}
                        x2={getLaneX(0)}
                        y2={hasMoreBelow ? '100%' : 21}
                        stroke="var(--ink)"
                        strokeOpacity={0.22}
                        strokeWidth={1.25}
                      />
                    )}

                    {branch.lane > 0 && (
                      <>
                        <path
                          d={`M ${parentX} 0 C ${parentX} 12, ${nodeX} 8, ${nodeX} 21`}
                          fill="none"
                          stroke={isActive ? 'var(--accent)' : 'var(--ink)'}
                          strokeOpacity={isActive ? 0.9 : 0.32}
                          strokeWidth={1.25}
                        />
                        {hasChildBelow && (
                          <line
                            x1={nodeX}
                            y1={21}
                            x2={nodeX}
                            y2="100%"
                            stroke="var(--ink)"
                            strokeOpacity={0.22}
                            strokeWidth={1.25}
                          />
                        )}
                      </>
                    )}

                    {/* 节点圆点：选中=朱红实心，运行=墨黑实心，空闲=纸底空心 */}
                    <circle
                      cx={nodeX}
                      cy={21}
                      r={branch.isBase ? 4.5 : 3.5}
                      fill={
                        isActive
                          ? 'var(--accent)'
                          : isRunning
                            ? 'var(--ink)'
                            : 'var(--bg)'
                      }
                      stroke={isActive || isErr ? 'var(--accent)' : 'var(--ink)'}
                      strokeWidth={1.4}
                    />
                  </svg>
                </div>

                {/* 右侧极简行内容 */}
                <div className="flex-1 min-w-0 py-3 pr-1">
                  <button
                    type="button"
                    onClick={() => onQuickCompareOriginal(branch, false)}
                    className="w-full text-left block"
                    title="点击立刻对比此分支与原版"
                  >
                    {/* 第一行：序号 + 分支名 + 极简状态 */}
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="flex items-baseline gap-2 min-w-0">
                        <span
                          className="mono text-[10.5px] shrink-0"
                          style={{ color: isActive ? 'var(--accent)' : 'var(--faint)' }}
                        >
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <span
                          className="text-[13px] truncate group-hover:underline underline-offset-4"
                          style={{
                            fontWeight: isActive || branch.isBase ? 600 : 400,
                            color: 'var(--ink)',
                          }}
                        >
                          {branch.label}
                        </span>
                      </div>

                      <div className="flex items-baseline gap-1.5 shrink-0">
                        {isBase && !isTarget && (
                          <span className="mono text-[10px]" style={{ color: 'var(--faint)' }}>
                            原版
                          </span>
                        )}
                        {statusLabel && (
                          <span
                            className="mono text-[10px]"
                            style={{
                              color: isErr || isActive ? 'var(--accent)' : 'var(--muted)',
                            }}
                          >
                            {statusLabel}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* 第二行：单行提交摘要 + 改动前端文件数 */}
                    <div className="flex items-baseline justify-between gap-2 mt-1 pl-[22px]">
                      <span
                        className="text-[11.5px] truncate"
                        style={{ color: 'var(--muted)' }}
                      >
                        {branch.subject || '无提交说明'}
                      </span>
                      {branch.changedFrontendFilesCount > 0 && (
                        <span
                          className="mono text-[10.5px] shrink-0"
                          style={{ color: 'var(--faint)' }}
                          title={`修改了 ${branch.changedFrontendFilesCount} 个前端文件`}
                        >
                          {branch.changedFrontendFilesCount}f
                        </span>
                      )}
                    </div>
                  </button>

                  {/* 仅当前选中的行就地展开 1 行极简文字操作 */}
                  {isActive && (
                    <div
                      className="mt-2.5 pt-2 pl-[22px] flex items-center flex-wrap gap-x-3.5 gap-y-1 text-[11.5px]"
                      style={{ borderTop: '1px dashed var(--hair)' }}
                    >
                      {!branch.isBase && (
                        <button
                          type="button"
                          onClick={() => onQuickCompareOriginal(branch, true)}
                          className="sheet-link"
                          style={{ color: 'var(--accent)', borderColor: 'var(--accent)' }}
                        >
                          红框批注 →
                        </button>
                      )}
                      {!branch.isBase && (
                        <button
                          type="button"
                          onClick={() => onSelectAsBase(branch.ref)}
                          className="hover:underline underline-offset-4"
                          style={{ color: 'var(--muted)' }}
                        >
                          设为原版
                        </button>
                      )}
                      {branch.changedFilesCount > 0 && (
                        <button
                          type="button"
                          onClick={() => onOpenFileDiff(baseBranch, branch.ref)}
                          className="hover:underline underline-offset-4"
                          style={{ color: 'var(--muted)' }}
                        >
                          代码 Diff
                        </button>
                      )}
                      {(isRunning || isBusy) && (
                        <button
                          type="button"
                          onClick={() => onStopBranch(branch.ref)}
                          className="hover:underline underline-offset-4"
                          style={{ color: 'var(--muted)' }}
                        >
                          停止
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* 极简页脚：运行数量 + 清理 Worktree */}
      <div
        className="px-4 py-2.5 flex items-center justify-between text-[11px]"
        style={{ borderTop: '1px solid var(--hair)', color: 'var(--faint)' }}
      >
        <span className="mono">运行中 {String(runningCount).padStart(2, '0')}</span>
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
