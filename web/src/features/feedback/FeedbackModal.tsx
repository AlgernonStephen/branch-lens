import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bug,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FileText,
  ImagePlus,
  Info,
  Lightbulb,
  Loader2,
  MessageSquarePlus,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { useHost } from '../../hooks/useHost';
import { useRepoStore, useUiStore } from '../../stores';
import { copyTextToClipboard } from '../../ui/clipboard';
import {
  FEEDBACK_FILE_ACCEPT,
  MAX_FEEDBACK_ATTACHMENTS,
  copyImageFileToClipboard,
  extractPastedImages,
  formatAttachmentSize,
  processFeedbackFiles,
  revokeAttachmentPreviewUrl,
  submitFeedbackToGateway,
  type FeedbackAttachmentItem,
  type FeedbackGatewaySuccess,
} from './attachmentUtils';
import {
  FEEDBACK_KIND_META,
  FEEDBACK_KIND_ORDER,
  GITHUB_ISSUES_URL,
  buildFeedbackMarkdown,
  buildGitHubIssueUrl,
  collectSanitizedEnvSummary,
  formatSanitizedEnvLines,
  type FeedbackKind,
} from './feedbackBuilder';
import { getFeedbackEndpoint } from './feedbackConfig';

const KIND_ICONS: Record<FeedbackKind, React.FC<{ size?: number; 'aria-hidden'?: boolean }>> = {
  bug: Bug,
  feature: Lightbulb,
  ux: Sparkles,
};

function readCurrentViewport(): { width: number; height: number } {
  if (typeof window === 'undefined') {
    return { width: 0, height: 0 };
  }
  return {
    width: window.innerWidth,
    height: window.innerHeight,
  };
}

