import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  FileCode2,
  FileText,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { useUiStore } from '../../stores';
import type {
  ChangedFileStat,
  DiffExplanationResult,
  FileCategory,
} from '../../types';
import { copyText } from '../../ui/clipboard';
import { resolveExplainOriginBadge } from '../../ui/explainSource';
import { AGENT_INTEGRATION_GUIDE_MARKDOWN } from '../settings/presets';
import { SafeMarkdown } from '../tasks/SafeMarkdown';
import {
  hasPartialDiffExplainContent,
  type PartialDiffExplain,
} from './lib/partialJsonExplain';
import { classifyStreamStatus } from './lib/streamStatus';

export interface PlainDiffSummaryViewProps {
  baseLabel: string;
  targetLabel: string;
  files: ChangedFileStat[];
  filesLoading: boolean;
  filesError: string | null;
  explanation: DiffExplanationResult | null;
  explainLoading: boolean;
  explainError: string | null;
  streamStatus?: string | null;
  partialExplain?: PartialDiffExplain | null;
  onRefreshExplanation: () => void;
  onJumpToFileCode: (filePath: string) => void;
  onSwitchToCode: () => void;
}

type PlainStreamField = 'headline' | 'highlights' | 'attentionPoints' | 'risks' | 'contractChanges' | null;

function resolvePlainStreamField(partial: PartialDiffExplain | null | undefined): PlainStreamField {
  if (!partial) return null;
  if (partial.attentionPoints && partial.attentionPoints.length > 0) return 'attentionPoints';
  if (partial.highlights && partial.highlights.length > 0) return 'highlights';
  if (partial.headline) return 'headline';
  if (partial.risks && partial.risks.length > 0) return 'risks';
  if (partial.contractChanges && partial.contractChanges.length > 0) return 'contractChanges';
  if (partial.overview) return 'headline';
  return null;
}

function highlightCategoryStyle(category?: string): React.CSSProperties {
  switch (category) {
    case '功能新增':
      return { background: 'var(--diff-add-bg)', color: 'var(--diff-add-ink)' };
    case '体验与逻辑优化':
      return { background: 'var(--accent-soft)', color: 'var(--accent)' };
    case '问题修复':
      return { background: 'rgba(217, 119, 6, 0.14)', color: '#b45309' };
    case '权限与安全':
      return {
        background: 'var(--redline-soft, var(--diff-del-bg))',
        color: 'var(--redline, var(--diff-del-ink))',
      };
    case '性能与稳定性':
      return { background: 'rgba(79, 70, 229, 0.12)', color: '#4f46e5' };
    default:
      return { background: 'var(--surface)', color: 'var(--muted)' };
  }
}

