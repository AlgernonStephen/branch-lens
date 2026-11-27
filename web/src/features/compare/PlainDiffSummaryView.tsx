import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  FileCode2,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import type {
  ChangedFileStat,
  DiffExplanationResult,
  DiffPlainHighlightCategory,
  FileCategory,
} from '../../types';

export interface PlainDiffSummaryViewProps {
  baseLabel: string;
  targetLabel: string;
  files: ChangedFileStat[];
  filesLoading: boolean;
  filesError: string | null;
  explanation: DiffExplanationResult | null;
  explainLoading: boolean;
  explainError: string | null;
  onRefreshExplanation: () => void;
  onJumpToFileCode: (filePath: string) => void;
  onSwitchToCode: () => void;
}

function highlightCategoryStyle(category: DiffPlainHighlightCategory): React.CSSProperties {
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
  onRefreshExplanation,
  onJumpToFileCode,
  onSwitchToCode,
}) => {
  const [filesExpanded, setFilesExpanded] = useState(false);

  const plainSummary = explanation?.plainSummary;
  const headline = plainSummary?.headline?.trim() || explanation?.overview?.trim() || '';
  const highlights = plainSummary?.highlights ?? [];
  const attentionPoints = plainSummary?.attentionPoints ?? [];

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

  return (
    <div
      className="flex-1 min-h-0 overflow-y-auto"
      data-plain-summary-view="true"
      style={{ background: 'var(--bg)' }}
    >
      <div className="max-w-3xl mx-auto px-6 py-6 space-y-5 text-xs">
        {explainLoading && !explanation ? (
          <div className="bl-plain-card py-12 flex flex-col items-center justify-center gap-2.5">
            <div className="bl-spinner" />
            <div className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
              正在生成 AI 通俗总结…
            </div>
            <div className="text-xs" style={{ color: 'var(--muted)' }}>
              将本次代码改动翻译为易懂的业务变化与验收建议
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
        ) : explanation ? (
          <>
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
                    data-plain-source={explanation.aiPowered ? 'ai' : 'static'}
                    style={
                      explanation.aiPowered
                        ? { background: 'var(--accent-soft)', color: 'var(--accent)' }
                        : {
                            background: 'var(--surface)',
                            color: 'var(--muted)',
                            border: '1px solid var(--hair-strong)',
                          }
                    }
                  >
                    {explanation.aiPowered ? 'AI 总结' : '本地静态总结'}
                  </span>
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
                  className="p-2.5 rounded-lg text-[11.5px] leading-relaxed"
                  style={{
                    background: 'var(--surface)',
                    border: '1px solid var(--hair-strong)',
                    color: 'var(--muted)',
                  }}
                >
                  {explanation.fallbackReason}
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
          </>
        ) : !filesLoading && files.length === 0 ? (
          <div className="bl-plain-card py-12 text-center text-xs" style={{ color: 'var(--faint)' }}>
            两个分支间暂无文件改动
          </div>
        ) : null}

        {/* 4. 底部默认折叠的技术改动文件列表（点击直达代码差异视图并定位对应文件） */}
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
