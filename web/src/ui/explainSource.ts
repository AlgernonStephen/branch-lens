import type { BranchReportSource, ExplainOrigin } from '../types';

export const REPORT_SOURCE_LABELS: Record<BranchReportSource, string> = {
  mcp: 'MCP',
  cli: 'CLI',
  'repo-file': '仓库文档',
  task: '任务',
};

export interface ExplainOriginBadgeMeta {
  origin: ExplainOrigin;
  label: string;
  sourceChannel?: string;
  isAgent: boolean;
  isAi: boolean;
}

export function resolveExplainOriginBadge(
  input: {
    sourceKind?: ExplainOrigin;
    agentName?: string;
    reportSource?: BranchReportSource;
    aiPowered?: boolean;
  },
  staticLabel = '本地静态总结',
): ExplainOriginBadgeMeta {
  const origin: ExplainOrigin =
    input.sourceKind ?? (input.aiPowered ? 'builtin-api' : 'static');
  const sourceChannel = input.reportSource ? REPORT_SOURCE_LABELS[input.reportSource] : undefined;

  switch (origin) {
    case 'external-agent':
      return {
        origin,
        label: `✦ 开发 Agent 说明 · ${input.agentName || 'External Agent'}`,
        sourceChannel,
        isAgent: true,
        isAi: true,
      };
    case 'builtin-agent':
      return {
        origin,
        label: '✦ 内置 Agent · Codex',
        isAgent: true,
        isAi: true,
      };
    case 'builtin-api':
      return {
        origin,
        label: 'AI API 解读',
        isAgent: false,
        isAi: true,
      };
    default:
      return {
        origin: 'static',
        label: staticLabel,
        isAgent: false,
        isAi: false,
      };
  }
}
