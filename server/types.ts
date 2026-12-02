// BranchLens（枝镜）前后端共享类型契约（Single Source of Truth）

export type FileCategory = 'frontend' | 'backend' | 'config' | 'test' | 'other';

export interface ChangedFileStat {
  path: string;
  status: string; // 'A' | 'M' | 'D' | 'R' | ...
  additions: number;
  deletions: number;
  isFrontend: boolean;
  category?: FileCategory;
}

export interface CommitBrief {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  date: string;
  relativeDate: string;
}

export type ExplainSourceMode = 'agent-first' | 'agent-only' | 'builtin';
export type ExplainOrigin = 'external-agent' | 'builtin-agent' | 'builtin-api' | 'static';
export type BranchReportSource = 'mcp' | 'cli' | 'repo-file' | 'task';

interface ExplanationSource {
  sourceKind?: ExplainOrigin;
  agentName?: string;
  reportSource?: BranchReportSource;
  reportMarkdown?: string;
  reportStale?: boolean;
  reportSha?: string;
}

export interface BranchAnalysis extends ExplanationSource {
  ref: string;
  sha: string;
  comparedToRef: string;
  comparedToSha: string;
  comparedToLabel: string;
  summary: string;
  highlights: string[];
  tags: string[];
  aiPowered: boolean;
  aiProvider?: string;
  aiModel?: string;
  usedScreenshots: boolean;
  fallbackReason?: string;
  createdAt: string;
}

export interface BranchNode {
  /** 分支名；特殊值 '__working__' 表示当前工作区（含未提交改动） */
  ref: string;
  /** 中文展示名 */
  label: string;
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  date: string;
  relativeDate: string;
  isWorkingTree: boolean;
  isCurrent: boolean;
  isBase: boolean;
  /** 竖向树父分支名；主干为 null */
  parentBranch: string | null;
  /** 与父分支/主干的分叉点 SHA */
  mergeBaseSha: string | null;
  mergeBaseShortSha: string | null;
  ahead: number;
  behind: number;
  aheadOfParent: number;
  /** 竖向树轨道编号：0 为主干，>=1 为子轨道 */
  lane: number;
  colorIndex: number;
  changedFilesCount: number;
  changedFrontendFilesCount: number;
  changedBackendFilesCount?: number;
  changeKind?: 'frontend' | 'backend' | 'mixed' | 'other' | 'none';
  changedFiles: ChangedFileStat[];
  recentCommits: CommitBrief[];
  dirtyFilesCount?: number;
  thumbnailUrl?: string | null;
  aiSummary?: string | null;
  aiAnalysis?: BranchAnalysis | null;
  agentReport?: {
    agentName: string;
    source: BranchReportSource;
    headSha: string;
    stale: boolean;
    headline: string;
    createdAt: string;
  } | null;
  /** 若该分支为 BranchLens Agent 任务分支（bl/task-*），关联对应的任务 ID */
  taskId?: string;
}

export type InstanceStatus =
  | 'idle'
  | 'preparing'
  | 'installing'
  | 'starting'
  | 'ready'
  | 'error'
  | 'stopped';

export interface PreviewInstance {
  id: string;
  ref: string;
  sha: string;
  label: string;
  status: InstanceStatus;
  statusMessage: string;
  upstreamPort: number | null;
  proxyPort: number | null;
  previewUrl: string | null;
  worktreePath: string | null;
  startedAt: number;
  lastUsedAt: number;
  error?: string | null;
  logs: string[];
}

export interface DshActiveContext {
  cwd?: string;
  sessionId?: string;
  sessionTitle?: string;
  workspaceId?: string;
  workspaceTitle?: string;
}

