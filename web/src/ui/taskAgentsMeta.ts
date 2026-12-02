import {
  TASK_AGENT_IDS,
  type AgentCapabilities,
  type AgentConfig,
  type AgentInstallStatus,
  type AgentStatusResponse,
  type AgentTask,
  type AppConfigResponse,
  type DoctorResponse,
  type TaskAgentId,
} from '../types';
import {
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_REASONING_EFFORT,
} from '../features/settings/codexPresets';

export interface TaskAgentUiMeta {
  id: TaskAgentId;
  label: string;
  shortLabel: string;
  labelEn: string;
  binaryName: string;
  colorToken: string;
  installCommand: string;
  docsUrl: string;
  modelPlaceholder: string;
  resumeCommandPrefix: string;
  defaultCapabilities: AgentCapabilities;
  complianceNotice?: string;
}

const BASE_CAPABILITIES: AgentCapabilities = {
  planReadOnly: true,
  structuredSchema: true,
  streamEvents: true,
  resumeSession: true,
  forkSession: true,
  imageAttachments: true,
  mcpInjection: true,
  modelOverride: true,
  reasoningEffort: true,
};

export const CLAUDE_CODE_COMPLIANCE_NOTICE =
  '外部工具调度场景建议优先配置按量计费的 ANTHROPIC_API_KEY，避免高频无人值守使用个人订阅号触发 Anthropic 账号风控。';

export const TASK_AGENT_UI_META: Record<TaskAgentId, TaskAgentUiMeta> = {
  codex: {
    id: 'codex',
    label: 'Codex CLI',
    shortLabel: 'Codex',
    labelEn: 'Codex CLI',
    binaryName: 'codex',
    colorToken: 'var(--bl-src-codex)',
    installCommand: 'npm i -g @openai/codex',
    docsUrl: 'https://github.com/openai/codex',
    modelPlaceholder: DEFAULT_CODEX_MODEL,
    resumeCommandPrefix: 'codex resume',
    defaultCapabilities: { ...BASE_CAPABILITIES },
  },
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity CLI',
    shortLabel: 'Antigravity',
    labelEn: 'Antigravity CLI',
    binaryName: 'agy',
    colorToken: 'var(--bl-src-antigravity)',
    installCommand: 'agy install',
    docsUrl: 'https://antigravity.google/docs/cli/headless',
    modelPlaceholder: 'gemini-2.5-pro',
    resumeCommandPrefix: 'agy --conversation',
    defaultCapabilities: {
      ...BASE_CAPABILITIES,
      forkSession: false,
      imageAttachments: false,
      mcpInjection: false,
    },
  },
  'gemini-cli': {
    id: 'gemini-cli',
    label: 'Gemini CLI',
    shortLabel: 'Gemini CLI',
    labelEn: 'Gemini CLI',
    binaryName: 'gemini',
    colorToken: 'var(--bl-src-gemini-cli)',
    installCommand: 'npm i -g @google/gemini-cli',
    docsUrl: 'https://geminicli.com/docs/cli/headless/',
    modelPlaceholder: 'gemini-2.5-pro',
    resumeCommandPrefix: 'gemini --resume',
    defaultCapabilities: {
      ...BASE_CAPABILITIES,
      structuredSchema: false,
      forkSession: false,
      imageAttachments: false,
      mcpInjection: false,
      reasoningEffort: false,
    },
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode CLI',
    shortLabel: 'OpenCode',
    labelEn: 'OpenCode CLI',
    binaryName: 'opencode',
    colorToken: 'var(--bl-src-opencode)',
    installCommand: 'curl -fsSL https://opencode.ai/install | bash',
    docsUrl: 'https://opencode.ai/docs/cli/',
    modelPlaceholder: 'opencode/big-pickle',
    resumeCommandPrefix: 'opencode -s',
    defaultCapabilities: {
      ...BASE_CAPABILITIES,
      structuredSchema: false,
      mcpInjection: false,
    },
  },
  'claude-code': {
    id: 'claude-code',
    label: 'Claude Code',
    shortLabel: 'Claude Code',
    labelEn: 'Claude Code',
    binaryName: 'claude',
    colorToken: 'var(--bl-src-claude-code)',
    installCommand: 'npm i -g @anthropic-ai/claude-code',
    docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/cli-reference',
    modelPlaceholder: 'claude-sonnet-4-5',
    resumeCommandPrefix: 'claude --resume',
    defaultCapabilities: {
      ...BASE_CAPABILITIES,
      imageAttachments: false,
      mcpInjection: false,
      reasoningEffort: false,
      complianceNotice: CLAUDE_CODE_COMPLIANCE_NOTICE,
    },
    complianceNotice: CLAUDE_CODE_COMPLIANCE_NOTICE,
  },
};

