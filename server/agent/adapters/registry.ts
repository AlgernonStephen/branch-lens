import { TASK_AGENT_IDS, type AgentConfig, type AgentInstallStatus, type TaskAgentId, type MultiAgentStatusResponse } from '../../types.js';
import { AntigravityAdapter } from './antigravity.js';
import { ClaudeCodeAdapter } from './claudeCode.js';
import { CodexAdapter } from './codex.js';
import { GeminiCliAdapter } from './geminiCli.js';
import { OpenCodeAdapter } from './opencode.js';
import { TASK_AGENT_META, type AgentAdapter, type AgentAdapterInput } from './types.js';

type Overrides = Partial<Record<Exclude<TaskAgentId, 'codex'>, AgentAdapter>> & { codex?: AgentAdapterInput };

export class AgentAdapterRegistry {
    private readonly adapters: Record<TaskAgentId, AgentAdapter>;

    constructor(overrides: Overrides = {}) {
        const codex = overrides.codex ?? new CodexAdapter();
        this.adapters = {
            codex: 'capabilities' in codex ? codex : { ...TASK_AGENT_META.codex,
                detect: () => codex.detect(), run: options => codex.run(options), cancel: id => codex.cancel(id) },
            antigravity: overrides.antigravity ?? new AntigravityAdapter(),
            'gemini-cli': overrides['gemini-cli'] ?? new GeminiCliAdapter(),
            opencode: overrides.opencode ?? new OpenCodeAdapter(),
            'claude-code': overrides['claude-code'] ?? new ClaudeCodeAdapter()
        };
    }

    get(id: TaskAgentId): AgentAdapter { return this.adapters[id]; }

    list(): AgentAdapter[] { return TASK_AGENT_IDS.map(id => this.get(id)); }

    async detectAll(config: AgentConfig): Promise<Record<TaskAgentId, AgentInstallStatus>> {
        const entries = await Promise.all(this.list().map(async adapter => {
            const { id, label, docsUrl, installCommand, capabilities } = adapter;
            const profile = config.agents?.[id];
            const status: AgentInstallStatus = {
                id, label, docsUrl, installCommand, capabilities, ...await adapter.detect(),
                model: profile?.model ?? (id === 'codex' ? config.codexModel : undefined),
                reasoningEffort: profile?.reasoningEffort ?? (id === 'codex' ? config.codexReasoningEffort : undefined),
                allowWorkspaceWrite: profile?.allowWorkspaceWrite ?? (id === 'codex')
            };
            return [id, status] as const;
        }));
        return Object.fromEntries(entries) as Record<TaskAgentId, AgentInstallStatus>;
    }

    async buildStatusResponse(config: AgentConfig): Promise<MultiAgentStatusResponse> {
        const agents = await this.detectAll(config);
        const { installed, version } = agents.codex;
        return {
            defaultAgent: config.defaultAgent ?? 'codex', agents,
            codex: { installed, ...(version && { version }), model: config.codexModel, reasoningEffort: config.codexReasoningEffort }
        };
    }
}
