import { homedir } from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { AgentConfig, AiConfigInput, AppConfigResponse, CodexReasoningEffort, ExplainSourceMode, RecentRepoItem, RepoAuthConfig, RepoOverrideConfig } from '../types.js';
import { findChrome } from '../ai/capture.js';
import { isCodexSessionMode, isSafeCodexId, sessionTitle } from '../agent/sessionBinding.js';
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
        explainSourceMode: 'agent-first',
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
export function validateCodexModelName(model: unknown): string {
    if (typeof model !== 'string')
        throw new Error('Codex 模型名称必须为字符串');
    const trimmed = model.trim();
    if (!trimmed || trimmed.startsWith('-') || /[\x00-\x20\x7f]/.test(trimmed))
        throw new Error('Codex 模型名称格式无效');
    return trimmed;
}
export function validateCodexReasoningEffort(value: unknown): CodexReasoningEffort {
    switch (value) {
        case 'low': case 'medium': case 'high': case 'xhigh': case 'max': return value;
        default: throw new Error('Codex 推理强度仅支持 low、medium、high、xhigh 或 max');
    }
}

export function validateExplainSourceMode(value: unknown): ExplainSourceMode {
    switch (value) {
        case 'agent-first': case 'agent-only': case 'builtin': return value;
        default: throw new Error('解读来源仅支持 agent-first、agent-only 或 builtin');
    }
}

function normalizeAi(ai: AiConfigInput): AiConfigInput {
    if (!['openai', 'gemini', 'anthropic', 'codex-agent', 'none'].includes(ai.provider))
        throw new Error('不支持的 AI 服务商');
    if (ai.provider === 'codex-agent' && ai.model !== undefined) {
        ai.model = typeof ai.model === 'string' && !ai.model.trim() ? '' : validateCodexModelName(ai.model);
    }
    return { ...ai, explainSourceMode: validateExplainSourceMode(ai.explainSourceMode === undefined ? 'agent-first' : ai.explainSourceMode) };
}

export async function writePrivateText(file: string, content: string) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
        await fs.writeFile(tmp, content, { mode: 0o600 });
        await fs.rename(tmp, file);
    } finally {
        await fs.rm(tmp, { force: true });
    }
}

export async function writePrivateJson(file: string, data: unknown) {
    await writePrivateText(file, JSON.stringify(data, null, 2));
}

export function validateAutoLoginPath(url: unknown): asserts url is string {
    if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//') || url.includes('://') || /[\\\x00-\x1f\x7f]/.test(url))
        throw new Error('自动登录地址必须是以单个 / 开头的站内路径');
}

function stringMap(value: unknown, field: string) {
    if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
        || Object.values(value).some(v => typeof v !== 'string'))
        throw new Error(`${field} 必须是字符串键值对象`);
}

function validateJson(value: unknown, field: string) {
    if (typeof value !== 'string') throw new Error(`${field} 必须为 JSON 字符串`);
    try { JSON.parse(value); }
    catch { throw new Error(`${field} 必须为合法 JSON`); }
}