export const AGENT_CAPABILITY_LABELS: ReadonlyArray<{
  key: Exclude<keyof AgentCapabilities, 'complianceNotice'>;
  label: string;
}> = [
  { key: 'planReadOnly', label: '只读方案' },
  { key: 'structuredSchema', label: '原生 Schema' },
  { key: 'streamEvents', label: '流式事件' },
  { key: 'resumeSession', label: '会话续接' },
  { key: 'forkSession', label: '会话分叉' },
  { key: 'imageAttachments', label: '附图' },
  { key: 'mcpInjection', label: 'MCP' },
];

const TASK_AGENT_ID_SET = new Set<string>(TASK_AGENT_IDS);

export function isTaskAgentId(value: unknown): value is TaskAgentId {
  return typeof value === 'string' && TASK_AGENT_ID_SET.has(value);
}

export function getAgentMeta(id?: TaskAgentId | string | null): TaskAgentUiMeta {
  if (isTaskAgentId(id)) {
    return TASK_AGENT_UI_META[id];
  }
  return TASK_AGENT_UI_META.codex;
}

export function getAgentBadgeLabel(id?: TaskAgentId | string | null): string {
  if (isTaskAgentId(id)) {
    return TASK_AGENT_UI_META[id].shortLabel;
  }
  return 'Agent';
}

export function formatShortAgentVersion(version?: string | null): string {
  if (!version) return '';
  return version
    .replace(/^(?:codex(?:-cli)?|agy|antigravity|gemini(?:-cli)?|opencode|claude(?:-code)?)\s+/i, '')
    .trim();
}

export function getTaskSessionId(
  task: Pick<AgentTask, 'agentSessionId' | 'codexSessionId'> | null | undefined,
): string | undefined {
  const id = task?.agentSessionId?.trim() || task?.codexSessionId?.trim();
  return id || undefined;
}

export function formatResumeCommand(
  agentId: TaskAgentId | string | undefined,
  sessionId: string,
): string {
  const cleanId = sessionId.trim();
  switch (agentId) {
    case 'antigravity':
      return `agy --conversation ${cleanId}`;
    case 'gemini-cli':
      return `gemini --resume ${cleanId}`;
    case 'opencode':
      return `opencode -s ${cleanId}`;
    case 'claude-code':
      return `claude --resume ${cleanId}`;
    case 'codex':
    default:
      return `codex resume ${cleanId}`;
  }
}

function unwrapAgentConfig(
  config?: Pick<AppConfigResponse, 'agent'> | AgentConfig | null,
): AgentConfig | undefined {
  if (!config) return undefined;
  if ('agent' in config) {
    return config.agent;
  }
  return config as AgentConfig;
}

export function getEffectiveDefaultAgent(
  agentStatus?: AgentStatusResponse | null,
  config?: Pick<AppConfigResponse, 'agent'> | AgentConfig | null,
): TaskAgentId {
  const cfg = unwrapAgentConfig(config);
  if (isTaskAgentId(cfg?.defaultAgent)) return cfg.defaultAgent;
  if (isTaskAgentId(agentStatus?.defaultAgent)) return agentStatus.defaultAgent;
  return 'codex';
}

