// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { useChronicleStore, useRepoStore, useUiStore } from '../../stores';
import {
  LOCAL_SESSION_SOURCES,
  type ChronicleNode,
  type ProjectChronicle,
} from '../../types';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import { ChronicleStage } from './ChronicleStage';
import {
  CONVERSATION_SOURCE_META,
  DEFAULT_CHRONICLE_FILTERS,
  computeSwimlaneLayout,
  filterChronicleNodes,
  formatOriginBadgeText,
  getAvailableConversationSources,
  hasActiveFilters,
  resolveTraceSourceFromChronicleNode,
} from './chronicleMeta';
import { useChronicleViewStore } from './chronicleViewStore';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flush(ms = 24): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function makeRequirementNode(
  id: string,
  source: ChronicleNode['origin']['conversationSource'],
  title: string,
  turnIndex: number,
  timestamp: string,
): ChronicleNode {
  return {
    id,
    phaseId: 'phase-multi',
    ref: 'main',
    title,
    sha: `${id.replace(/[^a-z0-9]/gi, '').padEnd(14, '0')}`,
    shortSha: `${id.replace(/[^a-z0-9]/gi, '').padEnd(7, '0').slice(0, 7)}`,
    parentRef: 'main',
    mergeBaseSha: '1111111aaaaaaa',
    status: 'trunk',
    timestamp,
    requirementOrigin: title,
    hasRecordedRequirement: source !== 'git-inferred',
    summary: `${title} 摘要`,
    improvements: [],
    impactCategory: 'frontend',
    origin: {
      kind: source === 'git-inferred' ? 'git-static' : 'agent-chronicle',
      label: source || 'Git',
      conversationSource: source,
    },
    evidence: { changedFilesCount: 2, commitShas: ['1111111aaaaaaa'] },
    requirementMeta: source
      ? {
          turnIndex,
          conversationSource: source,
          sessionId: `sess-${id}`,
          sessionTitle: `${title} 会话`,
          userPrompt: title,
          linkedCommitCount: 1,
          linkedRefs: ['main'],
        }
      : undefined,
  };
}

function makeMultiSourceChronicle(nodes: ChronicleNode[]): ProjectChronicle {
  return {
    granularity: 'requirement',
    repoPath: '/tmp/multi-source-repo',
    repoName: 'multi-source-repo',
    baseBranch: 'main',
    fingerprint: 'fp-multi',
    generatedAt: '2026-12-02T01:00:00.000Z',
    cached: false,
    sourceMode: 'agent-first',
    primaryOrigin: 'agent-chronicle',
    aiPowered: false,
    overview: '多工具只读对话聚合演进',
    stats: {
      totalPhases: 1,
      totalNodes: nodes.length,
      mergedCount: 0,
      activeCount: nodes.length,
      agentNativeCount: nodes.length,
      branchLensTaskCount: 0,
      aiOrStaticCount: 0,
    },
    phases: [
      {
        id: 'phase-multi',
        order: 1,
        title: '多 AI 工具协同开发',
        goal: '验证 9 大本地只读对话来源聚合与动态筛选',
        summary: '覆盖 Antigravity / Claude Code / Codex / Git 归纳',
        nodeIds: nodes.map((n) => n.id),
      },
    ],
    nodes,
    edges: nodes.slice(1).map((n, idx) => ({
      id: `edge-${idx}`,
      fromId: nodes[idx].id,
      toId: n.id,
      kind: 'trunk' as const,
    })),
    fullMarkdown: '# multi-source',
  };
}

