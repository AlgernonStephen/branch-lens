import { homedir } from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { TASK_AGENT_IDS, type AgentPerConfig } from '../types.js';
import { isTaskAgentId, TASK_AGENT_META } from '../agent/adapters/types.js';
import type { AgentConfig, AiConfigInput, AiProviderType, AppConfigResponse, CodexReasoningEffort, ExplainSourceMode, RecentRepoItem, RepoAuthConfig, RepoAuthConfigUpdate, RepoConfigUpdate, RepoOverrideConfig, SessionSourcesConfig } from '../types.js';
import { detectAllSessionSources, isLocalSessionSource, normalizeSessionSources } from '../agent/providers/registry.js';
import { findChrome } from '../ai/capture.js';
import { isCodexSessionMode, isSafeCodexId, sessionTitle } from '../agent/sessionBinding.js';
import { assertStringMap, isPlainObject } from '../core/input.js';
import { repoHash } from '../git/tree.js';
export const dataHome = () => process.env.BRANCH_LENS_HOME || path.join(homedir(), '.branch-lens');
export const DEFAULT_CODEX_MODEL = 'gpt-6.2-astra';
export const DEFAULT_CODEX_REASONING_EFFORT = 'high';
export const DEFAULT_VERIFY_SIDE_EFFECT_RATIO = 0.005;
export const DEFAULT_MAX_FOLLOW_UPS = 5;
export const DEFAULT_ENABLE_MCP = true;
type Config = {
    sessionSources?: SessionSourcesConfig;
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
        autoAnalyzeNewBranches: true,
        autoPreloadAi: true
    },
    agent: {
        defaultAgent: 'codex',
        agents: Object.fromEntries(TASK_AGENT_IDS.map(id => [id, id === 'codex'
            ? { model: DEFAULT_CODEX_MODEL, reasoningEffort: DEFAULT_CODEX_REASONING_EFFORT, allowWorkspaceWrite: true }
            : { allowWorkspaceWrite: false }])),
        codexModel: DEFAULT_CODEX_MODEL,
        codexReasoningEffort: DEFAULT_CODEX_REASONING_EFFORT,
        maxFollowUps: DEFAULT_MAX_FOLLOW_UPS,
        enableMcp: DEFAULT_ENABLE_MCP,
        verify: {
            sideEffectRatio: DEFAULT_VERIFY_SIDE_EFFECT_RATIO
        }
    }
});
export function validateAgentModelName(model: unknown, label = 'Agent'): string {
    if (typeof model !== 'string') throw new Error(`${label} 模型名称必须为字符串`);
    if (!model || model.startsWith('-') || /[\s\p{Cc}]/u.test(model)) throw new Error(`${label} 模型名称格式无效`);
    return model;
}
export function validateCodexModelName(model: unknown): string {
    return validateAgentModelName(typeof model === 'string' ? model.trim() : model, 'Codex');
}
export function validateCodexReasoningEffort(value: unknown, label = 'Codex'): CodexReasoningEffort {
    switch (value) {
        case 'low': case 'medium': case 'high': case 'xhigh': case 'max': return value;
        default: throw new Error(`${label} 推理强度仅支持 low、medium、high、xhigh 或 max`);
    }
}