export interface RepoTreeResponse {
  repoPath: string;
  repoHash: string;
  repoName: string;
  baseBranch: string;
  currentBranch: string;
  framework: 'vite' | 'nextjs' | 'nuxt' | 'unknown';
  packageManager: 'pnpm' | 'npm' | 'yarn' | 'bun';
  detectedDevCommand: string;
  /** 主干分支的一级父提交列表（按时间由新到旧），用于竖向主线分叉段定位 */
  trunkCommits?: CommitBrief[];
  branches: BranchNode[];
  instances: Record<string, PreviewInstance>;
  isGitRepo?: boolean;
  hasGitCommits?: boolean;
  activeDshSessionId?: string;
  activeDshSessionTitle?: string;
  dshWorkspaceTitle?: string;
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type AnnotationCategory =
  | '新增'
  | '样式调整'
  | '文案变更'
  | '布局移动'
  | '删除'
  | '综合改动';

export interface AnnotatedRegion {
  id: number;
  box: BoundingBox;
  /** 0..1 归一化坐标，供前端响应式叠层渲染 */
  normBox: BoundingBox;
  diffPixels: number;
  diffRatio: number;
  category: AnnotationCategory;
  title: string;
  description: string;
  beforeDesc?: string;
  afterDesc?: string;
  relatedFiles: string[];
  domHints: string[];
}

export interface AnnotationResult {
  cacheKey: string;
  cached: boolean;
  aiPowered: boolean;
  aiProvider?: string;
  aiFallbackReason?: string;
  baseRef: string;
  baseSha: string;
  targetRef: string;
  targetSha: string;
  route: string;
  viewport: { width: number; height: number };
  imageSize: { width: number; height: number };
  baseImageUrl: string;
  targetImageUrl: string;
  diffImageUrl: string;
  annotatedImageUrl: string;
  totalDiffRatio: number;
  summary: string;
  highlights: string[];
  regions: AnnotatedRegion[];
  changedFiles: ChangedFileStat[];
  createdAt: string;
}

export interface ResponsiveViewportSpec {
  id: string;
  label: string;
  width: number;
  height: number;
}

export interface ResponsiveMatrixRequest {
  baseRef: string;
  targetRef: string;
  routes?: string[];
  viewports?: ResponsiveViewportSpec[];
  forceRefresh?: boolean;
}

export interface ResponsiveMatrixCell {
  route: string;
  viewport: ResponsiveViewportSpec;
  status: 'ok' | 'error';
  error?: string;
  annotation?: AnnotationResult;
}

export interface ResponsiveMatrixResult {
  baseRef: string;
  targetRef: string;
  routes: string[];
  viewports: ResponsiveViewportSpec[];
  cells: ResponsiveMatrixCell[];
  createdAt: string;
}

export type AiProviderType = 'deepseek' | 'openai' | 'gemini' | 'anthropic' | 'custom' | 'codex-agent' | 'none';
export type AiApiProtocol = 'openai-chat' | 'openai-responses' | 'anthropic' | 'gemini';
export type AiAuthHeaderMode = 'auto' | 'bearer' | 'x-api-key' | 'api-key' | 'x-goog-api-key' | 'none';

export interface AiConfigInput {
  provider: AiProviderType;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  /** 自定义接口的协议，默认 openai-chat。 */
  apiProtocol?: AiApiProtocol;
  /** 自定义接口的鉴权方式，none 用于免密服务。 */
  authHeader?: AiAuthHeaderMode;
  /** 自定义请求头，公开配置中的敏感值会脱敏。 */
  extraHeaders?: Record<string, string>;
  autoAnalyzeNewBranches?: boolean;
  autoPreloadAi?: boolean;
  explainSourceMode?: ExplainSourceMode;
}

export interface AiConfigPublic {
  provider: AiProviderType;
  baseUrl: string;
  model: string;
  apiProtocol?: AiApiProtocol;
  authHeader?: AiAuthHeaderMode;
  extraHeaders?: Record<string, string>;
  hasApiKey: boolean;
  apiKeyMasked: string;
  requiresApiKey?: boolean;
  autoAnalyzeNewBranches: boolean;
  autoPreloadAi: boolean;
  explainSourceMode?: ExplainSourceMode;
}

export interface RepoAuthConfig {
  mockAuthEnabled?: boolean;
  mockAuthPaths?: string[];
  mockUserJson?: string;
  presetLocalStorage?: Record<string, string>;
  presetSessionStorage?: Record<string, string>;
  presetCookies?: Record<string, string>;
  autoLogin?: { url: string; bodyJson: string; tokenPath?: string; storageKey?: string };
}

export type CodexSessionMode = 'new' | 'fork' | 'resume';

export interface CodexProjectInfo {
  id: string;
  name: string;
  roots: string[];
  matchedCurrentRepo: boolean;
}

export interface CodexSessionInfo {
  id: string;
  title: string;
  preview?: string;
  cwd: string;
  projectId?: string | null;
  projectName?: string | null;
  gitBranch?: string | null;
  model?: string | null;
  source?: string;
  updatedAt: string;
  matchedCurrentRepo: boolean;
}

export interface CodexSessionsResponse {
  available: boolean;
  codexHome: string;
  repoPath: string;
  matchedProjects: CodexProjectInfo[];
  allProjects: CodexProjectInfo[];
  sessions: CodexSessionInfo[];
  warning?: string;
}

export interface RepoOverrideConfig {
  codexProjectId?: string;
  codexSessionMode?: CodexSessionMode;
  codexSessionId?: string;
  codexSessionTitle?: string;
  devCommand?: string;
  installCommand?: string;
  prewarmAllBranches?: boolean;
  copyFiles?: string[];
  baseBranch?: string;
  defaultRoute?: string;
  maxConcurrentInstances?: number;
  routeParams?: Record<string, string>;
  auth?: RepoAuthConfig;
}

export type RepoAuthConfigUpdate = Omit<RepoAuthConfig, 'autoLogin'> & {
  autoLogin?: { url: string; bodyJson?: string; tokenPath?: string; storageKey?: string } | null;
};

export type RepoConfigUpdate = Omit<RepoOverrideConfig, 'codexSessionMode' | 'devCommand' | 'installCommand' | 'baseBranch' | 'copyFiles' | 'auth'> & {
  codexSessionMode?: CodexSessionMode | '';
  devCommand?: string | null;
  installCommand?: string | null;
  baseBranch?: string | null;
  copyFiles?: string[] | null;
  auth?: RepoAuthConfigUpdate | null;
};

export interface RecentRepoItem {
  path: string;
  name: string;
  lastOpenedAt: string;
}

export interface AgentVerifyConfig {
  /** 目标区域外差异像素占比超过此阈值即视为副作用（默认 0.005，即 0.5%） */
  sideEffectRatio?: number;
}

export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const TASK_AGENT_IDS = ['codex', 'antigravity', 'gemini-cli', 'opencode', 'claude-code'] as const;
export type TaskAgentId = (typeof TASK_AGENT_IDS)[number];

export interface AgentCapabilities {
  planReadOnly: boolean;
  structuredSchema: boolean;
  streamEvents: boolean;
  resumeSession: boolean;
  forkSession: boolean;
  imageAttachments: boolean;
  mcpInjection: boolean;
  modelOverride: boolean;
  reasoningEffort: boolean;
  complianceNotice?: string;
}

export interface AgentPerConfig {
  model?: string;
  reasoningEffort?: CodexReasoningEffort;
  /** 是否在隔离 bl/task-* worktree 内自动批准文件修改。 */
  allowWorkspaceWrite?: boolean;
}

export interface AgentConfig {
  defaultAgent?: TaskAgentId;
  agents?: Partial<Record<TaskAgentId, AgentPerConfig>>;
  codexModel: string;
  codexReasoningEffort?: CodexReasoningEffort;
  maxConcurrentTasks?: number;
  timeoutMinutes?: number;
  /** 单个任务允许的最大追问轮数（默认 5） */
  maxFollowUps?: number;
  /** 启动 Codex 时是否自动注入 BranchLens MCP 配置（默认 true） */
  enableMcp?: boolean;
  verify?: AgentVerifyConfig;
}

export const BRANCH_LENS_HOSTS = ['browser', 'desktop', 'harness-panel', 'harness-page'] as const;
export type BranchLensHost = typeof BRANCH_LENS_HOSTS[number];

export interface HealthResponse {
  ok: true;
  name: 'branch-lens';
  version: string;
  pid: number;
  port: number;
  startedAt: string;
  dataHome: string;
  activeRepoPath: string | null;
  apiLevel: number;
  host?: BranchLensHost;
}

export interface DoctorCheck {
  id: 'node' | 'git' | 'chrome' | 'codex' | 'ai' | 'repo' | 'packageManager';
  status: 'ok' | 'warn' | 'missing';
  detail: string;
  fixCommand?: string;
  docsUrl?: string;
}

export interface DoctorResponse {
  checks: DoctorCheck[];
  agents?: Record<TaskAgentId, AgentInstallStatus>;
  defaultAgent?: TaskAgentId;
  codex?: AgentStatusResponse['codex'];
  platform: NodeJS.Platform;
  version?: string;
  cwd?: string;
  cwdIsGitRepo?: boolean;
  cwdHasGitCommits?: boolean;
  cwdRepoPath?: string | null;
  activeRepoPath?: string | null;
}

export const LOCAL_SESSION_SOURCES = [
  'codex', 'dsh', 'claude-code', 'antigravity', 'gemini-cli', 'cursor', 't3-code', 'opencode', 'orca',
] as const;
export type LocalSessionSource = (typeof LOCAL_SESSION_SOURCES)[number];
export type SessionSourceStorageKind = 'jsonl' | 'sqlite' | 'mixed';
export type SessionSourcesConfig = Partial<Record<LocalSessionSource, boolean>>;

export interface SessionSourceStatus {
  id: LocalSessionSource;
  label: string;
  storageKind: SessionSourceStorageKind;
  enabled: boolean;
  detected: boolean;
  detectedPath: string | null;
  description: string;
}

export interface AppConfigResponse {
  sessionSources: Record<LocalSessionSource, boolean>;
  sessionSourceStatuses: SessionSourceStatus[];
  activeRepoPath: string | null;
  recentRepos: RecentRepoItem[];
  repoConfig: RepoOverrideConfig;
  ai: AiConfigPublic;
  chromePath: string | null;
  agent?: AgentConfig;
  host?: BranchLensHost;
  version?: string;
  dataHome?: string;
  port?: number;
}

export interface BranchDiffResponse {
  baseRef: string;
  targetRef: string;
  files: ChangedFileStat[];
  selectedFile?: string;
  patch: string;
  truncated?: boolean;
}

export interface DiffFileExplanation {
  path: string;
  category: FileCategory;
  summary: string;
  beforeLogic: string;
  afterLogic: string;
  impact: string;
  reviewPoints: string[];
}

export type DiffPlainHighlightCategory =
  | '功能新增'
  | '体验与逻辑优化'
  | '问题修复'
  | '权限与安全'
  | '性能与稳定性';

export interface DiffPlainHighlight {
  title: string;
  whatChanged: string;
  userImpact: string;
  category: DiffPlainHighlightCategory;
  relatedFiles?: string[];
}

export interface DiffPlainSummary {
  headline: string;
  highlights: DiffPlainHighlight[];
  attentionPoints: string[];
}

export interface BranchChangeReport {
  requirementOrigin?: string;
  id: string;
  repoHash: string;
  ref: string;
  headSha: string;
  baseRef?: string;
  baseSha?: string;
  agentName: string;
  source: BranchReportSource;
  headline: string;
  overview: string;
  plainChanges: DiffPlainHighlight[];
  contractChanges: string[];
  risks: string[];
  attentionPoints: string[];
  affectedRoutes?: string[];
  tags?: string[];
  markdown: string;
  createdAt: string;
  stale?: boolean;
  currentHeadSha?: string;
}

export type ChronicleOriginKind = 'agent-chronicle' | 'agent-report' | 'branch-lens-task' | 'ai-synthesis' | 'git-static';
export type ChronicleGranularity = 'branch' | 'requirement' | 'commit';
export type ChronicleConversationSource = LocalSessionSource | 'branch-lens' | 'agent-report' | 'git-inferred';

export interface ChronicleRequirementMeta {
  turnIndex: number;
  conversationSource: ChronicleConversationSource;
  sessionId?: string;
  sessionTitle?: string;
  parentSessionId?: string;
  userPrompt: string;
  outcomeSummary?: string;
  linkedRefs: string[];
  linkedCommitCount: number;
}

export interface ChronicleBranchMeta {
  commitCount: number;
  absorbedTrunkCommits?: number;
  isMilestone?: boolean;
  tagNames?: string[];
}
export type ChronicleNodeStatus = 'merged' | 'active' | 'trunk' | 'working' | 'accepted' | 'archived';
export type ChronicleImpactCategory = 'frontend' | 'backend' | 'fullstack' | 'config' | 'docs' | 'unknown';

export interface ChronicleNodeOrigin {
  kind: ChronicleOriginKind;
  conversationSource?: ChronicleConversationSource;
  label: string;
  agentName?: string;
  sourceChannel?: string;
  stale?: boolean;
}

export interface ChronicleEvidence {
  taskId?: string;
  taskStatus?: string;
  reportId?: string;
  reportSource?: string;
  reportMarkdown?: string;
  commitShas: string[];
  commitMessages?: string[];
  changedFilesCount: number;
  changedFiles?: string[];
  previewThumbnails?: string[];
  comparePair?: { baseRef: string; targetRef: string };
  route?: string;
}

export interface ChronicleNode {
  id: string;
  phaseId: string;
  ref: string;
  title: string;
  subtitle?: string;
  rawTitle?: string;
  sha: string;
  shortSha: string;
  parentRef: string;
  mergeBaseSha: string;
  mergedIntoRef?: string;
  status: ChronicleNodeStatus;
  timestamp: string;
  requirementOrigin: string;
  hasRecordedRequirement?: boolean;
  summary: string;
  improvements: string[];
  impactCategory: ChronicleImpactCategory;
  origin: ChronicleNodeOrigin;
  evidence: ChronicleEvidence;
  requirementMeta?: ChronicleRequirementMeta;
  branchMeta?: ChronicleBranchMeta;
}

export interface ChroniclePhase {
  id: string;
  order: number;
  title: string;
  goal: string;
  summary: string;
  startAt?: string;
  endAt?: string;
  nodeIds: string[];
}

export interface ChronicleEdge {
  id: string;
  fromId: string;
  toId: string;
  kind: 'trunk' | 'fork' | 'merge';
  label?: string;
}

export interface AgentChroniclePhaseInput {
  id?: string;
  title: string;
  goal?: string;
  summary?: string;
  order?: number;
}

export interface AgentChronicleEntryInput {
  ref?: string;
  title?: string;
  phaseTitle?: string;
  phaseId?: string;
  requirementOrigin?: string;
  summary?: string;
  improvements?: string[];
  sha?: string;
  commitShas?: string[];
}

export interface AgentChronicleInput {
  agentName?: string;
  overview?: string;
  phases?: AgentChroniclePhaseInput[];
  entries?: AgentChronicleEntryInput[];
  markdown?: string;
}

export type AgentChronicleSource = 'mcp' | 'cli' | 'http' | 'repo-file';

export interface StoredAgentChronicle extends AgentChronicleInput {
  id: string;
  repoHash: string;
  headSha: string;
  createdAt: string;
  updatedAt?: string;
  source: AgentChronicleSource;
}

export interface ProjectChronicle {
  granularity?: ChronicleGranularity;
  repoPath: string;
  repoName: string;
  baseBranch: string;
  fingerprint: string;
  generatedAt: string;
  cached: boolean;
  sourceMode: ExplainSourceMode;
  primaryOrigin: ChronicleOriginKind;
  agentChronicleSource?: AgentChronicleSource;
  aiPowered: boolean;
  aiEnriching?: boolean;
  aiPendingCount?: number;
  aiProvider?: string;
  aiFallbackReason?: string;
  overview: string;
  stats: {
    totalPhases: number;
    totalNodes: number;
    mergedCount: number;
    activeCount: number;
    agentNativeCount: number;
    branchLensTaskCount: number;
    aiOrStaticCount: number;
  };
  phases: ChroniclePhase[];
  nodes: ChronicleNode[];
  edges: ChronicleEdge[];
  fullMarkdown: string;
}

export type TraceSource = LocalSessionSource | 'branch-lens-task' | 'git';
export type TraceLane = 'input' | 'model' | 'tool';
export type TraceStepKind = 'system' | 'user' | 'thinking' | 'assistant' | 'tool_call' | 'tool_result' | 'commit';

export interface TraceTokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
}

