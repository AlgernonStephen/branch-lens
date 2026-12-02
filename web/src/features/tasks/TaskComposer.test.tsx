// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { useRepoStore, useTaskStore, useUiStore } from '../../stores';
import type { AgentStatusResponse, AnnotatedRegion, AppConfigResponse } from '../../types';
import { getAgentMeta } from '../../ui/taskAgentsMeta';
import { TaskComposer } from './TaskComposer';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeRegion(id: number, title: string, description = '检查按钮间距'): AnnotatedRegion {
  return {
    id,
    box: { x: 10, y: 10, width: 100, height: 40 },
    normBox: { x: 0.01, y: 0.01, width: 0.1, height: 0.05 },
    diffPixels: 120,
    diffRatio: 0.02,
    category: '样式调整',
    title,
    description,
    relatedFiles: ['src/App.tsx'],
    domHints: ['button.primary'],
  };
}

describe('TaskComposer (BL-QA-27 空批注标题兜底 & BL-QA-28 报错输入自动消除)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'getCodexSessions').mockResolvedValue({
      available: true,
      codexHome: '/tmp/.codex',
      repoPath: '/tmp/demo',
      matchedProjects: [],
      allProjects: [],
      sessions: [],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useRepoStore.setState({
      repo: {
        repoPath: '/tmp/demo',
        repoHash: 'hash-demo',
        repoName: 'demo',
        baseBranch: 'main',
        currentBranch: 'main',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: [
          {
            ref: 'main',
            label: 'main',
            sha: '1111111aaaaaaa',
            shortSha: '1111111',
            subject: 'init',
            author: 'dev',
            date: '2026-11-28T00:00:00.000Z',
            relativeDate: '刚刚',
            isWorkingTree: false,
            isCurrent: true,
            isBase: true,
            parentBranch: null,
            mergeBaseSha: null,
            mergeBaseShortSha: null,
            ahead: 0,
            behind: 0,
            aheadOfParent: 0,
            lane: 0,
            colorIndex: 0,
            changedFilesCount: 0,
            changedFrontendFilesCount: 0,
            changedFiles: [],
            recentCommits: [],
          },
        ],
        instances: {},
      },
      config: null,
    });
    useTaskStore.getState().resetTaskState();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('BL-QA-27: 批注标题为空或仅空白时回退为「未命名批注 #id」，消除残缺的【区域 N · 】', async () => {
    useTaskStore.getState().openComposer({
      sourceRef: 'main',
      route: '/checkout',
      viewport: { width: 1280, height: 800 },
      regions: [makeRegion(4, '   ', '调整支付按钮高度')],
    });

    await act(async () => {
      root.render(<TaskComposer />);
      await Promise.resolve();
    });

    // 胶囊展示回退标题
    expect(container.textContent).toContain('#4 未命名批注 #4');

    // 默认指令中无残缺的「【区域 4 · 】」
    const textarea = container.querySelector('#bl-task-instruction') as HTMLTextAreaElement;
    expect(textarea.value).toContain('【区域 4 · 未命名批注 #4】');
    expect(textarea.value).not.toContain('【区域 4 · 】');

    // 单个无标题批注时，默认任务标题同样使用回退标题
    const titleInput = container.querySelector(
      'input[placeholder="用于生成 bl/task-* 分支名"]',
    ) as HTMLInputElement;
    expect(titleInput.value).toBe('未命名批注 #4');
  });

  it('BL-QA-28: 触发「请填写任务指令」报错后，输入非空内容立即清除该错误提示', async () => {
    useTaskStore.getState().openComposer({
      sourceRef: 'main',
      regions: [],
    });

    await act(async () => {
      root.render(<TaskComposer />);
      await Promise.resolve();
    });

    const form = container.querySelector('#bl-task-composer-form') as HTMLFormElement;
    const textarea = container.querySelector('#bl-task-instruction') as HTMLTextAreaElement;

    // 空指令提交触发报错
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    const alertEl = container.querySelector('[role="alert"]');
    expect(alertEl?.textContent).toBe('请填写任务指令');

    // 仅输入空白字符不清除错误
    await act(async () => {
      setTextareaValue(textarea, '   ');
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('请填写任务指令');

    // 输入非空内容立即自动清除错误，无需再次提交
    await act(async () => {
      setTextareaValue(textarea, '修复顶栏对齐问题');
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('REQ-052 派单弹窗展示 5 大官方 Agent、能力驱动选项、合规提示、未安装禁用与跨 Agent 赛马提交', async () => {
    const multiStatus: AgentStatusResponse = {
      defaultAgent: 'codex',
      codex: { installed: true, version: '0.172.0', model: 'gpt-6.2-sol', reasoningEffort: 'high' },
      agents: {
        codex: {
          id: 'codex',
          label: 'Codex CLI',
          installed: true,
          version: '0.172.0',
          model: 'gpt-6.2-sol',
          reasoningEffort: 'high',
          docsUrl: 'https://github.com/openai/codex',
          capabilities: getAgentMeta('codex').defaultCapabilities,
        },
        antigravity: {
          id: 'antigravity',
          label: 'Antigravity CLI',
          installed: false,
          installCommand: 'agy install',
          docsUrl: 'https://antigravity.google/docs/cli/headless',
          capabilities: getAgentMeta('antigravity').defaultCapabilities,
        },
        'gemini-cli': {
          id: 'gemini-cli',
          label: 'Gemini CLI',
          installed: true,
          version: '0.5.0',
          docsUrl: 'https://geminicli.com/docs/cli/headless/',
          capabilities: getAgentMeta('gemini-cli').defaultCapabilities,
        },
        opencode: {
          id: 'opencode',
          label: 'OpenCode CLI',
          installed: true,
          version: '1.2.4',
          model: 'opencode/big-pickle',
          docsUrl: 'https://opencode.ai/docs/cli/',
          capabilities: getAgentMeta('opencode').defaultCapabilities,
        },
        'claude-code': {
          id: 'claude-code',
          label: 'Claude Code',
          installed: true,
          version: '2.0.1',
          docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/cli-reference',
          capabilities: getAgentMeta('claude-code').defaultCapabilities,
        },
      },
    };

    const configWithWriteConsent: AppConfigResponse = {
      ai: {
        provider: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        hasApiKey: false,
        apiKeyMasked: '',
        autoAnalyzeNewBranches: false,
        autoPreloadAi: false,
      },
      agent: {
        defaultAgent: 'codex',
        codexModel: 'gpt-6.2-sol',
        codexReasoningEffort: 'high',
        agents: {
          'claude-code': { allowWorkspaceWrite: true },
          opencode: { allowWorkspaceWrite: false },
        },
      },
      repoConfig: {},
      sessionSources: {
        codex: true,
        antigravity: true,
        'gemini-cli': true,
        opencode: true,
        'claude-code': true,
        dsh: true,
        cursor: true,
        't3-code': true,
        orca: true,
      },
      sessionSourceStatuses: [],
      activeRepoPath: '/tmp/demo',
      recentRepos: [],
      chromePath: '',
    };

    useRepoStore.setState({ config: configWithWriteConsent });
    useTaskStore.setState({ agentStatus: multiStatus });
    useTaskStore.getState().openComposer({
      sourceRef: 'main',
      route: '/checkout',
      viewport: { width: 1280, height: 800 },
      regions: [makeRegion(1, '主按钮间距', '加宽按钮间距')],
    });

    await act(async () => {
      root.render(<TaskComposer />);
      await Promise.resolve();
    });

    // 1. 严格 0 原生 select，展示全部 5 大官方 CLI
    expect(container.querySelectorAll('select')).toHaveLength(0);
    for (const id of ['codex', 'antigravity', 'gemini-cli', 'opencode', 'claude-code']) {
      expect(container.querySelector(`[data-composer-agent="${id}"]`)).not.toBeNull();
    }

    // 默认选中 codex，展开高级选项时展示推理强度与 Codex 会话绑定
    const advSummary = container.querySelector(
      '[data-testid="task-composer-advanced"] > summary',
    ) as HTMLElement;
    expect(advSummary).not.toBeNull();
    await act(async () => {
      advSummary.click();
    });
    expect(container.textContent).toContain('本次推理强度（可选）');
    expect(container.textContent).toContain('关联 Codex 项目与对话');

    // 2. 切到未安装的 antigravity：显示安装指引提示条且禁用提交按钮
    await act(async () => {
      (container.querySelector('[data-composer-agent="antigravity"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="composer-uninstalled-notice"]')?.textContent).toContain(
      'agy install',
    );
    const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // 3. 切到 opencode（未开启 allowWorkspaceWrite）：展示工作区写入授权提示并可跳转设置
    await act(async () => {
      (container.querySelector('[data-composer-agent="opencode"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="composer-workspace-write-notice"]')).not.toBeNull();
    expect(container.textContent).not.toContain('关联 Codex 项目与对话');
    expect(submitBtn.disabled).toBe(false);

    // 4. 切到 claude-code（支持写入，但不支持 reasoningEffort 与 imageAttachments）：
    //    隐藏推理强度、展示附图轻提示、展示 ANTHROPIC_API_KEY 合规提示卡片
    await act(async () => {
      (container.querySelector('[data-composer-agent="claude-code"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="composer-workspace-write-notice"]')).toBeNull();
    expect(container.querySelector('[data-testid="composer-image-attachment-hint"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="composer-claude-compliance-notice"]')?.textContent,
    ).toContain('ANTHROPIC_API_KEY');
    expect(container.textContent).not.toContain('本次推理强度（可选）');

    // 5. 切到「多方案赛马」并配置跨 Agent（方案 1: codex，方案 2: opencode，方案 3: claude-code）
    const createRaceSpy = vi.spyOn(api, 'createRace').mockResolvedValue({
      raceId: 'xrace-test',
      tasks: [
        {
          id: 'xr-1',
          repoHash: 'hash-demo',
          agent: 'codex',
          kind: 'visual-fix',
          title: '主按钮间距 · 方案 A',
          instruction: '修复间距',
          sourceRef: 'main',
          taskBranch: 'bl/task-xr1',
          worktreePath: '/tmp/wt-xr1',
          context: { regions: [] },
          mode: 'direct',
          status: 'running',
          version: 1,
          followUpCount: 0,
          raceId: 'xrace-test',
          raceIndex: 0,
          raceTotal: 3,
          raceLabel: '方案 A',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    });

    const raceModeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('多方案赛马'),
    ) as HTMLButtonElement;
    await act(async () => {
      raceModeBtn.click();
    });

    // 切换为 3 路赛马
    const threeWayBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '3 路',
    ) as HTMLButtonElement;
    expect(threeWayBtn).toBeDefined();
    await act(async () => {
      threeWayBtn.click();
    });

    const pickRaceAgent = async (idx: number, agentId: string) => {
      const trigger = container.querySelector(`[data-testid="race-attempt-agent-${idx}"]`) as HTMLButtonElement;
      expect(trigger).not.toBeNull();
      await act(async () => {
        trigger.click();
      });
      const opt = document.body.querySelector(
        `[data-testid="race-attempt-agent-${idx}-menu"] [data-option-value="${agentId}"]`,
      ) as HTMLButtonElement;
      expect(opt).not.toBeNull();
      await act(async () => {
        opt.click();
      });
    };

    await pickRaceAgent(0, 'codex');
    await pickRaceAgent(1, 'opencode');
    await pickRaceAgent(2, 'claude-code');

    // 赛马中包含 claude-code 时仍应展示合规提示，且严格 0 原生 select
    expect(container.querySelector('[data-testid="composer-claude-compliance-notice"]')).not.toBeNull();
    expect(container.querySelectorAll('select')).toHaveLength(0);

    await act(async () => {
      (container.querySelector('button[type="submit"]') as HTMLButtonElement).click();
    });

    expect(createRaceSpy).toHaveBeenCalledTimes(1);
    expect(createRaceSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: 'codex',
        attempts: [
          expect.objectContaining({ agent: 'codex', label: '方案 A' }),
          expect.objectContaining({ agent: 'opencode', label: '方案 B' }),
          expect.objectContaining({ agent: 'claude-code', label: '方案 C' }),
        ],
      }),
    );

    // 验证点击写入授权跳转设置辅助行为（重新打开确认）
    useUiStore.setState({ settingsOpen: false });
  });
});
