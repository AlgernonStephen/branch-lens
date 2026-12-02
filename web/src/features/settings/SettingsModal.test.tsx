// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { useRepoStore, useTaskStore, useUiStore } from '../../stores';
import type { AppConfigResponse } from '../../types';
import { BRAND_LOGO_BRANCH_PATH, BRAND_LOGO_TRUNK_PATH } from '../../ui/BrandMark';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import { SettingsModal } from './SettingsModal';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeConfig(overrides: Partial<AppConfigResponse> = {}): AppConfigResponse {
  return {
    sessionSources: createDefaultSessionSources(),
    sessionSourceStatuses: createDefaultSessionSourceStatuses(),
    activeRepoPath: '/tmp/demo',
    recentRepos: [],
    repoConfig: {
      devCommand: 'npm run dev -- --port {port}',
      baseBranch: 'main',
      maxConcurrentInstances: 4,
    },
    ai: {
      provider: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: 'gemini-2.5-flash',
      hasApiKey: true,
      apiKeyMasked: 'AIza****7890',
      autoAnalyzeNewBranches: true,
      autoPreloadAi: true,
    },
    chromePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ...overrides,
  };
}

describe('SettingsModal 跨 Tab 状态保持与 API Key 脱敏/清空逻辑', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'getDoctor').mockResolvedValue({
      platform: 'darwin',
      version: '0.2.0',
      cwd: '/tmp/demo',
      cwdIsGitRepo: true,
      cwdRepoPath: '/tmp/demo',
      activeRepoPath: '/tmp/demo',
      checks: [
        { id: 'node', status: 'ok', detail: 'Node.js 22.14.0' },
        { id: 'git', status: 'ok', detail: 'git version 2.47.0' },
        { id: 'packageManager', status: 'ok', detail: 'npm 10.9.0' },
        { id: 'chrome', status: 'ok', detail: '已找到浏览器' },
        { id: 'codex', status: 'warn', detail: '未找到 Codex CLI', fixCommand: 'npm i -g @openai/codex' },
        { id: 'ai', status: 'ok', detail: 'AI 已配置，当前服务为 gemini。' },
        { id: 'repo', status: 'ok', detail: '当前仓库为 /tmp/demo' },
      ],
    });
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ok: true,
      name: 'branch-lens',
      version: '0.2.0',
      pid: 24680,
      port: 4950,
      startedAt: '2026-11-28T00:00:00.000Z',
      dataHome: '/Users/dev/.branch-lens',
      activeRepoPath: '/tmp/demo',
      apiLevel: 1,
      host: 'browser',
    });
    vi.spyOn(api, 'getCodexSessions').mockResolvedValue({
      available: true,
      codexHome: '/tmp/.codex',
      repoPath: '/tmp/demo',
      matchedProjects: [{ id: 'proj-1', name: 'branch-lens', roots: ['/tmp/demo'], matchedCurrentRepo: true }],
      allProjects: [{ id: 'proj-1', name: 'branch-lens', roots: ['/tmp/demo'], matchedCurrentRepo: true }],
      sessions: [
        {
          id: 'sess-history-1',
          title: '修好顶栏布局与分支树性能',
          cwd: '/tmp/demo',
          projectId: 'proj-1',
          projectName: 'branch-lens',
          gitBranch: 'dev/agent-integration',
          updatedAt: '2026-11-27T06:00:00.000Z',
          matchedCurrentRepo: true,
        },
      ],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useRepoStore.setState({
      config: makeConfig(),
      repo: null,
      booting: false,
      instances: {},
      refreshing: false,
      cleaning: false,
    });
    useUiStore.setState({
      settingsOpen: true,
      settingsTab: 'ai',
      desktopUpdateCheckSeq: 0,
      desktopUpdateAvailable: false,
      latestDesktopUpdate: null,
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('切换 Tab 不会丢失其他 Tab 中未保存的输入，保存时统一收集 AI 与 Repo 全部字段', async () => {
    const updateSpy = vi.spyOn(api, 'updateConfig').mockImplementation(async (body) => ({
      ...makeConfig(),
      ai: {
        ...makeConfig().ai,
        model: body.ai?.model || 'gemini-2.5-flash',
      },
      repoConfig: body.repoConfig || {},
    }));

    await act(async () => {
      root.render(<SettingsModal />);
    });

    // 1. 在 AI Tab 修改模型名，不填新 apiKey（保持 undefined）
    const modelInput = container.querySelector('input[placeholder="gemini-2.5-flash"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(modelInput, 'gemini-2.5-pro');
    });

    // 2. 切到 Repo Tab 修改启动命令和最大实例数
    const repoTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '项目启动参数',
    )!;
    await act(async () => {
      repoTabBtn.click();
    });

    const devCmdInput = container.querySelector(
      'input[placeholder="npx vite --port {port} --host 127.0.0.1 --strictPort"]',
    ) as HTMLInputElement;
    const maxInput = container.querySelector('input[type="number"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(devCmdInput, 'pnpm dev --port {port}');
      setInputValue(maxInput, '6');
    });

    // 3. 切到本机环境 Tab，再切回 AI Tab，确认之前在 AI Tab 和 Repo Tab 的输入都未丢失
    const envTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '本机环境',
    )!;
    const aiTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'AI 模型与解读',
    )!;
    await act(async () => {
      envTabBtn.click();
    });
    await act(async () => {
      aiTabBtn.click();
    });
    expect(modelInput.value).toBe('gemini-2.5-pro');

    // 4. 提交保存，断言同时携带 AI 与 Repo 修改，且未改 Key 时不包含 apiKey 字段
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(updateSpy).toHaveBeenCalledTimes(1);
    const payload = updateSpy.mock.calls[0][0];
    expect(payload.ai?.model).toBe('gemini-2.5-pro');
    expect('apiKey' in (payload.ai ?? {})).toBe(false);
    expect(payload.repoConfig?.devCommand).toBe('pnpm dev --port {port}');
    expect(payload.repoConfig?.maxConcurrentInstances).toBe(6);
  });

  it('API Key 清空提交空字符串、输入新 Key 提交新值并在保存后清空输入框，支持连通测试', async () => {
    const updateSpy = vi.spyOn(api, 'updateConfig').mockResolvedValue(makeConfig());
    const testAiSpy = vi
      .spyOn(api, 'testAi')
      .mockResolvedValue({ ok: true, provider: 'gemini', model: 'gemini-2.5-flash', latencyMs: 120 });

    await act(async () => {
      root.render(<SettingsModal />);
    });

    // 显示脱敏 Key
    expect(container.textContent).toContain('已存 AIza****7890');

    // 场景 A：点击“清除”后提交 → apiKey: ''
    const clearBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '清除',
    )!;
    await act(async () => {
      clearBtn.click();
    });
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(updateSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        ai: expect.objectContaining({ apiKey: '' }),
      }),
    );

    // 场景 B：输入新 Key → 测试连通 → 保存提交新 Key 且保存后清空输入框
    const keyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(keyInput, 'AIza-fresh-key-999');
    });

    const testBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '测试连通',
    )!;
    await act(async () => {
      testBtn.click();
    });
    expect(testAiSpy).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'gemini', apiKey: 'AIza-fresh-key-999' }),
    );
    expect(container.textContent).toContain('✓ 连通成功 · gemini-2.5-flash (120ms)');

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(updateSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        ai: expect.objectContaining({ apiKey: 'AIza-fresh-key-999' }),
      }),
    );
    expect(keyInput.value).toBe('');
  });

  it('隐藏 Tab 中存在无效输入时，点击保存按钮自动切回对应 Tab 并聚焦该字段且不调用保存接口', async () => {
    const updateSpy = vi.spyOn(api, 'updateConfig').mockResolvedValue(makeConfig());

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const repoTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '项目启动参数',
    )!;
    const aiTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'AI 模型与解读',
    )!;

    // 切到项目启动参数 Tab 填入超出 max=8 的值 9
    await act(async () => {
      repoTabBtn.click();
    });
    const maxInput = container.querySelector('input[type="number"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(maxInput, '9');
    });

    // 切回 AI Tab 并真实点击“保存配置”提交按钮
    await act(async () => {
      aiTabBtn.click();
    });
    expect(aiTabBtn.getAttribute('aria-selected')).toBe('true');

    const saveBtn = Array.from(container.querySelectorAll('button[type="submit"]'))[0] as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(updateSpy).not.toHaveBeenCalled();
    expect(repoTabBtn.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(maxInput);
  });

  it('Agent（Codex）区块默认 gpt-6.2-astra 与 high 推理强度，支持配置 codexModel、codexReasoningEffort、并发与超时并提交', async () => {
    const updateSpy = vi.spyOn(api, 'updateConfig').mockResolvedValue(makeConfig());
    // 默认不传 agent 字段，验证默认值升级为 gpt-6.2-astra + high
    useRepoStore.setState({
      config: makeConfig({ agent: undefined }),
    });

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const agentTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '编程助手（Agent）',
    )!;
    await act(async () => {
      agentTabBtn.click();
    });

    const modelInput = container.querySelector('#bl-agent-codex-model') as HTMLInputElement;
    const concInput = container.querySelector('#bl-agent-max-concurrent') as HTMLInputElement;
    const timeoutInput = container.querySelector('#bl-agent-timeout-min') as HTMLInputElement;
    const highEffortBtn = container.querySelector(
      '[data-reasoning-effort="high"]',
    ) as HTMLButtonElement;
    const xhighEffortBtn = container.querySelector(
      '[data-reasoning-effort="xhigh"]',
    ) as HTMLButtonElement;

    const agentSection = container.querySelector('[data-settings-tab="agent"]')!;
    const expectedPresets = [
      'gpt-6.2-astra',
      'gpt-6.2-sol',
      'gpt-6.1-terra',
      'gpt-6.1-sol',
      'gpt-6-astra',
      'gpt-6-sol',
      'gpt-6-luna',
    ];
    for (const preset of expectedPresets) {
      const btn = Array.from(agentSection.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === preset,
      );
      expect(btn, `预设模型按钮 ${preset} 应存在`).toBeDefined();
    }
    expect(agentSection.textContent).not.toContain('gpt-5-codex');
    expect(
      Array.from(agentSection.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'o3'),
    ).toBeUndefined();

    expect(modelInput.value).toBe('gpt-6.2-astra');
    expect(highEffortBtn.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      setInputValue(modelInput, 'gpt-6.2-custom');
      xhighEffortBtn.click();
      setInputValue(concInput, '4');
      setInputValue(timeoutInput, '30');
    });

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: expect.objectContaining({
          defaultAgent: 'codex',
          codexModel: 'gpt-6.2-custom',
          codexReasoningEffort: 'xhigh',
          maxConcurrentTasks: 4,
          timeoutMinutes: 30,
          agents: expect.objectContaining({
            codex: expect.objectContaining({
              model: 'gpt-6.2-custom',
              reasoningEffort: 'xhigh',
            }),
          }),
        }),
      }),
    );
  });

  it('项目启动参数页支持配置双保险免登录与 routeParams，且 autoLogin.url 留空时不发送 autoLogin', async () => {
    const updateSpy = vi.spyOn(api, 'updateConfig').mockResolvedValue(makeConfig());

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const repoTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '项目启动参数',
    )!;
    await act(async () => {
      repoTabBtn.click();
    });

    const presetStorage = container.querySelector(
      'textarea[aria-label="预置 localStorage"]',
    ) as HTMLTextAreaElement;
    const autoUrl = container.querySelector(
      'input[aria-label="自动登录接口路径"]',
    ) as HTMLInputElement;
    const autoBody = container.querySelector(
      'input[aria-label="自动登录请求体 JSON"]',
    ) as HTMLInputElement;
    const autoTokenPath = container.querySelector(
      'input[aria-label="Token JSON 路径"]',
    ) as HTMLInputElement;
    const autoStorageKey = container.querySelector(
      'input[aria-label="写入 localStorage 键名"]',
    ) as HTMLInputElement;
    const mockToggle = container.querySelector(
      'input[aria-label="启用 Mock 免登模式"]',
    ) as HTMLInputElement;
    const mockPaths = container.querySelector(
      'input[aria-label="自定义鉴权探针路径"]',
    ) as HTMLInputElement;
    const mockUser = container.querySelector(
      'textarea[aria-label="Mock 用户信息 JSON"]',
    ) as HTMLTextAreaElement;
    const routeParams = container.querySelector(
      'textarea[aria-label="参数化路由默认参数"]',
    ) as HTMLTextAreaElement;

    // 场景 1：autoLogin.url 为空但填了其他免登与 routeParams 字段 → 不发送 autoLogin
    await act(async () => {
      setInputValue(presetStorage, 'token=demo-tok\nrole=admin');
      mockToggle.click();
      setInputValue(mockPaths, '/api/auth/me, /api/user/profile');
      setInputValue(mockUser, '{"id":1,"name":"Demo"}');
      setInputValue(routeParams, 'id=42\n/orders/:id=/orders/42');
    });

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    const firstPayload = updateSpy.mock.calls[0][0];
    expect(firstPayload.repoConfig?.routeParams).toEqual({
      id: '42',
      '/orders/:id': '/orders/42',
    });
    expect(firstPayload.repoConfig?.auth).toEqual({
      mockAuthEnabled: true,
      mockAuthPaths: ['/api/auth/me', '/api/user/profile'],
      mockUserJson: '{"id":1,"name":"Demo"}',
      presetLocalStorage: { token: 'demo-tok', role: 'admin' },
    });
    expect(firstPayload.repoConfig?.auth?.autoLogin).toBeUndefined();

    // 场景 2：填写 autoLogin.url 后提交 → 完整组装 auth.autoLogin
    await act(async () => {
      setInputValue(autoUrl, '/api/auth/login');
      setInputValue(autoBody, '{"username":"demo","password":"secret"}');
      setInputValue(autoTokenPath, 'data.token');
      setInputValue(autoStorageKey, 'auth_token');
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    const secondPayload = updateSpy.mock.calls[1][0];
    expect(secondPayload.repoConfig?.auth?.autoLogin).toEqual({
      url: '/api/auth/login',
      bodyJson: '{"username":"demo","password":"secret"}',
      tokenPath: 'data.token',
      storageKey: 'auth_token',
    });
  });

  it('REQ-005 差异说明来源策略、本机 codex-agent 免 Key 连通测试、一键复制联动规范与重开回显', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const savedCfg = makeConfig({
      ai: {
        provider: 'codex-agent',
        baseUrl: '',
        model: '',
        hasApiKey: false,
        apiKeyMasked: '',
        autoAnalyzeNewBranches: true,
        autoPreloadAi: true,
        explainSourceMode: 'agent-only',
      },
      agent: {
        codexModel: 'gpt-6.2-astra',
        codexReasoningEffort: 'high',
        maxConcurrentTasks: 2,
        timeoutMinutes: 15,
      },
    });
    const updateSpy = vi.spyOn(api, 'updateConfig').mockResolvedValue(savedCfg);
    const testAiSpy = vi.spyOn(api, 'testAi').mockResolvedValue({
      ok: true,
      provider: 'codex-agent',
      model: 'gpt-6.2-astra',
      latencyMs: 88,
    });

    useRepoStore.setState({
      config: makeConfig({
        ai: {
          provider: 'gemini',
          baseUrl: 'https://generativelanguage.googleapis.com',
          model: 'gemini-2.5-flash',
          hasApiKey: false,
          apiKeyMasked: '',
          autoAnalyzeNewBranches: true,
          autoPreloadAi: true,
        },
        agent: {
          codexModel: 'gpt-6.2-astra',
          codexReasoningEffort: 'high',
          maxConcurrentTasks: 2,
          timeoutMinutes: 15,
        },
      }),
    });
    useUiStore.setState({ settingsOpen: true, settingsTab: 'ai', toasts: [] });

    await act(async () => {
      root.render(<SettingsModal />);
    });

    // 1. 默认选中 agent-first，且展示 REQ-007 双层主标题与副标签，支持切换到 agent-only 与 builtin
    const agentFirstBtn = container.querySelector('[data-explain-source-mode="agent-first"]') as HTMLButtonElement;
    const agentOnlyBtn = container.querySelector('[data-explain-source-mode="agent-only"]') as HTMLButtonElement;
    const builtinBtn = container.querySelector('[data-explain-source-mode="builtin"]') as HTMLButtonElement;
    expect(agentFirstBtn.getAttribute('aria-checked')).toBe('true');
    expect(agentFirstBtn.textContent).toContain('外部 Agent 优先');
    expect(agentFirstBtn.textContent).toContain('推荐');
    expect(agentOnlyBtn.textContent).toContain('仅外部 Agent');
    expect(agentOnlyBtn.textContent).toContain('零 API');
    expect(builtinBtn.textContent).toContain('仅内置引擎');
    expect(builtinBtn.textContent).toContain('API / 本地');

    await act(async () => {
      builtinBtn.click();
    });
    expect(builtinBtn.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      agentOnlyBtn.click();
    });
    expect(agentOnlyBtn.getAttribute('aria-checked')).toBe('true');

    // 2. 选择本机 Codex Agent：隐藏 Base URL 与 API Key 输入框，免 Key 直接测试连通
    const codexProviderBtn = container.querySelector('[data-ai-provider="codex-agent"]') as HTMLButtonElement;
    await act(async () => {
      codexProviderBtn.click();
    });
    expect(container.querySelector('[data-codex-agent-panel="true"]')).not.toBeNull();
    expect(container.querySelector('input[type="password"]')).toBeNull();

    const testBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '测试连通',
    ) as HTMLButtonElement;
    expect(testBtn).toBeDefined();
    expect(testBtn.disabled).toBe(false);

    await act(async () => {
      testBtn.click();
      await Promise.resolve();
    });
    expect(testAiSpy).toHaveBeenCalledWith({
      provider: 'codex-agent',
      model: 'gpt-6.2-astra',
    });
    expect(container.textContent).toContain('✓ 连通成功 · gpt-6.2-astra (88ms)');

    // 3. 点击「一键复制 Agent 联动规范」写入剪贴板并弹出 Toast
    const copyGuideBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('一键复制 Agent 联动规范'),
    ) as HTMLButtonElement;
    expect(copyGuideBtn).toBeDefined();
    await act(async () => {
      copyGuideBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledTimes(1);
    expect(writeTextMock.mock.calls[0][0]).toContain('submit_branch_report');
    expect(writeTextMock.mock.calls[0][0]).toContain('branch-lens report submit');
    expect(useUiStore.getState().toasts.some((t) => t.title.includes('已复制 Agent 联动规范'))).toBe(true);

    // 4. 保存提交包含 provider: 'codex-agent' 与 explainSourceMode: 'agent-only'
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        ai: expect.objectContaining({
          provider: 'codex-agent',
          explainSourceMode: 'agent-only',
        }),
      }),
    );

    // 5. 关闭并重新打开弹窗，验证 codex-agent 与 agent-only 准确回显不丢失
    await act(async () => {
      useUiStore.setState({ settingsOpen: false });
    });
    await act(async () => {
      useRepoStore.setState({ config: savedCfg });
      useUiStore.setState({ settingsOpen: true, settingsTab: 'ai' });
    });
    expect(
      container.querySelector('[data-ai-provider="codex-agent"]')?.getAttribute('data-active'),
    ).toBe('true');
    expect(
      container.querySelector('[data-explain-source-mode="agent-only"]')?.getAttribute('aria-checked'),
    ).toBe('true');
    expect(container.querySelector('input[type="password"]')).toBeNull();
  });

  it('REQ-006 Agent（Codex）支持切换关联模式（分叉继承 / 直接续接 / 清空独立）并保存默认 Codex 项目与历史对话', async () => {
    const updateSpy = vi.spyOn(api, 'updateConfig').mockResolvedValue(makeConfig());

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const agentTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '编程助手（Agent）',
    )!;
    await act(async () => {
      agentTabBtn.click();
    });

    const agentSection = container.querySelector('[data-settings-tab="agent"]')!;
    expect(agentSection.textContent).toContain('匹配项目：branch-lens');

    // 切到「分叉继承」并从下拉列表选中历史对话
    const forkBtn = Array.from(agentSection.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('分叉继承'),
    )!;
    await act(async () => {
      forkBtn.click();
    });
    expect(agentSection.textContent).toContain('thread/fork');
    expect(agentSection.textContent).not.toContain('codex exec fork');

    const sessionSelect = agentSection.querySelector(
      '[role="combobox"][aria-label="关联 Codex 对话"]',
    ) as HTMLButtonElement;
    expect(sessionSelect).not.toBeNull();
    await act(async () => {
      sessionSelect.click();
    });
    const sessionOption = document.body.querySelector(
      '[role="listbox"][aria-label="关联 Codex 对话"] [role="option"][data-option-value="sess-history-1"]',
    ) as HTMLButtonElement;
    expect(sessionOption).not.toBeNull();
    await act(async () => {
      sessionOption.click();
    });

    // 切到「直接续接」并提交保存
    const resumeBtn = Array.from(agentSection.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('直接续接'),
    )!;
    await act(async () => {
      resumeBtn.click();
    });
    expect(agentSection.textContent).toContain('thread/resume');

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(updateSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        repoConfig: expect.objectContaining({
          codexSessionMode: 'resume',
          codexSessionId: 'sess-history-1',
          codexSessionTitle: '修好顶栏布局与分支树性能',
        }),
      }),
    );

    // 切回「独立新会话」提交应清空关联会话 ID 与标题
    const newBtn = Array.from(agentSection.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('独立新会话'),
    )!;
    await act(async () => {
      newBtn.click();
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(updateSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        repoConfig: expect.objectContaining({
          codexSessionMode: 'new',
          codexSessionId: '',
          codexSessionTitle: '',
        }),
      }),
    );
  });

  it('REQ-009 本机环境 Tab 集成 7 项自检清单与复检，且隐藏底部保存配置按钮', async () => {
    const doctorSpy = vi.spyOn(api, 'getDoctor');

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const envTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '本机环境',
    )!;
    await act(async () => {
      envTabBtn.click();
      await Promise.resolve();
    });

    expect(doctorSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('button[type="submit"]')).toBeNull();
    const envSection = container.querySelector('[data-settings-tab="env"]')!;
    expect(envSection.querySelectorAll('[data-doctor-check]')).toHaveLength(7);

    // 快捷跳转到 Agent 设置 Tab
    const jumpAgentBtn = envSection.querySelector('[data-doctor-settings="agent"]') as HTMLButtonElement;
    expect(jumpAgentBtn).not.toBeNull();
    await act(async () => {
      jumpAgentBtn.click();
    });
    expect(useUiStore.getState().settingsTab).toBe('agent');
    expect(container.querySelector('button[type="submit"]')).not.toBeNull();
  });

  it('REQ-009 新增「关于」Tab 展示版本/数据目录/端口/宿主、隐藏保存按钮，并完整处理 npm 更新检查各状态', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ version: '0.3.0' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ version: '0.2.0' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
      .mockRejectedValueOnce(new Error('network offline'));

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const aboutTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '关于',
    )!;
    expect(aboutTabBtn).toBeDefined();

    await act(async () => {
      aboutTabBtn.click();
      await Promise.resolve();
    });

    // 关于 Tab 不显示「保存配置」按钮，且展示官方「03 棱镜折枝」品牌徽标
    expect(container.querySelector('button[type="submit"]')).toBeNull();
    const aboutSection = container.querySelector('[data-settings-tab="about"]')!;
    const aboutMark = aboutSection.querySelector('[data-testid="brand-mark"]');
    expect(aboutMark).not.toBeNull();
    expect(aboutMark?.querySelectorAll('circle')).toHaveLength(0);
    expect(Array.from(aboutMark?.querySelectorAll('path') ?? []).map((p) => p.getAttribute('d'))).toEqual([
      BRAND_LOGO_TRUNK_PATH,
      BRAND_LOGO_BRANCH_PATH,
    ]);
    expect(container.querySelector('[data-testid="about-field-version"]')?.textContent).toContain('v0.2.0');
    expect(container.querySelector('[data-testid="about-field-port"]')?.textContent).toContain('4950');
    expect(container.querySelector('[data-testid="about-field-host"]')?.textContent).toContain('browser');
    expect(container.querySelector('[data-testid="about-field-data-home"]')?.textContent).toContain(
      '/Users/dev/.branch-lens',
    );

    const checkBtn = container.querySelector('[data-testid="about-check-update-btn"]') as HTMLButtonElement;

    // 1. 发现新版本 0.3.0 + 复制 npx branch-lens@latest
    await act(async () => {
      checkBtn.click();
      await Promise.resolve();
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://registry.npmjs.org/branch-lens/latest',
      expect.objectContaining({ headers: { Accept: 'application/json' } }),
    );
    const statusBox = container.querySelector('[data-testid="about-update-status"]')!;
    expect(statusBox.textContent).toContain('发现新版本 v0.3.0');
    expect(statusBox.textContent).toContain('npx branch-lens@latest');

    const copyUpgradeBtn = container.querySelector(
      '[data-testid="about-copy-upgrade-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      copyUpgradeBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledWith('npx branch-lens@latest');
    expect(copyUpgradeBtn.textContent).toContain('已复制');

    // 2. 已是最新版本 0.2.0
    await act(async () => {
      checkBtn.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="about-update-status"]')?.textContent).toContain(
      '当前已是最新版本',
    );

    // 3. 404 未发布友好提示
    await act(async () => {
      checkBtn.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="about-update-status"]')?.textContent).toContain('404');

    // 4. 离线/网络异常友好提示
    await act(async () => {
      checkBtn.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="about-update-status"]')?.textContent).toContain(
      '无法连接 npm 仓库',
    );
  });

  it('REQ-049 桌面轻壳「关于」Tab 走 /api/desktop/info 与 /api/desktop/update/check、展示原生 Chrome 轻壳（零 Electron）并支持打开数据目录', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const getInfoSpy = vi.spyOn(api, 'getDesktopInfo').mockResolvedValue({
      platform: 'darwin',
      arch: 'arm64',
      shellType: 'macos-chrome-shell',
      appVersion: '0.4.0',
      coreVersion: '0.4.0',
      nodeVersion: '22.14.0',
      appBundlePath: '/Applications/BranchLens.app',
      packaged: true,
      canAutoInstall: true,
      dataHome: '/Users/dev/.branch-lens',
    });
    const checkUpdateSpy = vi
      .spyOn(api, 'checkDesktopUpdate')
      .mockResolvedValueOnce({
        status: 'available',
        currentVersion: '0.4.0',
        latestVersion: '0.4.1',
        assetSize: 7_025_459,
        releaseNotes: '原生轻壳性能优化与问题修复',
        releaseUrl: 'https://github.com/AlgernonStephen/branch-lens/releases/tag/v0.4.1',
        downloadUrl:
          'https://github.com/AlgernonStephen/branch-lens/releases/download/v0.4.1/BranchLens-0.4.1-arm64.dmg',
        sha256: 'b'.repeat(64),
        canAutoInstall: true,
        message: '发现新版枝镜',
      })
      .mockResolvedValueOnce({
        status: 'up-to-date',
        currentVersion: '0.4.0',
        latestVersion: '0.4.0',
        canAutoInstall: true,
        message: '当前已是最新版本',
      });
    const openDataDirSpy = vi
      .spyOn(api, 'openDesktopDataDir')
      .mockResolvedValue({ ok: true, path: '/Users/dev/.branch-lens' });

    try {
      delete window.branchLensDesktop;
      window.history.replaceState({}, '', '/?host=desktop');

      await act(async () => {
        useUiStore.setState({
          settingsOpen: true,
          settingsTab: 'about',
          desktopUpdateCheckSeq: 0,
          desktopUpdateAvailable: false,
          latestDesktopUpdate: null,
        });
        root.render(<SettingsModal />);
        await Promise.resolve();
      });

      expect(getInfoSpy).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[data-testid="about-version-badge"]')?.textContent).toContain(
        '客户端 v0.4.0',
      );
      expect(
        container.querySelector('[data-testid="about-core-version-badge"]')?.textContent,
      ).toContain('内核 v0.4.0');
      const hostEl = container.querySelector('[data-testid="about-field-host"]');
      expect(hostEl?.textContent).toContain('macOS 原生 Chrome 轻壳 · 本机 Chrome 内核');
      const runtimeEl = container.querySelector('[data-testid="about-desktop-runtime"]');
      expect(runtimeEl?.textContent).toContain('macOS 原生 Chrome 轻壳 · 本机 Chrome 内核');
      expect(runtimeEl?.textContent).toContain('Node 22.14.0');
      expect(runtimeEl?.textContent).toContain('darwin / arm64');
      expect(container.textContent).not.toContain('Electron');

      // 点击「打开目录」调用 POST /api/desktop/open-data-dir
      const openDirBtn = container.querySelector(
        '[data-testid="about-open-data-dir-btn"]',
      ) as HTMLButtonElement;
      expect(openDirBtn).not.toBeNull();
      await act(async () => {
        openDirBtn.click();
        await Promise.resolve();
      });
      expect(openDataDirSpy).toHaveBeenCalledTimes(1);

      const checkBtn = container.querySelector(
        '[data-testid="about-check-update-btn"]',
      ) as HTMLButtonElement;

      // 1. available：展示版本、体积与「立即下载并更新」按钮
      await act(async () => {
        checkBtn.click();
        await Promise.resolve();
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(container.querySelector('[data-testid="desktop-update-card"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="desktop-update-card"]')?.textContent).toContain(
        'v0.4.1',
      );
      expect(
        container.querySelector('[data-testid="desktop-update-asset-size"]')?.textContent,
      ).toContain('6.7 MB');
      expect(container.querySelector('[data-testid="desktop-update-install-btn"]')).not.toBeNull();

      // 2. 菜单栏 / 深链触发 desktopUpdateCheckSeq -> up-to-date
      await act(async () => {
        useUiStore.getState().requestDesktopUpdateCheck();
        await Promise.resolve();
      });
      expect(checkUpdateSpy).toHaveBeenCalledTimes(2);
      expect(
        container
          .querySelector('[data-testid="about-update-status"]')
          ?.getAttribute('data-desktop-update-status'),
      ).toBe('up-to-date');

      // 3. 切到「本机环境」Tab，校验桌面轻壳 Chrome 核心依赖提示
      const envTabBtn = Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === '本机环境',
      )!;
      await act(async () => {
        envTabBtn.click();
        await Promise.resolve();
      });
      const envSection = container.querySelector('[data-settings-tab="env"]')!;
      expect(envSection.textContent).toContain('桌面轻壳核心依赖（支持 Chrome / Canary / Edge / Brave / Arc）');
    } finally {
      delete window.branchLensDesktop;
      window.history.replaceState({}, '', '/');
      await act(async () => {
        useUiStore.setState({
          desktopUpdateCheckSeq: 0,
          desktopUpdateAvailable: false,
          latestDesktopUpdate: null,
        });
      });
    }
  });

  it('UX Top 5: AI 模型与解读页将 API KEY / 模型配置置于差异说明策略上方，且 Agent 设置页缺 Codex 引导支持一键复制安装命令', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });
    useTaskStore.setState({
      agentStatus: { codex: { installed: false, model: 'gpt-6.2-astra' } },
    });

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const aiSection = container.querySelector('[data-settings-tab="ai"]')!;
    const keyInput = aiSection.querySelector('input[type="password"]')!;
    const strategyGroup = aiSection.querySelector('[role="radiogroup"][aria-label="差异说明来源策略"]')!;
    expect(keyInput.compareDocumentPosition(strategyGroup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const agentTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '编程助手（Agent）',
    )!;
    await act(async () => {
      agentTabBtn.click();
    });
    const copyBtn = container.querySelector('[data-testid="agent-settings-copy-install"]') as HTMLButtonElement;
    expect(copyBtn).not.toBeNull();
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledWith('npm i -g @openai/codex');
    expect(copyBtn.textContent).toContain('已复制');
  });

  it('BL-QA-02: 清空已填的项目启动参数（devCommand / installCommand / baseBranch / copyFiles / autoLogin）显式下发空值不回弹', async () => {
    const initialCfg = makeConfig({
      repoConfig: {
        devCommand: 'pnpm dev --port {port}',
        installCommand: 'pnpm install --frozen-lockfile',
        baseBranch: 'feat/checkout-redesign',
        copyFiles: ['.env', '.env.local'],
        maxConcurrentInstances: 4,
        auth: {
          mockAuthEnabled: false,
          autoLogin: {
            url: '/api/auth/login',
            bodyJson: '{"username":"demo"}',
            tokenPath: 'data.token',
            storageKey: 'auth_token',
          },
        },
      },
    });
    useRepoStore.setState({ config: initialCfg });
    useUiStore.setState({ settingsOpen: true, settingsTab: 'repo' });

    const updateSpy = vi.spyOn(api, 'updateConfig').mockImplementation(async () =>
      makeConfig({
        repoConfig: {
          maxConcurrentInstances: 4,
          auth: { mockAuthEnabled: false },
        },
      }),
    );

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const devCmdInput = container.querySelector(
      'input[placeholder="npx vite --port {port} --host 127.0.0.1 --strictPort"]',
    ) as HTMLInputElement;
    const installCmdInput = container.querySelector(
      'input[placeholder="pnpm install --prefer-offline"]',
    ) as HTMLInputElement;
    const baseBranchInput = container.querySelector(
      'input[placeholder="自动检测 main"]',
    ) as HTMLInputElement;
    const copyFilesInput = container.querySelector(
      'input[placeholder=".env, .env.local"]',
    ) as HTMLInputElement;
    const autoUrlInput = container.querySelector(
      'input[aria-label="自动登录接口路径"]',
    ) as HTMLInputElement;

    expect(devCmdInput.value).toBe('pnpm dev --port {port}');
    expect(installCmdInput.value).toBe('pnpm install --frozen-lockfile');
    expect(baseBranchInput.value).toBe('feat/checkout-redesign');
    expect(copyFilesInput.value).toBe('.env, .env.local');
    expect(autoUrlInput.value).toBe('/api/auth/login');

    await act(async () => {
      setInputValue(devCmdInput, '');
      setInputValue(installCmdInput, '');
      setInputValue(baseBranchInput, '');
      setInputValue(copyFilesInput, '');
      setInputValue(autoUrlInput, '');
    });

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(updateSpy).toHaveBeenCalledTimes(1);
    const payload = updateSpy.mock.calls[0][0];
    expect(payload.repoConfig?.devCommand).toBe('');
    expect(payload.repoConfig?.installCommand).toBe('');
    expect(payload.repoConfig?.baseBranch).toBe('');
    expect(payload.repoConfig?.copyFiles).toEqual([]);
    expect(payload.repoConfig?.auth?.autoLogin).toEqual({ url: '', bodyJson: '{}' });

    // 保存后服务端返回清空后的配置，输入框保持为空不回弹
    expect(devCmdInput.value).toBe('');
    expect(installCmdInput.value).toBe('');
    expect(baseBranchInput.value).toBe('');
    expect(copyFilesInput.value).toBe('');
    expect(autoUrlInput.value).toBe('');
  });

  it('BL-QA-19 & BL-QA-20: SettingsModal 具备 dialog/aria-modal 语义，按 Escape 消费事件仅关自身', async () => {
    await act(async () => {
      root.render(<SettingsModal />);
    });

    const dialog = container.querySelector('.bl-modal') as HTMLElement;
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');

    const escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => {
      window.dispatchEvent(escEvent);
    });
    expect(escEvent.defaultPrevented).toBe(true);
    expect(useUiStore.getState().settingsOpen).toBe(false);
  });

  it('BL-QA-21: AI 设置页校验 API BASE URL 协议，非法地址阻断保存与连通测试并展示简体中文提示', async () => {
    const updateSpy = vi.spyOn(api, 'updateConfig').mockResolvedValue(makeConfig());
    const testAiSpy = vi.spyOn(api, 'testAi').mockResolvedValue({
      ok: true,
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      latencyMs: 90,
    });

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const baseUrlInput = container.querySelector('input[aria-label="API BASE URL"]') as HTMLInputElement;
    expect(baseUrlInput).not.toBeNull();

    for (const invalidUrl of ['javascript:alert(1)', 'ftp://example.com', 'not-a-valid-url']) {
      await act(async () => {
        setInputValue(baseUrlInput, invalidUrl);
      });

      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(updateSpy).not.toHaveBeenCalled();
      expect(container.querySelector('[data-testid="ai-baseurl-error"]')?.textContent).toContain(
        'http:// 或 https://',
      );
      expect(baseUrlInput.getAttribute('aria-invalid')).toBe('true');

      const testBtn = Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === '测试连通',
      ) as HTMLButtonElement;
      await act(async () => {
        testBtn.click();
      });
      expect(testAiSpy).not.toHaveBeenCalled();
    }

    // 修正为合法 https:// 地址后错误立即消失，可正常测试与保存
    await act(async () => {
      setInputValue(baseUrlInput, 'https://api.example.com/v1');
    });
    expect(container.querySelector('[data-testid="ai-baseurl-error"]')).toBeNull();
    expect(baseUrlInput.getAttribute('aria-invalid')).toBeNull();

    const testBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '测试连通',
    ) as HTMLButtonElement;
    await act(async () => {
      testBtn.click();
    });
    expect(testAiSpy).toHaveBeenCalledTimes(1);

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy.mock.calls[0][0].ai?.baseUrl).toBe('https://api.example.com/v1');
  });

  it('REQ-038: 本机环境 Tab 点击「重新运行新手引导」关闭设置弹窗并置 onboardingOpen === true', async () => {
    useUiStore.setState({ settingsOpen: true, settingsTab: 'env', onboardingOpen: false });

    await act(async () => {
      root.render(<SettingsModal />);
      await Promise.resolve();
    });

    const rerunBtn = container.querySelector(
      '[data-testid="settings-rerun-onboarding-btn"]',
    ) as HTMLButtonElement;
    expect(rerunBtn).not.toBeNull();

    await act(async () => {
      rerunBtn.click();
    });

    expect(useUiStore.getState().settingsOpen).toBe(false);
    expect(useUiStore.getState().onboardingOpen).toBe(true);
  });

  it('REQ-042: AI 设置页露出「进入对比页后台静默预加载 AI 讲解」开关并正确读写保存 autoPreloadAi', async () => {
    const updateSpy = vi.spyOn(api, 'updateConfig').mockImplementation(async (body) => ({
      ...makeConfig(),
      ai: {
        ...makeConfig().ai,
        autoPreloadAi: body.ai?.autoPreloadAi !== false,
      },
    }));

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const preloadCheckbox = container.querySelector(
      '[data-testid="ai-auto-preload-checkbox"]',
    ) as HTMLInputElement;
    expect(preloadCheckbox).not.toBeNull();
    expect(preloadCheckbox.checked).toBe(true);

    // 取消勾选并提交保存 -> ai.autoPreloadAi === false，且回显保持未勾选
    await act(async () => {
      preloadCheckbox.click();
    });
    expect(preloadCheckbox.checked).toBe(false);

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(updateSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        ai: expect.objectContaining({ autoPreloadAi: false }),
      }),
    );
    expect(preloadCheckbox.checked).toBe(false);

    // 重新勾选并提交保存 -> ai.autoPreloadAi === true
    await act(async () => {
      preloadCheckbox.click();
    });
    expect(preloadCheckbox.checked).toBe(true);
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(updateSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        ai: expect.objectContaining({ autoPreloadAi: true }),
      }),
    );
  });

  it('REQ-045 项目启动参数页: 支持后台预加载开关保存透传、快照池实时状态展示与清理缓存按钮不触发表单提交', async () => {
    const prewarmingStatus = {
      repoHash: 'hash-demo',
      enabled: true,
      running: true,
      totalLocks: 3,
      readyLocks: 1,
      currentBranch: 'feat/checkout',
      currentPhase: 'installing' as const,
      cacheEntries: 1,
      cacheBytes: 120 * 1024 * 1024,
    };
    const cachedReadyStatus = {
      repoHash: 'hash-demo',
      enabled: false,
      running: false,
      totalLocks: 2,
      readyLocks: 2,
      currentBranch: null,
      currentPhase: 'done' as const,
      cacheEntries: 2,
      cacheBytes: 480 * 1024 * 1024,
    };
    const emptyStatus = {
      repoHash: 'hash-demo',
      enabled: false,
      running: false,
      totalLocks: 0,
      readyLocks: 0,
      currentBranch: null,
      currentPhase: 'idle' as const,
      cacheEntries: 0,
      cacheBytes: 0,
    };

    const getStatusSpy = vi
      .spyOn(api, 'getDepsPrewarmStatus')
      .mockResolvedValue(prewarmingStatus);
    const clearCacheSpy = vi.spyOn(api, 'clearDepsCache').mockResolvedValue({
      ok: true,
      removedEntries: 2,
      freedBytes: 480 * 1024 * 1024,
      status: emptyStatus,
    });
    const updateSpy = vi.spyOn(api, 'updateConfig').mockImplementation(async (body) => ({
      ...makeConfig(),
      repoConfig: {
        ...makeConfig().repoConfig,
        prewarmAllBranches: body.repoConfig?.prewarmAllBranches,
      },
    }));

    useRepoStore.setState({
      config: makeConfig(),
      depsPrewarmStatus: null,
      clearingDepsCache: false,
    });
    useUiStore.setState({ settingsOpen: true, settingsTab: 'repo' });

    await act(async () => {
      root.render(<SettingsModal />);
      await Promise.resolve();
    });

    // 1. 进入项目启动参数 Tab 时自动拉取依赖预热状态并展示运行中进度
    expect(getStatusSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll('select')).toHaveLength(0);
    const statusEl = container.querySelector('[data-testid="repo-deps-cache-status"]')!;
    expect(statusEl.textContent).toContain('预热中 1/3 个依赖版本 · 当前：feat/checkout…');

    // 2. 切换至已缓存非运行态，核验体积格式化展示
    await act(async () => {
      useRepoStore.getState().setDepsPrewarmStatus(cachedReadyStatus);
    });
    expect(statusEl.textContent).toContain('已就绪 · 已缓存 2 个依赖快照（约 480 MB）');

    // 3. 点击「清理依赖缓存」按钮：调用 clearDepsCache、更新状态与轻反馈，且绝不触发表单提交
    const clearBtn = container.querySelector(
      '[data-testid="repo-clear-deps-cache-btn"]',
    ) as HTMLButtonElement;
    expect(clearBtn.type).toBe('button');
    expect(clearBtn.disabled).toBe(false);
    await act(async () => {
      clearBtn.click();
      await Promise.resolve();
    });
    expect(clearCacheSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).not.toHaveBeenCalled();
    expect(statusEl.textContent).toContain('暂未缓存依赖快照');
    expect(
      container.querySelector('[data-testid="repo-clear-deps-cache-notice"]')?.textContent,
    ).toContain('已清理 2 个依赖快照，释放约 480 MB');
    expect(clearBtn.disabled).toBe(true);

    // 4. 开启开关保存 → repoConfig.prewarmAllBranches: true；关闭保存 → false
    const prewarmToggle = container.querySelector(
      '[data-testid="repo-prewarm-toggle"]',
    ) as HTMLInputElement;
    expect(prewarmToggle.checked).toBe(false);
    await act(async () => {
      prewarmToggle.click();
    });
    expect(prewarmToggle.checked).toBe(true);

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(updateSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        repoConfig: expect.objectContaining({ prewarmAllBranches: true }),
      }),
    );

    await act(async () => {
      prewarmToggle.click();
    });
    expect(prewarmToggle.checked).toBe(false);
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(updateSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        repoConfig: expect.objectContaining({ prewarmAllBranches: false }),
      }),
    );
  });

  it('REQ-046 关于 Tab 渲染「提交反馈」入口，点击后关闭设置弹窗并打开反馈弹窗且不触发表单提交', async () => {
    const updateSpy = vi.spyOn(api, 'updateConfig').mockResolvedValue(makeConfig());
    useUiStore.setState({ settingsOpen: true, settingsTab: 'ai', feedbackOpen: false });

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const aboutTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '关于',
    ) as HTMLButtonElement;
    await act(async () => {
      aboutTabBtn.click();
      await Promise.resolve();
    });

    const feedbackBtn = container.querySelector(
      '[data-testid="about-feedback-btn"]',
    ) as HTMLButtonElement;
    expect(feedbackBtn).not.toBeNull();
    expect(feedbackBtn.type).toBe('button');
    expect(feedbackBtn.textContent).toContain('提交反馈');

    await act(async () => {
      feedbackBtn.click();
    });

    expect(updateSpy).not.toHaveBeenCalled();
    expect(useUiStore.getState().settingsOpen).toBe(false);
    expect(useUiStore.getState().feedbackOpen).toBe(true);
  });

  it('REQ-052 编程助手（Agent）页展示 5 大官方 CLI 状态、LiquidSelect 切换默认 Agent、单 Agent 模型与写入授权开关、合规边界与重新检测', async () => {
    const updateSpy = vi.spyOn(api, 'updateConfig').mockResolvedValue(makeConfig());
    const loadAgentStatusSpy = vi.spyOn(useTaskStore.getState(), 'loadAgentStatus').mockResolvedValue();

    useUiStore.setState({ settingsOpen: true, settingsTab: 'agent' });
    useTaskStore.setState({
      agentStatus: {
        defaultAgent: 'codex',
        codex: { installed: true, version: 'codex-cli 0.172.0', model: 'gpt-6.2-astra', reasoningEffort: 'high' },
        agents: {
          codex: {
            id: 'codex',
            label: 'Codex CLI',
            installed: true,
            version: '0.172.0',
            model: 'gpt-6.2-astra',
            reasoningEffort: 'high',
            docsUrl: 'https://github.com/openai/codex',
            capabilities: {
              planReadOnly: true, structuredSchema: true, streamEvents: true,
              resumeSession: true, forkSession: true, imageAttachments: true,
              mcpInjection: true, modelOverride: true, reasoningEffort: true,
            },
          },
          antigravity: {
            id: 'antigravity',
            label: 'Antigravity CLI',
            installed: false,
            installCommand: 'agy install',
            docsUrl: 'https://antigravity.google/docs/cli/headless',
            capabilities: {
              planReadOnly: true, structuredSchema: true, streamEvents: true,
              resumeSession: true, forkSession: false, imageAttachments: false,
              mcpInjection: false, modelOverride: true, reasoningEffort: true,
            },
          },
          'gemini-cli': {
            id: 'gemini-cli',
            label: 'Gemini CLI',
            installed: false,
            installCommand: 'npm i -g @google/gemini-cli',
            docsUrl: 'https://geminicli.com/docs/cli/headless/',
            capabilities: {
              planReadOnly: true, structuredSchema: false, streamEvents: true,
              resumeSession: true, forkSession: false, imageAttachments: false,
              mcpInjection: false, modelOverride: true, reasoningEffort: false,
            },
          },
          opencode: {
            id: 'opencode',
            label: 'OpenCode CLI',
            installed: true,
            version: '1.2.4',
            docsUrl: 'https://opencode.ai/docs/cli/',
            capabilities: {
              planReadOnly: true, structuredSchema: false, streamEvents: true,
              resumeSession: true, forkSession: true, imageAttachments: true,
              mcpInjection: false, modelOverride: true, reasoningEffort: true,
            },
          },
          'claude-code': {
            id: 'claude-code',
            label: 'Claude Code',
            installed: true,
            version: '2.0.1',
            docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/cli-reference',
            capabilities: {
              planReadOnly: true, structuredSchema: true, streamEvents: true,
              resumeSession: true, forkSession: true, imageAttachments: false,
              mcpInjection: false, modelOverride: true, reasoningEffort: false,
              complianceNotice: '外部工具调度场景建议优先配置按量计费的 ANTHROPIC_API_KEY。',
            },
          },
        },
      },
    });

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const agentSection = container.querySelector('[data-settings-tab="agent"]')!;
    expect(agentSection).not.toBeNull();
    // 严格 0 原生 select
    expect(container.querySelectorAll('select')).toHaveLength(0);
    expect(agentSection.textContent).toContain('3 / 5');
    for (const id of ['codex', 'antigravity', 'gemini-cli', 'opencode', 'claude-code']) {
      expect(agentSection.querySelector(`[data-agent-config-card="${id}"]`)).not.toBeNull();
    }

    // 合规提示与安全边界卡片可见
    expect(
      agentSection.querySelector('[data-testid="agent-settings-claude-compliance"]')?.textContent,
    ).toContain('ANTHROPIC_API_KEY');
    const boundaryCard = agentSection.querySelector('[data-testid="agent-compliance-boundary-card"]');
    expect(boundaryCard?.textContent).toContain('shell: false');
    expect(boundaryCard?.textContent).toContain('OAuth');

    // 点击重新检测调用 loadAgentStatus
    const refreshBtn = agentSection.querySelector('[data-testid="agent-settings-refresh"]') as HTMLButtonElement;
    await act(async () => {
      refreshBtn.click();
    });
    expect(loadAgentStatusSpy).toHaveBeenCalledTimes(1);

    // 使用 LiquidSelect 将默认任务 Agent 切为 opencode
    const defaultTrigger = agentSection.querySelector('[data-testid="agent-default-select"]') as HTMLButtonElement;
    await act(async () => {
      defaultTrigger.click();
    });
    const opencodeOpt = document.body.querySelector(
      '[data-testid="agent-default-select-menu"] [data-option-value="opencode"]',
    ) as HTMLButtonElement;
    expect(opencodeOpt).not.toBeNull();
    await act(async () => {
      opencodeOpt.click();
    });

    // 为 opencode 配置模型并显式开启工作区写入授权开关
    const opencodeModelInput = agentSection.querySelector('#bl-agent-model-opencode') as HTMLInputElement;
    const opencodeWriteSwitch = agentSection.querySelector(
      '[data-testid="agent-write-switch-opencode"]',
    ) as HTMLButtonElement;
    expect(opencodeWriteSwitch.getAttribute('aria-checked')).toBe('false');
    await act(async () => {
      setInputValue(opencodeModelInput, 'opencode/big-pickle');
      opencodeWriteSwitch.click();
    });
    expect(opencodeWriteSwitch.getAttribute('aria-checked')).toBe('true');

    // 提交保存
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: expect.objectContaining({
          defaultAgent: 'opencode',
          agents: expect.objectContaining({
            opencode: expect.objectContaining({
              model: 'opencode/big-pickle',
              allowWorkspaceWrite: true,
            }),
          }),
        }),
      }),
    );
  });
});