function mergeAgentProfiles(current: AgentConfig, patch: Partial<AgentConfig>): AgentConfig {
    const next = { ...current, agents: { ...current.agents } };
    if (patch.defaultAgent !== undefined) {
        if (!isTaskAgentId(patch.defaultAgent)) throw new Error('无效的默认任务 Agent');
        next.defaultAgent = patch.defaultAgent;
    }
    const codex = { ...next.agents.codex };
    if (patch.codexModel !== undefined) codex.model = next.codexModel = validateCodexModelName(patch.codexModel);
    if (patch.codexReasoningEffort !== undefined)
        codex.reasoningEffort = next.codexReasoningEffort = validateCodexReasoningEffort(patch.codexReasoningEffort);
    next.agents.codex = codex;
    if (patch.agents !== undefined) {
        if (!isPlainObject(patch.agents)) throw new Error('各 Agent 配置必须为对象');
        for (const [id, values] of Object.entries(patch.agents)) {
            if (!isTaskAgentId(id)) throw new Error(`未知的任务 Agent：${id}`);
            if (!isPlainObject(values)) throw new Error(`${id} 配置必须为对象`);
            const profile: AgentPerConfig = { ...next.agents[id] };
            const label = TASK_AGENT_META[id].label;
            if (values.model !== undefined) profile.model = values.model === '' ? '' : validateAgentModelName(values.model, label);
            if (values.reasoningEffort !== undefined) profile.reasoningEffort = validateCodexReasoningEffort(values.reasoningEffort, label);
            if (values.allowWorkspaceWrite !== undefined) {
                if (typeof values.allowWorkspaceWrite !== 'boolean') throw new Error(`${label} 的 allowWorkspaceWrite 必须为布尔值`);
                profile.allowWorkspaceWrite = values.allowWorkspaceWrite;
            }
            next.agents[id] = profile;
        }
    }
    if (next.agents.codex.model) next.codexModel = next.agents.codex.model;
    next.codexReasoningEffort = next.agents.codex.reasoningEffort;
    return next;
}

export function validateExplainSourceMode(value: unknown): ExplainSourceMode {
    switch (value) {
        case 'agent-first': case 'agent-only': case 'builtin': return value;
        default: throw new Error('解读来源仅支持 agent-first、agent-only 或 builtin');
    }
}

const aiProviders: readonly unknown[] = ['openai', 'gemini', 'anthropic', 'codex-agent', 'none'];
const aiStringFields = ['apiKey', 'model', 'baseUrl'] as const;

function isAiProvider(value: unknown): value is AiProviderType {
    return aiProviders.includes(value);
}

function isAiBaseUrl(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed) return true;
    if (!/^https?:\/\//i.test(trimmed)) return false;
    try {
        const url = new URL(trimmed);
        return !!url.hostname && (url.protocol === 'http:' || url.protocol === 'https:');
    }
    catch {
        return false;
    }
}

export function validateAiUpdate(input: unknown): asserts input is Partial<AiConfigInput> {
    if (!isPlainObject(input)) throw new Error('AI 配置必须为对象');
    for (const field of aiStringFields) {
        if (input[field] !== undefined && typeof input[field] !== 'string')
            throw new Error(`AI 配置中的 ${field} 必须为字符串`);
    }
    if (input.provider !== undefined && !isAiProvider(input.provider)) throw new Error('不支持的 AI 服务商');
    if (input.explainSourceMode !== undefined) validateExplainSourceMode(input.explainSourceMode);
    if (input.autoAnalyzeNewBranches !== undefined && typeof input.autoAnalyzeNewBranches !== 'boolean')
        throw new Error('自动分析新分支开关必须为布尔值');
    if (input.autoPreloadAi !== undefined && typeof input.autoPreloadAi !== 'boolean')
        throw new Error('后台静默预加载开关必须为布尔值');
    if (typeof input.baseUrl === 'string' && !isAiBaseUrl(input.baseUrl))
        throw new Error('API Base URL 必须为合法的 http:// 或 https:// 地址');
}

function normalizeAi(ai: AiConfigInput): AiConfigInput {
    validateAiUpdate(ai);
    const next = { ...ai, explainSourceMode: ai.explainSourceMode ?? 'agent-first' as const };
    if (next.provider === 'codex-agent' && next.model !== undefined) {
        next.model = next.model.trim() ? validateCodexModelName(next.model) : '';
    }
    if (next.baseUrl !== undefined) next.baseUrl = next.baseUrl.trim();
    return next;
}