function fileCategoryLabel(category?: FileCategory, isFrontend?: boolean): string {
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

function fileStatusStyle(status: string): React.CSSProperties {
  const code = status.charAt(0).toUpperCase();
  if (code === 'A') {
    return { background: 'var(--diff-add-bg)', color: 'var(--diff-add-ink)' };
  }
  if (code === 'D') {
    return { background: 'var(--diff-del-bg)', color: 'var(--diff-del-ink)' };
  }
  return { background: 'var(--accent-soft)', color: 'var(--accent)' };
}

export const PlainDiffSummaryView: React.FC<PlainDiffSummaryViewProps> = ({
  baseLabel,
  targetLabel,
  files,
  filesLoading,
  filesError,
  explanation,
  explainLoading,
  explainError,
  streamStatus,
  partialExplain,
  onRefreshExplanation,
  onJumpToFileCode,
  onSwitchToCode,
}) => {
  const pushToast = useUiStore((s) => s.pushToast);
  const [filesExpanded, setFilesExpanded] = useState(false);
  const [staleMarkdownOpen, setStaleMarkdownOpen] = useState(false);
  const [reportDocOpen, setReportDocOpen] = useState(true);
  const [copiedGuide, setCopiedGuide] = useState(false);

  const plainSummary = explanation?.plainSummary;
  const headline = plainSummary?.headline?.trim() || explanation?.overview?.trim() || '';
  const highlights = plainSummary?.highlights ?? [];
  const attentionPoints = plainSummary?.attentionPoints ?? [];

  const originBadge = useMemo(
    () => (explanation ? resolveExplainOriginBadge(explanation, '本地静态总结') : null),
    [explanation],
  );

  // 反查每个技术文件对应的业务变化标题，展开折叠区时方便非技术人员对照跳转
  const highlightTitleByFile = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of highlights) {
      for (const path of item.relatedFiles ?? []) {
        if (!map.has(path)) {
          map.set(path, item.title);
        }
      }
    }
    return map;
  }, [highlights]);

  const fallbackRisksOrContracts = useMemo(() => {
    if (plainSummary || !explanation) return [];
    return [...explanation.contractChanges, ...explanation.risks];
  }, [plainSummary, explanation]);

  const handleCopyAgentGuide = async () => {
    const ok = await copyText(AGENT_INTEGRATION_GUIDE_MARKDOWN);
    if (ok) {
      setCopiedGuide(true);
      setTimeout(() => setCopiedGuide(false), 2000);
      pushToast({
        tone: 'success',
        title: '已复制 Agent 联动规范',
        detail: '可粘贴到业务仓库的 AGENTS.md、CLAUDE.md 或 Cursor Rules 中。',
        durationMs: 4500,
      });
    } else {
      pushToast({
        tone: 'warning',
        title: '复制失败',
        detail: '当前环境不支持自动写入剪贴板，请前往设置页展开模板手动复制。',
        durationMs: 4000,
      });
    }
  };

  const staleShortSha = (
    explanation?.reportSha ||
    explanation?.staleReport?.headSha ||
    ''
  ).slice(0, 7);
  const showAgentOnlyGuide =
    explanation?.explainSourceMode === 'agent-only' && originBadge?.origin === 'static';
  const showFreshReportMarkdown = Boolean(
    explanation?.reportMarkdown && !explanation.reportStale,
  );
  const hasStreamingPartial = Boolean(
    explainLoading && hasPartialDiffExplainContent(partialExplain),
  );
  const rawStreamKind = classifyStreamStatus(streamStatus);
  const effectiveStreamKind =
    hasStreamingPartial && rawStreamKind === 'thinking' ? 'streaming' : rawStreamKind;
  const effectiveStreamStatus =
    hasStreamingPartial && rawStreamKind === 'thinking' ? '正在实时生成通俗总结…' : streamStatus;
  const activeStreamField = hasStreamingPartial ? resolvePlainStreamField(partialExplain) : null;
  const renderCursor = (field: PlainStreamField) =>
    activeStreamField === field ? (
      <span className="bl-stream-cursor" data-testid="plain-stream-cursor" aria-hidden="true" />
    ) : null;

  return (
    <div
      className="flex-1 min-h-0 overflow-y-auto"
      data-plain-summary-view="true"
      style={{ background: 'var(--bg)' }}
    >
      <div className="bl-plain-summary-inner max-w-3xl mx-auto px-6 py-6 space-y-5 text-xs">
        {hasStreamingPartial && partialExplain ? (
          <div data-testid="plain-summary-streaming" className="space-y-5">
            {/* 1. 流式核心结论横幅 */}
            <section
              className="bl-plain-card p-5 space-y-3"
              data-plain-headline="true"
              aria-label="本次改动通俗结论（实时生成中）"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="caps inline-flex items-center gap-1.5" style={{ color: 'var(--accent)' }}>
                    <Sparkles size={13} />
                    <span>核心变化一句话总结</span>
                  </span>
                  <span
                    data-testid="plain-stream-status"
                    data-stream-kind={effectiveStreamKind}
                    className="bl-stream-status-pill"
                  >
                    <span
                      className="bl-stream-dot"
                      data-stream-kind={effectiveStreamKind}
                      aria-hidden="true"
                    />
                    <span>{effectiveStreamStatus || '正在实时生成通俗总结…'}</span>
                  </span>
                </div>
                <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>
                  {baseLabel} → {targetLabel}
                </span>
              </div>

              <h2 className="text-[17px] font-semibold leading-snug break-words" style={{ color: 'var(--ink)' }}>
                {partialExplain.headline || partialExplain.overview || '正在提炼本次改动的核心结论…'}
                {renderCursor('headline')}
              </h2>

              {partialExplain.headline && partialExplain.overview && partialExplain.overview !== partialExplain.headline && (
                <p className="text-[12.5px] leading-relaxed break-words" style={{ color: 'var(--muted)' }}>
                  {partialExplain.overview}
                </p>
              )}
            </section>

            {/* 2. 流式业务变化卡片 */}
            {partialExplain.highlights && partialExplain.highlights.length > 0 && (
              <section className="space-y-2.5" aria-label="主要业务变化">
                <div className="flex items-center justify-between px-0.5">
                  <span className="caps">主要业务变化（{partialExplain.highlights.length}）</span>
                </div>
                <div className="space-y-3">
                  {partialExplain.highlights.map((item, idx) => {
                    const isLast = idx === partialExplain.highlights!.length - 1;
                    const cursorOnImpact = isLast && Boolean(item.userImpact);
                    const cursorOnChanged = isLast && !item.userImpact && Boolean(item.whatChanged);
                    const cursorOnTitle = isLast && !item.userImpact && !item.whatChanged;
                    return (
                      <article
                        key={`${item.title || 'stream'}-${idx}`}
                        data-plain-highlight={idx}
                        className="bl-plain-card p-4 space-y-2.5"
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-wrap">
                          {item.category && (
                            <span
                              className="text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0"
                              style={highlightCategoryStyle(item.category)}
                            >
                              {item.category}
                            </span>
                          )}
                          <h3 className="text-[14px] font-semibold break-words" style={{ color: 'var(--ink)' }}>
                            {item.title || '正在整理变化主题…'}
                            {cursorOnTitle ? renderCursor('highlights') : null}
                          </h3>
                        </div>

                        {(item.whatChanged || item.userImpact) && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                            <div
                              className="p-2.5 rounded-lg space-y-1"
                              style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
                            >
                              <div className="caps text-[10px]">原来 vs 现在</div>
                              <p className="text-[12.5px] leading-relaxed break-words" style={{ color: 'var(--ink)' }}>
                                {item.whatChanged || '正在梳理改动前后对比…'}
                                {cursorOnChanged ? renderCursor('highlights') : null}
                              </p>
                            </div>
                            <div
                              className="p-2.5 rounded-lg space-y-1"
                              style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
                            >
                              <div className="caps text-[10px]" style={{ color: 'var(--accent)' }}>
                                对用户 / 业务的影响
                              </div>
                              <p className="text-[12.5px] leading-relaxed break-words" style={{ color: 'var(--ink)' }}>
                                {item.userImpact || '正在评估业务影响…'}
                                {cursorOnImpact ? renderCursor('highlights') : null}
                              </p>
                            </div>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </section>
            )}

            {/* 3. 流式验收与注意事项 */}
            {partialExplain.attentionPoints && partialExplain.attentionPoints.length > 0 && (
              <section
                className="bl-plain-card p-4 space-y-2.5"
                data-plain-attention="true"
                aria-label="验收与注意事项"
              >
                <div className="flex items-center gap-1.5">
                  <CheckCircle2 size={14} style={{ color: 'var(--accent)' }} />
                  <span className="caps">验收与注意事项</span>
                </div>
                <ol className="space-y-2">
                  {partialExplain.attentionPoints.map((pt, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2.5 text-[12.5px] leading-relaxed"
                      style={{ color: 'var(--ink)' }}
                    >
                      <span
                        className="mono text-[10.5px] font-semibold px-1.5 py-0.5 rounded shrink-0 mt-0.5"
                        style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                      >
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span className="break-words">
                        {pt}
                        {idx === partialExplain.attentionPoints!.length - 1
                          ? renderCursor('attentionPoints')
                          : null}
                      </span>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            {/* 4. 尚未吐出 highlights 前先柔和预览已抵达的契约/风险要点 */}
            {!(partialExplain.highlights && partialExplain.highlights.length > 0) &&
              ((partialExplain.contractChanges && partialExplain.contractChanges.length > 0) ||
                (partialExplain.risks && partialExplain.risks.length > 0)) && (
                <section className="bl-plain-card p-4 space-y-2.5">
                  <div className="caps">已识别的关键变动与风险</div>
                  <ul
                    className="space-y-1.5 pl-4 list-disc text-[12.5px] leading-relaxed"
                    style={{ color: 'var(--ink)' }}
                  >
                    {(partialExplain.contractChanges ?? []).map((item, idx) => (
                      <li key={`c-${idx}`}>
                        {item}
                        {idx === (partialExplain.contractChanges?.length ?? 0) - 1
                          ? renderCursor('contractChanges')
                          : null}
                      </li>
                    ))}
                    {(partialExplain.risks ?? []).map((risk, idx) => (
                      <li key={`r-${idx}`}>
                        {risk}
                        {idx === (partialExplain.risks?.length ?? 0) - 1 ? renderCursor('risks') : null}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
          </div>
        ) : explainLoading && !explanation ? (
          <div
            data-testid="plain-summary-loading"
            data-stream-kind={rawStreamKind}
            className="bl-plain-card py-12 flex flex-col items-center justify-center gap-2.5"
          >
            <div className="bl-spinner" />
            <div
              className="text-sm font-medium inline-flex items-center gap-2"
              style={{ color: 'var(--ink)' }}
            >
              {rawStreamKind === 'thinking' && (
                <span className="bl-stream-dot" data-stream-kind="thinking" aria-hidden="true" />
              )}
              <span>{streamStatus || '正在生成 AI 通俗总结…'}</span>
            </div>
            <div className="text-xs" style={{ color: 'var(--muted)' }}>
              {rawStreamKind === 'thinking'
                ? '思考模型正在推理本次代码改动的业务脉络与影响范围'
                : '将本次代码改动翻译为易懂的业务变化与验收建议'}
            </div>
          </div>
        ) : explainError && !explanation ? (
          <div
            role="alert"
            className="bl-plain-card p-4 flex items-center justify-between gap-3"
            style={{
              borderColor: 'var(--redline, var(--accent))',
              background: 'var(--redline-soft, var(--diff-del-bg))',
            }}
          >
            <div className="flex items-start gap-2 min-w-0" style={{ color: 'var(--redline, var(--diff-del-ink))' }}>
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <span className="break-words leading-relaxed">{explainError}</span>
            </div>
            <button
              type="button"
              onClick={onRefreshExplanation}
              className="sheet-btn text-xs shrink-0"
            >
              <RefreshCw size={12} />
              <span>重试</span>
            </button>
          </div>
        ) : explanation && originBadge ? (
          <>
            {/* SHA 过期提示横幅与旧版 Agent 说明对照 */}
            {explanation.reportStale && (
              <section
                role="status"
                data-testid="stale-report-banner"
                className="bl-plain-card p-4 space-y-2.5"
                style={{
                  borderColor: '#d97706',
                  background: 'rgba(217, 119, 6, 0.09)',
                }}
              >
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    <AlertTriangle size={14} className="shrink-0 mt-0.5" style={{ color: '#b45309' }} />
                    <div className="text-[12px] leading-relaxed" style={{ color: 'var(--ink)' }}>
                      此外部 Agent 说明基于旧提交{' '}
                      <span className="mono font-semibold">{staleShortSha || '未知版本'}</span>
                      ，已落后于当前最新代码
                      {explanation.explainSourceMode !== 'agent-only' &&
                        originBadge.origin !== 'external-agent' && (
                          <span>（已自动回退展示当前最新版本解读）</span>
                        )}
                      。
                    </div>
                  </div>

                  {explanation.staleReport?.markdown && (
                    <button
                      type="button"
                      aria-expanded={staleMarkdownOpen}
                      data-toggle-stale-report="true"
                      onClick={() => setStaleMarkdownOpen((v) => !v)}
                      className="sheet-btn text-[11.5px] shrink-0"
                      style={{ height: 28, padding: '0 10px' }}
                    >
                      {staleMarkdownOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      <span>对照查看旧版 Agent 说明</span>
                    </button>
                  )}
                </div>

                {staleMarkdownOpen && explanation.staleReport?.markdown && (
                  <div
                    data-stale-report-markdown="true"
                    className="p-3 rounded-lg max-h-[320px] overflow-y-auto"
                    style={{
                      background: 'var(--bg)',
                      border: '1px solid var(--hair-strong)',
                    }}
                  >
                    <SafeMarkdown content={explanation.staleReport.markdown} />
                  </div>
                )}
              </section>
            )}

            {/* agent-only 模式下无新鲜报告的零消耗引导 */}
            {showAgentOnlyGuide && (
              <section
                role="status"
                data-testid="agent-only-empty-guide"
                className="bl-plain-card p-4 flex items-center justify-between gap-3 flex-wrap"
                style={{ background: 'var(--surface)' }}
              >
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  <BookOpen size={14} className="shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
                  <div className="space-y-0.5 text-[12px] leading-relaxed">
                    <div className="font-medium" style={{ color: 'var(--ink)' }}>
                      当前策略为「仅外部 Agent（零 API）」，尚无匹配最新提交的 Agent 说明
                    </div>
                    <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                      可将联动规范粘贴至仓库 AGENTS.md / CLAUDE.md，让开发 Agent 提交后自动上报通俗说明。
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyAgentGuide()}
                  className="sheet-btn sheet-btn-primary text-xs shrink-0"
                >
                  {copiedGuide ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedGuide ? '已复制规范' : '一键复制 Agent 联动规范'}</span>
                </button>
              </section>
            )}

            {/* 1. 核心大白话结论横幅 */}
            <section
              className="bl-plain-card p-5 space-y-3"
              data-plain-headline="true"
              aria-label="本次改动通俗结论"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="caps inline-flex items-center gap-1.5" style={{ color: 'var(--accent)' }}>
                    <Sparkles size={13} />
                    <span>核心变化一句话总结</span>
                  </span>
                  <span
                    className="mono text-[10.5px] px-2 py-0.5 rounded-full font-medium"
                    data-explain-source-badge={originBadge.origin}
                    data-plain-source={originBadge.isAi ? 'ai' : 'static'}
                    style={
                      originBadge.isAi
                        ? { background: 'var(--accent-soft)', color: 'var(--accent)' }
                        : {
                            background: 'var(--surface)',
                            color: 'var(--muted)',
                            border: '1px solid var(--hair-strong)',
                          }
                    }
                  >
                    {originBadge.label}
                  </span>
                  {originBadge.sourceChannel && (
                    <span
                      className="mono text-[10px] px-1.5 py-0.5 rounded"
                      style={{
                        background: 'var(--surface)',
                        color: 'var(--muted)',
                        border: '1px solid var(--hair-strong)',
                      }}
                    >
                      {originBadge.sourceChannel}
                    </span>
                  )}
                  {originBadge.origin === 'builtin-agent' && explanation.aiModel && (
                    <span
                      className="mono text-[10px] px-1.5 py-0.5 rounded"
                      style={{
                        background: 'var(--surface)',
                        color: 'var(--muted)',
                        border: '1px solid var(--hair)',
                      }}
                    >
                      {explanation.aiModel}
                    </span>
                  )}
                  {explanation.cached && (
                    <span
                      className="mono text-[10.5px] px-2 py-0.5 rounded-full"
                      style={{
                        background: 'var(--surface)',
                        color: 'var(--muted)',
                        border: '1px solid var(--hair)',
                      }}
                    >
                      已命中缓存
                    </span>
                  )}
                </div>

                <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>
                  {baseLabel} → {targetLabel}
                </span>
              </div>

              <h2 className="text-[17px] font-semibold leading-snug break-words" style={{ color: 'var(--ink)' }}>
                {headline || '已汇总本次分支间的主要业务与逻辑变动。'}
              </h2>

              {!explanation.aiPowered && explanation.fallbackReason && (
                <div
                  role="status"
                  data-testid="plain-fallback-banner"
                  className="p-2.5 rounded-lg text-[11.5px] leading-relaxed flex items-center justify-between gap-3 flex-wrap"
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
            </section>

            {/* 2. 业务变化卡片列表 */}
            {highlights.length > 0 && (
              <section className="space-y-2.5" aria-label="主要业务变化">
                <div className="flex items-center justify-between px-0.5">
                  <span className="caps">主要业务变化（{highlights.length}）</span>
                </div>
                <div className="space-y-3">
                  {highlights.map((item, idx) => (
                    <article
                      key={`${item.title}-${idx}`}
                      data-plain-highlight={idx}
                      className="bl-plain-card p-4 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 min-w-0 flex-wrap">
                          <span
                            className="text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0"
                            style={highlightCategoryStyle(item.category)}
                          >
                            {item.category}
                          </span>
                          <h3 className="text-[14px] font-semibold break-words" style={{ color: 'var(--ink)' }}>
                            {item.title}
                          </h3>
                        </div>
                        {item.relatedFiles && item.relatedFiles.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setFilesExpanded(true)}
                            className="mono text-[10.5px] hover:underline underline-offset-2 shrink-0"
                            style={{ color: 'var(--faint)' }}
                          >
                            关联 {item.relatedFiles.length} 个文件
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                        <div
                          className="p-2.5 rounded-lg space-y-1"
                          style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
                        >
                          <div className="caps text-[10px]">原来 vs 现在</div>
                          <p className="text-[12.5px] leading-relaxed break-words" style={{ color: 'var(--ink)' }}>
                            {item.whatChanged}
                          </p>
                        </div>

                        <div
                          className="p-2.5 rounded-lg space-y-1"
                          style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
                        >
                          <div className="caps text-[10px]" style={{ color: 'var(--accent)' }}>
                            对用户 / 业务的影响
                          </div>
                          <p className="text-[12.5px] leading-relaxed break-words" style={{ color: 'var(--ink)' }}>
                            {item.userImpact}
                          </p>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            )}

            {/* 3. 验收与注意事项 */}
            {attentionPoints.length > 0 && (
              <section
                className="bl-plain-card p-4 space-y-2.5"
                data-plain-attention="true"
                aria-label="验收与注意事项"
              >
                <div className="flex items-center gap-1.5">
                  <CheckCircle2 size={14} style={{ color: 'var(--accent)' }} />
                  <span className="caps">验收与注意事项</span>
                </div>
                <ol className="space-y-2">
                  {attentionPoints.map((pt, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2.5 text-[12.5px] leading-relaxed"
                      style={{ color: 'var(--ink)' }}
                    >
                      <span
                        className="mono text-[10.5px] font-semibold px-1.5 py-0.5 rounded shrink-0 mt-0.5"
                        style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                      >
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span className="break-words">{pt}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            {/* 兼容缺少 plainSummary 的旧版讲解响应 */}
            {fallbackRisksOrContracts.length > 0 && (
              <section className="bl-plain-card p-4 space-y-2">
                <div className="caps">关键变化与注意事项</div>
                <ul className="space-y-1.5 pl-4 list-disc text-[12.5px] leading-relaxed" style={{ color: 'var(--ink)' }}>
                  {fallbackRisksOrContracts.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </section>
            )}

            {/* 4. Agent 详尽说明文档（严格经 SafeMarkdown 消毒渲染） */}
            {showFreshReportMarkdown && explanation.reportMarkdown && (
              <section
                className="bl-plain-card overflow-hidden"
                data-agent-report-markdown="true"
                aria-label="Agent 详尽说明文档"
              >
                <button
                  type="button"
                  aria-expanded={reportDocOpen}
                  onClick={() => setReportDocOpen((v) => !v)}
                  className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left"
                  style={{ background: 'var(--surface)' }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {reportDocOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <FileText size={13} style={{ color: 'var(--accent)' }} />
                    <span className="font-semibold text-[12.5px]" style={{ color: 'var(--ink)' }}>
                      Agent 详尽说明文档
                    </span>
                    {explanation.agentName && (
                      <span className="mono text-[10.5px]" style={{ color: 'var(--muted)' }}>
                        · {explanation.agentName}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] shrink-0" style={{ color: 'var(--faint)' }}>
                    {reportDocOpen ? '收起文档' : '展开阅读'}
                  </span>
                </button>

                {reportDocOpen && (
                  <div
                    className="p-4"
                    style={{ borderTop: '1px solid var(--hair)', background: 'var(--bg)' }}
                  >
                    <SafeMarkdown content={explanation.reportMarkdown} />
                  </div>
                )}
              </section>
            )}
          </>
        ) : !filesLoading && files.length === 0 ? (
          <div className="bl-plain-card py-12 text-center text-xs" style={{ color: 'var(--faint)' }}>
            两个分支间暂无文件改动
          </div>
        ) : null}

        {/* 5. 底部默认折叠的技术改动文件列表（点击直达代码差异视图并定位对应文件） */}
        <section
          className="bl-plain-card overflow-hidden"
          data-plain-files-drawer="true"
        >
          <button
            type="button"
            aria-expanded={filesExpanded}
            onClick={() => setFilesExpanded((v) => !v)}
            className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors"
            style={{ background: filesExpanded ? 'var(--surface)' : 'transparent' }}
          >
            <div className="flex items-center gap-2 min-w-0">
              {filesExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <FileCode2 size={13} style={{ color: 'var(--muted)' }} />
              <span className="font-medium text-[12.5px]" style={{ color: 'var(--ink)' }}>
                涉及 {files.length} 个技术改动文件
              </span>
              {filesLoading && (
                <span className="text-[11px]" style={{ color: 'var(--faint)' }}>
                  （读取中…）
                </span>
              )}
            </div>
            <span className="text-[11px] shrink-0" style={{ color: 'var(--muted)' }}>
              {filesExpanded ? '点击任意文件直达代码差异' : '展开查看技术文件'}
            </span>
          </button>

          {filesExpanded && (
            <div
              className="px-3 pb-3 pt-2 space-y-1.5"
              style={{ borderTop: '1px solid var(--hair)' }}
            >
              {filesError ? (
                <div className="p-2 text-xs" style={{ color: 'var(--redline, var(--accent))' }}>
                  {filesError}
                </div>
              ) : files.length === 0 ? (
                <div className="py-4 text-center text-xs" style={{ color: 'var(--faint)' }}>
                  暂无改动文件
                </div>
              ) : (
                <>
                  {files.map((f) => {
                    const linkedTitle = highlightTitleByFile.get(f.path);
                    return (
                      <button
                        key={f.path}
                        type="button"
                        data-plain-jump-file={f.path}
                        onClick={() => onJumpToFileCode(f.path)}
                        className="bl-codediff-file w-full text-left flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <span
                            className="mono text-[10px] font-semibold px-1 rounded shrink-0"
                            style={fileStatusStyle(f.status)}
                          >
                            {f.status.charAt(0).toUpperCase() || 'M'}
                          </span>
                          <span
                            className="text-[10.5px] px-1.5 py-0.5 rounded shrink-0"
                            style={{ background: 'var(--surface)', color: 'var(--muted)', border: '1px solid var(--hair)' }}
                          >
                            {fileCategoryLabel(f.category, f.isFrontend)}
                          </span>
                          <span className="mono text-[11.5px] truncate" style={{ color: 'var(--ink)' }}>
                            {f.path}
                          </span>
                          {linkedTitle && (
                            <span
                              className="text-[10.5px] truncate hidden sm:inline"
                              style={{ color: 'var(--faint)' }}
                            >
                              · {linkedTitle}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2.5 shrink-0 mono text-[10.5px]">
                          <span>
                            <span style={{ color: 'var(--diff-add-ink)' }}>+{f.additions}</span>
                            <span className="mx-0.5" style={{ color: 'var(--hair-strong)' }}>
                              /
                            </span>
                            <span style={{ color: 'var(--diff-del-ink)' }}>-{f.deletions}</span>
                          </span>
                          <span style={{ color: 'var(--accent)' }}>看代码 →</span>
                        </div>
                      </button>
                    );
                  })}

                  <div className="pt-1.5 flex justify-end">
                    <button
                      type="button"
                      onClick={onSwitchToCode}
                      className="bl-card-action inline-flex items-center gap-1 text-[11.5px]"
                      style={{ color: 'var(--accent)' }}
                    >
                      <Code2 size={12} />
                      <span>进入完整三栏代码对比 →</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
