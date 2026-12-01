// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../../api';
import {
  useChronicleStore,
  useCompareStore,
  useRepoStore,
  useTaskStore,
  useUiStore,
} from '../../stores';
import type { ProjectChronicle } from '../../types';
import { ChronicleStage } from './ChronicleStage';
import { useChronicleViewStore } from './chronicleViewStore';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeChronicleFixture(overrides: Partial<ProjectChronicle> = {}): ProjectChronicle {
  return {
    repoPath: '/tmp/demo-app',
    repoName: 'demo-app',
    baseBranch: 'main',
    fingerprint: 'fp-1',
    generatedAt: '2026-11-28T01:00:00.000Z',
    cached: false,
    sourceMode: 'agent-first',
    primaryOrigin: 'agent-chronicle',
    agentChronicleSource: 'mcp',
    aiPowered: false,
    aiFallbackReason: '未配置外部大模型 API 密钥，已使用原开发 Agent 档案与 Git 拓扑梳理。',
    overview: '从最小可用主干起步，完成登录会话同步、顶栏瘦身与历史任务清理三个演进节点。',
    stats: {
      totalPhases: 2,
      totalNodes: 5,
      mergedCount: 2,
      activeCount: 2,
      agentNativeCount: 2,
      branchLensTaskCount: 1,
      aiOrStaticCount: 2,
    },
    phases: [
      {
        id: 'phase-1',
        order: 1,
        title: '基础架构与免登闭环',
        goal: '打通仓库主干与本地认证能力',
        summary: '建立工程底座并合入认证免登分支。',
        startAt: '2026-11-20T09:00:00.000Z',
        endAt: '2026-11-22T18:00:00.000Z',
        nodeIds: ['trunk:111', 'branch:feat/auth', 'trunk:222'],
      },
      {
        id: 'phase-2',
        order: 2,
        title: '体验精简与工作区迭代',
        goal: '通过任务工作流迭代 UI 并清理历史遗留',
        summary: '并行推进任务修复与当前未提交探索。',
        startAt: '2026-11-24T10:00:00.000Z',
        endAt: '2026-11-28T01:00:00.000Z',
        nodeIds: ['task:t-arch', 'working'],
      },
    ],
    nodes: [
      {
        id: 'trunk:111',
        phaseId: 'phase-1',
        ref: 'main',
        title: '初始化项目主干（v0.1.0）',
        sha: '1111111aaaaaaa',
        shortSha: '1111111',
        parentRef: 'main',
        mergeBaseSha: '1111111aaaaaaa',
        status: 'trunk',
        timestamp: '2026-11-20T09:00:00.000Z',
        requirementOrigin: '搭建 Vite + React 前端基础框架与主干基线',
        summary: '创建核心工程骨架并打上 v0.1.0 基线标签。',
        improvements: ['初始化 Vite 配置与基础目录结构'],
        impactCategory: 'config',
        origin: { kind: 'git-static', label: 'Git 记录' },
        evidence: {
          commitShas: ['1111111aaaaaaa'],
          commitMessages: ['chore: init project'],
          changedFilesCount: 6,
          changedFiles: ['package.json', 'vite.config.ts'],
        },
      },
      {
        id: 'branch:feat/auth',
        phaseId: 'phase-1',
        ref: 'feat/auth',
        title: '本地 Mock 免登与会话同步',
        sha: 'aaaa222bbbbbbb',
        shortSha: 'aaaa222',
        parentRef: 'main',
        mergeBaseSha: '1111111aaaaaaa',
        mergedIntoRef: 'main',
        status: 'merged',
        timestamp: '2026-11-21T14:00:00.000Z',
        requirementOrigin: '解决多分支预览频繁跳转登录页、无法直观校对受保护页面的痛点',
        summary: '新增一键测试登录与本地 Cookie/Storage 同步，大幅降低多分支验收门槛。',
        improvements: ['支持 Mock 免登开关', '自动把测试会话注入到双侧预览 iframe'],
        impactCategory: 'fullstack',
        origin: {
          kind: 'agent-chronicle',
          label: '开发 Agent 历程',
          agentName: 'Claude Code',
          sourceChannel: 'mcp',
          stale: true,
        },
        evidence: {
          reportId: 'rep-auth',
          reportSource: 'mcp',
          reportMarkdown:
            '### 交付详述\n\n已修复受保护页面跳登录问题。\n\n<script>window.__chronicleXss = true;</script>\n\n[恶意链接](javascript:alert(1)) · [安全文档](https://example.com/auth)',
          commitShas: ['aaaa222bbbbbbb', 'aaaa221ccccccc'],
          commitMessages: ['feat(auth): sync session across iframes', 'feat(auth): add mock toggle'],
          changedFilesCount: 4,
          changedFiles: ['server/auth/session.ts', 'web/src/features/compare/LiveDiffPanel.tsx'],
          previewThumbnails: ['/api/assets/cache/aabbccddeeff/0123456789abcdef/target.png'],
          comparePair: { baseRef: '1111111aaaaaaa', targetRef: 'feat/auth' },
          route: '/orders/42',
        },
      },
      {
        id: 'trunk:222',
        phaseId: 'phase-1',
        ref: 'main',
        title: '合入免登与会话同步能力',
        sha: '2222222ddddddd',
        shortSha: '2222222',
        parentRef: 'main',
        mergeBaseSha: '1111111aaaaaaa',
        status: 'trunk',
        timestamp: '2026-11-22T18:00:00.000Z',
        requirementOrigin: '主干集成认证分支并发布可用基线',
        summary: '将 feat/auth 合入主干，形成统一测试基线。',
        improvements: ['合入认证会话能力'],
        impactCategory: 'backend',
        origin: { kind: 'agent-report', label: '开发 Agent 分支说明', agentName: 'Codex' },
        evidence: {
          commitShas: ['2222222ddddddd'],
          commitMessages: ['merge: feat/auth into main'],
          changedFilesCount: 4,
          changedFiles: ['server/auth/session.ts'],
          comparePair: { baseRef: '1111111aaaaaaa', targetRef: '2222222ddddddd' },
        },
      },
      {
        id: 'task:t-arch',
        phaseId: 'phase-2',
        ref: 'bl/task-t-arch-topbar',
        title: '顶栏瘦身与胶囊收敛任务',
        sha: '',
        shortSha: '',
        parentRef: 'main',
        mergeBaseSha: '',
        mergedIntoRef: 'main',
        status: 'accepted',
        timestamp: '2026-11-25T16:30:00.000Z',
        requirementOrigin: '用户反馈顶栏按钮过挤，要求将路由输入下沉并将外观切换收敛为单图标菜单',
        summary: '完成顶栏结构精简并已 squash 采纳，历史临时分支已自动清理。',
        improvements: ['新增 CodexStatusPill 与 AppearanceMenu', '移除顶栏冗余长条按钮'],
        impactCategory: 'frontend',
        origin: { kind: 'branch-lens-task', label: 'BranchLens 任务', sourceChannel: 'task' },
        evidence: {
          taskId: 't-arch',
          taskStatus: 'accepted',
          commitShas: [],
          changedFilesCount: 5,
          changedFiles: ['web/src/features/shell/TopBar.tsx'],
        },
      },
      {
        id: 'working',
        phaseId: 'phase-2',
        ref: '__working__',
        title: '当前工作区',
        sha: 'working-9999999',
        shortSha: '9999999',
        parentRef: 'main',
        mergeBaseSha: '2222222ddddddd',
        status: 'working',
        timestamp: '2026-11-28T01:00:00.000Z',
        requirementOrigin: '原始需求尚未记录',
        summary: '当前工作区存在未提交的改动',
        improvements: ['调整文档说明'],
        impactCategory: 'docs',
        origin: { kind: 'git-static', label: 'Git 记录' },
        evidence: {
          commitShas: [],
          changedFilesCount: 1,
          changedFiles: ['README.md'],
          comparePair: { baseRef: '2222222ddddddd', targetRef: '__working__' },
        },
      },
    ],
    edges: [
      { id: 'trunk:1->2', fromId: 'trunk:111', toId: 'trunk:222', kind: 'trunk' },
      { id: 'fork:1->auth', fromId: 'trunk:111', toId: 'branch:feat/auth', kind: 'fork' },
      { id: 'merge:auth->2', fromId: 'branch:feat/auth', toId: 'trunk:222', kind: 'merge' },
      { id: 'fork:2->working', fromId: 'trunk:222', toId: 'working', kind: 'fork' },
    ],
    fullMarkdown: '# demo-app · 开发历程\n\n## 概述\n\n完整导出文档。',
    ...overrides,
  };
}