export interface TraceStep {
  id: string;
  turnIndex: number;
  stepIndex: number;
  lane: TraceLane;
  kind: TraceStepKind;
  title: string;
  summary?: string;
  startedAt?: string;
  endedAt?: string;
  offsetMs: number;
  durationMs?: number;
  status: 'ok' | 'error' | 'running' | 'unknown';
  model?: string;
  tokens?: TraceTokenUsage;
  ttftMs?: number;
  generationMs?: number;
  tps?: number;
  thinkingText?: string;
  previewText?: string;
  toolName?: string;
  toolCallId?: string;
  toolArgs?: string;
  toolOutput?: string;
  exitCode?: number;
  rawPayload?: string;
}

export interface TraceSessionSummary {
  id: string;
  source: TraceSource;
  title: string;
  startedAt?: string;
  updatedAt?: string;
  turnCount: number;
  model?: string;
  gitBranch?: string;
  taskId?: string;
}

export interface ExecutionTraceSummary {
  turnCount: number;
  stepCount: number;
  callCount: number;
  toolCallCount: number;
  errorCount: number;
  totalDurationMs?: number;
  tokens?: TraceTokenUsage;
  avgTtftMs?: number;
  avgTps?: number;
}

export interface ExecutionTrace {
  id: string;
  source: TraceSource;
  title: string;
  sessionId?: string;
  taskId?: string;
  nodeId?: string;
  model?: string;
  gitBranch?: string;
  startedAt?: string;
  endedAt?: string;
  truncated?: boolean;
  emptyReason?: string;
  summary: ExecutionTraceSummary;
  steps: TraceStep[];
}

