import { TASK_AGENT_IDS, type AgentConfig, type AgentInstallStatus, type TaskAgentId, type MultiAgentStatusResponse } from '../../types.js';
import { detectCliBinary, officialCliPaths } from './binary.js';
import { CodexAdapter } from './codex.js';
import { TASK_AGENT_META, type AgentAdapter, type AgentAdapterInput } from './types.js';

const pendingCommands = { antigravity: 'agy', 'gemini-cli': 'gemini', opencode: 'opencode', 'claude-code': 'claude' };

function pendingAdapter(id: keyof typeof pendingCommands): AgentAdapter {
    const meta = TASK_AGENT_META[id];
    const command = pendingCommands[id];
    return {
        ...meta,
        detect: () => detectCliBinary(command, officialCliPaths(command)),
        run: async () => ({ status: 'failed', exitCode: null, processExitConfirmed: true,
            error: `${meta.label} 的任务适配器尚未接入` }),
        cancel: async () => false
    };
}

type Overrides = Partial<Record<Exclude<TaskAgentId, 'codex'>, AgentAdapter>> & { codex?: AgentAdapterInput };

export class AgentAdapterRegistry {
    private readonly adapters: Record<TaskAgentId, AgentAdapter>;

    constructor(overrides: Overrides = {}) {
        const codex = overrides.codex ?? new CodexAdapter();
        this.adapters = {
            codex: 'capabilities' in codex ? codex : { ...TASK_AGENT_META.codex,
                detect: () => codex.detect(), run: options => codex.run(options), cancel: id => codex.cancel(id) },
            antigravity: overrides.antigravity ?? pendingAdapter('antigravity'),
            'gemini-cli': overrides['gemini-cli'] ?? pendingAdapter('gemini-cli'),
            opencode: overrides.opencode ?? pendingAdapter('opencode'),
            'claude-code': overrides['claude-code'] ?? pendingAdapter('claude-code')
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
