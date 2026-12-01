import type { WorkspaceMode } from '../../stores/shared';
import type { BranchLensHost } from '../../types';

export const GITHUB_ISSUES_URL = 'https://github.com/AlgernonStephen/branch-lens/issues';
export const GITHUB_ISSUES_NEW_URL = 'https://github.com/AlgernonStephen/branch-lens/issues/new';
export const MAX_ISSUE_URL_LENGTH = 6000;
export const DEFAULT_FEEDBACK_VERSION = '0.3.6';

export type FeedbackKind = 'bug' | 'feature' | 'ux';
export type SanitizedHost = 'browser' | 'desktop' | 'dsh';
export type SanitizedOs = 'macOS' | 'Windows' | 'Linux' | 'Unknown';
export type FeedbackModuleName = '分支树' | '实时对比' | '红框批注' | '开发历程' | '引导页';

export interface FeedbackKindMeta {
  readonly kind: FeedbackKind;
  readonly label: string;
  readonly labels: readonly string[];
  readonly titlePrefix: string;
  readonly titlePlaceholder: string;
  readonly descPlaceholder: string;
}

export const FEEDBACK_KIND_ORDER: readonly FeedbackKind[] = ['bug', 'feature', 'ux'];

export const FEEDBACK_KIND_META: Record<FeedbackKind, FeedbackKindMeta> = {
  bug: {
    kind: 'bug',
    label: 'Bug 反馈',
    labels: ['bug', 'triage'],
    titlePrefix: '[Bug] ',
    titlePlaceholder: '简要描述遇到的问题（例如：对比页切路由后画面未刷新）',
    descPlaceholder: '请描述发生了什么、预期行为，以及简单的复现步骤…',
  },
  feature: {
    kind: 'feature',
    label: '功能建议',
    labels: ['enhancement', 'triage'],
    titlePrefix: '[建议] ',
    titlePlaceholder: '简要描述希望新增的功能（例如：支持导出对比截图）',
    descPlaceholder: '请描述你的使用场景、期望效果，以及想解决的核心问题…',
  },
  ux: {
    kind: 'ux',
    label: '体验优化',
    labels: ['enhancement', 'triage'],
    titlePrefix: '[体验] ',
    titlePlaceholder: '简要描述可以更顺手的地方（例如：窄屏下操作按钮偏紧凑）',
    descPlaceholder: '请描述具体哪个交互或界面觉得别扭，以及你期待的优化方式…',
  },
};

export interface SanitizedEnvSummary {
  version: string;
  host: SanitizedHost;
  hostLabel: string;
  os: SanitizedOs;
  viewport: string;
  moduleName: FeedbackModuleName;
}

export interface CollectSanitizedEnvInput {
  version?: string | null;
  host?: BranchLensHost | SanitizedHost | string | null;
  os?: SanitizedOs;
  userAgent?: string;
  platform?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  mode?: WorkspaceMode;
  hasRepo?: boolean;
  onboardingOpen?: boolean;
  moduleName?: FeedbackModuleName;
}

export interface FeedbackTextAttachment {
  name: string;
  sanitizedContent: string;
}

export interface BuildFeedbackOptions {
  kind: FeedbackKind;
  title?: string;
  description: string;
  steps?: string;
  includeEnv: boolean;
  env: SanitizedEnvSummary;
  textAttachments?: readonly FeedbackTextAttachment[];
  maxUrlLength?: number;
}

const HOST_LABELS_SANITIZED: Record<SanitizedHost, string> = {
  browser: '浏览器工作台 (browser)',
  desktop: 'Electron 桌面端 (desktop)',
  dsh: 'DeepSeek Harness 插件 (dsh)',
};

const MODULE_LABELS: Record<WorkspaceMode, Exclude<FeedbackModuleName, '引导页'>> = {
  tree: '分支树',
  compare: '实时对比',
  annotate: '红框批注',
  chronicle: '开发历程',
};

const TRUNCATION_NOTICE =
  '> ⚠️ 反馈内容较长，链接中已自动截断。请在弹窗中点击「复制 Markdown」后直接粘贴完整内容。';

export function normalizeSanitizedHost(host?: BranchLensHost | SanitizedHost | string | null): {
  host: SanitizedHost;
  hostLabel: string;
} {
  if (host === 'harness-panel' || host === 'harness-page' || host === 'dsh') {
    return { host: 'dsh', hostLabel: HOST_LABELS_SANITIZED.dsh };
  }
  if (host === 'desktop') {
    return { host: 'desktop', hostLabel: HOST_LABELS_SANITIZED.desktop };
  }
  return { host: 'browser', hostLabel: HOST_LABELS_SANITIZED.browser };
}

