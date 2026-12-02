import { TASK_AGENT_IDS, type TaskAgentId, type AgentCapabilities, type AgentConfig, type AgentEventBrief, type CodexSessionMode, type TaskPlan } from '../../types.js';

export type AgentSandboxMode = 'workspace-write' | 'read-only';

export interface AgentDetectResult {
    installed: boolean;
    version?: string;
    binaryPath?: string;
}

export interface AgentStructuredResult {
    summary?: string;
    changedFiles?: string[];
    deviations?: string[];
    checks?: Array<{ command: string; passed: boolean; output: string | null }>;
    needsHuman?: string | null;
    notes?: string | null;
}

export interface AgentRunOptions {
    taskId: string;
    repoPath?: string;
    title?: string;
    worktreePath: string;
    sandbox: AgentSandboxMode;
    model?: string;
    reasoningEffort?: AgentConfig['codexReasoningEffort'];
    prompt: string;
    images: string[];
    schemaPath: string;
    resultPath: string;
    /** 未指定时沿用旧调用约定：有 resumeSessionId 则续接，否则新建。 */
    sessionAction?: CodexSessionMode;
    /** fork 的父会话或 resume 的目标会话。 */
    resumeSessionId?: string;
    /** resume 不可用时退回新开会话所使用的完整提示词（含已确认方案或完整上下文） */
    fallbackPrompt?: string;
    /** resume 退回新开会话时使用的附图列表（默认沿用 options.images） */
    fallbackImages?: string[];
    /** 是否向 CLI 注入 BranchLens MCP Server 及工具逐项放行配置 */
    enableMcp?: boolean;
    allowWorkspaceWrite?: boolean;
    /** 可选覆盖 MCP `-c` 参数（用于测试或自定义入口） */
    mcpConfigArgs?: string[];
    timeoutMs?: number;
    cancelGraceMs?: number;
    onPid?: (pid: number) => void | Promise<void>;
    onEvent?: (rawLine: string, brief: AgentEventBrief) => void | Promise<void>;
    onSessionId?: (sessionId: string) => void | Promise<void>;
}

export interface AgentRunOutcome {
    status: 'succeeded' | 'failed' | 'cancelled';
    exitCode: number | null;
    agentSessionId?: string;
    agentPid?: number;
    codexSessionId?: string;
    codexPid?: number;
    /** 是否已确认子进程树彻底退出；仅在为 true 时调用方才允许清理 worktree */
    processExitConfirmed: boolean;
    error?: string;
    /** 若终止进程树本身发生错误（如 EPERM / taskkill 失败），设为 true，调用方严禁继续清理 worktree */
    terminationFailed?: boolean;
    /** 本次是否实际续接了会话 */
    usedResume?: boolean;
    usedSessionMode?: CodexSessionMode;
    /** 若 resume 失败并自动退回新会话，记录退回原因供诊断 */
    fallbackReason?: string;
    structured?: AgentStructuredResult;
    /** 通用原始结构化 JSON（如 plan.schema.json 的 TaskPlan 输出） */
    rawStructured?: unknown;
    planStructured?: TaskPlan;
}

export interface AgentAdapterMetadata {
    readonly id: TaskAgentId;
    readonly label: string;
    readonly docsUrl: string;
    readonly installCommand?: string;
    readonly capabilities: AgentCapabilities;
}

export interface AgentAdapter extends AgentAdapterMetadata {
    detect(): Promise<AgentDetectResult>;
    run(options: AgentRunOptions): Promise<AgentRunOutcome>;
    cancel(taskId: string): Promise<boolean>;
}

/** 兼容旧的 Codex 注入入口，旧适配器只实现三个生命周期方法。 */
export type LegacyCodexAdapter = Pick<AgentAdapter, 'detect' | 'run' | 'cancel'> & { readonly id: 'codex' };

export type AgentAdapterInput = AgentAdapter | LegacyCodexAdapter;

export function isTaskAgentId(value: unknown): value is TaskAgentId {
    return TASK_AGENT_IDS.some(id => value === id);
}

const capabilities: AgentCapabilities = {
    planReadOnly: true, structuredSchema: true, streamEvents: true, resumeSession: true, forkSession: true,
    imageAttachments: true, mcpInjection: true, modelOverride: true, reasoningEffort: true
};

export const TASK_AGENT_META: Record<TaskAgentId, AgentAdapterMetadata> = {
    codex: {
        id: 'codex', label: 'Codex CLI', installCommand: 'npm i -g @openai/codex',
        docsUrl: 'https://github.com/openai/codex', capabilities
    },
    antigravity: {
        id: 'antigravity', label: 'Antigravity CLI', installCommand: 'agy install',
        docsUrl: 'https://antigravity.google/docs/cli/headless',
        capabilities: { ...capabilities, forkSession: false, imageAttachments: false, mcpInjection: false }
    },
    'gemini-cli': {
        id: 'gemini-cli', label: 'Gemini CLI', installCommand: 'npm i -g @google/gemini-cli',
        docsUrl: 'https://geminicli.com/docs/cli/headless/',
        capabilities: { ...capabilities, structuredSchema: false, forkSession: false, imageAttachments: false,
            mcpInjection: false, reasoningEffort: false }
    },
    opencode: {
        id: 'opencode', label: 'OpenCode CLI', installCommand: 'curl -fsSL https://opencode.ai/install | bash',
        docsUrl: 'https://opencode.ai/docs/cli/',
        capabilities: { ...capabilities, structuredSchema: false, mcpInjection: false }
    },
    'claude-code': {
        id: 'claude-code', label: 'Claude Code', installCommand: 'npm i -g @anthropic-ai/claude-code',
        docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/cli-reference',
        capabilities: { ...capabilities, imageAttachments: false, mcpInjection: false, reasoningEffort: false,
            complianceNotice: '外部工具调度场景建议优先配置按量计费的 ANTHROPIC_API_KEY，避免高频无人值守使用个人订阅号触发 Anthropic 账号风控。' }
    }
};