export interface TraceSessionsResponse {
  repoPath: string;
  sessions: TraceSessionSummary[];
}

export interface ExecutionTraceResponse {
  repoPath: string;
  trace: ExecutionTrace | null;
  sessions: TraceSessionSummary[];
  focusTurnIndex?: number;
}

export interface DiffExplanationResult extends ExplanationSource {
  cacheKey: string;
  cached: boolean;
  aiPowered: boolean;
  aiProvider?: string;
  aiModel?: string;
  fallbackReason?: string;
  baseRef: string;
  baseSha: string;
  targetRef: string;
  targetSha: string;
  overview: string;
  contractChanges: string[];
  risks: string[];
  files: DiffFileExplanation[];
  plainSummary?: DiffPlainSummary;
  staleReport?: BranchChangeReport;
  explainSourceMode?: ExplainSourceMode;
  createdAt: string;
}

export interface PrDraftAsset {
  label: string;
  kind: 'base' | 'target' | 'diff' | 'annotated';
  url: string;
  filePath?: string;
}

export interface PrDraftRequest {
  taskId?: string;
  baseRef?: string;
  targetRef?: string;
  annotationCacheKey?: string;
  includeDiffExplain?: boolean;
  saveArtifact?: boolean;
  fastMode?: boolean;
}

