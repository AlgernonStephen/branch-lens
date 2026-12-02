import type {
  AiApiProtocol,
  AiAuthHeaderMode,
  AiConfigPublic,
  AiProviderType,
  ExplainSourceMode,
} from '../../types';
import type { LiquidSelectOption } from '../../ui/LiquidSelect';

export const INVALID_AI_BASE_URL_MESSAGE = 'API Base URL 必须为合法的 http:// 或 https:// 地址';
export const MISSING_CUSTOM_BASE_URL_MESSAGE =
  '自定义 API 必须填写以 http:// 或 https:// 开头的 Base URL';

export const MAX_CUSTOM_EXTRA_HEADERS = 16;

export const RESERVED_HTTP_HEADER_NAMES: ReadonlySet<string> = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'content-type',
]);

const HTTP_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,64}$/;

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

export function validateCustomHeaderName(rawName: string): string | null {
  const trimmed = rawName.trim();
  if (!trimmed) return '请填写请求头名称（Header Name）';
  if (/[\r\n\0]/.test(rawName) || !HTTP_HEADER_NAME_RE.test(trimmed)) {
    return `请求头名称「${trimmed}」格式无效，仅允许标准 HTTP Token 字符`;
  }
  if (RESERVED_HTTP_HEADER_NAMES.has(trimmed.toLowerCase())) {
    return `不能覆写保留 HTTP 请求头（${trimmed}）`;
  }
  return null;
}

export function validateCustomHeaderValue(rawValue: string): string | null {
  if (/[\r\n\0]/.test(rawValue)) {
    return '自定义请求头值不能包含换行或空字符';
  }
  return null;
}

export function isAiPublicConfigured(ai?: AiConfigPublic | null): boolean {
  if (!ai || ai.provider === 'none') return false;
  if (ai.provider === 'codex-agent') return true;
  if (ai.provider === 'custom' && (ai.requiresApiKey === false || ai.authHeader === 'none')) {
    return Boolean(ai.baseUrl?.trim());
  }
  return Boolean(ai.hasApiKey);
}

