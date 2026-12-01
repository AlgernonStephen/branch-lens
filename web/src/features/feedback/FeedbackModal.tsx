import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bug,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Lightbulb,
  MessageSquarePlus,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useHost } from '../../hooks/useHost';
import { useRepoStore, useUiStore } from '../../stores';
import { copyTextToClipboard } from '../../ui/clipboard';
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
  const [validationHint, setValidationHint] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [viewport, setViewport] = useState(readCurrentViewport);

  const titleInputRef = useRef<HTMLInputElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  const onClose = useCallback(() => {
    setFeedbackOpen(false);
  }, [setFeedbackOpen]);

  useEffect(() => {
    if (!open) return;
    setValidationHint(null);
    setViewport(readCurrentViewport());

    const handleResize = () => setViewport(readCurrentViewport());
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('resize', handleResize, { passive: true });
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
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

  const markdown = useMemo(
    () =>
      buildFeedbackMarkdown({
        kind,
        title,
        description,
        includeEnv,
        env: envSummary,
      }),
    [kind, title, description, includeEnv, envSummary],
  );

  const issueUrl = useMemo(
    () =>
      buildGitHubIssueUrl({
        kind,
        title,
        description,
        includeEnv,
        env: envSummary,
      }),
    [kind, title, description, includeEnv, envSummary],
  );

  if (!open) return null;

  const activeMeta = FEEDBACK_KIND_META[kind];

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
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm"
      style={{ background: 'rgba(15, 20, 30, 0.38)' }}
      onClick={onClose}
      data-testid="feedback-modal-backdrop"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="提交反馈"
        className="bl-modal bl-feedback-modal w-full max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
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
              className="mono text-sm px-1 opacity-60 hover:opacity-100"
              aria-label="关闭反馈弹窗"
              data-testid="feedback-close-btn"
            >
              ×
            </button>
          </div>
        </div>

        {/* 表单内容区 */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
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
              onChange={(e) => {
                setTitle(e.target.value);
                if (validationHint) setValidationHint(null);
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
              onChange={(e) => {
                setDescription(e.target.value);
                if (validationHint) setValidationHint(null);
              }}
              placeholder={activeMeta.descPlaceholder}
              data-testid="feedback-desc-input"
              className="bl-feedback-field-textarea"
            />
          </div>

          {/* 4. 脱敏运行环境勾选与可折叠预览 */}
          <div className="bl-feedback-env-card">
            <label className="flex items-start gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeEnv}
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
              className="text-xs px-3 py-2 rounded-lg"
              style={{
                background: 'var(--accent-soft)',
                color: 'var(--accent)',
                border: '1px solid color-mix(in srgb, var(--accent) 34%, transparent)',
              }}
            >
              {validationHint}
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="bl-feedback-footer shrink-0">
          <span className="text-[11px]" style={{ color: 'var(--faint)' }}>
            将跳转公开 GitHub Issue 页面，提交前可继续编辑
          </span>
          <div className="bl-feedback-footer-actions">
            <button
              type="button"
              onClick={() => void handleCopyMarkdown()}
              data-testid="feedback-copy-md-btn"
              className="sheet-btn"
            >
              {copied ? <Check size={13} aria-hidden={true} /> : <Copy size={13} aria-hidden={true} />}
              <span>{copied ? '已复制' : '复制 Markdown'}</span>
            </button>
            <button
              type="button"
              onClick={handleSubmitGitHub}
              data-testid="feedback-submit-github-btn"
              className="sheet-btn sheet-btn-primary"
            >
              <span>前往 GitHub 提交 Issue →</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
