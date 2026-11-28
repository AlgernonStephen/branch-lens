import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useHost } from '../../hooks/useHost';
import { useChronicleStore, useRepoStore } from '../../stores';
import type { AgentChronicleInput } from '../../types';
import { copyTextToClipboard } from '../../ui/clipboard';
import { ChronicleDetailDrawer } from './ChronicleDetailDrawer';
import {
  DEFAULT_CHRONICLE_FILTERS,
  ORIGIN_META,
  filterChronicleNodes,
  formatChronicleDate,
  hasActiveFilters,
  type ChronicleFilters,
  type ChronicleImpactFilter,
  type ChronicleOriginFilter,
  type ChronicleStatusFilter,
  type ChronicleViewMode,
} from './chronicleMeta';
import { ChronicleSubmitForm } from './ChronicleSubmitForm';
import { ChronicleSwimlaneGraph } from './ChronicleSwimlaneGraph';
import { ChronicleTimelineView } from './ChronicleTimelineView';

export const ChronicleStage: React.FC = () => {
  const repo = useRepoStore((s) => s.repo);
  const chronicle = useChronicleStore((s) => s.chronicle);
  const loading = useChronicleStore((s) => s.loading);
  const submitting = useChronicleStore((s) => s.submitting);
  const error = useChronicleStore((s) => s.error);
  const staleVersion = useChronicleStore((s) => s.staleVersion);
  const loadChronicle = useChronicleStore((s) => s.loadChronicle);
  const submitChronicle = useChronicleStore((s) => s.submitChronicle);
  const clearChronicle = useChronicleStore((s) => s.clearChronicle);

  const { isHarnessPanel } = useHost();
  const userPickedViewRef = useRef(false);
  const [viewMode, setViewModeState] = useState<ChronicleViewMode>(() =>
    isHarnessPanel ? 'timeline' : 'swimlane',
  );
  const setViewMode = (next: ChronicleViewMode) => {
    userPickedViewRef.current = true;
    setViewModeState(next);
  };

  useEffect(() => {
    if (isHarnessPanel && !userPickedViewRef.current) {
      setViewModeState('timeline');
    }
  }, [isHarnessPanel]);
  const [filters, setFilters] = useState<ChronicleFilters>(DEFAULT_CHRONICLE_FILTERS);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<'idle' | 'copied' | 'failed'>('idle');

  // 初次进入或收到 SSE chronicle:update 标记过期时自动拉取
  useEffect(() => {
    if (!repo) return;
    if (!loading && (!chronicle || staleVersion > 0)) {
      void loadChronicle(false);
    }
  }, [repo, chronicle, staleVersion, loading, loadChronicle]);

  // 节点列表变化时，若当前选中节点不存在则自动清理
  useEffect(() => {
    if (!selectedNodeId || !chronicle) return;
    if (!chronicle.nodes.some((n) => n.id === selectedNodeId)) {
      setSelectedNodeId(null);
    }
  }, [chronicle, selectedNodeId]);

  // Escape 关闭详情抽屉
  useEffect(() => {
    if (!selectedNodeId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedNodeId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedNodeId]);

  const filteredNodes = useMemo(
    () => (chronicle ? filterChronicleNodes(chronicle.nodes, filters) : []),
    [chronicle, filters],
  );

  const hasStaleNodes = useMemo(
    () => Boolean(chronicle?.nodes.some((n) => n.origin.stale)),
    [chronicle],
  );

  const selectedNode = useMemo(
    () => chronicle?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [chronicle, selectedNodeId],
  );

  const selectedPhase = useMemo(
    () =>
      selectedNode && chronicle
        ? chronicle.phases.find((p) => p.id === selectedNode.phaseId)
        : undefined,
    [chronicle, selectedNode],
  );

  const handleCopyMarkdown = async () => {
    if (!chronicle?.fullMarkdown) return;
    const ok = await copyTextToClipboard(chronicle.fullMarkdown);
    setCopyFeedback(ok ? 'copied' : 'failed');
    window.setTimeout(() => setCopyFeedback('idle'), 2200);
  };

  const handleDownloadMarkdown = () => {
    if (!chronicle?.fullMarkdown) return;
    const blob = new Blob([chronicle.fullMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${chronicle.repoName || 'project'}-chronicle.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleSubmitChronicle = async (payload: AgentChronicleInput): Promise<boolean> => {
    const saved = await submitChronicle(payload);
    return Boolean(saved);
  };

  const handleClearChronicle = async () => {
    await clearChronicle();
    setSubmitOpen(false);
  };

  if (loading && !chronicle) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8">
        <div className="bl-spinner" />
        <span className="text-[13px]" style={{ color: 'var(--muted)' }}>
          正在聚合开发 Agent 产物、任务交付与 Git 拓扑，梳理软件开发历程…
        </span>
      </div>
    );
  }

  if (error && !chronicle) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8">
        <div className="text-[14px] font-semibold" style={{ color: 'var(--accent)' }}>
          加载开发历程失败
        </div>
        <div className="text-[12.5px] max-w-md text-center" style={{ color: 'var(--muted)' }}>
          {error}
        </div>
        <button type="button" onClick={() => void loadChronicle(true)} className="sheet-btn sheet-btn-primary">
          重新加载
        </button>
      </div>
    );
  }

  if (!chronicle) return null;

  const primaryMeta = ORIGIN_META[chronicle.primaryOrigin];
  const engineStatusLabel = chronicle.aiPowered
    ? `AI 辅助编排（${chronicle.aiProvider || '内置模型'}）`
    : chronicle.sourceMode === 'agent-only'
      ? '仅外部 Agent / 本地静态（零 API）'
      : chronicle.primaryOrigin === 'agent-chronicle'
        ? '原开发 Agent 一手档案驱动'
        : '本地 Git 拓扑与已沉淀产物驱动';

  const filtersActive = hasActiveFilters(filters);

  return (
    <div className="bl-ch-stage" data-testid="chronicle-stage">
      {/* 顶栏摘要与统计区 */}
      <header className="bl-ch-header">
        <div className="bl-ch-header-main">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="caps">{chronicle.repoName} · PROJECT CHRONICLE</span>
              <span className="bl-ch-badge" data-tone={primaryMeta.tone} data-testid="chronicle-primary-origin">
                {primaryMeta.shortLabel}
              </span>
              <span className="bl-ch-engine-pill" data-testid="chronicle-engine-status">
                {engineStatusLabel}
              </span>
              {chronicle.generatedAt && (
                <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>
                  更新于 {formatChronicleDate(chronicle.generatedAt)}
                </span>
              )}
            </div>
            <p className="bl-ch-overview">{chronicle.overview}</p>
          </div>

          {/* 统计指标条 */}
          <div className="bl-ch-stats-strip" aria-label="开发历程统计">
            <div className="bl-ch-stat-cell">
              <span className="bl-ch-stat-val mono">{chronicle.stats.totalPhases}</span>
              <span className="bl-ch-stat-lbl">演进阶段</span>
            </div>
            <div className="bl-ch-stat-cell">
              <span className="bl-ch-stat-val mono">{chronicle.stats.totalNodes}</span>
              <span className="bl-ch-stat-lbl">迭代节点</span>
            </div>
            <div className="bl-ch-stat-cell">
              <span className="bl-ch-stat-val mono">{chronicle.stats.mergedCount}</span>
              <span className="bl-ch-stat-lbl">已合入/采纳</span>
            </div>
            <div className="bl-ch-stat-cell bl-ch-stat-sources">
              <span className="mono text-[11.5px] font-semibold">
                Agent {chronicle.stats.agentNativeCount} · 任务 {chronicle.stats.branchLensTaskCount} · AI/Git{' '}
                {chronicle.stats.aiOrStaticCount}
              </span>
              <span className="bl-ch-stat-lbl">三层来源分布</span>
            </div>
          </div>
        </div>

        {/* 温和提醒条：降级原因 / 过期资料 / 请求错误 */}
        {(chronicle.aiFallbackReason || hasStaleNodes || error) && (
          <div className="bl-ch-notices">
            {chronicle.aiFallbackReason && (
              <div className="bl-ch-notice" data-tone="info" data-testid="chronicle-fallback-notice">
                <span>提示：{chronicle.aiFallbackReason}</span>
              </div>
            )}
            {hasStaleNodes && (
              <div className="bl-ch-notice" data-tone="warn" data-testid="chronicle-stale-notice">
                <span>
                  部分原开发 Agent 资料基于旧提交（已在对应节点标注「旧提交」），仍可正常追溯并随时点击「重新梳理历程」。
                </span>
              </div>
            )}
            {error && (
              <div className="bl-ch-notice" data-tone="error">
                <span>最近一次操作失败：{error}</span>
              </div>
            )}
          </div>
        )}

        {/* 操作栏 + 多维筛选栏 */}
        <div className="bl-ch-toolbar">
          {/* 视图切换 */}
          <div className="bl-ch-view-switch" role="tablist" aria-label="历程视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'swimlane'}
              data-testid="chronicle-tab-swimlane"
              onClick={() => setViewMode('swimlane')}
              className="bl-ch-switch-btn"
              data-active={viewMode === 'swimlane' ? 'true' : 'false'}
            >
              演进泳道图
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'timeline'}
              data-testid="chronicle-tab-timeline"
              onClick={() => setViewMode('timeline')}
              className="bl-ch-switch-btn"
              data-active={viewMode === 'timeline' ? 'true' : 'false'}
            >
              纵向编年汇报
            </button>
          </div>

          {/* 4 维筛选 */}
          <div className="bl-ch-filters">
            <select
              aria-label="按阶段筛选"
              value={filters.phaseId}
              onChange={(e) => setFilters((prev) => ({ ...prev, phaseId: e.target.value }))}
              className="sheet-select bl-ch-filter-select"
            >
              <option value="all">全部阶段 ({chronicle.phases.length})</option>
              {chronicle.phases.map((p) => (
                <option key={p.id} value={p.id}>
                  {String(p.order).padStart(2, '0')} · {p.title}
                </option>
              ))}
            </select>

            <select
              aria-label="按来源筛选"
              value={filters.originGroup}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  originGroup: e.target.value as ChronicleOriginFilter,
                }))
              }
              className="sheet-select bl-ch-filter-select"
            >
              <option value="all">全部来源</option>
              <option value="agent">开发 Agent</option>
              <option value="task">BranchLens 任务</option>
              <option value="ai-git">AI · Git</option>
            </select>

            <select
              aria-label="按状态筛选"
              value={filters.statusGroup}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  statusGroup: e.target.value as ChronicleStatusFilter,
                }))
              }
              className="sheet-select bl-ch-filter-select"
            >
              <option value="all">全部状态</option>
              <option value="merged">已合入 / 采纳</option>
              <option value="active">进行中</option>
              <option value="trunk">主干</option>
              <option value="working">未提交</option>
              <option value="archived">已归档</option>
            </select>

            <select
              aria-label="按前后端类型筛选"
              value={filters.impact}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  impact: e.target.value as ChronicleImpactFilter,
                }))
              }
              className="sheet-select bl-ch-filter-select"
            >
              <option value="all">全部类型</option>
              <option value="frontend">前端</option>
              <option value="backend">后端</option>
              <option value="fullstack">全栈</option>
              <option value="config">配置</option>
              <option value="docs">文档</option>
            </select>

            {filtersActive && (
              <button
                type="button"
                onClick={() => setFilters(DEFAULT_CHRONICLE_FILTERS)}
                className="bl-pill-action text-[12px]"
              >
                重置 ({filteredNodes.length}/{chronicle.nodes.length})
              </button>
            )}
          </div>

          {/* 右侧操作组 */}
          <div className="bl-ch-actions">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadChronicle(true)}
              data-testid="chronicle-refresh-btn"
              className="bl-pill-action text-[12.5px] font-medium whitespace-nowrap"
            >
              {loading ? '梳理中…' : '↻ 重新梳理历程'}
            </button>
            <button
              type="button"
              onClick={() => void handleCopyMarkdown()}
              data-testid="chronicle-copy-md-btn"
              className="bl-pill-action text-[12.5px] font-medium whitespace-nowrap"
            >
              {copyFeedback === 'copied'
                ? '✓ 已复制 Markdown'
                : copyFeedback === 'failed'
                  ? '复制失败'
                  : '复制 .md'}
            </button>
            <button
              type="button"
              onClick={handleDownloadMarkdown}
              data-testid="chronicle-download-md-btn"
              className="bl-pill-action text-[12.5px] font-medium whitespace-nowrap"
            >
              导出开发历程 (.md)
            </button>
            <button
              type="button"
              onClick={() => setSubmitOpen((v) => !v)}
              data-testid="chronicle-toggle-submit-btn"
              className="bl-pill-action text-[12.5px] font-medium whitespace-nowrap"
              style={{ color: submitOpen ? 'var(--accent)' : undefined }}
            >
              录入 / 更新历程
            </button>
            {chronicle.primaryOrigin === 'agent-chronicle' && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleClearChronicle()}
                data-testid="chronicle-toolbar-clear-btn"
                className="bl-pill-action text-[12px] whitespace-nowrap"
                style={{ color: 'var(--accent)' }}
              >
                清除私有提交
              </button>
            )}
          </div>
        </div>

        {/* 可折叠手动录入 / 更新原 Agent 历程面板 */}
        {submitOpen && (
          <ChronicleSubmitForm
            submitting={submitting}
            hasAgentChronicle={chronicle.primaryOrigin === 'agent-chronicle'}
            onSubmit={handleSubmitChronicle}
            onClear={handleClearChronicle}
            onClose={() => setSubmitOpen(false)}
          />
        )}
      </header>

      {/* 主内容分栏：可视化图谱 / 纵向编年 + 节点溯源详情抽屉 */}
      <div className="bl-ch-workspace">
        <div className="bl-ch-main-pane">
          {filteredNodes.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 p-10 text-center">
              <div className="text-[14px] font-medium">当前筛选条件下暂无匹配节点</div>
              <div className="text-[12px]" style={{ color: 'var(--muted)' }}>
                尝试放宽阶段、来源、状态或前后端类型筛选条件。
              </div>
              {filtersActive && (
                <button
                  type="button"
                  onClick={() => setFilters(DEFAULT_CHRONICLE_FILTERS)}
                  className="sheet-btn"
                >
                  重置全部筛选
                </button>
              )}
            </div>
          ) : viewMode === 'swimlane' ? (
            <ChronicleSwimlaneGraph
              baseBranch={chronicle.baseBranch}
              phases={chronicle.phases}
              nodes={filteredNodes}
              edges={chronicle.edges}
              selectedNodeId={selectedNodeId}
              onSelectNode={(id) => setSelectedNodeId((prev) => (prev === id ? null : id))}
            />
          ) : (
            <ChronicleTimelineView
              phases={chronicle.phases}
              nodes={filteredNodes}
              selectedNodeId={selectedNodeId}
              onSelectNode={(id) => setSelectedNodeId(id)}
            />
          )}
        </div>

        {selectedNode && (
          <ChronicleDetailDrawer
            key={selectedNode.id}
            node={selectedNode}
            phase={selectedPhase}
            onClose={() => setSelectedNodeId(null)}
          />
        )}
      </div>
    </div>
  );
};