function readAi(value: unknown, base: AiConfigInput): AiConfigInput {
    if (!isPlainObject(value)) return base;
    const provider = isAiProvider(value.provider) ? value.provider : base.provider;
    const ai = { ...base, ...(provider === 'codex-agent' ? { model: '', baseUrl: '' } : {}), provider };
    for (const field of aiStringFields) {
        const item = value[field];
        if (typeof item !== 'string' || (field === 'baseUrl' && !isAiBaseUrl(item))) continue;
        if (field === 'model' && provider === 'codex-agent' && /^-|[\x00-\x20\x7f]/.test(item.trim())) continue;
        ai[field] = item;
    }
    const mode = value.explainSourceMode;
    if (mode === 'agent-first' || mode === 'agent-only' || mode === 'builtin') ai.explainSourceMode = mode;
    if (typeof value.autoAnalyzeNewBranches === 'boolean') ai.autoAnalyzeNewBranches = value.autoAnalyzeNewBranches;
    if (typeof value.autoPreloadAi === 'boolean') ai.autoPreloadAi = value.autoPreloadAi;
    return normalizeAi(ai);
}

export function maskApiKey(key: unknown): string {
    if (typeof key !== 'string' || !key) return '';
    return key.length <= 8 ? '****' : `${key.slice(0, 3)}****${key.slice(-4)}`;
}

export async function writePrivateText(file: string, content: string, signal?: AbortSignal) {
    await replacePrivateText(file, content, signal);
}

async function replacePrivateText(file: string, content: string, signal?: AbortSignal, captureStat = false) {
    signal?.throwIfAborted();
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
        await fs.writeFile(tmp, content, { mode: 0o600 });
        // 使用即将原子替换的文件标识，避免把并发写入者的标识与本次内容绑定。
        const stat = captureStat ? await fs.stat(tmp, { bigint: true }) : undefined;
        signal?.throwIfAborted();
        await fs.rename(tmp, file);
        return stat;
    } finally {
        await fs.rm(tmp, { force: true });
    }
}

export async function writePrivateJson(file: string, data: unknown, signal?: AbortSignal) {
    await writePrivateText(file, JSON.stringify(data, null, 2), signal);
}

export function validateAutoLoginPath(url: unknown): asserts url is string {
    if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//') || url.includes('://') || /[\\\x00-\x1f\x7f]/.test(url))
        throw new Error('自动登录地址必须是以单个 / 开头的站内路径');
}

function validateJson(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string') throw new Error(`${field} 必须为 JSON 字符串`);
    try { JSON.parse(value); }
    catch { throw new Error(`${field} 必须为合法 JSON`); }
}

function updateAuth(previous: RepoAuthConfig | undefined, auth: RepoAuthConfigUpdate): RepoAuthConfig {
    if (!isPlainObject(auth)) throw new Error('免登录配置必须为对象');
    if (auth.mockAuthEnabled !== undefined && typeof auth.mockAuthEnabled !== 'boolean') throw new Error('Mock 鉴权开关必须为布尔值');
    if (auth.mockAuthPaths !== undefined && (!Array.isArray(auth.mockAuthPaths) || auth.mockAuthPaths.some(p => typeof p !== 'string' || !p.startsWith('/'))))
        throw new Error('自定义鉴权路径必须为站内路径数组');
    if (auth.mockUserJson !== undefined && auth.mockUserJson !== '') validateJson(auth.mockUserJson, 'Mock 用户信息');
    for (const field of ['presetCookies', 'presetLocalStorage', 'presetSessionStorage'] as const) {
        if (auth[field] !== undefined) assertStringMap(auth[field], field);
    }
    const { autoLogin, ...fields } = auth;
    const next: RepoAuthConfig = { ...previous, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) };
    if (autoLogin === null) delete next.autoLogin;
    else if (autoLogin !== undefined) {
        if (!isPlainObject(autoLogin)) throw new Error('自动登录配置必须为对象');
        for (const field of ['tokenPath', 'storageKey'] as const) {
            if (autoLogin[field] !== undefined && typeof autoLogin[field] !== 'string') throw new Error(`${field} 必须为字符串`);
        }
        if (typeof autoLogin.url === 'string' && !autoLogin.url.trim()) {
            if (autoLogin.bodyJson !== undefined) validateJson(autoLogin.bodyJson, '自动登录请求体');
            delete next.autoLogin;
        }
        else {
            validateAutoLoginPath(autoLogin.url);
            const bodyJson = autoLogin.bodyJson;
            validateJson(bodyJson, '自动登录请求体');
            next.autoLogin = { url: autoLogin.url, bodyJson, tokenPath: autoLogin.tokenPath, storageKey: autoLogin.storageKey };
        }
    }
    return next;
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