export interface PrDraftResult {
  title: string;
  markdown: string;
  baseRef: string;
  targetRef: string;
  taskId?: string;
  changedFiles: ChangedFileStat[];
  assets: PrDraftAsset[];
  verificationSummary?: string;
  savedPath?: string;
  aiExplainStatus?: 'ready' | 'in-flight' | 'pending' | 'static' | 'skipped';
  aiPending?: boolean;
  diffExplain?: DiffExplanationResult;
  createdAt: string;
}

export interface DiscoveredPageRoute {
  route: string;
  resolvedRoute: string;
  label: string;
  componentName?: string;
  sourceFile: string;
  framework: 'react-router' | 'nextjs' | 'nuxt' | 'vue-router' | 'static-html' | 'custom';
  noLogin: boolean;
  isParameterized: boolean;
  paramNames?: string[];
  sampleParams?: Record<string, string>;
  affected: boolean;
  changedFiles: string[];
  dependencyDepth?: number;
  score: number;
  reason?: string;
}

export interface CompareTarget {
  route: string;
  label: string;
  reason: string;
  noLogin: boolean;
  changedFiles: string[];
  score: number;
  routeTemplate?: string;
  dependencyDepth?: number;
  isParameterized?: boolean;
}

export interface CompareTargetsResponse {
  baseRef: string;
  targetRef: string;
  recommendedRoute: string;
  targets: CompareTarget[];
  /** 新版接口始终返回全量页面。旧版响应可能缺少此字段。 */
  allRoutes?: DiscoveredPageRoute[];
  mockAuthEnabled?: boolean;
  hasSavedSession: boolean;
  changeSummary?: {
    totalFiles: number;
    frontendFiles: number;
    visualFrontendFiles?: number;
    backendFiles: number;
    configOrTestFiles: number;
    mode: 'visual' | 'code' | 'mixed';
  };
}

export interface RepoSessionData {
  cookies: Record<string, string>;
  localStorage: Record<string, string>;
  sessionStorage: Record<string, string>;
  updatedAt: string;
}

export interface BatchSnapshotItem {
  ref: string;
  sha: string;
  status: 'ok' | 'error';
  thumbnailUrl?: string;
  error?: string;
}

export interface SseEventPayload {
  type:
    | 'instance:update'
    | 'instance:log'
    | 'ai:progress'
    | 'snapshot:update'
    | 'analysis:update'
    | 'repo:update'
    | 'chronicle:update'
    | 'session:update'
    | 'deps-prewarm:update'
    | 'task:update'
    | 'task:log';
  data: unknown;
}

export type DepsPrewarmPhase = 'idle' | 'scanning' | 'cloning' | 'installing' | 'paused' | 'done';

export interface DepsPrewarmStatus {
  repoHash: string;
  enabled: boolean;
  running: boolean;
  totalLocks: number;
  readyLocks: number;
  currentBranch: string | null;
  currentPhase: DepsPrewarmPhase;
  cacheEntries: number;
  cacheBytes: number;
}

export interface DepsCacheClearResponse {
  ok: true;
  removedEntries: number;
  freedBytes: number;
  status: DepsPrewarmStatus;
}

export interface BranchDeletePlan {
  ref: string;
  sha: string;
  isMerged: boolean;
  hasRemote: boolean;
  remoteRef?: string;
  worktrees: string[];
  cacheDirs: string[];
  runningInstance: boolean;
  warnings: string[];
  /** 默认删除是否可执行 */
  canDelete?: boolean;
  /** 强制删除也无法绕过的阻断原因 */
  blockers?: string[];
}

export interface BranchDeleteRequest {
  ref: string;
  deleteRemote?: boolean;
  force?: boolean;
}

export interface BranchDeleteResult {
  ref: string;
  sha: string;
  deleted: string[];
  undoToken: string;
  warnings?: string[];
}

