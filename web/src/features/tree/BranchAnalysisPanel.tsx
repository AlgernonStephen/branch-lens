import React, { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, FileText } from 'lucide-react';
import { useUiStore } from '../../stores';
import { prefetchWorkspaceMode } from '../../app/workspaceLoaders';
import type { BranchAnalysis } from '../../types';
import { resolveExplainOriginBadge } from '../../ui/explainSource';
import { SafeMarkdown } from '../tasks/SafeMarkdown';

interface BranchAnalysisPanelProps {
  branchRef: string;
  isGlass: boolean;
  isAnalyzing: boolean;
  analysis: BranchAnalysis | null;
  aiHasKey: boolean;
  aiModel: string;
  onComparePair: (baseRef: string, targetRef: string) => void;
  onAnalyzeBranch: (ref: string, forceRefresh?: boolean) => void;
  onCollapse: (ref: string) => void;
}

export const BranchAnalysisPanel: React.FC<BranchAnalysisPanelProps> = ({
  branchRef,
  isGlass,
  isAnalyzing,
  analysis,
  aiHasKey,
  aiModel,
  onComparePair,
  onAnalyzeBranch,
  onCollapse,
}) => {
  const [reportOpen, setReportOpen] = useState(false);
  const originBadge = analysis
    ? resolveExplainOriginBadge(analysis, '本地静态摘要')
    : null;

  return (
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
      ) : analysis && originBadge ? (
        <>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
              <span className="caps">对比前置</span>
              <span
                className="mono font-medium truncate max-w-[160px]"
                style={{ color: 'var(--ink)' }}
              >
                {analysis.comparedToLabel}
              </span>
              <span
                data-analysis-source-badge={originBadge.origin}
                className="mono text-[10px] px-1.5 py-0.5 rounded-full font-medium"
                style={
                  originBadge.isAi
                    ? { background: 'var(--accent-soft)', color: 'var(--accent)' }
                    : {
                        background: 'var(--bg)',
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
                    background: 'var(--bg)',
                    color: 'var(--muted)',
                    border: '1px solid var(--hair)',
                  }}
                >
                  {originBadge.sourceChannel}
                </span>
              )}
              {analysis.usedScreenshots && (
                <span
                  className="mono text-[10px] px-1.5 py-0.5 rounded-full"
                  style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                >
                  画面+代码
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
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

          {analysis.reportStale && (
            <div
              data-analysis-stale="true"
              className="px-2.5 py-1.5 rounded-lg flex items-center gap-1.5 text-[11px]"
              style={{
                background: 'rgba(217, 119, 6, 0.12)',
                color: '#b45309',
                border: '1px solid rgba(217, 119, 6, 0.35)',
              }}
            >
              <AlertTriangle size={12} className="shrink-0" />
              <span>
                此说明基于旧提交{' '}
                <span className="mono font-semibold">
                  {analysis.reportSha?.slice(0, 7) || ''}
                </span>
              </span>
            </div>
          )}

          {analysis.highlights.length > 0 && (
            <ul className="space-y-1 pl-3.5 list-disc" style={{ color: 'var(--ink)' }}>
              {analysis.highlights.map((item, i) => (
                <li key={i} className="leading-relaxed text-[12px]">
                  {item}
                </li>
              ))}
            </ul>
          )}

          {analysis.reportMarkdown && (
            <div className="space-y-1.5 pt-0.5">
              <button
                type="button"
                aria-expanded={reportOpen}
                data-toggle-report-markdown="true"
                onClick={() => setReportOpen((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline underline-offset-4"
                style={{ color: 'var(--accent)' }}
              >
                {reportOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <FileText size={11} />
                <span>{reportOpen ? '收起详尽说明文档' : '查看详尽说明文档'}</span>
              </button>

              {reportOpen && (
                <div
                  data-analysis-report-markdown="true"
                  className="p-2.5 rounded-lg max-h-[260px] overflow-y-auto"
                  style={{
                    background: 'var(--bg)',
                    border: '1px solid var(--hair-strong)',
                  }}
                >
                  <SafeMarkdown content={analysis.reportMarkdown} />
                </div>
              )}
            </div>
          )}

          <div
            className="pt-1.5 flex items-center justify-between gap-2 text-[11px]"
            style={{ borderTop: '1px solid var(--hair)' }}
          >
            <button
              type="button"
              onClick={() => onComparePair(analysis.comparedToRef, branchRef)}
              onMouseEnter={() => prefetchWorkspaceMode('compare')}
              onFocus={() => prefetchWorkspaceMode('compare')}
              className="font-medium hover:underline underline-offset-4"
              style={{ color: 'var(--accent)' }}
            >
              直接对比前置版本 →
            </button>
            <div className="flex items-center gap-2.5">
              {!aiHasKey && !analysis.aiPowered && (
                <button
                  type="button"
                  onClick={() => useUiStore.getState().setSettingsOpen(true, 'ai')}
                  className="font-medium hover:underline underline-offset-4"
                  style={{ color: 'var(--accent)' }}
                >
                  去配置 AI →
                </button>
              )}
              <button
                type="button"
                onClick={() => onAnalyzeBranch(branchRef, true)}
                className="hover:underline underline-offset-4"
                style={{ color: 'var(--muted)' }}
              >
                重新分析
              </button>
              <button
                type="button"
                onClick={() => onCollapse(branchRef)}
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
  );
};
