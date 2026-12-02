import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  ExternalLink,
  Flame,
  ImageOff,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { api } from '../../api';
import { useRepoStore, useTaskStore, useUiStore } from '../../stores';
import {
  TASK_AGENT_IDS,
  type AnnotatedRegion,
  type CodexReasoningEffort,
  type CodexSessionMode,
  type CodexSessionsResponse,
  type PickedElement,
  type RaceAttemptInput,
  type TaskAgentId,
  type TaskKind,
} from '../../types';
import { LiquidSelect, type LiquidSelectOption } from '../../ui/LiquidSelect';
import { Modal } from '../../ui/Modal';
import { copyText } from '../../ui/clipboard';
import {
  CLAUDE_CODE_COMPLIANCE_NOTICE,
  formatShortAgentVersion,
  getAgentMeta,
  getEffectiveDefaultAgent,
  getInitialComposerAgent,
  isSafeAgentDocsUrl,
  resolveAgentStatuses,
} from '../../ui/taskAgentsMeta';
import { formatPickedSourceLocation } from '../compare/lib/pickedElement';
import {
  CODEX_MODEL_PRESETS,
  CODEX_REASONING_EFFORT_OPTIONS,
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_REASONING_EFFORT,
} from '../settings/codexPresets';
import { CodexSessionBindingFields } from './CodexSessionBindingFields';

interface RaceAttemptDraft {
  agent: TaskAgentId;
  label: string;
  model: string;
  reasoningEffort: '' | CodexReasoningEffort;
  instructionSuffix: string;
}

function defaultRaceAttempts(defaultAgent: TaskAgentId): RaceAttemptDraft[] {
  return [
    { agent: defaultAgent, label: '方案 A', model: '', reasoningEffort: '', instructionSuffix: '' },
    { agent: defaultAgent, label: '方案 B', model: '', reasoningEffort: '', instructionSuffix: '' },
    { agent: defaultAgent, label: '方案 C', model: '', reasoningEffort: '', instructionSuffix: '' },
  ];
}

const TASK_KIND_OPTIONS: Array<{ id: TaskKind; label: string; hint: string }> = [
  { id: 'visual-fix', label: '视觉修复', hint: '按批注区域精确修改样式、布局或文案' },
  { id: 'code-change', label: '代码改动', hint: '功能调整或组件改造，保证类型检查通过' },
  { id: 'review', label: '只读审查', hint: '仅分析视觉一致性、可访问性与性能，不修改文件' },
  { id: 'cleanup', label: '代码清理', hint: '清理冗余代码（强制先出方案，确认后再修改）' },
];

const TASK_MODE_OPTIONS: Array<{
  id: 'direct' | 'plan-first';
  label: string;
  hint: string;
}> = [
  { id: 'direct', label: '直接执行', hint: '在独立 worktree 中执行修改并生成任务分支' },
  { id: 'plan-first', label: '先出方案', hint: '先只读分析定位并输出方案，经确认后再执行修改' },
];

function formatRegionTitle(region: AnnotatedRegion): string {
  const trimmed = region.title?.trim();
  return trimmed || `未命名批注 #${region.id}`;
}

function buildDefaultInstruction(
  regions: AnnotatedRegion[],
  pickedElements?: PickedElement[],
): string {
  const sections: string[] = [];
  if (regions.length > 0) {
    const lines = regions.map((r, idx) => {
      const regionTitle = formatRegionTitle(r);
      const parts = [`${idx + 1}. 【区域 ${r.id} · ${regionTitle}】（${r.category}）${r.description}`];
      if (r.beforeDesc || r.afterDesc) {
        parts.push(`   改前：${r.beforeDesc || '—'} → 改后：${r.afterDesc || '—'}`);
      }
      return parts.join('\n');
    });
    sections.push(`请根据批注定位并修复以下视觉问题：\n${lines.join('\n')}`);
  }
  if (pickedElements && pickedElements.length > 0) {
    // 默认指令不拼接自由文本源码路径，避免未经过 worktree 校验的路径滞留于 instruction；
    // 经服务端净化的源码位置统一由 context.md 的 pickedElements 结构化段落承载。
    const lines = pickedElements.map((el, idx) => {
      const label = el.text ? `「${el.text}」` : '';
      return `${idx + 1}. <${el.tag}>${label} · 选择器 \`${el.selector}\``;
    });
    sections.push(`请定位并修改以下点选元素：\n${lines.join('\n')}`);
  }
  return sections.join('\n\n');
}