export interface BranchUndoDeleteResult {
  ref: string;
  sha: string;
  restored: true;
  remoteRef?: string;
  remoteSha?: string;
  suggestedPushCommand?: string;
  note?: string;
}

export interface StaleBranchItem {
  ref: string;
  reason: '已合并' | '长期未更新' | '严重落后主干';
  detail: string;
  lastCommitDate: string;
}

export type TaskKind = 'visual-fix' | 'code-change' | 'cleanup' | 'review';

export type TaskStatus =
  | 'draft'
  | 'planning'
  | 'awaiting'
  | 'running'
  | 'committing'
  | 'verifying'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
  | 'accepting'
  | 'accepted'
  | 'rejecting'
  | 'rejected';

export interface PickedElement {
  route?: string;
  selector: string;
  domPath: string;
  tag: string;
  text: string;
  rect: BoundingBox;
  styles: Record<string, string>;
  source?: {
    file: string;
    line: number;
    column?: number;
    component?: string;
  };
}

export interface TaskContext {
  route?: string;
  viewport?: { width: number; height: number };
  regions?: AnnotatedRegion[];
  screenshots?: string[];
  pickedElements?: PickedElement[];
  relatedFiles?: string[];
  compareWith?: string;
}

export interface TaskPlanStep {
  regionId: number | null;
  action: string;
  detail: string;
}

export interface TaskPlanFile {
  path: string;
  change: 'modify' | 'create' | 'delete';
}

export interface TaskPlan {
  summary: string;
  steps: TaskPlanStep[];
  files: TaskPlanFile[];
  risks: string[];
  questions: string[];
  confidence: 'high' | 'medium' | 'low';
}

export interface RouteSideEffect {
  route: string;
  label?: string;
  totalDiffRatio: number;
  regionsCount: number;
  annotationCacheKey?: string;
}

export interface TaskVerification {
  /** 无批注区域（纯代码任务）等情况下跳过视觉验收 */
  skipped?: boolean;
  /** 跳过验收时的中文说明 */
  reason?: string;
  /** 旧格式 AnnotationResult 归一化后标记为 true */
  legacy?: boolean;
  /** 是否通过视觉验收；旧格式历史数据无法回溯判定时为 null */
  passed: boolean | null;
  /** mask 内有差异的像素数 / mask 总像素面积（0~1） */
  hitRate?: number;
  /** 落在批注区域并集 mask 内的真实变化像素数 */
  insideChanged?: number;
  /** 落在批注区域并集 mask 外的真实变化像素数 */
  outsideChanged?: number;
  /** mask 外真实变化像素占整图总像素比例（outsideChanged / 整图面积） */
  outsideRatio?: number;
  hitRegions: number[];
  sideEffects: AnnotatedRegion[];
  otherRouteEffects?: RouteSideEffect[];
  annotation?: AnnotationResult;
  note: string;
  verifiedAt?: string;
}

export function isLegacyAnnotationResult(
  value: TaskVerification | AnnotationResult | null | undefined
): value is AnnotationResult {
  if (!value || typeof value !== 'object')
    return false;
  return (
    typeof (value as AnnotationResult).cacheKey === 'string' &&
    Array.isArray((value as AnnotationResult).regions) &&
    !('passed' in value) &&
    !('skipped' in value) &&
    !('hitRegions' in value)
  );
}

/**
 * 统一将 AgentTask.verification（新格式 TaskVerification 或旧格式 AnnotationResult）归一化为 TaskVerification。
 * 前后端一律通过此函数读取验收信息，确保历史任务数据 100% 向后兼容。
 */
export function normalizeVerification(
  value: TaskVerification | AnnotationResult | null | undefined
): TaskVerification | undefined {
  if (!value || typeof value !== 'object')
    return undefined;
  if (isLegacyAnnotationResult(value)) {
    return {
      passed: null,
      legacy: true,
      hitRegions: [],
      sideEffects: [],
      annotation: value,
      note: value.summary || '历史视觉批注记录（旧版格式）',
      verifiedAt: value.createdAt
    };
  }
  const tv = value as TaskVerification;
  return {
    ...tv,
    passed: tv.passed === undefined ? null : tv.passed,
    hitRegions: Array.isArray(tv.hitRegions) ? tv.hitRegions : [],
    sideEffects: Array.isArray(tv.sideEffects) ? tv.sideEffects : [],
    note: typeof tv.note === 'string' ? tv.note : (tv.reason || '')
  };
}

export interface TaskTimelineEntry {
  ts: string;
  status: TaskStatus;
  message?: string;
}

export interface TaskCompletionIntent {
  summary: string;
  needsHuman?: string | null;
  reportedAt: string;
}

