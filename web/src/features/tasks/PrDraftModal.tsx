import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  HardDrive,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { api, resolveApiUrl } from '../../api';
import { isAbortError } from '../../api/client';
import { useTaskStore, useUiStore } from '../../stores';
import type {
  DiffExplanationResult,
  FileCategory,
  PrDraftAsset,
  PrDraftRequest,
  PrDraftResult,
} from '../../types';
import { Modal } from '../../ui/Modal';
import { copyText } from '../../ui/clipboard';
import { parsePartialDiffExplain } from '../compare/lib/partialJsonExplain';
import { classifyStreamStatus } from '../compare/lib/streamStatus';
import { SafeMarkdown } from './SafeMarkdown';

export interface PrDraftModalProps {
  open: boolean;
  request: PrDraftRequest | null;
  onClose: () => void;
}

type DraftTab = 'edit' | 'preview';

const ASSET_KIND_LABELS: Record<PrDraftAsset['kind'], string> = {
  annotated: '红框标注',
  diff: '像素差异',
  base: '改前原版',
  target: '改后新版',
};

const FILE_CATEGORY_LABELS: Record<FileCategory, string> = {
  frontend: '前端',
  backend: '后端',
  config: '配置',
  test: '测试',
  other: '其他',
};

const SAFE_ASSET_URL_RE = /^\/api\/assets\/(?:[\w-]+\/)*[\w-]+\.png$/;

function isSafeAssetUrl(url: string): boolean {
  return SAFE_ASSET_URL_RE.test(url) || url.startsWith('data:image/png;base64,');
}

function syncHeadingWithTitle(markdown: string, nextTitle: string): string {
  const cleanTitle = nextTitle.replace(/[\r\n]+/g, ' ').trim();
  if (!cleanTitle || !markdown.startsWith('# ')) return markdown;
  const nl = markdown.indexOf('\n');
  return nl === -1 ? `# ${cleanTitle}` : `# ${cleanTitle}${markdown.slice(nl)}`;
}

function composeExportMarkdown(title: string, markdown: string): string {
  const cleanTitle = title.replace(/[\r\n]+/g, ' ').trim();
  if (!cleanTitle || markdown.trimStart().startsWith('# ')) return markdown;
  return `# ${cleanTitle}\n\n${markdown}`;
}

function buildDownloadFilename(result: PrDraftResult | null): string {
  const raw = result?.taskId || result?.targetRef || 'draft';
  const slug =
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'draft';
  return `pr-draft-${slug}.md`;
}

function isDraftAiPending(res: PrDraftResult | null): boolean {
  if (!res) return false;
  return (
    res.aiPending === true ||
    res.aiExplainStatus === 'pending' ||
    res.aiExplainStatus === 'in-flight'
  );
}

function mergeDiffExplainIntoDraft(
  base: PrDraftResult,
  diffExplain: DiffExplanationResult,
): PrDraftResult {
  const overview = diffExplain.plainSummary?.headline?.trim() || diffExplain.overview?.trim() || '';
  if (!overview) {
    return { ...base, aiPending: false, aiExplainStatus: 'ready', diffExplain };
  }
  const extraLines: string[] = ['', '### AI 变更摘要', '', overview];
  if (diffExplain.contractChanges.length > 0 || diffExplain.risks.length > 0) {
    extraLines.push('', '## 关键代码与契约变化', '');
    for (const c of diffExplain.contractChanges) extraLines.push(`- 契约变化：${c}`);
    for (const r of diffExplain.risks) extraLines.push(`- 风险：${r}`);
  }
  const insertAnchor = base.markdown.indexOf('\n## 改动文件清单');
  const nextMarkdown =
    insertAnchor >= 0
      ? `${base.markdown.slice(0, insertAnchor)}${extraLines.join('\n')}${base.markdown.slice(insertAnchor)}`
      : `${base.markdown}\n${extraLines.join('\n')}`;
  return {
    ...base,
    markdown: nextMarkdown,
    aiPending: false,
    aiExplainStatus: 'ready',
    diffExplain,
  };
}