function validateAuth(auth: RepoAuthConfig) {
    if (!auth || typeof auth !== 'object' || Array.isArray(auth)) throw new Error('免登录配置必须为对象');
    if (auth.mockAuthEnabled !== undefined && typeof auth.mockAuthEnabled !== 'boolean') throw new Error('Mock 鉴权开关必须为布尔值');
    if (auth.mockAuthPaths !== undefined && (!Array.isArray(auth.mockAuthPaths) || auth.mockAuthPaths.some(p => typeof p !== 'string' || !p.startsWith('/'))))
        throw new Error('自定义鉴权路径必须为站内路径数组');
    if (auth.mockUserJson !== undefined && auth.mockUserJson !== '') validateJson(auth.mockUserJson, 'Mock 用户信息');
    for (const field of ['presetCookies', 'presetLocalStorage', 'presetSessionStorage'] as const) {
        if (auth[field] !== undefined) stringMap(auth[field], field);
    }
    if (auth.autoLogin !== undefined) {
        validateAutoLoginPath(auth.autoLogin?.url);
        validateJson(auth.autoLogin.bodyJson, '自动登录请求体');
        for (const field of ['tokenPath', 'storageKey'] as const) {
            if (auth.autoLogin[field] !== undefined && typeof auth.autoLogin[field] !== 'string') throw new Error(`${field} 必须为字符串`);
        }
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
        explainSourceMode: a.explainSourceMode || 'agent-first',
        apiKey: a.provider === 'codex-agent' ? undefined : a.apiKey || env,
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
                ai: normalizeAi({ ...base.ai, ...(parsed.ai?.provider === 'codex-agent' ? { model: '', baseUrl: '' } : {}), ...parsed.ai }),
                agent: {
                    codexModel: validateCodexModelName(agent?.codexModel || DEFAULT_CODEX_MODEL),
                    codexReasoningEffort: validateCodexReasoningEffort(agent?.codexReasoningEffort ?? DEFAULT_CODEX_REASONING_EFFORT),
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
        await writePrivateJson(path.join(dataHome(), 'config.json'), config);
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
        repoConfig?: Omit<RepoOverrideConfig, 'codexSessionMode'> & { codexSessionMode?: RepoOverrideConfig['codexSessionMode'] | '' };
        agent?: Partial<AgentConfig>;
    }) {
        const c = await this.read();
        if (input.ai) {
            const ai = { ...input.ai };
            if (ai.apiKey === undefined || /^\S*\*+\S*$/.test(ai.apiKey))
                delete ai.apiKey;
            if (ai.provider === 'codex-agent' && c.ai.provider !== ai.provider) {
                ai.model ??= '';
                ai.baseUrl ??= '';
            }
            c.ai = normalizeAi({ ...c.ai, ...ai });
        }
        if (input.repoConfig) {
            const { codexSessionMode, codexSessionId, codexProjectId, codexSessionTitle, ...rest } = input.repoConfig;
            if (rest.routeParams !== undefined) stringMap(rest.routeParams, '路由参数');
            if (rest.auth !== undefined) validateAuth(rest.auth);
            if (c.activeRepoPath) {
                const previous = c.repoConfigs[c.activeRepoPath];
                const next: RepoOverrideConfig = { ...previous, ...rest };
                if (rest.auth) next.auth = { ...previous?.auth, ...rest.auth };
                if (codexSessionMode === '') delete next.codexSessionMode;
                else if (codexSessionMode !== undefined) {
                    if (!isCodexSessionMode(codexSessionMode))
                        throw new Error('无效的 Codex 会话模式，仅支持 new、fork 或 resume');
                    next.codexSessionMode = codexSessionMode;
                }
                for (const [key, id, label] of [
                    ['codexProjectId', codexProjectId, '项目'],
                    ['codexSessionId', codexSessionId, '对话']
                ] as const) {
                    if (id === '') delete next[key];
                    else if (id !== undefined) {
                        if (!isSafeCodexId(id)) throw new Error(`无效的 Codex ${label} ID`);
                        next[key] = id;
                    }
                }
                if (codexSessionTitle !== undefined) {
                    if (typeof codexSessionTitle !== 'string') throw new Error('Codex 对话标题必须为字符串');
                    const title = sessionTitle(codexSessionTitle);
                    if (title) next.codexSessionTitle = title;
                    else delete next.codexSessionTitle;
                }
                c.repoConfigs[c.activeRepoPath] = next;
            }
        }
        if (input.agent) {
            const nextAgent: AgentConfig = { ...c.agent };
            if (input.agent.codexModel !== undefined) {
                nextAgent.codexModel = validateCodexModelName(input.agent.codexModel);
            }
            if (input.agent.codexReasoningEffort !== undefined) {
                nextAgent.codexReasoningEffort = validateCodexReasoningEffort(input.agent.codexReasoningEffort);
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
                explainSourceMode: ai.explainSourceMode,
                baseUrl: ai.baseUrl || '',
                model: ai.model || '',
                hasApiKey: !!key,
                apiKeyMasked: !key ? '' : key.length <= 8 ? '****' : `${key.slice(0, 3)}****${key.slice(-4)}`,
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
