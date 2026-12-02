import type {
  AiApiProtocol,
  AiAuthHeaderMode,
  AiProviderType,
  AppConfigResponse,
} from '../../types';
import { isAiPublicConfigured } from '../settings/presets';

export const ONBOARDING_COMPLETED_STORAGE_KEY = 'branch-lens:onboarding-completed:v1';
export const INIT_COMMIT_COMMAND = 'git add . && git commit -m "init"';
export const CODEX_INSTALL_COMMAND = 'npm i -g @openai/codex';

export type WizardStep = 1 | 2 | 3 | 4;

export interface WizardStepMeta {
  step: WizardStep;
  label: string;
}

export const WIZARD_STEPS: ReadonlyArray<WizardStepMeta> = [
  { step: 1, label: '环境快检' },
  { step: 2, label: '选择项目' },
  { step: 3, label: 'AI 解读' },
  { step: 4, label: '编程助手' },
];

export type AiPresetId = 'deepseek' | 'gemini' | 'openai' | 'anthropic' | 'custom';

export interface AiOnboardingPreset {
  id: AiPresetId;
  label: string;
  hint: string;
  provider: Exclude<AiProviderType, 'none' | 'codex-agent'>;
  baseUrl: string;
  model: string;
  apiProtocol?: AiApiProtocol;
  authHeader?: AiAuthHeaderMode;
  keyPlaceholder: string;
}

export const AI_ONBOARDING_PRESETS: ReadonlyArray<AiOnboardingPreset> = [
  {
    id: 'deepseek',
    label: 'DeepSeek（推荐）',
    hint: 'deepseek-flash',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    keyPlaceholder: '粘贴 DeepSeek API Key (sk-...)',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    hint: 'gemini-2.5-flash',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
    keyPlaceholder: '粘贴 Google AI Studio Key (AIza...)',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    hint: 'gpt-4o-mini',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    keyPlaceholder: '粘贴 OpenAI API Key (sk-...)',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    hint: 'claude-3-5-sonnet-latest',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-3-5-sonnet-latest',
    keyPlaceholder: '粘贴 Anthropic API Key (sk-ant-...)',
  },
  {
    id: 'custom',
    label: '自定义 API（通用接入）',
    hint: 'OpenAI / Anthropic / Gemini / 本地免密',
    provider: 'custom',
    baseUrl: '',
    model: '',
    apiProtocol: 'openai-chat',
    authHeader: 'auto',
    keyPlaceholder: '粘贴接口 API Key（免密模式可留空）',
  },
];

export function getAiPresetById(id: AiPresetId): AiOnboardingPreset {
  return AI_ONBOARDING_PRESETS.find((item) => item.id === id) ?? AI_ONBOARDING_PRESETS[0];
}

export function resolveInitialAiDraft(config: AppConfigResponse | null): {
  presetId: AiPresetId;
  provider: Exclude<AiProviderType, 'none' | 'codex-agent'>;
  baseUrl: string;
  model: string;
  apiProtocol: AiApiProtocol;
  authHeader: AiAuthHeaderMode;
} {
  const ai = config?.ai;
  if (ai && isAiPublicConfigured(ai) && ai.provider !== 'none' && ai.provider !== 'codex-agent') {
    let presetId: AiPresetId = 'deepseek';
    if (ai.provider === 'deepseek') {
      presetId = 'deepseek';
    } else if (ai.provider === 'gemini') {
      presetId = 'gemini';
    } else if (ai.provider === 'anthropic') {
      presetId = 'anthropic';
    } else if (ai.provider === 'custom') {
      presetId = 'custom';
    } else if (ai.provider === 'openai') {
      const normalizedUrl = (ai.baseUrl || '').toLowerCase();
      if (normalizedUrl.includes('deepseek')) {
        presetId = 'deepseek';
      } else if (!normalizedUrl || normalizedUrl.includes('api.openai.com')) {
        presetId = 'openai';
      } else {
        presetId = 'custom';
      }
    }
    const preset = getAiPresetById(presetId);
    return {
      presetId,
      provider: ai.provider,
      baseUrl: ai.baseUrl || preset.baseUrl,
      model: ai.model || preset.model,
      apiProtocol: ai.provider === 'custom' ? (ai.apiProtocol ?? 'openai-chat') : 'openai-chat',
      authHeader: ai.provider === 'custom' ? (ai.authHeader ?? 'auto') : 'auto',
    };
  }

  const fallback = AI_ONBOARDING_PRESETS[0];
  return {
    presetId: fallback.id,
    provider: fallback.provider,
    baseUrl: fallback.baseUrl,
    model: fallback.model,
    apiProtocol: fallback.apiProtocol ?? 'openai-chat',
    authHeader: fallback.authHeader ?? 'auto',
  };
}

export function isOnboardingCompleted(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(ONBOARDING_COMPLETED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markOnboardingCompleted(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ONBOARDING_COMPLETED_STORAGE_KEY, '1');
  } catch {
    // 忽略无痕模式或受限环境下的 localStorage 写入失败
  }
}

export function repoBasename(repoPath: string): string {
  const normalized = repoPath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] || repoPath;
}

export function isEmptyRepoErrorMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    message.includes('尚无首次提交') ||
    message.includes('尚无 Git 提交') ||
    message.includes('还没有第一条提交') ||
    lower.includes('git commit')
  );
}

export function formatAiProviderLabel(provider?: AiProviderType): string {
  switch (provider) {
    case 'deepseek':
      return 'DeepSeek';
    case 'gemini':
      return 'Google Gemini';
    case 'openai':
      return 'OpenAI';
    case 'anthropic':
      return 'Anthropic Claude';
    case 'custom':
      return '自定义 API';
    case 'codex-agent':
      return '本机 Codex Agent';
    default:
      return '未配置';
  }
}