export const PrDraftModal: React.FC<PrDraftModalProps> = ({ open, request, onClose }) => {
  const pushToast = useUiStore((s) => s.pushToast);

  const [tab, setTab] = useState<DraftTab>('edit');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PrDraftResult | null>(null);
  const [title, setTitle] = useState('');
  const [markdown, setMarkdown] = useState('');
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [aiEnriching, setAiEnriching] = useState(false);
  const [aiEnrichStatus, setAiEnrichStatus] = useState<string | null>(null);
  const [aiPreviewSnippet, setAiPreviewSnippet] = useState<string | null>(null);
  const [aiEnrichCompleted, setAiEnrichCompleted] = useState(false);
  const [pendingEnhancedDraft, setPendingEnhancedDraft] = useState<PrDraftResult | null>(null);

  const reqSeqRef = useRef(0);
  const requestRef = useRef<PrDraftRequest | null>(request);
  requestRef.current = request;
  const userEditedRef = useRef(false);
  const aiEnrichAbortRef = useRef<AbortController | null>(null);

  const abortAiEnrich = useCallback(() => {
    if (aiEnrichAbortRef.current) {
      aiEnrichAbortRef.current.abort();
      aiEnrichAbortRef.current = null;
    }
  }, []);

  useEffect(() => () => abortAiEnrich(), [abortAiEnrich]);

  const requestKey = request
    ? JSON.stringify([
        request.taskId ?? '',
        request.baseRef ?? '',
        request.targetRef ?? '',
        request.annotationCacheKey ?? '',
        request.includeDiffExplain ?? true,
      ])
    : '';

  const startBackgroundAiEnrich = useCallback(
    async (baseDraft: PrDraftResult, activeReq: PrDraftRequest, seq: number) => {
      if (!baseDraft.baseRef || !baseDraft.targetRef) return;
      abortAiEnrich();
      const controller = new AbortController();
      aiEnrichAbortRef.current = controller;

      setAiEnriching(true);
      setAiEnrichCompleted(false);
      setPendingEnhancedDraft(null);
      setAiPreviewSnippet(null);
      setAiEnrichStatus('基础 PR 描述已就绪，正在后台补充 AI 摘要…');

      let rawBuffer = '';
      try {
        const diffExplain = await api.streamBranchDiffExplain(
          {
            baseRef: baseDraft.baseRef,
            targetRef: baseDraft.targetRef,
          },
          {
            onStatus: (message) => {
              if (seq !== reqSeqRef.current || controller.signal.aborted) return;
              setAiEnrichStatus(`基础 PR 描述已就绪，${message}`);
            },
            onDelta: (chunk) => {
              if (seq !== reqSeqRef.current || controller.signal.aborted) return;
              rawBuffer += chunk;
              const partial = parsePartialDiffExplain(rawBuffer);
              const snippet = partial.headline || partial.overview;
              if (snippet) {
                setAiPreviewSnippet(snippet);
              }
            },
          },
          controller.signal,
        );
        if (seq !== reqSeqRef.current || controller.signal.aborted) return;

        let enhanced: PrDraftResult | null = null;
        try {
          const refreshed = await api.generatePrDraft({
            ...activeReq,
            includeDiffExplain: activeReq.includeDiffExplain ?? true,
            saveArtifact: false,
          });
          if (refreshed && !isDraftAiPending(refreshed)) {
            enhanced = refreshed;
          }
        } catch {
          // 若二次拉取失败，回退将已流式完成的 AI 讲解合并进本地草稿
        }

        if (seq !== reqSeqRef.current || controller.signal.aborted) return;
        const nextDraft = enhanced ?? mergeDiffExplainIntoDraft(baseDraft, diffExplain);

        if (userEditedRef.current) {
          setPendingEnhancedDraft(nextDraft);
          setAiEnrichStatus('AI 摘要已生成，点击应用即可合并到草稿');
        } else {
          setResult(nextDraft);
          setTitle(nextDraft.title);
          setMarkdown(nextDraft.markdown);
          setAiEnrichCompleted(true);
          setAiEnrichStatus(null);
        }
        setAiPreviewSnippet(null);
      } catch (err) {
        if (seq !== reqSeqRef.current || controller.signal.aborted || isAbortError(err)) return;
        setAiEnrichStatus(null);
        setAiPreviewSnippet(null);
      } finally {
        if (seq === reqSeqRef.current && !controller.signal.aborted) {
          setAiEnriching(false);
        }
      }
    },
    [abortAiEnrich],
  );

  const fetchDraft = useCallback(async () => {
    const activeReq = requestRef.current;
    if (!activeReq) return;
    const seq = ++reqSeqRef.current;
    abortAiEnrich();
    userEditedRef.current = false;
    setLoading(true);
    setError(null);
    setSavedPath(null);
    setCopied(false);
    setAiEnriching(false);
    setAiEnrichStatus(null);
    setAiPreviewSnippet(null);
    setAiEnrichCompleted(false);
    setPendingEnhancedDraft(null);
    try {
      const res = await api.generatePrDraft({
        ...activeReq,
        includeDiffExplain: activeReq.includeDiffExplain ?? true,
        saveArtifact: false,
      });
      if (seq !== reqSeqRef.current) return;
      setResult(res);
      setTitle(res.title);
      setMarkdown(res.markdown);
      setSavedPath(res.savedPath ?? null);
      setLoading(false);
      if (isDraftAiPending(res)) {
        void startBackgroundAiEnrich(res, activeReq, seq);
      }
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
      setLoading(false);
    }
  }, [abortAiEnrich, startBackgroundAiEnrich]);

  useEffect(() => {
    if (!open || !requestKey) {
      reqSeqRef.current += 1;
      abortAiEnrich();
      setLoading(false);
      setSaving(false);
      setAiEnriching(false);
      setAiEnrichStatus(null);
      setAiPreviewSnippet(null);
      setAiEnrichCompleted(false);
      setPendingEnhancedDraft(null);
      return;
    }
    setTab('edit');
    setResult(null);
    setTitle('');
    setMarkdown('');
    void fetchDraft();
  }, [open, requestKey, fetchDraft, abortAiEnrich]);

  const handleTitleChange = (nextTitle: string) => {
    userEditedRef.current = true;
    setTitle(nextTitle);
    setMarkdown((prev) => syncHeadingWithTitle(prev, nextTitle));
  };

  const handleApplyEnhancedDraft = () => {
    if (!pendingEnhancedDraft) return;
    setResult(pendingEnhancedDraft);
    setTitle(pendingEnhancedDraft.title);
    setMarkdown(pendingEnhancedDraft.markdown);
    setPendingEnhancedDraft(null);
    setAiEnrichStatus(null);
    setAiEnrichCompleted(true);
    userEditedRef.current = false;
  };

  const handleCopyMarkdown = async () => {
    const text = composeExportMarkdown(title, markdown);
    if (!text.trim()) return;
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      pushToast({
        tone: 'success',
        title: '已复制 PR Markdown',
        detail: '可直接粘贴到 GitHub / GitLab PR 描述框。',
        durationMs: 3500,
      });
    } else {
      pushToast({
        tone: 'warning',
        title: '复制失败',
        detail: '当前环境不支持自动写入剪贴板，请手动全选复制。',
        durationMs: 4000,
      });
    }
  };

  const handleSaveArtifact = async () => {
    const activeReq = requestRef.current;
    if (!activeReq || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await api.generatePrDraft({
        ...activeReq,
        includeDiffExplain: activeReq.includeDiffExplain ?? true,
        saveArtifact: true,
      });
      setSavedPath(res.savedPath ?? null);
      if (!result) {
        setResult(res);
        setTitle(res.title);
        setMarkdown(res.markdown);
      }
      pushToast({
        tone: 'success',
        title: '已保存为本地 .md',
        detail: res.savedPath ? `文件位置：${res.savedPath}` : '已保存至本地 PR 产物目录。',
        durationMs: 6000,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushToast({
        tone: 'warning',
        title: '保存本地 .md 失败',
        detail: msg,
        durationMs: 5000,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadMarkdown = () => {
    const text = composeExportMarkdown(title, markdown);
    if (!text.trim()) return;
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = buildDownloadFilename(result);
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const hasContent = !loading && !!result;
  const rawEnrichKind = classifyStreamStatus(aiEnrichStatus);
  const enrichStreamKind =
    aiPreviewSnippet && rawEnrichKind === 'thinking' ? 'streaming' : rawEnrichKind;
  const displayEnrichStatus =
    aiPreviewSnippet && rawEnrichKind === 'thinking'
      ? '基础 PR 描述已就绪，正在实时生成 AI 摘要…'
      : aiEnrichStatus || '基础 PR 描述已就绪，正在后台补充 AI 摘要…';

  const footer = (
    <div className="w-full flex items-center justify-between gap-3 flex-wrap">
      <button type="button" onClick={onClose} className="sheet-btn text-xs">
        关闭
      </button>
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          disabled={!hasContent}
          onClick={() => void handleCopyMarkdown()}
          className="sheet-btn text-xs disabled:opacity-40"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? '已复制' : '复制 Markdown'}</span>
        </button>
        <button
          type="button"
          disabled={!hasContent || saving}
          onClick={() => void handleSaveArtifact()}
          className="sheet-btn text-xs disabled:opacity-40"
        >
          <HardDrive size={12} />
          <span>{saving ? '保存中…' : '保存为本地 .md'}</span>
        </button>
        <button
          type="button"
          disabled={!hasContent}
          onClick={handleDownloadMarkdown}
          className="sheet-btn sheet-btn-primary text-xs disabled:opacity-40"
        >
          <Download size={12} />
          <span>下载 .md</span>
        </button>
      </div>
    </div>
  );

  return (
    <Modal
      open={open}
      title="PR 产物预览与导出"
      onClose={onClose}
      maxWidthClass="max-w-4xl"
      headerExtra={
        result ? (
          <span
            className="mono text-[11px] px-2 py-0.5 rounded truncate"
            style={{ background: 'var(--surface)', color: 'var(--muted)', border: '1px solid var(--hair)' }}
          >
            {result.baseRef} ← {result.targetRef}
          </span>
        ) : undefined
      }
      footer={footer}
    >
      <div className="space-y-4 text-xs" data-pr-draft-modal="true">
        {loading && (
          <div className="py-12 flex flex-col items-center justify-center gap-2.5">
            <div className="bl-spinner" />
            <span style={{ color: 'var(--muted)' }}>正在汇总改动文件、视觉验收与 AI 讲解…</span>
          </div>
        )}

        {error && !loading && (
          <div
            role="alert"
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
              onClick={() => void fetchDraft()}
              className="sheet-btn text-xs shrink-0"
            >
              <RefreshCw size={12} />
              <span>重试</span>
            </button>
          </div>
        )}

        {result && !loading && (
          <>
            {/* REQ-042：非阻塞 AI 摘要后台补齐提示条 */}
            {(aiEnriching || pendingEnhancedDraft || aiEnrichCompleted) && (
              <div
                role="status"
                data-testid="pr-draft-ai-pending-banner"
                data-ai-state={
                  aiEnriching ? 'enriching' : pendingEnhancedDraft ? 'ready-manual' : 'completed'
                }
                data-stream-kind={aiEnriching ? enrichStreamKind : undefined}
                className="p-2.5 rounded-lg flex items-start justify-between gap-3 flex-wrap text-[11.5px]"
                style={
                  aiEnrichCompleted && !aiEnriching && !pendingEnhancedDraft
                    ? {
                        background: 'var(--diff-add-bg)',
                        color: 'var(--diff-add-ink)',
                        border: '1px solid var(--hair)',
                      }
                    : {
                        background: 'color-mix(in srgb, var(--accent-soft) 72%, var(--surface))',
                        color: 'var(--ink)',
                        border: '1px solid color-mix(in srgb, var(--accent) 30%, var(--hair))',
                      }
                }
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex items-center gap-2 font-medium">
                    {aiEnriching ? (
                      <span
                        className="bl-stream-dot"
                        data-stream-kind={enrichStreamKind}
                        aria-hidden="true"
                      />
                    ) : aiEnrichCompleted && !pendingEnhancedDraft ? (
                      <Check size={13} className="shrink-0" />
                    ) : (
                      <Sparkles size={13} style={{ color: 'var(--accent)' }} className="shrink-0" />
                    )}
                    <span>
                      {aiEnriching
                        ? displayEnrichStatus
                        : pendingEnhancedDraft
                          ? 'AI 摘要已就绪（因您已编辑草稿，未自动覆盖）'
                          : '已自动补充完整 AI 摘要与契约变化'}
                    </span>
                  </div>
                  {aiEnriching && aiPreviewSnippet && (
                    <div
                      data-testid="pr-draft-ai-stream-preview"
                      className="text-[11px] leading-relaxed pl-3.5 break-words"
                      style={{ color: 'var(--muted)' }}
                    >
                      {aiPreviewSnippet}
                      <span className="bl-stream-cursor" aria-hidden="true" />
                    </div>
                  )}
                </div>

                {pendingEnhancedDraft && (
                  <button
                    type="button"
                    data-testid="pr-draft-apply-enhanced"
                    onClick={handleApplyEnhancedDraft}
                    className="sheet-btn sheet-btn-primary text-[11px] shrink-0"
                    style={{ height: 26, padding: '0 10px' }}
                  >
                    应用 AI 完整草稿
                  </button>
                )}
              </div>
            )}

            {/* 顶部信息栏：分支方向、改动文件计数与可选验收摘要 */}
            <div
              className="p-3 rounded-lg space-y-2"
              style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap mono text-[11.5px]">
                  <span className="font-semibold" style={{ color: 'var(--ink)' }}>
                    {result.baseRef} ← {result.targetRef}
                  </span>
                  {result.taskId && (
                    <span
                      className="px-1.5 py-0.5 rounded text-[10.5px]"
                      style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                    >
                      任务 #{result.taskId}
                    </span>
                  )}
                </div>
                <span className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
                  {result.changedFiles.length} 个文件
                </span>
              </div>

              {result.verificationSummary && (
                <div
                  className="text-[11.5px] leading-relaxed whitespace-pre-line pt-1.5"
                  style={{ borderTop: '1px dashed var(--hair)', color: 'var(--muted)' }}
                  data-pr-verification-summary="true"
                >
                  {result.verificationSummary}
                </div>
              )}
            </div>

            {/* 保存路径反馈 */}
            {savedPath && (
              <div
                role="status"
                data-pr-saved-path={savedPath}
                className="p-2.5 rounded-lg flex items-center gap-2 text-[11.5px]"
                style={{
                  background: 'var(--diff-add-bg)',
                  color: 'var(--diff-add-ink)',
                  border: '1px solid var(--hair)',
                }}
              >
                <Check size={13} className="shrink-0" />
                <span className="mono break-all select-all">已保存至：{savedPath}</span>
              </div>
            )}

            {/* 可编辑 PR 标题 */}
            <label className="block space-y-1">
              <span className="caps">PR 标题</span>
              <input
                type="text"
                aria-label="PR 标题"
                value={title}
                onChange={(e) => handleTitleChange(e.target.value)}
                className="sheet-input w-full h-9 text-[13px] font-medium"
                placeholder="输入 PR 标题…"
              />
            </label>

            {/* 源码编辑 / 安全预览 双 Tab */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div
                  role="tablist"
                  aria-label="PR Markdown 视图切换"
                  className="bl-surface-tabs inline-flex items-center gap-1"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'edit'}
                    data-active={tab === 'edit' ? 'true' : undefined}
                    onClick={() => setTab('edit')}
                    className="bl-surface-tab"
                  >
                    <FileCode2 size={12} />
                    <span>源码编辑</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'preview'}
                    data-active={tab === 'preview' ? 'true' : undefined}
                    onClick={() => setTab('preview')}
                    className="bl-surface-tab"
                  >
                    <Eye size={12} />
                    <span>安全预览</span>
                  </button>
                </div>

                <span className="text-[11px]" style={{ color: 'var(--faint)' }}>
                  预览经 SafeMarkdown 消毒渲染
                </span>
              </div>

              {tab === 'edit' ? (
                <textarea
                  aria-label="PR Markdown 内容"
                  value={markdown}
                  onChange={(e) => {
                    userEditedRef.current = true;
                    setMarkdown(e.target.value);
                  }}
                  rows={14}
                  className="w-full p-3 mono text-[11.5px] leading-relaxed rounded-lg outline-none resize-y"
                  style={{
                    background: 'var(--bg)',
                    border: '1px solid var(--hair-strong)',
                    color: 'var(--ink)',
                  }}
                />
              ) : (
                <div
                  data-pr-markdown-preview="true"
                  className="p-3.5 rounded-lg max-h-[340px] overflow-y-auto"
                  style={{
                    background: 'var(--bg)',
                    border: '1px solid var(--hair-strong)',
                  }}
                >
                  <SafeMarkdown content={markdown} />
                </div>
              )}
            </div>

            {/* 视觉对比截图资产区 */}
            {result.assets.length > 0 && (
              <div className="space-y-2" data-pr-assets="true">
                <div className="flex items-center justify-between gap-2">
                  <span className="caps">视觉对比截图资产（{result.assets.length}）</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {result.assets.map((asset) => {
                    const safeUrl = isSafeAssetUrl(asset.url);
                    const resolvedUrl = safeUrl ? resolveApiUrl(asset.url) : '';
                    return (
                      <div
                        key={`${asset.kind}-${asset.url}`}
                        data-pr-asset-kind={asset.kind}
                        className="rounded-lg overflow-hidden flex flex-col"
                        style={{
                          background: 'var(--surface)',
                          border: '1px solid var(--hair)',
                        }}
                      >
                        {safeUrl ? (
                          <a
                            href={resolvedUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block relative aspect-[16/10] overflow-hidden group"
                            style={{ borderBottom: '1px solid var(--hair)', background: 'var(--bg)' }}
                            title="在新标签页查看大图"
                          >
                            <img
                              src={resolvedUrl}
                              alt={asset.label}
                              className="w-full h-full object-cover object-top block"
                            />
                            <span
                              className="absolute right-2 top-2 p-1 rounded opacity-0 group-hover:opacity-100 transition-opacity"
                              style={{ background: 'rgba(15, 23, 42, 0.65)', color: '#fff' }}
                            >
                              <ExternalLink size={11} />
                            </span>
                          </a>
                        ) : (
                          <div
                            className="aspect-[16/10] flex items-center justify-center text-[11px] px-3 text-center"
                            style={{ borderBottom: '1px solid var(--hair)', color: 'var(--faint)' }}
                          >
                            不可信截图地址已拦截
                          </div>
                        )}

                        <div className="p-2 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-[11.5px] truncate">{asset.label}</span>
                            <span
                              className="mono text-[10px] px-1.5 py-0.5 rounded shrink-0"
                              style={{ background: 'var(--bg)', color: 'var(--muted)', border: '1px solid var(--hair)' }}
                            >
                              {ASSET_KIND_LABELS[asset.kind] ?? asset.kind}
                            </span>
                          </div>
                          {asset.filePath && (
                            <div
                              className="mono text-[10.5px] truncate select-all"
                              style={{ color: 'var(--faint)' }}
                              title={asset.filePath}
                            >
                              {asset.filePath}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 改动文件紧凑折叠列表 */}
            {result.changedFiles.length > 0 && (
              <details
                className="rounded-lg p-2.5"
                style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
              >
                <summary className="cursor-pointer select-none flex items-center gap-1.5 font-medium text-[11.5px]">
                  <FileText size={12} style={{ color: 'var(--accent)' }} />
                  <span>改动文件清单（{result.changedFiles.length} 个文件）</span>
                </summary>
                <ul className="mt-2 space-y-1 max-h-[180px] overflow-y-auto mono text-[11px]">
                  {result.changedFiles.map((file) => (
                    <li
                      key={`${file.status}-${file.path}`}
                      className="flex items-center justify-between gap-2 py-0.5"
                      style={{ borderTop: '1px solid var(--hair)' }}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="px-1 rounded text-[10px] shrink-0"
                          style={{ background: 'var(--bg)', color: 'var(--muted)' }}
                        >
                          {file.category ? FILE_CATEGORY_LABELS[file.category] : file.isFrontend ? '前端' : '其他'}
                        </span>
                        <span className="shrink-0" style={{ color: 'var(--faint)' }}>
                          {file.status}
                        </span>
                        <span className="truncate" style={{ color: 'var(--ink)' }}>
                          {file.path}
                        </span>
                      </div>
                      <span className="shrink-0 text-[10.5px]">
                        <span style={{ color: 'var(--diff-add-ink)' }}>+{file.additions}</span>
                        {' / '}
                        <span style={{ color: 'var(--redline, var(--accent))' }}>-{file.deletions}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
    </Modal>
  );
};

/**
 * 全局 PR 产物弹窗宿主（挂载于 App 根节点，按需 React.lazy 拆包）
 */
export const PrDraftModalHost: React.FC = () => {
  const prDraftRequest = useTaskStore((s) => s.prDraftRequest);
  const closePrDraft = useTaskStore((s) => s.closePrDraft);
  return <PrDraftModal open={!!prDraftRequest} request={prDraftRequest} onClose={closePrDraft} />;
};
