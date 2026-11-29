import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Code2,
  Columns2,
  FileCode2,
  GitCompareArrows,
  RefreshCw,
  Rows3,
  Sparkles,
  WrapText,
} from 'lucide-react';
import { api } from '../../api';
import { useHost } from '../../hooks/useHost';
import {
  readStoredCodeDiffMode,
  useUiStore,
  writeStoredCodeDiffMode,
  type CodeDiffDisplayMode,
} from '../../stores';
import type {
  ChangedFileStat,
  CompareTargetsResponse,
  DiffExplanationResult,
  DiffFileExplanation,
  FileCategory,
} from '../../types';
import { resolveExplainOriginBadge } from '../../ui/explainSource';
import { PlainDiffSummaryView } from './PlainDiffSummaryView';
import { parseUnifiedDiff } from './lib/parseUnifiedDiff';

export interface CodeDiffStageProps {
  baseRef: string | null;
  targetRef: string | null;
  baseLabel?: string;
  targetLabel?: string;
  changeSummary?: CompareTargetsResponse['changeSummary'] | null;
  displayMode?: CodeDiffDisplayMode;
  onDisplayModeChange?: (mode: CodeDiffDisplayMode) => void;
  initialFilePath?: string | null;
}

type FileGroupFilter = 'all' | 'backend' | 'frontend' | 'config-test';
type DiffViewMode = 'split' | 'unified';

interface CachedPatch {
  patch: string;
  truncated: boolean;
}

const FILTER_OPTIONS: ReadonlyArray<{ id: FileGroupFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'backend', label: '后端' },
  { id: 'frontend', label: '前端' },
  { id: 'config-test', label: '配置测试' },
];

function classifyGroup(file: ChangedFileStat): Exclude<FileGroupFilter, 'all'> {
  if (file.category === 'backend') return 'backend';
  if (file.category === 'frontend' || (!file.category && file.isFrontend)) return 'frontend';
  return 'config-test';
}

function categoryBadgeLabel(category?: FileCategory, isFrontend?: boolean): string {
  switch (category) {
    case 'backend':
      return '后端';
    case 'frontend':
      return '前端';
    case 'config':
      return '配置';
    case 'test':
      return '测试';
    case 'other':
      return '其他';
    default:
      return isFrontend ? '前端' : '代码';
  }
}

function statusBadgeStyle(status: string): React.CSSProperties {
  const code = status.charAt(0).toUpperCase();
  if (code === 'A') {
    return { background: 'var(--diff-add-bg)', color: 'var(--diff-add-ink)' };
  }
  if (code === 'D') {
    return { background: 'var(--diff-del-bg)', color: 'var(--diff-del-ink)' };
  }
  return { background: 'var(--accent-soft)', color: 'var(--accent)' };
}

