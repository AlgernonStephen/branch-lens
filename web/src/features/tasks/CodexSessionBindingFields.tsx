import React, { useMemo } from 'react';
import { RefreshCw } from 'lucide-react';
import type { CodexSessionMode, CodexSessionsResponse } from '../../types';
import { LiquidSelect, type LiquidSelectOption } from '../../ui/LiquidSelect';

export interface CodexSessionBindingFieldsProps {
  data: CodexSessionsResponse | null;
  loading: boolean;
  error?: string | null;
  projectId: string;
  sessionMode: CodexSessionMode;
  sessionId: string;
  sessionTitle: string;
  onProjectIdChange: (projectId: string) => void;
  onSessionModeChange: (mode: CodexSessionMode) => void;
  onSelectSession: (sessionId: string, sessionTitle: string) => void;
  onRefresh: () => void;
  compact?: boolean;
  /** 是否处于多方案赛马并行模式：赛马下选择「直接续接」将自动切换为分叉继承以隔离各路子会话 */
  isRace?: boolean;
}

const SESSION_MODE_OPTIONS: ReadonlyArray<{
  id: CodexSessionMode;
  label: string;
  badge?: string;
  hint: string;
}> = [
  {
    id: 'new',
    label: '独立新会话',
    hint: '每次新建干净会话，不继承外部历史对话上下文。',
  },
  {
    id: 'fork',
    label: '分叉继承',
    badge: '推荐',
    hint: '继承选定历史对话上下文，在隔离工作区创建独立分支子会话（thread/fork），绝不污染原对话。',
  },
  {
    id: 'resume',
    label: '直接续接',
    hint: '直接续写回选定的原 Codex 对话（thread/resume；请确保原对话当前未在运行，避免并发冲突）。',
  },
];

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export const CodexSessionBindingFields: React.FC<CodexSessionBindingFieldsProps> = ({
  data,
  loading,
  error,
  projectId,
  sessionMode,
  sessionId,
  sessionTitle,
  onProjectIdChange,
  onSessionModeChange,
  onSelectSession,
  onRefresh,
  compact = false,
  isRace = false,
}) => {
  const matchedLabel =
    data && data.matchedProjects.length > 0
      ? data.matchedProjects.map((p) => p.name).join(' / ')
      : '';
  const sessions = data?.sessions ?? [];
  const projects = data?.allProjects ?? [];
  const selectedSessionInList = sessionId ? sessions.some((s) => s.id === sessionId) : true;
  const activeHint =
    SESSION_MODE_OPTIONS.find((item) => item.id === sessionMode)?.hint ??
    SESSION_MODE_OPTIONS[0].hint;
  const showRaceResumeNotice = isRace && sessionMode === 'resume';

  const projectOptions = useMemo<LiquidSelectOption[]>(() => {
    return [
      {
        value: '',
        label: `自动匹配当前仓库${matchedLabel ? `（${matchedLabel}）` : ''}`,
      },
      ...projects.map((p) => ({
        value: p.id,
        label: `${p.name}${p.matchedCurrentRepo ? ' · 当前仓库' : ''}`,
      })),
    ];
  }, [matchedLabel, projects]);

  const sessionOptions = useMemo<LiquidSelectOption[]>(() => {
    const placeholderLabel = loading
      ? '正在读取本地 Codex 对话…'
      : sessions.length === 0
        ? '暂无匹配的历史对话（可切换项目或手动输入 ID）'
        : '请选择要关联的 Codex 历史对话…';
    const list: LiquidSelectOption[] = [{ value: '', label: placeholderLabel }];
    if (sessionId && !selectedSessionInList) {
      list.push({
        value: sessionId,
        label: sessionTitle ? `${sessionTitle} (${sessionId.slice(0, 8)})` : sessionId,
      });
    }
    for (const s of sessions) {
      const timeText = formatShortTime(s.updatedAt);
      const branchText = s.gitBranch ? ` [${s.gitBranch}]` : '';
      list.push({
        value: s.id,
        label: `${s.title}${branchText}`,
        hint: timeText || undefined,
      });
    }
    return list;
  }, [loading, selectedSessionInList, sessionId, sessionTitle, sessions]);

  return (
    <div
      className={compact ? 'p-3 rounded-xl space-y-2.5' : 'p-3.5 rounded-xl space-y-3'}
      style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
    >
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <span className="caps shrink-0">关联 Codex 项目与对话</span>
          {matchedLabel && (
            <span
              className="mono text-[10.5px] px-2 py-0.5 rounded-full truncate max-w-[230px]"
              style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              title={`已匹配本地 Codex 项目：${matchedLabel}`}
            >
              匹配项目：{matchedLabel}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          aria-label="刷新 Codex 对话列表"
          title="重新扫描本地 Codex 项目与对话"
          className="opacity-70 hover:opacity-100 p-1 shrink-0 disabled:opacity-40"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {/* 三态会话模式开关（使用 min-height + 上下内边距自适应高度，严禁固定 height） */}
      <div
        className="grid grid-cols-3 gap-1.5 items-stretch"
        role="group"
        aria-label="Codex 会话关联模式"
      >
        {SESSION_MODE_OPTIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onSessionModeChange(item.id)}
            className="bl-choice-btn justify-center flex-wrap gap-1 text-xs"
            style={{
              minHeight: compact ? 32 : 34,
              height: 'auto',
              padding: compact ? '6px 8px' : '7px 10px',
              lineHeight: 1.3,
            }}
            data-active={sessionMode === item.id ? 'true' : undefined}
            aria-pressed={sessionMode === item.id}
            title={item.hint}
          >
            <span className="whitespace-nowrap">{item.label}</span>
            {item.badge && (
              <span className="mono text-[9.5px] opacity-80 whitespace-nowrap">{item.badge}</span>
            )}
          </button>
        ))}
      </div>

      <p className="text-[11px] leading-relaxed" style={{ color: 'var(--muted)' }}>
        {activeHint}
      </p>

      {showRaceResumeNotice && (
        <div
          role="status"
          data-race-resume-notice="true"
          className="p-2 rounded-lg text-[11px] leading-relaxed"
          style={{
            background: 'rgba(217, 119, 6, 0.12)',
            color: '#b45309',
            border: '1px solid rgba(217, 119, 6, 0.35)',
          }}
        >
          多方案赛马并行执行时将自动改为「分叉继承」，为每路方案创建独立子会话，避免并发写乱同一原对话。
        </div>
      )}

      {sessionMode !== 'new' && (
        <div className="space-y-2 pt-0.5">
          <div>
            <label className="caps block mb-1">Codex 项目范围</label>
            <LiquidSelect
              value={projectId}
              options={projectOptions}
              onChange={onProjectIdChange}
              ariaLabel="关联 Codex 项目"
              size="md"
              fullWidth
              maxMenuWidth={460}
              className="text-xs"
            />
          </div>

          <div>
            <label className="caps block mb-1">选择历史对话</label>
            <LiquidSelect
              value={sessionId}
              options={sessionOptions}
              onChange={(val) => {
                const matched = sessions.find((s) => s.id === val);
                onSelectSession(val, matched?.title || '');
              }}
              ariaLabel="关联 Codex 对话"
              size="md"
              fullWidth
              disabled={loading}
              maxMenuWidth={460}
              className="text-xs"
            />
          </div>

          <div>
            <input
              type="text"
              value={sessionId}
              onChange={(e) => {
                const nextId = e.target.value;
                const matched = sessions.find((s) => s.id === nextId.trim());
                onSelectSession(nextId, matched?.title || '');
              }}
              aria-label="手动输入 Codex 对话 ID"
              placeholder="或直接粘贴 Codex 会话 UUID（如 01a21b9e-...）"
              className="sheet-input w-full h-7 text-[11px] mono"
            />
          </div>
        </div>
      )}

      {(error || data?.warning) && (
        <div className="text-[11px] leading-relaxed" style={{ color: '#d97706' }}>
          {error || data?.warning}
        </div>
      )}
    </div>
  );
};