export const FeedbackModal: React.FC = () => {
  const open = useUiStore((s) => s.feedbackOpen);
  const setFeedbackOpen = useUiStore((s) => s.setFeedbackOpen);
  const mode = useUiStore((s) => s.mode);
  const onboardingOpen = useUiStore((s) => s.onboardingOpen);
  const pushToast = useUiStore((s) => s.pushToast);

  // 严格白名单订阅：仅读取版本号与“是否处于仓库工作区”布尔值，绝不读取路径、仓库名、分支名或任何敏感配置
  const configVersion = useRepoStore((s) => s.config?.version);
  const hasRepo = useRepoStore((s) => Boolean(s.repo));
  const { host } = useHost();

  const [kind, setKind] = useState<FeedbackKind>('bug');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [includeEnv, setIncludeEnv] = useState(true);
  const [envPreviewOpen, setEnvPreviewOpen] = useState(false);
  const [honeypot, setHoneypot] = useState('');
  const [validationHint, setValidationHint] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [viewport, setViewport] = useState(readCurrentViewport);

  const [attachments, setAttachments] = useState<FeedbackAttachmentItem[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [pasteFeedback, setPasteFeedback] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [copiedImageId, setCopiedImageId] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [gatewayError, setGatewayError] = useState<string | null>(null);
  const [fallbackHint, setFallbackHint] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<FeedbackGatewaySuccess | null>(null);

  const titleInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const imageCopyTimerRef = useRef<number | null>(null);
  const pasteTimerRef = useRef<number | null>(null);
  const dragDepthRef = useRef(0);
  const attachmentsRef = useRef<FeedbackAttachmentItem[]>([]);
  attachmentsRef.current = attachments;

  const endpoint = getFeedbackEndpoint();
  const hasGatewayEndpoint = endpoint.length > 0;

  const clearAllAttachments = useCallback(() => {
    for (const item of attachmentsRef.current) {
      revokeAttachmentPreviewUrl(item);
    }
    setAttachments([]);
    setAttachmentError(null);
    setPasteFeedback(null);
    setCopiedImageId(null);
  }, []);

  const resetFormForNext = useCallback(() => {
    clearAllAttachments();
    setTitle('');
    setDescription('');
    setHoneypot('');
    setValidationHint(null);
    setGatewayError(null);
    setFallbackHint(null);
    setSubmittedResult(null);
    setSubmitting(false);
  }, [clearAllAttachments]);

  const onClose = useCallback(() => {
    if (submittedResult) {
      resetFormForNext();
    }
    setFeedbackOpen(false);
  }, [resetFormForNext, setFeedbackOpen, submittedResult]);

  const handleIncomingFiles = useCallback(
    async (incoming: readonly File[], options?: { fromPaste?: boolean }) => {
      if (incoming.length === 0) return;
      setAttachmentError(null);
      setGatewayError(null);

      const { added, errors } = await processFeedbackFiles(incoming, attachmentsRef.current);

      if (added.length > 0) {
        setAttachments((prev) => {
          const remainingSlots = Math.max(0, MAX_FEEDBACK_ATTACHMENTS - prev.length);
          const accepted = added.slice(0, remainingSlots);
          for (const overflow of added.slice(remainingSlots)) {
            revokeAttachmentPreviewUrl(overflow);
          }
          return [...prev, ...accepted];
        });

        if (options?.fromPaste) {
          const names = added.map((item) => item.name).join('、');
          setPasteFeedback(`已从剪贴板添加截图：${names}`);
          if (pasteTimerRef.current !== null) {
            window.clearTimeout(pasteTimerRef.current);
          }
          pasteTimerRef.current = window.setTimeout(() => setPasteFeedback(null), 2600);
        }
      }

      if (errors.length > 0) {
        setAttachmentError(errors[0]);
      }
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    setValidationHint(null);
    setViewport(readCurrentViewport());

    const handleResize = () => setViewport(readCurrentViewport());
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !submitting) {
        e.preventDefault();
        onClose();
      }
    };
    const handlePaste = (e: ClipboardEvent) => {
      if (submittedResult || submitting) return;
      const existingNames = attachmentsRef.current.map((item) => item.name);
      const pastedImages = extractPastedImages(e.clipboardData, existingNames);
      if (pastedImages.length === 0) {
        // 剪贴板仅包含纯文本时绝不拦截，保证输入框正常粘贴文字
        return;
      }
      e.preventDefault();
      void handleIncomingFiles(pastedImages, { fromPaste: true });
    };

    window.addEventListener('resize', handleResize, { passive: true });
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('paste', handlePaste);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('paste', handlePaste);
    };
  }, [open, onClose, handleIncomingFiles, submittedResult, submitting]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (imageCopyTimerRef.current !== null) {
        window.clearTimeout(imageCopyTimerRef.current);
      }
      if (pasteTimerRef.current !== null) {
        window.clearTimeout(pasteTimerRef.current);
      }
      for (const item of attachmentsRef.current) {
        revokeAttachmentPreviewUrl(item);
      }
    };
  }, []);

  const envSummary = useMemo(
    () =>
      collectSanitizedEnvSummary({
        version: configVersion,
        host,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        mode,
        hasRepo,
        onboardingOpen,
      }),
    [configVersion, host, viewport.width, viewport.height, mode, hasRepo, onboardingOpen],
  );

  const envPreviewText = useMemo(() => formatSanitizedEnvLines(envSummary), [envSummary]);

  const textAttachments = useMemo(
    () =>
      attachments
        .filter((item) => item.kind === 'text' && typeof item.sanitizedContent === 'string')
        .map((item) => ({
          name: item.name,
          sanitizedContent: item.sanitizedContent ?? '',
        })),
    [attachments],
  );

  const imageAttachments = useMemo(
    () => attachments.filter((item) => item.kind === 'image'),
    [attachments],
  );

  const markdown = useMemo(
    () =>
      buildFeedbackMarkdown({
        kind,
        title,
        description,
        includeEnv,
        env: envSummary,
        textAttachments,
      }),
    [kind, title, description, includeEnv, envSummary, textAttachments],
  );

  const issueUrl = useMemo(
    () =>
      buildGitHubIssueUrl({
        kind,
        title,
        description,
        includeEnv,
        env: envSummary,
        textAttachments,
      }),
    [kind, title, description, includeEnv, envSummary, textAttachments],
  );

  if (!open) return null;

  const activeMeta = FEEDBACK_KIND_META[kind];

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (selected.length > 0) {
      void handleIncomingFiles(selected);
    }
  };

  const handleRemoveAttachment = (id: string) => {
    setAttachments((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) {
        revokeAttachmentPreviewUrl(target);
      }
      return prev.filter((item) => item.id !== id);
    });
    setAttachmentError(null);
  };

  const handleCopySingleImage = async (item: FeedbackAttachmentItem) => {
    const res = await copyImageFileToClipboard(item.file);
    if (!res.ok) {
      setFallbackHint(res.error ?? '当前环境不支持复制图片，请直接拖入 GitHub 编辑器。');
      pushToast({
        tone: 'error',
        title: '无法复制图片',
        detail: res.error ?? '当前环境暂不支持写入图片到剪贴板。',
        durationMs: 2800,
      });
      return;
    }
    setCopiedImageId(item.id);
    if (imageCopyTimerRef.current !== null) {
      window.clearTimeout(imageCopyTimerRef.current);
    }
    imageCopyTimerRef.current = window.setTimeout(() => setCopiedImageId(null), 1800);
  };

  const handleCopyMarkdown = async () => {
    const ok = await copyTextToClipboard(markdown);
    if (!ok) {
      pushToast({
        tone: 'error',
        title: '复制失败',
        detail: '当前环境无法访问剪贴板，请手动选中复制。',
        durationMs: 2600,
      });
      return;
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
  };

  const handleSubmitGitHub = () => {
    if (!title.trim() && !description.trim()) {
      setValidationHint('请先填写标题或问题描述，方便快速定位问题。');
      titleInputRef.current?.focus();
      return;
    }
    setValidationHint(null);
    window.open(issueUrl, '_blank', 'noopener,noreferrer');

    if (imageAttachments.length === 1) {
      void copyImageFileToClipboard(imageAttachments[0].file).then((res) => {
        if (res.ok) {
          setFallbackHint('已为你复制截图，进入 GitHub 页面后按 ⌘+V（或 Ctrl+V）即可直接贴图。');
        } else {
          setFallbackHint(
            '已打开 GitHub 页面。当前环境暂不支持自动复制图片，请将截图拖入 GitHub 编辑器或点击卡片上的「复制图片」。',
          );
        }
      });
    } else if (imageAttachments.length > 1) {
      setFallbackHint('已附带多张截图，请点击上方卡片的「复制图片」逐张粘贴到 GitHub Issue 中。');
    } else {
      setFallbackHint(null);
    }
  };

  const handleDirectSubmit = async () => {
    if (submitting) return;
    if (!title.trim() && !description.trim()) {
      setValidationHint('请先填写标题或问题描述，方便快速定位问题。');
      titleInputRef.current?.focus();
      return;
    }

    setValidationHint(null);
    setGatewayError(null);
    setFallbackHint(null);
    setSubmitting(true);

    const result = await submitFeedbackToGateway({
      endpoint,
      kind,
      title,
      description,
      includeEnv,
      envText: envPreviewText,
      website: honeypot,
      attachments: attachmentsRef.current,
    });

    setSubmitting(false);

    if (result.ok) {
      setSubmittedResult(result);
      return;
    }

    setGatewayError(result.error);
  };

  const handleDropzoneDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  };

  const handleDropzoneDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragOver) setIsDragOver(true);
  };

  const handleDropzoneDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOver(false);
    }
  };

  const handleDropzoneDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragOver(false);
    const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
    if (files.length > 0) {
      void handleIncomingFiles(files);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm"
      style={{ background: 'rgba(15, 20, 30, 0.38)' }}
      onClick={() => {
        if (!submitting) onClose();
      }}
      data-testid="feedback-modal-backdrop"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="提交反馈"
        className="bl-modal bl-feedback-modal w-full max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
          }
        }}
        onDrop={(e) => {
          if (e.dataTransfer?.files?.length) {
            e.preventDefault();
          }
        }}
      >
        {/* 弹窗头部 */}
        <div className="bl-modal-head h-13 px-5 shrink-0 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <MessageSquarePlus size={15} style={{ color: 'var(--accent)' }} aria-hidden={true} />
            <span className="text-sm font-semibold truncate">提交反馈 · FEEDBACK</span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <a
              href={GITHUB_ISSUES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11.5px] font-medium transition-opacity opacity-75 hover:opacity-100"
              style={{ color: 'var(--accent)' }}
              data-testid="feedback-browse-issues-link"
            >
              <span>Issues 列表</span>
              <ExternalLink size={11} aria-hidden={true} />
            </a>
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="mono text-sm px-1 opacity-60 hover:opacity-100 disabled:opacity-35"
              aria-label="关闭反馈弹窗"
              data-testid="feedback-close-btn"
            >
              ×
            </button>
          </div>
        </div>

        {submittedResult ? (
          /* 直传成功状态卡 */
          <div
            className="flex-1 min-h-0 overflow-y-auto p-6"
            data-testid="feedback-success-card"
          >
            <div className="bl-feedback-success-card">
              <div className="bl-feedback-success-badge" aria-hidden={true}>
                <CheckCircle2 size={24} />
              </div>
              <h3 className="bl-feedback-success-title">反馈已收到，感谢支持！</h3>
              <p className="bl-feedback-success-desc">
                {submittedResult.uploadedImagesCount > 0
                  ? `已为你创建公开 GitHub Issue，并同步上传 ${submittedResult.uploadedImagesCount} 张截图。`
                  : '已为你创建公开 GitHub Issue，可在下方直接追踪处理进度。'}
              </p>

              <a
                href={submittedResult.issueUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="feedback-success-issue-link"
                className="bl-feedback-issue-link-card"
              >
                <div className="min-w-0 flex-1">
                  <div className="bl-feedback-issue-num mono">
                    Issue #{submittedResult.issueNumber}
                  </div>
                  <div className="bl-feedback-issue-url truncate">{submittedResult.issueUrl}</div>
                </div>
                <ExternalLink size={14} className="shrink-0" aria-hidden={true} />
              </a>

              <div className="bl-feedback-success-actions">
                <button
                  type="button"
                  onClick={resetFormForNext}
                  data-testid="feedback-submit-another-btn"
                  className="sheet-btn"
                >
                  再提一条
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  data-testid="feedback-success-close-btn"
                  className="sheet-btn sheet-btn-primary"
                >
                  关闭
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* 表单内容区 */}
            <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
              {/* 反垃圾隐藏蜜罐字段 */}
              <input
                type="text"
                name="website"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
                tabIndex={-1}
                autoComplete="off"
                aria-hidden="true"
                data-testid="feedback-honeypot-input"
                className="bl-sr-only-honeypot"
              />

              {/* 1. 反馈类型三选一胶囊 */}
              <div className="space-y-1.5">
                <div className="caps">反馈类型</div>
                <div className="bl-feedback-kinds" role="radiogroup" aria-label="反馈类型">
                  {FEEDBACK_KIND_ORDER.map((itemKind) => {
                    const meta = FEEDBACK_KIND_META[itemKind];
                    const Icon = KIND_ICONS[itemKind];
                    const active = kind === itemKind;
                    return (
                      <button
                        key={itemKind}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        data-active={active ? 'true' : undefined}
                        data-feedback-kind={itemKind}
                        disabled={submitting}
                        onClick={() => setKind(itemKind)}
                        className="bl-feedback-kind-btn"
                      >
                        <Icon size={13} aria-hidden={true} />
                        <span>{meta.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. 标题输入 */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="bl-feedback-title" className="text-xs font-medium">
                    标题
                  </label>
                  <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
                    自动加前缀 {activeMeta.titlePrefix.trim()}
                  </span>
                </div>
                <input
                  ref={titleInputRef}
                  id="bl-feedback-title"
                  type="text"
                  value={title}
                  disabled={submitting}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    if (validationHint) setValidationHint(null);
                    if (gatewayError) setGatewayError(null);
                  }}
                  placeholder={activeMeta.titlePlaceholder}
                  maxLength={160}
                  data-testid="feedback-title-input"
                  className="bl-feedback-field-input"
                />
              </div>

              {/* 3. 问题描述与复现步骤 */}
              <div className="space-y-1.5">
                <label htmlFor="bl-feedback-desc" className="text-xs font-medium block">
                  问题描述与复现步骤
                </label>
                <textarea
                  id="bl-feedback-desc"
                  rows={4}
                  value={description}
                  disabled={submitting}
                  onChange={(e) => {
                    setDescription(e.target.value);
                    if (validationHint) setValidationHint(null);
                    if (gatewayError) setGatewayError(null);
                  }}
                  placeholder={activeMeta.descPlaceholder}
                  data-testid="feedback-desc-input"
                  className="bl-feedback-field-textarea"
                />
              </div>

              {/* 4. 三合一附件上传区（点击 / 拖拽 / 粘贴截图） */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">截图与日志附件（可选）</span>
                  <span className="bl-feedback-att-counter mono">
                    {attachments.length} / {MAX_FEEDBACK_ATTACHMENTS}
                  </span>
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={FEEDBACK_FILE_ACCEPT}
                  onChange={handleFileInputChange}
                  disabled={submitting || attachments.length >= MAX_FEEDBACK_ATTACHMENTS}
                  data-testid="feedback-file-input"
                  className="bl-sr-only-file-input"
                  aria-label="选择反馈截图或日志附件"
                />

                <div
                  role="button"
                  tabIndex={attachments.length >= MAX_FEEDBACK_ATTACHMENTS || submitting ? -1 : 0}
                  aria-disabled={attachments.length >= MAX_FEEDBACK_ATTACHMENTS || submitting}
                  data-testid="feedback-dropzone"
                  className={`bl-feedback-dropzone${isDragOver ? ' is-dragover' : ''}${attachments.length >= MAX_FEEDBACK_ATTACHMENTS ? ' is-full' : ''}`}
                  onClick={() => {
                    if (!submitting && attachments.length < MAX_FEEDBACK_ATTACHMENTS) {
                      fileInputRef.current?.click();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (
                      (e.key === 'Enter' || e.key === ' ') &&
                      !submitting &&
                      attachments.length < MAX_FEEDBACK_ATTACHMENTS
                    ) {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  onDragEnter={handleDropzoneDragEnter}
                  onDragOver={handleDropzoneDragOver}
                  onDragLeave={handleDropzoneDragLeave}
                  onDrop={handleDropzoneDrop}
                >
                  <span className="bl-feedback-dropzone-icon" aria-hidden={true}>
                    <ImagePlus size={16} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="bl-feedback-dropzone-title">
                      {isDragOver
                        ? '松开鼠标即可添加附件'
                        : '点击选择、拖拽文件，或直接 ⌘+V / Ctrl+V 粘贴截图'}
                    </div>
                    <div className="bl-feedback-dropzone-sub">
                      PNG / JPG / WebP / GIF（≤ 4 MB，超 1.8 MB 自动压缩）· .txt / .log / .md / .json（≤ 100 KB）
                    </div>
                  </div>
                </div>

                {pasteFeedback && (
                  <div
                    role="status"
                    data-testid="feedback-paste-status"
                    className="bl-feedback-paste-status"
                  >
                    <Check size={12} aria-hidden={true} />
                    <span>{pasteFeedback}</span>
                  </div>
                )}

                {attachmentError && (
                  <div
                    role="alert"
                    data-testid="feedback-attachment-error"
                    className="bl-feedback-alert is-danger"
                  >
                    {attachmentError}
                  </div>
                )}

                {attachments.length > 0 && (
                  <div
                    className="bl-feedback-attachment-list"
                    data-testid="feedback-attachment-list"
                  >
                    {attachments.map((item) => {
                      const isCopiedImg = copiedImageId === item.id;
                      return (
                        <div
                          key={item.id}
                          className={`bl-feedback-att-card ${item.kind === 'image' ? 'is-image' : 'is-text'}`}
                          data-attachment-kind={item.kind}
                        >
                          {item.kind === 'image' ? (
                            <div className="bl-feedback-att-thumb-wrap">
                              {item.previewUrl ? (
                                <img
                                  src={item.previewUrl}
                                  alt={item.name}
                                  className="bl-feedback-att-thumb"
                                />
                              ) : (
                                <ImagePlus size={16} aria-hidden={true} />
                              )}
                            </div>
                          ) : (
                            <div className="bl-feedback-att-file-icon" aria-hidden={true}>
                              <FileText size={16} />
                            </div>
                          )}

                          <div className="bl-feedback-att-meta">
                            <div className="bl-feedback-att-name" title={item.name}>
                              {item.name}
                            </div>
                            <div className="bl-feedback-att-sub">
                              <span className="mono">{formatAttachmentSize(item.size)}</span>
                              {item.kind === 'image' && item.compressed && (
                                <span className="bl-feedback-att-badge is-accent">已压缩</span>
                              )}
                              {item.kind === 'text' && (
                                <span className="bl-feedback-att-badge is-ok">已自动脱敏</span>
                              )}
                            </div>
                            {item.kind === 'image' && (
                              <button
                                type="button"
                                onClick={() => void handleCopySingleImage(item)}
                                disabled={submitting}
                                data-testid="feedback-copy-image-btn"
                                className="bl-feedback-copy-img-btn"
                              >
                                {isCopiedImg ? (
                                  <Check size={11} aria-hidden={true} />
                                ) : (
                                  <Copy size={11} aria-hidden={true} />
                                )}
                                <span>{isCopiedImg ? '已复制图片' : '复制图片'}</span>
                              </button>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => handleRemoveAttachment(item.id)}
                            disabled={submitting}
                            aria-label={`移除附件 ${item.name}`}
                            data-testid="feedback-remove-attachment-btn"
                            className="bl-feedback-att-remove"
                          >
                            <X size={13} aria-hidden={true} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div
                  className="bl-feedback-public-privacy"
                  data-testid="feedback-privacy-notice"
                >
                  <Info size={13} className="shrink-0" aria-hidden={true} />
                  <span>截图与附件将公开展示在 GitHub Issue 中，提交前请确认已遮挡隐私信息。</span>
                </div>
              </div>

              {/* 5. 脱敏运行环境勾选与可折叠预览 */}
              <div className="bl-feedback-env-card">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={includeEnv}
                    disabled={submitting}
                    onChange={(e) => setIncludeEnv(e.target.checked)}
                    data-testid="feedback-include-env-checkbox"
                    className="bl-prewarm-optin-check"
                  />
                  <span className="space-y-1 min-w-0">
                    <span className="block text-[12.5px] font-medium leading-snug">
                      附带脱敏运行环境信息（有助于快速定位问题）
                    </span>
                    <span className="bl-feedback-privacy-note">
                      <ShieldCheck size={13} className="shrink-0" aria-hidden={true} />
                      <span>不包含任何本地路径、仓库名、分支名、源码或 API Key</span>
                    </span>
                  </span>
                </label>

                <button
                  type="button"
                  onClick={() => setEnvPreviewOpen((v) => !v)}
                  aria-expanded={envPreviewOpen}
                  data-testid="feedback-env-preview-toggle"
                  className="bl-feedback-env-toggle"
                >
                  <span>{envPreviewOpen ? '收起附带内容' : '预览附带内容'}</span>
                  {envPreviewOpen ? (
                    <ChevronUp size={13} aria-hidden={true} />
                  ) : (
                    <ChevronDown size={13} aria-hidden={true} />
                  )}
                </button>

                {envPreviewOpen && (
                  <div className="space-y-1.5">
                    <pre
                      className="bl-feedback-env-preview"
                      data-testid="feedback-env-preview"
                    >
                      {envPreviewText}
                    </pre>
                    {!includeEnv && (
                      <div className="text-[11px]" style={{ color: 'var(--faint)' }}>
                        当前未勾选，提交时不会附带以上环境信息。
                      </div>
                    )}
                  </div>
                )}
              </div>

              {validationHint && (
                <div
                  role="alert"
                  data-testid="feedback-validation-hint"
                  className="bl-feedback-alert is-accent"
                >
                  {validationHint}
                </div>
              )}

              {fallbackHint && (
                <div
                  role="status"
                  data-testid="feedback-fallback-hint"
                  className="bl-feedback-alert is-ok"
                >
                  {fallbackHint}
                </div>
              )}

              {gatewayError && (
                <div
                  role="alert"
                  data-testid="feedback-gateway-error"
                  className="bl-feedback-gateway-error"
                >
                  <div className="bl-feedback-gateway-error-text">{gatewayError}</div>
                  <div className="bl-feedback-gateway-error-actions">
                    <button
                      type="button"
                      onClick={handleSubmitGitHub}
                      data-testid="feedback-fallback-github-btn"
                      className="sheet-btn"
                    >
                      改用 GitHub 手动提交
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyMarkdown()}
                      className="sheet-btn"
                    >
                      {copied ? '已复制 Markdown' : '复制 Markdown'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 底部操作栏 */}
            <div className="bl-feedback-footer shrink-0">
              <div className="bl-feedback-footer-meta">
                <span className="text-[11px]" style={{ color: 'var(--faint)' }}>
                  {hasGatewayEndpoint
                    ? '将通过反馈网关直接创建公开 GitHub Issue'
                    : '将跳转公开 GitHub Issue 页面，提交前可继续编辑'}
                </span>
                {hasGatewayEndpoint && (
                  <button
                    type="button"
                    onClick={handleSubmitGitHub}
                    disabled={submitting}
                    data-testid="feedback-submit-github-btn"
                    className="bl-feedback-manual-link"
                  >
                    手动去 GitHub 提交
                  </button>
                )}
              </div>
              <div className="bl-feedback-footer-actions">
                <button
                  type="button"
                  onClick={() => void handleCopyMarkdown()}
                  disabled={submitting}
                  data-testid="feedback-copy-md-btn"
                  className="sheet-btn"
                >
                  {copied ? (
                    <Check size={13} aria-hidden={true} />
                  ) : (
                    <Copy size={13} aria-hidden={true} />
                  )}
                  <span>{copied ? '已复制' : '复制 Markdown'}</span>
                </button>
                {hasGatewayEndpoint ? (
                  <button
                    type="button"
                    onClick={() => void handleDirectSubmit()}
                    disabled={submitting}
                    data-testid="feedback-submit-btn"
                    className="sheet-btn sheet-btn-primary"
                  >
                    {submitting ? (
                      <>
                        <Loader2 size={13} className="bl-feedback-spin" aria-hidden={true} />
                        <span>正在上传附件并提交…</span>
                      </>
                    ) : (
                      <span>直接提交反馈 →</span>
                    )}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleSubmitGitHub}
                    data-testid="feedback-submit-github-btn"
                    className="sheet-btn sheet-btn-primary"
                  >
                    <span>前往 GitHub 提交 Issue →</span>
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
