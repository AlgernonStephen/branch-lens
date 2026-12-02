import {
  LOCAL_SESSION_SOURCES,
  type AppConfigResponse,
  type LocalSessionSource,
  type SessionSourceStatus,
  type SessionSourceStorageKind,
} from '../types';

export const STORAGE_KIND_LABELS: Record<SessionSourceStorageKind, string> = {
  jsonl: 'JSONL',
  sqlite: 'SQLite',
  mixed: '混合',
};

export interface LocalSessionSourceUiMeta {
  id: LocalSessionSource;
  label: string;
  storageKind: SessionSourceStorageKind;
  description: string;
  colorToken: string;
}

export const LOCAL_SESSION_SOURCE_META: Record<LocalSessionSource, LocalSessionSourceUiMeta> = {
  codex: {
    id: 'codex',
    label: 'Codex',
    storageKind: 'mixed',
    description: '本地 Codex 会话索引和对话日志',
    colorToken: 'var(--bl-src-codex)',
  },
  dsh: {
    id: 'dsh',
    label: 'DSH',
    storageKind: 'jsonl',
    description: 'DSH 对话日志和分叉记录',
    colorToken: 'var(--bl-src-dsh)',
  },
  'claude-code': {
    id: 'claude-code',
    label: 'Claude Code',
    storageKind: 'jsonl',
    description: 'Claude Code 项目对话日志',
    colorToken: 'var(--bl-src-claude-code)',
  },
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity',
    storageKind: 'mixed',
    description: 'Antigravity 本地工作区对话记录',
    colorToken: 'var(--bl-src-antigravity)',
  },
  'gemini-cli': {
    id: 'gemini-cli',
    label: 'Gemini CLI',
    storageKind: 'jsonl',
    description: 'Gemini CLI 本地项目会话',
    colorToken: 'var(--bl-src-gemini-cli)',
  },
  cursor: {
    id: 'cursor',
    label: 'Cursor',
    storageKind: 'sqlite',
    description: 'Cursor 本地编辑器对话记录',
    colorToken: 'var(--bl-src-cursor)',
  },
  't3-code': {
    id: 't3-code',
    label: 'T3 Code',
    storageKind: 'sqlite',
    description: 'T3 Code 本地会话数据库',
    colorToken: 'var(--bl-src-t3-code)',
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    storageKind: 'mixed',
    description: 'OpenCode 本地会话和消息记录',
    colorToken: 'var(--bl-src-opencode)',
  },
  orca: {
    id: 'orca',
    label: 'Orca',
    storageKind: 'sqlite',
    description: 'Orca 本地会话数据库',
    colorToken: 'var(--bl-src-orca)',
  },
};

const LOCAL_SESSION_SOURCE_SET = new Set<string>(LOCAL_SESSION_SOURCES);

export function isLocalSessionSource(value: unknown): value is LocalSessionSource {
  return typeof value === 'string' && LOCAL_SESSION_SOURCE_SET.has(value);
}

export const DEFAULT_SESSION_SOURCES: Record<LocalSessionSource, boolean> = Object.fromEntries(
  LOCAL_SESSION_SOURCES.map((id) => [id, true]),
) as Record<LocalSessionSource, boolean>;

export const DEFAULT_SESSION_SOURCE_STATUSES: SessionSourceStatus[] = LOCAL_SESSION_SOURCES.map(
  (id) => {
    const meta = LOCAL_SESSION_SOURCE_META[id];
    return {
      id,
      label: meta.label,
      storageKind: meta.storageKind,
      enabled: true,
      detected: false,
      detectedPath: null,
      description: meta.description,
    };
  },
);

export function createDefaultSessionSources(): Record<LocalSessionSource, boolean> {
  return { ...DEFAULT_SESSION_SOURCES };
}

export function createDefaultSessionSourceStatuses(): SessionSourceStatus[] {
  return DEFAULT_SESSION_SOURCE_STATUSES.map((item) => ({ ...item }));
}

export function resolveSessionSourceStatuses(
  config: Pick<AppConfigResponse, 'sessionSources' | 'sessionSourceStatuses'> | null | undefined,
): SessionSourceStatus[] {
  const byId = new Map<LocalSessionSource, SessionSourceStatus>();
  for (const status of config?.sessionSourceStatuses ?? []) {
    if (isLocalSessionSource(status.id)) {
      byId.set(status.id, status);
    }
  }
  const sourceMap = config?.sessionSources;
  return LOCAL_SESSION_SOURCES.map((id) => {
    const meta = LOCAL_SESSION_SOURCE_META[id];
    const incoming = byId.get(id);
    const enabled =
      typeof sourceMap?.[id] === 'boolean'
        ? sourceMap[id]
        : typeof incoming?.enabled === 'boolean'
          ? incoming.enabled
          : true;
    return {
      id,
      label: incoming?.label || meta.label,
      storageKind: incoming?.storageKind || meta.storageKind,
      description: incoming?.description || meta.description,
      detected: Boolean(incoming?.detected),
      detectedPath: incoming?.detectedPath ?? null,
      enabled,
    };
  });
}
