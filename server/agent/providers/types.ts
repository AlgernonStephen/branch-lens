import type { ExecutionTrace, LocalSessionSource, SessionSourceStorageKind, TraceSessionSummary } from '../../types.js';
import type { ConversationTurn, repoConversationMatcher } from '../conversationFiles.js';

export type { ConversationTurn, LocalSessionSource };
export type RepoConversationMatcher = Awaited<ReturnType<typeof repoConversationMatcher>>;

export interface ProviderChronicleOptions {
    activeDshSessionId?: string;
}

export interface ProviderTraceOptions extends ProviderChronicleOptions {
    /** 即使会话已滑出最近窗口，仍应检查该 ID 的仓库归属。 */
    sessionId?: string;
}

export interface ParsedLocalTrace {
    meta: TraceSessionSummary;
    trace?: ExecutionTrace;
    /** DSH 历程节点使用事件序号，轨迹面板使用轮次序号。 */
    turnByEvent?: ReadonlyMap<number, number>;
}

export interface ProviderTraceHandle {
    source: LocalSessionSource;
    sessionId: string;
    version: string;
    cwd?: string;
    summary?: TraceSessionSummary;
    /** 读取同一已授权的会话。detail=false 只需 meta，detail=true 才展开步骤。 */
    readTrace(detail: boolean): Promise<ParsedLocalTrace | undefined>;
    /** 已知文件可原地复核归属和版本。其他来源由注册表按 ID 重新发现。 */
    refresh?(matcher: RepoConversationMatcher): Promise<ProviderTraceHandle | undefined>;
}

export interface SessionProvider {
    readonly id: LocalSessionSource;
    readonly label: string;
    readonly agentName: string;
    readonly storageKind: SessionSourceStorageKind;
    readonly description: string;
    cacheKey(): string;
    detectLocalHome(): Promise<{ detected: boolean; detectedPath: string | null }>;
    /** 发现和读取均须限定在 matcher 授权的仓库或 worktree。 */
    readChronicleTurns(matcher: RepoConversationMatcher, options?: ProviderChronicleOptions): Promise<ConversationTurn[]>;
    discoverTraceSessions(matcher: RepoConversationMatcher, options?: ProviderTraceOptions): Promise<ProviderTraceHandle[]>;
    /** 可选的轻量内容版本。省略时历程按实际读到的轮次更新。 */
    chronicleVersion?(): Promise<string>;
}