export function resolveAgentStatuses(
  agentStatus?: AgentStatusResponse | null,
  config?: Pick<AppConfigResponse, 'agent'> | AgentConfig | null,
): Record<TaskAgentId, AgentInstallStatus> {
  const cfg = unwrapAgentConfig(config);
  const incomingAgents = agentStatus?.agents;

  const entries = TASK_AGENT_IDS.map((id) => {
    const meta = TASK_AGENT_UI_META[id];
    const incoming = incomingAgents?.[id];
    const profile = cfg?.agents?.[id];

    const installed = incoming
      ? Boolean(incoming.installed)
      : id === 'codex'
        ? Boolean(agentStatus?.codex?.installed)
        : false;

    const version = incoming?.version ?? (id === 'codex' ? agentStatus?.codex?.version : undefined);
    const binaryPath = incoming?.binaryPath;
    const installCommand = incoming?.installCommand || meta.installCommand;
    const docsUrl = incoming?.docsUrl || meta.docsUrl;
    const capabilities: AgentCapabilities = incoming?.capabilities
      ? {
          ...meta.defaultCapabilities,
          ...incoming.capabilities,
          ...(meta.defaultCapabilities.complianceNotice && !incoming.capabilities.complianceNotice
            ? { complianceNotice: meta.defaultCapabilities.complianceNotice }
            : {}),
        }
      : { ...meta.defaultCapabilities };

    const model =
      id === 'codex'
        ? incoming?.model ||
          agentStatus?.codex?.model ||
          profile?.model ||
          cfg?.codexModel ||
          DEFAULT_CODEX_MODEL
        : profile?.model !== undefined
          ? profile.model || undefined
          : incoming?.model || undefined;

    const reasoningEffort =
      id === 'codex'
        ? incoming?.reasoningEffort ||
          agentStatus?.codex?.reasoningEffort ||
          profile?.reasoningEffort ||
          cfg?.codexReasoningEffort ||
          DEFAULT_CODEX_REASONING_EFFORT
        : capabilities.reasoningEffort
          ? profile?.reasoningEffort ?? incoming?.reasoningEffort
          : undefined;

    const allowWorkspaceWrite =
      typeof profile?.allowWorkspaceWrite === 'boolean'
        ? profile.allowWorkspaceWrite
        : typeof incoming?.allowWorkspaceWrite === 'boolean'
          ? incoming.allowWorkspaceWrite
          : id === 'codex';

    const status: AgentInstallStatus = {
      id,
      label: incoming?.label || meta.label,
      installed,
      ...(version ? { version } : {}),
      ...(binaryPath ? { binaryPath } : {}),
      installCommand,
      docsUrl,
      capabilities,
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      allowWorkspaceWrite,
    };
    return [id, status] as const;
  });

  return Object.fromEntries(entries) as Record<TaskAgentId, AgentInstallStatus>;
}

export function resolveDoctorAgentStatuses(
  report?: DoctorResponse | null,
  config?: Pick<AppConfigResponse, 'agent'> | AgentConfig | null,
): Record<TaskAgentId, AgentInstallStatus> {
  if (report?.agents) {
    return resolveAgentStatuses(
      {
        defaultAgent: report.defaultAgent,
        agents: report.agents,
        codex: report.codex ?? {
          installed: Boolean(report.agents.codex?.installed),
          version: report.agents.codex?.version,
          model: report.agents.codex?.model || DEFAULT_CODEX_MODEL,
          reasoningEffort: report.agents.codex?.reasoningEffort,
        },
      },
      config,
    );
  }

  const codexCheck = report?.checks.find((c) => c.id === 'codex');
  const codexInstalled = Boolean(report?.codex?.installed ?? codexCheck?.status === 'ok');
  const codexVersion =
    report?.codex?.version || (codexCheck?.status === 'ok' ? codexCheck.detail : undefined);
  const statuses = resolveAgentStatuses(
    {
      defaultAgent: report?.defaultAgent,
      codex: {
        installed: codexInstalled,
        ...(codexVersion ? { version: codexVersion } : {}),
        model: report?.codex?.model || DEFAULT_CODEX_MODEL,
        reasoningEffort: report?.codex?.reasoningEffort,
      },
    },
    config,
  );

  if (codexCheck) {
    if (codexCheck.fixCommand) {
      statuses.codex.installCommand = codexCheck.fixCommand;
    }
    if (codexCheck.docsUrl) {
      statuses.codex.docsUrl = codexCheck.docsUrl;
    }
  }
  return statuses;
}

export function countInstalledAgents(statuses: Record<TaskAgentId, AgentInstallStatus>): number {
  return TASK_AGENT_IDS.reduce((acc, id) => acc + (statuses[id]?.installed ? 1 : 0), 0);
}

export function listInstalledAgents(
  statuses: Record<TaskAgentId, AgentInstallStatus>,
): AgentInstallStatus[] {
  return TASK_AGENT_IDS.map((id) => statuses[id]).filter((item) => item?.installed);
}

export function getInitialComposerAgent(
  statuses: Record<TaskAgentId, AgentInstallStatus>,
  defaultAgent: TaskAgentId,
  hasLiveStatus: boolean,
): TaskAgentId {
  if (!hasLiveStatus) return defaultAgent;
  if (statuses[defaultAgent]?.installed) return defaultAgent;
  const firstReady = TASK_AGENT_IDS.find((id) => statuses[id]?.installed);
  return firstReady ?? defaultAgent;
}

export function isSafeAgentDocsUrl(raw?: string): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
