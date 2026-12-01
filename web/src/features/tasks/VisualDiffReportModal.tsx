import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  HardDrive,
  Image,
  Layers,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { api } from '../../api';
import { isAbortError } from '../../api/client';
import { useTaskStore, useUiStore, type VisualDiffReportModalRequest } from '../../stores';
import type {
  AiPreloadStatusResponse,
  SpotlightBatchItemInput,
  SpotlightElementSnapshot,
  VisualDiffReportRequest,
  VisualDiffReportResponse,
} from '../../types';
import { Modal } from '../../ui/Modal';
import { copyText } from '../../ui/clipboard';

export interface VisualDiffReportModalProps {
  open: boolean;
  request: VisualDiffReportModalRequest | null;
  onClose: () => void;
}

type ExportAction = 'download' | 'preview' | 'save';

const PRELOAD_POLL_MS = 2000;
const PREVIEW_BLOB_REVOKE_MS = 60_000;
const VALID_ROUTE_RE = /^(?!\/\/)[^\\\x00-\x20]+$/;
const PROTOCOL_PREFIX_RE = /^[a-z][a-z\d+.-]*:/i;

function sanitizeRoute(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  if (!VALID_ROUTE_RE.test(trimmed) || PROTOCOL_PREFIX_RE.test(trimmed)) return undefined;
  return trimmed;
}

function sanitizeViewport(
  vp?: { width: number; height: number },
): { width: number; height: number } | undefined {
  if (!vp) return undefined;
  const width = Math.round(vp.width);
  const height = Math.round(vp.height);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 100 ||
    width > 4096 ||
    height < 100 ||
    height > 4096
  ) {
    return undefined;
  }
  return { width, height };
}

function sanitizeDomViewport(
  dv?: { width: number; height: number; scrollHeight?: number },
): { width: number; height: number; scrollHeight?: number } | undefined {
  const base = sanitizeViewport(dv);
  if (!base) return undefined;
  const sh = dv?.scrollHeight !== undefined ? Math.round(dv.scrollHeight) : undefined;
  const validSh = sh !== undefined && Number.isFinite(sh) && sh > 0 ? sh : undefined;
  return validSh !== undefined ? { ...base, scrollHeight: validSh } : base;
}

function sanitizeElementSnapshot(
  el?: SpotlightElementSnapshot | null,
): SpotlightElementSnapshot | null | undefined {
  if (el === null || el === undefined) return el;
  const next: SpotlightElementSnapshot = { ...el };
  if (next.w !== undefined && !(Number.isFinite(next.w) && next.w > 0)) {
    delete next.w;
  }
  if (next.h !== undefined && !(Number.isFinite(next.h) && next.h > 0)) {
    delete next.h;
  }
  return next;
}