export function buildAiConfigFingerprint(ai?: AiConfigPublic | null): string {
  if (!ai) return '';
  const extraHeadersSig = ai.extraHeaders
    ? Object.entries(ai.extraHeaders)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v}`)
        .join(';')
    : '';
  return [
    ai.provider,
    ai.model,
    ai.baseUrl,
    ai.hasApiKey ? '1' : '0',
    ai.apiProtocol ?? '',
    ai.authHeader ?? '',
    extraHeadersSig,
  ].join('|');
}

export const PROVIDER_DEFAULTS: Record<
  AiProviderType,
  { baseUrl: string; model: string; hint: string }
> = {
  deepseek: {
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    hint: 'DeepSeek 官方原生多模态接口（支持 deepseek-flash / deepseek-v4-pro 及任意模型，自动读取前后截图与代码变更）。',
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
    hint: 'Google Gemini 原生多模态接口（支持 Google AI Studio 免费额度与赠额，自动同时读取前后版本截图 + Git Diff）。',
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    hint: 'OpenAI 官方接口（支持 GPT-4o / GPT-4.1 系列）。如需接入第三方中转站、云厂商网关或本地模型，请选择「自定义 API（通用接入）」。',
  },
  anthropic: {
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-3-5-sonnet-latest',
    hint: 'Anthropic Claude 原生多模态接口。',
  },
  custom: {
    baseUrl: '',
    model: '',
    hint: '支持 OpenAI Chat / Responses、Anthropic、Gemini 4 大协议，兼容主流中转站、云厂商网关、Azure OpenAI 与 Ollama / LM Studio 等本地免密模型。',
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

export const DEEPSEEK_MODEL_PRESETS = [
  { id: 'deepseek-flash', label: 'DeepSeek-V4.1-Flash（推荐 · 多模态）' },
  { id: 'deepseek-v4-pro', label: 'DeepSeek-V4-Pro（深度推理）' },
] as const;

export const GEMINI_MODEL_PRESETS = [
  { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash（推荐 · 免费额度高）' },
  { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro（深度分析）' },
  { id: 'gemini-2.0-flash', label: 'gemini-2.0-flash（极速）' },
] as const;

export const OPENAI_MODEL_PRESETS = [
  { id: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1', label: 'gpt-4o-mini' },
  { id: 'gpt-4.1-mini', baseUrl: 'https://api.openai.com/v1', label: 'gpt-4.1-mini' },
  { id: 'gpt-4.1', baseUrl: 'https://api.openai.com/v1', label: 'gpt-4.1' },
] as const;

export const AI_PROVIDER_OPTIONS: ReadonlyArray<{ id: AiProviderType; label: string }> = [
  { id: 'deepseek', label: 'DeepSeek（推荐）' },
  { id: 'gemini', label: 'Google Gemini' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'anthropic', label: 'Claude' },
  { id: 'custom', label: '自定义 API（通用接入）' },
  { id: 'codex-agent', label: '本机 Codex Agent（只读）' },
  { id: 'none', label: '仅本地像素' },
];

export const CUSTOM_API_PROTOCOL_OPTIONS: ReadonlyArray<LiquidSelectOption<AiApiProtocol>> = [
  {
    value: 'openai-chat',
    label: 'OpenAI Chat Completions',
    hint: '/chat/completions · 最通用',
  },
  {
    value: 'openai-responses',
    label: 'OpenAI Responses API',
    hint: '/responses · 新版协议',
  },
  {
    value: 'anthropic',
    label: 'Anthropic Messages',
    hint: '/messages · Claude 兼容',
  },
  {
    value: 'gemini',
    label: 'Google Gemini REST',
    hint: ':generateContent',
  },
];

export const CUSTOM_AUTH_HEADER_OPTIONS: ReadonlyArray<LiquidSelectOption<AiAuthHeaderMode>> = [
  { value: 'auto', label: '自动（按协议）' },
  { value: 'bearer', label: 'Authorization: Bearer' },
  { value: 'x-api-key', label: 'x-api-key' },
  { value: 'api-key', label: 'api-key（Azure OpenAI）' },
  { value: 'x-goog-api-key', label: 'x-goog-api-key（Gemini）' },
  { value: 'none', label: '无需密钥（本地免密模型）' },
];

export interface CustomVendorTemplate {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  apiProtocol: AiApiProtocol;
  authHeader: AiAuthHeaderMode;
}

export const CUSTOM_VENDOR_TEMPLATES: ReadonlyArray<CustomVendorTemplate> = [
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini',
    apiProtocol: 'openai-chat',
    authHeader: 'auto',
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-VL-72B-Instruct',
    apiProtocol: 'openai-chat',
    authHeader: 'auto',
  },
  {
    id: 'bailian',
    label: '阿里云百炼',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-vl-max',
    apiProtocol: 'openai-chat',
    authHeader: 'auto',
  },
  {
    id: 'volcengine',
    label: '火山方舟',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-1-5-vision-pro-32k-250115',
    apiProtocol: 'openai-chat',
    authHeader: 'auto',
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4v-plus',
    apiProtocol: 'openai-chat',
    authHeader: 'auto',
  },
  {
    id: 'kimi',
    label: 'Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    apiProtocol: 'openai-chat',
    authHeader: 'auto',
  },
  {
    id: 'ollama',
    label: 'Ollama 本地免密',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    apiProtocol: 'openai-chat',
    authHeader: 'none',
  },
  {
    id: 'azure',
    label: 'Azure OpenAI',
    baseUrl:
      'https://<资源名>.openai.azure.com/openai/deployments/<部署名>/chat/completions?api-version=2024-10-21',
    model: 'gpt-4o-mini',
    apiProtocol: 'openai-chat',
    authHeader: 'api-key',
  },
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
