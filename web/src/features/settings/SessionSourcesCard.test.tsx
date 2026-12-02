// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { useChronicleStore, useRepoStore, useUiStore } from '../../stores';
import { invalidateChronicleCache, setCachedChronicle } from '../../stores/chronicleStore';
import { LOCAL_SESSION_SOURCES, type AppConfigResponse, type SessionSourceStatus } from '../../types';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import { SettingsModal } from './SettingsModal';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeStatuses(): SessionSourceStatus[] {
  return createDefaultSessionSourceStatuses().map((item) => {
    if (item.id === 'antigravity') {
      return {
        ...item,
        detected: true,
        detectedPath: '~/.gemini/antigravity/brain',
        enabled: true,
      };
    }
    if (item.id === 'codex') {
      return {
        ...item,
        detected: true,
        detectedPath: '~/.codex/sessions',
        enabled: true,
      };
    }
    if (item.id === 'claude-code') {
      return {
        ...item,
        detected: true,
        detectedPath: '~/.claude/projects',
        enabled: false,
      };
    }
    return item;
  });
}

function makeConfig(overrides: Partial<AppConfigResponse> = {}): AppConfigResponse {
  const statuses = makeStatuses();
  const sources = {
    ...createDefaultSessionSources(),
    'claude-code': false,
  };
  return {
    sessionSources: sources,
    sessionSourceStatuses: statuses,
    activeRepoPath: '/tmp/demo-app',
    recentRepos: [],
    repoConfig: {},
    ai: {
      provider: 'none',
      baseUrl: '',
      model: '',
      hasApiKey: false,
      apiKeyMasked: '',
      autoAnalyzeNewBranches: false,
      autoPreloadAi: false,
    },
    chromePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ...overrides,
  };
}