function sanitizeSpots(spots?: SpotlightBatchItemInput[]): SpotlightBatchItemInput[] | undefined {
  if (!spots || spots.length === 0) return undefined;
  const seen = new Set<number>();
  const cleaned: SpotlightBatchItemInput[] = [];
  for (const spot of spots) {
    const spotId = Math.round(spot.spotId);
    if (!Number.isFinite(spotId) || spotId <= 0 || seen.has(spotId)) continue;
    seen.add(spotId);
    cleaned.push({
      spotId,
      kind: spot.kind,
      label: spot.label,
      ...(spot.elementA !== undefined ? { elementA: sanitizeElementSnapshot(spot.elementA) } : {}),
      ...(spot.elementB !== undefined ? { elementB: sanitizeElementSnapshot(spot.elementB) } : {}),
    });
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

export function buildVisualDiffReportApiPayload(
  req: VisualDiffReportModalRequest,
  opts: { enrichWithAi: boolean; saveArtifact: boolean },
): VisualDiffReportRequest {
  const route = sanitizeRoute(req.route);
  const viewport = sanitizeViewport(req.viewport);
  const domViewport = sanitizeDomViewport(req.domViewport);
  const spots = sanitizeSpots(req.spots);
  return {
    baseRef: req.baseRef,
    targetRef: req.targetRef,
    ...(route !== undefined ? { route } : {}),
    ...(viewport !== undefined ? { viewport } : {}),
    ...(req.annotationCacheKey ? { annotationCacheKey: req.annotationCacheKey } : {}),
    ...(spots !== undefined ? { spots } : {}),
    ...(domViewport !== undefined ? { domViewport } : {}),
    ...(req.includeScreenshots !== undefined ? { includeScreenshots: req.includeScreenshots } : {}),
    enrichWithAi: opts.enrichWithAi,
    saveArtifact: opts.saveArtifact,
  };
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, '')} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2).replace(/\.?0+$/, '')} MB`;
}

export const VisualDiffReportModal: React.FC<VisualDiffReportModalProps> = ({
  open,
  request,
  onClose,
}) => {
  const pushToast = useUiStore((s) => s.pushToast);

  const [preloadStatus, setPreloadStatus] = useState<AiPreloadStatusResponse | null>(null);
  const [preloadLoading, setPreloadLoading] = useState(false);
  const [enrichWithAi, setEnrichWithAi] = useState(false);
  const [busyAction, setBusyAction] = useState<ExportAction | null>(null);
  const [result, setResult] = useState<VisualDiffReportResponse | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requestRef = useRef<VisualDiffReportModalRequest | null>(request);
  requestRef.current = request;
  const lastActionRef = useRef<ExportAction>('download');
  const exportAbortRef = useRef<AbortController | null>(null);
  const previewBlobsRef = useRef<Array<{ url: string; timer: number }>>([]);
  const copyTimerRef = useRef<number | null>(null);

  const requestKey = useMemo(() => {
    if (!request) return '';
    return JSON.stringify([
      request.baseRef,
      request.targetRef,
      request.route ?? '',
      request.viewport?.width ?? 0,
      request.viewport?.height ?? 0,
      request.annotationCacheKey ?? '',
      request.spots?.length ?? 0,
      request.spots?.map((s) => `${s.spotId}:${s.kind}`).join(',') ?? '',
      request.source ?? '',
      request.regionCount ?? 0,
      request.regionAiReadyCount ?? 0,
      request.isPureCode ? 1 : 0,
    ]);
  }, [request]);

  // 卸载时清理所有挂起的导出请求、预览 Blob URL 与复制状态定时器
  useEffect(() => {
    return () => {
      exportAbortRef.current?.abort();
      exportAbortRef.current = null;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      for (const entry of previewBlobsRef.current) {
        window.clearTimeout(entry.timer);
        URL.revokeObjectURL(entry.url);
      }
      previewBlobsRef.current = [];
    };
  }, []);

  // 打开或上下文变化时重置状态并查询 AI 预热就绪度（in-flight 时每 2s 轻轮询）
  useEffect(() => {
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
    setBusyAction(null);
    setResult(null);
    setSavedPath(null);
    setCopiedPath(false);
    setError(null);
    setEnrichWithAi(false);

    if (!open || !requestKey || !requestRef.current) {
      setPreloadStatus(null);
      setPreloadLoading(false);
      return;
    }

    let disposed = false;
    let pollTimer: number | null = null;
    let activeController: AbortController | null = null;

    const activeReq = requestRef.current;
    const cleanRoute = sanitizeRoute(activeReq.route) ?? '/';
    const cleanSpots = sanitizeSpots(activeReq.spots);

    const pollStatus = async (isInitial: boolean) => {
      if (disposed) return;
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      if (isInitial) setPreloadLoading(true);
      try {
        const status = await api.getAiPreloadStatus(
          {
            baseRef: activeReq.baseRef,
            targetRef: activeReq.targetRef,
            route: cleanRoute,
            ...(cleanSpots ? { spots: cleanSpots } : {}),
          },
          controller.signal,
        );
        if (disposed || controller.signal.aborted) return;
        setPreloadStatus(status);
        setPreloadLoading(false);
        const stillInFlight = status.diffExplain === 'in-flight' || status.spotlight.inFlight;
        if (stillInFlight) {
          pollTimer = window.setTimeout(() => {
            void pollStatus(false);
          }, PRELOAD_POLL_MS);
        }
      } catch (err) {
        if (disposed || controller.signal.aborted || isAbortError(err)) return;
        setPreloadLoading(false);
      }
    };

    void pollStatus(true);

    return () => {
      disposed = true;
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
      }
      activeController?.abort();
    };
  }, [open, requestKey]);

  const displayRoute = sanitizeRoute(request?.route) ?? '/';
  const validViewport = sanitizeViewport(request?.viewport);
  const spotTotal = preloadStatus?.spotlight.total || request?.spots?.length || 0;
  const spotCached = Math.min(spotTotal, preloadStatus?.spotlight.cached ?? 0);
  const inFlight = Boolean(
    preloadStatus && (preloadStatus.diffExplain === 'in-flight' || preloadStatus.spotlight.inFlight),
  );
  const aiUnavailable = Boolean(
    preloadStatus && !preloadStatus.aiConfigured && !preloadStatus.spotlightAiConfigured,
  );
  const hasAnnotationCache = Boolean(request?.annotationCacheKey);
  const regionCount = request?.regionCount ?? 0;
  const regionAiReadyCount = Math.min(regionCount, request?.regionAiReadyCount ?? 0);
  const isPureCodeMode = Boolean(request?.isPureCode || (spotTotal === 0 && !hasAnnotationCache));

  const allSpotsAiReady =
    spotTotal > 0
      ? spotCached >= spotTotal
      : hasAnnotationCache
        ? regionCount === 0 || regionAiReadyCount >= regionCount
        : true;
  const diffExplainReady = preloadStatus?.diffExplain === 'cached';
  const allAiReady = Boolean(
    preloadStatus && !aiUnavailable && !inFlight && diffExplainReady && allSpotsAiReady,
  );

  const handleToggleEnrich = () => {
    if (busyAction || aiUnavailable) return;
    setEnrichWithAi((prev) => !prev);
    // 切换配置后清空旧报告缓存，避免把旧配置生成的 HTML 当作新配置复用
    setResult(null);
    setSavedPath(null);
    setError(null);
  };

  const triggerHtmlDownload = useCallback(
    (res: VisualDiffReportResponse) => {
      const blob = new Blob([res.html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = res.filename;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      pushToast({
        tone: 'success',
        title: '已下载差异可视化 HTML',
        detail: `${res.filename}（${formatByteSize(res.byteLength)}）`,
        durationMs: 4500,
      });
    },
    [pushToast],
  );

  const triggerHtmlPreview = useCallback(
    (res: VisualDiffReportResponse) => {
      const blob = new Blob([res.html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const opened = window.open(url, '_blank', 'noopener,noreferrer');
      const timer = window.setTimeout(() => {
        URL.revokeObjectURL(url);
        previewBlobsRef.current = previewBlobsRef.current.filter((item) => item.url !== url);
      }, PREVIEW_BLOB_REVOKE_MS);
      previewBlobsRef.current.push({ url, timer });
      if (opened === null) {
        pushToast({
          tone: 'warning',
          title: '新标签页可能被浏览器拦截',
          detail: '请允许弹出窗口，或直接点击「下载 .html」在本地打开。',
          durationMs: 5000,
        });
      }
    },
    [pushToast],
  );

  const runAction = useCallback(
    async (action: ExportAction) => {
      const activeReq = requestRef.current;
      if (!activeReq || busyAction) return;
      lastActionRef.current = action;
      setError(null);

      // 已有当前配置下的内存结果：下载与预览零等待直接复用；已落盘时保存直接提示
      if (result) {
        if (action === 'download') {
          triggerHtmlDownload(result);
          return;
        }
        if (action === 'preview') {
          triggerHtmlPreview(result);
          return;
        }
        if (action === 'save' && savedPath) {
          pushToast({
            tone: 'success',
            title: '报告已保存至本地',
            detail: `文件位置：${savedPath}`,
            durationMs: 5000,
          });
          return;
        }
      }

      exportAbortRef.current?.abort();
      const controller = new AbortController();
      exportAbortRef.current = controller;
      setBusyAction(action);

      try {
        const payload = buildVisualDiffReportApiPayload(activeReq, {
          enrichWithAi,
          saveArtifact: action === 'save',
        });
        const res = await api.exportVisualDiffHtml(payload, controller.signal);
        if (controller.signal.aborted) return;

        setResult(res);
        if (res.savedPath) {
          setSavedPath(res.savedPath);
        }

        if (action === 'download') {
          triggerHtmlDownload(res);
        } else if (action === 'preview') {
          triggerHtmlPreview(res);
        } else {
          pushToast({
            tone: 'success',
            title: '已保存差异可视化 HTML 到本地',
            detail: res.savedPath ? `文件位置：${res.savedPath}` : `已保存 ${res.filename}`,
            durationMs: 6000,
          });
        }
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err)) return;
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
      } finally {
        if (exportAbortRef.current === controller) {
          exportAbortRef.current = null;
        }
        setBusyAction(null);
      }
    },
    [busyAction, enrichWithAi, pushToast, result, savedPath, triggerHtmlDownload, triggerHtmlPreview],
  );

  const handleCopySavedPath = async () => {
    if (!savedPath) return;
    const ok = await copyText(savedPath);
    if (ok) {
      setCopiedPath(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedPath(false), 2000);
      pushToast({
        tone: 'success',
        title: '已复制本地报告路径',
        detail: savedPath,
        durationMs: 3000,
      });
    } else {
      pushToast({
        tone: 'warning',
        title: '复制路径失败',
        detail: '当前环境不支持自动写入剪贴板，请手动选中路径复制。',
        durationMs: 4000,
      });
    }
  };

  // 计算预热就绪卡主文案与辅文案
  const readinessContent = useMemo(() => {
    if (isPureCodeMode) {
      let detail = '正在检查分支 AI 摘要预热状态…';
      if (!preloadLoading) {
        if (aiUnavailable) {
          detail = '未配置 AI 模型，将使用本地差异分析秒级导出。';
        } else if (diffExplainReady) {
          detail = '分支代码 AI 摘要已就绪，预计 1 秒内秒出。';
        } else if (preloadStatus?.diffExplain === 'in-flight') {
          detail = '分支代码 AI 摘要后台预热中，可随时先导出本地摘要或稍等片刻。';
        } else {
          detail = '默认使用本地文件改动摘要秒出，也可开启下方开关实时补全 AI 摘要。';
        }
      }
      return {
        tone: diffExplainReady ? ('ready' as const) : ('default' as const),
        headline: '当前分支偏代码改动，将自动折叠界面对比舞台并生成精简代码差异报告',
        detail,
        progressPct: null as number | null,
      };
    }

    if (hasAnnotationCache && spotTotal === 0) {
      const detailParts: string[] = [];
      if (regionCount > 0) {
        detailParts.push(
          regionAiReadyCount > 0
            ? `其中 ${regionAiReadyCount}/${regionCount} 处区域已含 AI 解读`
            : `共 ${regionCount} 处批注区域将直接写入报告`,
        );
      }
      if (aiUnavailable) {
        detailParts.push('未配置 AI 模型，将使用本地差异分析秒级导出');
      } else if (diffExplainReady) {
        detailParts.push('分支整体 AI 摘要已就绪');
      } else if (preloadStatus?.diffExplain === 'in-flight') {
        detailParts.push('分支整体 AI 摘要后台预热中');
      }
      return {
        tone: 'ready' as const,
        headline: `已复用红框批注缓存（${regionCount} 处区域），预计 1 秒内秒出`,
        detail: detailParts.join(' · ') || '整页截图与红框坐标已缓存，无需重新截图。',
        progressPct: regionCount > 0 ? Math.round((regionAiReadyCount / regionCount) * 100) : 100,
      };
    }

    // 实时对比带 spots
    const pct = spotTotal > 0 ? Math.round((spotCached / spotTotal) * 100) : 0;
    if (aiUnavailable) {
      return {
        tone: 'default' as const,
        headline: `识别到 ${spotTotal} 处视觉差异，预计 1–2 秒导出`,
        detail: '未配置 AI 模型，将使用本地差异分析秒级导出。',
        progressPct: null as number | null,
      };
    }
    if (spotTotal > 0 && spotCached >= spotTotal) {
      return {
        tone: 'ready' as const,
        headline: `识别到 ${spotTotal} 处视觉差异，其中 ${spotCached} 处 AI 解读已就绪，预计 1–2 秒导出`,
        detail: diffExplainReady
          ? '全部红框解读与分支整体摘要均已缓存，导出无需等待模型响应。'
          : inFlight
            ? '红框解读已全部就绪，分支整体摘要仍在后台预热中…'
            : '全部红框解读已就绪，直接点击导出即可秒级打包。',
        progressPct: 100,
      };
    }
    return {
      tone: inFlight ? ('accent' as const) : ('default' as const),
      headline: `识别到 ${spotTotal} 处视觉差异，其中 ${spotCached}/${spotTotal} 处已就绪`,
      detail: preloadLoading
        ? '正在检查后台 AI 预热进度…'
        : inFlight
          ? '后台正在持续预热其余红框解读，可直接秒出（未就绪项自动用本地结构化分析兜底）。'
          : '未就绪项将默认使用本地差异分析秒出；如需全部由 AI 解读，可开启下方补全开关。',
      progressPct: pct,
    };
  }, [
    aiUnavailable,
    diffExplainReady,
    hasAnnotationCache,
    inFlight,
    isPureCodeMode,
    preloadLoading,
    preloadStatus?.diffExplain,
    regionAiReadyCount,
    regionCount,
    spotCached,
    spotTotal,
  ]);

  const enrichDescription = useMemo(() => {
    if (aiUnavailable) {
      return '未配置 AI 模型，将使用本地差异分析秒级导出';
    }
    if (allAiReady) {
      return '全部 AI 解读已就绪，无需额外等待';
    }
    if (enrichWithAi) {
      return '导出前将实时调用 AI 补全缺失的红框与分支摘要，耗时约 5–15 秒';
    }
    return '默认关闭以保证秒级导出；未就绪红框将先使用本地结构化差异解读';
  }, [aiUnavailable, allAiReady, enrichWithAi]);

  const footer = (
    <div className="w-full flex items-center justify-between gap-2.5 flex-wrap">
      <button type="button" onClick={onClose} className="sheet-btn text-xs">
        关闭
      </button>
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          data-testid="visual-report-save-btn"
          disabled={!request || Boolean(busyAction)}
          onClick={() => void runAction('save')}
          className="sheet-btn text-xs disabled:opacity-40"
        >
          <HardDrive size={12} />
          <span>{busyAction === 'save' ? '保存中…' : '保存到本地'}</span>
        </button>
        <button
          type="button"
          data-testid="visual-report-preview-btn"
          disabled={!request || Boolean(busyAction)}
          onClick={() => void runAction('preview')}
          className="sheet-btn text-xs disabled:opacity-40"
        >
          <ExternalLink size={12} />
          <span>{busyAction === 'preview' ? '生成中…' : '新标签页预览'}</span>
        </button>
        <button
          type="button"
          data-testid="visual-report-download-btn"
          disabled={!request || Boolean(busyAction)}
          onClick={() => void runAction('download')}
          className="sheet-btn sheet-btn-primary text-xs disabled:opacity-40"
        >
          <Download size={12} />
          <span>{busyAction === 'download' ? '导出中…' : '下载 .html'}</span>
        </button>
      </div>
    </div>
  );

  return (
    <Modal
      open={open}
      title="导出差异可视化 HTML"
      onClose={onClose}
      maxWidthClass="max-w-xl"
      headerExtra={
        <span className="bl-task-badge shrink-0" data-tone="info">
          离线交互报告
        </span>
      }
      footer={footer}
    >
      <div className="space-y-3.5 text-xs" data-testid="visual-diff-report-modal">
        {/* 1. 上下文摘要条 */}
        {request && (
          <div className="bl-vreport-card p-3 space-y-2" data-testid="visual-report-context">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 min-w-0 mono text-[12px] font-semibold" style={{ color: 'var(--ink)' }}>
                <span className="truncate">{request.baseRef}</span>
                <span style={{ color: 'var(--accent)' }}>⇄</span>
                <span className="truncate">{request.targetRef}</span>
              </div>
              {request.source && (
                <span className="caps shrink-0">
                  {request.source === 'annotate' ? '红框批注' : '实时对比'}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="bl-vreport-pill mono" title={displayRoute}>
                <span style={{ color: 'var(--faint)' }}>路由</span>
                <span className="truncate" style={{ color: 'var(--ink)' }}>
                  {displayRoute}
                </span>
              </span>
              <span className="bl-vreport-pill mono">
                <span style={{ color: 'var(--faint)' }}>视口</span>
                <span style={{ color: 'var(--ink)' }}>
                  {validViewport
                    ? `${validViewport.width} × ${validViewport.height}`
                    : '1280 × 800（默认）'}
                </span>
              </span>
            </div>
          </div>
        )}

        {/* 2. 差异与 AI 预热进度卡 */}
        <div
          role="status"
          data-testid="visual-report-readiness"
          data-tone={readinessContent.tone}
          className="bl-vreport-card p-3.5 space-y-2"
        >
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex items-start gap-2 min-w-0">
              {inFlight ? (
                <span className="bl-stream-dot mt-1 shrink-0" aria-hidden="true" />
              ) : readinessContent.tone === 'ready' ? (
                <Check size={14} className="mt-0.5 shrink-0" style={{ color: 'var(--diff-add-ink)' }} />
              ) : (
                <Sparkles size={14} className="mt-0.5 shrink-0" style={{ color: 'var(--accent)' }} />
              )}
              <div className="space-y-1 min-w-0">
                <div className="text-[12.5px] font-semibold leading-snug" style={{ color: 'var(--ink)' }}>
                  {readinessContent.headline}
                </div>
                <p className="text-[11.5px] leading-relaxed m-0" style={{ color: 'var(--muted)' }}>
                  {readinessContent.detail}
                </p>
              </div>
            </div>
          </div>

          {readinessContent.progressPct !== null && (
            <div className="bl-vreport-progress-track" aria-hidden="true">
              <div
                className="bl-vreport-progress-bar"
                data-complete={readinessContent.progressPct >= 100 ? 'true' : undefined}
                style={{ width: `${Math.max(0, Math.min(100, readinessContent.progressPct))}%` }}
              />
            </div>
          )}
        </div>

        {/* 3. 可选 AI 补全开关（默认关闭保秒级导出） */}
        <div className="bl-vreport-card p-3.5 flex items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="text-[12.5px] font-medium leading-snug" style={{ color: 'var(--ink)' }}>
              导出前用 AI 补全尚未解读的红框
            </div>
            <p className="text-[11.5px] leading-relaxed m-0" style={{ color: 'var(--muted)' }}>
              {enrichDescription}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={enrichWithAi}
            aria-label="导出前用 AI 补全尚未解读的红框"
            data-testid="visual-report-enrich-toggle"
            disabled={Boolean(busyAction) || aiUnavailable}
            onClick={handleToggleEnrich}
            className="bl-vreport-switch mt-0.5"
          >
            <span className="bl-vreport-switch-thumb" aria-hidden="true" />
          </button>
        </div>

        {/* 4. 生成中进度提示 */}
        {busyAction && (
          <div
            role="status"
            data-testid="visual-report-generating"
            className="bl-vreport-card p-3 flex items-center gap-2.5"
            data-tone="accent"
          >
            <div className="bl-spinner shrink-0" style={{ width: 16, height: 16 }} />
            <div className="min-w-0">
              <div className="text-[12px] font-medium" style={{ color: 'var(--ink)' }}>
                {enrichWithAi
                  ? '正在调用 AI 补全缺失解读并打包离线 HTML 报告…'
                  : '正在打包单文件离线差异可视化 HTML 报告…'}
              </div>
              <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
                {enrichWithAi
                  ? '正在补全未缓存的红框与分支总结，请稍候片刻'
                  : '复用本地缓存与实时差异坐标，通常 1–2 秒即可完成'}
              </div>
            </div>
          </div>
        )}

        {/* 5. 错误条与重试 */}
        {error && !busyAction && (
          <div
            role="alert"
            data-testid="visual-report-error"
            className="p-3 rounded-lg flex items-center justify-between gap-3"
            style={{
              background: 'var(--redline-soft, var(--accent-soft))',
              border: '1px solid var(--redline, var(--accent))',
              color: 'var(--redline, var(--accent))',
            }}
          >
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle size={14} className="shrink-0 mt-0.5" />
              <span className="break-words">{error}</span>
            </div>
            <button
              type="button"
              data-testid="visual-report-retry-btn"
              onClick={() => void runAction(lastActionRef.current)}
              className="sheet-btn text-xs shrink-0"
            >
              <RefreshCw size={12} />
              <span>重试</span>
            </button>
          </div>
        )}

        {/* 6. 生成结果卡 */}
        {result && !busyAction && (
          <div
            data-testid="visual-report-result"
            data-tone="ready"
            className="bl-vreport-card p-3.5 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 min-w-0">
                <FileCode2 size={14} className="shrink-0" style={{ color: 'var(--diff-add-ink)' }} />
                <span
                  className="mono text-[12px] font-semibold truncate"
                  style={{ color: 'var(--ink)' }}
                  title={result.filename}
                >
                  {result.filename}
                </span>
              </div>
              <span className="bl-task-badge mono shrink-0" data-tone="success">
                {formatByteSize(result.byteLength)}
              </span>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <span className="bl-vreport-pill mono">
                <Layers size={11} />
                <span>
                  {result.meta.spotCount} 处差异 · {result.meta.aiExplainedSpotCount} 处 AI 解读
                </span>
              </span>
              <span className="bl-vreport-pill mono">
                <Image size={11} />
                <span>
                  {result.meta.hasScreenshots
                    ? result.meta.hasPixelDiff
                      ? '含整页截图与热图'
                      : '含整页截图'
                    : '精简代码视图（无截图）'}
                </span>
              </span>
              <span className="bl-vreport-pill mono">
                <span>{result.meta.changedFilesCount} 个改动文件</span>
              </span>
            </div>

            {savedPath && (
              <div
                role="status"
                data-testid="visual-report-saved-path"
                className="p-2.5 rounded-lg flex items-center justify-between gap-2 text-[11px]"
                style={{
                  background: 'var(--bg)',
                  border: '1px solid var(--hair-strong)',
                  color: 'var(--ink)',
                }}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <Check size={13} className="shrink-0" style={{ color: 'var(--diff-add-ink)' }} />
                  <span className="mono break-all select-all">{savedPath}</span>
                </div>
                <button
                  type="button"
                  data-testid="visual-report-copy-path-btn"
                  onClick={() => void handleCopySavedPath()}
                  className="sheet-btn text-[11px] shrink-0"
                  style={{ height: 24, padding: '0 8px' }}
                >
                  {copiedPath ? <Check size={11} /> : <Copy size={11} />}
                  <span>{copiedPath ? '已复制' : '复制路径'}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};

/**
 * 全局差异可视化 HTML 导出弹窗宿主（挂载于 App 根节点，按需 React.lazy 拆包）
 */
export const VisualDiffReportModalHost: React.FC = () => {
  const visualReportRequest = useTaskStore((s) => s.visualReportRequest);
  const closeVisualReport = useTaskStore((s) => s.closeVisualReport);
  return (
    <VisualDiffReportModal
      open={!!visualReportRequest}
      request={visualReportRequest}
      onClose={closeVisualReport}
    />
  );
};
