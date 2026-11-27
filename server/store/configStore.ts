import { homedir } from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import type { AgentConfig, AiConfigInput, AppConfigResponse, RecentRepoItem, RepoOverrideConfig } from '../types.js';
import { findChrome } from '../ai/capture.js';
export const dataHome = () => process.env.BRANCH_LENS_HOME || path.join(homedir(), '.branch-lens');
export const DEFAULT_CODEX_MODEL = 'gpt-6.2-astra';
export const DEFAULT_CODEX_REASONING_EFFORT = 'high';
export const DEFAULT_VERIFY_SIDE_EFFECT_RATIO = 0.005;
export const DEFAULT_MAX_FOLLOW_UPS = 5;
export const DEFAULT_ENABLE_MCP = true;
type Config = {
    activeRepoPath: string | null;
    recentRepos: RecentRepoItem[];
    repoConfigs: Record<string, RepoOverrideConfig>;
    ai: AiConfigInput;
    agent: AgentConfig;
};
const defaults = (): Config => ({
    activeRepoPath: null,
    recentRepos: [],
    repoConfigs: {},
    ai: {
        provider: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        model: 'gemini-2.5-flash',
        autoAnalyzeNewBranches: true
    },
    agent: {
        codexModel: DEFAULT_CODEX_MODEL,
        codexReasoningEffort: DEFAULT_CODEX_REASONING_EFFORT,
        maxFollowUps: DEFAULT_MAX_FOLLOW_UPS,
        enableMcp: DEFAULT_ENABLE_MCP,
        verify: {
            sideEffectRatio: DEFAULT_VERIFY_SIDE_EFFECT_RATIO
        }
    }
});
function validateModelName(model: unknown): string {
    if (typeof model !== 'string')
        throw new Error('Codex 模型名称必须为字符串');
    const trimmed = model.trim();
    if (!trimmed || trimmed.startsWith('-') || /[\x00-\x20\x7f]/.test(trimmed))
        throw new Error('Codex 模型名称格式无效');
    return trimmed;
}
function reasoningEffort(value: unknown): NonNullable<AgentConfig['codexReasoningEffort']> {
    switch (value) {
        case 'low': case 'medium': case 'high': case 'xhigh': case 'max': return value;
        default: throw new Error('Codex 推理强度仅支持 low、medium、high、xhigh 或 max');
    }
}

function effectiveAiConfig(a: AiConfigInput) {
    const env = a.provider === 'openai'
        ? process.env.OPENAI_API_KEY
        : a.provider === 'gemini'
            ? (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY)
            : a.provider === 'anthropic'
                ? process.env.ANTHROPIC_API_KEY
                : undefined;
    return {
        ...a,
        apiKey: a.apiKey === undefined || a.apiKey === '' ? env : a.apiKey,
        autoAnalyzeNewBranches: a.autoAnalyzeNewBranches !== false
    };
}

