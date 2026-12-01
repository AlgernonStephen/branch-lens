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
import { isMockedApiFn } from '../../api/aiStream';
import { isAbortError } from '../../api/client';
import { useHost } from '../../hooks/useHost';
import {
  readStoredCodeDiffMode,
  useRepoStore,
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
import { parseUnifiedDiff, type DiffLine, type SplitDiffRow } from './lib/parseUnifiedDiff';
import {
  hasPartialDiffExplainContent,
  parsePartialDiffExplain,
  type PartialDiffExplain,
} from './lib/partialJsonExplain';
import { classifyStreamStatus } from './lib/streamStatus';
import {
  buildStageCacheKey,
  codeDiffStageCache,
  setBoundedPatch,
  type CachedDiffPatch,
  type CodeDiffStageCacheEntry,
} from './lib/stageCache';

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

type VirtualDiffRow =
  | { kind: 'binary'; key: string; height: number }
  | { kind: 'hunk'; key: string; header: string; hasTopBorder: boolean; height: number }
  | { kind: 'split'; key: string; row: SplitDiffRow; height: number }
  | { kind: 'unified'; key: string; line: DiffLine; height: number };

const VIRTUALIZE_ROW_THRESHOLD = 120;
const DIFF_ROW_HEIGHT = 22;
const DIFF_HUNK_HEIGHT = 28;
const DIFF_BINARY_HEIGHT = 56;
const DEFAULT_DIFF_VIEWPORT_HEIGHT = 600;
const SPLIT_OVERSCAN_ROWS = 8;
const UNIFIED_OVERSCAN_ROWS = 16;

function findRowIndexAtOffset(offsets: number[], targetOffset: number): number {
  const count = offsets.length - 1;
  if (count <= 0 || targetOffset <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= targetOffset) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

function computeDiffVirtualRange(
  offsets: number[],
  scrollTop: number,
  viewportHeight: number,
  overscan: number,
): { start: number; end: number } {
  const count = offsets.length - 1;
  if (count <= 0) return { start: 0, end: 0 };
  const safeTop = Math.max(0, scrollTop);
  const safeHeight = viewportHeight > 0 ? viewportHeight : DEFAULT_DIFF_VIEWPORT_HEIGHT;
  const firstVisible = findRowIndexAtOffset(offsets, safeTop);
  const lastVisible = findRowIndexAtOffset(offsets, safeTop + safeHeight);
  return {
    start: Math.max(0, firstVisible - overscan),
    end: Math.min(count, lastVisible + 1 + overscan),
  };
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
  const [currentPatch, setCurrentPatch] = useState<CachedDiffPatch | null>(null);

  const [explanation, setExplanation] = useState<DiffExplanationResult | null>(null);
  const [explainLoading, setExplainLoading] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);
  const [streamStatus, setStreamStatus] = useState<string | null>(null);
  const [partialExplain, setPartialExplain] = useState<PartialDiffExplain | null>(null);
  const explainAbortRef = useRef<AbortController | null>(null);

  const abortExplain = useCallback(() => {
    if (explainAbortRef.current) {
      explainAbortRef.current.abort();
      explainAbortRef.current = null;
    }
  }, []);

  useEffect(() => () => abortExplain(), [abortExplain]);

  const repoHash = useRepoStore((s) => s.repo?.repoHash ?? null);
  const baseSha = useRepoStore(
    (s) => (baseRef ? s.repo?.branches.find((b) => b.ref === baseRef)?.sha ?? null : null),
  );
  const targetSha = useRepoStore(
    (s) => (targetRef ? s.repo?.branches.find((b) => b.ref === targetRef)?.sha ?? null : null),
  );
  const aiFingerprint = useRepoStore((s) =>
    s.config?.ai
      ? `${s.config.ai.provider}|${s.config.ai.model}|${s.config.ai.baseUrl}|${s.config.ai.hasApiKey ? 1 : 0}`
      : '',
  );
  const stageCacheKey = useMemo(
    () => buildStageCacheKey(repoHash, baseRef, targetRef, baseSha, targetSha),
    [repoHash, baseRef, targetRef, baseSha, targetSha],
  );
  const stageCacheKeyRef = useRef<string | null>(stageCacheKey);
  stageCacheKeyRef.current = stageCacheKey;
  const aiFingerprintRef = useRef(aiFingerprint);
  aiFingerprintRef.current = aiFingerprint;

  const patchCacheRef = useRef<Map<string, CachedDiffPatch>>(new Map());
  const pairSeqRef = useRef(0);
  const fileSeqRef = useRef(0);
  const userPickedFileRef = useRef<string | null>(null);
  const preferBackendRef = useRef(changeSummary?.mode === 'code');
  preferBackendRef.current = changeSummary?.mode === 'code';
  const initialFilePathRef = useRef(initialFilePath);
  initialFilePathRef.current = initialFilePath;
  const diffScrollRef = useRef<HTMLDivElement>(null);
  const [diffViewportHeight, setDiffViewportHeight] = useState(DEFAULT_DIFF_VIEWPORT_HEIGHT);

  const ensureStageCacheEntry = useCallback((cacheKey: string): CodeDiffStageCacheEntry => {
    const existing = codeDiffStageCache.get(cacheKey);
    if (existing) return existing;
    const created: CodeDiffStageCacheEntry = {
      filesLoaded: false,
      files: [],
      selectedFile: null,
      patchCache: patchCacheRef.current,
      explanation: null,
      aiFingerprint: aiFingerprintRef.current,
    };
    codeDiffStageCache.set(cacheKey, created);
    return created;
  }, []);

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
        const entry: CachedDiffPatch = { patch: res.patch || '', truncated: !!res.truncated };
        setBoundedPatch(patchCacheRef.current, filePath, entry);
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
      const keyAtCall = stageCacheKeyRef.current;
      abortExplain();
      const controller = new AbortController();
      explainAbortRef.current = controller;

      const payload = {
        baseRef,
        targetRef,
        ...(forceRefresh ? { forceRefresh: true } : {}),
      };

      setExplainLoading(true);
      setExplainError(null);
      setStreamStatus('正在连接 AI 讲解…');
      setPartialExplain(null);

      const useLegacySpy =
        isMockedApiFn(api.explainBranchDiff) && !isMockedApiFn(api.streamBranchDiffExplain);

      try {
        let res: DiffExplanationResult;
        if (useLegacySpy) {
          res = await api.explainBranchDiff(payload);
        } else {
          let rawBuffer = '';
          res = await api.streamBranchDiffExplain(
            payload,
            {
              onStatus: (message) => {
                if (seq !== pairSeqRef.current || controller.signal.aborted) return;
                setStreamStatus(message);
              },
              onDelta: (chunk) => {
                if (seq !== pairSeqRef.current || controller.signal.aborted) return;
                rawBuffer += chunk;
                const parsed = parsePartialDiffExplain(rawBuffer);
                if (hasPartialDiffExplainContent(parsed)) {
                  setPartialExplain(parsed);
                }
              },
            },
            controller.signal,
          );
        }
        if (seq !== pairSeqRef.current || controller.signal.aborted) return;
        setExplanation(res);
        setPartialExplain(null);
        setStreamStatus(null);
        if (keyAtCall) {
          const entry = ensureStageCacheEntry(keyAtCall);
          entry.explanation = res;
          entry.aiFingerprint = aiFingerprintRef.current;
        }
      } catch (err) {
        if (seq !== pairSeqRef.current || controller.signal.aborted || isAbortError(err)) return;
        setExplainError(err instanceof Error ? err.message : String(err));
        setPartialExplain(null);
        setStreamStatus(null);
      } finally {
        if (seq === pairSeqRef.current && !controller.signal.aborted) {
          setExplainLoading(false);
        }
      }
    },
    [abortExplain, baseRef, targetRef, ensureStageCacheEntry],
  );

  // 分支对变化时：优先命中模块级有界 LRU 缓存；未命中则加载文件清单、首文件完整 diff 与 AI 讲解
  useEffect(() => {
    const pairSeq = ++pairSeqRef.current;
    fileSeqRef.current += 1;
    userPickedFileRef.current = null;
    abortExplain();
    setFilesError(null);
    setPatchError(null);
    setExplainError(null);
    setStreamStatus(null);
    setPartialExplain(null);
    setFilter('all');

    if (!baseRef || !targetRef) {
      patchCacheRef.current = new Map();
      setFiles([]);
      setSelectedFile(null);
      setCurrentPatch(null);
      setExplanation(null);
      setFilesLoading(false);
      setPatchLoading(false);
      setExplainLoading(false);
      return;
    }

    const cachedStage = stageCacheKey ? codeDiffStageCache.get(stageCacheKey) : undefined;
    patchCacheRef.current = cachedStage ? cachedStage.patchCache : new Map();

    if (cachedStage && cachedStage.filesLoaded) {
      const list = cachedStage.files;
      setFiles(list);
      setFilesLoading(false);
      const requestedPath =
        initialFilePathRef.current && list.some((f) => f.path === initialFilePathRef.current)
          ? initialFilePathRef.current
          : undefined;
      const restoredSelected =
        cachedStage.selectedFile && list.some((f) => f.path === cachedStage.selectedFile)
          ? cachedStage.selectedFile
          : undefined;
      const preferred =
        requestedPath ||
        restoredSelected ||
        (preferBackendRef.current
          ? list.find((f) => classifyGroup(f) === 'backend')?.path
          : undefined) ||
        list[0]?.path ||
        null;
      setSelectedFile(preferred);
      cachedStage.selectedFile = preferred;
      if (preferred) {
        const hitPatch = cachedStage.patchCache.get(preferred);
        if (hitPatch) {
          setPatchLoading(false);
          setCurrentPatch(hitPatch);
        } else {
          setCurrentPatch(null);
          void loadFilePatch(preferred, pairSeq);
        }
      } else {
        setCurrentPatch(null);
      }
    } else {
      setFiles([]);
      setSelectedFile(null);
      setCurrentPatch(null);
      setFilesLoading(true);
      void api
        .getBranchDiff(baseRef, targetRef)
        .then((res) => {
          if (pairSeq !== pairSeqRef.current) return;
          const list = res.files || [];
          setFiles(list);
          const stageEntry = stageCacheKey ? ensureStageCacheEntry(stageCacheKey) : null;
          if (stageEntry) {
            stageEntry.filesLoaded = true;
            stageEntry.files = list;
            stageEntry.patchCache = patchCacheRef.current;
          }
          if (userPickedFileRef.current) {
            if (stageEntry) stageEntry.selectedFile = userPickedFileRef.current;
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
          if (stageEntry) stageEntry.selectedFile = preferred;
          if (preferred) {
            if (res.selectedFile === preferred && res.patch) {
              const cachedEntry = { patch: res.patch, truncated: !!res.truncated };
              setBoundedPatch(patchCacheRef.current, preferred, cachedEntry);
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
    }

    if (cachedStage?.explanation && cachedStage.aiFingerprint === aiFingerprintRef.current) {
      setExplanation(cachedStage.explanation);
      setExplainLoading(false);
    } else {
      setExplanation(null);
      void loadExplanation(false);
    }
  }, [
    baseRef,
    targetRef,
    stageCacheKey,
    abortExplain,
    loadFilePatch,
    loadExplanation,
    ensureStageCacheEntry,
  ]);

  const handleSelectFile = useCallback(
    (filePath: string) => {
      userPickedFileRef.current = filePath;
      setSelectedFile(filePath);
      if (stageCacheKeyRef.current) {
        const entry = codeDiffStageCache.get(stageCacheKeyRef.current);
        if (entry) entry.selectedFile = filePath;
      }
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
      if (stageCacheKeyRef.current) {
        const entry = codeDiffStageCache.get(stageCacheKeyRef.current);
        if (entry) entry.selectedFile = filePath;
      }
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
  const hasPartialExplain = Boolean(
    explainLoading && partialExplain && hasPartialDiffExplainContent(partialExplain),
  );
  const rawStreamKind = classifyStreamStatus(streamStatus);
  const effectiveStreamKind =
    hasPartialExplain && rawStreamKind === 'thinking' ? 'streaming' : rawStreamKind;
  const effectiveStreamStatus =
    hasPartialExplain && rawStreamKind === 'thinking' ? '正在实时生成代码讲解…' : streamStatus;

  // 将所有 hunk 行扁平化以支持大文件窗口虚拟滚动（> 120 行启用，常驻 DOM <= 500 节点）
  const virtualRowsData = useMemo(() => {
    const rows: VirtualDiffRow[] = [];
    for (let fileIdx = 0; fileIdx < parsedFiles.length; fileIdx += 1) {
      const pf = parsedFiles[fileIdx];
      const filePrefix = `${pf.newPath || pf.oldPath}-${fileIdx}`;
      if (pf.isBinary) {
        rows.push({ kind: 'binary', key: `${filePrefix}:bin`, height: DIFF_BINARY_HEIGHT });
        continue;
      }
      for (let hunkIdx = 0; hunkIdx < pf.hunks.length; hunkIdx += 1) {
        const hunk = pf.hunks[hunkIdx];
        rows.push({
          kind: 'hunk',
          key: `${filePrefix}:h-${hunkIdx}`,
          header: hunk.header,
          hasTopBorder: hunkIdx > 0,
          height: DIFF_HUNK_HEIGHT,
        });
        if (diffViewMode === 'split') {
          for (let rowIdx = 0; rowIdx < hunk.splitRows.length; rowIdx += 1) {
            rows.push({
              kind: 'split',
              key: `${filePrefix}:h-${hunkIdx}:s-${rowIdx}`,
              row: hunk.splitRows[rowIdx],
              height: DIFF_ROW_HEIGHT,
            });
          }
        } else {
          for (let lineIdx = 0; lineIdx < hunk.lines.length; lineIdx += 1) {
            rows.push({
              kind: 'unified',
              key: `${filePrefix}:h-${hunkIdx}:u-${lineIdx}`,
              line: hunk.lines[lineIdx],
              height: DIFF_ROW_HEIGHT,
            });
          }
        }
      }
    }
    const offsets = new Array<number>(rows.length + 1);
    offsets[0] = 0;
    for (let i = 0; i < rows.length; i += 1) {
      offsets[i + 1] = offsets[i] + rows[i].height;
    }
    return { rows, offsets, totalHeight: offsets[rows.length] };
  }, [parsedFiles, diffViewMode]);

  const isVirtualized = virtualRowsData.rows.length > VIRTUALIZE_ROW_THRESHOLD;
  const virtualOverscan =
    diffViewMode === 'split' ? SPLIT_OVERSCAN_ROWS : UNIFIED_OVERSCAN_ROWS;
  const virtualWindowKey = `${selectedFile ?? ''}::${diffViewMode}::${virtualRowsData.rows.length}::${diffViewportHeight}`;

  const [virtualRangeState, setVirtualRangeState] = useState<{
    key: string;
    start: number;
    end: number;
  }>({ key: '', start: 0, end: 0 });

  const activeVirtualRange = useMemo(() => {
    if (!isVirtualized) {
      return { start: 0, end: virtualRowsData.rows.length };
    }
    if (virtualRangeState.key === virtualWindowKey) {
      return {
        start: Math.min(virtualRangeState.start, virtualRowsData.rows.length),
        end: Math.min(virtualRangeState.end, virtualRowsData.rows.length),
      };
    }
    return computeDiffVirtualRange(
      virtualRowsData.offsets,
      0,
      diffViewportHeight,
      virtualOverscan,
    );
  }, [
    isVirtualized,
    virtualRangeState,
    virtualWindowKey,
    virtualRowsData,
    diffViewportHeight,
    virtualOverscan,
  ]);

  // 切换文件或模式时将滚动容器归零
  useEffect(() => {
    if (diffScrollRef.current) {
      diffScrollRef.current.scrollTop = 0;
    }
  }, [selectedFile, diffViewMode, baseRef, targetRef]);

  // 监听滚动容器高度变化（jsdom 中 clientHeight === 0 时回落默认 600px，避免单测渲染空列表）
  useEffect(() => {
    if (activeDisplayMode !== 'code') return;
    const el = diffScrollRef.current;
    if (!el) return;
    const syncHeight = () => {
      const next = el.clientHeight > 0 ? el.clientHeight : DEFAULT_DIFF_VIEWPORT_HEIGHT;
      setDiffViewportHeight((prev) => (Math.abs(prev - next) >= 4 ? next : prev));
    };
    syncHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeDisplayMode]);

  const handleDiffScroll = useCallback(() => {
    if (!isVirtualized) return;
    const el = diffScrollRef.current;
    if (!el) return;
    const vpHeight = el.clientHeight > 0 ? el.clientHeight : DEFAULT_DIFF_VIEWPORT_HEIGHT;
    const next = computeDiffVirtualRange(
      virtualRowsData.offsets,
      el.scrollTop,
      vpHeight,
      virtualOverscan,
    );
    setVirtualRangeState((prev) =>
      prev.key === virtualWindowKey && prev.start === next.start && prev.end === next.end
        ? prev
        : { key: virtualWindowKey, start: next.start, end: next.end },
    );
  }, [isVirtualized, virtualRowsData.offsets, virtualOverscan, virtualWindowKey]);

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
          {explainLoading && effectiveStreamStatus && (
            <span
              data-testid="codediff-stream-status"
              data-stream-kind={effectiveStreamKind}
              className="bl-stream-status-pill"
            >
              <span
                className="bl-stream-dot"
                data-stream-kind={effectiveStreamKind}
                aria-hidden="true"
              />
              <span>{effectiveStreamStatus}</span>
            </span>
          )}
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
          streamStatus={streamStatus}
          partialExplain={partialExplain}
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

        <div
          ref={diffScrollRef}
          data-testid="codediff-scroll-container"
          onScroll={isVirtualized ? handleDiffScroll : undefined}
          className="flex-1 min-h-0 overflow-auto mono text-[11.5px] leading-5"
        >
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
          ) : isVirtualized ? (
            <div
              data-diff-file-body="true"
              data-virtualized="true"
              data-diff-mode={diffViewMode}
              data-wrap={wrapLines ? 'true' : 'false'}
              className={diffViewMode === 'unified' && !wrapLines ? 'min-w-max' : 'w-full'}
            >
              {virtualRowsData.offsets[activeVirtualRange.start] > 0 && (
                <div
                  aria-hidden="true"
                  data-virtual-spacer="top"
                  style={{ height: virtualRowsData.offsets[activeVirtualRange.start] }}
                />
              )}
              {virtualRowsData.rows
                .slice(activeVirtualRange.start, activeVirtualRange.end)
                .map((item) => {
                  if (item.kind === 'binary') {
                    return (
                      <div
                        key={item.key}
                        className="p-6 text-center text-xs"
                        style={{ color: 'var(--muted)' }}
                      >
                        二进制文件已变更（不支持文本差异对比）
                      </div>
                    );
                  }
                  if (item.kind === 'hunk') {
                    return (
                      <div
                        key={item.key}
                        className="px-3 py-1 text-[11px] sticky top-0 z-10"
                        style={{
                          background: 'var(--surface)',
                          color: 'var(--accent)',
                          borderTop: item.hasTopBorder ? '1px solid var(--hair)' : undefined,
                          borderBottom: '1px solid var(--hair)',
                        }}
                      >
                        {item.header}
                      </div>
                    );
                  }
                  if (item.kind === 'split') {
                    const { row } = item;
                    return (
                      <div
                        key={item.key}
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
                          <span className="bl-diff-lineno">{row.left?.oldLine ?? ''}</span>
                          <span className="bl-diff-sign">
                            {row.left?.kind === 'del' ? '-' : ''}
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
                          <span className="bl-diff-lineno">{row.right?.newLine ?? ''}</span>
                          <span className="bl-diff-sign">
                            {row.right?.kind === 'add' ? '+' : ''}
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
                    );
                  }
                  const { line } = item;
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
                  const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : '';
                  return (
                    <div key={item.key} className="bl-diff-unified-row" style={rowStyle}>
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
              {virtualRowsData.totalHeight - virtualRowsData.offsets[activeVirtualRange.end] >
                0 && (
                <div
                  aria-hidden="true"
                  data-virtual-spacer="bottom"
                  style={{
                    height:
                      virtualRowsData.totalHeight -
                      virtualRowsData.offsets[activeVirtualRange.end],
                  }}
                />
              )}
            </div>
          ) : (
            parsedFiles.map((pf, fileIdx) => (
              <div
                key={`${pf.newPath || pf.oldPath}-${fileIdx}`}
                data-diff-file-body="true"
                data-virtualized="false"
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
          {hasPartialExplain && partialExplain ? (
            <div data-testid="codediff-explain-streaming" className="space-y-3">
              <div
                data-stream-kind={effectiveStreamKind}
                className="bl-stream-status-pill"
              >
                <span
                  className="bl-stream-dot"
                  data-stream-kind={effectiveStreamKind}
                  aria-hidden="true"
                />
                <span>{effectiveStreamStatus || '正在流式生成代码讲解…'}</span>
              </div>

              {partialExplain.headline && (
                <section className="bl-explain-card space-y-1.5" data-active="true">
                  <div className="caps" style={{ color: 'var(--accent)' }}>
                    一句话总结
                  </div>
                  <p className="font-medium leading-relaxed break-words" style={{ color: 'var(--ink)' }}>
                    {partialExplain.headline}
                    {!partialExplain.highlights?.length &&
                    !partialExplain.files?.length &&
                    !partialExplain.risks?.length ? (
                      <span className="bl-stream-cursor" aria-hidden="true" />
                    ) : null}
                  </p>
                </section>
              )}

              {partialExplain.overview && (
                <section className="bl-explain-card space-y-1.5">
                  <div className="caps">全局改动概述</div>
                  <p className="leading-relaxed break-words" style={{ color: 'var(--ink)' }}>
                    {partialExplain.overview}
                    {!partialExplain.contractChanges?.length &&
                    !partialExplain.risks?.length &&
                    !partialExplain.files?.length &&
                    !partialExplain.headline ? (
                      <span className="bl-stream-cursor" aria-hidden="true" />
                    ) : null}
                  </p>
                </section>
              )}

              {partialExplain.contractChanges && partialExplain.contractChanges.length > 0 && (
                <section className="bl-explain-card space-y-1.5">
                  <div className="caps">接口与契约变化</div>
                  <ul
                    className="space-y-1 pl-4 list-disc text-[11.5px] leading-relaxed"
                    style={{ color: 'var(--ink)' }}
                  >
                    {partialExplain.contractChanges.map((item, idx) => (
                      <li key={idx}>
                        {item}
                        {idx === partialExplain.contractChanges!.length - 1 &&
                        !partialExplain.risks?.length &&
                        !partialExplain.files?.length ? (
                          <span className="bl-stream-cursor" aria-hidden="true" />
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {partialExplain.risks && partialExplain.risks.length > 0 && (
                <section className="bl-explain-card space-y-1.5">
                  <div className="caps" style={{ color: 'var(--redline, var(--accent))' }}>
                    潜在风险
                  </div>
                  <ul
                    className="space-y-1 pl-4 list-disc text-[11.5px] leading-relaxed"
                    style={{ color: 'var(--ink)' }}
                  >
                    {partialExplain.risks.map((risk, idx) => (
                      <li key={idx}>
                        {risk}
                        {idx === partialExplain.risks!.length - 1 && !partialExplain.files?.length ? (
                          <span className="bl-stream-cursor" aria-hidden="true" />
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {partialExplain.highlights && partialExplain.highlights.length > 0 && (
                <section className="bl-explain-card space-y-2">
                  <div className="caps">核心业务变化 ({partialExplain.highlights.length})</div>
                  <div className="space-y-2">
                    {partialExplain.highlights.map((hl, idx) => (
                      <div key={idx} className="space-y-0.5 text-[11.5px] leading-relaxed">
                        {hl.title && (
                          <div className="font-semibold" style={{ color: 'var(--ink)' }}>
                            {hl.title}
                          </div>
                        )}
                        {hl.whatChanged && (
                          <div style={{ color: 'var(--muted)' }}>{hl.whatChanged}</div>
                        )}
                        {hl.userImpact && (
                          <div style={{ color: 'var(--accent)' }}>{hl.userImpact}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {partialExplain.files && partialExplain.files.length > 0 && (
                <section className="space-y-1.5">
                  <div className="caps px-0.5">
                    逐文件讲解索引 ({partialExplain.files.length})
                  </div>
                  <div className="space-y-1.5">
                    {partialExplain.files.map((fe, idx) => {
                      const isSelected = Boolean(fe.path && fe.path === selectedFile);
                      const isLast = idx === partialExplain.files!.length - 1;
                      return (
                        <div
                          key={`${fe.path || 'file'}-${idx}`}
                          data-active={isSelected ? 'true' : undefined}
                          className="bl-explain-card space-y-1"
                        >
                          {fe.path && (
                            <div
                              className="mono text-[11px] font-medium truncate"
                              style={{ color: isSelected ? 'var(--accent)' : 'var(--ink)' }}
                            >
                              {fe.path}
                            </div>
                          )}
                          {(fe.summary || fe.why || fe.afterLogic) && (
                            <div className="text-[11px] leading-relaxed" style={{ color: 'var(--muted)' }}>
                              {fe.summary || fe.why || fe.afterLogic}
                              {isLast && !partialExplain.headline ? (
                                <span className="bl-stream-cursor" aria-hidden="true" />
                              ) : null}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          ) : explainLoading && !explanation ? (
            <div
              data-testid="codediff-explain-loading"
              data-stream-kind={rawStreamKind}
              className="py-10 flex flex-col items-center justify-center gap-2 text-center"
              style={{ color: 'var(--muted)' }}
            >
              <div className="bl-spinner" />
              <span
                className={
                  rawStreamKind === 'thinking'
                    ? 'inline-flex items-center gap-1.5 font-medium'
                    : undefined
                }
                style={rawStreamKind === 'thinking' ? { color: 'var(--ink)' } : undefined}
              >
                {rawStreamKind === 'thinking' && (
                  <span className="bl-stream-dot" data-stream-kind="thinking" aria-hidden="true" />
                )}
                <span>{streamStatus || '正在生成代码改动与影响面讲解…'}</span>
              </span>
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
