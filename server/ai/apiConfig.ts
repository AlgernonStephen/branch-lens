import { createHash } from 'node:crypto';
import type { AiConfigInput, AiProviderType } from '../types.js';

export const providerDefaults = {
    deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
    openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    gemini: { baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash' },
    anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-sonnet-latest' },
    custom: { baseUrl: '', model: '' },
    'codex-agent': { baseUrl: '', model: '' },
    none: { baseUrl: '', model: '' }
} satisfies Record<AiProviderType, { baseUrl: string; model: string }>;

export function requiresAiApiKey(ai: AiConfigInput): boolean {
    return ai.provider !== 'none' && ai.provider !== 'codex-agent' && !(ai.provider === 'custom' && ai.authHeader === 'none');
}

export function isAiConfigured(ai: AiConfigInput): boolean {
    if (ai.provider === 'none' || ai.provider === 'codex-agent') return false;
    return requiresAiApiKey(ai) ? Boolean(ai.apiKey?.trim()) : Boolean(ai.baseUrl?.trim());
}

/** 默认接口沿用原缓存键。非默认地址和请求头仅以摘要进入持久化的分析配置标识。 */
export function aiTransportCacheParts(ai: AiConfigInput): string[] {
    if (ai.provider !== 'custom') {
        if (!ai.baseUrl || ai.baseUrl === providerDefaults[ai.provider].baseUrl) return [];
        return [createHash('sha256').update(ai.baseUrl).digest('hex')];
    }
    const headers = Object.entries(ai.extraHeaders ?? {}).map(([name, value]) => [name.toLowerCase(), value])
        .sort(([a], [b]) => a.localeCompare(b));
    const transport = [ai.baseUrl, ai.apiProtocol ?? 'openai-chat', ai.authHeader ?? 'auto',
        requiresAiApiKey(ai) ? ai.apiKey : undefined, headers];
    return [createHash('sha256').update(JSON.stringify(transport)).digest('hex')];
}
