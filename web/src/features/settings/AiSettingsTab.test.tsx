// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { useRepoStore, useUiStore } from '../../stores';
import type { AiConfigPublic, AppConfigResponse } from '../../types';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';
import { SettingsModal } from './SettingsModal';
import {
  AI_PROVIDER_OPTIONS,
  CUSTOM_VENDOR_TEMPLATES,
  OPENAI_MODEL_PRESETS,
  buildAiConfigFingerprint,
  isAiPublicConfigured,
} from './presets';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeConfig(aiOverrides: Partial<AiConfigPublic> = {}): AppConfigResponse {
  return {
    sessionSources: createDefaultSessionSources(),
    sessionSourceStatuses: createDefaultSessionSourceStatuses(),
    activeRepoPath: '/tmp/demo',
    recentRepos: [],
    repoConfig: {},
    ai: {
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-flash',
      hasApiKey: false,
      apiKeyMasked: '',
      requiresApiKey: true,
      autoAnalyzeNewBranches: true,
      autoPreloadAi: true,
      ...aiOverrides,
    },
    chromePath: null,
  };
}

describe('REQ-054 AI 设置页：独立 DeepSeek 首位默认、4 大协议自定义 API、Ollama 免密与脱敏请求头 Patch', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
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

  it('默认推荐首位为 DeepSeek（推荐）与 deepseek-flash，Google Gemini 移除推荐，OpenAI 回归纯 OpenAI 模型', async () => {
    // 1. 当后端配置为 none + 无 Key 时默认 fallback 至 deepseek
    useRepoStore.setState({
      config: makeConfig({
        provider: 'none',
        baseUrl: '',
        model: '',
        hasApiKey: false,
      }),
    });

    await act(async () => {
      root.render(<SettingsModal />);
    });

    const providerBtns = Array.from(
      container.querySelectorAll('[data-testid="ai-provider-grid"] button[data-ai-provider]'),
    ) as HTMLButtonElement[];
    expect(providerBtns.map((b) => b.getAttribute('data-ai-provider'))).toEqual([
      'deepseek',
      'gemini',
      'openai',
      'anthropic',
      'custom',
      'codex-agent',
      'none',
    ]);
    expect(providerBtns.map((b) => b.textContent?.trim())).toEqual(
      AI_PROVIDER_OPTIONS.map((o) => o.label),
    );
    expect(providerBtns[0].textContent?.trim()).toBe('DeepSeek（推荐）');
    expect(providerBtns[0].getAttribute('data-active')).toBe('true');
    expect(providerBtns[1].textContent?.trim()).toBe('Google Gemini');
    expect(providerBtns[1].textContent).not.toContain('推荐');
    expect(providerBtns[2].textContent?.trim()).toBe('OpenAI');
    expect(providerBtns[2].textContent).not.toContain('兼容');

    // DeepSeek 默认值、模型芯片与 API Key 获取外链
    const modelInput = container.querySelector('#bl-ai-model-name') as HTMLInputElement;
    const baseUrlInput = container.querySelector('#bl-ai-base-url') as HTMLInputElement;
    expect(modelInput.value).toBe('deepseek-flash');
    expect(baseUrlInput.value).toBe('https://api.deepseek.com/v1');
    const dsLink = container.querySelector('[data-testid="deepseek-apikey-link"]') as HTMLAnchorElement;
    expect(dsLink).not.toBeNull();
    expect(dsLink.getAttribute('href')).toBe('https://platform.deepseek.com/api_keys');
    expect(dsLink.textContent).toContain('获取 DeepSeek API Key');

    const dsPresets = container.querySelector('[data-testid="deepseek-model-presets"]')!;
    expect(dsPresets.textContent).toContain('DeepSeek-V4.1-Flash');
    expect(dsPresets.textContent).toContain('DeepSeek-V4-Pro');
    expect(dsPresets.textContent).not.toContain('deepseek-chat');
    expect(dsPresets.textContent).not.toContain('deepseek-reasoner');

    // 2. 切至 OpenAI：仅展示纯 OpenAI 模型芯片，不含 DeepSeek
    await act(async () => {
      providerBtns[2].click();
    });
    expect(modelInput.value).toBe('gpt-4o-mini');
    expect(baseUrlInput.value).toBe('https://api.openai.com/v1');
    const openaiPresetIds = Array.from(
      container.querySelectorAll('[data-testid="openai-model-presets"] button[data-model-preset]'),
    ).map((b) => b.getAttribute('data-model-preset'));
    expect(openaiPresetIds).toEqual(['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1']);
    expect(OPENAI_MODEL_PRESETS.some((p) => p.id.includes('deepseek'))).toBe(false);
    expect(container.querySelector('[data-testid="openai-model-presets"]')?.textContent).not.toContain(
      'DeepSeek',
    );
  });

  it('跨服务商切换绝不复用上一个服务商的已存掩码，也不允许借旧 Key 直接点击测试连通', async () => {
    useRepoStore.setState({
      config: makeConfig({
        provider: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        model: 'gemini-2.5-flash',
        hasApiKey: true,
        apiKeyMasked: 'AIz****7890',
      }),
    });

    await act(async () => {
      root.render(<SettingsModal />);
    });

    // 同服务商展示已存掩码，可留空测试连通
    expect(container.textContent).toContain('已存 AIz****7890');
    const testBtnBefore = container.querySelector('[data-testid="ai-test-btn"]') as HTMLButtonElement;
    expect(testBtnBefore.disabled).toBe(false);

    // 切换至 DeepSeek：绝不展示 Gemini 掩码，展示获取 DeepSeek Key 链接，测试连通被禁用
    const deepseekBtn = container.querySelector('[data-ai-provider="deepseek"]') as HTMLButtonElement;
    await act(async () => {
      deepseekBtn.click();
    });
    expect(container.textContent).not.toContain('AIz****7890');
    expect(container.textContent).not.toContain('已存 ');
    expect(container.querySelector('[data-testid="deepseek-apikey-link"]')).not.toBeNull();
    const testBtnAfter = container.querySelector('[data-testid="ai-test-btn"]') as HTMLButtonElement;
    expect(testBtnAfter.disabled).toBe(true);

    // 再切回 Gemini：重新显示已存掩码
    const geminiBtn = container.querySelector('[data-ai-provider="gemini"]') as HTMLButtonElement;
    await act(async () => {
      geminiBtn.click();
    });
    expect(container.textContent).toContain('已存 AIz****7890');
  });

  it('自定义 API（通用接入）：8 枚模板芯片、LiquidSelect 4 协议与鉴权切换（0 原生 select）、Ollama 免密空 Key 测试与保存', async () => {
    const testAiSpy = vi.spyOn(api, 'testAi').mockResolvedValue({
      ok: true,
      provider: 'custom',
      model: 'qwen2.5:7b',
      latencyMs: 42,
    });
    const updateSpy = vi.spyOn(api, 'updateConfig').mockImplementation(async (body) =>
      makeConfig({
        provider: 'custom',
        baseUrl: body.ai?.baseUrl || '',
        model: body.ai?.model || '',
        apiProtocol: body.ai?.apiProtocol,
        authHeader: body.ai?.authHeader,
        hasApiKey: false,
        requiresApiKey: body.ai?.authHeader !== 'none',
      }),
    );

    await act(async () => {
      root.render(<SettingsModal />);
    });

    // 切换至自定义 API（通用接入）
    const customBtn = container.querySelector('[data-ai-provider="custom"]') as HTMLButtonElement;
    await act(async () => {
      customBtn.click();
    });

    // 严格 0 原生 select
    expect(container.querySelectorAll('select')).toHaveLength(0);
    expect(document.querySelectorAll('select')).toHaveLength(0);

    // 8 枚一键模板芯片完整渲染
    const templateBtns = container.querySelectorAll(
      '[data-testid="custom-vendor-templates"] button[data-custom-vendor]',
    );
    expect(templateBtns).toHaveLength(CUSTOM_VENDOR_TEMPLATES.length);
    expect(templateBtns).toHaveLength(8);

    const baseUrlInput = container.querySelector('#bl-ai-base-url') as HTMLInputElement;
    const modelInput = container.querySelector('#bl-ai-model-name') as HTMLInputElement;
    const protocolTrigger = container.querySelector(
      '[data-testid="ai-custom-protocol-select"]',
    ) as HTMLButtonElement;
    const authTrigger = container.querySelector(
      '[data-testid="ai-custom-auth-select"]',
    ) as HTMLButtonElement;

    // 1. 点击 OpenRouter、硅基流动、Azure OpenAI 模板芯片回填
    await act(async () => {
      (container.querySelector('[data-custom-vendor="openrouter"]') as HTMLButtonElement).click();
    });
    expect(baseUrlInput.value).toBe('https://openrouter.ai/api/v1');
    expect(modelInput.value).toBe('openai/gpt-4o-mini');
    expect(protocolTrigger.getAttribute('data-value')).toBe('openai-chat');
    expect(authTrigger.getAttribute('data-value')).toBe('auto');

    await act(async () => {
      (container.querySelector('[data-custom-vendor="siliconflow"]') as HTMLButtonElement).click();
    });
    expect(baseUrlInput.value).toBe('https://api.siliconflow.cn/v1');
    expect(modelInput.value).toBe('Qwen/Qwen2.5-VL-72B-Instruct');

    await act(async () => {
      (container.querySelector('[data-custom-vendor="azure"]') as HTMLButtonElement).click();
    });
    expect(baseUrlInput.value).toContain('?api-version=2024-10-21');
    expect(authTrigger.getAttribute('data-value')).toBe('api-key');

    // 2. 通过 LiquidSelect 切换 4 大协议
    for (const proto of ['openai-responses', 'anthropic', 'gemini', 'openai-chat'] as const) {
      await act(async () => {
        protocolTrigger.click();
      });
      const opt = document.body.querySelector(
        `[data-testid="ai-custom-protocol-select-menu"] [data-option-value="${proto}"]`,
      ) as HTMLButtonElement;
      expect(opt, `协议选项 ${proto} 应存在`).not.toBeNull();
      await act(async () => {
        opt.click();
      });
      expect(protocolTrigger.getAttribute('data-value')).toBe(proto);
    }

    // 3. 点击 Ollama 本地免密模板：authHeader === 'none'，空 Key 允许直接测试连通并保存
    await act(async () => {
      (container.querySelector('[data-custom-vendor="ollama"]') as HTMLButtonElement).click();
    });
    expect(baseUrlInput.value).toBe('http://127.0.0.1:11434/v1');
    expect(modelInput.value).toBe('qwen2.5:7b');
    expect(authTrigger.getAttribute('data-value')).toBe('none');
    expect(container.querySelector('[data-testid="ai-nokey-badge"]')?.textContent).toContain(
      '可选 · 免密模式',
    );

    const testBtn = container.querySelector('[data-testid="ai-test-btn"]') as HTMLButtonElement;
    expect(testBtn.disabled).toBe(false);

    await act(async () => {
      testBtn.click();
      await Promise.resolve();
    });
    expect(testAiSpy).toHaveBeenCalledWith({
      provider: 'custom',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:7b',
      apiProtocol: 'openai-chat',
      authHeader: 'none',
    });
    expect(container.querySelector('[data-testid="ai-test-result"]')?.textContent).toContain(
      '✓ 连通成功 · qwen2.5:7b (42ms)',
    );

    // 提交保存
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        ai: expect.objectContaining({
          provider: 'custom',
          baseUrl: 'http://127.0.0.1:11434/v1',
          model: 'qwen2.5:7b',
          apiProtocol: 'openai-chat',
          authHeader: 'none',
        }),
      }),
    );
  });

  it('自定义请求头（extraHeaders）：默认收起+计数徽标、原样保留脱敏头、新增头、删除旧键显式发空串与保留头拦截', async () => {
    const updateSpy = vi.spyOn(api, 'updateConfig').mockResolvedValue(
      makeConfig({
        provider: 'custom',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'openai/gpt-4o-mini',
        apiProtocol: 'openai-chat',
        authHeader: 'bearer',
        hasApiKey: true,
        apiKeyMasked: 'sk-****9012',
        extraHeaders: {
          'X-Gateway-Secret': 'sec****4321',
          'X-Title': 'BranchLens',
        },
      }),
    );

    useRepoStore.setState({
      config: makeConfig({
        provider: 'custom',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'openai/gpt-4o-mini',
        apiProtocol: 'openai-chat',
        authHeader: 'bearer',
        hasApiKey: true,
        apiKeyMasked: 'sk-****9012',
        extraHeaders: {
          'X-Gateway-Secret': 'sec****4321',
          'X-Remove-Me': 'legacy',
        },
      }),
    });

    await act(async () => {
      root.render(<SettingsModal />);
    });

    // 1. 默认收起，但展示「已配置 2 项」徽标
    expect(container.querySelector('[data-testid="ai-custom-headers-body"]')).toBeNull();
    expect(container.querySelector('[data-testid="ai-custom-headers-badge"]')?.textContent).toContain(
      '已配置 2 项',
    );

    // 2. 展开请求头编辑器
    const toggleBtn = container.querySelector(
      '[data-testid="ai-custom-headers-toggle"]',
    ) as HTMLButtonElement;
    await act(async () => {
      toggleBtn.click();
    });
    expect(container.querySelector('[data-testid="ai-custom-headers-body"]')).not.toBeNull();

    // 删除第 2 行（X-Remove-Me），保留第 1 行脱敏头（X-Gateway-Secret: sec****4321）不变
    const removeSecondBtn = container.querySelector(
      '[data-testid="ai-remove-header-btn-1"]',
    ) as HTMLButtonElement;
    await act(async () => {
      removeSecondBtn.click();
    });

    // 新增一行保留头 Content-Type -> 拦截保存并提示错误
    const addBtn = container.querySelector('[data-testid="ai-add-header-btn"]') as HTMLButtonElement;
    await act(async () => {
      addBtn.click();
    });
    const newRow = container.querySelector('[data-testid="ai-custom-header-row-1"]')!;
    const newInputs = newRow.querySelectorAll('input');
    await act(async () => {
      setInputValue(newInputs[0] as HTMLInputElement, 'Content-Type');
      setInputValue(newInputs[1] as HTMLInputElement, 'text/plain');
    });

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(updateSpy).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="ai-custom-headers-error"]')?.textContent).toContain(
      '保留 HTTP 请求头',
    );

    // 改为合法新头 X-Title: BranchLens 并提交保存
    await act(async () => {
      setInputValue(newInputs[0] as HTMLInputElement, 'X-Title');
      setInputValue(newInputs[1] as HTMLInputElement, 'BranchLens');
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy.mock.calls[0][0].ai?.extraHeaders).toEqual({
      'X-Gateway-Secret': 'sec****4321',
      'X-Title': 'BranchLens',
      'X-Remove-Me': '',
    });
  });

  it('isAiPublicConfigured 与 buildAiConfigFingerprint 准确支持免密 custom、deepseek、codex-agent 与协议/鉴权签名变化', () => {
    expect(isAiPublicConfigured(null)).toBe(false);
    expect(
      isAiPublicConfigured({
        provider: 'none',
        baseUrl: '',
        model: '',
        hasApiKey: true,
        apiKeyMasked: 'sk-****1111',
        autoAnalyzeNewBranches: false,
        autoPreloadAi: false,
      }),
    ).toBe(false);
    expect(
      isAiPublicConfigured({
        provider: 'codex-agent',
        baseUrl: '',
        model: '',
        hasApiKey: false,
        apiKeyMasked: '',
        autoAnalyzeNewBranches: true,
        autoPreloadAi: true,
      }),
    ).toBe(true);
    expect(
      isAiPublicConfigured({
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-flash',
        hasApiKey: true,
        apiKeyMasked: 'sk-****2222',
        autoAnalyzeNewBranches: true,
        autoPreloadAi: true,
      }),
    ).toBe(true);
    // Ollama 免密 custom（requiresApiKey: false 或 authHeader: 'none'）有 baseUrl 即已配置
    expect(
      isAiPublicConfigured({
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'qwen2.5:7b',
        apiProtocol: 'openai-chat',
        authHeader: 'none',
        requiresApiKey: false,
        hasApiKey: false,
        apiKeyMasked: '',
        autoAnalyzeNewBranches: true,
        autoPreloadAi: true,
      }),
    ).toBe(true);
    expect(
      isAiPublicConfigured({
        provider: 'custom',
        baseUrl: '',
        model: 'qwen2.5:7b',
        apiProtocol: 'openai-chat',
        authHeader: 'none',
        requiresApiKey: false,
        hasApiKey: false,
        apiKeyMasked: '',
        autoAnalyzeNewBranches: true,
        autoPreloadAi: true,
      }),
    ).toBe(false);

    // 协议或鉴权变化必须改变缓存签名
    const baseCustom: AiConfigPublic = {
      provider: 'custom',
      baseUrl: 'https://gateway.example.com/v1',
      model: 'demo',
      apiProtocol: 'openai-chat',
      authHeader: 'auto',
      hasApiKey: true,
      apiKeyMasked: 'sk-****3333',
      autoAnalyzeNewBranches: true,
      autoPreloadAi: true,
    };
    expect(buildAiConfigFingerprint(baseCustom)).not.toBe(
      buildAiConfigFingerprint({ ...baseCustom, apiProtocol: 'openai-responses' }),
    );
    expect(buildAiConfigFingerprint(baseCustom)).not.toBe(
      buildAiConfigFingerprint({ ...baseCustom, authHeader: 'api-key' }),
    );
  });

  it('静态门禁：docs/ 与 docs/install-guide/ 中严禁残留任何原生 <select> 标签', () => {
    const repoRoot = path.resolve(__dirname, '../../../..');
    const targets = [
      path.join(repoRoot, 'docs/index.html'),
      path.join(repoRoot, 'docs/app.js'),
      path.join(repoRoot, 'docs/install-guide/index.html'),
      path.join(repoRoot, 'docs/install-guide/app.js'),
    ];
    for (const file of targets) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `${path.relative(repoRoot, file)} 不得出现原生 <select`).not.toMatch(
        /<select\b/i,
      );
    }
  });
});