export class ConfigStore {
    async read(): Promise<Config> {
        const base = defaults();
        try {
            const parsed = JSON.parse(await fs.readFile(path.join(dataHome(), 'config.json'), 'utf8')) as Partial<Config>;
            const agent = parsed.agent;
            return {
                ...base,
                ...parsed,
                ai: { ...base.ai, ...(parsed.ai || {}) },
                agent: {
                    codexModel: validateModelName(agent?.codexModel || DEFAULT_CODEX_MODEL),
                    codexReasoningEffort: reasoningEffort(agent?.codexReasoningEffort ?? DEFAULT_CODEX_REASONING_EFFORT),
                    maxConcurrentTasks: agent?.maxConcurrentTasks,
                    timeoutMinutes: agent?.timeoutMinutes,
                    maxFollowUps: agent?.maxFollowUps ?? DEFAULT_MAX_FOLLOW_UPS,
                    enableMcp: agent?.enableMcp !== false,
                    verify: { sideEffectRatio: agent?.verify?.sideEffectRatio ?? DEFAULT_VERIFY_SIDE_EFFECT_RATIO }
                }
            };
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT')
                return base;
            throw e;
        }
    }
    async save(config: Config) {
        await fs.mkdir(dataHome(), { recursive: true });
        await fs.writeFile(path.join(dataHome(), 'config.json'), JSON.stringify(config, null, 2), { mode: 0o600 });
    }
    async select(repoPath: string) {
        const c = await this.read();
        c.activeRepoPath = repoPath;
        const existing = c.recentRepos.find(r => r.path === repoPath);
        c.recentRepos = [{
                path: repoPath,
                name: existing?.name || path.basename(repoPath),
                lastOpenedAt: new Date().toISOString()
            }, ...c.recentRepos.filter(r => r.path !== repoPath)].slice(0, 12);
        await this.save(c);
    }
    async update(input: {
        ai?: Partial<AiConfigInput>;
        repoConfig?: RepoOverrideConfig;
        agent?: Partial<AgentConfig>;
    }) {
        const c = await this.read();
        if (input.ai) {
            const ai = { ...input.ai };
            if (ai.apiKey === undefined || /^\S*\*+\S*$/.test(ai.apiKey))
                delete ai.apiKey;
            c.ai = { ...c.ai, ...ai };
        }
        if (input.repoConfig && c.activeRepoPath)
            c.repoConfigs[c.activeRepoPath] = { ...c.repoConfigs[c.activeRepoPath], ...input.repoConfig };
        if (input.agent) {
            const nextAgent: AgentConfig = { ...c.agent };
            if (input.agent.codexModel !== undefined) {
                nextAgent.codexModel = validateModelName(input.agent.codexModel);
            }
            if (input.agent.codexReasoningEffort !== undefined) {
                nextAgent.codexReasoningEffort = reasoningEffort(input.agent.codexReasoningEffort);
            }
            if (input.agent.maxConcurrentTasks !== undefined) {
                const n = Number(input.agent.maxConcurrentTasks);
                if (!Number.isInteger(n) || n < 1 || n > 8)
                    throw new Error('任务并发上限必须为 1~8 的整数');
                nextAgent.maxConcurrentTasks = n;
            }
            if (input.agent.timeoutMinutes !== undefined) {
                const m = Number(input.agent.timeoutMinutes);
                if (!Number.isFinite(m) || m < 1 || m > 120)
                    throw new Error('任务超时时间必须为 1~120 分钟');
                nextAgent.timeoutMinutes = m;
            }
            if (input.agent.maxFollowUps !== undefined) {
                const f = Number(input.agent.maxFollowUps);
                if (!Number.isInteger(f) || f < 1 || f > 20)
                    throw new Error('追问次数上限必须为 1~20 的整数');
                nextAgent.maxFollowUps = f;
            }
            if (input.agent.enableMcp !== undefined) {
                if (typeof input.agent.enableMcp !== 'boolean') {
                    throw new Error('agent.enableMcp 必须为布尔值');
                }
                nextAgent.enableMcp = input.agent.enableMcp;
            }
            if (input.agent.verify !== undefined) {
                if (!input.agent.verify || typeof input.agent.verify !== 'object' || Array.isArray(input.agent.verify)) {
                    throw new Error('验收配置（agent.verify）必须为对象');
                }
                const nextVerify = { ...(nextAgent.verify || {}) };
                if (input.agent.verify.sideEffectRatio !== undefined) {
                    const ratio = Number(input.agent.verify.sideEffectRatio);
                    if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
                        throw new Error('副作用阈值（sideEffectRatio）必须为 (0, 1] 之间的数字');
                    }
                    nextVerify.sideEffectRatio = ratio;
                }
                nextAgent.verify = nextVerify;
            }
            c.agent = nextAgent;
        }
        await this.save(c);
        return this.publicConfig(c);
    }
    async effectiveAi() {
        return effectiveAiConfig((await this.read()).ai);
    }
    async public() {
        return this.publicConfig(await this.read());
    }
    private async publicConfig(c: Config): Promise<AppConfigResponse & { agent: AgentConfig }> {
        const ai = effectiveAiConfig(c.ai);
        const key = ai.apiKey || '';
        return {
            activeRepoPath: c.activeRepoPath,
            recentRepos: c.recentRepos,
            repoConfig: c.activeRepoPath ? c.repoConfigs[c.activeRepoPath] || {} : {},
            ai: {
                provider: ai.provider,
                baseUrl: ai.baseUrl || '',
                model: ai.model || '',
                hasApiKey: !!key,
                apiKeyMasked: key ? `${key.slice(0, 3)}****${key.slice(-4)}` : '',
                autoAnalyzeNewBranches: ai.autoAnalyzeNewBranches !== false
            },
            chromePath: await findChrome(),
            agent: c.agent
        };
    }
    async effectiveAgent(): Promise<AgentConfig> {
        return (await this.read()).agent;
    }
}
