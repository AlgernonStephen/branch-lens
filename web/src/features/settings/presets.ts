import type { AiProviderType, ExplainSourceMode } from '../../types';

export const INVALID_AI_BASE_URL_MESSAGE = 'API Base URL 必须为合法的 http:// 或 https:// 地址';

export function validateAiBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return INVALID_AI_BASE_URL_MESSAGE;
    }
    return null;
  } catch {
    return INVALID_AI_BASE_URL_MESSAGE;
  }
}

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
  'codex-agent': {
    baseUrl: '',
    model: '',
    hint: '直接调用本机已安装的 Codex CLI（只读沙箱）解读分支差异，无需配置外部 API 密钥；自动复用「编程助手（Agent）」页签中的 Codex 模型与推理强度设置。',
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
  { id: 'codex-agent', label: '本机 Codex Agent（只读）' },
  { id: 'none', label: '仅本地像素' },
];

export const EXPLAIN_SOURCE_MODE_OPTIONS: ReadonlyArray<{
  id: ExplainSourceMode;
  title: string;
  badge: string;
  label: string;
  hint: string;
}> = [
  {
    id: 'agent-first',
    title: '外部 Agent 优先',
    badge: '推荐',
    label: '外部 Agent 优先（推荐）',
    hint: '优先展示开发 Agent 上传的当前提交说明；若无报告或代码已更新，自动回退内置引擎。',
  },
  {
    id: 'agent-only',
    title: '仅外部 Agent',
    badge: '零 API',
    label: '仅外部 Agent（零 API）',
    hint: '仅使用开发 Agent 提供的说明文档，缺报告时降级本地静态摘要，不触发外部大模型 API 调用。',
  },
  {
    id: 'builtin',
    title: '仅内置引擎',
    badge: 'API / 本地',
    label: '仅内置引擎（API / 本地）',
    hint: '忽略外部 Agent 说明，始终使用下方配置的内置模型或本机 Codex Agent 解读分支差异。',
  },
];

export const AGENT_INTEGRATION_GUIDE_MARKDOWN = `## BranchLens 分支变更说明上报规范

每次在功能分支完成开发并提交（commit）后，请将面向产品/测试/评审人员的**通俗变更说明**上报给 BranchLens，便于无感展示“改了什么、对用户有什么影响、怎么验收”。

### 方式一：通过 MCP 工具上报（推荐）
若已连接 BranchLens MCP 服务，直接调用工具 \`submit_branch_report\`：
- \`ref\`：当前分支名（如 \`feat/order-paging\`）
- \`baseRef\`：基准分支名（默认 \`main\`）
- \`agentName\`：你的 Agent 名称（如 \`Claude Code\` / \`Codex\` / \`Cursor\`）
- \`headline\`：一句话大白话结论
- \`overview\`：整体变更概述
- \`plainChanges\`：业务变化数组（每项含 \`title\`、\`category\`、\`whatChanged\`、\`userImpact\`、\`relatedFiles\`）
- \`attentionPoints\`：非技术人员也可照做的验收清单
- \`markdown\`：完整的详尽说明 Markdown 文档

### 方式二：通过 CLI 管道上报（无需 MCP）
在仓库根目录将 Markdown 说明通过标准输入提交给 BranchLens：

\`\`\`bash
cat <<'EOF' | branch-lens report submit --ref <分支名> --base main --agent "<你的Agent名称>" --stdin
# 一句话核心结论

## 变更概述
简要说明本次改动解决的问题与核心思路。

## 主要业务变化
- 变化点 1：原来是什么行为 → 现在是什么行为，对用户有什么影响

## 注意事项与验收建议
- 打开对应页面核验关键流程与边界场景
EOF
\`\`\`

### 方式三：仓库内文件备选（\`.branch-lens/branch-report.md\`）
若环境无法调用 MCP 或 CLI，可在分支根目录写入 \`.branch-lens/branch-report.md\`（支持 Frontmatter）：

\`\`\`markdown
---
ref: feat/your-branch
baseRef: main
agentName: Claude Code
headline: 一句话大白话结论
---

## 变更概述
...

## 注意事项
- ...
\`\`\`

---

## 项目级开发历程上报（可选 · 驱动「开发历程」图谱）

当外部开发 Agent 完成了多阶段迭代并希望直接沉淀软件整体演进脉络时，可通过以下任一通道上报（BranchLens 将优先采用）：

- **MCP 工具（第 9 工具）**：调用 \`submit_project_chronicle\`，传入 \`agentName\`、\`overview\`、\`phases\`、\`entries\` 或整篇 \`markdown\`；
- **CLI 命令**：\`branch-lens chronicle submit --file <路径> --agent "<Agent名称>"\` 或管道 \`cat chronicle.md | branch-lens chronicle submit --stdin --format md\`；
- **仓内自动发现**：在仓库根目录维护 \`.branch-lens/chronicle.md\` 或 \`.branch-lens/chronicle.json\`（只读识别，不修改工作区）。
`;