export function detectSanitizedOs(input?: {
  userAgent?: string;
  platform?: string;
}): SanitizedOs {
  const hasExplicit = input?.platform !== undefined || input?.userAgent !== undefined;
  const platform = hasExplicit
    ? input?.platform ?? ''
    : typeof navigator !== 'undefined'
      ? navigator.platform || ''
      : '';
  const userAgent = hasExplicit
    ? input?.userAgent ?? ''
    : typeof navigator !== 'undefined'
      ? navigator.userAgent || ''
      : '';
  const combined = `${platform} ${userAgent}`.toLowerCase();

  if (combined.includes('mac') || combined.includes('darwin')) {
    return 'macOS';
  }
  if (combined.includes('win')) {
    return 'Windows';
  }
  if (combined.includes('linux') || combined.includes('x11')) {
    return 'Linux';
  }
  return 'Unknown';
}

export function normalizeSanitizedVersion(version?: string | null): string {
  const raw = typeof version === 'string' ? version.trim().replace(/^v/i, '') : '';
  if (!raw || !/^[0-9A-Za-z._-]{1,32}$/.test(raw)) {
    return `v${DEFAULT_FEEDBACK_VERSION}`;
  }
  return `v${raw}`;
}

export function formatSanitizedViewport(width?: number, height?: number): string {
  const w =
    typeof width === 'number'
      ? width
      : typeof window !== 'undefined' && typeof window.innerWidth === 'number'
        ? window.innerWidth
        : NaN;
  const h =
    typeof height === 'number'
      ? height
      : typeof window !== 'undefined' && typeof window.innerHeight === 'number'
        ? window.innerHeight
        : NaN;

  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return 'Unknown';
  }
  return `${Math.round(w)}x${Math.round(h)}`;
}

export function resolveFeedbackModuleName(input: {
  mode?: WorkspaceMode;
  hasRepo?: boolean;
  onboardingOpen?: boolean;
}): FeedbackModuleName {
  if (input.onboardingOpen || input.hasRepo === false) {
    return '引导页';
  }
  return MODULE_LABELS[input.mode ?? 'tree'] ?? '分支树';
}

/**
 * 严格白名单脱敏环境收集：仅保留版本、宿主模式、操作系统、视口尺寸与当前模块。
 * 绝不读取任何仓库路径、仓库名、分支名、提交信息、源码片段、环境变量或 API Key。
 */
export function collectSanitizedEnvSummary(
  input: CollectSanitizedEnvInput = {},
): SanitizedEnvSummary {
  const { host, hostLabel } = normalizeSanitizedHost(input.host);
  const os = input.os ?? detectSanitizedOs({ userAgent: input.userAgent, platform: input.platform });
  const version = normalizeSanitizedVersion(input.version);
  const viewport = formatSanitizedViewport(input.viewportWidth, input.viewportHeight);
  const moduleName =
    input.moduleName ??
    resolveFeedbackModuleName({
      mode: input.mode,
      hasRepo: input.hasRepo,
      onboardingOpen: input.onboardingOpen,
    });

  return {
    version,
    host,
    hostLabel,
    os,
    viewport,
    moduleName,
  };
}

export function formatSanitizedEnvLines(env: SanitizedEnvSummary): string {
  return [
    `- BranchLens 版本: ${env.version}`,
    `- 宿主模式: ${env.hostLabel}`,
    `- 操作系统: ${env.os}`,
    `- 视口尺寸: ${env.viewport}`,
    `- 当前模块: ${env.moduleName}`,
  ].join('\n');
}

export function buildFeedbackTitle(kind: FeedbackKind, rawTitle?: string): string {
  const meta = FEEDBACK_KIND_META[kind];
  const trimmed = (rawTitle ?? '').replace(/\s+/g, ' ').trim();
  if (!trimmed) {
    return `${meta.titlePrefix}${meta.label}`;
  }
  const normalizedPrefix = meta.titlePrefix.trim().toLowerCase();
  const withPrefix = trimmed.toLowerCase().startsWith(normalizedPrefix)
    ? trimmed
    : `${meta.titlePrefix}${trimmed}`;
  return withPrefix.length > 180 ? `${withPrefix.slice(0, 179)}…` : withPrefix;
}