function normalizeConfig(parsed: Partial<Config>): Config {
    const base = defaults();
    const agent = parsed.agent;
    if (parsed.sessionSources !== undefined) validateSessionSources(parsed.sessionSources);
    return {
        ...base,
        ...parsed,
        ai: readAi(parsed.ai, base.ai),
        agent: {
            ...mergeAgentProfiles(base.agent, {
                defaultAgent: isTaskAgentId(agent?.defaultAgent) ? agent.defaultAgent : 'codex',
                codexModel: agent?.codexModel || DEFAULT_CODEX_MODEL,
                codexReasoningEffort: agent?.codexReasoningEffort ?? DEFAULT_CODEX_REASONING_EFFORT,
                agents: agent?.agents
            }),
            maxConcurrentTasks: agent?.maxConcurrentTasks,
            timeoutMinutes: agent?.timeoutMinutes,
            maxFollowUps: agent?.maxFollowUps ?? DEFAULT_MAX_FOLLOW_UPS,
            enableMcp: agent?.enableMcp !== false,
            verify: { sideEffectRatio: agent?.verify?.sideEffectRatio ?? DEFAULT_VERIFY_SIDE_EFFECT_RATIO }
        }
    };
}

const configStatKey = (stat: { ino: bigint; size: bigint; mtimeNs: bigint }) => `${stat.ino}:${stat.size}:${stat.mtimeNs}`;

function validateSessionSources(value: unknown): asserts value is SessionSourcesConfig {
    if (!isPlainObject(value)) throw new Error('会话来源配置必须为对象');
    for (const [id, enabled] of Object.entries(value)) {
        if (!isLocalSessionSource(id)) throw new Error('会话来源配置包含未知来源');
        if (typeof enabled !== 'boolean') throw new Error(`会话来源 ${id} 的开关必须为布尔值`);
    }
}

function assertPrewarmAllBranches(value: unknown): asserts value is boolean {
    if (typeof value !== 'boolean') throw new Error('后台预加载所有分支依赖开关必须为布尔值');
}

export class ConfigStore {
    private cached?: { file: string; statKey: string; config: Config; hashIndex: Map<string, string> };
    private chrome?: { key: string; expiresAt: number; result: ReturnType<typeof findChrome> };

    private cache(file: string, statKey: string, config: Config) {
        const hashIndex = new Map<string, string>();
        for (const repo of Object.keys(config.repoConfigs)) {
            const hash = repoHash(repo);
            if (!hashIndex.has(hash)) hashIndex.set(hash, repo);
        }
        return this.cached = { file, statKey, config, hashIndex };
    }

