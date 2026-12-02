import type { LocalSessionSource, SessionProvider } from './types.js';

export const SESSION_PROVIDER_METADATA = {
    codex: { label: 'Codex', agentName: 'Codex', storageKind: 'mixed', description: '本地 Codex 会话索引和对话日志' },
    dsh: { label: 'DSH', agentName: 'DeepSeek Harness', storageKind: 'jsonl', description: 'DSH 对话日志和分叉记录' },
    'claude-code': { label: 'Claude Code', agentName: 'Claude Code', storageKind: 'jsonl', description: 'Claude Code 项目对话日志' },
    antigravity: { label: 'Antigravity', agentName: 'Antigravity', storageKind: 'mixed', description: 'Antigravity 本地工作区对话记录' },
    'gemini-cli': { label: 'Gemini CLI', agentName: 'Gemini CLI', storageKind: 'jsonl', description: 'Gemini CLI 本地项目会话' },
    cursor: { label: 'Cursor', agentName: 'Cursor', storageKind: 'sqlite', description: 'Cursor 本地编辑器对话记录' },
    't3-code': { label: 'T3 Code', agentName: 'T3 Code', storageKind: 'sqlite', description: 'T3 Code 本地会话数据库' },
    opencode: { label: 'OpenCode', agentName: 'OpenCode', storageKind: 'mixed', description: 'OpenCode 本地会话和消息记录' },
    orca: { label: 'Orca', agentName: 'Orca', storageKind: 'sqlite', description: 'Orca 本地会话数据库' }
} satisfies Record<LocalSessionSource, Pick<SessionProvider, 'label' | 'agentName' | 'storageKind' | 'description'>>;

export function isLocalSessionSource(value?: string): value is LocalSessionSource {
    return value !== undefined && Object.hasOwn(SESSION_PROVIDER_METADATA, value);
}