async function flushRender(ms = 20): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

describe('REQ-008 ChronicleStage 可视化开发历程、双视图、筛选、SafeMarkdown XSS 拦截与直达跳转', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({
      mode: 'chronicle',
      theme: 'light',
      visualStyle: 'glass',
      taskPanelOpen: false,
    });
    useRepoStore.setState({
      repo: {
        repoPath: '/tmp/demo-app',
        repoHash: 'aabbccddeeff',
        repoName: 'demo-app',
        baseBranch: 'main',
        currentBranch: 'main',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: [],
        instances: {},
      },
    });
    useCompareStore.setState({
      compareBaseRef: null,
      compareTargetRef: null,
      route: '/',
      compareSurface: 'visual',
      codeDiffMode: 'plain',
    });
    useTaskStore.getState().resetTaskState();
    useChronicleStore.getState().resetChronicle();
    useChronicleViewStore.getState().resetAll();
    window.localStorage.clear();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    delete (window as unknown as { __chronicleXss?: boolean }).__chronicleXss;
  });

  it('默认展示 SVG 演进泳道图（含主干/分叉/合入连线、来源与旧提交徽标、降级提示），并支持一键切换纵向编年汇报', async () => {
    const fixture = makeChronicleFixture();
    const getSpy = vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(fixture);

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flushRender();

    expect(getSpy).toHaveBeenCalledWith(false, 'branch');
    expect(container.querySelector('[data-testid="chronicle-swimlane-view"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="chronicle-swimlane-svg"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-edge-kind="trunk"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-edge-kind="fork"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-edge-kind="merge"]')).toHaveLength(1);

    // 降级提示与旧提交提示均清晰展示
    expect(container.querySelector('[data-testid="chronicle-fallback-notice"]')?.textContent).toContain(
      '未配置外部大模型 API 密钥',
    );
    expect(container.querySelector('[data-testid="chronicle-stale-notice"]')?.textContent).toContain(
      '旧提交',
    );
    expect(container.querySelectorAll('[data-stale-badge="true"]').length).toBeGreaterThanOrEqual(1);

    // 切换到纵向编年汇报视图
    const tlTab = container.querySelector('[data-testid="chronicle-tab-timeline"]') as HTMLButtonElement;
    await act(async () => {
      tlTab.click();
    });

    expect(container.querySelector('[data-testid="chronicle-timeline-view"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="chronicle-swimlane-view"]')).toBeNull();
    expect(container.textContent).toContain('基础架构与免登闭环');
    expect(container.textContent).toContain('本地 Mock 免登与会话同步');

    // 重新梳理历程（已收纳入「⋯ 更多」菜单）调用 refresh=1
    const moreBtn = container.querySelector('[data-testid="chronicle-more-menu-btn"]') as HTMLButtonElement;
    await act(async () => {
      moreBtn.click();
    });
    const refreshBtn = container.querySelector('[data-testid="chronicle-refresh-btn"]') as HTMLButtonElement;
    await act(async () => {
      refreshBtn.click();
    });
    expect(getSpy).toHaveBeenCalledWith(true, 'branch');
  });

  it('多维筛选（阶段 / 来源 / 状态 / 前后端类型）准确收敛节点，空结果时可一键重置', async () => {
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(makeChronicleFixture());

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flushRender();

    expect(container.querySelectorAll('[data-chronicle-node-id]')).toHaveLength(5);

    const setSelect = async (ariaLabel: string, value: string) => {
      const trigger = container.querySelector(
        `button[role="combobox"][aria-label="${ariaLabel}"]`,
      ) as HTMLButtonElement;
      expect(trigger).not.toBeNull();
      await act(async () => {
        trigger.click();
      });
      const option = document.body.querySelector(
        `[role="listbox"][aria-label="${ariaLabel}"] [role="option"][data-option-value="${value}"]`,
      ) as HTMLButtonElement;
      expect(option).not.toBeNull();
      await act(async () => {
        option.click();
      });
    };

    // 按来源筛选：开发 Agent -> 2 个（agent-chronicle + agent-report）
    await setSelect('按来源筛选', 'agent');
    expect(container.querySelectorAll('[data-chronicle-node-id]')).toHaveLength(2);

    // 叠加状态筛选：已合入/采纳 -> 仅 feat/auth（trunk:222 为 trunk）
    await setSelect('按状态筛选', 'merged');
    expect(container.querySelectorAll('[data-chronicle-node-id]')).toHaveLength(1);
    expect(container.querySelector('[data-chronicle-node-id="branch:feat/auth"]')).not.toBeNull();

    // 再叠加不匹配的类型筛选（docs）-> 空状态 + 重置
    await setSelect('按前后端类型筛选', 'docs');
    expect(container.textContent).toContain('当前筛选条件下暂无匹配节点');

    const resetBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重置全部筛选'),
    ) as HTMLButtonElement;
    await act(async () => {
      resetBtn.click();
    });
    expect(container.querySelectorAll('[data-chronicle-node-id]')).toHaveLength(5);

    // 按阶段筛选：phase-2 -> 2 个
    await setSelect('按阶段筛选', 'phase-2');
    expect(container.querySelectorAll('[data-chronicle-node-id]')).toHaveLength(2);
  });

  it('点击节点展开溯源详情抽屉：验证 SafeMarkdown 防 XSS、无 SHA 历史任务友好提示、直达对比页与关联任务', async () => {
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(makeChronicleFixture());
    const targetsSpy = vi.spyOn(api, 'getCompareTargets').mockResolvedValue({
      baseRef: '1111111aaaaaaa',
      targetRef: 'feat/auth',
      recommendedRoute: '/orders/42',
      targets: [],
      hasSavedSession: false,
    });
    const getTaskEventsSpy = vi.spyOn(api, 'getTaskEvents').mockResolvedValue([]);

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flushRender();

    // 1. 点击带 reportMarkdown 的 feat/auth 节点
    const authNode = container.querySelector('[data-chronicle-node-id="branch:feat/auth"]') as HTMLButtonElement;
    await act(async () => {
      authNode.click();
    });
    // 等待 SafeMarkdownBody 懒加载渲染
    await flushRender(60);

    const drawer = container.querySelector('[data-testid="chronicle-detail-drawer"]') as HTMLElement;
    expect(drawer).not.toBeNull();
    expect(drawer.textContent).toContain('解决多分支预览频繁跳转登录页');
    expect(drawer.textContent).toContain('1111111');
    expect(drawer.textContent).toContain('aaaa222');

    // 验证 SafeMarkdown 拦截 <script> 与 javascript: 协议
    expect(drawer.querySelector('script')).toBeNull();
    expect((window as unknown as { __chronicleXss?: boolean }).__chronicleXss).toBeUndefined();
    const links = Array.from(drawer.querySelectorAll('a'));
    for (const a of links) {
      expect(a.getAttribute('href') || '').not.toMatch(/^\s*javascript:/i);
    }
    expect(links.some((a) => a.getAttribute('href') === 'https://example.com/auth')).toBe(true);

    // 验证关联拓扑连线高亮
    expect(
      container.querySelector('[data-edge-kind="fork"][data-highlighted="true"]'),
    ).not.toBeNull();

    // 一键直达「查看此次对比（AI 通俗总结）」
    const plainDiffBtn = drawer.querySelector(
      '[data-testid="chronicle-goto-plain-diff"]',
    ) as HTMLButtonElement;
    await act(async () => {
      plainDiffBtn.click();
    });
    expect(useCompareStore.getState().compareBaseRef).toBe('1111111aaaaaaa');
    expect(useCompareStore.getState().compareTargetRef).toBe('feat/auth');
    expect(useCompareStore.getState().route).toBe('/orders/42');
    expect(useCompareStore.getState().compareSurface).toBe('code');
    expect(useCompareStore.getState().codeDiffMode).toBe('plain');
    expect(useUiStore.getState().mode).toBe('compare');
    expect(targetsSpy).toHaveBeenCalledWith('1111111aaaaaaa', 'feat/auth');

    // 再点「查看代码差异」切换为 code 模式
    const codeDiffBtn = drawer.querySelector(
      '[data-testid="chronicle-goto-code-diff"]',
    ) as HTMLButtonElement;
    await act(async () => {
      codeDiffBtn.click();
    });
    expect(useCompareStore.getState().codeDiffMode).toBe('code');

    // 2. 点击无 SHA 历史任务节点 task:t-arch
    const taskNode = container.querySelector('[data-chronicle-node-id="task:t-arch"]') as HTMLButtonElement;
    await act(async () => {
      taskNode.click();
    });
    const taskDrawer = container.querySelector('[data-testid="chronicle-detail-drawer"]') as HTMLElement;
    expect(taskDrawer.textContent).toContain('历史分支与提交已不可用');

    const gotoTaskBtn = taskDrawer.querySelector(
      '[data-testid="chronicle-goto-task"]',
    ) as HTMLButtonElement;
    await act(async () => {
      gotoTaskBtn.click();
    });
    expect(useTaskStore.getState().selectedTaskId).toBe('t-arch');
    expect(useUiStore.getState().taskPanelOpen).toBe(true);
    expect(getTaskEventsSpy).toHaveBeenCalledWith('t-arch');
  });

  it('支持手动录入与清除私有 Agent 历程档案，以及复制导出 Markdown（复用剪贴板工具）', async () => {
    const initial = makeChronicleFixture({
      primaryOrigin: 'git-static',
      agentChronicleSource: undefined,
      sourceMode: 'agent-only',
      aiFallbackReason: undefined,
    });
    const afterSubmit = makeChronicleFixture({
      primaryOrigin: 'agent-chronicle',
      agentChronicleSource: 'http',
    });

    const getSpy = vi
      .spyOn(api, 'getProjectChronicle')
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(afterSubmit)
      .mockResolvedValueOnce(initial);
    const submitSpy = vi.spyOn(api, 'submitProjectChronicle').mockResolvedValue({
      ok: true,
      chronicle: {
        id: 'chr-1',
        repoHash: 'aabbccddeeff',
        headSha: '2222222ddddddd',
        agentName: 'Claude Code',
        overview: '人工补充总览',
        markdown: '## 阶段一\n内容',
        source: 'http',
        createdAt: '2026-11-28T01:05:00Z',
      },
    });
    const deleteSpy = vi.spyOn(api, 'deleteProjectChronicle').mockResolvedValue({
      ok: true,
      deleted: true,
    });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flushRender();

    // 验证 agent-only 无 API 提示
    expect(container.querySelector('[data-testid="chronicle-engine-status"]')?.textContent).toContain(
      '仅外部 Agent / 本地静态',
    );

    // 复制 Markdown（在「⋯ 更多」菜单内）
    const openMoreMenu = async () => {
      const menu = container.querySelector('[data-testid="chronicle-more-menu"]');
      if (menu) return;
      const btn = container.querySelector('[data-testid="chronicle-more-menu-btn"]') as HTMLButtonElement;
      await act(async () => {
        btn.click();
      });
    };

    await openMoreMenu();
    const copyBtn = container.querySelector('[data-testid="chronicle-copy-md-btn"]') as HTMLButtonElement;
    await act(async () => {
      copyBtn.click();
    });
    expect(writeText).toHaveBeenCalledWith(initial.fullMarkdown);
    expect(copyBtn.textContent).toContain('已复制');

    // 打开录入表单并提交
    await openMoreMenu();
    const toggleBtn = container.querySelector(
      '[data-testid="chronicle-toggle-submit-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      toggleBtn.click();
    });
    const form = container.querySelector('[data-testid="chronicle-submit-form"]') as HTMLFormElement;
    expect(form).not.toBeNull();

    const overviewInput = form.querySelector('input[placeholder*="一句话概括"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(overviewInput, '人工补充总览');
      overviewInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushRender();

    expect(submitSpy).toHaveBeenCalledWith(
      expect.objectContaining({ overview: '人工补充总览' }),
    );
    expect(getSpy).toHaveBeenCalledTimes(2);

    // 清除私有提交（在「⋯ 更多」菜单内）
    await openMoreMenu();
    const clearBtn = container.querySelector(
      '[data-testid="chronicle-toolbar-clear-btn"]',
    ) as HTMLButtonElement;
    expect(clearBtn).not.toBeNull();
    await act(async () => {
      clearBtn.click();
    });
    await flushRender();

    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledTimes(3);
  });

  it('REQ-010: ?host=harness-panel 默认采用纵向编年汇报（timeline）视图，browser 保持泳道图（swimlane）', async () => {
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(makeChronicleFixture());

    try {
      window.history.replaceState({}, '', '/?host=harness-panel');
      await act(async () => {
        root.render(<ChronicleStage />);
      });
      await flushRender();

      expect(container.querySelector('[data-testid="chronicle-timeline-view"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="chronicle-swimlane-view"]')).toBeNull();

      // 用户仍可手动切回演进泳道图
      const swimlaneTab = container.querySelector(
        '[data-testid="chronicle-tab-swimlane"]',
      ) as HTMLButtonElement;
      await act(async () => {
        swimlaneTab.click();
      });
      expect(container.querySelector('[data-testid="chronicle-swimlane-view"]')).not.toBeNull();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('Phase 2: 瘦身历程 fullMarkdown 为空时按需请求 getProjectChronicleMarkdown，复用缓存并支持旧后端 404 回退', async () => {
    const slimFixture = makeChronicleFixture({ fullMarkdown: '' });
    const getSpy = vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(slimFixture);
    const mdSpy = vi
      .spyOn(api, 'getProjectChronicleMarkdown')
      .mockResolvedValueOnce({ markdown: '# 按需拉取的完整开发历程' });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;
    const createObjectUrlSpy = vi.fn().mockReturnValue('blob:mock-md');
    const revokeObjectUrlSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectUrlSpy,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectUrlSpy,
      configurable: true,
      writable: true,
    });

    try {
      await act(async () => {
        root.render(<ChronicleStage />);
      });
      await flushRender();

      // 1. 打开更多菜单点击「复制 .md」-> 按需请求 getProjectChronicleMarkdown
      const openMoreMenu = async () => {
        if (container.querySelector('[data-testid="chronicle-more-menu"]')) return;
        const btn = container.querySelector('[data-testid="chronicle-more-menu-btn"]') as HTMLButtonElement;
        await act(async () => {
          btn.click();
        });
      };

      await openMoreMenu();
      const copyBtn = container.querySelector('[data-testid="chronicle-copy-md-btn"]') as HTMLButtonElement;
      await act(async () => {
        copyBtn.click();
      });
      await flushRender();

      expect(mdSpy).toHaveBeenCalledTimes(1);
      expect(mdSpy).toHaveBeenCalledWith('branch', expect.any(AbortSignal));
      expect(writeText).toHaveBeenCalledWith('# 按需拉取的完整开发历程');
      expect(container.querySelector('[data-testid="chronicle-copy-toast"]')?.textContent).toContain(
        '已复制',
      );

      // 2. 再点击「导出开发历程 (.md)」复用已拉取的 Markdown，不重复请求后端
      await openMoreMenu();
      const downloadBtn = container.querySelector(
        '[data-testid="chronicle-download-md-btn"]',
      ) as HTMLButtonElement;
      await act(async () => {
        downloadBtn.click();
      });
      await flushRender();
      expect(mdSpy).toHaveBeenCalledTimes(1);
      expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-md');

      // 3. 模拟新指纹数据下旧后端 /markdown 返回 404 -> 自动回退到 getProjectChronicle(..., { includeMarkdown: true })
      mdSpy.mockRejectedValueOnce(new ApiError('Not Found', 404));
      getSpy.mockResolvedValueOnce(
        makeChronicleFixture({
          fingerprint: 'fp-fallback',
          fullMarkdown: '# 404 优雅降级拉回的历程',
        }),
      );
      await act(async () => {
        useChronicleStore.setState({
          chronicle: makeChronicleFixture({ fingerprint: 'fp-fallback', fullMarkdown: '' }),
        });
      });
      await flushRender();

      await openMoreMenu();
      const copyBtn2 = container.querySelector('[data-testid="chronicle-copy-md-btn"]') as HTMLButtonElement;
      await act(async () => {
        copyBtn2.click();
      });
      await flushRender();

      expect(mdSpy).toHaveBeenCalledTimes(2);
      expect(getSpy).toHaveBeenCalledWith(
        false,
        'branch',
        expect.objectContaining({ includeMarkdown: true, signal: expect.any(AbortSignal) }),
      );
      expect(writeText).toHaveBeenLastCalledWith('# 404 优雅降级拉回的历程');
    } finally {
      Object.defineProperty(URL, 'createObjectURL', {
        value: origCreateObjectUrl,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        value: origRevokeObjectUrl,
        configurable: true,
        writable: true,
      });
    }
  });

  it('Phase 2: 保活「执行轨迹」子 Tab，在泳道与轨迹之间来回切换时不销毁重拉轨迹接口', async () => {
    vi.spyOn(api, 'getProjectChronicle').mockResolvedValue(makeChronicleFixture());
    const traceSpy = vi.spyOn(api, 'getChronicleTrace').mockResolvedValue({
      repoPath: '/tmp/demo-app',
      trace: {
        id: 'tr-keepalive',
        source: 'git',
        title: '主干提交轨迹',
        summary: {
          turnCount: 1,
          stepCount: 1,
          callCount: 0,
          toolCallCount: 0,
          errorCount: 0,
          totalDurationMs: 120,
        },
        steps: [
          {
            id: 'step-1',
            turnIndex: 1,
            stepIndex: 0,
            lane: 'tool',
            kind: 'commit',
            title: 'chore: init',
            summary: '初始化仓库',
            startedAt: '2026-11-20T09:00:00.000Z',
            offsetMs: 0,
            durationMs: 120,
            status: 'ok',
          },
        ],
      },
      sessions: [
        {
          id: 'tr-keepalive',
          source: 'git',
          title: '主干提交轨迹',
          turnCount: 1,
          updatedAt: '2026-11-20T09:00:00.000Z',
        },
      ],
    });

    await act(async () => {
      root.render(<ChronicleStage />);
    });
    await flushRender();

    // 首次未点击轨迹前绝不提前挂载或请求
    expect(traceSpy).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="chronicle-trace-keepalive-pane"]')).toBeNull();

    // 第一次切到「轨迹」-> 等待懒加载挂载并拉取一次
    const traceTab = container.querySelector('[data-testid="chronicle-view-trace"]') as HTMLButtonElement;
    await act(async () => {
      traceTab.click();
    });
    await vi.waitFor(
      () => {
        expect(traceSpy).toHaveBeenCalledTimes(1);
        expect(container.querySelector('[data-testid="execution-trace-view"]')).not.toBeNull();
      },
      { timeout: 3000 },
    );
    const keepAlivePane = container.querySelector(
      '[data-testid="chronicle-trace-keepalive-pane"]',
    ) as HTMLDivElement;
    expect(keepAlivePane).not.toBeNull();
    expect(keepAlivePane.getAttribute('data-active')).toBe('true');

    // 切回「泳道」-> 保活容器仍在 DOM 但隐藏，泳道正常显示
    const swimlaneTab = container.querySelector(
      '[data-testid="chronicle-tab-swimlane"]',
    ) as HTMLButtonElement;
    await act(async () => {
      swimlaneTab.click();
    });
    await flushRender();
    expect(container.querySelector('[data-testid="chronicle-swimlane-view"]')).not.toBeNull();
    expect(
      container
        .querySelector('[data-testid="chronicle-trace-keepalive-pane"]')
        ?.getAttribute('data-active'),
    ).toBe('false');

    // 再次切回「轨迹」-> 瞬时复用已挂载实例，不重复触发 getChronicleTrace
    await act(async () => {
      traceTab.click();
    });
    await flushRender(40);
    expect(traceSpy).toHaveBeenCalledTimes(1);
    expect(
      container
        .querySelector('[data-testid="chronicle-trace-keepalive-pane"]')
        ?.getAttribute('data-active'),
    ).toBe('true');
  });
});
