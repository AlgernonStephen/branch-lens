import { homedir } from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import type { AiConfigInput, AppConfigResponse, RecentRepoItem, RepoOverrideConfig } from '../types.js';
import { findChrome } from '../ai/capture.js';
export const dataHome = () => process.env.BRANCH_LENS_HOME || path.join(homedir(), '.branch-lens');
type Config = {
    activeRepoPath: string | null;
    recentRepos: RecentRepoItem[];
    repoConfigs: Record<string, RepoOverrideConfig>;
    ai: AiConfigInput;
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
    }
});
export class ConfigStore {
    async read(): Promise<Config> {
        try {
            return { ...defaults(), ...JSON.parse(await fs.readFile(path.join(dataHome(), 'config.json'), 'utf8')) };
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT')
                return defaults();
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
            chromePath: await findChrome()
        };
    }
}