    private async readCached() {
        const file = path.resolve(dataHome(), 'config.json');
        try {
            const statKey = configStatKey(await fs.stat(file, { bigint: true }));
            const hit = this.cached;
            if (hit?.file === file && hit.statKey === statKey) return hit;
            const config = normalizeConfig(JSON.parse(await fs.readFile(file, 'utf8')));
            return this.cache(file, statKey, config);
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
                if (this.cached?.file === file) this.cached = undefined;
                return undefined;
            }
            throw e;
        }
    }

    async read(): Promise<Config> {
        const hit = await this.readCached();
        return hit ? structuredClone(hit.config) : defaults();
    }

    async getRepoConfig(repoPath?: string): Promise<RepoOverrideConfig> {
        const config = (await this.readCached())?.config;
        if (!config) return {};
        const repo = repoPath ?? config.activeRepoPath;
        return structuredClone(repo && config.repoConfigs[repo] || {});
    }

    async getRepoConfigByHash(hash: string): Promise<RepoOverrideConfig | undefined> {
        const hit = await this.readCached();
        if (!hit) return undefined;
        const repo = hit.hashIndex.get(hash);
        return repo === undefined ? undefined : structuredClone(hit.config.repoConfigs[repo]);
    }

    async save(config: Config) {
        const file = path.resolve(dataHome(), 'config.json');
        const content = JSON.stringify(config, null, 2);
        const stat = await replacePrivateText(file, content, undefined, true);
        this.cache(file, configStatKey(stat!), normalizeConfig(JSON.parse(content)));
    }
    async select(repoPath: string, opts?: { prewarmAllBranches?: boolean }) {
        const c = await this.read();
        if (opts?.prewarmAllBranches !== undefined) {
            assertPrewarmAllBranches(opts.prewarmAllBranches);
            c.repoConfigs[repoPath] = { ...c.repoConfigs[repoPath], prewarmAllBranches: opts.prewarmAllBranches };
        }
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
        sessionSources?: SessionSourcesConfig;
        ai?: Partial<AiConfigInput>;
        repoConfig?: RepoConfigUpdate;
        agent?: Partial<AgentConfig>;
    }) {
        if (!isPlainObject(input)) throw new Error('配置必须为对象');
        const c = await this.read();
        if (input.sessionSources !== undefined) {
            validateSessionSources(input.sessionSources);
            c.sessionSources = { ...c.sessionSources, ...input.sessionSources };
        }
        if (input.ai !== undefined) {
            validateAiUpdate(input.ai);
            const ai = Object.fromEntries(Object.entries(input.ai).filter(([, value]) => value !== undefined)) as Partial<AiConfigInput>;
            if (ai.apiKey === undefined || /^\S*\*+\S*$/.test(ai.apiKey))
                delete ai.apiKey;
            if (ai.provider === 'codex-agent' && c.ai.provider !== ai.provider) {
                ai.model ??= '';
                ai.baseUrl ??= '';
            }
            c.ai = normalizeAi({ ...c.ai, ...ai });
        }
        if (input.repoConfig !== undefined) {
            const patch = input.repoConfig;
            if (!isPlainObject(patch)) throw new Error('仓库配置必须为对象');
            const { codexSessionMode, codexSessionId, codexProjectId, codexSessionTitle } = patch;
            const next: RepoOverrideConfig = { ...(c.activeRepoPath ? c.repoConfigs[c.activeRepoPath] : undefined) };
            if (patch.prewarmAllBranches !== undefined) {
                assertPrewarmAllBranches(patch.prewarmAllBranches);
                next.prewarmAllBranches = patch.prewarmAllBranches;
            }
            for (const field of ['devCommand', 'installCommand', 'baseBranch'] as const) {
                const value = patch[field];
                if (value === undefined) continue;
                if (value !== null && typeof value !== 'string') throw new Error(`仓库配置中的 ${field} 必须为字符串`);
                if (!value?.trim()) delete next[field];
                else next[field] = value.trim();
            }
            if (patch.copyFiles !== undefined) {
                if (patch.copyFiles !== null && (!Array.isArray(patch.copyFiles) || patch.copyFiles.some(file => typeof file !== 'string')))
                    throw new Error('复制文件（copyFiles）必须为字符串数组');
                const copyFiles = patch.copyFiles?.map(file => file.trim()).filter(Boolean);
                if (copyFiles?.length) next.copyFiles = copyFiles;
                else delete next.copyFiles;
            }
            if (patch.defaultRoute !== undefined) {
                if (typeof patch.defaultRoute !== 'string') throw new Error('默认路由必须为字符串');
                next.defaultRoute = patch.defaultRoute;
            }
            if (patch.maxConcurrentInstances !== undefined) {
                if (!Number.isInteger(patch.maxConcurrentInstances) || patch.maxConcurrentInstances < 1)
                    throw new Error('预览并发上限必须为正整数');
                next.maxConcurrentInstances = patch.maxConcurrentInstances;
            }
            if (patch.routeParams !== undefined) {
                assertStringMap(patch.routeParams, '路由参数');
                next.routeParams = patch.routeParams;
            }
            if (patch.auth === null) delete next.auth;
            else if (patch.auth !== undefined) next.auth = updateAuth(next.auth, patch.auth);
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
            if (c.activeRepoPath) c.repoConfigs[c.activeRepoPath] = next;
        }
        if (input.agent !== undefined) {
            if (!isPlainObject(input.agent)) throw new Error('Agent 配置必须为对象');
            const nextAgent = mergeAgentProfiles(c.agent, input.agent);
            if (input.agent.maxConcurrentTasks !== undefined) {
                const n = input.agent.maxConcurrentTasks;
                if (!Number.isInteger(n) || n < 1 || n > 8)
                    throw new Error('任务并发上限必须为 1~8 的整数');
                nextAgent.maxConcurrentTasks = n;
            }
            if (input.agent.timeoutMinutes !== undefined) {
                const m = input.agent.timeoutMinutes;
                if (!Number.isFinite(m) || m < 1 || m > 120)
                    throw new Error('任务超时时间必须为 1~120 分钟');
                nextAgent.timeoutMinutes = m;
            }
            if (input.agent.maxFollowUps !== undefined) {
                const f = input.agent.maxFollowUps;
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
                if (!isPlainObject(input.agent.verify)) {
                    throw new Error('验收配置（agent.verify）必须为对象');
                }
                const nextVerify = { ...(nextAgent.verify || {}) };
                if (input.agent.verify.sideEffectRatio !== undefined) {
                    const ratio = input.agent.verify.sideEffectRatio;
                    if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
                        throw new Error('副作用阈值（sideEffectRatio）必须为 (0, 1] 之间的数字');
                    }
                    nextVerify.sideEffectRatio = ratio;
                }
                nextAgent.verify = nextVerify;
            }
            c.agent = nextAgent;
        }
        await this.save(c);
        return this.getPublicConfig(c);
    }
    async effectiveAi() {
        return effectiveAiConfig((await this.readCached())?.config.ai ?? defaults().ai);
    }
    async public() {
        return this.getPublicConfig();
    }
    private chromePath() {
        const key = `${process.platform}\0${process.env.BRANCH_LENS_CHROME_PATH ?? ''}`;
        if (this.chrome?.key === key && this.chrome.expiresAt > Date.now()) return this.chrome.result;
        const result = findChrome().catch(error => {
            if (this.chrome?.result === result) this.chrome = undefined;
            throw error;
        });
        this.chrome = { key, expiresAt: Date.now() + 60_000, result };
        return result;
    }
    async getPublicConfig(config?: Config): Promise<AppConfigResponse & { agent: AgentConfig }> {
        const c = config ?? await this.read();
        const ai = effectiveAiConfig(c.ai);
        const key = ai.apiKey || '';
        return {
            sessionSources: normalizeSessionSources(c.sessionSources),
            sessionSourceStatuses: await detectAllSessionSources(c.sessionSources),
            activeRepoPath: c.activeRepoPath,
            recentRepos: c.recentRepos,
            repoConfig: c.activeRepoPath ? c.repoConfigs[c.activeRepoPath] || {} : {},
            ai: {
                provider: ai.provider,
                explainSourceMode: ai.explainSourceMode,
                baseUrl: ai.baseUrl || '',
                model: ai.model || '',
                hasApiKey: !!key,
                apiKeyMasked: maskApiKey(key),
                autoAnalyzeNewBranches: ai.autoAnalyzeNewBranches !== false,
                autoPreloadAi: ai.autoPreloadAi !== false
            },
            chromePath: await this.chromePath(),
            agent: c.agent
        };
    }
    async effectiveAgent(): Promise<AgentConfig> {
        return structuredClone((await this.readCached())?.config.agent ?? defaults().agent);
    }
}
