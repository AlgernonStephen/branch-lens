import React, { useMemo, useState } from 'react';
import type { BranchNode, CommitBrief, PreviewInstance } from '../types';
import type { VisualStyle } from './TopBar';
import { TiltGlass } from './TiltGlass';

interface BranchTreeProps {
  repoName: string;
  visualStyle: VisualStyle;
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
  onComparePair: (baseRef: string, targetRef: string) => void;
  onOpenFileDiff: (baseRef: string, targetRef: string, filePath?: string) => void;
  onBatchSnapshot: () => void;
  onSnapshotSingle: (ref: string) => void;
  snapshottingRef: string | null;
  batchSnapshotting: boolean;
  snapshotProgress: string;
  aiHasKey: boolean;
  aiModel: string;
  autoAnalyze: boolean;
  onToggleAutoAnalyze: () => void;
  analyzingRefs: Record<string, boolean>;
  batchAnalyzing: boolean;
  analysisProgress: string;
  onAnalyzeBranch: (ref: string, forceRefresh?: boolean) => void;
  onAnalyzeAll: (forceRefresh?: boolean) => void;
  onOpenSettings: () => void;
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
  visualStyle,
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
  onComparePair,
  onOpenFileDiff,
  onBatchSnapshot,
  onSnapshotSingle,
  snapshottingRef,
  batchSnapshotting,
  snapshotProgress,
  aiHasKey,
  aiModel,
  autoAnalyze,
  onToggleAutoAnalyze,
  analyzingRefs,
  batchAnalyzing,
  analysisProgress,
  onAnalyzeBranch,
  onAnalyzeAll,
  onOpenSettings,
  onCleanWorktrees,
  cleaning,
}) => {
  const [keyword, setKeyword] = useState('');
  const [expandedAnalysis, setExpandedAnalysis] = useState<Record<string, boolean>>({});
  const [showThumbs, setShowThumbs] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('branch-lens-show-thumbs');
      if (saved === 'false') return false;
    }
    return true;
  });

  const toggleThumbs = () => {
    setShowThumbs((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('branch-lens-show-thumbs', String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const isGlass = visualStyle === 'glass';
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

  const workingMatches = useMemo(() => {
    if (!workingNode) return false;
    if (!kw) return true;
    return (
      workingNode.label.toLowerCase().includes(kw) ||
      workingNode.subject.toLowerCase().includes(kw) ||
      workingNode.ref.toLowerCase().includes(kw)
    );
  }, [workingNode, kw]);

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
          c.subject.toLowerCase().includes(kw) ||
          c.ref.toLowerCase().includes(kw),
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
    const baseMatchesKw =
      !kw ||
      baseBranch.toLowerCase().includes(kw) ||
      (baseNode?.subject || '').toLowerCase().includes(kw) ||
      (baseNode?.shortSha || '').toLowerCase().includes(kw);

    // 搜索关键词时，仅在主干自身匹配或有子分支命中时才保留主干节点，避免空搜索留下孤立竖线
    if (headSha && !groups.has(headSha) && baseMatchesKw) {
      groups.set(headSha, []);
    }
    if (kw) {
      for (const c of orderedTrunk) {
        const hit =
          c.subject.toLowerCase().includes(kw) || c.shortSha.toLowerCase().includes(kw);
        if (hit && !groups.has(c.sha)) {
          groups.set(c.sha, []);
        }
      }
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

  const hasSearchMiss = kw.length > 0 && segments.length === 0 && !workingMatches;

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
    const pickState = isB ? 'b' : isA ? 'a' : undefined;
    const isRunning = inst?.status === 'ready';
    const idxRaw = indexMap.get(branch.ref) ?? 0;
    const idxNum = isGlass ? String(idxRaw) : String(idxRaw).padStart(2, '0');
    const subChildren = (childrenMap.get(branch.ref) || []).filter((c) => !c.isWorkingTree);
    const analysis = branch.aiAnalysis ?? null;
    const isAnalyzing = !!analyzingRefs[branch.ref];
    const isExpanded = !!expandedAnalysis[branch.ref];

    const toggleExpandAnalysis = () => {
      if (!analysis && !isAnalyzing) {
        setExpandedAnalysis((prev) => ({ ...prev, [branch.ref]: true }));
        onAnalyzeBranch(branch.ref, false);
        return;
      }
      setExpandedAnalysis((prev) => ({ ...prev, [branch.ref]: !prev[branch.ref] }));
    };

    return (
      <div className="flex flex-col items-stretch w-full min-w-0">
        <TiltGlass
          enabled={isGlass}
          maxTilt={4.2}
          className="bl-branch-node w-full min-w-0 group"
          data-pick={pickState}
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
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {isRunning && (
                  <span className="mono text-[11px] flex items-center gap-1" style={{ color: 'var(--faint)' }}>
                    <span
                      className="inline-block w-1.5 h-1.5 rounded-full"
                      style={{ background: '#30d158', boxShadow: '0 0 6px rgba(48, 209, 88, 0.7)' }}
                    />
                    :{inst.proxyPort}
                  </span>
                )}
                {isA && <span className="mono bl-badge-a">A 原版</span>}
                {isB && <span className="mono bl-badge-b">B 对比</span>}
              </div>
            </div>

            <div className="mt-2 flex items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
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
                  {analysis?.summary || branch.aiSummary || branch.subject || '无提交说明'}
                </p>
              </div>
              {!branch.isBase && (
                <span
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!isAnalyzing) toggleExpandAnalysis();
                  }}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && !isAnalyzing) {
                      e.preventDefault();
                      e.stopPropagation();
                      toggleExpandAnalysis();
                    }
                  }}
                  className="bl-card-action shrink-0 font-medium text-[11px] whitespace-nowrap"
                  style={{ color: analysis?.aiPowered || isExpanded ? 'var(--accent)' : 'var(--muted)' }}
                  title="查看 AI 分析此分支与前置版本的具体差别"
                >
                  {isAnalyzing ? '分析中…' : isExpanded ? '收起' : '✦ 解读'}
                </span>
              )}
            </div>
          </button>

          {/* 展开的「与前置版本差别」AI 解析面板 */}
          {(isExpanded || isAnalyzing) && (
            <div
              className="mt-2.5 p-3 text-xs space-y-2 relative z-10"
              style={{
                borderRadius: isGlass ? '14px' : '0px',
                background: isGlass ? 'rgba(0, 113, 227, 0.055)' : 'var(--surface)',
                border: '1px solid var(--hair)',
              }}
            >
              {isAnalyzing ? (
                <div className="flex items-center gap-2.5 py-1">
                  <div className="bl-spinner" style={{ width: 15, height: 15 }} />
                  <span style={{ color: 'var(--muted)' }}>
                    正在调用 {aiHasKey ? aiModel : '本地分析器'} 对比前置版本差异…
                  </span>
                </div>
              ) : analysis ? (
                <>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                      <span className="caps">对比前置</span>
                      <span className="mono font-medium truncate max-w-[160px]" style={{ color: 'var(--ink)' }}>
                        {analysis.comparedToLabel}
                      </span>
                      {analysis.usedScreenshots && (
                        <span
                          className="mono text-[10px] px-1.5 py-0.5 rounded-full"
                          style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                        >
                          画面+代码
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {analysis.tags.map((tag) => (
                        <span
                          key={tag}
                          className="text-[10.5px] px-1.5 py-0.5 rounded-full"
                          style={{
                            border: '1px solid var(--hair-strong)',
                            color: 'var(--muted)',
                          }}
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>

                  {analysis.highlights.length > 0 && (
                    <ul className="space-y-1 pl-3.5 list-disc" style={{ color: 'var(--ink)' }}>
                      {analysis.highlights.map((item, i) => (
                        <li key={i} className="leading-relaxed text-[12px]">
                          {item}
                        </li>
                      ))}
                    </ul>
                  )}

                  {!analysis.aiPowered && (
                    <div
                      className="pt-1.5 flex items-center justify-between gap-2 flex-wrap text-[11px]"
                      style={{ borderTop: '1px dashed var(--hair)', color: 'var(--muted)' }}
                    >
                      <span className="truncate">{analysis.fallbackReason || '当前为本地 Git 差异摘要'}</span>
                      <button
                        type="button"
                        onClick={onOpenSettings}
                        className="sheet-link shrink-0 text-[11px]"
                        style={{ color: 'var(--accent)' }}
                      >
                        配 Gemini Key →
                      </button>
                    </div>
                  )}

                  <div
                    className="pt-1.5 flex items-center justify-between gap-2 text-[11px]"
                    style={{ borderTop: '1px solid var(--hair)' }}
                  >
                    <button
                      type="button"
                      onClick={() => onComparePair(analysis.comparedToRef, branch.ref)}
                      className="font-medium hover:underline underline-offset-4"
                      style={{ color: 'var(--accent)' }}
                    >
                      直接对比前置版本 →
                    </button>
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => onAnalyzeBranch(branch.ref, true)}
                        className="hover:underline underline-offset-4"
                        style={{ color: 'var(--muted)' }}
                      >
                        重新分析
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpandedAnalysis((prev) => ({ ...prev, [branch.ref]: false }))}
                        className="hover:underline underline-offset-4"
                        style={{ color: 'var(--faint)' }}
                      >
                        收起
                      </button>
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          )}

          {showThumbs && (
            branch.thumbnailUrl ? (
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
                  src={branch.thumbnailUrl}
                  alt={branch.label}
                  className="w-full h-full object-cover object-top block transition-transform duration-500 group-hover:scale-[1.03]"
                />
              </button>
            ) : (
              <button
                type="button"
                disabled={batchSnapshotting || snapshottingRef === branch.ref}
                onClick={() => onSnapshotSingle(branch.ref)}
                className="mt-3 w-full aspect-[16/10] flex flex-col items-center justify-center gap-2 text-center px-3 relative z-10 cursor-pointer disabled:opacity-60"
                style={{
                  border: '1px dashed var(--hair-strong)',
                  background: 'var(--surface)',
                  borderRadius: isGlass ? '12px' : '0px',
                }}
              >
                {snapshottingRef === branch.ref ? (
                  <>
                    <div className="bl-spinner" />
                    <span className="text-[11.5px] mono" style={{ color: 'var(--muted)' }}>
                      正在抓取此分支快照…
                    </span>
                  </>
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
            )
          )}

          <div
            className="mt-3.5 pt-2.5 flex items-center justify-between gap-2 bl-node-meta relative z-10"
            style={{ borderTop: '1px solid var(--hair)' }}
          >
            <span className="mono truncate min-w-0" title={`${branch.shortSha} · ${branch.relativeDate}${branch.changedFrontendFilesCount > 0 ? ` · ${branch.changedFrontendFilesCount} 文件` : ''}`}>
              {branch.shortSha} · {branch.relativeDate}
              {branch.changedFrontendFilesCount > 0 ? ` · ${branch.changedFrontendFilesCount} 文件` : ''}
            </span>

            <div className="flex items-center gap-1.5 shrink-0">
              {!branch.isBase && (
                <button
                  type="button"
                  onClick={() => onQuickCompareWithBase(branch, false)}
                  className="bl-card-action font-medium"
                  style={{ color: 'var(--ink)' }}
                  title={`直接对比 ${baseBranch} 与 ${branch.label}`}
                >
                  对比 →
                </button>
              )}
              {!branch.isBase && (
                <button
                  type="button"
                  onClick={() => onQuickCompareWithBase(branch, true)}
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
            </div>
          </div>
        </TiltGlass>

        {/* 若该支线还有子分支，以垂直直线向下延续 */}
        {subChildren.length > 0 && (
          <div className="flex flex-col items-center w-full">
            {subChildren.map((child) => {
              const childAccent = selectedB === child.ref;
              return (
                <div key={child.ref} className="w-full flex flex-col items-center">
                  <div className="bl-child-line h-7" data-accent={childAccent ? 'true' : undefined} />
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
    <main className="bl-stage-enter flex-1 min-h-0 flex flex-col overflow-hidden relative z-10">
      {/* 居中滚动主画布（独立 z-0 堆叠层，确保 3D 卡片永不与悬浮胶囊在 Z 轴相交） */}
      <div className="flex-1 overflow-y-auto relative z-0">
        <div className="max-w-[1020px] mx-auto px-6 sm:px-10 pt-8 pb-32">
          {/* 顶部标题区 */}
          <div className="bl-tree-header pb-5 mb-10 flex items-end justify-between gap-6 flex-wrap">
            <div>
              <div className="caps mb-1.5">
                {repoName} · {isGlass ? `共 ${branches.length} 个版本` : `SPATIAL BRANCH GRAPH · ${String(branches.length).padStart(2, '0')}`}
              </div>
              <h1 className="bl-tree-title leading-tight">分支拓扑视图</h1>
              <p className="bl-tree-subtitle mt-1.5">
                点选任意两个分支开启全屏对比，或直接点击节点右下角快速对比原版。
              </p>
            </div>

            <div className="flex items-center gap-2.5 flex-wrap text-[13px] font-medium">
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="筛选分支或提交…"
                className="sheet-input w-44 h-8.5 text-[13px]"
              />
              <button
                type="button"
                onClick={toggleThumbs}
                className="bl-pill-action"
                style={{ fontWeight: showThumbs ? 600 : 500 }}
              >
                缩略图：{showThumbs ? '开' : '关'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowThumbs(true);
                  try {
                    localStorage.setItem('branch-lens-show-thumbs', 'true');
                  } catch {
                    // ignore
                  }
                  onBatchSnapshot();
                }}
                disabled={batchSnapshotting}
                className="bl-pill-action disabled:opacity-40"
              >
                {batchSnapshotting ? '抓图中…' : '刷新快照'}
              </button>
              <button
                type="button"
                onClick={() => onAnalyzeAll(false)}
                disabled={batchAnalyzing}
                className="bl-pill-action disabled:opacity-40"
                style={{ color: 'var(--accent)', fontWeight: 600 }}
                title={
                  aiHasKey
                    ? `使用 ${aiModel} 批量分析所有分支与前置版本的差别`
                    : '批量生成分支与前置版本的差别摘要（在设置中填入 Google Gemini Key 即可启用多模态深度分析）'
                }
              >
                {batchAnalyzing ? 'AI 分析中…' : '✦ AI 分析全部分支'}
              </button>
              <button
                type="button"
                onClick={onToggleAutoAnalyze}
                className="bl-pill-action"
                style={{ fontWeight: autoAnalyze ? 600 : 500 }}
                title="开启且配置 Gemini Key 后，新分支进来时自动分析它与前置版本的差别"
              >
                新分支自动分析：{autoAnalyze ? '开' : '关'}
              </button>
              {!aiHasKey && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="bl-pill-action"
                  style={{ color: 'var(--accent)' }}
                  title="填入你的 Google Gemini API Key 启用免费额度多模态分析"
                >
                  配置 Gemini Key →
                </button>
              )}
              <button
                type="button"
                onClick={onCleanWorktrees}
                disabled={cleaning}
                className="bl-pill-action disabled:opacity-40"
              >
                {cleaning ? '清理中…' : '清理缓存'}
              </button>
            </div>
          </div>

          {(snapshotProgress || analysisProgress) && (
            <div className="mb-6 text-center mono text-xs font-medium space-y-1" style={{ color: 'var(--accent)' }}>
              {analysisProgress && <div>✦ {analysisProgress}</div>}
              {snapshotProgress && <div>{snapshotProgress}</div>}
            </div>
          )}

          {/* 正中央立体流光主线 + 左右对称直线分叉（或空筛选提示） */}
          {hasSearchMiss ? (
            <div className="bl-empty-card max-w-md mx-auto text-center my-8">
              <div className="caps mb-2">NO MATCHING BRANCHES</div>
              <div className="text-[19px] font-semibold mb-2">未找到匹配的分支</div>
              <p className="text-[13.5px] mb-5" style={{ color: 'var(--muted)' }}>
                没有分支名称或提交说明包含「{keyword.trim()}」。
              </p>
              <button
                type="button"
                onClick={() => setKeyword('')}
                className="sheet-btn sheet-btn-primary"
              >
                清空筛选
              </button>
            </div>
          ) : (
          <div className="relative flex flex-col items-stretch">
            {segments.map((seg, segIdx) => {
              const segRef = seg.isHead && baseNode ? baseNode.ref : seg.commitSha;
              const isSegA = !!segRef && selectedA === segRef;
              const isSegB = !!segRef && selectedB === segRef;
              const segPick = isSegB ? 'b' : isSegA ? 'a' : undefined;
              const hasNextSeg = segIdx < segments.length - 1;
              const hasWorking = !!(workingNode && workingMatches);
              const hasAnythingAfterSeg = hasNextSeg || hasWorking;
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
                          <span className="mono text-[15px] font-semibold truncate max-w-[190px]" title={baseBranch}>
                            {baseBranch}
                          </span>
                          <span className="mono text-[12px] shrink-0" style={{ color: 'var(--faint)' }}>
                            {seg.shortSha}
                          </span>
                          {isSegA && <span className="mono bl-badge-a whitespace-nowrap shrink-0">A 原版</span>}
                          {isSegB && <span className="mono bl-badge-b whitespace-nowrap shrink-0">B 对比</span>}
                          {seg.isHead && !isSegA && !isSegB && (
                            <span className="mono text-[11.5px] font-medium whitespace-nowrap shrink-0" style={{ color: 'var(--accent)' }}>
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
                    const leftPicked = !!pair.left && (selectedA === pair.left.ref || selectedB === pair.left.ref);
                    const rightPicked = !!pair.right && (selectedA === pair.right.ref || selectedB === pair.right.ref);
                    const leftIsB = !!pair.left && selectedB === pair.left.ref;
                    const rightIsB = !!pair.right && selectedB === pair.right.ref;
                    const isLastPairInSeg = pairIdx === seg.pairs.length - 1;
                    const hasBelowPair = !isLastPairInSeg || hasAnythingAfterSeg;

                    return (
                      <div
                        key={`${seg.id}-${pairIdx}`}
                        className="relative grid items-stretch"
                        style={{ gridTemplateColumns: 'minmax(0, 1fr) 92px minmax(0, 1fr)' }}
                      >
                        <div className={`min-w-0 ${hasBelowPair ? 'pb-8' : ''}`}>
                          {pair.left ? renderBranchNode(pair.left, 'left') : <div />}
                        </div>

                        {/* 中央主线分段 + 交点珠 + 向左/向右水平直线 */}
                        <div className="relative">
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

                        <div className={`min-w-0 ${hasBelowPair ? 'pb-8' : ''}`}>
                          {pair.right ? renderBranchNode(pair.right, 'right') : <div />}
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

            {/* 末端居中：当前工作区（主线恰好止于其上沿） */}
            {workingNode && workingMatches && (
              <div
                className="bl-stagger-item relative z-10 flex justify-center"
                style={{ animationDelay: isGlass ? `${segments.length * 70}ms` : undefined }}
              >
                <div className="w-[400px] max-w-full">
                  {renderBranchNode(workingNode, 'center')}
                </div>
              </div>
            )}
          </div>
          )}
        </div>
      </div>

      {/* 底部对比启动栏（液态玻璃风自动呈现高奢悬浮 3D 液态玻璃胶囊 Dock） */}
      <div className="bl-dock-wrap select-none">
        <div
          className="bl-dock flex items-center justify-between gap-4 flex-nowrap"
          data-ready={canCompare ? 'true' : undefined}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-nowrap">
            <span className="caps shrink-0">已选对比</span>

            <span
              className="bl-dock-chip mono truncate max-w-[180px]"
              title={labelOf(selectedA) || '请点选第 1 个分支'}
              style={{
                borderColor: selectedA ? 'var(--rule)' : undefined,
                color: selectedA ? 'var(--ink)' : 'var(--faint)',
              }}
            >
              A · {labelOf(selectedA) || '请点选第 1 个分支'}
            </span>

            <button
              type="button"
              onClick={onSwapSelection}
              disabled={!selectedA && !selectedB}
              title="互换 A 与 B"
              className="mono px-1.5 text-sm shrink-0 opacity-65 hover:opacity-100 disabled:opacity-25 transition-transform active:scale-90"
            >
              ⇄
            </button>

            <span
              className="bl-dock-chip mono truncate max-w-[180px]"
              title={labelOf(selectedB) || '请点选第 2 个分支'}
              style={{
                borderColor: selectedB ? 'var(--accent)' : undefined,
                color: selectedB ? 'var(--accent)' : 'var(--faint)',
              }}
            >
              B · {labelOf(selectedB) || '请点选第 2 个分支'}
            </span>

            {(selectedA || selectedB) && (
              <button
                type="button"
                onClick={onClearSelection}
                className="text-[13px] font-medium whitespace-nowrap shrink-0 hover:underline underline-offset-4 ml-1"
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
      </div>
    </main>
  );
};
