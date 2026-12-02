import { mapLimit } from '../../git/tree.js';
import { LOCAL_SESSION_SOURCES, type LocalSessionSource, type SessionSourcesConfig, type SessionSourceStatus } from '../../types.js';
import { unavailableConversation } from '../conversationFiles.js';
import { antigravityProvider } from './antigravityProvider.js';
import { claudeCodeProvider } from './claudeCodeProvider.js';
import { cursorProvider } from './cursorProvider.js';
import { geminiCliProvider } from './geminiCliProvider.js';
import { opencodeProvider } from './opencodeProvider.js';
import { orcaProvider } from './orcaProvider.js';
import { t3CodeProvider } from './t3CodeProvider.js';
import { codexProvider } from './codexProvider.js';
import { dshProvider } from './dshProvider.js';
import { SESSION_PROVIDER_METADATA } from './metadata.js';
import { redactText, sanitizeTurn } from './redact.js';
import { unavailableSqlite } from './sqliteReadOnly.js';
import type { ProviderChronicleOptions, ProviderTraceOptions, RepoConversationMatcher, SessionProvider } from './types.js';

export { SESSION_PROVIDER_METADATA, isLocalSessionSource } from './metadata.js';

const providers = new Map<LocalSessionSource, SessionProvider>([
    codexProvider, dshProvider, claudeCodeProvider, antigravityProvider, geminiCliProvider, cursorProvider,
    t3CodeProvider, opencodeProvider, orcaProvider
].map(p => [p.id, p]));
let generation = 0;

export function registerSessionProvider(provider: SessionProvider) {
    const previous = providers.get(provider.id);
    providers.set(provider.id, provider);
    generation++;
    return () => {
        if (previous) providers.set(provider.id, previous);
        else providers.delete(provider.id);
        generation++;
    };
}

export const getSessionProvider = (id: LocalSessionSource) => providers.get(id);
export const listSessionProviders = () => LOCAL_SESSION_SOURCES.flatMap(id => providers.get(id) ?? []);
export const getEnabledSessionProviders = (config?: SessionSourcesConfig) =>
    listSessionProviders().filter(provider => config?.[provider.id] !== false);

export function normalizeSessionSources(config?: SessionSourcesConfig): Record<LocalSessionSource, boolean> {
    return Object.fromEntries(LOCAL_SESSION_SOURCES.map(id => [id, config?.[id] !== false])) as Record<LocalSessionSource, boolean>;
}

export function sessionSourceCacheKey(config?: SessionSourcesConfig, all = false) {
    const selected = all ? listSessionProviders() : getEnabledSessionProviders(config);
    return JSON.stringify([generation, normalizeSessionSources(config), selected.map(p => [p.id, p.cacheKey()])]);
}

/** 磁盘或会话数据故障只影响本来源，其他异常沿原错误路径上抛。 */
export async function readSessionData<T>(read: () => Promise<T>, unavailable: T): Promise<T> {
    try { return await read(); }
    catch (error) {
        if (unavailableConversation(error) || unavailableSqlite(error)) return unavailable;
        throw error;
    }
}

const detections = new Map<string, { until: number; result: Promise<SessionSourceStatus[]> }>();

export function detectAllSessionSources(config?: SessionSourcesConfig): Promise<SessionSourceStatus[]> {
    const key = sessionSourceCacheKey(config, true);
    const cached = detections.get(key);
    if (cached && cached.until > Date.now()) return cached.result;
    const result = Promise.all(LOCAL_SESSION_SOURCES.map(async id => {
        const provider = providers.get(id);
        const { label, storageKind, description } = provider ?? SESSION_PROVIDER_METADATA[id];
        const missing = { detected: false, detectedPath: null };
        const detection = provider ? await readSessionData(() => provider.detectLocalHome(), missing) : missing;
        return { id, label, storageKind, description, enabled: config?.[id] !== false, ...detection,
            detectedPath: detection.detectedPath === null ? null : redactText(detection.detectedPath) };
    }));
    detections.set(key, { until: Date.now() + 5_000, result });
    if (detections.size > 16) detections.delete(detections.keys().next().value!);
    return result;
}

export async function chronicleSourcesVersion(config?: SessionSourcesConfig) {
    const enabled = getEnabledSessionProviders(config);
    if (enabled.some(p => !p.chronicleVersion)) return;
    return [sessionSourceCacheKey(config), await mapLimit(enabled, 2, p => readSessionData(() => p.chronicleVersion!(), undefined))];
}

export async function readAllChronicleTurns(matcher: RepoConversationMatcher, config?: SessionSourcesConfig,
    options?: ProviderChronicleOptions & { source?: LocalSessionSource }) {
    const enabled = getEnabledSessionProviders(config).filter(p => !options?.source || p.id === options.source);
    return mapLimit(enabled, 2, async p => ({
        source: p.id, turns: (await readSessionData(() => p.readChronicleTurns(matcher, options), [])).map(sanitizeTurn)
    }));
}

export async function discoverAllTraceSessions(matcher: RepoConversationMatcher, config?: SessionSourcesConfig,
    options?: ProviderTraceOptions & { source?: LocalSessionSource }) {
    const enabled = getEnabledSessionProviders(config).filter(p => !options?.source || p.id === options.source);
    return (await mapLimit(enabled, 2, p => readSessionData(() => p.discoverTraceSessions(matcher, options), []))).flat();
}