describe('REQ-051 设置页「本地对话记录来源」9 工具只读探测卡片与开关持久化', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    invalidateChronicleCache();
    vi.spyOn(api, 'getDoctor').mockResolvedValue({
      platform: 'darwin',
      version: '0.5.0',
      cwd: '/tmp/demo-app',
      cwdIsGitRepo: true,
      cwdRepoPath: '/tmp/demo-app',
      activeRepoPath: '/tmp/demo-app',
      checks: [
        { id: 'node', status: 'ok', detail: 'Node.js 22.14.0' },
        { id: 'git', status: 'ok', detail: 'git version 2.47.0' },
        { id: 'packageManager', status: 'ok', detail: 'npm 10.9.0' },
        { id: 'chrome', status: 'ok', detail: '已找到浏览器' },
        { id: 'codex', status: 'ok', detail: 'Codex 已安装' },
        { id: 'ai', status: 'ok', detail: 'AI 就绪' },
        { id: 'repo', status: 'ok', detail: '/tmp/demo-app' },
      ],
    });
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ok: true,
      name: 'branch-lens',
      version: '0.5.0',
      pid: 1234,
      port: 4950,
      startedAt: '2026-12-02T00:00:00.000Z',
      dataHome: '/Users/dev/.branch-lens',
      activeRepoPath: '/tmp/demo-app',
      apiLevel: 1,
      host: 'browser',
    });
    vi.spyOn(api, 'getCodexSessions').mockResolvedValue({
      available: false,
      codexHome: '/tmp/.codex',
      repoPath: '/tmp/demo-app',
      matchedProjects: [],
      allProjects: [],
      sessions: [],
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useChronicleStore.getState().resetChronicle();
    useRepoStore.setState({
      config: makeConfig(),
      repo: {
        repoPath: '/tmp/demo-app',
        repoHash: 'demo-hash',
        repoName: 'demo-app',
        baseBranch: 'main',
        currentBranch: 'main',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: [],
        instances: {},
      },
      booting: false,
      instances: {},
      refreshing: false,
      cleaning: false,
    });
    useUiStore.setState({
      settingsOpen: true,
      settingsTab: 'env',
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('展示合规信任声明、全部 9 个工具探测状态与脱敏路径，点击开关调用 PUT /api/config 更新状态并失效历程缓存', async () => {
    setCachedChronicle('/tmp/demo-app', 'requirement', {
      granularity: 'requirement',
      repoPath: '/tmp/demo-app',
      repoName: 'demo-app',
      baseBranch: 'main',
      fingerprint: 'fp-old',
      generatedAt: '2026-12-02T00:00:00.000Z',
      cached: false,
      sourceMode: 'agent-first',
      primaryOrigin: 'agent-chronicle',
      aiPowered: false,
      overview: '',
      stats: {
        totalPhases: 0,
        totalNodes: 0,
        mergedCount: 0,
        activeCount: 0,
        agentNativeCount: 0,
        branchLensTaskCount: 0,
        aiOrStaticCount: 0,
      },
      phases: [],
      nodes: [],
      edges: [],
      fullMarkdown: '',
    });

    const updateSpy = vi.spyOn(api, 'updateConfig').mockImplementation(async (body) => {
      const current = useRepoStore.getState().config!;
      const nextSources = {
        ...current.sessionSources,
        ...(body.sessionSources ?? {}),
      };
      const nextStatuses = current.sessionSourceStatuses.map((s) => ({
        ...s,
        enabled: nextSources[s.id] !== false,
      }));
      return {
        ...current,
        sessionSources: nextSources,
        sessionSourceStatuses: nextStatuses,
      };
    });

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const card = container.querySelector('[data-testid="settings-session-sources-card"]') as HTMLElement;
    expect(card).not.toBeNull();

    // Compliance trust banner
    const banner = card.querySelector('[data-testid="session-sources-compliance-banner"]') as HTMLElement;
    expect(banner.textContent).toContain('仅本机只读解析日志文件，不读账号凭证 / Token，不联网');

    // All 9 tools rendered
    for (const id of LOCAL_SESSION_SOURCES) {
      expect(card.querySelector(`[data-testid="session-source-row-${id}"]`)).not.toBeNull();
      expect(card.querySelector(`[data-testid="session-source-toggle-${id}"]`)).not.toBeNull();
    }

    // Detected vs not installed status badges & redacted detectedPath
    expect(card.querySelector('[data-testid="session-source-status-antigravity"]')?.textContent).toBe(
      '已检测到',
    );
    expect(card.querySelector('[data-testid="session-source-path-antigravity"]')?.textContent).toBe(
      '~/.gemini/antigravity/brain',
    );
    expect(card.querySelector('[data-testid="session-source-status-orca"]')?.textContent).toBe(
      '未安装',
    );
    expect(card.querySelector('[data-testid="session-source-path-orca"]')).toBeNull();

    // Initial toggle states
    const agToggle = card.querySelector(
      '[data-testid="session-source-toggle-antigravity"]',
    ) as HTMLButtonElement;
    const claudeToggle = card.querySelector(
      '[data-testid="session-source-toggle-claude-code"]',
    ) as HTMLButtonElement;
    expect(agToggle.getAttribute('role')).toBe('switch');
    expect(agToggle.getAttribute('aria-checked')).toBe('true');
    expect(claudeToggle.getAttribute('aria-checked')).toBe('false');

    const prevStaleVersion = useChronicleStore.getState().staleVersion;

    // Click Antigravity toggle -> calls PUT /api/config { sessionSources: { antigravity: false } }
    await act(async () => {
      agToggle.click();
    });

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith({
      sessionSources: { antigravity: false },
    });
    expect(agToggle.getAttribute('aria-checked')).toBe('false');
    expect(useChronicleStore.getState().staleVersion).toBe(prevStaleVersion + 1);
    expect(card.querySelector('[data-testid="session-sources-update-notice"]')?.textContent).toContain(
      '已停用「Antigravity」来源',
    );
  });

  it('后端保存失败时展示单行错误且保持原开关状态；缺失 sessionSourceStatuses 时优雅回退默认 9 项', async () => {
    useRepoStore.setState({
      config: makeConfig({ sessionSourceStatuses: [] }),
    });
    vi.spyOn(api, 'updateConfig').mockRejectedValueOnce(new Error('磁盘只读无法写入配置'));

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const card = container.querySelector('[data-testid="settings-session-sources-card"]') as HTMLElement;
    expect(card.querySelectorAll('[role="listitem"]')).toHaveLength(9);

    const cursorToggle = card.querySelector(
      '[data-testid="session-source-toggle-cursor"]',
    ) as HTMLButtonElement;
    expect(cursorToggle.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      cursorToggle.click();
    });

    expect(cursorToggle.getAttribute('aria-checked')).toBe('true');
    expect(card.querySelector('[data-testid="session-source-error-cursor"]')?.textContent).toContain(
      '磁盘只读无法写入配置',
    );
  });
});