export interface AgentTask {
  id: string;
  repoHash: string;
  raceId?: string;
  /** 候选在同组赛马中的序号，从 0 到 raceTotal - 1 */
  raceIndex?: number;
  raceTotal?: number;
  raceLabel?: string;
  modelOverride?: string;
  reasoningEffortOverride?: CodexReasoningEffort;
  kind: TaskKind;
  title: string;
  instruction: string;
  sourceRef: string;
  sourceSha?: string;
  taskBranch: string;
  /** 任务分支最新提交 SHA，用于追问时通过 update-ref 乐观锁安全推进 */
  taskBranchSha?: string | null;
  worktreePath: string | null;
  /** 创建任务工作区时由 BranchLens 复制的未跟踪文件（如 .env.local），提交与只读校验时始终排除 */
  untrackedCopiedFiles?: string[];
  context: TaskContext;
  mode: 'plan-first' | 'direct';
  agent: TaskAgentId;
  status: TaskStatus;
  agentSessionId?: string;
  agentPid?: number | null;
  codexSessionId?: string;
  codexPid?: number | null;
  sessionMode?: CodexSessionMode;
  baseSessionId?: string;
  baseSessionTitle?: string;
  usedSessionMode?: CodexSessionMode;
  processExitConfirmed?: boolean;
  /** Markdown 格式方案文本（由 planStructured 渲染或模型原文） */
  plan?: string;
  /** 结构化方案（plan.schema.json） */
  planStructured?: TaskPlan;
  /** 用户确认方案时手动修改后的方案文本 */
  editedPlan?: string | null;
  /** 上一次方案被打回重写时的用户反馈 */
  planRejectFeedback?: string | null;
  /** 已完成的追问轮数 */
  followUpCount?: number;
  initialDelivery?: { outcomeSummary?: string; commitSha?: string };
  followUps?: { prompt: string; createdAt: string; outcomeSummary?: string; commitSha?: string }[];
  resultSummary?: string;
  changedFiles?: ChangedFileStat[];
  /** 向后兼容：新任务写入 TaskVerification，旧磁盘数据可能保留为 AnnotationResult，读写均经由 normalizeVerification */
  verification?: TaskVerification | AnnotationResult;
  error?: string | null;
  cleanupError?: string | null;
  notes?: string | null;
  needsHuman?: string | null;
  /** 运行中由 MCP complete_task 记录的完成意图，待 Codex 进程退出后由执行链路合并进最终结果 */
  completionIntent?: TaskCompletionIntent | null;
  timeline?: TaskTimelineEntry[];
  /** 单调递增持久化版本号，每次落盘 +1（向后兼容旧数据） */
  version?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ApproveTaskPlanRequest {
  editedPlan?: string;
}

export interface RejectTaskPlanRequest {
  feedback: string;
}

export interface FollowUpTaskRequest {
  message: string;
  attachVerification?: boolean;
}

export interface AcceptTaskRequest {
  strategy: 'squash';
  rejectOtherAttempts?: boolean;
}

export interface AcceptTaskResult {
  task: AgentTask;
  sourceRef: string;
  commitSha: string;
  deletedBranch?: string;
  /** 本次采纳后成功拒绝或取消的同组候选任务 ID */
  rejectedSiblingIds?: string[];
  warnings?: string[];
}

export interface AgentEventBrief {
  /** 单任务内单调递增事件序号，写入 events.jsonl 时分配（向后兼容旧数据） */
  seq?: number;
  ts: string;
  kind: 'thinking' | 'command' | 'file_change' | 'message' | 'error' | 'status';
  text: string;
}

export interface CreateTaskRequest {
  agent?: TaskAgentId;
  sessionMode?: CodexSessionMode;
  baseSessionId?: string;
  baseSessionTitle?: string;
  kind: TaskKind;
  title?: string;
  instruction: string;
  sourceRef: string;
  sourceSha?: string;
  mode?: 'plan-first' | 'direct';
  context?: Partial<TaskContext>;
  annotationCacheKey?: string;
  model?: string;
  reasoningEffort?: CodexReasoningEffort;
}

export interface RaceAttemptInput {
  agent?: TaskAgentId;
  label?: string;
  model?: string;
  reasoningEffort?: CodexReasoningEffort;
  instructionSuffix?: string;
}

export interface CreateRaceRequest extends Omit<CreateTaskRequest, 'model' | 'reasoningEffort'> {
  attempts?: RaceAttemptInput[];
  count?: number;
}

export interface CreateRaceResponse {
  raceId: string;
  tasks: AgentTask[];
}

export interface AgentInstallStatus extends AgentPerConfig {
  id: TaskAgentId;
  label: string;
  installed: boolean;
  version?: string;
  binaryPath?: string;
  installCommand?: string;
  docsUrl: string;
  capabilities: AgentCapabilities;
}

/** 兼容旧客户端已保存的仅含 codex 的状态。 */
export interface AgentStatusResponse {
  defaultAgent?: TaskAgentId;
  agents?: Record<TaskAgentId, AgentInstallStatus>;
  codex: {
    installed: boolean;
    version?: string;
    model: string;
    reasoningEffort?: CodexReasoningEffort;
  };
}

/** 当前 /api/agent/status 的完整返回契约。 */
export interface MultiAgentStatusResponse extends AgentStatusResponse {
  defaultAgent: TaskAgentId;
  agents: Record<TaskAgentId, AgentInstallStatus>;
}

export interface SpotlightElementSnapshot {
  tag: string;
  text: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  bg?: string;
  color?: string;
  fontSize?: string;
  fontWeight?: string;
  fontFamily?: string;
  borderRadius?: string;
  borderColor?: string;
  padding?: string;
  selector?: string;
}

export interface SpotlightBatchItemInput {
  spotId: number;
  kind: 'added' | 'removed' | 'changed' | 'style';
  label: string;
  elementA?: SpotlightElementSnapshot | null;
  elementB?: SpotlightElementSnapshot | null;
}

export interface SpotlightExplainRequest extends SpotlightBatchItemInput {
  baseRef: string;
  targetRef: string;
  route: string;
  sideClicked: 'a' | 'b';
  refresh?: boolean;
}

export type AiStreamEvent<T = unknown> =
  | { type: 'status'; message: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; result: T; cached: boolean }
  | { type: 'error'; message: string };

export type SpotlightPreloadPhase = 'idle' | 'preparing' | 'thinking' | 'streaming' | 'done';

export interface SpotlightPreloadStatus {
  total: number;
  cached: number;
  inFlight: boolean;
  totalCount: number;
  readyCount: number;
  phase: SpotlightPreloadPhase;
  readySpotIds: number[];
  activeSpotId?: number;
  aiConfigured: boolean;
}

export interface AiPreloadStatusResponse {
  diffExplain: 'cached' | 'in-flight' | 'idle';
  // 兼容旧版状态对象，服务端由 SpotlightPreloadStatus 保证返回完整进度。
  spotlight: Pick<SpotlightPreloadStatus, 'total' | 'cached' | 'inFlight'> & Partial<SpotlightPreloadStatus>;
  aiConfigured: boolean;
  spotlightAiConfigured: boolean;
  autoPreloadAi: boolean;
}

export interface SpotlightExplainResponse {
  spotId: number;
  title: string;
  summary: string;
  beforeSummary: string;
  afterSummary: string;
  differences: string[];
  impact?: string;
  relatedFiles: string[];
  provider: string;
  isFallback: boolean;
  cached: boolean;
}

export type VisualDiffSpotKind = 'added' | 'removed' | 'changed' | 'style' | 'layout' | 'mixed';

export interface VisualDiffReportImage {
  dataUri: string;
  width: number;
  height: number;
  mimeType: string;
  byteLength: number;
}

export interface VisualDiffReportSpot {
  id: number;
  kind: VisualDiffSpotKind;
  categoryLabel: string;
  title: string;
  normBoxA?: BoundingBox | null;
  normBoxB?: BoundingBox | null;
  box?: BoundingBox;
  diffRatio?: number;
  summary: string;
  beforeSummary?: string;
  afterSummary?: string;
  differences: string[];
  impact?: string;
  relatedFiles: string[];
  sourceClues?: string[];
  elementA?: SpotlightElementSnapshot | null;
  elementB?: SpotlightElementSnapshot | null;
  aiPowered: boolean;
  aiProvider?: string;
}

export interface VisualDiffReportPayload {
  schemaVersion: 1;
  repoName: string;
  baseRef: string;
  baseSha: string;
  targetRef: string;
  targetSha: string;
  route: string;
  viewport: { width: number; height: number };
  generatedAt: string;
  branchLensVersion: string;
  kpi: {
    spotCount: number;
    changedFilesCount: number;
    additions: number;
    deletions: number;
    frontendFilesCount: number;
    backendFilesCount: number;
    otherFilesCount: number;
    totalDiffRatio: number | null;
    aiExplainedSpotCount: number;
  };
  overview: {
    headline: string;
    summary: string;
    highlights: DiffPlainHighlight[];
    attentionPoints: string[];
    contractChanges: string[];
    risks: string[];
    aiPowered: boolean;
    aiProvider?: string;
  };
  images?: {
    base?: VisualDiffReportImage | null;
    target?: VisualDiffReportImage | null;
    pixelDiff?: VisualDiffReportImage | null;
  };
  spots: VisualDiffReportSpot[];
  changedFiles: ChangedFileStat[];
  fileExplanations?: DiffFileExplanation[];
  notice?: string;
}

export interface VisualDiffReportRequest {
  baseRef: string;
  targetRef: string;
  route?: string;
  viewport?: { width: number; height: number };
  annotationCacheKey?: string;
  spots?: SpotlightBatchItemInput[];
  domViewport?: { width: number; height: number; scrollHeight?: number };
  enrichWithAi?: boolean;
  saveArtifact?: boolean;
  includeScreenshots?: boolean;
}

export interface VisualDiffReportResponse {
  filename: string;
  html: string;
  byteLength: number;
  savedPath?: string;
  generatedAt: string;
  meta: {
    repoName: string;
    baseRef: string;
    targetRef: string;
    route: string;
    viewport: { width: number; height: number };
    spotCount: number;
    aiExplainedSpotCount: number;
    changedFilesCount: number;
    hasScreenshots: boolean;
    hasPixelDiff: boolean;
    totalDiffRatio: number | null;
  };
}

export type DesktopShellType = 'macos-chrome-shell' | 'browser';

export interface DesktopInfoResponse {
    platform: string;
    arch: string;
    shellType: DesktopShellType;
    appVersion: string;
    coreVersion: string;
    nodeVersion: string;
    appBundlePath: string | null;
    packaged: boolean;
    canAutoInstall: boolean;
    dataHome: string;
}

export interface DesktopUpdateCheckResponse {
    status: 'up-to-date' | 'available' | 'error';
    currentVersion: string;
    latestVersion?: string;
    tag?: string;
    publishedAt?: string;
    releaseNotes?: string;
    releaseUrl?: string;
    downloadUrl?: string;
    sha256?: string;
    assetSize?: number;
    canAutoInstall: boolean;
    message: string;
}

export type DesktopUpdatePhase =
    | 'idle'
    | 'checking'
    | 'downloading'
    | 'verifying'
    | 'installing'
    | 'restarting'
    | 'manual-dmg'
    | 'completed'
    | 'error';

export interface DesktopUpdateStatus {
    phase: DesktopUpdatePhase;
    targetVersion?: string;
    downloadedBytes: number;
    totalBytes: number;
    percent: number;
    message: string;
    error?: string;
    releaseUrl?: string;
    dmgPath?: string;
    updatedAt: string;
}