describe('REQ-051 多主流 AI 编程工具（9 来源）Chronicle 语义映射与动态来源筛选', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({ mode: 'chronicle', theme: 'light', visualStyle: 'glass' });
    useRepoStore.setState({
      repo: {
        repoPath: '/tmp/multi-source-repo',
        repoHash: 'multi-source-hash',
        repoName: 'multi-source-repo',
        baseBranch: 'main',
        currentBranch: 'main',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: [],
        instances: {},
      },
      config: {
        sessionSources: createDefaultSessionSources(),
        sessionSourceStatuses: createDefaultSessionSourceStatuses(),
        activeRepoPath: '/tmp/multi-source-repo',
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
        chromePath: null,
      },
    });
    useChronicleStore.getState().resetChronicle();
    useChronicleStore.setState({ granularity: 'requirement' });
    useChronicleViewStore.getState().resetAll();
    window.localStorage.clear();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('CONVERSATION_SOURCE_META 完整覆盖全部 9 大本地来源 + 3 辅助来源，准确解析徽标、过滤器与 Trace 来源', () => {
    const expectedShortLabels: Record<string, string> = {
      codex: '✦ Codex 对话',
      dsh: '✦ DSH 对话',
      'claude-code': '✦ Claude Code',
      antigravity: '✦ Antigravity',
      'gemini-cli': '✦ Gemini CLI',
      cursor: '✦ Cursor',
      't3-code': '✦ T3 Code',
      opencode: '✦ OpenCode',
      orca: '✦ Orca',
    };

    for (const id of LOCAL_SESSION_SOURCES) {
      const meta = CONVERSATION_SOURCE_META[id];
      expect(meta).toBeDefined();
      expect(meta.shortLabel).toBe(expectedShortLabels[id]);
      expect(meta.badgeLabel.includes('✦')).toBe(false);
      expect(meta.colorToken).toContain('--bl-src-');
      expect(
        formatOriginBadgeText({ kind: 'agent-chronicle', label: id, conversationSource: id }),
      ).toBe(expectedShortLabels[id]);

      const node = makeRequirementNode(`n-${id}`, id, `来自 ${id}`, 1, '2026-12-02T01:00:00.000Z');
      expect(resolveTraceSourceFromChronicleNode(node)).toBe(id);
    }

    const nodes = [
      makeRequirementNode('n-ag', 'antigravity', 'Antigravity 需求', 1, '2026-12-02T01:00:00.000Z'),
      makeRequirementNode('n-cc', 'claude-code', 'Claude Code 需求', 2, '2026-12-02T02:00:00.000Z'),
      makeRequirementNode('n-no-src', undefined, '普通分支节点', 3, '2026-12-02T03:00:00.000Z'),
    ];

    expect(hasActiveFilters(DEFAULT_CHRONICLE_FILTERS)).toBe(false);
    const agFilter = { ...DEFAULT_CHRONICLE_FILTERS, conversationSource: 'antigravity' as const };
    expect(hasActiveFilters(agFilter)).toBe(true);
    const filtered = filterChronicleNodes(nodes, agFilter);
    expect(filtered.map((n) => n.id)).toEqual(['n-ag']);

    const available = getAvailableConversationSources(nodes);
    expect(available.map((a) => `${a.source}:${a.count}`)).toEqual([
      'claude-code:1',
      'antigravity:1',
    ]);

    // Layout-first, filter-later coordinate invariance holds for conversationSource filter
    const fixture = makeMultiSourceChronicle(nodes);
    const baseLayout = computeSwimlaneLayout(fixture.phases, fixture.nodes, fixture.edges, 'main', {
      trunkCollapseEnabled: false,
    });
    const filteredLayout = computeSwimlaneLayout(
      fixture.phases,
      fixture.nodes,
      fixture.edges,
      'main',
      { filters: agFilter, trunkCollapseEnabled: false },
    );
    const baseAg = baseLayout.nodes.find((n) => n.id === 'n-ag')!;
    const filteredAg = filteredLayout.nodes.find((n) => n.id === 'n-ag')!;
    expect(filteredAg.x).toBe(baseAg.x);
    expect(filteredAg.y).toBe(baseAg.y);
  });

  it('ChronicleStage 仅在 >= 2 种对话来源时渲染动态来源筛选器（只含实际出现来源），筛选与跳转轨迹准确生效', async () => {
    const multiNodes = [
      makeRequirementNode('ag-1', 'antigravity', 'Antigravity 前端交互设计', 1, '2026-12-02T01:00:00.000Z'),
      makeRequirementNode('cc-1', 'claude-code', 'Claude Code 架构整理', 2, '2026-12-02T02:00:00.000Z'),
      makeRequirementNode('cx-1', 'codex', 'Codex 后端契约实现', 3, '2026-12-02T03:00:00.000Z'),
      makeRequirementNode('git-1', 'git-inferred', 'Git 提交归纳', 4, '2026-12-02T04:00:00.000Z'),
    ];
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(makeMultiSourceChronicle(multiNodes));
    const traceSpy = vi.spyOn(api, 'getChronicleTrace').mockResolvedValue({
      repoPath: '/tmp/multi-source-repo',
      sessions: [],
      trace: null,
    });

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    // 4 cards rendered & each displays accurate source badge
    expect(container.querySelectorAll('[data-chronicle-node-id]')).toHaveLength(4);
    expect(container.querySelector('[data-chronicle-node-id="ag-1"]')?.textContent).toContain(
      '✦ Antigravity',
    );
    expect(container.querySelector('[data-chronicle-node-id="cc-1"]')?.textContent).toContain(
      '✦ Claude Code',
    );

    // Dynamic conversation source LiquidSelect appears (0 native <select>)
    expect(container.querySelectorAll('select')).toHaveLength(0);
    const sourceTrigger = container.querySelector(
      '[data-testid="chronicle-filter-conversation-source"]',
    ) as HTMLButtonElement;
    expect(sourceTrigger).not.toBeNull();

    await act(async () => {
      sourceTrigger.click();
    });
    const menu = document.body.querySelector(
      '[data-testid="chronicle-filter-conversation-source-menu"]',
    ) as HTMLElement;
    expect(menu).not.toBeNull();
    const optionValues = Array.from(menu.querySelectorAll('[role="option"]')).map((el) =>
      el.getAttribute('data-option-value'),
    );
    // Only sources actually present in this repo are listed (no cursor / orca / opencode / dsh)
    expect(optionValues).toEqual(['all', 'codex', 'claude-code', 'antigravity', 'git-inferred']);

    // Filter to Antigravity -> only ag-1 remains
    const agOption = menu.querySelector(
      '[role="option"][data-option-value="antigravity"]',
    ) as HTMLButtonElement;
    expect(agOption.textContent).toContain('Antigravity (1)');
    await act(async () => {
      agOption.click();
    });
    expect(container.querySelectorAll('[data-chronicle-node-id]')).toHaveLength(1);
    expect(container.querySelector('[data-chronicle-node-id="ag-1"]')).not.toBeNull();

    // Click ag-1 -> drawer -> open trace -> passes source: 'antigravity'
    await act(async () => {
      (container.querySelector('[data-chronicle-node-id="ag-1"]') as HTMLElement).click();
    });
    await flush();
    const openTraceBtn = container.querySelector(
      '[data-testid="chronicle-open-trace-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      openTraceBtn.click();
    });
    await vi.waitFor(
      () => {
        expect(traceSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            source: 'antigravity',
            sessionId: 'sess-ag-1',
            nodeId: 'ag-1',
            turnIndex: 1,
          }),
        );
      },
      { timeout: 3000 },
    );
  });

  it('仅 1 种对话来源时隐藏动态对话来源筛选器，保持工具栏零噪音', async () => {
    const singleNodes = [
      makeRequirementNode('ag-only-1', 'antigravity', '单一来源节点 1', 1, '2026-12-02T01:00:00.000Z'),
      makeRequirementNode('ag-only-2', 'antigravity', '单一来源节点 2', 2, '2026-12-02T02:00:00.000Z'),
    ];
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(makeMultiSourceChronicle(singleNodes));

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flush();

    expect(container.querySelector('[data-testid="chronicle-filter-conversation-source"]')).toBeNull();
  });
});