function getDynamicBacktickFence(content: string): string {
  const matches = content.match(/`+/g);
  let maxRun = 0;
  if (matches) {
    for (const run of matches) {
      if (run.length > maxRun) maxRun = run.length;
    }
  }
  return '`'.repeat(Math.max(3, maxRun + 1));
}

function inferTextFenceLang(filename: string): string {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.md')) return 'markdown';
  return 'text';
}

function escapeHtmlSummaryText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function formatTextAttachmentsMarkdown(
  textAttachments?: readonly FeedbackTextAttachment[],
): string {
  if (!textAttachments || textAttachments.length === 0) {
    return '';
  }

  const blocks = textAttachments.map((att) => {
    const safeName = escapeHtmlSummaryText(att.name.trim() || 'attachment.log');
    const content = att.sanitizedContent.replace(/\r\n/g, '\n').trimEnd();
    const fence = getDynamicBacktickFence(content);
    const lang = inferTextFenceLang(att.name);
    return [
      '<details>',
      `<summary>📎 ${safeName}（已自动脱敏）</summary>`,
      '',
      `${fence}${lang}`,
      content,
      fence,
      '',
      '</details>',
    ].join('\n');
  });

  return `## 附带脱敏日志\n\n${blocks.join('\n\n')}`;
}

export function buildFeedbackMarkdown(options: Omit<BuildFeedbackOptions, 'maxUrlLength'>): string {
  const meta = FEEDBACK_KIND_META[options.kind];
  const desc = options.description.trim();
  const steps = options.steps?.trim() ?? '';
  const logsSection = formatTextAttachmentsMarkdown(options.textAttachments);

  const sections: string[] = [
    `## 反馈类型\n${meta.label}`,
    `## 问题描述\n${desc || '（请补充具体现象、预期效果或复现步骤）'}`,
  ];

  if (steps) {
    sections.push(`## 复现步骤\n${steps}`);
  }

  if (logsSection) {
    sections.push(logsSection);
  }

  if (options.includeEnv) {
    sections.push(`## 脱敏运行环境\n${formatSanitizedEnvLines(options.env)}`);
  }

  return sections.join('\n\n');
}

function safeSliceCodeUnits(text: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (maxLen >= text.length) return text;
  let end = maxLen;
  const lastCode = text.charCodeAt(end - 1);
  // 避免截断 UTF-16 高代理项导致乱码
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end).trimEnd();
}

function composeIssueUrl(labels: readonly string[], title: string, body: string): string {
  const params = new URLSearchParams();
  params.set('labels', labels.join(','));
  params.set('title', title);
  params.set('body', body);
  return `${GITHUB_ISSUES_NEW_URL}?${params.toString()}`;
}

function fitBodyWithinUrlLimit(
  labels: readonly string[],
  title: string,
  textToTrim: string,
  prefix: string,
  suffix: string,
  maxUrlLength: number,
): string | null {
  const minCandidate = composeIssueUrl(labels, title, `${prefix}${suffix}`);
  if (minCandidate.length > maxUrlLength) {
    return null;
  }

  let lo = 0;
  let hi = textToTrim.length;
  let best = minCandidate;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const sliced = safeSliceCodeUnits(textToTrim, mid);
    const candidateBody = sliced ? `${prefix}${sliced}…${suffix}` : `${prefix}${suffix}`;
    const candidateUrl = composeIssueUrl(labels, title, candidateBody);
    if (candidateUrl.length <= maxUrlLength) {
      best = candidateUrl;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return best;
}

export function buildGitHubIssueUrl(options: BuildFeedbackOptions): string {
  const meta = FEEDBACK_KIND_META[options.kind];
  const title = buildFeedbackTitle(options.kind, options.title);
  const fullBody = buildFeedbackMarkdown(options);
  const maxUrlLength = Math.max(512, options.maxUrlLength ?? MAX_ISSUE_URL_LENGTH);

  const directUrl = composeIssueUrl(meta.labels, title, fullBody);
  if (directUrl.length <= maxUrlLength) {
    return directUrl;
  }

  // 若因附带文本日志导致超长，优先移除日志折叠块并保留完整描述与环境摘要，避免截断半个 <details> 标签
  if (options.textAttachments && options.textAttachments.length > 0) {
    const withoutLogsBody = buildFeedbackMarkdown({
      ...options,
      textAttachments: undefined,
    });
    const withoutLogsUrl = composeIssueUrl(
      meta.labels,
      title,
      `${withoutLogsBody}\n\n${TRUNCATION_NOTICE}`,
    );
    if (withoutLogsUrl.length <= maxUrlLength) {
      return withoutLogsUrl;
    }
  }

  // 优先保留脱敏运行环境块，仅截断正文描述，确保巡检仍能拿到环境摘要
  if (options.includeEnv) {
    const envBlock = `## 脱敏运行环境\n${formatSanitizedEnvLines(options.env)}`;
    const prefix = `## 反馈类型\n${meta.label}\n\n## 问题描述\n`;
    const suffix = `\n\n${TRUNCATION_NOTICE}\n\n${envBlock}`;
    const descContent = [options.description.trim(), options.steps?.trim()]
      .filter(Boolean)
      .join('\n\n');
    const fittedWithEnv = fitBodyWithinUrlLimit(
      meta.labels,
      title,
      descContent,
      prefix,
      suffix,
      maxUrlLength,
    );
    if (fittedWithEnv) {
      return fittedWithEnv;
    }
  }

  const fittedWhole = fitBodyWithinUrlLimit(
    meta.labels,
    title,
    fullBody,
    '',
    `\n\n${TRUNCATION_NOTICE}`,
    maxUrlLength,
  );
  if (fittedWhole) {
    return fittedWhole;
  }

  return composeIssueUrl(meta.labels, title, TRUNCATION_NOTICE);
}