export const CodeDiffStage: React.FC<CodeDiffStageProps> = ({
  baseRef,
  targetRef,
  baseLabel,
  targetLabel,
  changeSummary,
  displayMode,
  onDisplayModeChange,
  initialFilePath,
}) => {
  const [localDisplayMode, setLocalDisplayMode] = useState<CodeDiffDisplayMode>(
    readStoredCodeDiffMode,
  );
  const activeDisplayMode = displayMode ?? localDisplayMode;

  const [files, setFiles] = useState<ChangedFileStat[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);

  const { isHarnessPanel } = useHost();
  const [filter, setFilter] = useState<FileGroupFilter>('all');
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [diffViewMode, setDiffViewMode] = useState<DiffViewMode>(() =>
    isHarnessPanel ? 'unified' : 'split',
  );
  const [wrapLines, setWrapLines] = useState(true);

  const [patchLoading, setPatchLoading] = useState(false);
  const [patchError, setPatchError] = useState<string | null>(null);
  const [currentPatch, setCurrentPatch] = useState<CachedPatch | null>(null);

  const [explanation, setExplanation] = useState<DiffExplanationResult | null>(null);
  const [explainLoading, setExplainLoading] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);

  const patchCacheRef = useRef<Map<string, CachedPatch>>(new Map());
  const pairSeqRef = useRef(0);
  const fileSeqRef = useRef(0);
  const userPickedFileRef = useRef<string | null>(null);
  const preferBackendRef = useRef(changeSummary?.mode === 'code');
  preferBackendRef.current = changeSummary?.mode === 'code';
  const initialFilePathRef = useRef(initialFilePath);
  initialFilePathRef.current = initialFilePath;

  const handleDisplayModeChange = useCallback(
    (next: CodeDiffDisplayMode) => {
      if (onDisplayModeChange) {
        onDisplayModeChange(next);
      } else {
        setLocalDisplayMode(next);
        writeStoredCodeDiffMode(next);
      }
    },
    [onDisplayModeChange],
  );

  const loadFilePatch = useCallback(
    async (filePath: string, pairSeq: number) => {
      if (!baseRef || !targetRef) return;
      const cached = patchCacheRef.current.get(filePath);
      if (cached) {
        setPatchError(null);
        setPatchLoading(false);
        setCurrentPatch(cached);
        return;
      }

      const reqSeq = ++fileSeqRef.current;
      setPatchLoading(true);
      setPatchError(null);
      try {
        const res = await api.getBranchDiff(baseRef, targetRef, filePath);
        if (pairSeq !== pairSeqRef.current || reqSeq !== fileSeqRef.current) return;
        const entry: CachedPatch = { patch: res.patch || '', truncated: !!res.truncated };
        patchCacheRef.current.set(filePath, entry);
        setCurrentPatch(entry);
      } catch (err) {
        if (pairSeq !== pairSeqRef.current || reqSeq !== fileSeqRef.current) return;
        setPatchError(err instanceof Error ? err.message : String(err));
        setCurrentPatch(null);
      } finally {
        if (pairSeq === pairSeqRef.current && reqSeq === fileSeqRef.current) {
          setPatchLoading(false);
        }
      }
    },
    [baseRef, targetRef],
  );

  const loadExplanation = useCallback(
    async (forceRefresh = false) => {
      if (!baseRef || !targetRef) return;
      const seq = pairSeqRef.current;
      setExplainLoading(true);
      setExplainError(null);
      try {
        const res = await api.explainBranchDiff({
          baseRef,
          targetRef,
          ...(forceRefresh ? { forceRefresh: true } : {}),
        });
        if (seq !== pairSeqRef.current) return;
        setExplanation(res);
      } catch (err) {
        if (seq !== pairSeqRef.current) return;
        setExplainError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === pairSeqRef.current) {
          setExplainLoading(false);
        }
      }
    },
    [baseRef, targetRef],
  );

  // 分支对变化时：重置单文件缓存、加载文件清单、首文件完整 diff 与 AI 讲解
  useEffect(() => {
    const pairSeq = ++pairSeqRef.current;
    fileSeqRef.current += 1;
    userPickedFileRef.current = null;
    patchCacheRef.current = new Map();
    setFiles([]);
    setSelectedFile(null);
    setCurrentPatch(null);
    setFilesError(null);
    setPatchError(null);
    setExplanation(null);
    setExplainError(null);
    setFilter('all');

    if (!baseRef || !targetRef) return;

    setFilesLoading(true);
    void api
      .getBranchDiff(baseRef, targetRef)
      .then((res) => {
        if (pairSeq !== pairSeqRef.current) return;
        const list = res.files || [];
        setFiles(list);
        if (userPickedFileRef.current) {
          return;
        }
        const requestedPath =
          initialFilePathRef.current && list.some((f) => f.path === initialFilePathRef.current)
            ? initialFilePathRef.current
            : undefined;
        const preferred =
          requestedPath ||
          (preferBackendRef.current
            ? list.find((f) => classifyGroup(f) === 'backend')?.path
            : undefined) ||
          res.selectedFile ||
          list[0]?.path ||
          null;
        setSelectedFile(preferred);
        if (preferred) {
          if (res.selectedFile === preferred && res.patch) {
            const cachedEntry = { patch: res.patch, truncated: !!res.truncated };
            patchCacheRef.current.set(preferred, cachedEntry);
            setCurrentPatch(cachedEntry);
          } else {
            void loadFilePatch(preferred, pairSeq);
          }
        }
      })
      .catch((err) => {
        if (pairSeq !== pairSeqRef.current) return;
        setFilesError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (pairSeq === pairSeqRef.current) {
          setFilesLoading(false);
        }
      });

    void loadExplanation(false);
  }, [baseRef, targetRef, loadFilePatch, loadExplanation]);

  const handleSelectFile = useCallback(
    (filePath: string) => {
      userPickedFileRef.current = filePath;
      setSelectedFile(filePath);
      void loadFilePatch(filePath, pairSeqRef.current);
    },
    [loadFilePatch],
  );

  const handleJumpToFileCode = useCallback(
    (filePath: string) => {
      userPickedFileRef.current = filePath;
      setFilter('all');
      handleDisplayModeChange('code');
      setSelectedFile(filePath);
      void loadFilePatch(filePath, pairSeqRef.current);
    },
    [handleDisplayModeChange, loadFilePatch],
  );

  const groupCounts = useMemo(() => {
    const counts = { all: files.length, backend: 0, frontend: 0, 'config-test': 0 };
    for (const f of files) {
      counts[classifyGroup(f)] += 1;
    }
    return counts;
  }, [files]);

  const groupedSections = useMemo(() => {
    const sections: Array<{
      id: Exclude<FileGroupFilter, 'all'>;
      label: string;
      items: ChangedFileStat[];
    }> = [
      { id: 'backend', label: '后端', items: [] },
      { id: 'frontend', label: '前端', items: [] },
      { id: 'config-test', label: '配置与测试', items: [] },
    ];
    for (const f of files) {
      const g = classifyGroup(f);
      if (filter !== 'all' && g !== filter) continue;
      sections.find((s) => s.id === g)?.items.push(f);
    }
    return sections.filter((s) => s.items.length > 0);
  }, [files, filter]);

  const explanationByPath = useMemo(() => {
    const map = new Map<string, DiffFileExplanation>();
    for (const item of explanation?.files ?? []) {
      map.set(item.path, item);
    }
    return map;
  }, [explanation]);

  const activeFileMeta = useMemo(
    () => files.find((f) => f.path === selectedFile) ?? null,
    [files, selectedFile],
  );
  const activeExplanation = selectedFile ? explanationByPath.get(selectedFile) ?? null : null;
  const parsedFiles = useMemo(
    () => parseUnifiedDiff(currentPatch?.patch || ''),
    [currentPatch?.patch],
  );
  const topOriginBadge = useMemo(
    () => (explanation ? resolveExplainOriginBadge(explanation, '本地静态总结') : null),
    [explanation],
  );

  if (!baseRef || !targetRef) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 text-xs" style={{ color: 'var(--muted)' }}>
        请先在顶部选择原版 A 与对比 B 分支，以查看代码差异与 AI 对应讲解。
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden" data-code-diff-stage={activeDisplayMode}>
      {/* 顶部双模式切换栏：AI 通俗总结 vs 代码差异 */}
      <div
        className="bl-codediff-topbar px-6 py-2 shrink-0 flex items-center justify-between gap-3 flex-wrap text-xs"
        style={{ borderBottom: '1px solid var(--hair)', background: 'var(--surface)' }}
      >
        <div className="flex items-center gap-3 flex-wrap min-w-0 max-w-full">
          <div
            role="tablist"
            aria-label="后端差异展示模式"
            className="bl-surface-tabs inline-flex items-center gap-1 flex-wrap max-w-full"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeDisplayMode === 'plain'}
              data-diff-display="plain"
              data-active={activeDisplayMode === 'plain' ? 'true' : undefined}
              onClick={() => handleDisplayModeChange('plain')}
              className="bl-surface-tab"
            >
              <Sparkles size={12} />
              <span>AI 通俗总结</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeDisplayMode === 'code'}
              data-diff-display="code"
              data-active={activeDisplayMode === 'code' ? 'true' : undefined}
              onClick={() => handleDisplayModeChange('code')}
              className="bl-surface-tab"
            >
              <Code2 size={12} />
              <span>代码差异</span>
            </button>
          </div>

          <span className="mono text-[11px] truncate max-w-full" style={{ color: 'var(--muted)' }}>
            {baseLabel || baseRef} → {targetLabel || targetRef}
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap min-w-0 max-w-full">
          {explanation?.cached && (
            <span
              className="mono text-[10.5px] px-2 py-0.5 rounded-full"
              style={{
                background: 'var(--bg)',
                color: 'var(--muted)',
                border: '1px solid var(--hair-strong)',
              }}
            >
              已命中缓存
            </span>
          )}
          {explanation && topOriginBadge && (
            <>
              <span
                className="mono text-[10.5px] px-2 py-0.5 rounded-full"
                data-explain-source-badge={topOriginBadge.origin}
                style={
                  topOriginBadge.isAi
                    ? { background: 'var(--accent-soft)', color: 'var(--accent)' }
                    : {
                        background: 'var(--bg)',
                        color: 'var(--muted)',
                        border: '1px solid var(--hair)',
                      }
                }
              >
                {topOriginBadge.label}
              </span>
              {topOriginBadge.sourceChannel && (
                <span
                  className="mono text-[10px] px-1.5 py-0.5 rounded"
                  style={{
                    background: 'var(--bg)',
                    color: 'var(--muted)',
                    border: '1px solid var(--hair)',
                  }}
                >
                  {topOriginBadge.sourceChannel}
                </span>
              )}
            </>
          )}
          <button
            type="button"
            disabled={explainLoading}
            onClick={() => void loadExplanation(true)}
            className="bl-card-action inline-flex items-center gap-1 text-[11.5px] disabled:opacity-45"
            style={{ color: 'var(--accent)' }}
            title="忽略缓存，重新生成 AI 总结与代码对比讲解"
          >
            <RefreshCw size={11} className={explainLoading ? 'animate-spin' : undefined} />
            <span>{explainLoading ? '生成中…' : '刷新 AI 讲解'}</span>
          </button>
        </div>
      </div>

      {activeDisplayMode === 'plain' ? (
        <PlainDiffSummaryView
          baseLabel={baseLabel || baseRef}
          targetLabel={targetLabel || targetRef}
          files={files}
          filesLoading={filesLoading}
          filesError={filesError}
          explanation={explanation}
          explainLoading={explainLoading}
          explainError={explainError}
          onRefreshExplanation={() => void loadExplanation(true)}
          onJumpToFileCode={handleJumpToFileCode}
          onSwitchToCode={() => handleDisplayModeChange('code')}
        />
      ) : (
        <div className="bl-codediff-grid flex-1 min-h-0 overflow-hidden">
      {/* 左栏：改动文件导航 */}
      <aside className="bl-codediff-pane bl-codediff-nav flex flex-col min-h-0 overflow-hidden">
        <div
          className="px-3.5 py-2.5 shrink-0 space-y-2"
          style={{ borderBottom: '1px solid var(--hair)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="caps inline-flex items-center gap-1.5">
              <FileCode2 size={12} />
              <span>改动文件</span>
            </span>
            <span className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
              {String(files.length).padStart(2, '0')}
            </span>
          </div>

          <div className="flex items-center gap-1 flex-wrap" role="tablist" aria-label="文件分类筛选">
            {FILTER_OPTIONS.map((opt) => {
              const count = groupCounts[opt.id];
              const active = filter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(opt.id)}
                  className="mono text-[11px] px-2 py-0.5 rounded-full transition-colors"
                  style={{
                    background: active ? 'var(--accent-soft)' : 'transparent',
                    color: active ? 'var(--accent)' : 'var(--muted)',
                    border: `1px solid ${active ? 'var(--accent)' : 'var(--hair)'}`,
                    fontWeight: active ? 600 : 450,
                  }}
                >
                  {opt.label}
                  {count > 0 ? ` ${count}` : ''}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-3">
          {filesLoading ? (
            <div className="py-8 text-center text-xs" style={{ color: 'var(--muted)' }}>
              正在读取改动文件…
            </div>
          ) : filesError ? (
            <div className="p-3 text-xs" style={{ color: 'var(--redline, var(--accent))' }}>
              {filesError}
            </div>
          ) : groupedSections.length === 0 ? (
            <div className="py-8 text-center text-xs" style={{ color: 'var(--faint)' }}>
              当前分组下无改动文件
            </div>
          ) : (
            groupedSections.map((section) => (
              <div key={section.id} className="space-y-1">
                <div className="caps px-2 py-0.5 flex items-center justify-between">
                  <span>{section.label}</span>
                  <span className="mono text-[10px]">{section.items.length}</span>
                </div>
                {section.items.map((f) => {
                  const active = f.path === selectedFile;
                  const fileExplain = explanationByPath.get(f.path);
                  const hasReviewHint = Boolean(
                    fileExplain && (fileExplain.reviewPoints.length > 0 || fileExplain.impact),
                  );
                  return (
                    <button
                      key={f.path}
                      type="button"
                      data-diff-file={f.path}
                      data-active={active ? 'true' : undefined}
                      onClick={() => handleSelectFile(f.path)}
                      title={f.path}
                      className="bl-codediff-file w-full text-left"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="mono text-[10px] font-semibold px-1 rounded shrink-0"
                          style={statusBadgeStyle(f.status)}
                        >
                          {f.status.charAt(0).toUpperCase() || 'M'}
                        </span>
                        <span
                          className="mono text-[11.5px] truncate flex-1"
                          style={{
                            color: active ? 'var(--accent)' : 'var(--ink)',
                            fontWeight: active ? 600 : 450,
                          }}
                        >
                          {f.path}
                        </span>
                        {hasReviewHint && (
                          <span
                            className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                            style={{ background: 'var(--accent)' }}
                            title="含 AI 讲解与审查要点"
                          />
                        )}
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 text-[10.5px] mono">
                        <span style={{ color: 'var(--faint)' }}>
                          {categoryBadgeLabel(f.category, f.isFrontend)}
                        </span>
                        <span className="shrink-0">
                          <span style={{ color: 'var(--diff-add-ink)' }}>+{f.additions}</span>
                          <span className="mx-1" style={{ color: 'var(--hair-strong)' }}>
                            /
                          </span>
                          <span style={{ color: 'var(--diff-del-ink)' }}>-{f.deletions}</span>
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </aside>

      {/* 中栏：高可读代码对比区 */}
      <section
        className="bl-codediff-pane bl-codediff-center flex flex-col min-w-0 min-h-0 overflow-hidden"
        aria-label="代码对比视图"
      >
        <div
          className="px-4 py-2 shrink-0 flex items-center justify-between gap-3 flex-wrap"
          style={{ borderBottom: '1px solid var(--hair)', background: 'var(--surface)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <GitCompareArrows size={13} style={{ color: 'var(--accent)' }} className="shrink-0" />
            <span className="mono text-xs font-semibold truncate" style={{ color: 'var(--ink)' }}>
              {selectedFile || `${baseLabel || baseRef} → ${targetLabel || targetRef}`}
            </span>
            {activeFileMeta && (
              <>
                <span
                  className="mono text-[10px] px-1.5 py-0.5 rounded shrink-0"
                  style={{
                    background: 'var(--bg)',
                    color: 'var(--muted)',
                    border: '1px solid var(--hair)',
                  }}
                >
                  {categoryBadgeLabel(activeFileMeta.category, activeFileMeta.isFrontend)}
                </span>
                <span className="mono text-[11px] shrink-0">
                  <span style={{ color: 'var(--diff-add-ink)' }}>+{activeFileMeta.additions}</span>{' '}
                  <span style={{ color: 'var(--diff-del-ink)' }}>-{activeFileMeta.deletions}</span>
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0" role="group" aria-label="代码视图模式">
            <button
              type="button"
              aria-pressed={wrapLines}
              data-diff-wrap={wrapLines ? 'true' : 'false'}
              onClick={() => setWrapLines((v) => !v)}
              className="bl-card-action inline-flex items-center gap-1 text-[11.5px]"
              style={{
                color: wrapLines ? 'var(--accent)' : 'var(--muted)',
                fontWeight: wrapLines ? 600 : 450,
              }}
              title={wrapLines ? '关闭自动折行（长行可在双栏内各自横向滚动）' : '开启自动折行，长行完整显示在视口内'}
            >
              <WrapText size={12} />
              <span>自动折行</span>
            </button>
            <button
              type="button"
              aria-pressed={diffViewMode === 'split'}
              onClick={() => setDiffViewMode('split')}
              className="bl-card-action inline-flex items-center gap-1 text-[11.5px]"
              style={{
                color: diffViewMode === 'split' ? 'var(--accent)' : 'var(--muted)',
                fontWeight: diffViewMode === 'split' ? 600 : 450,
              }}
            >
              <Columns2 size={12} />
              <span>并排 Split</span>
            </button>
            <button
              type="button"
              aria-pressed={diffViewMode === 'unified'}
              onClick={() => setDiffViewMode('unified')}
              className="bl-card-action inline-flex items-center gap-1 text-[11.5px]"
              style={{
                color: diffViewMode === 'unified' ? 'var(--accent)' : 'var(--muted)',
                fontWeight: diffViewMode === 'unified' ? 600 : 450,
              }}
            >
              <Rows3 size={12} />
              <span>统一 Unified</span>
            </button>
          </div>
        </div>

        {currentPatch?.truncated && (
          <div
            role="status"
            className="px-4 py-1.5 text-[11.5px] shrink-0 flex items-center gap-2"
            style={{
              background: 'var(--accent-soft)',
              color: 'var(--accent)',
              borderBottom: '1px solid var(--hair)',
            }}
          >
            <AlertTriangle size={12} className="shrink-0" />
            <span>该文件差异超过单文件展示上限（512 KiB），内容已截断，仅展示前段补丁。</span>
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-auto mono text-[11.5px] leading-5">
          {patchLoading ? (
            <div className="py-12 text-center text-xs" style={{ color: 'var(--muted)' }}>
              正在加载文件代码差异…
            </div>
          ) : patchError ? (
            <div className="p-4 text-xs" style={{ color: 'var(--redline, var(--accent))' }}>
              {patchError}
            </div>
          ) : !selectedFile ? (
            <div className="py-12 text-center text-xs" style={{ color: 'var(--faint)' }}>
              {files.length === 0 ? '两个分支间暂无文件改动' : '请在左侧选择改动文件查看代码对比'}
            </div>
          ) : parsedFiles.length === 0 ? (
            <div className="py-12 text-center text-xs" style={{ color: 'var(--faint)' }}>
              该文件无文本差异
            </div>
          ) : (
            parsedFiles.map((pf, fileIdx) => (
              <div
                key={`${pf.newPath || pf.oldPath}-${fileIdx}`}
                data-diff-file-body="true"
                className={diffViewMode === 'unified' && !wrapLines ? 'min-w-max' : 'w-full'}
              >
                {pf.isBinary ? (
                  <div className="p-6 text-center text-xs" style={{ color: 'var(--muted)' }}>
                    二进制文件已变更（不支持文本差异对比）
                  </div>
                ) : (
                  pf.hunks.map((hunk, hunkIdx) => (
                    <div key={`${hunk.header}-${hunkIdx}`}>
                      <div
                        className="px-3 py-1 text-[11px] sticky top-0 z-10"
                        style={{
                          background: 'var(--surface)',
                          color: 'var(--accent)',
                          borderTop: hunkIdx > 0 ? '1px solid var(--hair)' : undefined,
                          borderBottom: '1px solid var(--hair)',
                        }}
                      >
                        {hunk.header}
                      </div>

                      {diffViewMode === 'split' ? (
                        <div data-diff-mode="split" data-wrap={wrapLines ? 'true' : 'false'}>
                          {hunk.splitRows.map((row, rowIdx) => (
                            <div
                              key={rowIdx}
                              className="bl-diff-split-row"
                              data-wrap={wrapLines ? 'true' : 'false'}
                            >
                              <div
                                className="bl-diff-cell"
                                style={
                                  row.left?.kind === 'del'
                                    ? {
                                        background: 'var(--diff-del-bg)',
                                        color: 'var(--diff-del-ink)',
                                      }
                                    : row.left === null
                                      ? { background: 'var(--surface)' }
                                      : { color: 'var(--ink)' }
                                }
                              >
                                <span className="bl-diff-lineno">
                                  {row.left?.oldLine ?? ''}
                                </span>
                                <span className="bl-diff-sign">
                                  {row.left?.kind === 'del' ? '-' : ' '}
                                </span>
                                <span
                                  className={`bl-diff-code ${
                                    wrapLines ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'
                                  }`}
                                >
                                  {row.left?.text ?? ''}
                                </span>
                              </div>

                              <div
                                className="bl-diff-cell bl-diff-cell-right"
                                style={
                                  row.right?.kind === 'add'
                                    ? {
                                        background: 'var(--diff-add-bg)',
                                        color: 'var(--diff-add-ink)',
                                      }
                                    : row.right === null
                                      ? { background: 'var(--surface)' }
                                      : { color: 'var(--ink)' }
                                }
                              >
                                <span className="bl-diff-lineno">
                                  {row.right?.newLine ?? ''}
                                </span>
                                <span className="bl-diff-sign">
                                  {row.right?.kind === 'add' ? '+' : ' '}
                                </span>
                                <span
                                  className={`bl-diff-code ${
                                    wrapLines ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'
                                  }`}
                                >
                                  {row.right?.text ?? ''}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div data-diff-mode="unified" data-wrap={wrapLines ? 'true' : 'false'}>
                          {hunk.lines.map((line, lineIdx) => {
                            const rowStyle: React.CSSProperties =
                              line.kind === 'add'
                                ? {
                                    background: 'var(--diff-add-bg)',
                                    color: 'var(--diff-add-ink)',
                                  }
                                : line.kind === 'del'
                                  ? {
                                      background: 'var(--diff-del-bg)',
                                      color: 'var(--diff-del-ink)',
                                    }
                                  : line.kind === 'meta'
                                    ? { color: 'var(--muted)' }
                                    : { color: 'var(--ink)' };
                            const sign =
                              line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
                            return (
                              <div key={lineIdx} className="bl-diff-unified-row" style={rowStyle}>
                                <span className="bl-diff-lineno">{line.oldLine ?? ''}</span>
                                <span className="bl-diff-lineno">{line.newLine ?? ''}</span>
                                <span className="bl-diff-sign">{sign}</span>
                                <span
                                  className={`bl-diff-code ${
                                    wrapLines ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'
                                  }`}
                                >
                                  {line.text}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            ))
          )}
        </div>
      </section>

      {/* 右栏：AI 对应讲解面板 */}
      <aside
        className="bl-codediff-pane bl-codediff-explain flex flex-col min-h-0 overflow-hidden"
        aria-label="AI 对应讲解面板"
      >
        <div
          className="px-3.5 py-2.5 shrink-0 flex items-center justify-between gap-2 flex-wrap"
          style={{ borderBottom: '1px solid var(--hair)' }}
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
            <Sparkles size={13} style={{ color: 'var(--accent)' }} />
            <span className="text-xs font-semibold" style={{ color: 'var(--ink)' }}>
              AI 对应讲解
            </span>
            {explanation?.cached && (
              <span
                className="mono text-[10px] px-1.5 py-0.5 rounded-full"
                style={{
                  background: 'var(--surface)',
                  color: 'var(--muted)',
                  border: '1px solid var(--hair-strong)',
                }}
              >
                已命中缓存
              </span>
            )}
            {explanation && (
              <span
                className="mono text-[10px] px-1.5 py-0.5 rounded-full"
                style={
                  explanation.aiPowered
                    ? { background: 'var(--accent-soft)', color: 'var(--accent)' }
                    : {
                        background: 'var(--surface)',
                        color: 'var(--muted)',
                        border: '1px solid var(--hair)',
                      }
                }
              >
                {explanation.aiPowered
                  ? explanation.aiModel || explanation.aiProvider || 'AI 讲解'
                  : '静态兜底'}
              </span>
            )}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-3.5 text-xs">
          {explainLoading && !explanation ? (
            <div className="py-10 text-center" style={{ color: 'var(--muted)' }}>
              正在生成代码改动与影响面讲解…
            </div>
          ) : explainError && !explanation ? (
            <div className="p-3 rounded-lg" style={{ background: 'var(--diff-del-bg)', color: 'var(--diff-del-ink)' }}>
              {explainError}
            </div>
          ) : explanation ? (
            <>
              {!explanation.aiPowered && explanation.fallbackReason && (
                <div
                  role="status"
                  className="p-2.5 rounded-lg text-[11.5px] leading-relaxed flex items-center justify-between gap-2 flex-wrap"
                  style={{
                    background: 'var(--surface)',
                    border: '1px solid var(--hair-strong)',
                    color: 'var(--muted)',
                  }}
                >
                  <span className="min-w-0 flex-1">{explanation.fallbackReason}</span>
                  <button
                    type="button"
                    onClick={() => useUiStore.getState().setSettingsOpen(true, 'ai')}
                    className="bl-card-action shrink-0 font-medium"
                    style={{ color: 'var(--accent)' }}
                  >
                    去配置 AI →
                  </button>
                </div>
              )}

              {/* 当前选中文件的对应讲解卡片 */}
              {activeExplanation && (
                <section
                  data-active-file-explain={activeExplanation.path}
                  className="bl-explain-card space-y-2"
                  data-active="true"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="caps" style={{ color: 'var(--accent)' }}>
                      当前文件对应讲解
                    </span>
                    <span
                      className="mono text-[10px] px-1.5 py-0.5 rounded"
                      style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                    >
                      {categoryBadgeLabel(activeExplanation.category)}
                    </span>
                  </div>
                  <div className="mono text-[11px] font-semibold break-all" style={{ color: 'var(--ink)' }}>
                    {activeExplanation.path}
                  </div>
                  <p className="leading-relaxed" style={{ color: 'var(--ink)' }}>
                    {activeExplanation.summary}
                  </p>

                  <div className="space-y-1.5">
                    <div
                      className="p-2 rounded-md text-[11.5px] leading-relaxed"
                      style={{ background: 'var(--diff-del-bg)' }}
                    >
                      <div className="mono text-[10px] font-semibold mb-0.5" style={{ color: 'var(--diff-del-ink)' }}>
                        改前逻辑
                      </div>
                      <div style={{ color: 'var(--ink)' }}>{activeExplanation.beforeLogic}</div>
                    </div>

                    <div
                      className="p-2 rounded-md text-[11.5px] leading-relaxed"
                      style={{ background: 'var(--diff-add-bg)' }}
                    >
                      <div className="mono text-[10px] font-semibold mb-0.5" style={{ color: 'var(--diff-add-ink)' }}>
                        现处理逻辑
                      </div>
                      <div style={{ color: 'var(--ink)' }}>{activeExplanation.afterLogic}</div>
                    </div>
                  </div>

                  {activeExplanation.impact && (
                    <div className="text-[11.5px] leading-relaxed">
                      <span className="font-semibold" style={{ color: 'var(--ink)' }}>
                        影响面：
                      </span>
                      <span style={{ color: 'var(--muted)' }}>{activeExplanation.impact}</span>
                    </div>
                  )}

                  {activeExplanation.reviewPoints.length > 0 && (
                    <div className="space-y-1">
                      <div className="caps">审查要点</div>
                      <ul className="space-y-1 pl-4 list-disc text-[11.5px] leading-relaxed" style={{ color: 'var(--ink)' }}>
                        {activeExplanation.reviewPoints.map((pt, idx) => (
                          <li key={idx}>{pt}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </section>
              )}

              {/* 全局概述 */}
              <section className="bl-explain-card space-y-1.5">
                <div className="caps">全局改动概述</div>
                <p className="leading-relaxed" style={{ color: 'var(--ink)' }}>
                  {explanation.overview}
                </p>
              </section>

              {/* 接口/契约变化 */}
              {explanation.contractChanges.length > 0 && (
                <section className="bl-explain-card space-y-1.5">
                  <div className="caps">接口与契约变化</div>
                  <ul className="space-y-1 pl-4 list-disc text-[11.5px] leading-relaxed" style={{ color: 'var(--ink)' }}>
                    {explanation.contractChanges.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </section>
              )}

              {/* 潜在风险 */}
              {explanation.risks.length > 0 && (
                <section className="bl-explain-card space-y-1.5">
                  <div className="caps" style={{ color: 'var(--redline, var(--accent))' }}>
                    潜在风险
                  </div>
                  <ul className="space-y-1 pl-4 list-disc text-[11.5px] leading-relaxed" style={{ color: 'var(--ink)' }}>
                    {explanation.risks.map((risk, idx) => (
                      <li key={idx}>{risk}</li>
                    ))}
                  </ul>
                </section>
              )}

              {/* 全部文件讲解索引（点击双向同步左侧与中栏） */}
              {explanation.files.length > 0 && (
                <section className="space-y-1.5">
                  <div className="caps px-0.5">逐文件讲解索引 ({explanation.files.length})</div>
                  <div className="space-y-1.5">
                    {explanation.files.map((fe) => {
                      const isSelected = fe.path === selectedFile;
                      return (
                        <button
                          key={fe.path}
                          type="button"
                          data-explain-index={fe.path}
                          data-active={isSelected ? 'true' : undefined}
                          onClick={() => handleSelectFile(fe.path)}
                          className="bl-explain-card w-full text-left space-y-1 transition-colors"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="mono text-[11px] truncate font-medium"
                              style={{ color: isSelected ? 'var(--accent)' : 'var(--ink)' }}
                            >
                              {fe.path}
                            </span>
                            <span className="mono text-[10px] shrink-0" style={{ color: 'var(--faint)' }}>
                              {categoryBadgeLabel(fe.category)}
                            </span>
                          </div>
                          <div className="text-[11px] line-clamp-2" style={{ color: 'var(--muted)' }}>
                            {fe.summary}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
          ) : null}
        </div>
      </aside>
        </div>
      )}
    </div>
  );
};
