import type { CodexReasoningEffort } from '../../types';

export const DEFAULT_CODEX_MODEL = 'gpt-6.2-astra';
export const DEFAULT_CODEX_REASONING_EFFORT: CodexReasoningEffort = 'high';

export const CODEX_MODEL_PRESETS = [
  'gpt-6.2-astra',
  'gpt-6.2-sol',
  'gpt-6.1-terra',
  'gpt-6.1-sol',
  'gpt-6-astra',
  'gpt-6-sol',
  'gpt-6-luna',
] as const;

export const CODEX_REASONING_EFFORT_OPTIONS: ReadonlyArray<{
  id: CodexReasoningEffort;
  label: string;
  shortLabel: string;
}> = [
  { id: 'low', label: '低 (low)', shortLabel: '低' },
  { id: 'medium', label: '中 (medium)', shortLabel: '中' },
  { id: 'high', label: '高 (high · 默认)', shortLabel: '高' },
  { id: 'xhigh', label: '极高 (xhigh)', shortLabel: '极高' },
  { id: 'max', label: '最高 (max)', shortLabel: '最高' },
];
