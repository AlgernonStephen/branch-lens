import { homedir } from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import type { AgentConfig, AiConfigInput, AppConfigResponse, RecentRepoItem, RepoOverrideConfig } from '../types.js';
import { findChrome } from '../ai/capture.js';
export const dataHome = () => process.env.BRANCH_LENS_HOME || path.join(homedir(), '.branch-lens');
export const DEFAULT_CODEX_MODEL = 'gpt-6.1-terra';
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
        codexModel: DEFAULT_CODEX_MODEL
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
export class ConfigStore {
    async read(): Promise<Config> {
        const base = defaults();
        try {
            const parsed = JSON.parse(await fs.readFile(path.join(dataHome(), 'config.json'), 'utf8')) as Partial<Config>;
            return {
                ...base,
                ...parsed,
                ai: { ...base.ai, ...(parsed.ai || {}) },
                agent: { ...base.agent, ...(parsed.agent || {}) }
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
            c.agent = nextAgent;
        }
        await this.save(c);
        return this.public();
    }
    async effectiveAi() {
        const c = await this.read();
        const a = c.ai;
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
    async public(): Promise<AppConfigResponse> {
        const c = await this.read();
        const ai = await this.effectiveAi();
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
            agent: {
                codexModel: c.agent?.codexModel || DEFAULT_CODEX_MODEL,
                ...(c.agent?.maxConcurrentTasks !== undefined ? { maxConcurrentTasks: c.agent.maxConcurrentTasks } : {}),
                ...(c.agent?.timeoutMinutes !== undefined ? { timeoutMinutes: c.agent.timeoutMinutes } : {})
            }
        };
    }
    async effectiveAgent(): Promise<AgentConfig> {
        const c = await this.read();
        return {
            codexModel: c.agent?.codexModel || DEFAULT_CODEX_MODEL,
            maxConcurrentTasks: c.agent?.maxConcurrentTasks,
            timeoutMinutes: c.agent?.timeoutMinutes
        };
    }
}