export const TaskComposer: React.FC = () => {
  const draft = useTaskStore((s) => s.composerDraft);
  const agentStatus = useTaskStore((s) => s.agentStatus);
  const closeComposer = useTaskStore((s) => s.closeComposer);
  const createTask = useTaskStore((s) => s.createTask);
  const createRace = useTaskStore((s) => s.createRace);
  const repo = useRepoStore((s) => s.repo);
  const config = useRepoStore((s) => s.config);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);

  const hasLiveAgentStatus = agentStatus !== null;
  const agentStatuses = useMemo(
    () => resolveAgentStatuses(agentStatus, config),
    [agentStatus, config],
  );
  const defaultAgent = useMemo(
    () => getEffectiveDefaultAgent(agentStatus, config),
    [agentStatus, config],
  );

  const branchOptions = useMemo(
    () => (repo?.branches ?? []).filter((b) => !b.isWorkingTree),
    [repo?.branches],
  );
  const globalCodexModel = config?.agent?.codexModel || DEFAULT_CODEX_MODEL;
  const globalCodexEffort = config?.agent?.codexReasoningEffort || DEFAULT_CODEX_REASONING_EFFORT;

  const [selectedAgent, setSelectedAgent] = useState<TaskAgentId>('codex');
  const [raceAgentsTouched, setRaceAgentsTouched] = useState(false);
  const [kind, setKind] = useState<TaskKind>('visual-fix');
  const [mode, setMode] = useState<'direct' | 'plan-first'>('direct');
  const [strategy, setStrategy] = useState<'single' | 'race'>('single');
  const [singleModel, setSingleModel] = useState('');
  const [singleEffort, setSingleEffort] = useState<'' | CodexReasoningEffort>('');
  const [raceCount, setRaceCount] = useState<2 | 3>(2);
  const [raceAttempts, setRaceAttempts] = useState<RaceAttemptDraft[]>(() =>
    defaultRaceAttempts('codex'),
  );
  const [sourceRef, setSourceRef] = useState('');
  const [sourceSha, setSourceSha] = useState('');
  const [title, setTitle] = useState('');
  const [instruction, setInstruction] = useState('');
  const [sessionMode, setSessionMode] = useState<CodexSessionMode>('new');
  const [projectId, setProjectId] = useState('');
  const [baseSessionId, setBaseSessionId] = useState('');
  const [baseSessionTitle, setBaseSessionTitle] = useState('');
  const [sessionsData, setSessionsData] = useState<CodexSessionsResponse | null>(null);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedCmdAgent, setCopiedCmdAgent] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const instructionRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!draft) return;
    const latestAgentStatus = useTaskStore.getState().agentStatus;
    const latestConfig = useRepoStore.getState().config;
    const latestStatuses = resolveAgentStatuses(latestAgentStatus, latestConfig);
    const latestDefault = getEffectiveDefaultAgent(latestAgentStatus, latestConfig);
    const initialAgent = getInitialComposerAgent(
      latestStatuses,
      latestDefault,
      latestAgentStatus !== null,
    );

    setSelectedAgent(initialAgent);
    setRaceAgentsTouched(false);
    const nextKind = draft.defaultKind ?? 'visual-fix';
    setKind(nextKind);
    setMode(nextKind === 'cleanup' ? 'plan-first' : 'direct');
    setStrategy('single');
    setSingleModel('');
    setSingleEffort('');
    setRaceCount(2);
    setRaceAttempts(defaultRaceAttempts(initialAgent));
    const safeSource =
      draft.sourceRef && draft.sourceRef !== '__working__'
        ? draft.sourceRef
        : draft.requireExplicitSourceRef
          ? ''
          : repo?.baseBranch || branchOptions[0]?.ref || 'main';
    setSourceRef(safeSource);
    const cleanSha = draft.sourceSha?.trim() || '';
    const validSha = /^[0-9a-f]{7,40}$/i.test(cleanSha) ? cleanSha : '';
    setSourceSha(validSha);
    const picked = draft.pickedElements ?? [];
    setTitle(
      draft.defaultTitle ||
        (draft.regions.length === 1
          ? formatRegionTitle(draft.regions[0])
          : draft.regions.length > 1
            ? `修复 ${draft.regions.length} 处视觉批注`
            : picked.length === 1
              ? `调整 ${picked[0].source?.component || `<${picked[0].tag}>`} 样式`
              : picked.length > 1
                ? `调整 ${picked.length} 处点选元素`
                : ''),
    );
    setInstruction(
      draft.defaultInstruction || buildDefaultInstruction(draft.regions, draft.pickedElements),
    );
    const repoConfig = latestConfig?.repoConfig;
    const defaultLinked = Boolean(
      repoConfig?.codexSessionId &&
        (repoConfig.codexSessionMode === 'fork' || repoConfig.codexSessionMode === 'resume'),
    );
    setProjectId(repoConfig?.codexProjectId || '');
    setSessionMode(defaultLinked ? repoConfig!.codexSessionMode! : 'new');
    setBaseSessionId(defaultLinked ? repoConfig!.codexSessionId || '' : '');
    setBaseSessionTitle(defaultLinked ? repoConfig!.codexSessionTitle || '' : '');
    // 需显式选择源分支、指定基线提交、代码清理或继承关联会话时自动展开高级选项
    setAdvancedOpen(
      Boolean(
        draft.requireExplicitSourceRef ||
          !safeSource ||
          validSha ||
          (defaultLinked && initialAgent === 'codex') ||
          nextKind === 'cleanup',
      ),
    );
    setSessionsError(null);
    setError(null);
    setSubmitting(false);
    setCopiedCmdAgent(null);
    window.setTimeout(() => {
      instructionRef.current?.focus();
    }, 0);
  }, [draft, repo?.baseBranch, branchOptions]);

  const isRace = strategy === 'race' && kind !== 'review';
  const activeRaceAttempts = useMemo(
    () => raceAttempts.slice(0, raceCount),
    [raceAttempts, raceCount],
  );
  const needsCodexSession = isRace
    ? activeRaceAttempts.some((a) => a.agent === 'codex')
    : selectedAgent === 'codex';

  useEffect(() => {
    if (!draft || !needsCodexSession) return;
    let cancelled = false;
    setLoadingSessions(true);
    setSessionsError(null);
    api
      .getCodexSessions({
        projectId: projectId.trim() || undefined,
      })
      .then((res) => {
        if (cancelled) return;
        setSessionsData(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setSessionsError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingSessions(false);
      });
    return () => {
      cancelled = true;
    };
  }, [draft, needsCodexSession, projectId, refreshNonce]);

  if (!draft) return null;

  const selectedAgentStatus = agentStatuses[selectedAgent];
  const selectedAgentMeta = getAgentMeta(selectedAgent);

  const activeAgentIds: TaskAgentId[] = isRace
    ? Array.from(new Set(activeRaceAttempts.map((a) => a.agent)))
    : [selectedAgent];

  const uninstalledActiveIds = hasLiveAgentStatus
    ? activeAgentIds.filter((id) => !agentStatuses[id].installed)
    : [];
  const hasUninstalledSelection = uninstalledActiveIds.length > 0;

  const claudeCodeActive = activeAgentIds.includes('claude-code');
  const claudeComplianceNotice =
    agentStatuses['claude-code'].capabilities.complianceNotice || CLAUDE_CODE_COMPLIANCE_NOTICE;

  const hasVisualContext = draft.regions.length > 0 || Boolean(draft.annotationCacheKey);
  const noImageAttachmentAgents = hasVisualContext
    ? activeAgentIds.filter((id) => !agentStatuses[id].capabilities.imageAttachments)
    : [];

  const unauthorizedWriteAgents =
    kind !== 'review'
      ? activeAgentIds.filter((id) => id !== 'codex' && !agentStatuses[id].allowWorkspaceWrite)
      : [];

  const handleSelectTopAgent = (id: TaskAgentId) => {
    setSelectedAgent(id);
    if (!agentStatuses[id].capabilities.reasoningEffort) {
      setSingleEffort('');
    }
    if (!raceAgentsTouched) {
      setRaceAttempts((prev) =>
        prev.map((item) => ({
          ...item,
          agent: id,
          reasoningEffort: agentStatuses[id].capabilities.reasoningEffort
            ? item.reasoningEffort
            : '',
        })),
      );
    }
  };

  const updateAttempt = (idx: number, patch: Partial<RaceAttemptDraft>) => {
    setRaceAttempts((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        const next = { ...item, ...patch };
        if (patch.agent && !agentStatuses[patch.agent].capabilities.reasoningEffort) {
          next.reasoningEffort = '';
        }
        return next;
      }),
    );
  };

  const handleCopyInstallCmd = async (agentId: TaskAgentId, cmd: string) => {
    const ok = await copyText(cmd);
    if (!ok) return;
    setCopiedCmdAgent(agentId);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedCmdAgent(null);
    }, 1800);
  };

  const handleJumpToAgentSettings = () => {
    setSettingsOpen(true, 'agent');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!instruction.trim()) {
      setError('请填写任务指令');
      return;
    }
    if (!sourceRef.trim()) {
      setError('请选择源分支');
      return;
    }
    if (hasUninstalledSelection) {
      const names = uninstalledActiveIds.map((id) => getAgentMeta(id).label).join('、');
      setError(`${names} 尚未安装，请先在本机安装或切换为已就绪的编程助手 CLI`);
      return;
    }
    if (needsCodexSession && sessionMode !== 'new' && !baseSessionId.trim()) {
      setError('选择分叉或续接模式时，请先选择或输入要关联的 Codex 对话 ID');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const pickedElements =
        draft.pickedElements && draft.pickedElements.length > 0 ? draft.pickedElements : undefined;
      const racing = strategy === 'race' && kind !== 'review';
      const effectiveSessionMode: CodexSessionMode =
        racing && sessionMode === 'resume' ? 'fork' : sessionMode;
      const sharedPayload = {
        kind,
        title: title.trim() || undefined,
        instruction: instruction.trim(),
        sourceRef: sourceRef.trim(),
        ...(sourceSha ? { sourceSha } : {}),
        mode,
        ...(needsCodexSession
          ? {
              sessionMode: effectiveSessionMode,
              ...(effectiveSessionMode !== 'new'
                ? {
                    baseSessionId: baseSessionId.trim(),
                    baseSessionTitle: baseSessionTitle.trim() || undefined,
                  }
                : {}),
            }
          : {}),
        annotationCacheKey: draft.annotationCacheKey,
        context: {
          route: draft.route,
          viewport: draft.viewport,
          regions: draft.regions,
          ...(pickedElements ? { pickedElements } : {}),
          compareWith:
            draft.compareWith && draft.compareWith !== '__working__'
              ? draft.compareWith
              : undefined,
        },
      };

      if (racing) {
        const attempts: RaceAttemptInput[] = activeRaceAttempts.map((a) => {
          const canEffort = agentStatuses[a.agent].capabilities.reasoningEffort;
          return {
            agent: a.agent,
            ...(a.label.trim() ? { label: a.label.trim() } : {}),
            ...(a.model.trim() ? { model: a.model.trim() } : {}),
            ...(canEffort && a.reasoningEffort ? { reasoningEffort: a.reasoningEffort } : {}),
            ...(a.instructionSuffix.trim()
              ? { instructionSuffix: a.instructionSuffix.trim() }
              : {}),
          };
        });
        await createRace({
          ...sharedPayload,
          agent: attempts[0]?.agent ?? selectedAgent,
          attempts,
        });
      } else {
        await createTask({
          ...sharedPayload,
          agent: selectedAgent,
          ...(singleModel.trim() ? { model: singleModel.trim() } : {}),
          ...(selectedAgentStatus.capabilities.reasoningEffort && singleEffort
            ? { reasoningEffort: singleEffort }
            : {}),
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const modeLabel = mode === 'plan-first' ? '先出方案' : '直接执行';
  const strategyLabel = isRace ? `${raceCount} 路赛马` : '单方案';
  const sessionLabel =
    sessionMode === 'fork'
      ? '分叉继承'
      : sessionMode === 'resume'
        ? '直接续接'
        : '独立新会话';
  const advancedSummary = [
    sourceRef || '待选分支',
    strategyLabel,
    modeLabel,
    needsCodexSession ? sessionLabel : null,
    !isRace && singleModel.trim() ? singleModel.trim() : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const sourceBranchOptions: LiquidSelectOption[] = [
    ...(sourceRef && !branchOptions.some((b) => b.ref === sourceRef)
      ? [{ value: sourceRef, label: sourceRef }]
      : []),
    ...branchOptions.map((b) => ({ value: b.ref, label: b.label })),
  ];

  const getEffortOptionsForAgent = (
    agentId: TaskAgentId,
    compactLabel: boolean,
  ): LiquidSelectOption<'' | CodexReasoningEffort>[] => {
    const st = agentStatuses[agentId];
    const configuredEffort =
      st.reasoningEffort || (agentId === 'codex' ? globalCodexEffort : undefined);
    const defaultLabel = configuredEffort
      ? compactLabel
        ? `全局 (${configuredEffort})`
        : `沿用全局 (${configuredEffort})`
      : '沿用 CLI 默认';
    return [
      { value: '', label: defaultLabel },
      ...CODEX_REASONING_EFFORT_OPTIONS.map((opt) => ({ value: opt.id, label: opt.label })),
    ];
  };

  const raceAgentOptions: LiquidSelectOption<TaskAgentId>[] = TASK_AGENT_IDS.map((id) => {
    const st = agentStatuses[id];
    const meta = getAgentMeta(id);
    const ver = formatShortAgentVersion(st.version);
    return {
      value: id,
      label: meta.label,
      hint: hasLiveAgentStatus ? (st.installed ? ver || '已就绪' : '未安装') : undefined,
    };
  });

  const getModelPlaceholder = (agentId: TaskAgentId, compactLabel: boolean): string => {
    const st = agentStatuses[agentId];
    const meta = getAgentMeta(agentId);
    if (agentId === 'codex') {
      const m = st.model || globalCodexModel;
      return compactLabel ? `全局 (${m})` : `沿用全局 (${m})`;
    }
    if (st.model) {
      return compactLabel ? `默认 (${st.model})` : `沿用设置 (${st.model})`;
    }
    return compactLabel ? `如 ${meta.modelPlaceholder}` : `留空使用 CLI 默认（如 ${meta.modelPlaceholder}）`;
  };

  const modalTitle = isRace
    ? '多方案赛马 · 跨 Agent 并行对比'
    : `派发任务 · ${selectedAgentMeta.label}`;

  const submitDisabled = submitting || !instruction.trim() || hasUninstalledSelection;

  return (
    <Modal
      open
      title={modalTitle}
      maxWidthClass="max-w-xl"
      onClose={closeComposer}
      footer={
        <>
          <button type="button" onClick={closeComposer} disabled={submitting} className="sheet-btn">
            取消
          </button>
          <button
            type="submit"
            form="bl-task-composer-form"
            disabled={submitDisabled}
            title={
              hasUninstalledSelection
                ? '所选编程助手尚未安装，请先安装或切换为已就绪的 CLI'
                : undefined
            }
            className="sheet-btn sheet-btn-primary disabled:opacity-40"
          >
            {isRace ? <Flame size={13} /> : <Sparkles size={13} />}
            <span>
              {submitting
                ? '派发中…'
                : isRace
                  ? `并行启动 ${raceCount} 路赛马`
                  : `交给 ${selectedAgentMeta.shortLabel} 执行`}
            </span>
          </button>
        </>
      }
    >
      <form
        ref={formRef}
        id="bl-task-composer-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-3.5 text-xs"
      >
        {/* 顶部「执行 Agent」5 官方 CLI 选择器 */}
        <div className="space-y-1.5" data-testid="composer-agent-selector">
          <div className="flex items-center justify-between gap-2">
            <span className="caps">执行 Agent</span>
            <span className="text-[11px]" style={{ color: 'var(--faint)' }}>
              {isRace
                ? '赛马模式可在下方为每路方案独立切换 Agent'
                : `默认：${getAgentMeta(defaultAgent).shortLabel}`}
            </span>
          </div>
          <div className="bl-composer-agent-grid" role="radiogroup" aria-label="选择执行 Agent">
            {TASK_AGENT_IDS.map((id) => {
              const st = agentStatuses[id];
              const meta = getAgentMeta(id);
              const active = !isRace ? selectedAgent === id : activeAgentIds.includes(id);
              const ver = formatShortAgentVersion(st.version);
              const statusText = hasLiveAgentStatus
                ? st.installed
                  ? ver || '已就绪'
                  : '未安装'
                : meta.binaryName;

              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-composer-agent={id}
                  data-active={active ? 'true' : undefined}
                  data-installed={hasLiveAgentStatus ? (st.installed ? 'true' : 'false') : undefined}
                  onClick={() => handleSelectTopAgent(id)}
                  className="bl-composer-agent-card"
                  title={
                    hasLiveAgentStatus && !st.installed
                      ? `${meta.label} 尚未安装（点击查看安装命令）`
                      : `${meta.label}${ver ? ` · ${ver}` : ''}`
                  }
                >
                  <div className="flex items-center gap-1.5 w-full min-w-0">
                    <span
                      className="bl-agent-dot"
                      style={{
                        background: hasLiveAgentStatus
                          ? st.installed
                            ? '#30d158'
                            : 'var(--faint)'
                          : meta.colorToken,
                      }}
                      aria-hidden="true"
                    />
                    <span className="font-semibold text-[11.5px] truncate">{meta.label}</span>
                  </div>
                  <span
                    className="mono text-[10px] truncate w-full pl-3"
                    style={{
                      color:
                        hasLiveAgentStatus && !st.installed
                          ? 'var(--faint)'
                          : 'var(--muted)',
                    }}
                  >
                    {statusText}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 未安装提示与一键复制安装命令 */}
        {hasUninstalledSelection && (
          <div
            role="status"
            data-testid="composer-uninstalled-notice"
            className="p-2.5 rounded-xl space-y-2 text-[11.5px]"
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--hair-strong)',
            }}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: '#d97706' }}>
                <AlertTriangle size={13} className="shrink-0" />
                <span>
                  {uninstalledActiveIds.map((id) => getAgentMeta(id).label).join('、')} 尚未安装
                </span>
              </span>
              <button
                type="button"
                onClick={handleJumpToAgentSettings}
                className="text-[11px] font-medium hover:underline underline-offset-2"
                style={{ color: 'var(--accent)' }}
              >
                前往编程助手设置 →
              </button>
            </div>
            <div className="space-y-1.5">
              {uninstalledActiveIds.map((id) => {
                const st = agentStatuses[id];
                const meta = getAgentMeta(id);
                const cmd = st.installCommand || meta.installCommand;
                const safeDocs = isSafeAgentDocsUrl(st.docsUrl) ? st.docsUrl : null;
                const copied = copiedCmdAgent === id;
                return (
                  <div key={id} className="flex items-center gap-2 flex-wrap">
                    <div
                      className="flex-1 min-w-[200px] flex items-center justify-between gap-2 px-2 py-1 rounded-lg"
                      style={{ background: 'var(--bg)', border: '1px solid var(--hair)' }}
                    >
                      <code className="mono text-[11px] truncate select-all">{cmd}</code>
                      <button
                        type="button"
                        data-testid={`composer-copy-install-${id}`}
                        onClick={() => void handleCopyInstallCmd(id, cmd)}
                        className="inline-flex items-center gap-1 text-[10.5px] font-medium shrink-0"
                        style={{ color: 'var(--accent)' }}
                      >
                        {copied ? <Check size={11} /> : <Copy size={11} />}
                        <span>{copied ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                    {safeDocs && (
                      <a
                        href={safeDocs}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] hover:underline shrink-0"
                        style={{ color: 'var(--muted)' }}
                      >
                        <span>官方文档</span>
                        <ExternalLink size={10.5} />
                      </a>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Claude Code 显式合规提示（REQ-053） */}
        {claudeCodeActive && (
          <div
            role="note"
            data-testid="composer-claude-compliance-notice"
            className="bl-compliance-notice"
          >
            <ShieldAlert size={14} className="shrink-0 mt-0.5" style={{ color: '#d97706' }} />
            <div className="space-y-0.5 min-w-0">
              <div className="bl-compliance-notice-title">Claude Code 合规与计费建议</div>
              <p className="m-0 text-[11px]" style={{ color: 'var(--muted)' }}>
                {claudeComplianceNotice}
              </p>
            </div>
          </div>
        )}

        {/* 非 Codex 写入授权提示 */}
        {unauthorizedWriteAgents.length > 0 && (
          <div
            role="status"
            data-testid="composer-workspace-write-notice"
            className="bl-compliance-notice"
          >
            <AlertTriangle size={14} className="shrink-0 mt-0.5" style={{ color: '#d97706' }} />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="m-0 text-[11px]" style={{ color: 'var(--ink)' }}>
                {mode === 'direct'
                  ? `${unauthorizedWriteAgents.map((id) => getAgentMeta(id).label).join('、')} 尚未开启「工作区写入授权」，直接执行写入文件可能受限（切换为「先出方案」只读分析不受影响）。`
                  : `${unauthorizedWriteAgents.map((id) => getAgentMeta(id).label).join('、')} 当前「先出方案」只读阶段不受影响；确认执行改动前，请在设置页开启工作区写入授权。`}
              </p>
              <button
                type="button"
                onClick={handleJumpToAgentSettings}
                data-testid="composer-open-write-auth-btn"
                className="text-[11px] font-medium hover:underline underline-offset-2"
                style={{ color: 'var(--accent)' }}
              >
                前往设置开启工作区写入授权 →
              </button>
            </div>
          </div>
        )}

        {/* 不支持直接传图附件时的柔和提示 */}
        {noImageAttachmentAgents.length > 0 && (
          <div
            role="note"
            data-testid="composer-image-attachment-hint"
            className="bl-soft-info-notice"
          >
            <ImageOff size={13} className="shrink-0 mt-0.5 opacity-75" />
            <span>
              {noImageAttachmentAgents.map((id) => getAgentMeta(id).label).join('、')} 暂不支持直接传入图片附件，将通过任务上下文中的截图路径与 DOM / 红框信息定位视觉改动。
            </span>
          </div>
        )}

        {draft.regions.length > 0 && (
          <div
            className="p-3 rounded-xl space-y-1.5"
            style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="caps">附带视觉批注上下文</span>
              <span className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
                {draft.route || '/'} ·{' '}
                {draft.viewport ? `${draft.viewport.width}×${draft.viewport.height}` : '1280×800'}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {draft.regions.map((r) => (
                <span
                  key={r.id}
                  className="mono text-[11px] px-2 py-0.5 rounded-full"
                  style={{
                    background: 'var(--accent-soft)',
                    color: 'var(--accent)',
                  }}
                >
                  #{r.id} {formatRegionTitle(r)}
                </span>
              ))}
            </div>
          </div>
        )}

        {draft.pickedElements && draft.pickedElements.length > 0 && (
          <div
            className="p-3 rounded-xl space-y-1.5"
            style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="caps inline-flex items-center gap-1">
                <Crosshair size={11} />
                <span>附带点选元素（{draft.pickedElements.length}）</span>
              </span>
              <span className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
                {draft.route || '/'} ·{' '}
                {draft.viewport ? `${draft.viewport.width}×${draft.viewport.height}` : '1280×800'}
              </span>
            </div>
            <div className="space-y-1">
              {draft.pickedElements.map((el, idx) => (
                <div
                  key={`${el.selector}-${idx}`}
                  className="flex items-center justify-between gap-2 text-[11px] px-2 py-1 rounded-lg"
                  style={{ background: 'var(--bg)', border: '1px solid var(--hair)' }}
                >
                  <span className="mono truncate" style={{ color: 'var(--ink)' }}>
                    #{idx + 1} &lt;{el.tag}&gt; {el.selector}
                  </span>
                  <span
                    className="mono text-[10.5px] shrink-0"
                    style={{ color: el.source ? 'var(--accent)' : 'var(--muted)' }}
                  >
                    {el.source ? formatPickedSourceLocation(el.source) : '未定位源码'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 首屏核心区：任务指令直达输入框（默认聚焦，支持 ⌘/Ctrl + Enter 提交） */}
        <div>
          <div className="flex items-center justify-between gap-2 mb-1">
            <label className="caps" htmlFor="bl-task-instruction">
              任务指令
            </label>
            <span className="mono text-[10.5px]" style={{ color: 'var(--faint)' }}>
              ⌘/Ctrl + Enter 直接提交
            </span>
          </div>
          <textarea
            ref={instructionRef}
            id="bl-task-instruction"
            autoFocus
            value={instruction}
            onChange={(e) => {
              const next = e.target.value;
              setInstruction(next);
              if (error === '请填写任务指令' && next.trim()) {
                setError(null);
              }
            }}
            onKeyDown={(e) => {
              if (
                (e.metaKey || e.ctrlKey) &&
                e.key === 'Enter' &&
                !submitDisabled
              ) {
                e.preventDefault();
                formRef.current?.requestSubmit();
              }
            }}
            rows={5}
            placeholder={`描述需要 ${selectedAgentMeta.shortLabel} 修改的视觉细节或代码改动…`}
            className="w-full p-3 text-xs leading-relaxed rounded-xl outline-none resize-y"
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--hair-strong)',
              color: 'var(--ink)',
            }}
          />
        </div>

        {/* 折叠式高级执行选项：默认收起为单行摘要条，按需展开编辑 */}
        <details
          open={advancedOpen}
          data-testid="task-composer-advanced"
          className="rounded-xl overflow-hidden"
          style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
        >
          <summary
            onClick={(e) => {
              e.preventDefault();
              setAdvancedOpen((v) => !v);
            }}
            className="px-3 py-2 cursor-pointer select-none flex items-center justify-between gap-2 list-none"
          >
            <span
              className="inline-flex items-center gap-1.5 font-medium shrink-0"
              style={{ color: 'var(--ink)' }}
            >
              {advancedOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <SlidersHorizontal size={12} style={{ color: 'var(--accent)' }} />
              <span>高级执行选项</span>
            </span>
            <span
              className="mono text-[11px] truncate"
              style={{ color: !sourceRef ? 'var(--redline, var(--accent))' : 'var(--muted)' }}
              title={advancedSummary}
            >
              {advancedSummary}
            </span>
          </summary>

          <div
            className="px-3 pb-3 pt-3 space-y-3.5"
            style={{ borderTop: '1px solid var(--hair)', background: 'var(--bg)' }}
          >
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="caps block mb-1">基准源分支</label>
                <LiquidSelect
                  value={sourceRef}
                  options={sourceBranchOptions}
                  onChange={(nextRef) => {
                    setSourceRef(nextRef);
                    if (error === '请选择源分支' && nextRef.trim()) {
                      setError(null);
                    }
                  }}
                  ariaLabel="基准源分支"
                  placeholder="请选择源分支"
                  size="md"
                  fullWidth
                  className="text-xs mono"
                />
                {sourceSha && (
                  <div
                    className="flex items-center justify-between gap-2 mt-1.5 px-2 py-0.5 rounded-lg text-[10.5px] mono"
                    style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
                    data-testid="task-composer-source-sha"
                  >
                    <span style={{ color: 'var(--muted)' }}>
                      精确基线提交：<code>{sourceSha.slice(0, 7)}</code>
                    </span>
                    <button
                      type="button"
                      onClick={() => setSourceSha('')}
                      className="text-[10.5px] sheet-link"
                      title="改为跟随分支最新提交"
                    >
                      清除
                    </button>
                  </div>
                )}
              </div>
              <div>
                <label className="caps block mb-1">任务标题（可选）</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="用于生成 bl/task-* 分支名"
                  className="sheet-input w-full h-8 text-xs"
                />
              </div>
            </div>

            <div>
              <div className="caps mb-1.5">任务类型</div>
              <div className="grid grid-cols-2 gap-2">
                {TASK_KIND_OPTIONS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setKind(item.id);
                      if (item.id === 'cleanup') {
                        setMode('plan-first');
                        setAdvancedOpen(true);
                      }
                      if (item.id === 'review') setStrategy('single');
                    }}
                    className="bl-choice-btn flex items-center justify-between gap-2"
                    data-active={kind === item.id ? 'true' : undefined}
                    title={item.hint}
                  >
                    <span>{item.label}</span>
                    {item.id === 'cleanup' && (
                      <span className="mono text-[10px] opacity-75">先出方案</span>
                    )}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="caps mb-1.5">执行模式</div>
              <div className="grid grid-cols-2 gap-2">
                {TASK_MODE_OPTIONS.map((item) => {
                  const disabled = kind === 'cleanup' && item.id === 'direct';
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => setMode(item.id)}
                      className="bl-choice-btn flex items-center justify-between gap-2 disabled:opacity-40"
                      data-active={mode === item.id ? 'true' : undefined}
                      title={disabled ? '代码清理任务强制采用「先出方案」模式' : item.hint}
                    >
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 执行策略：单方案 vs 跨 Agent 多方案赛马（2–3 路并行） */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="caps">执行策略</span>
                {kind === 'review' && (
                  <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
                    只读审查不支持多方案赛马
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setStrategy('single')}
                  className="bl-choice-btn flex items-center justify-between gap-2"
                  data-active={!isRace ? 'true' : undefined}
                >
                  <span>单方案执行</span>
                </button>
                <button
                  type="button"
                  disabled={kind === 'review'}
                  onClick={() => {
                    setStrategy('race');
                    setAdvancedOpen(true);
                  }}
                  className="bl-choice-btn flex items-center justify-between gap-2 disabled:opacity-40"
                  data-active={isRace ? 'true' : undefined}
                  title={
                    kind === 'review'
                      ? '只读审查不支持多方案赛马'
                      : '同时启动 2–3 路独立分支方案并行实现，支持混选不同 Agent 同场赛马对比'
                  }
                >
                  <span>多方案赛马（2–3 路并行）</span>
                </button>
              </div>

              <datalist id="bl-codex-model-presets">
                {CODEX_MODEL_PRESETS.map((preset) => (
                  <option key={preset} value={preset} />
                ))}
              </datalist>

              {!isRace ? (
                <div
                  className={`p-2.5 rounded-xl grid gap-2.5 ${
                    selectedAgentStatus.capabilities.reasoningEffort ? 'grid-cols-2' : 'grid-cols-1'
                  }`}
                  style={{ background: 'var(--surface)', border: '1px solid var(--hair)' }}
                >
                  <div>
                    <label className="block text-[11px] mb-1" style={{ color: 'var(--muted)' }}>
                      本次模型覆盖（可选）
                    </label>
                    <input
                      type="text"
                      list={selectedAgent === 'codex' ? 'bl-codex-model-presets' : undefined}
                      aria-label="本次模型覆盖"
                      value={singleModel}
                      onChange={(e) => setSingleModel(e.target.value)}
                      placeholder={getModelPlaceholder(selectedAgent, false)}
                      className="sheet-input w-full h-7 text-[11.5px] mono"
                    />
                  </div>
                  {selectedAgentStatus.capabilities.reasoningEffort && (
                    <div>
                      <label className="block text-[11px] mb-1" style={{ color: 'var(--muted)' }}>
                        本次推理强度（可选）
                      </label>
                      <LiquidSelect
                        ariaLabel="本次推理强度覆盖"
                        value={singleEffort}
                        options={getEffortOptionsForAgent(selectedAgent, false)}
                        onChange={setSingleEffort}
                        size="sm"
                        fullWidth
                        className="text-[11.5px] mono"
                      />
                    </div>
                  )}
                </div>
              ) : (
                <div
                  className="p-3 rounded-xl space-y-2.5"
                  style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="caps">并行方案数（支持跨 Agent 混选）</span>
                    <div className="inline-flex items-center gap-1.5">
                      {([2, 3] as const).map((cnt) => (
                        <button
                          key={cnt}
                          type="button"
                          onClick={() => setRaceCount(cnt)}
                          aria-pressed={raceCount === cnt}
                          className="mono text-[11px] px-2.5 py-0.5 rounded-full transition-colors"
                          style={{
                            border: `1px solid ${raceCount === cnt ? 'var(--accent)' : 'var(--hair-strong)'}`,
                            color: raceCount === cnt ? 'var(--accent)' : 'var(--muted)',
                            background: raceCount === cnt ? 'var(--accent-soft)' : 'transparent',
                            fontWeight: raceCount === cnt ? 600 : 450,
                          }}
                        >
                          {cnt} 路
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2">
                    {activeRaceAttempts.map((attempt, idx) => {
                      const attemptCaps = agentStatuses[attempt.agent].capabilities;
                      return (
                        <div
                          key={idx}
                          data-race-attempt-draft={idx}
                          className="p-2.5 rounded-lg space-y-2"
                          style={{ background: 'var(--bg)', border: '1px solid var(--hair)' }}
                        >
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="block text-[10.5px] mb-0.5" style={{ color: 'var(--muted)' }}>
                                方案名称
                              </label>
                              <input
                                type="text"
                                aria-label={`方案 ${idx + 1} 名称`}
                                value={attempt.label}
                                onChange={(e) => updateAttempt(idx, { label: e.target.value })}
                                placeholder={`方案 ${String.fromCharCode(65 + idx)}`}
                                className="sheet-input w-full h-7 text-[11px]"
                              />
                            </div>
                            <div>
                              <label className="block text-[10.5px] mb-0.5" style={{ color: 'var(--muted)' }}>
                                执行 Agent
                              </label>
                              <LiquidSelect
                                ariaLabel={`方案 ${idx + 1} 执行 Agent`}
                                testId={`race-attempt-agent-${idx}`}
                                value={attempt.agent}
                                options={raceAgentOptions}
                                onChange={(nextAgent) => {
                                  setRaceAgentsTouched(true);
                                  updateAttempt(idx, { agent: nextAgent });
                                }}
                                size="sm"
                                fullWidth
                                minMenuWidth={180}
                                className="text-[11px]"
                              />
                            </div>
                          </div>

                          <div
                            className={`grid gap-2 ${
                              attemptCaps.reasoningEffort ? 'grid-cols-2' : 'grid-cols-1'
                            }`}
                          >
                            <div>
                              <label className="block text-[10.5px] mb-0.5" style={{ color: 'var(--muted)' }}>
                                模型覆盖
                              </label>
                              <input
                                type="text"
                                list={attempt.agent === 'codex' ? 'bl-codex-model-presets' : undefined}
                                aria-label={`方案 ${idx + 1} 模型覆盖`}
                                value={attempt.model}
                                onChange={(e) => updateAttempt(idx, { model: e.target.value })}
                                placeholder={getModelPlaceholder(attempt.agent, true)}
                                className="sheet-input w-full h-7 text-[11px] mono"
                              />
                            </div>
                            {attemptCaps.reasoningEffort && (
                              <div>
                                <label className="block text-[10.5px] mb-0.5" style={{ color: 'var(--muted)' }}>
                                  推理强度
                                </label>
                                <LiquidSelect
                                  ariaLabel={`方案 ${idx + 1} 推理强度覆盖`}
                                  value={attempt.reasoningEffort}
                                  options={getEffortOptionsForAgent(attempt.agent, true)}
                                  onChange={(nextEffort) =>
                                    updateAttempt(idx, {
                                      reasoningEffort: nextEffort,
                                    })
                                  }
                                  size="sm"
                                  fullWidth
                                  minMenuWidth={140}
                                  className="text-[11px] mono"
                                />
                              </div>
                            )}
                          </div>

                          <input
                            type="text"
                            aria-label={`方案 ${idx + 1} 方向补充`}
                            value={attempt.instructionSuffix}
                            onChange={(e) => updateAttempt(idx, { instructionSuffix: e.target.value })}
                            placeholder="可选方向补充，如「最小改动保守修复」或「结构重构优化」"
                            className="sheet-input w-full h-7 text-[11px]"
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {needsCodexSession && (
              <CodexSessionBindingFields
                compact
                isRace={isRace}
                data={sessionsData}
                loading={loadingSessions}
                error={sessionsError}
                projectId={projectId}
                sessionMode={sessionMode}
                sessionId={baseSessionId}
                sessionTitle={baseSessionTitle}
                onProjectIdChange={setProjectId}
                onSessionModeChange={(nextMode) => {
                  setSessionMode(nextMode);
                  if (nextMode === 'new' && error?.includes('Codex 对话 ID')) {
                    setError(null);
                  }
                }}
                onSelectSession={(id, nextTitle) => {
                  setBaseSessionId(id);
                  setBaseSessionTitle(nextTitle);
                  if (id.trim() && error?.includes('Codex 对话 ID')) {
                    setError(null);
                  }
                }}
                onRefresh={() => setRefreshNonce((n) => n + 1)}
              />
            )}
          </div>
        </details>

        {error && (
          <div
            role="alert"
            className="p-3 rounded-lg"
            style={{
              background: 'var(--redline-soft, var(--accent-soft))',
              color: 'var(--redline, var(--accent))',
            }}
          >
            {error}
          </div>
        )}
      </form>
    </Modal>
  );
};
