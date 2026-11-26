import type { AiProviderType } from '../../types';

export const PROVIDER_DEFAULTS: Record<
  AiProviderType,
  { baseUrl: string; model: string; hint: string }
> = {
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
    hint: 'Google Gemini 原生多模态接口（支持 Google AI Studio 免费额度与赠额，自动同时读取前后版本截图 + Git Diff）。',
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    hint: '兼容 OpenAI、通义千问 VL、DeepSeek、OpenRouter 及各类兼容中转接口。',
  },
  anthropic: {
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-3-5-sonnet-latest',
    hint: 'Anthropic Claude 原生多模态接口。',
  },
  none: {
    baseUrl: '',
    model: '',
    hint: '不调用外部大模型，仅使用本地像素差红框与 Git 提交差异摘要。',
  },
};

export const GEMINI_MODEL_PRESETS = [
  { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash（推荐 · 免费额度高）' },
  { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro（深度分析）' },
  { id: 'gemini-2.0-flash', label: 'gemini-2.0-flash（极速）' },
];

export const OPENAI_MODEL_PRESETS = [
  { id: 'deepseek-flash', baseUrl: 'https://api.deepseek.com/v1', label: 'DeepSeek-V4.1-Flash（多模态）' },
  { id: 'deepseek-v4-pro', baseUrl: 'https://api.deepseek.com/v1', label: 'DeepSeek-V4-Pro' },
  { id: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1', label: 'gpt-4o-mini' },
];

export const AI_PROVIDER_OPTIONS: ReadonlyArray<{ id: AiProviderType; label: string }> = [
  { id: 'gemini', label: 'Google Gemini（推荐）' },
  { id: 'openai', label: 'OpenAI 兼容' },
  { id: 'anthropic', label: 'Claude' },
  { id: 'none', label: '仅本地像素' },
];
